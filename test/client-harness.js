import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Execute the actual Page hooks and click handlers without a browser or React dependency.
export function clientHarness(fetcher) {
  const hooks = []; let cursor = 0; let effects = []; let page; let dictionaries; let definition;
  const same = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  const React = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) { const index = cursor++; if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; }]; },
    useRef(initial) { const index = cursor++; if (!(index in hooks)) hooks[index] = { current: initial }; return hooks[index]; },
    useCallback(fn, deps) { const index = cursor++; if (!same(hooks[index]?.deps, deps)) hooks[index] = { deps, fn }; return hooks[index].fn; },
    useEffect(fn, deps) { const index = cursor++; const previous = hooks[index];
      if (!same(previous?.deps, deps)) { hooks[index] = { deps, cleanup: previous?.cleanup }; effects.push(() => { previous?.cleanup?.(); hooks[index].cleanup = fn(); }); } },
  };
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: value => { definition = value; } } }, fetch: fetcher, AbortController, setTimeout, clearTimeout,
  });
  const plugin = definition.factory(id => { assert.equal(id, 'react'); return React; });
  plugin.apply({ effect: factory => factory(), locale: { register: (_, value) => { dictionaries = value; return () => {}; } }, slots: {
    inject: (_, factory) => factory(), register: (_, component) => { page = component; return () => {}; },
  } });
  let tree;
  function render() { cursor = 0; tree = page({ t: key => dictionaries.en[key] ?? key }); const pending = effects; effects = []; pending.forEach(fn => fn()); return tree; }
  const nodes = root => !root || typeof root !== 'object' ? [] : Array.isArray(root) ? root.flatMap(nodes) : [root, ...nodes(root.children)];
  const text = root => root == null || root === false ? '' : typeof root !== 'object' ? String(root) : Array.isArray(root) ? root.map(text).join('') : text(root.children);
  function button(key) { render(); return nodes(tree).find(node => node.type === 'button' && text(node) === dictionaries.en[key]); }
  async function settle() { await new Promise(resolve => setImmediate(resolve)); render(); }
  return { render, settle, dictionaries, button, text: () => { render(); return text(tree); },
    async click(key) { const node = button(key); assert.ok(node, `visible button ${key}`); assert.equal(node.props.disabled, false, `enabled button ${key}`); await node.props.onClick(); await settle(); },
    acknowledge(value) { render(); const box = nodes(tree).find(node => node.type === 'input' && node.props.type === 'checkbox' && text(nodes(tree).find(parent => parent.type === 'label' && nodes(parent).includes(node))) === dictionaries.en.localResetAck);
      assert.ok(box, 'explicit acknowledgement checkbox'); box.props.onChange({ target: { checked: value } }); render(); },
    dispose() { for (const hook of hooks) hook?.cleanup?.(); },
  };
}
