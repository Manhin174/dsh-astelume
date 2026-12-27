// Optional integration check. Point at a *separate*, trusted installation of
// matching @deepseek-ai/{cordis,dsh-llm,dsh-credentials,dsh-tools} packages.
// Example: node test/real-host.mjs <directory containing node_modules>
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PATHS } from '../src/contract.js';

if (!process.argv[2]) throw new Error('Pass a directory containing the DSH installation to test');
const parentURL = pathToFileURL(resolve(process.argv[2], 'package.json')).href;
const installed = createRequire(parentURL);
const { version } = installed('@deepseek-ai/dsh-llm/package.json');
const legacy = version.startsWith('0.2.'), modern = !legacy && !version.startsWith('0.3.');
registerHooks({ resolve(name, context, next) {
  if (name.startsWith('@deepseek-ai/')) return next(name, { ...context, parentURL });
  return next(name, context);
} });
const { Context } = await import('@deepseek-ai/cordis');
const { ToolsService } = await import('@deepseek-ai/dsh-tools');
const llm = await import('@deepseek-ai/dsh-llm');
const plugin = await import('../index.js');

const ctx = new Context();
const runtime = new llm.LlmRuntime(ctx);
ctx.provide('systemPrompt', { tools() {} });
const tools = new ToolsService(ctx);
const lookup = (tools.getRegistration ?? tools.registered ?? tools.get).bind(tools);
const routes = new Map(), updated = [], posts = [];
const token = 'synthetic-fixture';
ctx.provide('credentials', {
  readRecord: async () => ({ kind: 'grant', payload: { api_key: token, device_id: 7 } }),
  modifyRecord: async () => assert.fail('No credential writes'),
});
ctx.provide('attachments', {
  fileHostPath: () => '/hidden/path',
  readImageRequest: async (_, t) => ({ data: Uint8Array.of(1, 2, 3), mediaType: 'image/png', width: t.width, height: t.height }),
});
ctx.provide('fs', { processPathFromHostPath: () => '/mapped/file' });
if (legacy) ctx.provide('connection', { requestRejection() {} });
ctx.provide('webServer', {
  ...legacy ? {} : { authorize() {}, authPolicy() {} },
  register(r) { routes.set(r.path, r); return () => { routes.delete(r.path); }; },
});
ctx.on('llm/models-updated', provider => { updated.push(provider); });

const docs = {
  [PATHS.catalog]: { success: true, data: [{ model_name: 'model', enable_groups: ['safe', 'cheap'],
    supported_endpoint_types: ['openai'], reasoning_levels: ['off', 'low', 'high'], context_window: 4096,
    max_tokens: 4096, input_modalities: ['text', 'image'] }], group_ratio: { safe: 2, cheap: 1 } },
  [PATHS.config]: { success: true, data: { version: 1, config: { enabled_models: null,
    selection: { model: 'model', group: 'safe', protocol: 'openai', reasoning: 'high' }, image_generation: false } } },
  [PATHS.deviceStatus]: { success: true, data: { device_id: 7, scopes: ['inference', 'catalog:read'],
    expires_at: Math.floor(Date.now() / 1000) + 1800, requires_reauthorization: false } },
  [PATHS.routing]: { success: true, data: { version: 0, policy: null, legacy: true } },
};
let mode = 'ok', streamSignal;
globalThis.fetch = async (url, init) => {
  const path = new URL(url).pathname;
  if (init.method === 'GET') { assert(docs[path], path); return Response.json(docs[path]); }
  assert.equal(path, '/v1/chat/completions');
  assert.equal(init.headers.authorization, 'Bearer ' + token);
  assert(init.headers['user-agent']);
  posts.push({ body: JSON.parse(init.body), group: init.headers['X-Astelume-Group'] });
  if (mode === 'error') return new Response('rate limit', { status: 429,
    headers: { 'retry-after': '4', 'request-id': 'fail', 'x-trace-id': 'fail2' } });
  if (mode === 'stall') {
    streamSignal = init.signal;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
  }
  const frame = { choices: [{ delta: { content: 'ok' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 7, completion_tokens: 4, completion_tokens_details: { reasoning_tokens: 2 } } };
  return new Response(`data: ${JSON.stringify(frame)}\n\n`,
    { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req', 'x-trace-id': 'trace' } });
};
const settle = () => new Promise(resolve => setImmediate(resolve));
const fiber = await ctx.plugin(plugin);
await settle();
assert.equal(runtime.listProviders().length, 1);
assert.deepEqual(runtime.listConfigurableProviders()[0].nativeAuth, { env: ['ASTELUME_API_KEY'], oauth: true });
assert(lookup('astelume_settings'));
assert(lookup('astelume_image_attempt'));
for (const kind of ['image', 'video', 'audio']) assert.equal(lookup(`astelume_${kind}_generate`), undefined);
const models = await runtime.listModels('astelume');
assert.equal(models.length, legacy ? 2 : 1);
const model = models[0].id;
const request = { provider: 'astelume', model, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] };
const call = await runtime.prepareCall({ provider: 'astelume', model });
const results = await Array.fromAsync(call.stream({ ...request, ...call.config, purpose: 'title' }));
const end = results.at(-1);
assert.equal(end.reason.kind, 'max-tokens');
assert.equal(posts[0].body.reasoning_effort, 'none');
assert.equal(posts[0].group, legacy ? 'safe' : 'cheap');
if (modern) {
  assert.deepEqual(updated, ['astelume']);
  assert.equal(end.requestId, 'req');
  assert.equal(end.traceId, 'trace');
  assert.equal(end.reason.maxTokens, posts[0].body.max_completion_tokens);
  assert(end.reason.maxTokens < 4096);
  assert.equal(results.find(e => e.type === 'usage').usage.reasoningTokens, 2);
  const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), name: 'f.md', bytes: 42 };
  await Array.fromAsync(runtime.stream({ ...request, messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }] }));
  assert.equal(posts.at(-1).body.messages[0].content, llm.fileHandleText(ref, '/mapped/file'));
  mode = 'error';
  const failed = await Array.fromAsync(runtime.stream(request));
  const failure = failed.at(-1).reason.failure;
  assert.equal(failure.code, 'RATE_LIMIT');
  assert.equal(failure.status, 429);
  assert.equal(failure.providerRetryAfterMs, 4000);
  assert.equal(failure.requestId, 'fail');
  assert.equal(failure.traceId, 'fail2');
  assert.match(failure.message, /cheap/);
  assert.equal(posts.at(-1).body.reasoning_effort, 'high');
  mode = 'ok';
  const images = Array.from({ length: 23 }, () => ({ type: 'image', attachment: {
    attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 3, width: 120, height: 90,
  } }));
  const offload = await Array.fromAsync(runtime.stream({ ...request, messages: [{ role: 'user', content: images }] }));
  assert.equal(offload.at(-1).reason.failure.code, 'IMAGE_OFFLOAD_REQUIRED');
  assert.equal(offload.at(-1).reason.failure.offloadImages, 3);
  assert.equal(posts.length, 3);
}

mode = 'stall';
const inflight = Array.fromAsync(runtime.stream(request));
await settle();
assert(streamSignal);
await fiber.dispose();
assert(streamSignal.aborted);
assert.equal((await inflight).at(-1).reason.kind, 'aborted');
await settle();
assert.equal(runtime.listProviders().length, 0);
assert.equal(runtime.listConfigurableProviders().length, 0);
assert.equal(lookup('astelume_settings'), undefined);
assert.equal(routes.size, 0);
console.log(`DSH ${version} Cordis, LlmRuntime and ToolsService passed with fixture transport`);
