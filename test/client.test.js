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
  const revokeRequests = f => f.requests.filter(r => r.path !== '/api/astelume/dsh/usage');
  await ui.click('revoke'); assert.ok(ui.button('revokeConfirm')); assert.equal(revokeRequests(f).length, 0);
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
  assert.equal(f.record, f.initial); assert.equal(f.requests.filter(r => r.path !== '/api/astelume/dsh/usage').length, 0);
  await ui.click('localResetKeep');
  assert.equal(ui.button('localResetConfirm'), undefined); assert.equal(f.record, f.initial); assert.equal(f.deletes, 0);
  const cancelled = f.calls.find(call => call.path === 'local-reset/cancel').body;
  assert.equal((await f.call('local-reset/confirm', { body: { ...cancelled, acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');

  await ui.click('localDisconnect'); ui.acknowledge(true); assert.equal(ui.button('localResetConfirm').props.disabled, false);
  await ui.click('localResetConfirm');
  assert.equal(f.record, undefined); assert.equal(f.syncs, 1); assert.equal(f.starts, 0); assert.equal(f.requests.filter(r => r.path !== '/api/astelume/dsh/usage').length, 0);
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

test('image switch requires trusted human toggle and disables safely on missing catalog scope', async t => {
  let allowed = true;
  let enabled = false;
  const calls = [];
  const snapshot = () => ({ connected: true, auth_mode: 'device', base_url: 'https://astelume.cc.cd',
    config: allowed ? { version: 4, config: { enabled_models: null, selection: null, image_generation: enabled } } : null,
    preferences_write: { available: allowed, reason: allowed ? null : 'CATALOG_SCOPE_REQUIRED', connection: 'fixture-connection' },
    image_tool: { authorized: true, can_enable: allowed && !enabled, snapshot: 'a'.repeat(64) }, image_models: null,
    image_catalog: [{ id: 'img', model: 'image-fixture', group: 'safe', mode: 'generate',
      sizes: ['1024x1024'], qualities: [], counts: [1], pricing_mode: 'native_usage' }] });
  const ui = clientHarness(async (url, init) => {
    calls.push([url, init.method, init.body && JSON.parse(init.body)]);
    if (url.endsWith('/media-enable/prepare')) return Response.json({ ...JSON.parse(init.body), confirmation: 'unit-only', expires_at: Date.now() + 5000 });
    if (url.endsWith('/media-settings')) { enabled = JSON.parse(init.body).enabled; return Response.json(snapshot()); }
    if (url.includes('/usage')) return Response.json({ available: false, reason: 'BACKEND_NOT_DEPLOYED' });
    return Response.json(snapshot());
  });
  t.after(() => ui.dispose());
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== 'object' ? [] : [value, ...nodes(value.children)];
  const findSwitch = () => nodes(ui.render()).find(node => node.type === 'input' && node.props.role === 'switch');
  ui.render(); await ui.settle();
  // Synthetic untrusted change must never enable paid image generation.
  await findSwitch().props.onChange({ target: { checked: true }, isTrusted: false });
  await ui.settle();
  assert.equal(calls.some(([, method]) => method === 'PUT'), false);
  // Missing catalog scope disables switch and blocks PUT.
  allowed = false; await ui.click('localStatus');
  assert.ok(ui.text().includes(ui.dictionaries.en.imagePreferencesScope));
  assert.equal(findSwitch().props.disabled, true);
  await findSwitch().props.onChange({ target: { checked: true }, isTrusted: true });
  assert.equal(calls.some(([, method]) => method === 'PUT'), false);
  // Restored scope allows explicit trusted toggle once.
  allowed = true; await ui.click('localStatus');
  assert.equal(findSwitch().props.disabled, false);
  await findSwitch().props.onChange({ target: { checked: true }, isTrusted: true });
  await ui.settle();
  assert.equal(calls.some(([, method]) => method === 'PUT'), false);
  await ui.button('confirm_image').props.onClick({ isTrusted: false });
  assert.equal(calls.some(([, method]) => method === 'PUT'), false);
  await ui.button('confirm_image').props.onClick({ isTrusted: true });
  await ui.settle();
  assert.deepEqual(calls.filter(([, m]) => m === 'PUT').map(c => [c[0], c[2].kind, c[2].enabled, c[2].models, c[2].confirmation]), [
    ['/astelume-plugin/media-settings', 'image', true, null, 'unit-only'],
  ]);
});

test('whitelist saves immediately, retains unsaved draft on CAS conflict without retry, and clears stale selection', async t => {
  const seen = [];
  let config = { version: 4, config: { enabled_models: null, selection: { model: 'old-text', group: 'safe', protocol: 'openai', reasoning: null }, image_generation: false } };
  let connection = 'conflict-fixture';
  let conflict = true;
  const ui = clientHarness(async (url, init) => {
    const body = init.body && JSON.parse(init.body);
    seen.push({ url, method: init.method, body });
    if (url.includes('/usage')) return Response.json({ available: false, reason: 'BACKEND_NOT_DEPLOYED' });
    if (url.endsWith('/whitelist')) {
      if (conflict) { config = { ...config, version: 5 }; return Response.json({ error: 'VERSION_CONFLICT' }, { status: 409 }); }
      config = { version: config.version + 1, config: { ...config.config, enabled_models: body.enabled_models, selection: null } };
      return Response.json({ connected: true, auth_mode: 'device', base_url: 'https://astelume.cc.cd', config,
        preferences_write: { available: true, connection }, catalog: [],
        image_catalog: [{ id: 'img-1', model: 'image-fixture', group: 'safe', mode: 'generate', sizes: ['1024x1024'], qualities: [], counts: [1] }] });
    }
    return Response.json({ connected: true, auth_mode: 'device', base_url: 'https://astelume.cc.cd', config,
      preferences_write: { available: true, connection }, catalog: [],
      image_catalog: [{ id: 'img-1', model: 'image-fixture', group: 'safe', mode: 'generate', sizes: ['1024x1024'], qualities: [], counts: [1] }] });
  });
  t.after(() => ui.dispose());
  ui.render(); await ui.settle();
  // Clearing stale selection immediately submits whitelist PUT; CAS conflict preserves draft without retry.
  await ui.click('clearUnavailableSelection');
  assert.ok(ui.text().includes(ui.dictionaries.en.error_VERSION_CONFLICT));
  assert.ok(ui.text().includes(ui.dictionaries.en.draft));
  assert.equal(seen.filter(call => call.method === 'PUT').length, 1);
  // Explicit retry succeeds with fresh version 5.
  conflict = false;
  await ui.click('save');
  assert.equal(ui.text().includes(ui.dictionaries.en.draft), false);
  assert.equal(ui.button('clearUnavailableSelection'), undefined);
  assert.deepEqual(seen.filter(call => call.method === 'PUT').map(c => c.body.version), [4, 5]);
  // Connection change resets any stale draft.
  conflict = true;
  await ui.click('clearAll');
  assert.ok(ui.text().includes(ui.dictionaries.en.draft));
  connection = 'different-connection';
  await ui.click('localStatus');
  assert.equal(ui.text().includes(ui.dictionaries.en.draft), false);
});

test('usage overview switches day/week/month and renders model share bars', async t => {
  const ranges = [];
  const ui = clientHarness(async url => {
    if (url.includes('/usage')) {
      const range = new URL(url, 'http://localhost').searchParams.get('range');
      ranges.push(range);
      return Response.json({ available: true, range, quota_per_unit: 500000,
        totals: { quota: 250000, prompt_tokens: 1000, completion_tokens: 500, requests: 3 },
        models: [{ model: 'claude-sonnet-5', quota: 200000, tokens: 1200, requests: 2 }], buckets: [] });
    }
    return Response.json({ connected: true, auth_mode: 'device', base_url: 'https://astelume.cc.cd',
      account: { display_name: 'Alice', group: 'vip', balance: { amount: 1000000, currency: 'SITE_QUOTA' }, quota_per_unit: 500000 },
      preferences_write: { available: true, connection: 'conn-usage' },
      config: { version: 1, config: { enabled_models: null, selection: null, image_generation: false } }, catalog: [] });
  });
  t.after(() => ui.dispose());
  ui.render(); await ui.settle(); await ui.settle();
  assert.ok(ui.text().includes('Alice'));
  assert.ok(ui.text().includes('claude-sonnet-5'));
  assert.ok(ui.text().includes('80%'));
  await ui.click('week'); await ui.settle();
  assert.deepEqual(ranges, ['day', 'week']);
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

test('UI pending view displays transient retry notice and keeps pending controls visible', async t => {
  const snapshot = {
    connected: false,
    pending: {
      user_code: 'WXYZ-5678',
      verification_uri: 'https://astelume.cc.cd/dsh/authorize?user_code=WXYZ-5678',
      expires_at: 4102444800000,
      interval: 5,
      status: 'pending',
      requested_scopes: ['inference', 'account:read', 'catalog:read'],
      last_error: 'NETWORK_UNAVAILABLE',
      consecutive_failures: 2,
    },
    failure: null,
  };
  const ui = clientHarness(async () => Response.json(snapshot));
  t.after(() => ui.dispose());
  ui.render(); await ui.settle();
  const content = ui.text();
  assert.ok(content.includes('WXYZ-5678'));
  assert.ok(content.includes(ui.dictionaries.en.pollRetrying));
  assert.ok(content.includes('NETWORK_UNAVAILABLE'));
  assert.ok(ui.button('authorize'));
  assert.ok(ui.button('localStatus'));
  assert.ok(ui.button('cancel'));
});
