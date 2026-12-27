import assert from 'node:assert/strict';
import { Vault } from '../src/vault.js';
import { SiteApi } from '../src/http.js';
import { DeviceFlow } from '../src/device.js';
import { AstelumeState } from '../src/state.js';
import { actions, registerRoutes } from '../src/host.js';
import { PATHS, PREFIX } from '../src/contract.js';

// All transports and credential storage are in-memory; no sockets or real keys.
export function recoveryFixture({ revokeStatus = 401, deleteError = false,
  releaseFetch = async () => assert.fail('Unexpected release check'), openBrowser = async () => ({ opened: false }) } = {}) {
  const initial = { kind: 'grant', payload: { api_key: 'unit-only-stale-grant', device_id: 9 } };
  let record = initial; let now = 1000; let deletes = 0; let syncs = 0; let starts = 0;
  const credentials = {
    readRecord: async () => record,
    deleteRecord: async () => { deletes++; if (deleteError) throw new Error('raw-unit-only-storage-error'); record = undefined; },
    modifyRecord: async (_, mutate) => {
      const next = await mutate(record);
      if (next !== undefined) record = next;
      return record;
    },
  };
  const vault = new Vault(credentials, 'unit-only-record', () => now);
  const requests = [];
  const api = new SiteApi(vault, async (address, init) => {
    const path = new URL(address).pathname; requests.push({ path, method: init.method });
    if (path === PATHS.start) {
      starts++;
      return Response.json({ success: true, data: { device_code: 'unit-only-device-code', user_code: 'TEST-1234',
        verification_uri: 'https://astelume.cc.cd/dsh/authorize', expires_in: 600, interval: 5 } });
    }
    if (path === PATHS.usage) return new Response('', { status: 404 });
    assert.equal(path, PATHS.revoke); assert.equal(init.method, 'POST');
    return revokeStatus === 200 ? Response.json({ success: true, data: { revoked: true, device_id: 9 } }) : new Response('', { status: revokeStatus });
  });
  const state = new AstelumeState(api, vault);
  state.config = { version: 4, config: { enabled_models: null, selection: null, image_generation: false } };
  state.account = { display_name: 'Unit-only account' }; state.routing = { version: 0, policy: null, legacy: true };
  const device = new DeviceFlow(api, vault);
  const operations = actions({ api, vault, state, device, openBrowser, releaseFetch, onConnection: async () => { syncs++; assert.equal(await vault.configured(), false); } });
  const routes = new Map(); let rejection;
  const server = { getOrigin: () => 'http://127.0.0.1:19999', register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } };
  const connection = { requestRejection: () => rejection };
  registerRoutes({ get: name => ({ webServer: server, connection })[name], effect: factory => factory() }, operations);
  const calls = [];
  async function call(path, { method = path === 'status' ? 'GET' : 'POST', body = {}, headers = {} } = {}) {
    const route = routes.get(`${PREFIX}/${path.split('?')[0]}`); assert.ok(route, `registered route ${path}`);
    calls.push({ path, method, body });
    const req = { method, url: `${PREFIX}/${path}`, headers: { host: '127.0.0.1:19999', origin: server.getOrigin(), 'content-type': 'application/json', 'x-astelume-action': '1', ...headers },
      async *[Symbol.asyncIterator]() { yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); } };
    const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(text) { this.json = JSON.parse(text); } };
    await route.handler(req, res); return res;
  }
  return { api, vault, state, device, credentials, operations, requests, calls, call,
    fetch: async (address, init = {}) => {
      assert.ok(address.startsWith(`${PREFIX}/`));
      const result = await call(address.slice(PREFIX.length + 1), { ...init, body: init.body ?? {} });
      return Response.json(result.json, { status: result.statusCode });
    },
    get record() { return record; }, get initial() { return initial; },
    get deletes() { return deletes; }, get syncs() { return syncs; }, get starts() { return starts; },
    changeRecord(value) { record = value; }, advance(ms) { now += ms; }, deny(status) { rejection = status; },
    dispose() { device.dispose(); },
  };
}
