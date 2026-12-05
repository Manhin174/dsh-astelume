import test from 'node:test';
import assert from 'node:assert/strict';
import { adapterClass } from '../src/provider.js';
import { AstelumeState } from '../src/state.js';
import { PATHS } from '../src/contract.js';
import { SiteApi } from '../src/http.js';
import { Vault } from '../src/vault.js';

class AdapterBase {}
class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }
const Adapter = adapterClass({ LlmAdapter: AdapterBase, LlmError, attributionHeaders: () => ({ 'x-source': 'test' }) });
const route = { id: 'm::safe::openai', model: 'm', group: 'safe', protocol: 'openai', reasoning: [], max_tokens: null };
const options = { provider: 'astelume', model: route.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

async function collect(adapter, input = options) {
  const events = [];
  for await (const event of adapter.stream(input)) events.push(event);
  return events;
}

test('stream uses the admitted credential and group for exactly one synthetic SSE dispatch', async () => {
  const f = reasoningFixture(null, []);
  const events = await collect(f.adapter);
  assert.equal(f.dispatches.length, 1);
  const [{ url, init }] = f.dispatches;
  assert.equal(new URL(url).pathname, '/v1/chat/completions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['X-Astelume-Group'], 'safe');
  assert.equal(init.headers.authorization, 'Bearer unit-only-provider-grant');
  assert.equal(JSON.parse(init.body).model, 'm');
  assert.equal(init.redirect, 'error');
  assert.equal(events.find(event => event.type === 'text-delta').text, 'ok');
  assert.deepEqual(events.filter(event => event.type === 'finish').map(event => event.reason.kind), ['stop']);
});

test('policy refusal and image input fail before transport', async () => {
  const f = reasoningFixture(null, []);
  await assert.rejects(() => collect(f.adapter, { ...options, reasoningEffort: 'high' }), /REASONING_NOT_DECLARED/);
  await assert.rejects(() => collect(f.adapter, { ...options, messages: [{ role: 'user', content: [{ type: 'image', data: 'fake' }] }] }), /INPUT_MODALITY_UNVERIFIED/);
  f.config.config.enabled_models = [];
  f.state.invalidateRouteCache();
  await assert.rejects(() => collect(f.adapter), /MODEL_NOT_WHITELISTED/);
  assert.equal(f.dispatches.length, 0);
});

test('a new device after successful routeFor admission is rejected at dispatch', async () => {
  const f = reasoningFixture(null);
  const routeFor = f.state.routeFor.bind(f.state);
  f.state.routeFor = async (...args) => {
    const admitted = await routeFor(...args);
    f.replaceGrant(); // After all fresh reads and the route's own boundKey succeeded.
    return admitted;
  };
  await assert.rejects(() => collect(f.adapter), /CONNECTION_CHANGED/);
  assert.equal(f.dispatches.length, 0);
});

test('ambiguous stream transport fails once and the provider advertises no automatic retry', async () => {
  const f = reasoningFixture(null);
  f.loseTransport();
  await assert.rejects(() => collect(f.adapter), { code: 'TRANSPORT', message: 'Astelume transport failed' });
  assert.equal(f.dispatches.length, 1);
  assert.equal(f.adapter.providerRetryPolicy('astelume').maxRetries, 0);
});

function reasoningFixture(selection, levels = ['low', 'high']) {
  const reads = []; const writes = []; const dispatches = []; let sent; let rejectConfig = false; let loseTransport = false;
  let grant = { device_id: 9, api_key: 'unit-only-provider-grant' };
  const vault = new Vault({ readRecord: async () => ({ kind: 'grant', payload: grant }) }, 'unit-stream-grant');
  vault.key = async () => { assert.fail('unbound credential lookup is forbidden during admission and dispatch'); };
  const config = { version: 1, config: { enabled_models: null, selection, image_generation: false } };
  const documents = { [PATHS.config]: { success: true, data: config }, [PATHS.routing]: { success: true, data: { version: 0, policy: null, legacy: true } },
    [PATHS.catalog]: { success: true, data: [{ model_name: 'm', enable_groups: ['safe'], supported_endpoint_types: ['openai'], reasoning_levels: levels }], group_ratio: { safe: 1 } } };
  const api = new SiteApi(vault, async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === 'GET') reads.push(path); else writes.push(path);
    assert.equal(init.headers.authorization, `Bearer ${grant.api_key}`);
    if (rejectConfig && path === PATHS.config) return new Response('', { status: 401 });
    assert.ok(Object.hasOwn(documents, path));
    return Response.json(documents[path]);
  });
  const state = new AstelumeState(api, vault);
  const adapter = new Adapter(state, vault, async (url, init) => {
    dispatches.push({ url, init });
    if (loseTransport) throw new Error(`must not publish ${grant.api_key}`);
    sent = JSON.parse(init.body);
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  return { adapter, state, reads, writes, dispatches, config, get sent() { return sent; }, denyConfig() { rejectConfig = true; },
    replaceGrant() { grant = { device_id: 12, api_key: 'unit-only-replacement' }; }, loseTransport() { loseTransport = true; } };
}
const preferred = { model: 'm', group: 'safe', protocol: 'openai', reasoning: 'high' };

test('exact supported saved reasoning is exposed as model default and used only when effort is absent', async () => {
  const f = reasoningFixture(preferred); const snapshot = JSON.stringify(f.config);
  const info = await f.adapter.resolveModel('astelume', route.id);
  assert.equal(info.reasoning.defaultEffort, 'high');
  for await (const _ of f.adapter.stream(options)) {}
  assert.equal(f.sent.reasoning_effort, 'high');
  for await (const _ of f.adapter.stream({ ...options, reasoningEffort: 'low' })) {}
  assert.equal(f.sent.reasoning_effort, 'low');
  assert.equal(JSON.stringify(f.config), snapshot); assert.deepEqual(f.writes, []);
  assert.ok(f.reads.every(path => [PATHS.config, PATHS.routing, PATHS.catalog].includes(path)));
});

for (const [label, selection] of [
  ['different model', { ...preferred, model: 'other' }], ['different group', { ...preferred, group: 'other' }],
  ['different protocol', { ...preferred, protocol: 'anthropic' }], ['undeclared effort', { ...preferred, reasoning: 'max' }],
  ['no selection', null], ['provider default', { ...preferred, reasoning: null }],
]) test(`saved reasoning fallback ignores ${label}`, async () => {
  const f = reasoningFixture(selection);
  assert.equal((await f.adapter.resolveModel('astelume', route.id)).reasoning.defaultEffort, undefined);
  for await (const _ of f.adapter.stream(options)) {}
  assert.equal(Object.hasOwn(f.sent, 'reasoning_effort'), false); assert.deepEqual(f.writes, []);
});

test('saved effort cannot bypass fresh read failure or replace invalid explicit effort', async () => {
  const f = reasoningFixture(preferred);
  await assert.rejects(async () => { for await (const _ of f.adapter.stream({ ...options, reasoningEffort: 'max' })) {} }, /REASONING_NOT_DECLARED/);
  assert.equal(f.sent, undefined);
  f.state.config = f.config; f.denyConfig(); f.state.invalidateRouteCache();
  await assert.rejects(async () => { for await (const _ of f.adapter.stream(options)) {} }, /AUTH_REQUIRED/);
  assert.equal(f.sent, undefined); assert.deepEqual(f.writes, []);
});

test('provider classifies CONTEXT_WINDOW_EXCEEDED, QUOTA, EMPTY_RESPONSE and redacts secrets', async () => {
  const f = reasoningFixture(null, []);
  const adapterWithBody = (status, body) => new Adapter(f.state, { boundKey: async () => 'sk-secret-key-123456' }, async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

  await assert.rejects(() => collect(adapterWithBody(400, { error: { message: 'This model maximum context length is 128000 tokens, Bearer sk-secret-key-123456' } })), err => {
    assert.equal(err.code, 'CONTEXT_WINDOW_EXCEEDED');
    assert.doesNotMatch(err.message, /sk-secret-key-123456/);
    return true;
  });

  await assert.rejects(() => collect(adapterWithBody(402, { error: { message: 'insufficient balance' } })), { code: 'QUOTA' });

  const emptyAdapter = new Adapter(f.state, { boundKey: async () => 'sk-secret-key-123456' }, async () =>
    new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
  await assert.rejects(() => collect(emptyAdapter), { code: 'EMPTY_RESPONSE' });
});

test('vision-capable model resolves DSH image attachment and passes it to transport', async () => {
  const f = reasoningFixture(null, []);
  const visionAdapter = new Adapter({
    routeFor: async () => ({ id: 'gpt-4o::safe::openai', model: 'gpt-4o', group: 'safe', protocol: 'openai', reasoning: [], max_tokens: null, input_modalities: ['text', 'image'] }),
  }, { boundKey: async () => 'sk-unit' }, async (_url, init) => {
    f.dispatches.push(JSON.parse(init.body));
    return new Response('data: {"choices":[{"delta":{"content":"looks good"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }, {
    readImageRequest: async () => ({ data: Uint8Array.from([1, 2, 3]), mediaType: 'image/png' }),
  });

  const events = await collect(visionAdapter, {
    provider: 'astelume', model: 'gpt-4o::safe::openai',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', bytes: 3, width: 10, height: 10 } }] }],
  });
  assert.equal(events.find(e => e.type === 'text-delta').text, 'looks good');
  assert.equal(f.dispatches[0].messages[0].content[1].type, 'image_url');
});
