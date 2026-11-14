import test from 'node:test';
import assert from 'node:assert/strict';
import { adapterClass } from '../src/provider.js';

class AdapterBase {}
class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }
const Adapter = adapterClass({ LlmAdapter: AdapterBase, LlmError, attributionHeaders: () => ({ 'x-source': 'test' }) });
const route = { id: 'm::safe::openai', model: 'm', group: 'safe', protocol: 'openai', reasoning: [], max_tokens: null };
const options = { provider: 'astelume', model: route.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

test('stream narrows one explicit group and does not send generation outside fake transport', async () => {
  let sent;
  const stream = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const adapter = new Adapter({ routeFor: async () => route }, { key: async () => 'sk-unit-only' }, async (url, init) => {
    sent = { url, init }; return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  });
  const events = [];
  for await (const event of adapter.stream(options)) events.push(event);
  assert.equal(sent.init.headers['X-Astelume-Group'], 'safe');
  assert.equal(sent.init.headers.authorization, 'Bearer sk-unit-only');
  assert.equal(JSON.parse(sent.init.body).model, 'm');
  assert.equal(sent.init.redirect, 'error');
  assert.ok(events.some(event => event.type === 'finish'));
});

test('policy refusal and image input fail before transport', async () => {
  let calls = 0;
  const adapter = new Adapter({ routeFor: async () => route }, { key: async () => 'sk-unit-only' }, async () => { calls++; throw Error('must not call'); });
  await assert.rejects(async () => { for await (const _ of adapter.stream({ ...options, reasoningEffort: 'high' })) {} }, /REASONING_NOT_DECLARED/);
  await assert.rejects(async () => { for await (const _ of adapter.stream({ ...options, messages: [{ role: 'user', content: [{ type: 'image', data: 'fake' }] }] })) {} }, /INPUT_MODALITY_UNVERIFIED/);
  assert.equal(calls, 0);
});
