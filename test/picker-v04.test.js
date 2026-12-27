import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness } from './client-harness.js';

const modelSlot = 'conversation.input.model';
const ns = 'dsh-astelume';
const wait = () => new Promise(resolve => setImmediate(resolve));
const text = node => node == null || node === false ? '' : Array.isArray(node)
  ? node.map(text).join('') : typeof node === 'object' ? text(node.children) : String(node);

function fixture({ unified = true, pane = true, remote, modern = true, navigate = true, address, globals } = {}) {
  const calls = [], writes = [], selections = [], events = [], deps = [], registered = [];
  const status = {
    connected: true, auth_mode: 'device', compact_catalog: true, config: { config: { enabled_models: ['claude'] } },
    catalog: [
      { model: 'claude', group: 'blue', protocol: 'anthropic', ratio: 0.8, id: 'claude::blue::anthropic' },
      { model: 'claude', group: 'blue', protocol: 'openai', ratio: 0.8, id: 'claude::blue::openai' },
      { model: 'claude', group: 'free', protocol: 'openai', ratio: 0, id: 'claude::free::openai' },
      { model: 'claude', group: 'unknown', protocol: 'openai', ratio: null, id: 'claude::unknown::openai' },
      { model: 'other', group: 'blue', protocol: 'openai', ratio: 1, id: 'other::blue::openai' },
    ],
    health: [
      { model: 'claude', group: 'blue', samples: 8, status: 'amber', ttft_ms: 231.2, success_rate: .75 },
      { model: 'claude', group: 'free', samples: 2, status: 'green', ttft_ms: 89.2, success_rate: 1 },
    ],
  };
  const host = { enabled: true, lastUsed: null, warning: null };
  const teamPane = {
    options: { key: 'agent-team' },
    inject: id => ({
      requestDisableConfirmation: () => events.push(['confirm', id]),
      selectTeamMode: async enabled => { events.push(['panel', id, enabled]); return host.warning; },
    }),
  };
  const shared = {
    ModelSelect() {}, ExtraMenu: Object.assign(() => null, { Item() {} }),
    config: { composer(options) { events.push(['composer', options.enable]); } },
    useUnifiedModelPreferences: () => ({ slider: { enabled: false, intensity: .7 } }),
  };
  const snapshot = {
    status: 'ready', pending: null, current: { provider: 'astelume', model: 'claude', reasoningEffort: 'high' },
    groups: [
      { id: 'astelume', models: [{ id: 'claude', name: 'Claude' }, { id: 'other', name: 'Other' }] },
      { id: 'local', models: [{ id: 'lab', name: 'Lab' }] },
    ],
  };
  const directory = {
    store: { subscribe: () => () => {}, getSnapshot: () => snapshot },
    load: async () => { events.push(['load']); },
    select: async target => { selections.push({ ...target }); return { ok: true }; },
  };
  const harness = componentHarness(async (url, init) => {
    calls.push([url, init.method]);
    const body = init.body && JSON.parse(init.body);
    if (body) writes.push(body);
    if (url.startsWith('/astelume-plugin/session-route'))
      return Response.json(body ?? { model: 'claude', group: 'blue', protocol: 'openai' });
    assert.equal(url, '/astelume-plugin/status');
    return Response.json(status);
  }, { modules: unified ? { 'dsh-unified-model': shared } : {}, globals });
  const slots = {
    spec: name => modern || !name.endsWith('.teamIcon'),
    inject: (_name, fn) => fn(),
    register: (opts, comp) => { registered.push({ opts, comp }); return () => {}; },
    entriesOfSlot: key => pane && key === modelSlot + '.pane' ? [teamPane] : [],
    subscribe: () => () => {},
  };
  const context = {
    slots,
    locale: { register: () => () => {}, bind: () => key => key, resolveText: x => x.en },
    get: key => navigate && key === 'settingsNavigation' ? { open: opts => events.push(['open', opts.section]) } : undefined,
    effect: fn => fn(),
    inject: (_names, install) => install({
      slots,
      modelDirectories: { directoryFor: () => directory },
      sessions: { subagentAddress: () => address },
      inject(names, bind) { deps.push([...names]); if (remote) bind({ remote: { agentTeams: remote } }); },
    }),
  };
  harness.plugin.apply(context);
  const find = (name, key) => registered.find(row => row.opts.name === name && (!key || row.opts.key === key));
  const show = (name, props = {}, key) => {
    const { opts, comp } = find(name, key);
    const sessionId = props.sessionId ?? 's1';
    return harness.render(comp, {
      t: key => key, sessionId, locked: false,
      useSession: pick => pick({ subagent: null }),
      useSessions: pick => pick({ byId: {} }),
      useProjection: key => ({ agentTeam: { enabled: host.enabled }, modelSelection: { lastUsed: host.lastUsed } })[key],
      ...opts.inject?.(sessionId), ...props,
    });
  };
  const picker = props => show(modelSlot, props)?.props;
  return { ...harness, find, show, picker, calls, writes, selections, events, deps, snapshot, status, host, teamPane };
}

test('unified 0.9.2 receives per-group variants with exact ratio, TTFT and slider preferences', async () => {
  const ui = fixture();
  ui.picker();
  await wait();
  const props = ui.picker();
  const [gateway, local] = props.catalog.groups;
  assert.deepEqual(Array.from(gateway.models, item => ({ ...item.billingGroup })), [
    { group: 'blue', ratio: '0.8x' }, { group: 'free', ratio: '0x' },
  ]);
  assert.equal(gateway.models.every(item => item.id === 'claude'), true);
  assert.match(gateway.models[0].description, /🟠 231 ms · 75%/);
  assert.equal(gateway.models[1].badge.text, '🟢 89 ms · 100%', 'avoid a second 0x in the native ratio capsule');
  assert.equal(local, ui.snapshot.groups[1]);
  assert.equal(props.showGroup, true);
  assert.equal(props.value.group, 'blue');
  assert.equal(props.extra.length, 1, 'protocol selection remains available');
  assert.deepEqual(props.reasoningSlider, { enabled: false, intensity: .7 });
  assert.equal(ui.picker({ reasoningSlider: false }).reasoningSlider, false);
  assert.equal(ui.writes.length, 0, 'opening the picker never saves');
  assert.equal(await props.onChange({ ...props.value, group: 'free' }), true);
  assert.deepEqual(ui.writes, [{ session: 's1', model: 'claude', group: 'free', protocol: 'openai' }]);
  assert.equal(ui.picker().value.group, 'free');
  assert.equal(ui.selections.length, 0, 'same model only updates the active group');
  assert.equal(await ui.picker().onChange({ provider: 'astelume', model: 'claude', reasoningEffort: 'off' }), true);
  assert.deepEqual(ui.selections, [{ provider: 'astelume', model: 'claude', reasoningEffort: 'off' }]);
  assert.equal(await ui.picker().onChange({ ...props.value, group: 'unknown' }), false);
  assert.equal(ui.writes.length, 1);
  ui.dispose();
});

test('controlled shared picker retains DSH Agent Teams pane and its root-session disable confirmation', async () => {
  const ui = fixture();
  ui.picker();
  await wait();
  assert.deepEqual(ui.deps, [['remote', 'remote:agentTeams']]);
  const props = ui.picker();
  assert.equal(props.session, undefined, 'session wrapper in 0.9.2 would replace the supplied Team callbacks');
  assert.equal(props.triggerVariant, 'composer');
  assert.equal(props.showTeam, true);
  assert.equal(props.team.enabled, true);
  assert.equal(props.team.disabled, false);
  props.team.onToggle(false);
  props.team.onToggle(false);
  assert.equal(ui.picker().team.disabled, true);
  assert.deepEqual(ui.events, [['composer', false], ['panel', 's1', false]]);
  await wait();
  ui.host.lastUsed = { provider: 'astelume', model: 'claude' };
  assert.equal(ui.picker().team.onToggle(false), true, 'request close on confirmation');
  assert.deepEqual(ui.events.at(-1), ['confirm', 's1']);
  assert.equal(ui.picker({ locked: true }).team.disabled, true);
  assert.equal(ui.picker({ useProjection: key => key === 'agentTeam' ? { enabled: true } : undefined }).team.disabled, true);
  assert.equal(ui.picker({ showTeam: false }).showTeam, false);
  assert.equal(ui.picker({ useProjection: () => undefined }).team, undefined);
  const team = { enabled: false, onToggle: enabled => ui.events.push(['supplied', enabled]) };
  assert.equal(ui.picker({ team, showTeam: true }).team, team);
  ui.picker({ team, showTeam: true }).team.onToggle(true);
  assert.deepEqual(ui.events.at(-1), ['supplied', true]);
  ui.dispose();
});

test('Team support follows the official pane or colon-named remote and never leaks its error text', async () => {
  const calls = [];
  const ui = fixture({ pane: false, remote: { setEnabled: async (id, enabled) => { calls.push([id, enabled]); throw new Error('sensitive'); } } });
  const props = ui.picker();
  assert.equal(props.showTeam, true);
  props.team.onToggle(false);
  await wait();
  assert.deepEqual(calls, [['s1', false]]);
  assert.equal(ui.picker().team.error, 'requestFailed');
  ui.dispose();
  const absent = fixture({ pane: false });
  assert.equal(absent.picker().team, undefined);
  absent.dispose();
});

test('only continuable subagents can select, and no subagent sees the root Team switch', async () => {
  const ui = fixture({ address: { mode: 'continuable' } });
  const props = ui.picker();
  assert.equal(props.disabled, false);
  assert.equal(props.team, undefined);
  assert.equal(await props.onChange({ provider: 'local', model: 'lab' }), true);
  assert.deepEqual(ui.selections, [{ provider: 'local', model: 'lab' }]);
  ui.dispose();
  const denied = fixture({ address: { mode: 'readonly' } });
  assert.equal(denied.picker(), undefined);
  assert.equal(denied.calls.length, 0);
  denied.dispose();
  const root = fixture();
  assert.equal(root.picker({ useSessions: pick => pick({ byId: { s1: { origin: 'subagent' } } }) }).team, undefined);
  assert.equal(root.picker({ useSession: pick => pick({ subagent: {} }) }).team, undefined);
  root.dispose();
});

test('stale shared callbacks cannot write after a session change or disposal', async () => {
  const ui = fixture();
  ui.picker();
  await wait();
  const old = ui.picker();
  const current = ui.picker({ sessionId: 's2' });
  old.team.onToggle(false);
  assert.equal(await old.onChange({ ...old.value, group: 'free' }), false);
  ui.dispose();
  current.team.onToggle(false);
  assert.equal(await current.onChange({ provider: 'local', model: 'lab' }), false);
  assert.deepEqual(ui.events, [['composer', false]]);
  assert.equal(ui.writes.length + ui.selections.length, 0);
});

test('0.3 uses the shared session wrapper without 0.4 service names or label takeover', () => {
  const ui = fixture({ modern: false, pane: false });
  assert.equal(ui.picker().session, 's1');
  assert.deepEqual(ui.deps, []);
  ui.dispose();
  const native = fixture({ unified: false, modern: false, pane: false });
  assert.equal(native.find(modelSlot + '.label'), undefined);
  native.dispose();
});

test('0.4 native label shows the current route without taking the trigger or Team icon', async () => {
  const ui = fixture({ unified: false });
  const label = modelSlot + '.label';
  assert.equal(ui.find(modelSlot), undefined);
  assert.equal(ui.find(modelSlot + '.teamIcon'), undefined);
  assert.equal(ui.find(modelSlot + '.options').opts.id, ns);
  const props = { provider: { id: 'astelume' }, selected: true, model: { id: 'claude', name: 'Claude' }, placement: 'trigger' };
  ui.show(label, props);
  await wait();
  assert.match(text(ui.show(label, props)), /^blue · 0\.8x · 🟠 231 ms · 75%claude$/);
  assert.match(text(ui.show(label, { ...props, placement: 'option' })), /^claudeblue/);
  const other = { ...props, provider: { id: 'local' }, model: { id: 'lab', name: 'Local', badge: { text: { en: 'Fast' } } } };
  assert.equal(text(ui.show(label, other)), 'FastLocal');
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.writes.length, 0);
  ui.dispose();
});

test('0.4 native group pane shows measured health and exact fallback protocol', async () => {
  const ui = fixture({ unified: false });
  const pane = modelSlot + '.pane';
  const params = { dismiss: () => ui.events.push('dismiss') };
  ui.show(pane, params, ns + '-group');
  await wait();
  const tree = ui.show(pane, params, ns + '-group');
  const [current, free] = tree.children.at(-1);
  assert.equal(current.props['aria-checked'], true);
  assert.match(text(current), /blue · 0\.8x · openai · 🟠 231 ms · 75%/);
  assert.match(text(free), /free · 0x · openai · 🟢 89 ms · 100%/);
  assert.equal(await free.props.onClick(), true);
  assert.deepEqual(ui.writes, [{ session: 's1', model: 'claude', group: 'free', protocol: 'openai' }]);
  assert.equal(ui.selections.length, 0);
  assert.deepEqual(ui.events, ['dismiss']);
  ui.dispose();
});

test('0.4 settings section owns its matching prism glyph at the requested size and state', () => {
  const ui = fixture({ unified: false });
  const name = 'settings.section.icon';
  assert.equal(ui.find(name).opts.id, ui.find('settings.section').opts.id);
  const active = ui.show(name, { size: 18, active: true });
  assert.equal(active.type, 'svg');
  assert.equal(active.props.viewBox, '0 0 520 520');
  assert.equal(active.props.width, 18);
  assert.equal(active.props.height, 18);
  assert.match(active.props.style.filter, /drop-shadow/);
  assert.notEqual(ui.show(name, { size: 20, active: false }).props.style.filter, active.props.style.filter);
  ui.dispose();
});

test('0.4 plugin manager mounts a connection badge only for this plugin', async () => {
  for (const [mode, expected] of [['device', 'connected · mode_device'], ['api_key', 'keyLabel'], [null, 'disconnected']]) {
    const ui = fixture();
    const name = 'plugins.detail.badge';
    const props = { subject: { kind: 'bundle', pkg: { name: ns } } };
    ui.status.connected = Boolean(mode);
    ui.status.auth_mode = mode;
    assert.equal(ui.show(name, { subject: { pkg: { name: 'other' } } }), null);
    assert.equal(ui.calls.length, 0);
    ui.show(name, props);
    await wait();
    assert.equal(text(ui.show(name, props)), expected);
    assert.deepEqual(ui.calls, [['/astelume-plugin/status', 'GET']]);
    ui.dispose();
  }
});

test('0.4 activation targets Astelume settings or falls back to the plugin details', () => {
  for (const navigate of [true, false]) {
    const ui = fixture({ navigate });
    const name = 'plugins.bundle.activation';
    assert.equal(ui.find(name).opts.key, ns);
    const props = { packageName: ns, onDismiss: () => ui.events.push('dismiss'), onOpenDetails: () => ui.events.push('details') };
    assert.equal(ui.show(name, { ...props, packageName: 'other' }), null);
    const card = ui.show(name, props);
    card.children.find(node => text(node) === 'openSettings').props.onClick();
    assert.deepEqual(ui.events.slice(1), navigate ? [['open', 'astelume'], 'dismiss'] : ['details']);
    assert.equal(ui.calls.length, 0);
    ui.dispose();
  }
});

test('returning to a visible composer refreshes local health once without remote route refreshes', async () => {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const ui = fixture({ globals: { document, window: {
    addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
  } } });
  try {
    ui.picker();
    await wait();
    const reads = ui.calls.length;
    document.hidden = true;
    window.dispatchEvent(new Event('focus'));
    await wait();
    assert.equal(ui.calls.length, reads);
    ui.status.health[0].ttft_ms = 710;
    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await wait();
    assert.deepEqual(ui.calls.slice(reads), [['/astelume-plugin/status', 'GET']]);
    assert.match(ui.picker().catalog.groups[0].models[0].badge.text, /710 ms/);
  } finally { ui.dispose(); }
  const total = ui.calls.length;
  window.dispatchEvent(new Event('focus'));
  await wait();
  assert.equal(ui.calls.length, total);
});

test('0.2 fallback keeps continuable model load and selection while declining unavailable subagent sessions', async () => {
  const harness = componentHarness();
  const actions = [];
  let picker;
  const slots = {
    spec: () => false, inject: (_key, fn) => fn(),
    register(opts) { if (opts.name === modelSlot) picker = opts; return () => {}; },
  };
  const scope = {
    slots,
    modelDirectories: { directoryFor: id => ({ store: {}, load: async () => actions.push(['load', id]),
      select: async target => actions.push(['select', id, target]) }) },
    sessions: { subagentAddress: mode => ({ mode }) },
  };
  harness.plugin.apply({ effect: fn => fn(), locale: { register: () => () => {} }, slots, inject: (_keys, fn) => fn(scope) });
  assert.equal(picker.priority, -5);
  assert.equal(picker.children[modelSlot + '.label'].inline, true);
  const allowed = picker.inject('continuable'), blocked = picker.inject('ephemeral');
  assert.equal(allowed.available, true);
  assert.equal(blocked.available, false);
  allowed.load(); blocked.load();
  await allowed.select({ provider: 'astelume', model: 'claude' });
  await blocked.select({ provider: 'local', model: 'lab' });
  assert.deepEqual(actions, [['load', 'continuable'], ['select', 'continuable', { provider: 'astelume', model: 'claude' }]]);
  harness.dispose();
});

test('optional async picker resolution cannot register after host disposal', async () => {
  let stop, resolve;
  const pending = new Promise(done => { resolve = done; });
  const harness = componentHarness(undefined, { loadAsync: name => {
    assert.equal(name, 'dsh-unified-model');
    return pending;
  } });
  const seen = [];
  const slots = { spec: () => true, inject: (_key, fn) => fn(), register(opts) { seen.push(opts.name); return () => {}; } };
  const scope = { slots, sessions: {}, modelDirectories: {}, effect(factory) { stop = factory(); } };
  harness.plugin.apply({ effect: fn => fn(), locale: { register: () => () => {} }, slots, inject: (_keys, fn) => fn(scope) });
  stop();
  resolve({ default: { ModelSelect() {}, ExtraMenu() {}, config: { composer() { seen.push('claimed'); } } } });
  await wait();
  assert.equal(seen.includes(modelSlot), false);
  assert.equal(seen.includes('claimed'), false);
  harness.dispose();
});
