import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DeviceFlow } from '../src/device.js';
import { PATHS } from '../src/contract.js';

// Resolve only the entry point's two runtime peers. No installed DSH instance,
// credential files or external transport are used by the default test suite.
const peerModules = {
  '@deepseek-ai/dsh-credentials': 'export const credentialKey = (scope, id) => scope + "/" + id',
  '@deepseek-ai/dsh-llm': `export class LlmAdapter {}
    export class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }
    export const attributionHeaders = () => ({'user-agent': 'fixture'})`,
};
const hooks = registerHooks({ resolve(name, context, next) {
  if (!Object.hasOwn(peerModules, name)) return next(name, context);
  return { url: 'data:text/javascript,' + encodeURIComponent(peerModules[name]), shortCircuit: true };
} });
const plugin = await import('../index.js');
hooks.deregister();

const settle = () => new Promise(resolve => setImmediate(resolve));
function mount(t, version, alias = false) {
  const disposers = [], emitted = [], changes = [], tasks = [];
  const controller = new AbortController();
  const views = new Map(), listeners = new Map(), tools = new Map();
  const state = { calls: 0, replacements: 0, generation: 1 };
  const task = async run => {
    assert.equal(typeof run, 'function');
    const active = run();
    tasks.push(active);
    return active;
  };
  const server = { getOrigin: () => 'http://localhost:1234',
    ...(version === 2 ? {} : { authorize() {}, authPolicy() { return 'required'; } }),
    register(route) { views.set(route.path, route); return () => { views.delete(route.path); }; } };
  const credentials = { async modifyRecord() {}, async readRecord() {
    return { kind: 'grant', payload: { api_key: 'fixture-only-key', device_id: state.generation } };
  } };
  const records = { webServer: server, credentials, ...(version === 2 ? { connection: { requestRejection() {} } } : {}) };
  const ctx = {
    fiber: version === 4 ? { signal: controller.signal, ...(alias ? {} : { task }) } : {},
    ...(alias ? { task } : {}),
    attachments: {},
    get(key) { assert.doesNotMatch(key, /\./); return records[key]; },
    effect(run) { disposers.push(run()); },
    emit(name, value) { emitted.push([name, value]); },
    on(name, listener, options) {
      assert.notEqual(typeof options, 'boolean');
      listeners.set(name, listener);
    },
    inject(keys, apply) {
      assert.ok(keys.every(k => !k.includes('.')));
      if (keys.includes('webServer')) apply(ctx);
    },
    llm: {
      registerConfigurableProviders([entry]) {
        state.entry = entry;
        return Object.assign(() => { state.entry = null; }, { replace([updated]) { state.entry = updated; } });
      },
      registerAdapter(providers, adapter) {
        assert.deepEqual(providers, ['astelume']); state.adapter = adapter;
        return Object.assign(() => { state.adapter = null; }, { replace() { state.replacements++; } });
      },
    },
    tools: { register(definition) {
      tools.set(definition.name, definition); return () => { tools.delete(definition.name); };
    } },
  };
  const docs = {
    [PATHS.catalog]: { success: true, data: [{ model_name: 'm', enable_groups: ['g'], supported_endpoint_types: ['openai'] }],
      group_ratio: { g: 1 } },
    [PATHS.config]: { version: 0, config: { enabled_models: null, selection: null, image_generation: false } },
    [PATHS.routing]: { version: 0, policy: null, legacy: true },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.calls++;
    const path = new URL(url).pathname;
    if (state.stall) {
      changes.push(options.signal);
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }));
    }
    assert.equal(options.method, 'GET');
    if (path === PATHS.deviceStatus) return Response.json({ device_id: state.generation, scopes: ['catalog:read', 'inference'],
      expires_at: Math.floor(Date.now() / 1000) + 5000, requires_reauthorization: false });
    assert(Object.hasOwn(docs, path)); return Response.json(docs[path]);
  });
  plugin.apply(ctx);
  const dispose = () => {
    for (const release of disposers.splice(0).reverse()) release?.();
  };
  t.after(dispose);
  return { state, listeners, views, tools, changes, emitted, tasks, controller, dispose };
}

for (const [version, alias] of [[2], [3], [4, false], [4, true]]) {
  test(`DSH 0.${version} ${alias ? 'ctx.task' : 'fiber'} startup, credential notifications, model discovery and shutdown`, async t => {
    const f = mount(t, version, alias);
    await settle();
    assert.equal(f.state.entry.declared, false);
    assert.deepEqual(f.state.entry.nativeAuth, { env: ['ASTELUME_API_KEY'], oauth: true });
    assert.equal(f.state.adapter.compact, version !== 2);
    assert.equal(f.views.get('/astelume-plugin/status').auth, 'required');
    assert.equal(f.tools.has('astelume_image_generate'), false);
    assert.deepEqual([...f.listeners.keys()], ['credentials/record-updated']);
    assert.deepEqual(f.emitted, version === 4 ? [['llm/models-updated', 'astelume']] : []);
    assert.equal(f.state.replacements, version === 4 ? 0 : 1);
    assert.equal(f.tasks.length > 0, version === 4);
    const calls = f.state.calls;
    f.listeners.get('credentials/record-updated')('unrelated/device');
    await settle();
    assert.equal(f.state.calls, calls);
    f.state.generation++;
    f.listeners.get('credentials/record-updated')('dsh-astelume/device');
    await settle();
    assert.ok(f.state.calls > calls);
    f.state.stall = true;
    const pending = f.state.adapter.listModels();
    await settle();
    assert.ok(f.changes.length > 0);
    if (version === 4) {
      f.controller.abort();
      assert.ok(f.changes.every(signal => signal.aborted), 'Fiber abort precedes task settlement and effect disposal');
    }
    f.dispose();
    await pending;
    assert.ok(f.changes.every(signal => signal.aborted));
    assert.equal(f.state.adapter, null); assert.equal(f.state.entry, null);
    assert.equal(f.views.size, 0); assert.equal(f.tools.size, 0);
  });
}

test('Fiber abort immediately cancels a device redemption and forbids another start or poll', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const tasks = [];
  const api = { keyRequest: async (path, _body, signal) => {
    if (path === PATHS.start) return { device_code: 'unit', user_code: 'CODE',
      verification_uri: 'https://astelume.cc.cd/dsh/authorize', expires_in: 120, interval: 1 };
    started.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }));
  } };
  let now = 0;
  const flow = new DeviceFlow(api, {}, () => {}, () => now, { signal: controller.signal,
    runTask(run) { const p = run(); tasks.push(p); return p; } });
  await flow.start();
  now = 2000;
  const polling = flow.poll();
  const signal = await started.promise;
  controller.abort();
  await polling;
  assert.equal(signal.aborted, true);
  assert.equal(flow.view(), null); assert.equal(flow.failure, null);
  await assert.rejects(flow.start(), /CANCELLED/);
  await flow.poll();
  assert.equal(tasks.length, 2);
});
