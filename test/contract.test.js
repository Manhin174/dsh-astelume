import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogFromCatalog } from '../src/catalog.js';
import { configDocument, publicAccount, routingDocument, routingPolicy } from '../src/contract.js';

test('routing document accepts legacy null policy and ordered custom groups', () => {
  assert.deepEqual(routingDocument({ success: true, data: { version: 0, policy: null, legacy: true } }), { version: 0, policy: null, legacy: true });
  const policy = routingPolicy({ version: 4, mode: 'custom', groups: [], model_groups: { model: ['fast', 'safe'] }, max_group_ratio: 0, max_requests_per_minute: 60 });
  assert.deepEqual(policy.model_groups.model, ['fast', 'safe']);
  assert.throws(() => routingPolicy({ ...policy, groups: ['fast'] }), /CUSTOM_GROUPS_MUST_BE_EMPTY/);
});

test('authenticated catalog parser preserves evidence and group ratios', () => {
  const rows = catalogFromCatalog({ success: true, data: [{ model_name: 'm', enable_groups: ['fast'], supported_endpoint_types: ['openai'], reasoning_levels: ['low'], protocol_evidence: 'PARTIAL_EXACT_ROUTE_EVIDENCE' }], group_ratio: { fast: 0 } });
  assert.deepEqual(rows[0], { id: 'm::fast::openai', model: 'm', group: 'fast', protocol: 'openai', ratio: 0, protocol_evidence: 'PARTIAL_EXACT_ROUTE_EVIDENCE', context_window: null, max_tokens: null, reasoning: ['low'] });
});

test('config parser rejects enabled image generation', () => {
  assert.throws(() => configDocument({ success: true, data: { version: 0, config: { enabled_models: null, selection: null, image_generation: true } } }), /IMAGE_CAPABILITY_UNVERIFIED/);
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
