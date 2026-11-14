import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveCatalog, routeAllowed } from '../src/catalog.js';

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
