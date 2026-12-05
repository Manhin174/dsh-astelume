import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveCatalog, inferInputModalities, preferredProtocol, routeAllowed } from '../src/catalog.js';

const row = (model, group, ratio = 1) => ({ id: `${model}::${group}::openai`, model, group, protocol: 'openai', ratio, reasoning: [] });

test('legacy document admits only authenticated catalog rows', () => {
  const document = { version: 0, policy: null, legacy: true };
  assert.equal(routeAllowed(row('m', 'g'), document), true);
  assert.equal(routeAllowed(row('m', 'auto'), document), false);
});

test('custom ordered groups narrow routes and preserve order', () => {
  const document = { version: 2, legacy: false, policy: { version: 2, mode: 'custom', groups: [], model_groups: { m: ['safe', 'fast'] }, max_group_ratio: 1, max_requests_per_minute: 60 } };
  const result = effectiveCatalog([row('m', 'fast'), row('m', 'safe')], document);
  assert.deepEqual(result.map(x => x.group), ['safe', 'fast']);
  assert.equal(routeAllowed(row('m', 'other'), document), false);
});

test('zero ratio ceiling trusts authenticated catalog anchor while narrowing membership', () => {
  const document = { version: 1, legacy: false, policy: { version: 1, mode: 'fixed', groups: ['first'], model_groups: {}, max_group_ratio: 0, max_requests_per_minute: 1 } };
  assert.equal(routeAllowed(row('m', 'first', 0), document), true);
  assert.equal(routeAllowed(row('m', 'first', 1), document), true);
  assert.equal(routeAllowed(row('m', 'other', 1), document), false);
});

test('explicit failover false pins each model to its first selected group', () => {
  const document = { version: 3, legacy: false, policy: { version: 3, mode: 'custom', groups: [], model_groups: { m: ['unavailable', 'safe'] }, max_group_ratio: 100, max_requests_per_minute: 60, auto_failover: false, include_future_models: true, model_max_group_ratios: {} } };
  assert.deepEqual(effectiveCatalog([row('m', 'safe'), row('m', 'unavailable')], document).map(x => x.group), ['unavailable']);
  assert.deepEqual(effectiveCatalog([row('m', 'safe')], document), []);
});

test('false future-model snapshot admits only server-authorized model IDs', () => {
  const document = { version: 4, legacy: false, policy: { version: 4, mode: 'fixed', groups: ['safe'], model_groups: {}, max_group_ratio: 100, max_requests_per_minute: 60, auto_failover: true, include_future_models: false, authorized_models: ['m'], model_max_group_ratios: {} } };
  assert.deepEqual(effectiveCatalog([row('m', 'safe'), row('future', 'safe')], document).map(x => x.model), ['m']);
});

test('per-model ratio overrides global ceiling and zero uses first-group anchor', () => {
  const document = { version: 5, legacy: false, policy: { version: 5, mode: 'custom', groups: [], model_groups: { m: ['safe', 'cheap'], n: ['safe'] }, max_group_ratio: 1, max_requests_per_minute: 60, auto_failover: true, include_future_models: true, model_max_group_ratios: { m: 0, n: 2 } } };
  assert.deepEqual(effectiveCatalog([row('m', 'safe', 0), row('m', 'cheap', 0.5), row('n', 'safe', 1.5)], document).map(x => `${x.model}:${x.group}`), ['m:safe', 'n:safe']);
  assert.equal(routeAllowed(row('m', 'cheap', 0.5), document, [row('m', 'safe', 0)]), false);
  assert.equal(routeAllowed(row('m', 'cheap', 0.5), document), true, 'an absent anchor is not guessed; server catalog already enforces it');
});

test('inferInputModalities honors server declarations and falls back to mainstream vision families', () => {
  assert.deepEqual(inferInputModalities('unknown-model', ['image']), ['text', 'image']);
  assert.deepEqual(inferInputModalities('claude-sonnet-4-5', ['text']), ['text']);
  assert.deepEqual(inferInputModalities('claude-sonnet-4-5', undefined, false), ['text']);
  assert.deepEqual(inferInputModalities('anthropic/claude-3-7-sonnet'), ['text', 'image']);
  assert.deepEqual(inferInputModalities('gpt-4o'), ['text', 'image']);
  assert.deepEqual(inferInputModalities('gemini-2.5-pro'), ['text', 'image']);
  assert.deepEqual(inferInputModalities('deepseek-chat'), ['text']);
});

test('preferredProtocol selects natural native protocol for each model family', () => {
  assert.equal(preferredProtocol('claude-sonnet-4-5', ['openai', 'anthropic']), 'anthropic');
  assert.equal(preferredProtocol('gemini-2.5-flash', ['openai', 'gemini']), 'gemini');
  assert.equal(preferredProtocol('gpt-5', ['openai', 'openai-response']), 'openai-response');
  assert.equal(preferredProtocol('deepseek-r1', ['openai', 'anthropic']), 'openai');
});
