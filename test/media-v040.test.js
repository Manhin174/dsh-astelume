import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MEDIA_KINDS, MEDIA_TYPES, MAX_ARTIFACT_BYTES, PATHS, configDocument } from '../src/contract.js';
import { actions } from '../src/host.js';
import { SiteApi } from '../src/http.js';
import { MediaService, imageCatalog, mediaCatalog, mediaOffers, validateMediaInput } from '../src/media.js';
import { AstelumeState } from '../src/state.js';
import { Vault } from '../src/vault.js';
import { registerTools, toolDefinitions } from '../src/tools.js';
import { recoveryFixture } from './recovery-fixture.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const nextHour = () => Math.floor(Date.now() / 1000) + 3600;
const baseConfig = () => ({ enabled_models: null, selection: null, image_generation: false, video_generation: false, audio_generation: false });
const offers = () => MEDIA_KINDS.map(kind => ({
  id: `offer-${kind}`, kind, model: `model-${kind}`, group: 'base', valid_until: nextHour(),
  pricing_mode: 'bounded', max_quota: 123, pricing_source: 'verified', billing_basis: ['unit'],
  ...({
    image: { mode: 'generate', sizes: ['1024x1024'] },
    video: { mode: 'generate', sizes: ['1280x720', '720x1280'], durations: [4, 8], aspect_ratios: ['16:9', '9:16'] },
    audio: { mode: 'tts', voices: ['sample'], formats: ['mp3', 'wav'], speeds: [0.5, 1, 1.5] },
  })[kind],
}));
const request = kind => ({ intent_id: `fixture-${kind}-intent-001`, capability_id: `offer-${kind}`, prompt: 'test fixture',
  ...({ image: { size: '1024x1024' }, video: { size: '1280x720', seconds: 4, aspect_ratio: '16:9' },
    audio: { voice: 'sample', format: 'wav', speed: 1.5 } })[kind] });
const exec = { signal: new AbortController().signal };
const ok = data => Response.json({ success: true, data });

function registry(t, operations) {
  const definitions = new Map(); const disposers = [];
  const update = registerTools({
    effect: factory => disposers.push(factory()),
    tools: { register(definition) {
      assert.ok(!definitions.has(definition.name));
      definitions.set(definition.name, definition);
      return () => definitions.delete(definition.name);
    } },
  }, operations);
  t.after(() => { for (const dispose of disposers) dispose(); update(true); assert.equal(definitions.size, 0); });
  return { update, definitions, active: () => MEDIA_KINDS.filter(kind => definitions.has(`astelume_${kind}_generate`)) };
}

async function preferencesFixture(t) {
  const f = recoveryFixture(); t.after(() => f.dispose());
  const device = { device_id: 9, scopes: ['media', 'catalog:read'], expires_at: nextHour(), requires_reauthorization: false };
  const doc = { config: baseConfig(), version: 1 }; const rows = offers(); const writes = [];
  const faults = {};
  f.state.api = new SiteApi(f.vault, async (url, options) => {
    const path = new URL(url).pathname;
    if (path === PATHS.deviceStatus) return ok(device);
    if (path === PATHS.catalog) return ok([]);
    if (path === PATHS.imageCatalog) return ok(rows);
    if (path === PATHS.routing) return ok({ version: 0, legacy: true, policy: null });
    if (path !== PATHS.config) throw new Error('Unexpected fixture route');
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      writes.push(body);
      if (body.version !== doc.version) return new Response(null, { status: 409 });
      doc.config = body.config; doc.version++;
      if (faults.unknown) throw new Error('synthetic CAS transport loss after commit');
      if (faults.misreport) return ok({ ...doc, config: { ...doc.config, audio_generation: true } });
    }
    return ok(doc);
  });
  f.state.config = null;
  const tools = registry(t, f.operations);
  f.state.changed = () => tools.update(f.state.view());
  await f.state.refresh();
  function draft(kind, models = null) {
    const view = f.state.view();
    return { kind, connection: view.preferences_write.connection, version: view.config.version, models, snapshot: view[`${kind}_tool`].snapshot };
  }
  const prepare = body => f.call('media-enable/prepare', { body });
  const save = body => f.call('media-settings', { method: 'PUT', body });
  async function enable(kind, models = null) {
    const body = draft(kind, models);
    const consent = await prepare(body);
    assert.equal(consent.statusCode, 200);
    const saved = await save({ ...body, enabled: true, confirmation: consent.json.confirmation });
    assert.equal(saved.statusCode, 200, saved.json.error);
    return saved.json;
  }
  return { ...tools, host: f, doc, rows, device, writes, faults, draft, prepare, save, enable };
}

test('a legacy server offering video without a separate switch cannot authorize spending', async t => {
  const f = await preferencesFixture(t);
  delete f.doc.config.video_generation;
  delete f.doc.config.audio_generation;
  const view = await f.host.state.refresh();
  for (const kind of ['video', 'audio']) {
    const tool = view[`${kind}_tool`];
    assert.equal(tool.reason, 'BACKEND_NOT_DEPLOYED');
    assert.equal(tool.can_enable, false);
    assert.equal(tool.available, false);
    assert.equal((await f.prepare({ ...f.draft(kind), snapshot: 'stale' })).statusCode, 403);
  }
  assert.equal(f.writes.length, 0);
  await f.enable('image');
  assert.deepEqual(f.active(), ['image']);
  assert.deepEqual(f.writes[0].config, { enabled_models: null, selection: null, image_generation: true });
});

test('both media opt-in steps require the reviewed capability snapshot and a failed confirmation consumes it', async t => {
  const f = await preferencesFixture(t);
  const draft = f.draft('audio');
  const { snapshot, ...partial } = draft;
  assert.equal((await f.prepare(partial)).statusCode, 409);
  const { confirmation } = (await f.prepare(draft)).json;
  assert.ok(confirmation);
  assert.equal((await f.save({ ...partial, enabled: true, confirmation })).statusCode, 409);
  assert.equal((await f.save({ ...partial, snapshot, enabled: true, confirmation })).statusCode, 409);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.active(), []);
});

test('0.3 config omissions and tri-modal catalog filters keep unrelated capabilities independent', () => {
  const old = { enabled_models: null, selection: null, image_generation: true };
  assert.deepEqual(configDocument({ version: 2, config: old }).config, old);
  for (const kind of MEDIA_KINDS) {
    const key = `${kind}_generation`;
    assert.throws(() => configDocument({ version: 2, config: { ...old, [key]: 'false' } }), /INVALID_.*_PREFERENCE/);
    const rows = offers();
    assert.deepEqual(mediaCatalog({ success: true, data: rows }, Date.now(), kind).map(row => row.kind), [kind]);
    const bad = rows.find(row => row.kind === kind); bad.max_quota = 0;
    const parsed = mediaOffers({ success: true, data: rows });
    assert.deepEqual(parsed.rows.map(row => row.kind), MEDIA_KINDS.filter(value => value !== kind));
    assert.match(parsed.errors[kind], /INVALID_.*_PRICING/);
  }
  const rows = offers();
  assert.deepEqual(imageCatalog({ success: true, data: rows }).map(row => row.kind), ['image']);
  rows[1].id = rows[2].id;
  const parsed = mediaOffers({ success: true, data: rows });
  assert.deepEqual(parsed.rows.map(row => row.kind), ['image']);
  assert.equal(parsed.errors.video, 'DUPLICATE_MEDIA_CAPABILITY');
  assert.equal(parsed.errors.audio, 'DUPLICATE_MEDIA_CAPABILITY');
});

test('each user opt-in registers just that paid tool and recovery tools survive disables and loss of scope', async t => {
  const f = await preferencesFixture(t);
  assert.equal(f.definitions.size, 7);
  assert.deepEqual(f.active(), []);
  for (const category of ['image', 'media']) for (const action of ['get', 'attempt', 'catalog']) {
    assert.ok(f.definitions.has(`astelume_${category}_${action}`));
  }
  for (const [i, kind] of MEDIA_KINDS.entries()) {
    const enabled = await f.enable(kind, [`offer-${kind}`]);
    assert.equal(enabled[`${kind}_tool`].available, true);
    assert.deepEqual(f.active(), MEDIA_KINDS.slice(0, i + 1));
    for (const [j, name] of MEDIA_KINDS.entries()) assert.equal(f.doc.config[`${name}_generation`], j <= i);
    assert.deepEqual(f.host.record.payload.prefs[`${kind}_models`], [`offer-${kind}`]);
    assert.equal(f.writes.length, i + 1);
  }
  assert.equal((await f.save({ ...f.draft('video'), enabled: false })).statusCode, 200);
  assert.deepEqual(f.active(), ['image', 'audio']);
  f.device.scopes = ['catalog:read'];
  await f.host.state.refresh();
  assert.deepEqual(f.active(), []); assert.equal(f.definitions.size, 7);
  f.device.scopes.push('media'); f.rows.pop();
  await f.host.state.refresh();
  assert.deepEqual(f.active(), ['image']);
});

test('agents and direct legacy writes cannot enable any mode or exploit a confirmation for another kind', async t => {
  const f = await preferencesFixture(t);
  for (const kind of MEDIA_KINDS) {
    const body = { ...f.draft(kind), enabled: true, isTrusted: true };
    assert.equal((await f.save(body)).statusCode, 409);
    const config = { ...f.doc.config, [`${kind}_generation`]: true };
    await assert.rejects(() => f.definitions.get('astelume_settings').execute({
      action: 'save_preferences', config, version: 1, isTrusted: true,
    }, exec), { code: `USER_${kind.toUpperCase()}_ENABLE_REQUIRED` });
    const legacy = await f.host.call('config', { method: 'PUT', body: { config, version: 1 } });
    assert.equal(legacy.statusCode, 409);
  }
  const legacy = await f.host.call('image-settings', { method: 'PUT', body: { ...f.draft('image'), enabled: true } });
  assert.equal(legacy.statusCode, 409);
  const image = f.draft('image'); const { confirmation } = (await f.prepare(image)).json;
  assert.equal((await f.save({ ...f.draft('audio'), enabled: true, confirmation })).statusCode, 409);
  assert.equal((await f.save({ ...image, enabled: true, confirmation })).statusCode, 409);
  const reviewed = (await f.host.call('image-enable/prepare', { body: { ...image, config: f.doc.config } })).json;
  assert.equal(typeof reviewed.confirmation, 'string');
  const mixed = await f.host.call('config', { method: 'PUT', body: { version: 1, confirmation: reviewed.confirmation,
    config: { ...f.doc.config, image_generation: true, video_generation: true } } });
  assert.equal(mixed.statusCode, 409); assert.deepEqual(f.active(), []); assert.deepEqual(f.writes, []);
});

test('media review binds selected capabilities, price, grant, version, expiry and one-time token', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 28) });
  const f = await preferencesFixture(t);
  const body = f.draft('video', ['offer-video']);
  const prepared = async () => ({ ...body, enabled: true, confirmation: (await f.prepare(body)).json.confirmation });
  const original = await prepared();
  assert.equal(typeof original.confirmation, 'string');
  assert.equal((await f.save({ ...original, models: null })).statusCode, 409);
  assert.equal((await f.save(original)).statusCode, 409);
  const cancelled = await prepared();
  await f.host.call('media-enable/cancel', { body: { confirmation: cancelled.confirmation } });
  assert.equal((await f.save(cancelled)).statusCode, 409);
  const wrong = await prepared();
  assert.equal((await f.save({ ...wrong, connection: 'stale' })).json.error, 'CONNECTION_CHANGED');
  const expired = await prepared();
  t.mock.timers.tick(300001);
  assert.equal((await f.save(expired)).statusCode, 409);
  const cost = await prepared();
  f.rows[1].max_quota++;
  assert.equal((await f.save(cost)).json.error, 'MEDIA_CAPABILITIES_CHANGED');
  assert.equal((await f.prepare(body)).json.error, 'MEDIA_CAPABILITIES_CHANGED');
  f.rows[1].max_quota--;
  const revoked = await prepared();
  f.device.scopes = ['catalog:read']; await f.host.state.refresh();
  f.device.scopes.push('media'); await f.host.state.refresh();
  assert.equal((await f.save(revoked)).statusCode, 409);
  const stale = await prepared();
  f.doc.version++;
  assert.equal((await f.save(stale)).json.error, 'VERSION_CONFLICT');
  assert.deepEqual(f.writes, []);
  const next = f.draft('video');
  const review = (await f.prepare(next)).json;
  assert.equal(review.kind, 'video'); assert.equal(review.snapshot, next.snapshot);
  f.rows[1].valid_until++; // Dynamic five-minute offers have rolling expiry.
  const apply = () => f.save({ ...next, enabled: true, confirmation: review.confirmation });
  const results = await Promise.all([apply(), apply()]);
  assert.deepEqual(results.map(row => row.statusCode).sort(), [200, 409]);
  assert.equal(f.writes.length, 1); assert.deepEqual(f.active(), ['video']);
  t.mock.timers.tick(3600001); assert.deepEqual(f.active(), []);
});

test('ambiguous config writes and mismatched CAS responses never broaden local media allowlists', async t => {
  for (const fault of ['unknown', 'misreport']) {
    const f = await preferencesFixture(t);
    await f.enable('image');
    f.faults[fault] = true;
    const draft = f.draft('video');
    const confirmation = (await f.prepare(draft)).json.confirmation;
    const save = () => f.save({ ...draft, enabled: true, confirmation });
    assert.equal((await save()).statusCode, fault === 'unknown' ? 503 : 502);
    assert.equal((await save()).statusCode, 409);
    assert.deepEqual(f.host.record.payload.prefs.video_models, []);
    await f.host.state.refresh();
    assert.deepEqual(f.active(), ['image']); assert.equal(f.writes.length, 2);
  }
});

test('an old config write preserves video and audio opt-ins, whitelist removal disables only removed kinds', async t => {
  const f = await preferencesFixture(t);
  await f.enable('audio'); await f.enable('video');
  const saved = await f.host.operations.toolConfig({ version: f.doc.version, config: { enabled_models: null, selection: null, image_generation: false } });
  assert.equal(saved.config.audio_generation, true); assert.equal(saved.config.video_generation, true);
  await f.host.operations.whitelist({ version: f.doc.version, connection: f.draft('audio').connection, enabled_models: ['model-video'] });
  assert.deepEqual(f.active(), ['video']);
  assert.equal(f.doc.config.audio_generation, false); assert.equal(f.doc.config.video_generation, true);
});

test('media routes retain required host authorization, same-origin and CSRF protections', async t => {
  const f = await preferencesFixture(t);
  for (const path of ['media-enable/prepare', 'media-enable/cancel', 'media-settings']) {
    const method = path === 'media-settings' ? 'PUT' : 'POST';
    const call = headers => f.host.call(path, { method, headers, body: f.draft('video') });
    assert.equal((await call({ origin: 'https://foreign.invalid' })).json.error, 'ORIGIN_REJECTED');
    assert.equal((await call({ 'x-astelume-action': undefined })).json.error, 'ACTION_HEADER_REQUIRED');
    f.host.deny(401); assert.equal((await call()).json.error, 'HOST_ACCESS_DENIED'); f.host.deny(undefined);
  }
  assert.equal(f.writes.length, 0);
});

function serviceFixture(kind, options = {}) {
  const doc = { config: { ...baseConfig(), [`${kind}_generation`]: true }, version: 2 };
  const rows = offers(); const row = rows.find(item => item.kind === kind);
  const device = { device_id: 17, scopes: ['catalog:read', 'media'], expires_at: nextHour(), requires_reauthorization: false };
  let record = { kind: 'grant', payload: { device_id: 17, api_key: 'fixture-only-device-secret' } };
  const credentials = {
    readRecord: async () => structuredClone(record),
    modifyRecord: async (_, mutate) => {
      const next = await mutate(structuredClone(record));
      if (next !== undefined) record = structuredClone(next);
      return structuredClone(record);
    },
  };
  const calls = []; const files = []; const body = Buffer.from('synthetic artifact');
  const job = { kind, model: row.model, group: row.group, id: 41, capability_id: row.id, attempt_id: '', state: 'SUBMITTED',
    downloadable: false, artifact_count: 0, native_quota: null, max_quota: 123,
    prompt: 'sensitive text omitted', upstream_url: 'https://private.invalid', content_type: MEDIA_TYPES[kind][0] };
  const create = () => {
    const vault = new Vault(credentials, 'test-media');
    const api = new SiteApi(vault, async (url, init) => {
      const { pathname, search } = new URL(url);
      const call = { path: pathname + search, method: init.method };
      calls.push(call);
      assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
      assert.equal(init.headers.authorization, `Bearer ${record.payload.api_key}`);
      if (pathname === PATHS.deviceStatus) return ok(device);
      if (pathname === PATHS.config) return ok(doc);
      if (pathname === PATHS.imageCatalog) return ok(rows);
      if (pathname === PATHS.imageSubmit) {
        assert.equal(init.method, 'POST');
        const key = init.headers['Idempotency-Key'];
        assert.match(key, /^[A-Za-z0-9_-]{16,128}$/);
        assert.equal(init.body.includes(key), false); assert.equal(url.includes(key), false);
        call.body = JSON.parse(init.body); call.attempt = hash(key);
        job.attempt_id = call.attempt;
        if (options.echoKey) return ok({ ...job, quota_source: key });
        if (options.unknown) throw new Error('private transport failure');
        if (options.wrongKind) return ok({ ...job, kind: 'image' });
        return ok(job);
      }
      if (pathname === '/api/astelume/dsh/media/status/41') return ok(job);
      if (pathname === `/api/astelume/dsh/media/attempt/${job.attempt_id}`) {
        if (options.absent) return ok({ state: 'UNKNOWN', attempt_id: job.attempt_id });
        return ok({ state: job.state, attempt_id: job.attempt_id, kind, job });
      }
      if (pathname === '/api/astelume/dsh/media/download/41') {
        const headers = { 'content-type': options.type ?? job.content_type, 'content-disposition': 'attachment; filename="../../arbitrary.path"' };
        if (options.declaredBytes) headers['content-length'] = String(options.declaredBytes);
        return new Response(body, { headers });
      }
      throw new Error('Unexpected fixture request');
    });
    const store = async input => {
      files.push(input);
      const { data, name } = input;
      return { name, bytes: data.byteLength, attachmentId: options.corrupt ? hash('wrong') : hash(data) };
    };
    const attachments = {
      readImage: async ref => ({ ref, data: body }),
      saveImages: async inputs => inputs.map(input => ({ ...input, attachmentId: hash(input.data), bytes: input.data.length, height: 1, width: 1 })),
      saveFiles: async inputs => Promise.all(inputs.map(store)),
      saveFile: async input => {
        if (options.unsupported) throw Object.assign(new Error('provider failure'), { code: 'ATTACHMENT_FILES_UNSUPPORTED' });
        return store(input);
      },
    };
    if (options.singular || options.legacy || options.unsupported) delete attachments.saveFiles;
    if (options.legacy) delete attachments.saveFile;
    const state = new AstelumeState(api, vault);
    const images = new MediaService({ transport: api.imageTransport(), vault, attachments, admit: (signal, opts) => state.imageAdmission(signal, opts) });
    const operations = actions({ api, vault, state, images, device: { view: () => null }, lifetime: options.lifetime });
    const definitions = new Map(toolDefinitions(operations).map(item => [item.name, item]));
    const execute = (name, args) => definitions.get(`astelume_${name}`).execute(args, exec);
    const submit = (args = request(kind)) => execute(`${kind}_generate`, args);
    return { definitions, api, images, operations, vault, execute, submit };
  };
  const complete = () => Object.assign(job, { state: 'COMPLETED', downloadable: true, artifact_count: 1, native_quota: 0 });
  return { ...create(), create, job, device, row, doc, files, body, calls, complete, get record() { return record; },
    posts: () => calls.filter(call => call.method === 'POST') };
}

for (const kind of ['video', 'audio']) {
  test(`${kind} submit, GET polling, durable ${kind === 'audio' ? 'RC saveFile' : 'saveFiles'} references and replayable cards`, async () => {
    const f = serviceFixture(kind, { singular: kind === 'audio' });
    const catalog = await f.execute('media_catalog', { kind });
    assert.equal(catalog.catalog.length, 1); assert.equal(catalog.catalog[0].kind, kind);
    assert.equal((await f.execute('media_catalog', {})).catalog.length, 3);
    assert.deepEqual((await f.execute('image_catalog', {})).catalog.map(item => item.kind), ['image']);
    const result = await f.submit();
    const { intent_id, ...body } = request(kind);
    assert.deepEqual(f.posts()[0].body, body);
    assert.equal(result.attempt_id, f.posts()[0].attempt);
    assert.equal(result.id, 41); assert.equal(result.job_id, 41); assert.equal(result.state, 'SUBMITTED');
    assert.equal(result.group, 'base'); assert.equal(result.native_quota, null);
    assert.match(result.next, /astelume_media_get/);
    assert.equal(f.record.payload.image_attempts[result.attempt_id].kind, kind);
    assert.doesNotMatch(JSON.stringify(f.record.payload.image_attempts), /test fixture|fixture-(audio|video)-intent/);
    f.doc.config[`${kind}_generation`] = false;
    const restarted = f.create();
    f.job.state = 'RUNNING';
    const running = await restarted.execute('media_attempt', { attempt_id: result.attempt_id });
    assert.equal(running.state, 'RUNNING');
    await assert.rejects(() => restarted.execute('image_get', { id: result.id }), /MEDIA_JOB_KIND_MISMATCH/);
    await assert.rejects(() => restarted.execute('image_attempt', { attempt_id: result.attempt_id }), /MEDIA_JOB_KIND_MISMATCH/);
    f.complete();
    const done = await restarted.execute('media_get', { id: result.id });
    assert.equal(done.native_quota, 0); assert.equal(done.kind, kind); assert.equal(done.state, 'COMPLETED');
    assert.equal(f.files.length, 1); assert.deepEqual(f.files[0].data, f.body);
    const name = `astelume-41-1.${kind === 'audio' ? 'mp3' : 'mp4'}`;
    assert.equal(f.files[0].name, name);
    assert.deepEqual(done.files[0].attachment, { attachmentId: hash(f.body), name, bytes: f.body.byteLength });
    assert.ok(f.calls.some(call => call.path === '/api/astelume/dsh/media/download/41?index=0' && call.method === 'GET'));
    assert.doesNotMatch(JSON.stringify({ done, result, running }), /fixture-only-device-secret|sensitive text|private.invalid|idempotency|request_hash|intent_hash|arbitrary.path/i);
    const tool = restarted.definitions.get(`astelume_${kind}_generate`);
    const card = value => tool.presentResult(request(kind), {
      isError: false, content: tool.output.render(request(kind), value), meta: tool.output.presentationMeta(request(kind), value),
    });
    assert.match(card(result).content[0].text, kind === 'video' ? /4s/ : /sample/);
    const completed = card(done);
    assert.equal(completed.content[1].type, 'file'); assert.deepEqual(completed.content[1].attachment, done.files[0].attachment);
    assert.match(completed.content[0].text, /Job #41.*COMPLETED.*0 native quota/);
    f.doc.config[`${kind}_generation`] = true;
    assert.equal((await restarted.submit()).submitted, false);
    assert.equal(f.posts().length, 1);
    assert.deepEqual((await restarted.operations.status()).image_attempts, []);
    assert.equal((await restarted.operations.status()).media_attempts[0].kind, kind);
  });

  test(`${kind} disabled or cross-kind grant, expired capability and unauthorized local IDs fail before POST`, async () => {
    const f = serviceFixture(kind);
    const other = kind === 'video' ? 'audio' : 'video';
    f.doc.config.image_generation = true; f.doc.config[`${kind}_generation`] = false;
    await assert.rejects(() => f.submit(), /DISABLED_BY_USER/);
    f.doc.config[`${kind}_generation`] = true;
    await assert.rejects(() => f.submit(request(other)), /CAPABILITY_NOT_AUTHORIZED/);
    f.doc.config.enabled_models = ['model-image'];
    await assert.rejects(() => f.submit(), /CAPABILITY_NOT_AUTHORIZED/);
    f.doc.config.enabled_models = null;
    f.record.payload.prefs = { [`${kind}_models`]: ['invalid'] };
    await assert.rejects(() => f.submit(), /CAPABILITY_NOT_AUTHORIZED/);
    f.record.payload.prefs = {};
    f.row.valid_until = 1;
    await assert.rejects(() => f.submit(), /CAPABILITY_NOT_AUTHORIZED/);
    f.device.scopes = ['catalog:read'];
    await assert.rejects(() => f.execute('media_get', { id: 41 }), /DSH_SCOPE_REQUIRED/);
    await assert.rejects(() => f.execute('media_attempt', { attempt_id: hash('missing') }), /DSH_SCOPE_REQUIRED/);
    assert.equal(f.posts().length, 0); assert.equal(f.record.payload.image_attempts, undefined);
  });

  test(`${kind} unknown outcome persists after restart, missing evidence, replay and replacement intent`, async () => {
    const f = serviceFixture(kind, { unknown: true, absent: true });
    const unknown = await f.submit();
    assert.equal(unknown.state, 'UNKNOWN'); assert.equal(unknown.replay_blocked, true);
    assert.equal(unknown.attempt_id, f.posts()[0].attempt);
    assert.doesNotMatch(JSON.stringify(unknown), /private transport failure|fixture-only-device-secret/);
    const restarted = f.create();
    assert.equal((await restarted.submit()).submitted, false);
    const checked = await restarted.execute('media_attempt', { attempt_id: unknown.attempt_id });
    assert.equal(checked.state, 'UNKNOWN');
    await assert.rejects(() => restarted.submit({ ...request(kind), intent_id: 'another-intent-id-0001' }), /UNKNOWN_ATTEMPT_FROZEN/);
    await assert.rejects(() => restarted.submit({ ...request(kind), prompt: 'different paid request' }), /INTENT_CONFLICT/);
    f.doc.config.image_generation = true;
    await assert.rejects(() => restarted.execute('image_generate', request('image')), /UNKNOWN_ATTEMPT_FROZEN/);
    await assert.rejects(() => restarted.execute('image_generate', { ...request('image'), intent_id: request(kind).intent_id }), /INTENT_CONFLICT/);
    assert.equal(f.posts().length, 1);
  });
}

test('DSH RC sha256-prefixed file and image IDs survive native storage without permitting URI references', async () => {
  const data = Buffer.from('offline');
  const attachmentId = 'sha256:' + hash(data);
  const service = new MediaService({
    transport: { download: async (_, __, ___, ____, kind) => ({ mediaType: kind === 'image' ? 'image/webp' : 'audio/mpeg', data }) },
    attachments: {
      saveFile: async ({ name }) => ({ name, bytes: data.length, attachmentId }),
      saveImages: async ([{ name, mediaType }]) => [{ name, mediaType, bytes: data.length, attachmentId, width: 1, height: 1 }],
    },
  });
  for (const kind of ['image', 'audio']) {
    const job = { kind, id: 7, state: 'COMPLETED', downloadable: true, artifact_count: 1 };
    const result = await service.attach(job);
    assert.equal(result.attachment_error, undefined);
    assert.equal((result.files ?? result.images)[0].attachment.attachmentId, attachmentId);
  }
  for (const id of ['sha256:short', 'sha256:' + hash('other'), 'file:///example', '../example']) {
    service.attachments.saveFile = async ({ name }) => ({ name, bytes: data.length, attachmentId: id });
    await assert.rejects(() => service.saveFile({ name: 'clip.mp3', data }), /INVALID_FILE_ATTACHMENT/);
  }
});

test('WebP references require a server offer and a durable host image', async () => {
  const f = serviceFixture('video');
  f.row.mode = 'image_to_video'; f.row.max_reference_images = 1;
  const image = { attachmentId: 'sha256:' + hash(f.body), mediaType: 'image/webp', bytes: f.body.length, width: 1, height: 1 };
  await assert.rejects(() => f.submit({ ...request('video'), image }), /IMAGE_REFERENCE_FORMAT_UNSUPPORTED/);
  f.row.reference_formats = ['image/jpeg', 'image/png', 'image/webp'];
  for (const id of ['file://payload', 'sha256:bad', '../file', '..']) {
    await assert.rejects(() => f.submit({ ...request('video'), image: { ...image, attachmentId: id } }), /INVALID_IMAGE_REFERENCE/);
  }
  assert.equal(f.posts().length, 0);
  await f.submit({ ...request('video'), image });
  assert.equal(f.posts()[0].body.image, 'data:image/webp;base64,' + f.body.toString('base64'));
});

test('video sizing, duration, reference and audio voice, format and speed are capability-bound', async () => {
  const video = serviceFixture('video');
  for (const patch of [{ seconds: 0 }, { seconds: 2 }, { seconds: 4.1 }, { seconds: '4' }, { size: '1920x1080' },
    { aspect_ratio: '9:16' }, { aspect_ratio: '4:3' }, { n: 2 }, { voice: 'sample' }, { image: {} }, { prompt: 'x'.repeat(4001) }]) {
    await assert.rejects(() => video.submit({ ...request('video'), ...patch }), /NOT_DECLARED|INVALID_|MISMATCH/);
  }
  video.row.mode = 'image_to_video'; video.row.max_reference_images = 1;
  const ref = { attachmentId: hash(video.body), mediaType: 'image/png', bytes: video.body.byteLength, width: 1, height: 1 };
  await assert.rejects(() => video.submit(), /IMAGE_REFERENCE_REQUIRED/);
  await assert.rejects(() => video.submit({ ...request('video'), images: [ref, ref] }), /INVALID_IMAGE_REFERENCES/);
  await assert.rejects(() => video.submit({ ...request('video'), image: ref, images: [ref] }), /INVALID_IMAGE_REFERENCES/);
  assert.equal(video.posts().length, 0);
  await video.submit({ ...request('video'), image: ref });
  assert.equal(video.posts()[0].body.image, `data:image/png;base64,${video.body.toString('base64')}`);
  const audio = serviceFixture('audio');
  for (const patch of [{ voice: 'other' }, { voice: null }, { speed: 0 }, { speed: NaN }, { format: 'flac' },
    { seconds: 4 }, { size: '1280x720' }, { image: ref }, { mask: ref }, { prompt: '中'.repeat(3000) }]) {
    await assert.rejects(() => audio.submit({ ...request('audio'), ...patch }), /NOT_DECLARED|INVALID_/);
  }
  assert.equal(audio.posts().length, 0);
  const music = mediaCatalog({ success: true, data: [{ ...audio.row, mode: 'music', voices: null, speeds: null, formats: null }] })[0];
  const { voice, speed, format, ...musicInput } = request('audio');
  assert.deepEqual(validateMediaInput(musicInput, music), { prompt: musicInput.prompt, capability_id: music.id });
  assert.throws(() => validateMediaInput(request('audio'), music), /AUDIO_INPUT_NOT_DECLARED/);
});

test('bounded, MIME-specific download handles every approved content type and refuses unsafe paths', async () => {
  const credentials = { key: async () => 'fixture-only' }; const urls = [];
  let type; let size = 10; let body = 'small';
  const api = new SiteApi(credentials, async (url, init) => {
    urls.push(url); assert.equal(init.method, 'GET');
    return new Response(body, { headers: { 'content-type': type, 'content-length': String(size) } });
  });
  const download = (kind, index = 0) => api.imageTransport().download(2, index, exec.signal, undefined, kind);
  for (const kind of MEDIA_KINDS) for (const mime of MEDIA_TYPES[kind]) {
    type = `${mime}; charset=binary`;
    assert.equal((await download(kind)).mediaType, mime);
    assert.equal(new URL(urls.at(-1)).search, kind === 'image' ? '?artifact=0' : '?index=0');
    for (const other of MEDIA_KINDS.filter(x => x !== kind)) await assert.rejects(() => download(other), /UNSUPPORTED_.*_CONTENT/);
  }
  for (type of ['text/html', 'application/octet-stream', 'image/svg+xml', 'video/mp4, text/html', 'audio/x-ms-wma']) {
    for (const kind of MEDIA_KINDS) await assert.rejects(() => download(kind), /UNSUPPORTED_.*_CONTENT/);
  }
  type = 'audio/mpeg'; size = MAX_ARTIFACT_BYTES + 1;
  await assert.rejects(() => download('audio'), /AUDIO_CONTENT_TOO_LARGE/);
  size = 0; body = '';
  await assert.rejects(() => download('audio'), /EMPTY_AUDIO_CONTENT/);
  // Enforce the streamed limit independently of missing/incorrect length.
  const chunk = new Uint8Array(1024 * 1024); let cancelled;
  body = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel() { cancelled = true; } });
  await assert.rejects(() => download('audio'), /AUDIO_CONTENT_TOO_LARGE/);
  assert.equal(cancelled, true);
  const before = urls.length;
  for (const index of [-1, 64, 0.2, '../', '1&redirect=bad']) await assert.rejects(() => download('audio', index), /INVALID_MEDIA_ARTIFACT/);
  for (const path of ['download/2?index=0&destination=bad', 'download/2?index=900', 'status/0', 'attempt/AB']) {
    await assert.rejects(() => api.request(`/api/astelume/dsh/media/${path}`), /UNAPPROVED_ENDPOINT/);
  }
  assert.equal(urls.length, before);
});

test('unsupported attachment stores, wrong MIME, digest mismatch and oversized responses preserve successful jobs', async () => {
  for (const [options, code] of [
    [{ legacy: true }, 'ATTACHMENT_FILES_UNSUPPORTED'], [{ unsupported: true }, 'ATTACHMENT_FILES_UNSUPPORTED'],
    [{ type: 'image/png' }, 'UNSUPPORTED_VIDEO_CONTENT'], [{ corrupt: true }, 'INVALID_FILE_ATTACHMENT'],
    [{ declaredBytes: MAX_ARTIFACT_BYTES + 1 }, 'VIDEO_CONTENT_TOO_LARGE'],
  ]) {
    const f = serviceFixture('video', options);
    f.complete();
    const result = await f.submit();
    assert.equal(result.state, 'COMPLETED'); assert.equal(result.attachment_error, code);
    assert.deepEqual(result.files, []); assert.equal(result.replay_blocked, true);
    assert.match(result.next, /astelume_media_get/);
    if (options.legacy) {
      assert.ok(f.calls.every(call => !call.path.includes('download')));
      assert.match(result.next, /GET \/api\/astelume\/dsh\/media\/download\/41\?index=0/);
    }
    assert.equal((await f.create().submit()).submitted, false);
    assert.equal(f.posts().length, 1);
  }
});

test('unload aborts the operation with an active execution signal and never starts paid submission', async () => {
  const lifetime = new AbortController(); const f = serviceFixture('video', { lifetime: lifetime.signal });
  lifetime.abort();
  await assert.rejects(() => f.submit(), /aborted|CANCELLED/i);
  assert.equal(f.posts().length, 0); assert.equal(f.record.payload.image_attempts, undefined);
});

test('wrong modality or inconsistent attempt response freezes the job and GET cannot rebind a reservation', async () => {
  const f = serviceFixture('audio', { wrongKind: true });
  const result = await f.submit();
  assert.equal(result.state, 'UNKNOWN'); assert.equal(result.error, 'MEDIA_JOB_KIND_MISMATCH');
  f.job.kind = 'video';
  await assert.rejects(() => f.execute('media_get', { id: 41 }), /MEDIA_ATTEMPT_KIND_MISMATCH/);
  assert.equal(f.record.payload.image_attempts[result.attempt_id].state, 'UNKNOWN');
  assert.equal(f.posts().length, 1);
});

test('all tools are independent and replay pure generic cards with safe summaries and durable image previews', async () => {
  const calls = [];
  const definitions = toolDefinitions(new Proxy({}, { get(_, key) { calls.push(key); throw new Error('unexpected operation in presenter'); } }));
  assert.equal(definitions.length, 10);
  const ref = Object.freeze({ attachmentId: hash('image'), bytes: 5, mediaType: 'image/png', width: 1, height: 1, name: 'fixture.png' });
  const args = Object.freeze({ action: 'read_health', prompt: 'private prompt' });
  for (const tool of definitions) {
    assert.equal(tool.host, 'independent');
    const value = Object.freeze(tool.name.endsWith('_catalog') ? { catalog: [offers()[0]] } :
      tool.name.endsWith('_settings') ? { health: [{ model: 'm', group: 'base' }] } :
      { id: 3, attempt_id: hash('test'), model: 'm', group: 'base', state: 'COMPLETED', images: [{ attachment: ref }], native_quota: 12 });
    const result = Object.freeze({ content: tool.output.render(args, value), meta: tool.output.presentationMeta(args, value), isError: false });
    const call = tool.presentCall(args); const view = tool.presentResult(args, result);
    assert.equal(call.card, 'generic'); assert.equal(view.card, 'generic');
    assert.equal(call.kind, tool.name.endsWith('_settings') ? 'read' : tool.name.endsWith('_generate') ? 'other' : 'fetch');
    assert.deepEqual(call, tool.presentCall(structuredClone(args)));
    assert.deepEqual(view, tool.presentResult(structuredClone(args), structuredClone(result)));
    assert.deepEqual(view, tool.presentResult(args, { content: result.content, isError: false }));
    if (tool.name === 'astelume_image_generate') {
      assert.deepEqual(view.content[1], { type: 'image', attachment: ref });
      assert.match(view.content[0].text, /12 native quota/);
    }
    const failed = tool.presentResult(args, { isError: true, content: [{ type: 'text', text: 'private transport failure' }] });
    assert.doesNotMatch(JSON.stringify({ call, view, failed }), /private/);
    assert.doesNotThrow(() => tool.presentResult(undefined, { content: [{ type: 'text', text: 'invalid-json' }] }));
  }
  assert.deepEqual(calls, []);
});

test('settings exposes read_usage and read_health without sharing consent, grant or user-only actions', async () => {
  const health = [{ model: 'm', group: 'base', samples: 2, ttft_ms: 90, status: 'green', success_rate: 1, last_error: null }];
  const logs = [];
  const operations = {
    status: async () => ({ connected: true, health, pending: { device_code: 'private' }, preferences_write: { connection: 'private' },
      config: { version: 4, config: baseConfig() }, api_key: 'private' }),
    usage: async ({ range }, signal) => { logs.push([range, signal]); return { range, available: true, totals: { quota: 10, requests: 2 } }; },
  };
  const settings = toolDefinitions(operations).find(tool => tool.name === 'astelume_settings');
  assert.deepEqual(await settings.execute({ action: 'read_health' }, exec), { health });
  assert.doesNotMatch(JSON.stringify(await settings.execute({ action: 'read' }, exec)), /private|device_code|api_key/);
  for (const range of ['day', 'week', 'month']) {
    assert.equal((await settings.execute({ action: 'read_usage', range }, exec)).range, range);
    assert.deepEqual(logs.at(-1), [range, exec.signal]);
  }
  for (const action of ['mediaSettings', 'mediaEnablePrepare', 'localResetConfirm', 'start']) {
    await assert.rejects(() => settings.execute({ action }, exec), /INVALID_TOOL_ARGUMENTS/);
  }
});

test('concurrent calls sharing an intent issue one POST and expose only the same attempt hash', async () => {
  const f = serviceFixture('video');
  const attempts = await Promise.all([f.submit(), f.submit(), f.submit()]);
  assert.equal(f.posts().length, 1);
  assert.deepEqual(new Set(attempts.map(row => row.attempt_id)), new Set([f.posts()[0].attempt]));
  assert.equal(attempts.filter(row => row.submitted === false).length, 2);
  assert.equal(Object.keys(f.record.payload.image_attempts).length, 1);
});

test('a narrowed local offer list during reference loading blocks reservation and transport', async () => {
  const f = serviceFixture('video');
  f.row.mode = 'image_to_video'; f.row.max_reference_images = 1;
  f.images.attachments.readImage = async ref => {
    await f.vault.savePrefs({ video_models: [] }, await f.vault.record());
    return { ref, data: f.body };
  };
  const image = { attachmentId: hash(f.body), mediaType: 'image/png', bytes: f.body.length, width: 1, height: 1 };
  await assert.rejects(() => f.submit({ ...request('video'), image }), /MEDIA_PREFERENCES_CHANGED/);
  assert.equal(f.posts().length, 0); assert.equal(f.record.payload.image_attempts, undefined);
});

test('an ambiguous opt-out locks the local kind until explicit recovery, leaving other kinds available', async t => {
  const f = await preferencesFixture(t);
  await f.enable('video'); await f.enable('audio');
  f.faults.unknown = true;
  assert.equal((await f.save({ ...f.draft('video'), enabled: false })).statusCode, 503);
  assert.deepEqual(f.active(), ['audio']);
  assert.deepEqual(f.host.record.payload.prefs.video_models, []);
  assert.equal(f.host.record.payload.prefs.audio_models, null);
});

test('private upstream fields and storage error text cannot enter native tool results or replay cards', async () => {
  const f = serviceFixture('audio', { echoKey: true });
  const result = await f.submit();
  assert.equal(result.state, 'UNKNOWN'); assert.equal(result.error, 'PRIVATE_MEDIA_RESULT');
  assert.equal(result.attempt_id, f.posts()[0].attempt);
  assert.doesNotMatch(JSON.stringify(result), /[0-9a-f]{8}-[0-9a-f]{4}-|quota_source/);
  const defs = toolDefinitions({
    status: async () => ({ account: { display_name: 'sk-fixture-only' } }),
    mediaGet: async () => { throw new Error('private storage error and device_code'); },
  });
  await assert.rejects(() => defs[0].execute({ action: 'read' }, exec), { code: 'PRIVATE_TOOL_RESULT' });
  await assert.rejects(() => defs.find(def => def.name === 'astelume_media_get').execute({ id: 5 }, exec), { message: 'TOOL_OPERATION_FAILED' });
  const bad = { content: [{ type: 'file', attachment: { device_code: 'private' } }] };
  assert.doesNotMatch(JSON.stringify(defs[0].presentResult({}, bad)), /private|device_code/);
});
