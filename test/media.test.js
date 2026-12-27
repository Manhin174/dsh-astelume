import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ImageService, imageCatalog } from '../src/media.js';
import { Vault } from '../src/vault.js';
import { renderResult, registerTools, toolDefinitions } from '../src/tools.js';

// One synthetic 1×1 PNG. No network, supplier credentials, or generation.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcXQAAAAASUVORK5CYII=', 'base64');
const capability = { id: 'native-image-fixture', kind: 'image', model: 'fixture-image', group: 'safe', mode: 'generate',
  sizes: ['1024x1024'], valid_until: 4102444800, pricing_mode: 'native_usage', pricing_source: 'current_native_pricing' };
const hash = value => createHash('sha256').update(value).digest('hex');
const intent = 'user-request-image-0001';
const expectedAttempt = hash(hash(`dsh:9:${intent}`));
const job = (attempt_id = expectedAttempt) => ({ id: 7, attempt_id, capability_id: capability.id, kind: 'image', model: capability.model,
  state: 'SUCCESS', downloadable: true, artifact_count: 1, max_quota: 0, native_quota: null });

function fixture(options = {}) {
  let record = { kind: 'grant', payload: { api_key: 'unit-only-media-fixture', device_id: 9 } };
  const credentials = { readRecord: async () => structuredClone(record), modifyRecord: async (_, mutate) => {
    const next = await mutate(structuredClone(record));
    if (next !== undefined) record = JSON.parse(JSON.stringify(next));
    return structuredClone(record);
  } };
  const vault = new Vault(credentials, 'unit-only-media-record');
  const calls = []; const saved = [];
  const ref = { attachmentId: hash(png), mediaType: 'image/png', bytes: png.byteLength, width: 1, height: 1, name: 'fixture.png' };
  const transport = {
    catalog: async () => { calls.push('catalog'); return { success: true, data: [capability] }; },
    submit: async (body, key) => { calls.push(['POST', body, key]); if (options.unknown) throw new Error('raw-private-upstream-error'); return job(hash(key)); },
    get: async id => { calls.push(['GET', id]); return job(); },
    attempt: async attempt_id => { calls.push(['ATTEMPT_GET', attempt_id]); return { success: true, data: { attempt_id, state: options.absent ? 'UNKNOWN' : 'COMPLETED', ...(options.absent ? {} : { job: job(attempt_id) }) } }; },
    download: async (id, index) => { calls.push(['DOWNLOAD_GET', id, index]); if (options.downloadError) throw new Error('raw-private-download-error'); return { data: png, mediaType: 'image/png' }; },
  };
  const attachments = {
    async readImage(input) { assert.deepEqual(input, ref); return { ref, data: png }; },
    async saveImages(inputs) { assert.equal(inputs[0].mediaType, 'image/png'); assert.deepEqual(inputs[0].data, png); saved.push(inputs); return inputs.map(() => ref); },
    imageHostPath: () => 'F:/unit-only-attachments/fixture.png',
  };
  const admit = async () => ({ local: await vault.record(), config: { enabled_models: null, image_generation: options.enabled !== false } });
  const create = () => new ImageService({ transport, vault: new Vault(credentials, 'unit-only-media-record'), attachments, admit });
  return { service: create(), create, calls, saved, ref, transport, vault, credentials, attachments, get record() { return record; },
    args: { intent_id: intent, capability_id: capability.id, prompt: 'Synthetic fixture only', size: '1024x1024' } };
}

test('current authorized native_usage image catalog retains unknown price and only declared parameters', () => {
  const [row] = imageCatalog({ success: true, data: [capability] });
  assert.equal(row.max_quota, null); assert.equal(row.pricing_mode, 'native_usage');
  assert.deepEqual(row.counts, [1]); assert.deepEqual(row.qualities, []); assert.equal(row.supports_mask, false);
  assert.deepEqual(imageCatalog({ success: true, data: [{ ...capability, valid_until: 1 }] }), []);
  assert.throws(() => imageCatalog({ success: true, data: [{ ...capability, pricing_mode: 'bounded' }] }), /INVALID_IMAGE_PRICING/);
});

test('real image service submits once then stores DSH attachments without inventing usage', async () => {
  const f = fixture();
  const result = await f.service.submit(f.args);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1); assert.equal(result.state, 'SUCCESS');
  assert.equal(result.native_quota, null); assert.equal(result.max_quota, null); assert.match(result.pricing_note, /unknown is not zero/);
  assert.deepEqual(result.images[0].attachment, f.ref); assert.equal(f.saved.length, 1);
  assert.equal(renderResult({}, result).at(-1).type, 'image');
  assert.doesNotMatch(JSON.stringify(result), /unit-only-media-fixture|b64_json|data:image|api_key/);
  const replay = await f.create().submit(f.args);
  assert.equal(replay.replay_blocked, true); assert.equal(replay.submitted, false);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
  await assert.rejects(() => f.service.submit({ ...f.args, prompt: 'Changed request with same intent' }), /IMAGE_INTENT_CONFLICT/);
});

test('network unknown remains frozen across module restart, absent attempt and changed intent', async () => {
  const f = fixture({ unknown: true, absent: true });
  const first = await f.service.submit(f.args);
  assert.equal(first.state, 'UNKNOWN'); assert.equal(first.attempt_id, hash(f.calls.find(call => call[0] === 'POST')[2]));
  assert.equal(first.submitted, null); assert.doesNotMatch(JSON.stringify(first), /raw-private/);
  const restart = f.create(); const repeated = await restart.submit(f.args);
  assert.equal(repeated.replay_blocked, true);
  const absence = await restart.attempt({ attempt_id: first.attempt_id });
  assert.equal(absence.state, 'UNKNOWN'); assert.equal(absence.replay_blocked, true);
  await assert.rejects(() => restart.submit({ ...f.args, intent_id: 'replacement-intent-0002' }), /IMAGE_UNKNOWN_ATTEMPT_FROZEN/);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
  assert.equal(f.record.payload.image_attempts[first.attempt_id].state, 'UNKNOWN');
});

test('image disabled, unsupported quality/count and reference fail before paid transport', async () => {
  const disabled = fixture({ enabled: false }); await assert.rejects(() => disabled.service.submit(disabled.args), /IMAGE_DISABLED_BY_USER/);
  const f = fixture();
  for (const [patch, error] of [[{ quality: 'high' }, /IMAGE_QUALITY_NOT_DECLARED/], [{ n: 2 }, /IMAGE_COUNT_NOT_DECLARED/],
    [{ image: f.ref }, /IMAGE_INPUT_NOT_DECLARED/], [{ surprise: true }, /INVALID_IMAGE_REQUEST/]]) {
    await assert.rejects(() => f.service.submit({ ...f.args, ...patch }), error);
  }
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0);
});

test('edit/reference serializes verified DSH image bytes, not paths or arbitrary URLs', async () => {
  const f = fixture(); f.transport.catalog = async () => ({ success: true, data: [{ ...capability, mode: 'edit', supports_mask: true, max_reference_images: 2, qualities: ['high'], max_count: 2 }] });
  await f.service.submit({ ...f.args, image: f.ref, mask: f.ref, quality: 'high', n: 2 });
  const body = f.calls.find(call => call[0] === 'POST')[1];
  assert.equal(body.image, `data:image/png;base64,${png.toString('base64')}`); assert.equal(body.mask, body.image);
  assert.equal(body.quality, 'high'); assert.equal(body.n, 2);
  const g = fixture(); g.transport.catalog = async () => ({ success: true, data: [{ ...capability, mode: 'reference' }] });
  await assert.rejects(() => g.service.submit({ ...g.args, image: 'https://internal.invalid/image' }), /IMAGE_REFERENCE_REQUIRED/);
});

test('get and attempt only read and failed attachment retrieval never changes paid job success', async () => {
  const f = fixture({ downloadError: true });
  const result = await f.service.get({ id: 7 });
  assert.equal(result.state, 'SUCCESS'); assert.equal(result.attachment_error, 'IMAGE_ATTACHMENT_FAILED');
  const byAttempt = await f.service.attempt({ attempt_id: expectedAttempt }); assert.equal(byAttempt.state, 'SUCCESS');
  assert.equal(f.calls.some(call => call[0] === 'POST'), false);
  assert.doesNotMatch(JSON.stringify(result), /raw-private/);
});

test('actual tool registrations share operations and expose no user-authority actions', async () => {
  const calls = [];
  const operations = Object.fromEntries(['status', 'refresh', 'toolConfig', 'routingProposal', 'routing', 'imageCatalog', 'imageSubmit', 'imageGet', 'imageAttempt']
    .map(name => [name, async (...args) => { calls.push([name, ...args]); return { operation: name }; }]));
  const registered = new Map(); const disposers = [];
  const update = registerTools({ tools: { register: definition => { registered.set(definition.name, definition); return () => registered.delete(definition.name); } },
    effect: factory => disposers.push(factory()) }, operations);
  assert.equal(registered.size, 7);
  assert.equal(registered.has('astelume_image_generate'), false);
  update(true); update(true);
  assert.equal(registered.size, 8);
  assert.deepEqual([...registered.keys()].sort(), toolDefinitions(operations).map(definition => definition.name).filter(name => !/_(video|audio)_generate$/.test(name)).sort());
  update(false);
  assert.equal(registered.has('astelume_image_generate'), false);
  assert.equal(registered.has('astelume_image_get'), true);
  update(true);
  const exec = { signal: new AbortController().signal };
  await registered.get('astelume_settings').execute({ action: 'save_preferences', version: 4, config: { image_generation: true } }, exec);
  assert.equal(calls[0][0], 'toolConfig');
  await registered.get('astelume_image_get').execute({ id: 7 }, exec); assert.equal(calls.at(-1)[0], 'imageGet');
  for (const name of ['approve', 'authorize', 'localResetConfirm', 'start', 'forget']) assert.equal([...registered.keys()].some(key => key.includes(name)), false);
  for (const dispose of disposers) dispose(); assert.equal(registered.size, 0);
});

for (const [mode, maxReferences, maxCount] of [['edit', 16, 1], ['reference', 14, 2], ['edit', 1, 10]]) {
  test(`${mode} sends exact ${maxReferences} references with independent n<=${maxCount} and rejects cap+1`, async () => {
    const f = fixture();
    f.transport.catalog = async () => ({ data: [{ ...capability, mode, max_reference_images: maxReferences, max_count: maxCount }], success: true });
    const args = { ...f.args, images: Array(maxReferences).fill(f.ref), n: maxCount };
    await assert.rejects(() => f.service.submit({ ...args, images: Array(maxReferences + 1).fill(f.ref) }), /INVALID_IMAGE_REFERENCES/);
    await assert.rejects(() => f.service.submit({ ...args, n: maxCount + 1 }), /IMAGE_COUNT_NOT_DECLARED/);
    await assert.rejects(() => f.service.submit({ ...args, image: f.ref }), /INVALID_IMAGE_REFERENCES/);
    assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0);
    await f.service.submit(args);
    const posts = f.calls.filter(call => call[0] === 'POST');
    assert.equal(posts.length, 1); assert.equal(posts[0][1].images.length, maxReferences); assert.equal(posts[0][1].n, maxCount);
    assert.ok(posts[0][1].images.every(value => value === `data:image/png;base64,${png.toString('base64')}`));
  });
}

test('catalog rejects invalid reference/count/expiry bounds and expired capabilities cannot submit', async () => {
  for (const [field, values, code] of [
    ['max_reference_images', [NaN, Infinity, -1, 0.5, 17], /INVALID_IMAGE_REFERENCES/],
    ['max_count', [NaN, Infinity, -1, 0, 1.5, 11], /INVALID_IMAGE_COUNTS/],
    ['valid_until', [NaN, Infinity, -1, 0, 1.5], /INVALID_IMAGE_EXPIRY/],
  ]) for (const value of values) assert.throws(() => imageCatalog({ success: true, data: [{ ...capability, [field]: value }] }), code);
  const f = fixture(); f.transport.catalog = async () => ({ success: true, data: [{ ...capability, valid_until: 1 }] });
  await assert.rejects(() => f.service.submit(f.args), /IMAGE_CAPABILITY_NOT_AUTHORIZED/);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0);
});

test('n stays an integer <=10 and generate rejects every reference form even with a declared reference cap', async () => {
  const f = fixture(); f.transport.catalog = async () => ({ success: true, data: [{ ...capability, max_reference_images: 16, max_count: 10 }] });
  for (const n of [NaN, Infinity, -1, 0, 1.5, 11, 16]) await assert.rejects(() => f.service.submit({ ...f.args, n }), /IMAGE_COUNT_NOT_DECLARED/);
  for (const patch of [{ image: f.ref }, { images: [f.ref] }, { mask: f.ref }]) {
    await assert.rejects(() => f.service.submit({ ...f.args, ...patch }), /IMAGE_INPUT_NOT_DECLARED/);
  }
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0);
});

test('explicit zero reference capability rejects the single-image shorthand', async () => {
  const f = fixture(); f.transport.catalog = async () => ({ success: true, data: [{ ...capability, mode: 'edit', max_reference_images: 0 }] });
  await assert.rejects(() => f.service.submit({ ...f.args, image: f.ref }), /INVALID_IMAGE_REFERENCES/);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0);
});

test('reference bytes, PNG/JPEG formats and attachment verification remain mandatory', async () => {
  const f = fixture(); f.transport.catalog = async () => ({ success: true, data: [{ ...capability, mode: 'edit' }] });
  for (const patch of [{ bytes: 4 * 1024 * 1024 + 1 }, { mediaType: 'image/webp' }, { mediaType: 'image/gif' }, { width: 0 }]) {
    await assert.rejects(() => f.service.submit({ ...f.args, image: { ...f.ref, ...patch } }), /INVALID_IMAGE_REFERENCE|IMAGE_REFERENCE_FORMAT_UNSUPPORTED/);
  }
  f.attachments.readImage = async () => ({ ref: f.ref, data: new Uint8Array(4 * 1024 * 1024 + 1) });
  await assert.rejects(() => f.service.submit({ ...f.args, image: f.ref }), /IMAGE_REFERENCE_TOO_LARGE/);
  f.attachments.readImage = async () => ({ ref: { ...f.ref, mediaType: 'image/webp' }, data: png });
  await assert.rejects(() => f.service.submit({ ...f.args, image: f.ref }), /IMAGE_REFERENCE_FORMAT_UNSUPPORTED/);
  // readImage is the inspected authority for ID/byte/dimension verification; a rejected reference must never reach POST.
  f.attachments.readImage = async () => { throw new Error('unit-only dimension verification failure'); };
  await assert.rejects(() => f.service.submit({ ...f.args, image: { ...f.ref, width: 8193 } }), /IMAGE_REFERENCE_UNAVAILABLE/);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 0); assert.equal(f.record.payload.image_attempts, undefined);
});

test('no-job NOT_SUBMITTED is persisted across a new Vault and never replays its old intent', async () => {
  const f = fixture({ unknown: true }); const first = await f.service.submit(f.args);
  f.transport.attempt = async attempt_id => { f.calls.push(['ATTEMPT_GET', attempt_id]); return { attempt_id, state: 'NOT_SUBMITTED' }; };
  const result = await f.create().attempt({ attempt_id: first.attempt_id });
  assert.equal(result.state, 'NOT_SUBMITTED'); assert.equal(result.replay_blocked, true); assert.equal(Object.hasOwn(result, 'id'), false);
  const restart = new Vault(f.credentials, 'unit-only-media-record'); const [saved] = await restart.imageAttempts();
  assert.equal(saved.state, 'NOT_SUBMITTED'); assert.equal(saved.attempt_id, first.attempt_id); assert.equal(Object.hasOwn(saved, 'id'), false);
  const replay = await f.create().submit(f.args);
  assert.equal(replay.submitted, false); assert.equal(replay.replay_blocked, true); assert.equal(replay.state, 'NOT_SUBMITTED');
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
  assert.doesNotMatch(JSON.stringify(result), /api_key|request_hash|intent_hash|unit-only-media-fixture/);
});

test('no-job observation rejects wrong hashes and malformed states without writes; missing reservation remains absent', async () => {
  const f = fixture({ unknown: true }); const first = await f.service.submit(f.args); const before = structuredClone(f.record);
  for (const document of [{ attempt_id: hash('wrong-attempt'), state: 'NOT_SUBMITTED' }, { attempt_id: first.attempt_id, state: 'invalid' }]) {
    f.transport.attempt = async () => document;
    await assert.rejects(() => f.service.attempt({ attempt_id: first.attempt_id }), /IMAGE_ATTEMPT_MISMATCH|INVALID_IMAGE_STATE/);
    assert.deepEqual(f.record, before);
  }
  const g = fixture(); const original = structuredClone(g.record);
  g.transport.attempt = async attempt_id => ({ attempt_id, state: 'NOT_SUBMITTED' });
  await g.service.attempt({ attempt_id: hash('unreserved') }); assert.deepEqual(g.record, original);
  assert.equal(g.calls.filter(call => call[0] === 'POST').length, 0); assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
});

for (const [label, replacement] of [['owner', { api_key: 'unit-only-other-owner' }], ['device', { device_id: 10 }]]) {
  test(`late no-job evidence cannot write a replacement ${label} grant`, async () => {
    const f = fixture({ unknown: true }); const first = await f.service.submit(f.args);
    let release; let started; const response = new Promise(resolve => { release = resolve; }); const entered = new Promise(resolve => { started = resolve; });
    f.transport.attempt = async (attempt_id, signal, expected) => {
      assert.equal(expected.api_key, 'unit-only-media-fixture'); started(); await response; return { attempt_id, state: 'NOT_SUBMITTED' };
    };
    const pending = f.service.attempt({ attempt_id: first.attempt_id }); const rejected = assert.rejects(pending, /CONNECTION_CHANGED/);
    await entered;
    await f.credentials.modifyRecord('unit-only-media-record', async record => ({ ...record, payload: { ...record.payload, ...replacement } }));
    const before = structuredClone(f.record); release(); await rejected;
    assert.deepEqual(f.record, before); assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
  });
}

test('no-job storage failure cannot report recovered evidence and GET retry never adds a POST', async () => {
  const f = fixture({ unknown: true }); const first = await f.service.submit(f.args); const before = structuredClone(f.record);
  f.transport.attempt = async attempt_id => ({ attempt_id, state: 'NOT_SUBMITTED' });
  const modify = f.credentials.modifyRecord; let writes = 0;
  f.credentials.modifyRecord = async (_, mutate) => { await mutate(structuredClone(f.record)); writes++; throw new Error('unit-only storage unavailable'); };
  await assert.rejects(() => f.create().attempt({ attempt_id: first.attempt_id }), /unit-only storage unavailable/);
  assert.equal(writes, 1); assert.deepEqual(f.record, before);
  const stillFrozen = (await new Vault(f.credentials, 'unit-only-media-record').imageAttempts())[0]; assert.equal(stillFrozen.state, 'UNKNOWN');
  f.credentials.modifyRecord = modify;
  await f.create().attempt({ attempt_id: first.attempt_id }); await f.create().submit(f.args);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
});

test('negative proof cannot replace a claimed unknown job or enable another POST', async () => {
  const f = fixture({ unknown: true }); const first = await f.service.submit(f.args);
  f.transport.attempt = async attempt_id => ({ attempt_id, state: 'UNKNOWN', job: { ...job(attempt_id), state: 'UNKNOWN', downloadable: false } });
  await f.service.attempt({ attempt_id: first.attempt_id });
  assert.equal(f.record.payload.image_attempts[first.attempt_id].id, 7);
  const before = structuredClone(f.record);
  for (const withJob of [false, true]) {
    f.transport.attempt = async attempt_id => ({ attempt_id, state: 'NOT_SUBMITTED', ...(withJob ? { job: { ...job(attempt_id), state: 'NOT_SUBMITTED', downloadable: false } } : {}) });
    await assert.rejects(() => f.create().attempt({ attempt_id: first.attempt_id }), /IMAGE_ATTEMPT_CONFLICT/);
    assert.deepEqual(f.record, before);
  }
  await assert.rejects(() => f.create().submit({ ...f.args, intent_id: 'replacement-intent-0002' }), /IMAGE_UNKNOWN_ATTEMPT_FROZEN/);
  const replay = await f.create().submit(f.args); assert.equal(replay.submitted, false); assert.equal(replay.id, 7);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
});

test('late no-job unknown/conflicting evidence cannot erase known success or its job id', async () => {
  const f = fixture(); const first = await f.service.submit(f.args); const before = structuredClone(f.record);
  for (const state of ['UNKNOWN', 'NOT_SUBMITTED']) {
    f.transport.attempt = async attempt_id => ({ attempt_id, state });
    await assert.rejects(() => f.create().attempt({ attempt_id: first.attempt_id }), /IMAGE_ATTEMPT_CONFLICT/);
    assert.deepEqual(f.record, before);
  }
  const replay = await f.create().submit(f.args); assert.equal(replay.state, 'SUCCESS'); assert.equal(replay.id, 7);
  assert.equal(f.calls.filter(call => call[0] === 'POST').length, 1);
});
