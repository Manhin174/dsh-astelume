import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { routeId } from '../src/catalog.js';
import { registerDshGo } from '../src/dsh-go/register.js';

const secret = 'unit-only-private-material';
const row = (model, group = 'g', protocol = 'openai') => ({ model, group, protocol, ratio: 1.5,
  id: routeId(model, group, protocol), extra: secret });
const approval = 'https://example.test/dsh/authorize?user_code=ABCD-1234';
const disconnected = { connected: false, auth_mode: null, pending: null };

function fixture(t, { controller = true } = {}) {
  const panels = {}, cleanup = [], calls = [], redraw = [];
  const status = { connected: true, auth_mode: 'device', base_url: 'https://example.test', grant: { device_id: 7 },
    account: { display_name: 'Demo', group: 'g', quota_per_unit: 100, balance: { amount: 125 }, api_key: secret },
    config: { config: { enabled_models: null } }, preferences_write: { connection: secret },
    catalog: [row('a'), row('b'), row('b', 'other'), row('b', 'other', 'openai-response')], api_key: secret };
  const operations = {
    status: async () => status,
    async start(body) {
      calls.push(['start', body]);
      status.pending = { user_code: 'ABCD-1234', verification_uri_complete: approval,
        expires_at: Date.now() + 60_000, device_code: secret, code_verifier: secret };
      return status;
    },
    async refresh(body) { calls.push(['refresh', body]); return status; },
    async cancel() { calls.push(['cancel']); status.pending = null; },
    async forget() { calls.push(['forget']); Object.assign(status, disconnected); },
    async clearApiKey() { calls.push(['clear']); Object.assign(status, disconnected); },
    async usage({ range }) {
      calls.push(['usage', range]);
      return { available: true, quota_per_unit: 100, range, totals: { quota: 25, requests: 4,
        prompt_tokens: 65, completion_tokens: 35 }, models: [{ model: 'demo', tokens: 100, quota: 25, requests: 4 }], raw: secret };
    },
    async sessionRoute({ model }) { return status.catalog.find(item => item.model === model); },
    async saveSessionRoute(choice) { calls.push(['save', choice]); return choice; },
  };
  const ctx = {
    inject([name], register) { if (ctx[name]) register(ctx); },
    effect(fn) { cleanup.push(fn()); },
    dshGo: { v: 2, panel(id, def) { panels[id] = def; return () => delete panels[id]; },
      refresh: (...args) => redraw.push(args) },
    sessionController: controller && { async selectModel(body) { calls.push(['select', body]); } },
  };
  registerDshGo(ctx, operations);
  const dispose = () => { while (cleanup.length) cleanup.pop()(); };
  t.after(dispose);
  async function open(id, sessionId) {
    const panel = panels[id], scope = sessionId ? { sessionId } : {}, snapshots = [];
    const view = () => {
      const result = panel.view(scope, { locale: 'zh', protocol: 2 });
      assert.equal(result.v, 2); assert.equal(result.type, 'stack');
      assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
      assert.doesNotMatch(JSON.stringify([result, snapshots]), new RegExp(secret));
      for (const child of result.children) {
        if (child.type === 'actions') for (const item of child.items) assert.ok(panel.actions[item.action]);
        if (child.type === 'select') {
          assert.ok(panel.actions[child.onChange]); assert.equal(child.bind, `data.${child.onChange}`);
          assert.ok(child.options.length > 0 && child.options.length <= 24);
        }
      }
      return result;
    };
    view();
    const stop = panel.data(scope, data => snapshots.push(data), { locale: 'zh', protocol: 2 });
    await flush();
    const tap = async (action, value) => {
      const result = panel.actions[action](scope, { surface: 'panel', id, action, value: { value } });
      assert.ok(Array.isArray(result)); assert.ok(!result.some(e => e.type === 'refresh'));
      assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
      await flush(); return result;
    };
    return { view, stop, snapshots, tap, data: () => snapshots.at(-1), json: () => JSON.stringify(view()) };
  }
  return { panels, operations, calls, redraw, dispose, open, status, ctx };
}

test('optional bridge: no eager reads, no injection of sessionController until dshGo exists', () => {
  const names = [];
  registerDshGo({ inject(keys, fn) { names.push(keys); fn({}); } }, {});
  assert.deepEqual(names, [['dshGo']]);
});

test('native authorization never opens the host browser or emits private pending fields', async t => {
  const f = fixture(t); Object.assign(f.status, disconnected);
  assert.deepEqual(Object.keys(f.panels), ['account', 'models']);
  const p = await f.open('account');
  assert.match(p.json(), /connect/);
  await p.tap('connect'); assert.deepEqual(f.calls, [['start', { openBrowser: false }]]);
  assert.deepEqual(p.data(), { phase: 'pending' }); assert.match(p.json(), /ABCD-1234/);
  assert.deepEqual((await p.tap('copy'))[0], { type: 'copy', text: approval });
  assert.deepEqual(await p.tap('open'), [{ type: 'link', url: approval }]);
  await p.tap('cancel'); assert.deepEqual(await p.tap('copy'), []);
  assert.deepEqual(f.calls.at(-1), ['cancel']); assert.equal(p.data().phase, 'idle');
});

test('unsafe, expired or tampered approval addresses never become effects', async t => {
  const f = fixture(t); Object.assign(f.status, disconnected);
  const p = await f.open('account');
  for (const address of [approval.replace('example.test', 'bad.test'), `${approval}&secret=${secret}`,
    approval.replace('ABCD', 'FAKE'), approval.replace('/authorize', '/redirect'), `${approval}&x=${secret}`, approval]) {
    f.status.pending = { user_code: 'ABCD-1234', verification_uri_complete: address,
      expires_at: Date.now() + (address === approval ? -5000 : 5000) };
    await p.tap('refresh'); p.view();
    assert.deepEqual(await p.tap('copy'), []); assert.deepEqual(await p.tap('open'), []);
  }
});

test('account quota, usage periods, unavailable data and thrown reasons are projected safely', async t => {
  const f = fixture(t), p = await f.open('account');
  assert.match(p.json(), /\$1\.25/);
  for (const range of ['day', 'week', 'month']) {
    await p.tap(range); assert.deepEqual(f.calls.at(-1), ['usage', range]);
    assert.match(p.json(), /\$0\.25/); assert.match(p.json(), /demo/); assert.match(p.json(), /65 \/ 35/);
  }
  f.operations.usage = async () => ({ available: false, reason: secret });
  await p.tap('day'); assert.match(p.json(), /暂不可用/); assert.doesNotMatch(p.json(), /demo/);
  f.operations.usage = async () => { throw new Error(secret); };
  await p.tap('day'); assert.match(p.json(), /操作未完成/);
  await p.tap('refresh'); assert.deepEqual(f.calls.at(-1), ['refresh', {}]);
});

for (const [auth_mode, operation] of [['device', 'forget'], ['api_key', 'clear'], ['env', null]]) {
  test(`disconnect requires explicit confirmation for the same ${auth_mode} connection`, async t => {
    const f = fixture(t); f.status.auth_mode = auth_mode;
    const p = await f.open('account');
    await p.tap('confirm'); await p.tap('disconnect'); await p.tap('keep'); await p.tap('confirm');
    assert.deepEqual(f.calls, []);
    await p.tap('disconnect'); f.status.preferences_write.connection = 'changed'; await p.tap('confirm');
    assert.deepEqual(f.calls, []);
    await p.tap('disconnect');
    if (operation) assert.match(p.json(), /confirm/); else assert.doesNotMatch(p.json(), /disconnect|confirm/);
    await p.tap('confirm'); await p.tap('confirm');
    assert.deepEqual(f.calls, operation ? [[operation]] : []);
  });
}

for (const compact of [true, false]) test(`switch only one session using compact_catalog=${compact}`, async t => {
  const f = fixture(t); f.status.compact_catalog = compact;
  const one = await f.open('models', 'one'), two = await f.open('models', 'two');
  assert.match(one.json(), /1\.5x/);
  await one.tap('model', 'b'); await one.tap('group', 'other'); await one.tap('protocol', 'openai-response');
  assert.deepEqual(one.data(), { model: 'b', group: 'other', protocol: 'openai-response' });
  assert.deepEqual(two.data(), { model: 'a', group: 'g', protocol: 'openai' });
  assert.deepEqual(f.calls, []);
  await one.tap('apply');
  assert.deepEqual(f.calls, [['save', { session: 'one', ...one.data() }], ['select', {
    sessionId: 'one', provider: 'astelume', model: compact ? 'b' : f.status.catalog[3].id }]]);
  assert.match(one.json(), /已切换当前会话/);
});

test('forged input, stale routes, missing policies and non-session panels cannot bypass the whitelist', async t => {
  const f = fixture(t);
  const root = await f.open('models'); await root.tap('apply'); assert.doesNotMatch(root.json(), /"apply"/);
  f.status.config.config.enabled_models = ['a'];
  const p = await f.open('models', 'test');
  assert.doesNotMatch(p.json(), /"b"/);
  await p.tap('model', 'b'); await p.tap('group', 'other'); await p.tap('protocol', 'openai-response');
  assert.deepEqual(p.data(), { model: 'a', group: 'g', protocol: 'openai' });
  f.status.config.config.enabled_models = [];
  await p.tap('apply'); assert.deepEqual(f.calls, []); assert.doesNotMatch(p.json(), /"apply"/);
  f.status.config = null; await p.tap('refresh'); assert.doesNotMatch(p.json(), /"apply"/);
});

test('all admitted models and groups remain reachable beyond view-v2 option limit', async t => {
  const f = fixture(t);
  f.status.catalog = [...Array.from({ length: 24 }, (_, i) => row(`m${i}`)),
    ...Array.from({ length: 25 }, (_, i) => row('m24', `g${i}`))];
  const p = await f.open('models', 'test');
  assert.match(p.json(), /model-next/); await p.tap('model-next');
  assert.equal(p.data().model, 'm24'); assert.match(p.json(), /group-next/);
  await p.tap('group-next'); assert.equal(p.data().group, 'g24');
  await p.tap('group-prev'); await p.tap('model-prev'); assert.equal(p.data().model, 'm0');
  assert.deepEqual(f.calls, []);
});

test('missing controller and refused selection never claim a successful switch', async t => {
  const missing = fixture(t, { controller: false });
  const p = await missing.open('models', 'test'); await p.tap('apply');
  assert.match(p.json(), /不支持/); assert.deepEqual(missing.calls, []);
  const f = fixture(t), q = await f.open('models', 'test');
  f.ctx.sessionController.selectModel = async () => { throw new Error(secret); };
  await q.tap('apply'); assert.match(q.json(), /未确认会话切换/); assert.doesNotMatch(q.json(), /已切换/);
});

test('refresh is delayed after first data; unsubscribing and unloading cancel future work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t), p = await f.open('models', 'test');
  assert.deepEqual(f.redraw, []); t.mock.timers.tick(1200);
  assert.deepEqual(f.redraw, [['models', { sessionId: 'test' }]]);
  p.view(); await p.tap('model', 'b'); t.mock.timers.tick(250); assert.equal(f.redraw.length, 2);
  p.stop(); const count = p.snapshots.length;
  t.mock.timers.tick(31_000); await flush(); assert.equal(p.snapshots.length, count);
  f.dispose(); assert.deepEqual(f.panels, {});
});

test('account checks releases only on demand and limits the result to verified version fields', async t => {
  const f = fixture(t);
  let reads = 0;
  f.status.advanced = { low_balance_usd: 2 };
  f.operations.updateCheck = async () => {
    ++reads;
    return { current: '0.4.0', version: '0.5.0', available: true, sha256: 'f'.repeat(64), arbitrary: secret };
  };
  const p = await f.open('account');
  assert.match(p.json(), /余额低于/);
  assert.match(p.json(), /24 小时用量.+7 天用量.+30 天用量/);
  assert.equal(reads, 0);
  await p.tap('check-update');
  assert.equal(reads, 1);
  assert.match(p.json(), /v0\.4\.0.+v0\.5\.0/);
  f.operations.updateCheck = async () => ({ current: '0.4.0', version: secret, available: true });
  await p.tap('check-update');
  assert.match(p.json(), /操作未完成/);
  assert.doesNotMatch(p.json(), /v0\.5\.0/);
});

test('models project per-group health and write only the economy flag for the current connection', async t => {
  const f = fixture(t);
  f.status.advanced = { auxiliary_economy: true, anthropic_cache: true };
  f.status.health = [
    { model: 'a', group: 'g', status: 'green', ttft_ms: 148, samples: 3, success_rate: 1, raw: secret },
    { model: 'b', group: 'other', status: 'red', ttft_ms: null, samples: 2, success_rate: 0, raw: secret },
  ];
  f.operations.advanced = async body => {
    f.calls.push(['advanced', body]);
    f.status.advanced.auxiliary_economy = body.auxiliary_economy;
    return f.status;
  };
  const p = await f.open('models', 'two');
  assert.match(p.json(), /🟢 148 ms · 100%/);
  assert.match(p.json(), /关闭辅助任务省费/);
  await p.tap('model', 'b');
  assert.match(p.json(), /🔴 0%/);
  await p.tap('group', 'other');
  assert.match(p.json(), /首字 — · 成功率 0%/);
  await p.tap('economy-off');
  await p.tap('economy-off');
  assert.match(p.json(), /开启辅助任务省费/);
  assert.deepEqual(f.calls, [['advanced', { connection: secret, auxiliary_economy: false }]]);
  assert.deepEqual(p.data(), { model: 'b', group: 'other', protocol: 'openai' });
  f.status.preferences_write.connection = 'new';
  await p.tap('economy-on');
  assert.match(p.json(), /设置已变化/);
  assert.equal(f.calls.length, 1);
});
