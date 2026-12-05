import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { clientHarness } from './client-harness.js';
import { recoveryFixture } from './recovery-fixture.js';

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
  assert.match(dictionaries.en.localResetNote, /without revoking/);
  assert.match(dictionaries.en.localResetDone, /UNKNOWN/);
  assert.match(dictionaries.zh.localResetNote, /未知/);
});

test('UI revoke confirmation and cancellation never opt into local-only credential loss', async t => {
  const f = recoveryFixture(); const ui = clientHarness(f.fetch); t.after(() => { ui.dispose(); f.dispose(); });
  ui.render(); await ui.settle();
  await ui.click('revoke'); assert.ok(ui.button('revokeConfirm')); assert.equal(f.requests.length, 0);
  await ui.click('cancelConfirm'); assert.equal(ui.button('revokeConfirm'), undefined); assert.equal(f.record, f.initial);
  await ui.click('revoke'); await ui.click('revokeConfirm');
  assert.match(ui.text(), /AUTH_REQUIRED/); assert.ok(ui.button('localDisconnect'));
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 0); assert.equal(f.starts, 0);
  assert.equal(f.calls.some(call => call.path.startsWith('local-reset/')), false);
});

test('UI local-only recovery is reviewed, separately acknowledged, cancellable and never auto-rebinds', async t => {
  const f = recoveryFixture(); const ui = clientHarness(f.fetch); t.after(() => { ui.dispose(); f.dispose(); });
  ui.render(); await ui.settle();
  await ui.click('localDisconnect');
  assert.ok(ui.text().includes(ui.dictionaries.en.localResetNote)); assert.equal(ui.button('localResetConfirm').props.disabled, true);
  assert.equal(f.record, f.initial); assert.equal(f.requests.length, 0);
  await ui.click('localResetKeep');
  assert.equal(ui.button('localResetConfirm'), undefined); assert.equal(f.record, f.initial); assert.equal(f.deletes, 0);
  const cancelled = f.calls.find(call => call.path === 'local-reset/cancel').body;
  assert.equal((await f.call('local-reset/confirm', { body: { ...cancelled, acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');

  await ui.click('localDisconnect'); ui.acknowledge(true); assert.equal(ui.button('localResetConfirm').props.disabled, false);
  await ui.click('localResetConfirm');
  assert.equal(f.record, undefined); assert.equal(f.syncs, 1); assert.equal(f.starts, 0); assert.equal(f.requests.length, 0);
  assert.ok(ui.button('connect')); assert.ok(ui.text().includes(ui.dictionaries.en.localResetDone));
  assert.equal(ui.button('save'), undefined); assert.equal(ui.button('localResetConfirm'), undefined);
});

test('UI local-delete error remains visible, preserves the grant and requires another review', async t => {
  const f = recoveryFixture({ deleteError: true }); const ui = clientHarness(f.fetch); t.after(() => { ui.dispose(); f.dispose(); });
  ui.render(); await ui.settle(); await ui.click('localDisconnect'); ui.acknowledge(true); await ui.click('localResetConfirm');
  assert.match(ui.text(), /LOCAL_RESET_FAILED/); assert.doesNotMatch(ui.text(), /raw-unit-only-storage-error/);
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 1); assert.equal(f.syncs, 0);
  assert.equal(ui.button('localResetConfirm'), undefined); assert.ok(ui.button('localDisconnect')); assert.equal(ui.button('connect'), undefined);
  const before = f.requests.length; await ui.click('localStatus');
  assert.equal(f.requests.length, before); assert.equal(f.calls.at(-1).path, 'status'); assert.equal(f.calls.at(-1).method, 'GET');
});

test('image confirmation safely disables on missing catalog scope, including a stale dialog', async t => {
  let allowed = true;
  const calls = [];
  const snapshot = () => ({ connected: true, config: allowed ? { version: 4, config: { enabled_models: null, selection: null, image_generation: false } } : null,
    preferences_write: { available: allowed, reason: allowed ? null : 'CATALOG_SCOPE_REQUIRED', connection: 'fixture-connection' },
    image_tool: { authorized: true, can_enable: allowed }, image_catalog: [{ id: 'img', model: 'image-fixture', group: 'safe', mode: 'generate',
      sizes: ['1024x1024'], qualities: [], counts: [1], pricing_mode: 'native_usage' }] });
  const ui = clientHarness(async (url, init) => {
    calls.push([url, init.method]);
    if (url.endsWith('/image-enable/prepare')) return Response.json({ confirmation: 'unit-only-confirmation', version: 4, connection: 'fixture-connection' });
    return Response.json(snapshot());
  });
  t.after(() => ui.dispose());
  ui.render(); await ui.settle(); await ui.click('enableImages');
  assert.equal(ui.button('enableImagesConfirm').props.disabled, false);
  allowed = false; await ui.click('localStatus');
  assert.equal(ui.button('enableImagesConfirm'), undefined);
  assert.ok(ui.text().includes(ui.dictionaries.en.imagePreferencesScope));
  assert.equal(ui.button('enableImages').props.disabled, true);
  await ui.button('enableImages').props.onClick();
  assert.equal(calls.some(([, method]) => method === 'PUT'), false);
  allowed = true; await ui.click('localStatus');
  assert.equal(ui.button('enableImagesConfirm'), undefined, 'restored permissions require a new review');
});

test('an unsaved image whitelist prevents preparing or confirming image spending', async t => {
  const calls = [];
  const connection = 'ui-fixture-connection';
  let config = { version: 4, config: { enabled_models: null, selection: null, image_generation: false } };
  const ui = clientHarness(async (url, init) => {
    const action = url.split('/').at(-1); const body = init.body && JSON.parse(init.body);
    calls.push({ method: init.method, action, body });
    if (action === 'prepare') return Response.json({ confirmation: 'ui-fixture-confirmation', version: config.version, connection });
    if (init.method === 'PUT') { config = { version: config.version + 1, config: body.config }; return Response.json(config); }
    return Response.json({ connected: true, config, preferences_write: { available: true, connection }, image_tool: { authorized: true, can_enable: !config.config.image_generation },
      image_catalog: ['A', 'B'].map(model => ({ id: model, model, group: 'safe', sizes: ['1024x1024'], qualities: [], counts: [1] })) });
  });
  t.after(() => ui.dispose());
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== 'object' ? [] : [value, ...nodes(value.children)];
  const check = (name, checked) => {
    const row = nodes(ui.render()).find(node => node.type === 'label' && node.children.includes(name));
    assert.ok(row, name); row.children[0].props.onChange({ target: { checked } });
  };
  ui.render(); await ui.settle();
  check(ui.dictionaries.en.whitelist, true); check('B', false);
  assert.equal(ui.button('enableImages').props.disabled, true);
  assert.ok(ui.text().includes(ui.dictionaries.en.imagePreferencesDraft));
  await ui.button('enableImages').props.onClick();
  assert.equal(calls.filter(c => c.action === 'prepare' || c.method === 'PUT').length, 0);
  await ui.click('reset'); await ui.click('enableImages');
  assert.equal(ui.button('enableImagesConfirm').props.disabled, false);
  check(ui.dictionaries.en.whitelist, true); check('B', false);
  assert.ok(!ui.button('enableImagesConfirm') || ui.button('enableImagesConfirm').props.disabled);
  assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
  await ui.click('save'); await ui.click('enableImages'); await ui.click('enableImagesConfirm');
  assert.deepEqual(calls.filter(c => c.action === 'prepare').map(c => c.body.config.enabled_models), [null, ['A']]);
  assert.deepEqual(calls.filter(c => c.method === 'PUT').map(c => [c.body.version, c.body.config.enabled_models, c.body.config.image_generation]), [
    [4, ['A'], false], [5, ['A'], true],
  ]);
});

test('a preference CAS conflict leaves the actual edited draft and never retries PUT', async t => {
  const seen = [];
  let config = { version: 4, config: { enabled_models: null, selection: null, image_generation: false } };
  let connection = 'conflict-fixture';
  const ui = clientHarness(async (url, init) => {
    seen.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    if (init.method === 'PUT') {
      config = { ...config, version: 5 };
      return Response.json({ error: 'VERSION_CONFLICT' }, { status: 409 });
    }
    return Response.json({ connected: true, config, preferences_write: { available: true, connection } });
  });
  t.after(() => ui.dispose());
  ui.render(); await ui.settle();
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : !node || typeof node !== 'object' ? [] : [node, ...nodes(node.children)];
  const whitelist = nodes(ui.render()).find(node => node.type === 'label' && node.children.includes(ui.dictionaries.en.whitelist));
  assert.ok(whitelist);
  whitelist.children[0].props.onChange({ target: { checked: true } });
  await ui.click('save');
  assert.ok(ui.text().includes(ui.dictionaries.en.error_VERSION_CONFLICT));
  assert.ok(ui.text().includes(ui.dictionaries.en.draft));
  assert.deepEqual(seen.filter(call => call.method === 'PUT').map(call => call.body), [{ version: 4, connection, config: { ...config.config, enabled_models: [] } }]);
  assert.equal(nodes(ui.render()).find(node => node.type === 'label' && node.children.includes(ui.dictionaries.en.whitelist)).children[0].props.checked, true);
  connection = 'different-connection'; config = { ...config, version: 4 };
  await ui.click('localStatus');
  assert.equal(ui.text().includes(ui.dictionaries.en.draft), false, 'old-device draft does not cross a connection change');
  assert.equal(seen.filter(call => call.method === 'PUT').length, 1);
});

test('an unavailable old text selection can be explicitly cleared before image-only preferences are saved', async t => {
  const writes = [];
  const initial = { version: 4, config: { enabled_models: ['image-fixture'], image_generation: false,
    selection: { model: 'old-text', group: 'safe', protocol: 'openai', reasoning: null } } };
  let current = initial;
  const ui = clientHarness(async (_url, init) => {
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body); writes.push(body);
      current = { ...body, version: body.version + 1 }; return Response.json(current);
    }
    return Response.json({ connected: true, config: current, preferences_write: { available: true }, catalog: [], image_catalog: [
      { id: 'img-1', model: 'image-fixture', group: 'safe', sizes: ['1024x1024'], qualities: [], counts: [1] },
    ] });
  });
  t.after(() => ui.dispose());
  ui.render(); await ui.settle();
  await ui.click('clearUnavailableSelection');
  assert.deepEqual(writes, [], 'clearing only changes the local draft');
  await ui.click('save');
  assert.deepEqual(writes, [{ version: 4, config: { ...initial.config, selection: null } }]);
  assert.equal(ui.button('clearUnavailableSelection'), undefined);
});

test('client registers multi-level model picker via ctx.inject and formats quota accurately', async () => {
  const { formatQuota } = await import('../src/client/api.js');
  const { buildAstelumeTree } = await import('../src/client/model-picker.js');

  assert.deepEqual(formatQuota({ amount: 500000, currency: 'SITE_QUOTA' }, 500000), { primary: '$1', native: '500,000 SITE_QUOTA' });
  assert.deepEqual(formatQuota({ amount: 125000, currency: 'SITE_QUOTA' }, 500000), { primary: '$0.25', native: '125,000 SITE_QUOTA' });
  assert.deepEqual(formatQuota(null, 500000, 'Unavailable'), { primary: 'Unavailable', native: null });

  const tree = buildAstelumeTree([
    { id: 'claude-3-7::vip::anthropic', name: 'claude-3-7 · vip · anthropic', inputModalities: ['text', 'image'], badge: { text: 'vip · 1.5x', tone: 'neutral' } },
    { id: 'claude-3-7::vip::openai', name: 'claude-3-7 · vip · openai', inputModalities: ['text', 'image'], badge: { text: 'vip · 1.5x', tone: 'neutral' } },
    { id: 'claude-3-7::free::openai', name: 'claude-3-7 · free · openai', inputModalities: ['text', 'image'], badge: { text: 'free · 0x', tone: 'neutral' } },
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].model, 'claude-3-7');
  assert.equal(tree[0].groups.length, 2);
  assert.equal(tree[0].groups[0].routes.length, 2);

  let definition;
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window: { __ModuleLoader__: { load: value => { definition = value; } } } });
  const plugin = definition.factory(() => ({ createElement: () => null }));
  const registrations = [];
  plugin.apply({
    effect: f => f(),
    locale: { register: () => () => {}, resolveText: x => x },
    slots: {
      inject: (_name, f) => f(),
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    inject: (deps, cb) => {
      assert.deepEqual(Array.from(deps), ['slots', 'modelDirectories', 'sessions']);
      cb({
        slots: { inject: (_n, f) => f(), register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; } },
        modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => ({ groups: [] }) }, load: async () => {}, select: async () => ({ ok: true }) }) },
        sessions: { subagentAddress: () => undefined },
      });
    },
  });
  const pickerReg = registrations.find(r => r.opts.name === 'conversation.input.model');
  assert.ok(pickerReg, 'registers conversation.input.model');
  assert.equal(pickerReg.opts.priority, -5);
  assert.ok(pickerReg.opts.children['conversation.input.model.label']);
});
