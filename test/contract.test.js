import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogFromCatalog } from '../src/catalog.js';
import { PATHS, configDocument, publicAccount, routingDocument, routingPolicy } from '../src/contract.js';
import { SiteApi } from '../src/http.js';

test('routing document accepts legacy null policy and ordered custom groups', () => {
  assert.deepEqual(routingDocument({ success: true, data: { version: 0, policy: null, legacy: true } }), { version: 0, policy: null, legacy: true });
  const policy = routingPolicy({ version: 4, mode: 'custom', groups: [], model_groups: { model: ['fast', 'safe'] }, max_group_ratio: 0, max_requests_per_minute: 60 });
  assert.deepEqual(policy.model_groups.model, ['fast', 'safe']);
  assert.throws(() => routingPolicy({ ...policy, groups: ['fast'] }), /CUSTOM_GROUPS_MUST_BE_EMPTY/);
});

test('routing policy preserves omitted compatibility fields and validates the server snapshot', () => {
  const base = { version: 4, mode: 'custom', groups: [], model_groups: { model: ['fast', 'safe'] }, max_group_ratio: 5, max_requests_per_minute: 60 };
  const legacy = routingPolicy(base);
  assert.equal(Object.hasOwn(legacy, 'auto_failover'), false);
  assert.equal(Object.hasOwn(legacy, 'include_future_models'), false);
  assert.equal(Object.hasOwn(legacy, 'authorized_models'), false);
  assert.equal(Object.hasOwn(legacy, 'model_max_group_ratios'), false);

  const policy = routingPolicy({ ...base, auto_failover: false, include_future_models: false,
    authorized_models: ['model'], model_max_group_ratios: { model: 0 } });
  assert.equal(policy.auto_failover, false);
  assert.equal(policy.include_future_models, false);
  assert.deepEqual(policy.authorized_models, ['model']);
  assert.deepEqual({ ...policy.model_max_group_ratios }, { model: 0 });
  assert.throws(() => routingPolicy({ ...base, authorized_models: null }), /INVALID_AUTHORIZED_MODELS/);
  assert.throws(() => routingPolicy({ ...base, model_max_group_ratios: { other: 1 } }), /INVALID_MODEL_GROUP_RATIO/);
  assert.throws(() => routingPolicy({ ...base, auto_failover: null }), /INVALID_AUTO_FAILOVER/);
  assert.throws(() => routingPolicy({ ...base, unknown_field: true }), /UNKNOWN_ROUTING_FIELD/);
});

test('versioned routing reset tombstone retains its CAS version and native semantics', () => {
  assert.deepEqual(routingDocument({ success: true, data: { version: 7, policy: null, legacy: true } }), { version: 7, policy: null, legacy: true });
});

test('authenticated catalog parser preserves evidence and group ratios', () => {
  const rows = catalogFromCatalog({ success: true, data: [{ model_name: 'm', enable_groups: ['fast'], supported_endpoint_types: ['openai'], reasoning_levels: ['low'], protocol_evidence: 'PARTIAL_EXACT_ROUTE_EVIDENCE' }], group_ratio: { fast: 0 } });
  assert.deepEqual(rows[0], { id: 'm::fast::openai', model: 'm', group: 'fast', protocol: 'openai', ratio: 0, protocol_evidence: 'PARTIAL_EXACT_ROUTE_EVIDENCE', context_window: null, max_tokens: null, reasoning: ['low'], input_modalities: ['text'] });
});

test('config parser preserves the server-authorized image preference without granting capability', () => {
  assert.equal(configDocument({ success: true, data: { version: 0, config: { enabled_models: null, selection: null, image_generation: true } } }).config.image_generation, true);
});

test('account parser preserves native quota and unasserted reward state', () => {
  assert.deepEqual(publicAccount({ success: true, data: {
    balance: { amount: 123, currency: 'SITE_QUOTA' }, quota_per_unit: 500000,
    usage: { spent: { amount: 9, currency: 'SITE_QUOTA' }, tokens: null, period: 'device_lifetime' },
    reward: { type: 'SITE_CREDIT_REFERRAL', rate: 0.05, activation: 'NOT_ASSERTED_BY_DEVICE_API' },
  } }), {
    display_name: null, group: null, balance: { amount: 123, currency: 'SITE_QUOTA' }, quota_per_unit: 500000,
    usage: { spent: { amount: 9, currency: 'SITE_QUOTA' }, tokens: null, period: 'device_lifetime' },
    recharge_url: 'https://astelume.cc.cd/wallet', invite_url: 'https://astelume.cc.cd/wallet', discount: { available: false, rate: null, conditions: null },
    reward: { type: 'SITE_CREDIT_REFERRAL', rate: 0.05, activation: 'NOT_ASSERTED_BY_DEVICE_API' },
  });
  assert.equal(publicAccount({ balance: { amount: 1, currency: 'USD' } }).balance, null);
});

test('SiteApi preserves only exact authenticated GET catalog 403 empty-text codes', async () => {
  const exact = 'ASTELUME_EMPTY_MODEL_PERMISSION';
  const cases = [
    [PATHS.catalog, 'GET', true, 403, { error: { code: exact } }, exact],
    [PATHS.catalog, 'GET', true, 401, { error: { code: exact } }, 'AUTH_REQUIRED'],
    [PATHS.catalog, 'GET', false, 403, { error: { code: exact } }, 'AUTH_REQUIRED'],
    [PATHS.catalog, 'POST', true, 403, { error: { code: exact } }, 'AUTH_REQUIRED'],
    [PATHS.imageCatalog, 'GET', true, 403, { error: { code: exact } }, 'AUTH_REQUIRED'],
    [PATHS.config, 'PUT', true, 403, { error: { code: exact } }, 'AUTH_REQUIRED'],
    [PATHS.catalog, 'GET', true, 403, { code: exact }, 'AUTH_REQUIRED'],
    [PATHS.catalog, 'GET', true, 403, { code: 'DSH_SCOPE_REQUIRED', error: { code: exact } }, 'DSH_SCOPE_REQUIRED'],
    [PATHS.catalog, 'GET', true, 403, { error: { code: exact + '_OTHER' } }, 'AUTH_REQUIRED'],
  ];
  for (const [path, method, auth, status, body, code] of cases) {
    const api = new SiteApi({ key: async () => 'unit-only-http' }, async () => Response.json(body, { status }));
    await assert.rejects(() => api.request(path, { method, auth }), { code, status });
  }
});
