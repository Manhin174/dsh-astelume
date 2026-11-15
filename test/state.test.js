import test from 'node:test';
import assert from 'node:assert/strict';
import { AstelumeState } from '../src/state.js';
import { PATHS, PluginError } from '../src/contract.js';
const preferences = { enabled_models: null, selection: null, image_generation: false };
const catalog = { success: true, data: [{ model_name: 'm', enable_groups: ['safe'], supported_endpoint_types: ['openai'], reasoning_levels: [], protocol_evidence: 'CHANNEL_DECLARED' }], group_ratio: { safe: 1 } };
const values = { [PATHS.catalog]: catalog, [PATHS.routing]: { success: true, data: { version: 0, policy: null, legacy: true } }, [PATHS.config]: { success: true, data: { version: 0, config: preferences } }, [PATHS.account]: { success: true, data: { display_name: 'A', balance: { amount: 10, currency: 'SITE_QUOTA' }, discount: { available: false } } } };

test('refresh and route admission read only authenticated catalog, never pricing', async () => {
  const requests = [];
  const state = new AstelumeState({ request: async (path, options) => { requests.push([path, options]); return values[path]; } }, { configured: async () => true });
  await state.refresh();
  assert.equal(state.view().catalog.length, 1);
  assert.equal(requests.find(([path]) => path === PATHS.catalog)[1].auth, true);
  assert.equal(requests.some(([path]) => path.includes('pricing')), false);
  assert.equal((await state.routeFor('m::safe::openai')).group, 'safe');
});

test('failed route read does not permit streaming from cached catalog', async () => {
  let denied = false;
  const state = new AstelumeState({ request: async path => { if (denied && path === PATHS.routing) throw new PluginError('AUTH_REQUIRED', 401); return values[path]; } }, { configured: async () => true });
  await state.refresh(); denied = true;
  await assert.rejects(() => state.routeFor('m::safe::openai'), /AUTH_REQUIRED/);
});

test('config writes use one CAS and do not retry unknown outcomes', async () => {
  let writes = 0;
  const state = new AstelumeState({ request: async (path, options) => {
    if (options?.method === 'PUT') { writes++; assert.equal(options.body.version, 0); throw new PluginError('NETWORK_UNAVAILABLE', 503); }
    return values[path];
  } }, { configured: async () => true });
  await state.refresh();
  await assert.rejects(() => state.saveConfig(0, preferences), /NETWORK_UNAVAILABLE/);
  assert.equal(writes, 1); assert.equal(state.config.version, 0);
});

test('routing proposals preserve optional booleans and per-model ceilings without manufacturing snapshots', async () => {
  const state = new AstelumeState({ request: async path => values[path] }, { configured: async () => true });
  await state.refresh();
  const result = state.routingProposal({ version: 0, mode: 'fixed', groups: ['safe'], model_groups: {}, max_group_ratio: 1, max_requests_per_minute: 60,
    auto_failover: false, include_future_models: false, model_max_group_ratios: {} });
  assert.equal(result.body.auto_failover, false);
  assert.equal(result.body.include_future_models, false);
  assert.equal(Object.hasOwn(result.body, 'authorized_models'), false);
});
