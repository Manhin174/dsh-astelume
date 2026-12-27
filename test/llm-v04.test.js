import test from 'node:test';
import assert from 'node:assert/strict';
import { adapterClass, responseFacts } from '../src/provider.js';
import { AstelumeState } from '../src/state.js';
import { Vault } from '../src/vault.js';
import { Health } from '../src/health.js';
import { PATHS } from '../src/contract.js';
import { parseStream, projectFilesToText, serialize } from '../src/wire.js';

class LlmError extends Error {
  constructor(message, code, facts = {}) {
    super(message); this.code = code; this.failure = { message, code, ...facts };
  }
}
const runtime = { LlmAdapter: class {}, LlmError, attributionHeaders: () => ({ 'user-agent': 'fixture' }) };
const messages = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }];
const input = { provider: 'astelume', model: 'm', messages };
const image = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 25, width: 400, height: 3200 } };
const stream = (frames, headers) => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''),
  { headers: { 'content-type': 'text/event-stream', ...headers } });
const chat = (headers, finish_reason = 'stop') => stream([
  { choices: [{ delta: { content: 'ok' }, finish_reason }] },
  { usage: { prompt_tokens: 12, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 5 },
    completion_tokens_details: { reasoning_tokens: 2 } } },
], headers);

function fixture({ levels = ['off', 'low', 'high', 'xhigh'], protocol = 'openai', response = () => chat(), attachments,
  adapterOptions, helpers, policy = {} } = {}) {
  const reads = [], calls = [];
  let now = 1;
  const grant = { device_id: 1, api_key: 'fixture-only', base_url: 'https://unit.invalid' };
  const vault = new Vault({ readRecord: async () => ({ kind: 'grant', payload: grant }) }, 'test');
  const description = { model_name: 'm', enable_groups: ['main', 'alt', 'cheap', 'blocked'],
    supported_endpoint_types: [protocol], reasoning_levels: levels, input_modalities: ['text', 'image'],
    context_window: 32000, max_tokens: 8000 };
  const config = { enabled_models: ['m'], selection: { model: 'm', group: 'main', protocol, reasoning: 'xhigh' }, image_generation: false };
  const docs = {
    [PATHS.config]: { version: 3, config },
    [PATHS.catalog]: { success: true, data: [description], group_ratio: { main: 2, alt: 1, cheap: 0.1, blocked: 0 } },
    [PATHS.routing]: { legacy: false, version: 1, policy: { version: 1, mode: 'auto', groups: ['main', 'alt', 'cheap'],
      max_group_ratio: 2, model_groups: {}, max_requests_per_minute: 10, ...policy } },
  };
  const api = { request: async path => { reads.push(path); return docs[path]; } };
  const state = new AstelumeState(api, vault, () => {}, { clock: () => now });
  const Adapter = adapterClass({ ...runtime, ...helpers });
  const adapter = new Adapter(state, vault, async (url, init) => {
    const request = { url, group: init.headers['X-Astelume-Group'], headers: init.headers, body: JSON.parse(init.body) };
    calls.push(request);
    return response(request);
  }, attachments, adapterOptions);
  return { adapter, state, grant, description, docs, config, calls, reads, api, advance: () => { now += 31_000; } };
}
const run = (adapter, options = {}) => Array.fromAsync(adapter.stream({ ...input, ...options }));
const withImages = blocks => ({ messages: [{ role: 'user', content: blocks }] });

test('prepared call freezes route generation, session choice, model limits and key without a second admission', async () => {
  const f = fixture();
  await f.adapter.resolveModel('astelume', 'm');
  const prefs = f.state.sessionPrefs;
  const choice = { session: 'a', model: 'm', group: 'alt', protocol: 'openai' };
  prefs.save(f.state.routeCache.rows, choice);
  const call = await f.adapter.prepareCall('astelume', 'm');
  assert.equal(call.model.context.contextWindow, 32000);
  assert.deepEqual(call.model.inputModalities, ['text', 'image']);
  assert.equal(call.model.defaultMaxTokens, 8000);
  assert.doesNotMatch(JSON.stringify(call), /fixture-only/);
  prefs.save(f.state.routeCache.rows, { ...choice, group: 'cheap' });
  f.state.routeCache.rows[1].max_tokens = 64;
  f.description.max_tokens = 512;
  f.config.enabled_models = [];
  f.advance();
  f.grant.api_key = 'rotated';
  f.grant.base_url = 'https://alternate.invalid';
  await run(call, { sessionId: 'a' });
  assert.equal(f.reads.length, 3);
  const [sent] = f.calls;
  assert.equal(sent.group, 'alt');
  assert.equal(sent.body.max_completion_tokens, 8000);
  assert.equal(sent.headers.authorization, 'Bearer fixture-only');
  assert.equal(sent.headers['user-agent'], 'fixture');
  assert.equal(sent.url, 'https://unit.invalid/v1/chat/completions');
  assert.throws(() => call.stream(input), { code: 'INVALID_PREPARED_CALL' });
  await assert.rejects(run(f.adapter), /MODEL_NOT_WHITELISTED/);
  assert.equal(f.calls.length, 1);
});

test('connection withdrawal, mismatched model and aborted admission prevent prepared transport', async () => {
  const f = fixture();
  const call = await f.adapter.prepareCall('astelume', 'm');
  assert.throws(() => call.stream({ ...input, model: 'other' }), { code: 'INVALID_PREPARED_CALL' });
  f.state.clear();
  await assert.rejects(run(call), /CONNECTION_CHANGED/);
  await assert.rejects(f.adapter.prepareCall('astelume', 'm', AbortSignal.abort()), { code: 'ABORTED' });
  assert.equal(f.calls.length, 0);
});

test('aborting after preparation cancels transport even when stream has no separate signal', async () => {
  const f = fixture();
  const controller = new AbortController();
  const call = await f.adapter.prepareCall('astelume', 'm', controller.signal);
  controller.abort();
  await assert.rejects(run(call), { code: 'ABORTED' });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.state.health.snapshot(), []);
});

test('startup honors both persisted cost-control opt-outs before the first settings refresh', async () => {
  const f = fixture({ protocol: 'anthropic', response: () => stream([
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ]) });
  f.grant.prefs = { anthropic_cache: false, auxiliary_economy: false };
  await run(f.adapter, { purpose: 'title', system: 's'.repeat(1200) });
  assert.equal(f.calls[0].group, 'main');
  assert.doesNotMatch(JSON.stringify(f.calls[0].body), /cache_control|xhigh/);
});

test('an invalidated in-flight route read cannot repopulate the TTL cache', async () => {
  const f = fixture();
  const prior = f.api.request;
  const waiting = Promise.withResolvers(), started = Promise.withResolvers();
  f.api.request = async path => {
    if (path === PATHS.catalog) { started.resolve(); await waiting.promise; }
    return prior(path);
  };
  const reading = f.state.routeFor('m');
  await started.promise;
  f.state.invalidateRouteCache();
  waiting.resolve();
  await reading;
  assert.equal(f.state.routeCache, null);
  await f.state.routeFor('m');
  assert.equal(f.reads.length, 6);
});

test('purpose avoids inherited high effort and chooses the cheapest healthy authorized group without session writes', async () => {
  const f = fixture();
  for (const group of ['main', 'alt', 'blocked']) f.state.health.record('m', group, 10);
  f.state.health.record('m', 'cheap', null, 'RATE_LIMIT');
  await f.adapter.resolveModel('astelume', 'm');
  const prefs = f.state.sessionPrefs;
  prefs.save(f.state.routeCache.rows, { session: 'a', model: 'm', group: 'main', protocol: 'openai' });
  const before = structuredClone(prefs.entries);
  const call = await f.adapter.prepareCall('astelume', 'm');
  assert.equal(call.model.reasoning.defaultEffort, undefined, 'Host must not materialize xhigh before handing us purpose');
  await run(call, { purpose: 'title', sessionId: 'a' });
  await run(f.adapter, { purpose: 'review', sessionId: 'a', reasoningEffort: 'high' });
  f.state.advanced = { ...f.state.advanced, auxiliary_economy: false };
  await run(f.adapter, { purpose: 'translate', sessionId: 'a' });
  await run(f.adapter, { sessionId: 'a' });
  assert.deepEqual(f.calls.map(c => c.group), ['alt', 'alt', 'main', 'main']);
  assert.deepEqual(f.calls.map(c => c.body.reasoning_effort), ['none', 'high', 'none', 'xhigh']);
  assert.deepEqual(prefs.entries, before);
});

test('auxiliary requests honor disabled failover, exact ids, undeclared levels and authorized zero-cost routes', async () => {
  const f = fixture({ levels: ['high', 'xhigh'], policy: { auto_failover: false } });
  await run(f.adapter, { purpose: 'review' });
  assert.equal(f.calls[0].group, 'main');
  assert.equal(f.calls[0].body.reasoning_effort, undefined);
  await assert.rejects(run(f.adapter, { purpose: 'review', reasoningEffort: 'off' }), /REASONING_NOT_DECLARED/);
  const exact = fixture({ levels: ['low', 'high'], policy: { groups: ['main', 'blocked'] } });
  await run(exact.adapter, { purpose: 'title', model: 'm::main::openai' });
  await run(exact.adapter, { purpose: 'title' });
  assert.deepEqual(exact.calls.map(c => c.group), ['main', 'main'], 'measured healthy beats untested');
  exact.state.health.clear();
  await run(exact.adapter, { purpose: 'title' });
  assert.equal(exact.calls.at(-1).group, 'blocked');
  assert.equal(exact.calls.at(-1).body.reasoning_effort, 'low');
});

test('health rings bound both groups and samples and keep errors detached and connection-local', () => {
  const health = new Health(3, 2);
  health.record('m', 'old', 999);
  health.record('m', 'bad', null, 'QUOTA');
  health.record('m', 'a', 999);
  assert.equal(health.get('m', 'old'), null);
  assert.equal(health.get('m', 'bad').status, 'red');
  health.record('m', 'a', 101);
  health.record('m', 'a', null, 'SERVER');
  health.record('m', 'a', 103);
  health.record('m', 'a', null, 'ABORTED');
  assert.deepEqual(health.get('m', 'a'), { model: 'm', group: 'a', ttft_ms: 102, success_rate: 2 / 3,
    samples: 3, status: 'amber', last_error: 'SERVER' });
  health.record('m', 'a', 120);
  health.record('m', 'a', 140);
  const view = health.snapshot();
  view.at(-1).status = 'red';
  assert.equal(health.get('m', 'a').status, 'green');
  assert.equal(health.get('m', 'a').last_error, null);
  health.record('m', 'a', 100, 'sk-bad-untrusted-error');
  assert.doesNotMatch(JSON.stringify(health.snapshot()), /sk-/);
  health.clear();
  assert.deepEqual(health.snapshot(), []);
});

for (const [status, code] of [[429, 'RATE_LIMIT'], [503, 'SERVER']]) {
  test(`HTTP ${status} reports safe failure facts, a measured alternative and no retries`, async () => {
    const f = fixture({ response: () => Response.json({ error: { message: 'secret fixture-only code_verifier=hidden' } },
      { status, headers: { 'x-request-id': 'req.A+1', 'trace-id': 'trace-b', 'retry-after': '1.25' } }) });
    f.state.health.record('m', 'blocked', 1);
    f.state.health.record('m', 'alt', 10);
    await assert.rejects(run(f.adapter), error => {
      assert.equal(error.code, code);
      assert.match(error.message, /main.*alt/);
      assert.doesNotMatch(error.message, /blocked|fixture-only|hidden/);
      assert.deepEqual(error.failure, { code, message: error.message, status, requestId: 'req.A+1', traceId: 'trace-b',
        providerRetryAfterMs: 1250 });
      return true;
    });
    assert.equal(f.calls.length, 1);
    assert.equal(f.adapter.providerRetryPolicy().maxRetries, 0);
    assert.equal(f.state.health.get('m', 'main').last_error, code);
    assert.equal(f.state.health.get('m', 'main').ttft_ms, null);
  });
}

test('provider facts accept positive HTTP dates, discard zero, malformed retry values and reflected identifiers', () => {
  const now = Date.UTC(2026, 8, 15);
  const facts = retry => responseFacts(new Response('', { status: 500, headers: { 'retry-after': retry,
    'x-request-id': 'sk-dsh_redacted', 'request-id': 'safe', 'x-trace-id': 'fixture-only' } }), 'fixture-only', now);
  assert.deepEqual(facts(new Date(now + 8000).toUTCString()), { requestId: 'safe', status: 500, providerRetryAfterMs: 8000 });
  for (const value of ['0', '-1', 'invalid', new Date(now - 1000).toUTCString()]) {
    assert.deepEqual(facts(value), { requestId: 'safe', status: 500 });
  }
});

test('successful stream carries terminal IDs, clamped output cap, disjoint usage and live TTFT', async () => {
  const f = fixture({ response: () => chat({ 'request-id': 'r', 'x-ds-trace-id': 't' }, 'length') });
  const chunks = await run(f.adapter, { maxTokens: 9000 });
  assert.deepEqual(chunks.at(-1).reason, { kind: 'max-tokens', maxTokens: 8000 });
  assert.equal(chunks.at(-1).requestId, 'r');
  assert.equal(chunks.at(-1).traceId, 't');
  assert.deepEqual(chunks.at(-2).usage, { inputTokens: 7, outputTokens: 4, cacheReadTokens: 5,
    cacheWriteTokens: 0, totalTokens: 16, reasoningTokens: 2 });
  const health = f.state.health.get('m', 'main');
  assert.equal(health.status, 'green'); assert.ok(Number.isInteger(health.ttft_ms));
  await run(f.adapter, { maxTokens: 2372 });
  assert.equal(f.calls[1].body.max_completion_tokens, 2372, 'do not raise a cap lowered by fitOutputCap');
  f.state.clear();
  assert.deepEqual(f.state.health.snapshot(), []);
});

test('Responses and Gemini report reasoning separately without double counting it in output or totals', async () => {
  const examples = [
    ['openai-response', [
      { type: 'response.output_text.delta', delta: 'ok' },
      { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' },
        usage: { input_tokens: 8, output_tokens: 5, output_tokens_details: { reasoning_tokens: 3 } } } },
    ]],
    ['gemini', [{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'MAX_TOKENS' }],
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 3 } }]],
  ];
  for (const [protocol, frames] of examples) {
    const events = await Array.fromAsync(parseStream(protocol, stream(frames).body));
    assert.equal(events.at(-1).reason.kind, 'max-tokens');
    assert.deepEqual(events.at(-2).usage, { inputTokens: 8, outputTokens: 5, cacheReadTokens: 0,
      cacheWriteTokens: 0, reasoningTokens: 3, totalTokens: 13 });
  }
});

test('structured failure retains provider identity after a malformed stream without exposing SSE contents', async () => {
  const f = fixture({ response: () => stream([{ error: { message: 'sk-do-not-expose' } }], { 'x-request-id': 'r', 'trace-id': 't' }) });
  await assert.rejects(run(f.adapter), e => {
    assert.equal(e.failure.requestId, 'r');
    assert.equal(e.failure.traceId, 't');
    assert.equal(e.failure.code, 'SERVER');
    assert.doesNotMatch(e.message, /sk-/);
    return true;
  });
  assert.equal(f.state.health.get('m', 'main').last_error, 'SERVER');
});

test('pre-aborted and in-flight requests stop promptly without retry or unhealthy observations', async () => {
  const controller = new AbortController();
  const waiting = Promise.withResolvers();
  const f = fixture({ adapterOptions: { signal: controller.signal }, response: () => new Response(new ReadableStream({
    pull() { waiting.resolve(); },
  }), { headers: { 'content-type': 'text/event-stream' } }) });
  const pending = run(f.adapter);
  await waiting.promise; controller.abort();
  await assert.rejects(pending, { code: 'ABORTED' });
  await assert.rejects(run(f.adapter), { code: 'ABORTED' });
  assert.equal(f.calls.length, 1); assert.deepEqual(f.state.health.snapshot(), []);
});

test('read-only FileBlock projection matches DSH syntax, never trusts arbitrary paths and uses an injected host projector', async () => {
  const ref = { attachmentId: 'sha256:1234abcd5678', name: 'a"b.txt', bytes: 4 };
  const original = [{ role: 'user', content: [{ type: 'file', attachment: ref, path: '/private' }] }];
  const fallback = projectFilesToText(original);
  assert.match(fallback[0].content[0].text, /File "a\\"b\.txt" \(4 bytes, sha256:1234abcd\).*cannot access/);
  assert.doesNotMatch(fallback[0].content[0].text, /private/);
  assert.equal(original[0].content[0].type, 'file');
  for (const protocol of ['openai', 'openai-response', 'anthropic', 'gemini']) {
    const wire = serialize(protocol, { ...input, messages: original, maxTokens: 200 }, 'm', { resolveFilePath: () => '/mounted' });
    assert.match(JSON.stringify(wire), /verbatim read-only copy saved at.*mounted/);
  }
  let invoked = 0;
  const f = fixture({ helpers: { projectFilesToText(messages, resolvePath) {
    invoked++; return projectFilesToText(messages, resolvePath);
  } }, adapterOptions: { resolveFilePath: () => '/execution/f' } });
  await run(f.adapter, { messages: original });
  assert.equal(invoked, 1);
  assert.match(f.calls[0].body.messages[0].content, /\/execution\/f/);
});

test('request-image pricing is synchronous, proportional, per occurrence and independent of transport', async () => {
  const f = fixture({ helpers: { requestImageHandleText: (_ref, target) => `preview ${target.width}x${target.height}`,
    offloadedImageText: () => 'omitted' } });
  for (const [protocol, edge] of [['anthropic', 1568], ['openai', 2048], ['openai-response', 2048], ['gemini', 3072]]) {
    const id = 'm::main::' + protocol;
    const target = f.adapter.imageRequestTarget('astelume', id, image.attachment);
    assert.equal(target.height, edge); assert.equal(target.width, Math.floor(edge / 8));
    assert.ok(target.imageTargetBytes > 0 && target.imageTargetBytes <= target.maxImageBytes);
    const pricing = f.adapter.imageRequestPricing('astelume', id);
    const prices = pricing.priceImages([image, { ...image, offloaded: true }, image]);
    assert.equal(prices[0].text, `preview ${target.width}x${target.height}`);
    assert.ok(prices[0].visualTokens > 0);
    assert.deepEqual(prices[1], { visualTokens: 0, text: 'omitted' });
    assert.deepEqual(prices[0], prices[2]);
  }
  assert.equal(f.adapter.imageRequestPricing('unrelated', 'm'), undefined);
  assert.deepEqual(f.reads, []); assert.deepEqual(f.calls, []);
});

test('image budget counts repeated references, skips offloaded blocks and derives one request version per id', async () => {
  let loads = 0;
  const f = fixture({ attachments: { async readImageRequest(ref, target) {
    assert.equal(ref.attachmentId, image.attachment.attachmentId); assert.equal(target.height, 2048); loads++;
    return { data: Uint8Array.of(1, 2), mediaType: 'image/png', width: target.width, height: target.height };
  } } });
  const blocks = Array.from({ length: 25 }, () => image);
  blocks[2] = { ...image, offloaded: true };
  await assert.rejects(run(f.adapter, withImages(blocks)), e => {
    assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED'); assert.equal(e.failure.offloadImages, 4); return true;
  });
  assert.equal(loads, 1); assert.equal(f.calls.length, 0);
  await run(f.adapter, withImages(blocks.slice(5)));
  assert.equal(f.calls[0].body.messages[0].content.length, 20);
  assert.equal(loads, 2);
});

test('byte offload uses encoded sizes and the minimal leading prefix, including padding and single-image oversize', async () => {
  let size = 4 * 1024 * 1024;
  const f = fixture({ attachments: { async readImageRequest() {
    return { data: new Uint8Array(size), bytes: 12, mediaType: 'image/jpeg' };
  } } });
  // Three encoded 4 MiB images require 16 MiB + 8 bytes including padding.
  const tiny = { type: 'image', data: 'AQID', mediaType: 'image/png' };
  await assert.rejects(run(f.adapter, withImages([tiny, image, image, image])), e =>
    e.code === 'IMAGE_OFFLOAD_REQUIRED' && e.failure.offloadImages === 2);
  size++;
  await assert.rejects(run(f.adapter, withImages([image, tiny])), e =>
    e.code === 'IMAGE_OFFLOAD_REQUIRED' && e.failure.offloadImages === 1);
  assert.equal(f.calls.length, 0);
});

test('off effort uses protocol-specific disable controls and never adaptive high reasoning', () => {
  const wire = (protocol, model = 'm') => serialize(protocol, { ...input, maxTokens: 40, reasoningEffort: 'off' }, model);
  assert.equal(wire('openai').reasoning_effort, 'none');
  assert.equal(wire('openai', 'deepseek-chat').thinking.type, 'disabled');
  assert.equal(wire('openai-response').reasoning.effort, 'none');
  assert.deepEqual(wire('anthropic').thinking, { type: 'disabled' });
  assert.equal(wire('anthropic').output_config, undefined);
  assert.deepEqual(wire('gemini').generationConfig.thinkingConfig, { thinkingBudget: 0, includeThoughts: false });
});

test('Anthropic uses four explicit checkpoints at most, preserves signed thinking and honors the captured toggle', async () => {
  const thinking = [{ type: 'thinking', thinking: 'private', signature: 'signature' }, { type: 'redacted_thinking', data: 'opaque' }];
  const options = { ...input, system: 's'.repeat(1024), tools: [{ name: 'alpha' }, { name: 'beta' }], maxTokens: 200,
    messages: [...messages, { role: 'assistant', content: [{ type: 'text', text: 'first' }] },
      { role: 'user', content: [{ type: 'text', text: 'next' }] },
      { role: 'assistant', source: { provider: 'astelume', model: 'm', replayState: { response: { protocol: 'anthropic', thinking } } },
        content: [{ type: 'tool-call', id: 'abc', name: 'alpha', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'abc', content: [{ type: 'text', text: 'result' }] }] };
  const before = structuredClone(options);
  const body = serialize('anthropic', options, 'm');
  assert.equal(JSON.stringify(body).match(/"cache_control"/g).length, 4);
  for (const block of [body.tools.at(-1), body.system[0], body.messages[2].content[0], body.messages.at(-1).content[0]]) {
    assert.deepEqual(block.cache_control, { type: 'ephemeral' });
  }
  assert.deepEqual(body.messages[3].content.slice(0, 2), thinking);
  assert.deepEqual(options, before);
  for (const protocol of ['openai', 'openai-response', 'gemini']) {
    assert.doesNotMatch(JSON.stringify(serialize(protocol, options, 'm')), /cache_control/);
  }
  const f = fixture({ protocol: 'anthropic', response: () => stream([
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'ok' } }, { type: 'message_stop' },
  ]) });
  const call = await f.adapter.prepareCall('astelume', 'm');
  f.state.advanced = { ...f.state.advanced, anthropic_cache: false };
  await run(call, options);
  await run(f.adapter, options);
  assert.match(JSON.stringify(f.calls[0].body), /cache_control/);
  assert.doesNotMatch(JSON.stringify(f.calls[1].body), /cache_control/);
});

test('auxiliary selection cannot exceed a device grant even under a broader policy', async () => {
  const f = fixture();
  const routing = f.docs[PATHS.routing];
  routing.authorization = { models: ['m'], model_groups: { m: ['main', 'alt'] }, max_group_ratio: 1 };
  await run(f.adapter, { purpose: 'timeline' });
  assert.equal(f.calls[0].group, 'alt');
  f.state.invalidateRouteCache();
  routing.authorization.max_group_ratio = 0;
  await assert.rejects(run(f.adapter, { purpose: 'timeline' }), /ROUTE_NOT_IN_POLICY/);
  f.state.invalidateRouteCache();
  routing.authorization.max_group_ratio = 1;
  routing.expires_at = 1;
  await assert.rejects(run(f.adapter), /ROUTE_NOT_IN_POLICY/);
  assert.equal(f.calls.length, 1);
});

test('a cheaper group with different metadata cannot be substituted after exact model resolution', async () => {
  const f = fixture();
  f.description.enable_groups = ['main'];
  f.docs[PATHS.catalog].data.push({ ...f.description, enable_groups: ['cheap'], context_window: 1000, max_tokens: 120 });
  const call = await f.adapter.prepareCall('astelume', 'm');
  assert.equal(call.model.context.contextWindow, 32000);
  await run(call, { purpose: 'title' });
  assert.equal(f.calls[0].group, 'main');
});

test('image tool results survive each vision transport and keep batched chat results contiguous', () => {
  const turns = [
    { role: 'assistant', content: ['a', 'b'].map(id => ({ type: 'tool-call', id, name: 'read', arguments: '{}' })) },
    { role: 'tool', toolCallId: 'a', content: [{ type: 'image', data: 'AQID', mediaType: 'image/png' }] },
    { role: 'tool', toolCallId: 'b', content: [{ type: 'text', text: 'done' }] },
  ];
  for (const protocol of ['openai', 'openai-response', 'anthropic', 'gemini']) {
    const body = serialize(protocol, { ...input, messages: turns, maxTokens: 40 }, 'm', { allowImage: true });
    assert.equal(JSON.stringify(body).match(/AQID/g)?.length, 1);
    if (protocol === 'openai') assert.deepEqual(body.messages.map(m => m.role), ['assistant', 'tool', 'tool', 'user']);
  }
});
