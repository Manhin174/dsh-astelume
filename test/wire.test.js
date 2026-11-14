import test from 'node:test';
import assert from 'node:assert/strict';
import { SiteApi } from '../src/http.js';
import { PATHS } from '../src/contract.js';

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
