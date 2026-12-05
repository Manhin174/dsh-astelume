import test from 'node:test';
import assert from 'node:assert/strict';
import { AstelumeState } from '../src/state.js';
import { SiteApi } from '../src/http.js';
import { ImageService } from '../src/media.js';
import { PATHS, PluginError } from '../src/contract.js';
const preferences = { enabled_models: null, selection: null, image_generation: false };
const catalog = { success: true, data: [{ model_name: 'm', enable_groups: ['safe'], supported_endpoint_types: ['openai'], reasoning_levels: [], protocol_evidence: 'CHANNEL_DECLARED' }], group_ratio: { safe: 1 } };
const values = { [PATHS.catalog]: catalog, [PATHS.routing]: { success: true, data: { version: 0, policy: null, legacy: true } }, [PATHS.config]: { success: true, data: { version: 0, config: preferences } }, [PATHS.account]: { success: true, data: { display_name: 'A', balance: { amount: 10, currency: 'SITE_QUOTA' }, discount: { available: false } } },
  [PATHS.deviceStatus]: { success: true, data: { device_id: 9, scopes: ['inference', 'account:read', 'catalog:read'], expires_at: 0, requires_reauthorization: true } } };
const legacyLocal = { device_id: 9, api_key: 'unit-only-state-grant' };
const legacyVault = { configured: async () => true, record: async () => legacyLocal, boundKey: async expected => {
  assert.equal(expected, legacyLocal); return legacyLocal.api_key;
} };

test('refresh and route admission read only authenticated catalog, never pricing', async () => {
  const requests = [];
  const state = new AstelumeState({ request: async (path, options) => { requests.push([path, options]); return values[path]; } }, legacyVault);
  await state.refresh();
  assert.equal(state.view().catalog.length, 1);
  assert.equal(requests.find(([path]) => path === PATHS.catalog)[1].auth, true);
  assert.equal(requests.some(([path]) => path.includes('pricing')), false);
  assert.equal((await state.routeFor('m::safe::openai')).group, 'safe');
});

test('old servers without device status retain authenticated text preferences but grant no media or routing write', async () => {
  const requests = [];
  const api = new SiteApi({ ...legacyVault, key: async () => legacyLocal.api_key }, async (url, { method, body }) => {
    const path = new URL(url).pathname;
    requests.push([path, method]);
    if (path === PATHS.deviceStatus || path === PATHS.imageCatalog) return new Response('', { status: 404 });
    if (method === 'PUT') return Response.json({ version: 1, config: JSON.parse(body).config });
    return Response.json(values[path]);
  });
  const state = new AstelumeState(api, legacyVault);
  const view = await state.refresh();
  assert.equal(view.catalog.length, 1);
  assert.equal(view.preferences_write.available, true);
  assert.equal(view.image_tool.authorized, false);
  assert.equal(view.routing_write.available, false);
  const selection = { model: 'm', group: 'safe', protocol: 'openai', reasoning: null };
  assert.equal((await state.saveConfig(0, { ...preferences, selection })).version, 1);
  await assert.rejects(() => state.imageAdmission(undefined, { readOnly: true }), /BACKEND_NOT_DEPLOYED/);
  assert.deepEqual(requests.filter(([, method]) => method === 'PUT'), [[PATHS.config, 'PUT']]);
});

test('failed route read does not permit streaming from cached catalog', async () => {
  let denied = false;
  const state = new AstelumeState({ request: async path => { if (denied && path === PATHS.routing) throw new PluginError('AUTH_REQUIRED', 401); return values[path]; } }, legacyVault);
  await state.refresh(); denied = true;
  await assert.rejects(() => state.routeFor('m::safe::openai'), /AUTH_REQUIRED/);
});

test('config writes use one CAS and do not retry unknown outcomes', async () => {
  let writes = 0;
  const state = new AstelumeState({ request: async (path, options) => {
    if (options?.method === 'PUT') { writes++; assert.equal(options.body.version, 0); throw new PluginError('NETWORK_UNAVAILABLE', 503); }
    return values[path];
  } }, legacyVault);
  await state.refresh();
  await assert.rejects(() => state.saveConfig(0, preferences), /NETWORK_UNAVAILABLE/);
  assert.equal(writes, 1); assert.equal(state.config.version, 0);
});

test('routing proposals preserve optional booleans and per-model ceilings without manufacturing snapshots', async () => {
  const state = new AstelumeState({ request: async path => values[path] }, legacyVault);
  await state.refresh();
  const result = state.routingProposal({ version: 0, mode: 'fixed', groups: ['safe'], model_groups: {}, max_group_ratio: 1, max_requests_per_minute: 60,
    auto_failover: false, include_future_models: false, model_max_group_ratios: {} });
  assert.equal(result.body.auto_failover, false);
  assert.equal(result.body.include_future_models, false);
  assert.equal(Object.hasOwn(result.body, 'authorized_models'), false);
});

const fixtureConfig = { ...preferences, enabled_models: ['image-fixture'] };
const imageRoutePolicy = { version: 4, mode: 'custom', groups: [], model_groups: { 'image-fixture': ['safe'] },
  max_group_ratio: 1, max_requests_per_minute: 30, include_future_models: false, authorized_models: ['image-fixture'] };

function imagePreferenceFixture(options = {}) {
  const calls = [];
  const local = { device_id: 9, api_key: 'unit-only-cc035' };
  const scopes = options.scopes ?? ['catalog:read', 'media'];
  const expires_at = Math.floor(Date.now() / 1000) + 600;
  const vault = { record: async () => local, key: async () => local.api_key, boundKey: async expected => {
    assert.equal(expected, local); return local.api_key;
  }, observeImageAttempt: async () => {} };
  const ok = data => Response.json({ success: true, data });
  const scopeError = () => Response.json({ success: false, code: 'DSH_SCOPE_REQUIRED' }, { status: 403 });
  const api = new SiteApi(vault, async (url, { method, body }) => {
    const path = new URL(url).pathname;
    calls.push({ path, method, body: body === undefined ? undefined : JSON.parse(body) });
    if (path === PATHS.deviceStatus) return options.deviceResponse?.() ?? ok({ device_id: 9, scopes, expires_at, requires_reauthorization: false });
    if (path === PATHS.account) return scopeError();
    if (path === PATHS.routing) return options.routingResponse?.() ?? ok({ version: 4, legacy: false, policy: imageRoutePolicy,
      authorization: { models: ['image-fixture'], model_groups: imageRoutePolicy.model_groups, max_group_ratio: 1 }, expires_at });
    if (path === PATHS.catalog || path === PATHS.config) {
      if (!scopes.includes('catalog:read')) return scopeError();
      if (path === PATHS.catalog) return options.catalogResponse?.() ?? Response.json({ error: {
        code: options.emptyCode ?? 'ASTELUME_PROTOCOL_UNSUPPORTED', type: 'invalid_request_error', message: 'No text protocol',
      } }, { status: 403 });
      if (method === 'PUT') return options.putResponse?.() ?? ok({ version: 5, config: JSON.parse(body).config });
      return ok({ version: 4, config: preferences });
    }
    if (path === PATHS.imageCatalog) return scopes.includes('media') ? ok([{ id: 'image-fixture-route', kind: 'image', model: 'image-fixture', group: 'safe', mode: 'generate',
      valid_until: expires_at, sizes: ['1024x1024'], pricing_mode: 'native_usage' }]) : scopeError();
    const match = /^\/api\/astelume\/dsh\/media\/attempt\/([a-f0-9]{64})$/.exec(path);
    if (match) return ok({ attempt_id: match[1], state: 'UNKNOWN' });
    if (path === '/api/astelume/dsh/media/status/7') return ok({ id: 7, attempt_id: 'a'.repeat(64), kind: 'image', model: 'image-fixture', state: 'UNKNOWN', downloadable: false });
    throw new Error('Unexpected fixture request');
  });
  const state = new AstelumeState(api, vault);
  const images = new ImageService({ transport: api.imageTransport(), vault,
    admit: (signal, opts) => state.imageAdmission(signal, opts) });
  return { state, images, calls, writes: () => calls.filter(call => call.method !== 'GET') };
}

for (const emptyCode of ['ASTELUME_PROTOCOL_UNSUPPORTED', 'ASTELUME_EMPTY_MODEL_PERMISSION']) {
  test(`SiteApi ${emptyCode} allows only actual image preferences with a null selection`, async () => {
    const f = imagePreferenceFixture({ emptyCode });
    const view = await f.state.refresh();
    assert.deepEqual(view.catalog, []); assert.equal(view.errors.catalog, undefined);
    assert.equal(view.errors.account, undefined);
    assert.equal(view.scope_status.account, 'DSH_SCOPE_REQUIRED');
    assert.equal(view.image_tool.authorized, true);
    await assert.rejects(() => f.state.saveConfig(4, { ...fixtureConfig, enabled_models: ['unoffered'] }), /MODEL_NOT_IN_CATALOG/);
    await assert.rejects(() => f.state.saveConfig(4, { ...fixtureConfig, selection: { model: 'image-fixture', group: 'safe', protocol: 'openai', reasoning: null } }), /ROUTE_NOT_IN_POLICY/);
    assert.equal(view.image_tool.can_enable, true);
    await assert.rejects(() => f.state.saveConfig(4, { ...preferences, image_generation: true }), /IMAGE_ENABLE_CONFIRMATION_REQUIRED/);
    assert.deepEqual(f.writes(), []);
    assert.deepEqual(await f.state.saveConfig(4, fixtureConfig), { version: 5, config: fixtureConfig });
    assert.deepEqual(f.writes(), [{ path: PATHS.config, method: 'PUT', body: { version: 4, config: fixtureConfig } }]);
  });
}

for (const [label, response, expected] of [
  ['401', () => Response.json({ error: { code: 'ASTELUME_PROTOCOL_UNSUPPORTED' } }, { status: 401 }), 'AUTH_REQUIRED'],
  ['plain 403', () => new Response('', { status: 403 }), 'AUTH_REQUIRED'],
  ['scope 403', () => Response.json({ code: 'DSH_SCOPE_REQUIRED' }, { status: 403 }), 'DSH_SCOPE_REQUIRED'],
  ['routing 403', () => Response.json({ error: { code: 'ASTELUME_ROUTING_UNAVAILABLE' } }, { status: 403 }), 'AUTH_REQUIRED'],
  ['database 503', () => Response.json({ error: { code: 'ASTELUME_CATALOG_DATABASE_UNAVAILABLE' } }, { status: 503 }), 'UPSTREAM_FAILURE'],
  ['network', () => { throw new Error('fixture network loss'); }, 'NETWORK_UNAVAILABLE'],
]) test(`${label} catalog failure remains fail-closed, not an empty catalog`, async () => {
  const f = imagePreferenceFixture({ catalogResponse: response });
  assert.equal((await f.state.refresh()).errors.catalog, expected);
  await assert.rejects(() => f.state.saveConfig(4, fixtureConfig), { code: expected });
  assert.deepEqual(f.writes(), []);
});

test('legacy reauthorization and invalid or expired status cannot grant media or routing writes', async () => {
  const device = { device_id: 9, scopes: ['catalog:read', 'media', 'routing:write'], expires_at: 0, requires_reauthorization: true };
  const f = imagePreferenceFixture({ deviceResponse: () => Response.json({ success: true, data: device }) });
  const before = await f.state.refresh();
  assert.equal(before.preferences_write.available, true);
  assert.equal(before.image_tool.authorized, false);
  assert.equal(before.routing_write.available, false);
  await assert.rejects(() => f.images.attempt({ attempt_id: 'a'.repeat(64) }), /DSH_SCOPE_REQUIRED/);
  device.expires_at = 1; device.requires_reauthorization = false;
  assert.equal((await f.state.refresh()).preferences_write.reason, 'DEVICE_EXPIRED');
  assert.equal(f.state.config, null);
  await assert.rejects(() => f.state.saveConfig(4, fixtureConfig), /DEVICE_EXPIRED/);
  assert.deepEqual(f.writes(), []);
});

test('media without catalog scope keeps both GET recovery paths and never reads or writes preferences', async () => {
  const f = imagePreferenceFixture({ scopes: ['media'] });
  const view = await f.state.refresh();
  assert.equal(view.config, null); assert.equal(view.image_tool.authorized, true);
  assert.equal(view.image_tool.reason, 'CATALOG_SCOPE_REQUIRED');
  await assert.rejects(() => f.state.saveConfig(4, fixtureConfig), /CATALOG_SCOPE_REQUIRED/);
  const recovered = await f.images.attempt({ attempt_id: 'a'.repeat(64) });
  assert.equal(recovered.state, 'UNKNOWN'); assert.equal(recovered.replay_blocked, true);
  const job = await f.images.get({ id: 7 });
  assert.equal(job.state, 'UNKNOWN'); assert.equal(job.id, 7); assert.equal(job.replay_blocked, true);
  await assert.rejects(() => f.images.catalog(), /CATALOG_SCOPE_REQUIRED/);
  assert.equal(f.calls.some(call => [PATHS.config, PATHS.catalog].includes(call.path)), false);
  assert.deepEqual(f.writes(), []);
});

test('no media scope blocks image preference, attempt and catalog without writing', async () => {
  const f = imagePreferenceFixture({ scopes: ['catalog:read'] });
  assert.equal((await f.state.refresh()).image_tool.authorized, false);
  await assert.rejects(() => f.state.saveConfig(4, { ...preferences, image_generation: true }), /IMAGE_CAPABILITY_NOT_AUTHORIZED/);
  await assert.rejects(() => f.images.attempt({ attempt_id: 'b'.repeat(64) }), /DSH_SCOPE_REQUIRED/);
  assert.deepEqual(f.writes(), []);
});

test('proposal validates exact image pairs without text routes or write permission', async () => {
  const f = imagePreferenceFixture();
  await f.state.refresh();
  const { authorized_models: _, ...policy } = imageRoutePolicy;
  const result = f.state.routingProposal(policy);
  assert.equal(result.applied, false); assert.equal(result.reason, 'OWNER_AUTH_CONTRACT_REQUIRED');
  assert.throws(() => f.state.routingProposal({ ...policy, model_groups: { 'image-fixture': ['other'] } }), /INVALID_MODEL_GROUP/);
  await assert.rejects(() => f.state.saveRouting(policy), /DSH_SCOPE_REQUIRED/);
  assert.deepEqual(f.state.view().offered_routes, []); assert.deepEqual(f.writes(), []);

  const scoped = imagePreferenceFixture({ scopes: ['catalog:read', 'media', 'routing:write'] });
  await scoped.state.refresh();
  assert.equal(scoped.state.routingProposal(policy).applied, false);
  await assert.rejects(() => scoped.state.saveRouting({ ...policy, version: 3 }), /VERSION_CONFLICT/);
  await assert.rejects(() => scoped.state.saveRouting({ ...policy, model_groups: { 'image-fixture': ['other'] } }), /ROUTING_EXCEEDS_AUTHORIZATION/);
  assert.deepEqual(scoped.writes(), []);
});

test('native routing read failure blocks image preference; an ambiguous PUT is never replayed', async () => {
  const unavailable = imagePreferenceFixture({ routingResponse: () => Response.json({ success: false }, { status: 503 }) });
  await unavailable.state.refresh();
  await assert.rejects(() => unavailable.state.saveConfig(4, fixtureConfig), /UPSTREAM_FAILURE/);
  assert.deepEqual(unavailable.writes(), []);

  const unknown = imagePreferenceFixture({ putResponse: () => { throw new Error('fixture connection lost after PUT'); } });
  await unknown.state.refresh();
  await assert.rejects(() => unknown.state.saveConfig(4, fixtureConfig), /NETWORK_UNAVAILABLE/);
  assert.equal(unknown.writes().length, 1); assert.equal(unknown.state.config.version, 4);
});

test('routeFor caches admission within 30s TTL, coalesces concurrent reads, and invalidates on refresh or write', async () => {
  let now = 1000;
  let catalogReads = 0;
  const state = new AstelumeState({
    request: async (path, options) => {
      if (path === PATHS.catalog) catalogReads++;
      if (options?.method === 'PUT') return { success: true, data: { version: 1, config: options.body.config } };
      return values[path];
    },
  }, legacyVault, () => {}, { routeCacheTtlMs: 30_000, clock: () => now });

  await Promise.all([state.routeFor('m::safe::openai'), state.routeFor('m::safe::openai')]);
  assert.equal(catalogReads, 1, 'concurrent routeFor calls coalesce into one fetch');

  await state.routeFor('m::safe::openai');
  assert.equal(catalogReads, 1, 'subsequent routeFor within TTL reuses cache');

  now += 31_000;
  await state.routeFor('m::safe::openai');
  assert.equal(catalogReads, 2, 'expired TTL triggers fresh admission fetch');

  await state.refresh();
  await state.routeFor('m::safe::openai');
  assert.equal(catalogReads, 4, 'refresh() invalidates routeCache');
});
