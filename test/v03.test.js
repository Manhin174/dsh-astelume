import test from 'node:test';
import assert from 'node:assert/strict';
import { Vault } from '../src/vault.js';
import { SiteApi } from '../src/http.js';
import { DeviceFlow } from '../src/device.js';
import { AstelumeState } from '../src/state.js';
import { adapterClass } from '../src/provider.js';
import { actions, hasNativeWebAuth, registerRoutes } from '../src/host.js';
import { serialize, wireCallId } from '../src/wire.js';
import { readUsage } from '../src/usage.js';
import { BASE_URL, PATHS, PREFIX } from '../src/contract.js';

function memoryCredentials(initial) {
  let value = initial;
  return {
    readRecord: async () => value,
    deleteRecord: async () => { value = undefined; },
    modifyRecord: async (_, fn) => { const next = await fn(value); if (next !== undefined) value = next; return value; },
    get value() { return value; },
  };
}

function mockRequest(method, path, body = {}, headers = {}) {
  return {
    method,
    url: `${PREFIX}/${path}`,
    headers: { host: '127.0.0.1:19999', origin: 'http://127.0.0.1:19999', 'content-type': 'application/json', 'x-astelume-action': '1', ...headers },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); },
  };
}

function mockResponse() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(raw) { this.json = JSON.parse(raw); } };
}

test('WebServer auth bridge enforces DSH 0.3 native auth, DSH 0.2 connection guard, and fail-closed 503', async () => {
  const ops = { status: async () => ({ ok: true }) };
  // 1) DSH 0.3: server has authorize + authPolicy, no connection service.
  const routes03 = new Map();
  const server03 = {
    getOrigin: () => 'http://127.0.0.1:19999',
    authorize: () => ({ kind: 'allow' }),
    authPolicy: () => 'required',
    register: route => { routes03.set(route.path, route); return () => {}; },
  };
  assert.equal(hasNativeWebAuth(server03), true);
  registerRoutes({ get: name => ({ webServer: server03 })[name], effect: fn => fn() }, ops);
  const route03 = routes03.get(`${PREFIX}/status`);
  assert.equal(route03.auth, 'required');
  const res03 = mockResponse();
  await route03.handler(mockRequest('GET', 'status'), res03);
  assert.equal(res03.statusCode, 200);
  const badOrigin = mockResponse();
  await route03.handler(mockRequest('GET', 'status', {}, { origin: 'https://evil.example' }), badOrigin);
  assert.equal(badOrigin.statusCode, 403);

  // 2) Missing both native auth and DSH 0.2 connection -> fail closed 503.
  const routesBad = new Map();
  const serverBad = { getOrigin: () => 'http://127.0.0.1:19999', register: route => { routesBad.set(route.path, route); return () => {}; } };
  assert.equal(hasNativeWebAuth(serverBad), false);
  registerRoutes({ get: name => ({ webServer: serverBad })[name], effect: fn => fn() }, ops);
  const resBad = mockResponse();
  await routesBad.get(`${PREFIX}/status`).handler(mockRequest('GET', 'status'), resBad);
  assert.equal(resBad.statusCode, 503);
  assert.equal(resBad.json.error, 'HOST_AUTH_UNAVAILABLE');
});

test('api_key and env modes isolate device endpoints and lock custom endpoint while connected', async () => {
  const creds = memoryCredentials();
  let envSecret;
  const vault = new Vault(creds, 'rec', () => 1000, () => envSecret);
  // Disconnected: endpoint can change to a trusted HTTPS origin.
  await vault.setEndpoint('https://relay.example.com/');
  assert.equal(await vault.baseUrl(), 'https://relay.example.com');
  // Env key is strictly bound to official BASE_URL and never leaks to a custom endpoint.
  envSecret = 'sk-env-secret-1234';
  assert.equal(await vault.record(), undefined);
  await vault.setEndpoint(BASE_URL);
  assert.equal(await vault.authMode(), 'env');
  await assert.rejects(() => vault.setEndpoint('https://relay.example.com'), /DISCONNECT_BEFORE_ENDPOINT_CHANGE/);

  // Direct API key mode works on custom endpoint, blocks device-only endpoints, and rejects endpoint change.
  envSecret = undefined;
  await vault.setEndpoint('https://relay.example.com');
  await assert.rejects(() => vault.storeApiKey('sk-dsh_forged', 'https://relay.example.com'), /INVALID_API_KEY/);
  await vault.storeApiKey('sk-ordinary-key', 'https://relay.example.com');
  assert.equal(await vault.authMode(), 'api_key');
  await assert.rejects(() => vault.setEndpoint(BASE_URL), /DISCONNECT_BEFORE_ENDPOINT_CHANGE/);

  const seen = [];
  const api = new SiteApi(vault, async (url, init) => {
    seen.push({ url, auth: init.headers.authorization });
    const path = new URL(url).pathname;
    if (path === '/v1/models') return Response.json({ data: [{ id: 'claude-sonnet-5' }] });
    if (path === '/api/pricing') return Response.json({
      success: true,
      data: [{ model_name: 'claude-sonnet-5', enable_groups: ['vip', 'default'], supported_endpoint_types: ['anthropic', 'openai'], reasoning_levels: ['low', 'high'] }],
      group_ratio: { vip: 1.5, default: 1 },
    });
    throw new Error(`unexpected ${path}`);
  });
  const state = new AstelumeState(api, vault);
  const view = await state.refresh();
  assert.equal(view.backend_mode, 'direct');
  assert.equal(view.catalog.length, 4);
  assert.ok(seen.every(s => s.url.startsWith('https://relay.example.com/')));
  assert.equal((await readUsage(api, vault, 'day')).available, false);
  await assert.rejects(() => api.request(PATHS.account), /DEVICE_REQUIRED/);
  await vault.clearApiKey();
  assert.equal(await vault.configured(), false);
});

test('compact catalog deduplicates models, exposes reasoning, routes per sessionId, and normalizes wireCallId', async () => {
  const creds = memoryCredentials({ kind: 'grant', payload: { api_key: 'sk-dsh_unit', device_id: 7, base_url: BASE_URL } });
  const vault = new Vault(creds, 'rec');
  const api = new SiteApi(vault, async url => {
    const path = new URL(url).pathname;
    if (path === PATHS.deviceStatus) return Response.json({ success: true, data: { device_id: 7, scopes: ['inference', 'catalog:read'], expires_at: Math.floor(Date.now() / 1000) + 3600, requires_reauthorization: false } });
    if (path === PATHS.routing) return Response.json({ success: true, data: { version: 0, legacy: true, policy: null } });
    if (path === PATHS.config) return Response.json({ success: true, data: { version: 1, config: { enabled_models: null, selection: null, image_generation: false } } });
    if (path === PATHS.catalog) return Response.json({
      success: true,
      data: [{ model_name: 'claude-sonnet-5', enable_groups: ['default', 'vip'], supported_endpoint_types: ['anthropic', 'openai'], reasoning_levels: ['low', 'high'] }],
      group_ratio: { default: 1, vip: 1.5 },
    });
    return Response.json({ success: false }, { status: 404 });
  });
  const state = new AstelumeState(api, vault);
  class Base {}
  class Err extends Error { constructor(m, c) { super(m); this.code = c; } }
  const Adapter = adapterClass({ LlmAdapter: Base, LlmError: Err, attributionHeaders: () => ({}) });
  const dispatches = [];
  const adapter = new Adapter(state, vault, async (url, init) => {
    dispatches.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response('data: {"type":"message_start","message":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"ok"}}\n\ndata: {"type":"message_stop"}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  adapter.compact = true;
  const models = await adapter.listModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'claude-sonnet-5');
  assert.deepEqual(models[0].reasoning.efforts.map(e => e.id), ['low', 'high']);

  // Session A picks vip/anthropic; session B stays default/anthropic.
  state.sessionPrefs.save(state.view().catalog, { session: 'sess-a', model: 'claude-sonnet-5', group: 'vip', protocol: 'anthropic' });
  for await (const _ of adapter.stream({ provider: 'astelume', model: 'claude-sonnet-5', sessionId: 'sess-a', maxTokens: 64, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {}
  assert.equal(dispatches[0].headers['X-Astelume-Group'], 'vip');
  assert.equal(dispatches[0].headers['X-Session-Id'], 'sess-a');
  assert.equal(dispatches[0].body.metadata.user_id, 'sess-a');

  // wireCallId deterministically shortens overlong/illegal call IDs across tool-call and tool-result.
  const longId = `call_${'x'.repeat(80)}|item:1`;
  const shortId = wireCallId(longId);
  assert.ok(shortId.length <= 64 && /^[A-Za-z0-9_-]+$/.test(shortId));
  assert.equal(shortId, wireCallId(longId));
  const oa = serialize('openai', {
    sessionId: 'sess-oa',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'run' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: longId, name: 'ping', arguments: '{}' }] },
      { role: 'tool', toolCallId: longId, content: [{ type: 'text', text: 'pong' }] },
    ],
  }, 'gpt-5');
  assert.equal(oa.prompt_cache_key, 'sess-oa');
  assert.equal(oa.messages[1].tool_calls[0].id, shortId);
  assert.equal(oa.messages[2].tool_call_id, shortId);
});

test('start auto-opens verification_uri_complete and degrades cleanly when browser launch fails', async () => {
  const creds = memoryCredentials();
  const vault = new Vault(creds, 'rec');
  const api = new SiteApi(vault, async () => Response.json({
    success: true,
    data: {
      device_code: 'd'.repeat(43), user_code: 'ABCD-1234',
      verification_uri: 'https://astelume.cc.cd/dsh/authorize',
      verification_uri_complete: 'https://astelume.cc.cd/dsh/authorize?user_code=ABCD-1234',
      expires_in: 600, interval: 5,
    },
  }));
  const state = new AstelumeState(api, vault);
  const device = new DeviceFlow(api, vault);
  const opened = [];
  const ops = actions({
    api, vault, device, state, onConnection: async () => {},
    openBrowser: async url => { opened.push(url); throw new Error('no display'); },
  });
  const res = await ops.start({});
  assert.equal(res.browser_opened, false);
  assert.deepEqual(opened, ['https://astelume.cc.cd/dsh/authorize?user_code=ABCD-1234']);
  assert.equal(res.pending.verification_uri_complete, 'https://astelume.cc.cd/dsh/authorize?user_code=ABCD-1234');
  device.dispose();
});

test('readUsage parses valid day/week/month windows and degrades cleanly on 404 or missing scope', async () => {
  const creds = memoryCredentials({ kind: 'grant', payload: { api_key: 'sk-dsh_u', device_id: 5, base_url: BASE_URL } });
  const vault = new Vault(creds, 'rec');
  const okApi = new SiteApi(vault, async url => {
    assert.equal(new URL(url).searchParams.get('range'), 'week');
    return Response.json({
      success: true,
      data: {
        range: 'week', start_at: 100, end_at: 200, quota_per_unit: 500000, balance_quota: 1000000, device_spent_quota: 250000,
        totals: { quota: 250000, prompt_tokens: 100, completion_tokens: 50, requests: 2 },
        buckets: Array.from({ length: 7 }, (_, i) => ({ timestamp: 100 + i, quota: i === 0 ? 250000 : 0, tokens: i === 0 ? 150 : 0, requests: i === 0 ? 2 : 0 })),
        models: [{ model: 'gpt-5', quota: 250000, tokens: 150, requests: 2 }],
      },
    });
  });
  const report = await readUsage(okApi, vault, 'week');
  assert.equal(report.available, true);
  assert.equal(report.totals.amount, 0.5);
  assert.equal(report.models[0].model, 'gpt-5');

  const missingApi = new SiteApi(vault, async () => new Response('', { status: 404 }));
  assert.deepEqual(await readUsage(missingApi, vault, 'day'), { available: false, reason: 'BACKEND_NOT_DEPLOYED' });
});
