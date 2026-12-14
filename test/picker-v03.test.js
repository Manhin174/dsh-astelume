import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { generateClientBundle } from '../scripts/build-client.mjs';

function loadClient(extraModules = {}) {
  let definition;
  vm.runInNewContext(generateClientBundle(), {
    window: { __ModuleLoader__: { load: value => { definition = value; } } },
    AbortController, setTimeout, clearTimeout,
  });
  const React = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: init => [init, () => {}],
    useRef: init => ({ current: init }),
    useEffect: () => {},
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useSyncExternalStore: (_s, get) => get(),
  };
  const req = id => {
    if (id === 'react') return React;
    if (Object.hasOwn(extraModules, id)) return extraModules[id];
    throw new Error(`missing ${id}`);
  };
  return { plugin: definition.factory(req), React };
}

test('DSH 0.3 registers settings.section and non-intrusive model.options + model.pane slots', () => {
  const { plugin } = loadClient();
  const regs = [];
  const specs = new Set(['settings.section', 'conversation.input.model.options', 'conversation.input.model.pane', 'conversation.input.model.label']);
  const slots = {
    spec: name => specs.has(name),
    inject: (_name, fn) => fn(),
    register: (opts, comp) => { regs.push({ opts, comp }); return () => {}; },
  };
  plugin.apply({
    effect: fn => fn(),
    locale: { register: () => () => {}, bind: () => key => key, resolveText: x => x },
    slots,
    inject: (_deps, cb) => cb({
      slots,
      modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => ({ groups: [] }) }, load: async () => {}, select: async () => ({ ok: true }) }) },
      sessions: { subagentAddress: () => undefined },
    }),
  });
  assert.ok(regs.some(r => r.opts.name === 'settings.section' && r.opts.id === 'astelume' && r.opts.order === -5));
  assert.ok(regs.some(r => r.opts.name === 'plugins.bundle.config' && r.opts.key === 'dsh-astelume'));
  assert.ok(regs.some(r => r.opts.name === 'conversation.input.model.options' && r.opts.id === 'dsh-astelume'));
  assert.ok(regs.some(r => r.opts.name === 'conversation.input.model.pane' && r.opts.key === 'dsh-astelume-group'));
  assert.ok(regs.some(r => r.opts.name === 'conversation.input.model.pane' && r.opts.key === 'dsh-astelume-protocol'));
  assert.equal(regs.some(r => r.opts.name === 'conversation.input.model'), false, 'DSH 0.3 native mode must not hijack conversation.input.model');
});

test('optional dsh-unified-model takes priority -100 and restores composer config on dispose', () => {
  const composerCalls = [];
  const shared = {
    ModelSelect: () => null,
    ExtraMenu: Object.assign(() => null, { Item: () => null }),
    config: { composer: cfg => composerCalls.push(cfg) },
  };
  const { plugin } = loadClient({ 'dsh-unified-model': shared });
  const regs = [];
  const disposers = [];
  const slots = {
    spec: name => ['settings.section', 'conversation.input.model.options', 'conversation.input.model.pane'].includes(name),
    inject: (_name, fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); return d; },
    register: (opts, comp) => { regs.push({ opts, comp }); return () => {}; },
  };
  plugin.apply({
    effect: fn => fn(),
    locale: { register: () => () => {}, bind: () => key => key, resolveText: x => x },
    slots,
    inject: (_deps, cb) => cb({
      slots,
      modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => ({ groups: [] }) }, load: async () => {}, select: async () => ({ ok: true }) }) },
      sessions: { subagentAddress: () => undefined },
    }),
  });
  const seat = regs.find(r => r.opts.name === 'conversation.input.model');
  assert.ok(seat);
  assert.equal(seat.opts.priority, -100);
  assert.deepEqual(composerCalls.map(c => ({ ...c })), [{ enable: false }]);
  for (const dispose of disposers) dispose();
  assert.deepEqual(composerCalls.map(c => ({ ...c })), [{ enable: false }, { enable: true }]);
});

test('DSH 0.2 without options/pane slots falls back to AstelumeModelSelect without duplicate label child when already declared', () => {
  const { plugin } = loadClient();
  const regs = [];
  const slots = {
    spec: name => name === 'conversation.input.model.label',
    inject: (_name, fn) => fn(),
    register: (opts, comp) => { regs.push({ opts, comp }); return () => {}; },
  };
  plugin.apply({
    effect: fn => fn(),
    locale: { register: () => () => {}, resolveText: x => x },
    slots,
    inject: (_deps, cb) => cb({
      slots,
      modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => ({ groups: [] }) }, load: async () => {}, select: async () => ({ ok: true }) }) },
      sessions: { subagentAddress: () => undefined },
    }),
  });
  const seat = regs.find(r => r.opts.name === 'conversation.input.model');
  assert.ok(seat);
  assert.equal(seat.opts.priority, -5);
  assert.equal(seat.opts.children, undefined, 'must not redeclare existing conversation.input.model.label slot');
  assert.equal(regs.some(r => r.opts.name === 'settings.section'), false);
});
