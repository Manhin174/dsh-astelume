import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('client loader registers exact bundle slot, matching locales and no client llm', () => {
  let definition;
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window: { __ModuleLoader__: { load: value => { definition = value; } } } });
  assert.equal(definition.id, 'dsh-astelume');
  const plugin = definition.factory(id => { assert.equal(id, 'react'); return { createElement: () => null }; });
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);
  let dictionaries; let registration; let disposed = false;
  plugin.apply({ effect: factory => factory(), locale: { register: (namespace, value) => { assert.equal(namespace, 'dsh-astelume'); dictionaries = value; return () => { disposed = true; }; } }, slots: {
    inject: (owner, factory) => { assert.equal(owner, 'plugins.bundle.config'); factory(); },
    register: (options, component) => { registration = options; assert.equal(typeof component, 'function'); return () => {}; },
  } });
  assert.equal(registration.name, 'plugins.bundle.config');
  assert.equal(registration.key, 'dsh-astelume');
  assert.equal(registration.locale, 'dsh-astelume');
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort());
  assert.match(dictionaries.en.mediaNote, /remain gated/);
  assert.match(dictionaries.en.reward, /not a 5% price discount/);
  assert.match(dictionaries.en.routingFields, /failover/);
  assert.match(dictionaries.zh.routingFields, /故障转移/);
  assert.match(dictionaries.en.legacyReset, /native/);
  assert.equal(disposed, false);
});
