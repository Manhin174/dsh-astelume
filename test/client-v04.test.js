import test from 'node:test';
import assert from 'node:assert/strict';
import { clientHarness } from './client-harness.js';
import { lowBalance } from '../src/client/api.js';

const kinds = ['image', 'video', 'audio'];
const prefix = '/astelume-plugin/';
const trusted = { isTrusted: true };
const check = (checked, isTrusted = true) => ({ isTrusted, target: { checked } });
const route = (model, group, ratio, extra = {}) => ({
  model, group, id: `${model}::${group}::openai`, ratio, protocol: 'openai', ...extra,
});

function fixture(t) {
  const calls = [];
  const copied = [];
  const rows = [
    route('gpt-5', 'low', 0, { input_modalities: ['text', 'image'], reasoning: ['off', 'low'] }),
    route('gpt-5', 'high', 1),
    route('o3', 'high', 1, { reasoning: ['high'] }),
    route('claude-dialog', 'high', 1),
    route('gemini-pro', 'low', 0),
    route('deepseek-flash', 'low', 0),
    route('grok-4', 'low', 0),
    route('local', 'low', 0),
  ];
  const config = { enabled_models: null, selection: null };
  const status = {
    connected: true, auth_mode: 'device', base_url: 'https://astelume.cc.cd',
    preferences_write: { connection: 'fixture-A', available: true },
    config: { version: 4, config },
    account: { display_name: 'Viewer', balance: { amount: 15, currency: 'SITE_QUOTA' }, quota_per_unit: 100 },
    catalog: rows,
    advanced: { auxiliary_economy: true, anthropic_cache: true, low_balance_usd: 1 },
    health: [{ model: 'gpt-5', group: 'high', samples: 2, ttft_ms: 200, success_rate: .5, status: 'amber' }],
    routing: {
      version: 3, legacy: false,
      authorization: { model_groups: { 'gpt-5': ['high', 'low'] }, models: ['gpt-5'], max_group_ratio: 2 },
      policy: { version: 3, mode: 'auto', groups: ['high', 'low'], model_groups: {},
        max_group_ratio: 1, max_requests_per_minute: 20, authorized_models: ['gpt-5'],
        include_future_models: false, auto_failover: true },
    },
    routing_write: { available: true },
    media_catalog: [
      { id: 'i', kind: 'image', mode: 'generate', model: 'gpt-image-1', sizes: ['1024x1024'], group: 'low', max_quota: 60, pricing_mode: 'fixed' },
      { id: 'v', kind: 'video', mode: 'generate', model: 'veo-3', group: 'high', durations: [5, 10], aspect_ratios: ['16:9'], max_quota: 1200 },
      { id: 'a', kind: 'audio', mode: 'tts', model: 'tts-1', group: 'low', voices: ['amber'], formats: ['wav'], max_quota: 30 },
    ],
  };
  for (const [i, kind] of kinds.entries()) {
    config[`${kind}_generation`] = false;
    status[`${kind}_tool`] = { authorized: true, can_enable: true, snapshot: String(i).repeat(64) };
    status[`${kind}_models`] = null;
  }
  const release = { current: '0.4.0', version: '0.4.1', available: true, sha256: 'f'.repeat(64),
    github: 'dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.4.1',
    tgz: 'dsh plugin --profile web add https://astelume.cc.cd/astelume/dsh-astelume-0.4.1.tgz' };
  const custom = {};
  const ui = clientHarness(async (path, init) => {
    assert.ok(path.startsWith(prefix));
    const [name, query] = path.slice(prefix.length).split('?');
    const body = init.body && JSON.parse(init.body);
    calls.push({ name, method: init.method, body });
    if (custom[name]) return custom[name](body);
    if (name === 'usage') {
      const range = new URLSearchParams(query).get('range');
      const n = { day: 24, week: 7, month: 30 }[range];
      return Response.json({ available: true, range, quota_per_unit: 100,
        totals: { quota: 45, prompt_tokens: 25, completion_tokens: 75, requests: 2 }, models: [],
        buckets: Array.from({ length: n }, (_, i) => ({ timestamp: 1700000000 + (range === 'day' ? 3600 : 86400) * i,
          quota: i ? 0 : 45, tokens: i ? 0 : 100, requests: i ? 0 : 2 })) });
    }
    if (name === 'media-enable/prepare') return Response.json({ ...body, expires_at: Date.now() + 60000,
      confirmation: `test-only-review-${body.kind}` });
    if (name === 'media-settings') {
      const { kind, enabled, models } = body;
      config[`${kind}_generation`] = enabled;
      status[`${kind}_tool`].can_enable = !enabled;
      status[`${kind}_models`] = models;
      ++status.config.version;
    }
    if (name === 'advanced') for (const key of Object.keys(status.advanced)) {
      if (Object.hasOwn(body, key)) status.advanced[key] = body[key];
    }
    if (name === 'update-check') return Response.json(release);
    if (name === 'whitelist') config.enabled_models = body.enabled_models;
    if (name === 'routing-proposal') return Response.json({ applied: false, body });
    if (name === 'routing') {
      status.routing.version++;
      status.routing.policy = { ...body, version: status.routing.version };
      return Response.json(status.routing);
    }
    return Response.json(status);
  }, { globals: { navigator: { clipboard: { writeText: async value => copied.push(value) } } } });
  t.after(() => ui.dispose());
  const role = label => ui.nodes().find(node => node.props?.['aria-label'] === label);
  const media = kind => role(ui.dictionaries.en[`enable_${kind}`]);
  const mount = async () => { ui.render(); await ui.settle(); await ui.settle(); };
  return { ui, status, calls, custom, media, role, mount, copied, release };
}

for (const kind of kinds) test(`${kind} requires a separate trusted review and a single-use confirmation`, async t => {
  const { ui, calls, status, media, mount } = fixture(t);
  await mount();
  assert.deepEqual(kinds.map(k => media(k).props.checked), [false, false, false]);
  const review = () => ui.button(`confirm_${kind}`);
  for (const event of [check(true, false), check(true, 1), { target: { checked: true } }]) await media(kind).props.onChange(event);
  assert.equal(calls.some(x => x.name === 'media-enable/prepare'), false);
  await media(kind).props.onChange(check(true)); await ui.settle();
  const expected = { kind, version: 4, connection: 'fixture-A', snapshot: status[`${kind}_tool`].snapshot, models: null };
  assert.deepEqual(calls.at(-1), { name: 'media-enable/prepare', method: 'POST', body: expected });
  assert.ok(kinds.every(k => media(k).props.disabled));
  assert.doesNotMatch(ui.text(), /test-only-review/);
  const first = review();
  await first.props.onClick({ isTrusted: false });
  await first.props.onClick({ isTrusted: 1 });
  assert.equal(calls.some(x => x.method === 'PUT'), false);
  await ui.click('cancelReview');
  assert.equal(calls.at(-1).name, 'media-enable/cancel');
  const other = kinds.find(k => k !== kind);
  await media(other).props.onChange(check(true)); await ui.settle();
  await first.props.onClick(trusted);
  assert.equal(calls.some(x => x.method === 'PUT'), false);
  await ui.click('cancelReview');
  await media(kind).props.onChange(check(true)); await ui.settle();
  const confirmed = review();
  await Promise.all([confirmed.props.onClick(trusted), confirmed.props.onClick(trusted)]); await ui.settle();
  assert.deepEqual(calls.filter(x => x.method === 'PUT'), [{ method: 'PUT', name: 'media-settings',
    body: { ...expected, enabled: true, confirmation: `test-only-review-${kind}` } }]);
  for (const k of kinds) assert.equal(media(k).props.checked, k === kind);
  await confirmed.props.onClick(trusted);
  assert.equal(calls.filter(x => x.method === 'PUT').length, 1);
  await media(kind).props.onChange(check(false)); await ui.settle();
  assert.deepEqual(calls.at(-1).body, { ...expected, version: 5, enabled: false });
  assert.equal(media(kind).props.checked, false);
});

test('mismatched or expired confirmations cannot enable any paid tool, including stale click handlers', async t => {
  const { ui, calls, custom, media, mount, status } = fixture(t);
  await mount();
  for (const patch of [{ kind: 'audio' }, { version: 5 }, { connection: 'other' }, { snapshot: 'other' }, { expires_at: 1 }]) {
    custom['media-enable/prepare'] = request => Response.json({ ...request, confirmation: 'unit-only-token', expires_at: Date.now() + 5000, ...patch });
    await media('video').props.onChange(check(true)); await ui.settle();
    assert.equal(ui.button('confirm_video'), undefined);
    assert.match(ui.text(), /MEDIA_ENABLE_CONFIRMATION_REQUIRED/);
  }
  delete custom['media-enable/prepare'];
  await media('audio').props.onChange(check(true)); await ui.settle();
  const confirm = ui.button('confirm_audio');
  status.preferences_write.connection = 'fixture-B';
  await ui.click('refresh'); await confirm.props.onClick(trusted);
  assert.equal(calls.some(x => x.method === 'PUT'), false);
});

test('editing selected media capabilities cannot enable spending or alter another kind', async t => {
  const { ui, calls, media, mount } = fixture(t);
  await mount();
  const audio = () => ui.nodes().find(node => node.type === 'input' && node.props.value === 'a');
  await audio().props.onChange(check(false, false));
  assert.equal(calls.some(x => x.method === 'PUT'), false);
  await audio().props.onChange(check(false)); await ui.settle();
  assert.deepEqual(calls.at(-1).body.models, []);
  assert.equal(calls.at(-1).body.enabled, false);
  assert.equal(media('audio').props.disabled, true);
  assert.equal(media('video').props.disabled, false);
  await audio().props.onChange(check(true)); await ui.settle();
  assert.deepEqual(calls.at(-1).body.models, ['a']);
  assert.equal(calls.at(-1).body.enabled, false);
  assert.equal(media('audio').props.checked, false);
  assert.equal(calls.some(x => x.name === 'media-enable/prepare'), false);
});

test('SVG usage displays each time bucket with exact quota, tokens and requests, preserves zero, and changes range', async t => {
  const { ui, mount, calls } = fixture(t);
  await mount();
  const bars = () => ui.nodes().filter(node => node.type === 'g' && node.props.className === 'ast-column');
  for (const [key, count] of [['day', 24], ['week', 7], ['month', 30]]) {
    if (key !== 'day') await ui.click(key);
    await ui.settle();
    assert.equal(bars().length, count);
    assert.match(bars()[0].props['aria-label'], /\$0\.45 \(45 SITE_QUOTA\) · Tokens 100 · Requests 2/);
    assert.match(bars()[1].props['aria-label'], /\$0 \(0 SITE_QUOTA\) · Tokens 0 · Requests 0/);
    bars()[0].props.onFocus();
    assert.equal(bars()[0].props['data-active'], true);
    assert.ok(ui.content(ui.nodes().find(node => node.type === 'figcaption')).includes('$0.45'));
  }
  assert.match(ui.text(), /Balance is below/);
  await ui.click('workbench'); await ui.click('downloads');
  assert.deepEqual(calls.slice(-2).map(x => [x.name, x.method]), [['workbench', 'POST'], ['downloads', 'POST']]);
  assert.equal(lowBalance({ balance: { amount: 0 }, quota_per_unit: null }), false);
  assert.equal(lowBalance({ balance: { amount: 0 }, quota_per_unit: 100 }, 0), false);
});

test('vendor bulk actions respect search, capability filters and all hidden selections', async t => {
  const { ui, mount, calls, role } = fixture(t);
  await mount();
  const vendors = () => ui.nodes().filter(node => node.type === 'summary').map(ui.content).join(' ');
  assert.match(vendors(), /Anthropic.*OpenAI.*Google.*DeepSeek.*xAI.*Other/);
  assert.match(ui.text(), /high200 ms · 50%/);
  await ui.click('filter_vision');
  assert.match(vendors(), /OpenAI/);
  assert.doesNotMatch(vendors(), /Google|DeepSeek|Anthropic/);
  await role('OpenAI · Deselect shown').props.onClick(); await ui.settle();
  const { enabled_models } = calls.at(-1).body;
  assert.ok(!enabled_models.includes('gpt-5'));
  for (const name of ['o3', 'gpt-image-1', 'claude-dialog', 'tts-1', 'veo-3']) assert.ok(enabled_models.includes(name));
  await ui.click('filter_reasoning');
  assert.match(vendors(), /OpenAI1 \/ 2/);
  role('Filter models').props.onChange({ target: { value: 'gpt-' } });
  assert.match(vendors(), /OpenAI0 \/ 1/);
  await role('OpenAI · Select shown').props.onClick(); await ui.settle();
  assert.equal(calls.at(-1).body.enabled_models.length, enabled_models.length + 1);
  role('Filter models').props.onChange({ target: { value: '' } });
  for (const [kind, vendor] of [['image', 'OpenAI'], ['video', 'Google'], ['audio', 'OpenAI']]) {
    await ui.click(`filter_${kind}`);
    assert.ok(vendors().includes(vendor + '1 / 1'));
  }
});

test('manual update check only shows verified GitHub and website commands and copies without executing', async t => {
  const { ui, mount, calls, copied, release } = fixture(t);
  await mount();
  assert.equal(calls.some(x => x.name === 'update-check'), false);
  await ui.click('checkUpdate');
  assert.equal(calls.at(-1).method, 'POST');
  assert.ok(ui.text().includes(release.sha256));
  assert.ok(ui.text().includes(release.github));
  assert.ok(ui.text().includes(release.tgz));
  assert.doesNotMatch(ui.text(), /\bnpm\b/);
  await ui.click('copy_github'); await ui.click('copy_tgz');
  assert.deepEqual(copied, [release.github, release.tgz]);
  release.github += ' && untrusted-command';
  await ui.click('checkUpdate');
  assert.match(ui.text(), /INVALID_RELEASE/);
  assert.doesNotMatch(ui.text(), /untrusted-command/);
});

test('advanced opt-outs and balance threshold are scoped to a local connection', async t => {
  const { ui, mount, calls } = fixture(t);
  await mount();
  const labels = () => ui.nodes().filter(node => node.type === 'label');
  const input = key => labels().find(node => ui.content(node).includes(ui.dictionaries.en[key])).children.find(node => node?.type === 'input');
  for (const key of ['anthropic_cache', 'auxiliary_economy']) {
    assert.equal(input(key).props.checked, true);
    await input(key).props.onChange(check(false)); await ui.settle();
    assert.equal(input(key).props.checked, false);
    assert.deepEqual(calls.at(-1).body, { connection: 'fixture-A', [key]: false });
  }
  input('threshold').props.onChange({ target: { value: '-1' } });
  assert.equal(ui.button('saveThreshold').props.disabled, true);
  input('threshold').props.onChange({ target: { value: '0' } });
  await ui.click('saveThreshold');
  assert.deepEqual(calls.at(-1).body, { connection: 'fixture-A', low_balance_usd: 0 });
  assert.doesNotMatch(ui.text(), /Balance is below/);
});

test('visual routing validates order, slider and RPM, preserves CAS and requires a separate save', async t => {
  const { ui, mount, calls, role } = fixture(t);
  await mount();
  const json = () => JSON.parse(ui.nodes().find(node => node.type === 'textarea').props.value);
  assert.equal(ui.button('routingWrite').props.disabled, true);
  role('Move up low').props.onClick();
  role('Maximum group multiplier').props.onChange({ target: { value: '0.5' } });
  ui.nodes().find(node => node.type === 'input' && node.props.max === 10000).props.onChange({ target: { value: '120' } });
  assert.deepEqual(json().groups, ['low', 'high']); assert.equal(json().max_group_ratio, .5);
  assert.equal(json().max_requests_per_minute, 120); assert.equal(json().version, 3);
  await ui.click('validateProposal');
  assert.equal(calls.at(-1).name, 'routing-proposal');
  assert.equal(calls.some(x => x.method === 'PUT'), false);
  const body = calls.at(-1).body;
  assert.deepEqual(body.authorized_models, ['gpt-5']);
  assert.equal(body.include_future_models, false);
  await ui.click('routingWrite');
  assert.deepEqual(calls.filter(x => x.method === 'PUT'), [{ name: 'routing', method: 'PUT', body }]);
  assert.equal(json().version, 4);
});

test('custom model rules and raw JSON edits invalidate pending validation and preserve stale CAS version', async t => {
  const { ui, status, mount, calls } = fixture(t);
  await mount();
  const select = i => ui.nodes().filter(node => node.type === 'select')[i];
  select(0).props.onChange({ target: { value: 'custom' } });
  select(1).props.onChange({ target: { value: 'gpt-5' } });
  assert.equal(ui.button('validateProposal').props.disabled, true);
  ui.nodes().find(node => node.type === 'button' && ui.content(node) === 'low').props.onClick();
  await ui.click('validateProposal');
  assert.deepEqual(calls.at(-1).body.model_groups, { 'gpt-5': ['low'] });
  assert.equal(ui.button('routingWrite').props.disabled, false);
  const raw = () => ui.nodes().find(node => node.type === 'textarea');
  raw().props.onChange({ target: { value: '{' } });
  assert.equal(ui.button('routingWrite').props.disabled, true);
  await ui.click('validateProposal');
  assert.match(ui.text(), /INVALID_JSON/);
  await ui.click('restoreEditor');
  status.routing.version = 5;
  await ui.click('refresh');
  assert.equal(JSON.parse(raw().props.value).version, 3);
  assert.equal(ui.button('routingWrite').props.disabled, true);
  assert.equal(ui.button('validateProposal').props.disabled, true);
  assert.equal(calls.some(x => x.method === 'PUT'), false);
});
