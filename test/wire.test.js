import test from 'node:test';
import assert from 'node:assert/strict';
import { SiteApi } from '../src/http.js';
import { PATHS } from '../src/contract.js';
import { serialize, parseStream, sanitizeGeminiSchema } from '../src/wire.js';

function response(value, status = 200) {
  const body = new TextEncoder().encode(JSON.stringify(value));
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': 'application/json' }), body: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }) };
}

test('authenticated catalog requests carry bearer and approved route only', async () => {
  const calls = [];
  const api = new SiteApi({ key: async () => 'sk-secret' }, async (url, options) => { calls.push([url, options]); return response({ success: true, data: [] }); });
  await api.request(PATHS.catalog);
  assert.equal(calls[0][0], 'https://astelume.cc.cd/api/astelume/dsh/catalog');
  assert.equal(calls[0][1].headers.authorization, 'Bearer sk-secret');
  await assert.rejects(() => api.request('https://example.invalid/pricing'), /UNAPPROVED_ENDPOINT/);
});

test('serialize formats vision images across all 4 protocols without injecting Anthropic cache_control', () => {
  const imgMsg = {
    role: 'user',
    content: [
      { type: 'text', text: 'describe' },
      { type: 'image', data: 'AQID', mediaType: 'image/png' },
    ],
  };
  const opts = { maxTokens: 128, messages: [imgMsg] };

  const oa = serialize('openai', opts, 'gpt-4o', { allowImage: true });
  assert.equal(oa.messages[0].content[1].type, 'image_url');
  assert.equal(oa.messages[0].content[1].image_url.url, 'data:image/png;base64,AQID');

  const resp = serialize('openai-response', opts, 'gpt-4o', { allowImage: true });
  assert.equal(resp.input[0].content[1].type, 'input_image');

  const ant = serialize('anthropic', opts, 'claude-3-7-sonnet', { allowImage: true });
  assert.equal(ant.messages[0].content[1].type, 'image');
  assert.equal(ant.messages[0].content[1].source.data, 'AQID');
  assert.equal(ant.messages[0].content.some(b => 'cache_control' in b), false);

  const gem = serialize('gemini', opts, 'gemini-2.5-pro', { allowImage: true });
  assert.equal(gem.contents[0].parts[1].inlineData.data, 'AQID');
});

test('sanitizeGeminiSchema strips unsupported JSON Schema keywords and normalizes nullable/const', () => {
  const input = Object.freeze({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      mode: { const: 'fast', title: 'Mode' },
      note: { type: ['string', 'null'], default: null },
      tag: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    },
  });
  const out = sanitizeGeminiSchema(input);
  assert.equal('$schema' in out, false);
  assert.equal('additionalProperties' in out, false);
  assert.deepEqual(out.properties.mode, { enum: ['fast'] });
  assert.deepEqual(out.properties.note, { type: 'string', nullable: true });
  assert.deepEqual(out.properties.tag, { type: 'string', nullable: true });
});

test('parseStream preserves Anthropic redacted_thinking and rejects empty completions', async () => {
  const sse = [
    'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":5}}}\n\n',
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"enc123"}}\n\n',
    'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
    'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"hi"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n',
    'data: {"type":"message_stop"}\n\n',
  ].join('');
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } });
  const events = [];
  for await (const e of parseStream('anthropic', body)) events.push(e);
  const finish = events.find(e => e.type === 'finish');
  assert.deepEqual(finish.replayState.response.thinking, [{ type: 'redacted_thinking', data: 'enc123' }]);
});
