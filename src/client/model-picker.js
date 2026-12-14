import { pickerCss } from './styles.js';
import { parseAstelumeRouteId } from './api.js';

export function buildAstelumeTree(models) {
  const byModel = new Map();
  for (const m of models ?? []) {
    const parsed = parseAstelumeRouteId(m.id);
    if (!parsed) continue;
    let mNode = byModel.get(parsed.model);
    if (!mNode) {
      mNode = { model: parsed.model, groups: new Map(), modalities: m.inputModalities ?? ['text'] };
      byModel.set(parsed.model, mNode);
    }
    let gNode = mNode.groups.get(parsed.group);
    if (!gNode) {
      gNode = { group: parsed.group, badge: m.badge, routes: [] };
      mNode.groups.set(parsed.group, gNode);
    }
    gNode.routes.push({ ...m, parsed });
  }
  return [...byModel.values()].map(mNode => ({
    model: mNode.model,
    modalities: mNode.modalities,
    groups: [...mNode.groups.values()],
  }));
}

function getReactDOM(req) {
  try { return typeof req === 'function' ? req('react-dom') : null; }
  catch { return null; }
}

export function createModelSelect(req) {
  const React = req('react');
  const h = React.createElement;
  return function AstelumeModelSelect({ locked, available, directory, load, select, resolveText, t, renderSlot }) {
    const state = React.useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot());
    const [open, setOpen] = React.useState(false);
    const [pane, setPane] = React.useState('root'); // 'root' | 'astelume-group' | 'astelume-protocol' | 'effort'
    const [activeModel, setActiveModel] = React.useState(null);
    const [activeGroup, setActiveGroup] = React.useState(null);
    const [query, setQuery] = React.useState('');
    const [pos, setPos] = React.useState({ left: 12, bottom: 56 });
    const triggerRef = React.useRef(null);
    const menuRef = React.useRef(null);

    React.useEffect(() => { if (available) load(); }, [available, load]);

    React.useEffect(() => {
      if (!open || typeof globalThis.document === 'undefined') return;
      const updatePos = () => {
        const el = triggerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const vw = globalThis.innerWidth || 1024;
        const vh = globalThis.innerHeight || 768;
        const left = Math.max(12, Math.min(rect.right - 300, vw - 312));
        const bottom = Math.max(12, vh - rect.top + 8);
        setPos({ left, bottom });
      };
      updatePos();
      const onDown = e => {
        if (triggerRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
        setOpen(false);
      };
      const onKey = e => {
        if (e.key === 'Escape') {
          if (pane === 'astelume-protocol') setPane('astelume-group');
          else if (pane === 'astelume-group' || pane === 'effort') setPane('root');
          else setOpen(false);
        }
      };
      globalThis.addEventListener('resize', updatePos);
      globalThis.document.addEventListener('mousedown', onDown);
      globalThis.document.addEventListener('keydown', onKey);
      return () => {
        globalThis.removeEventListener('resize', updatePos);
        globalThis.document.removeEventListener('mousedown', onDown);
        globalThis.document.removeEventListener('keydown', onKey);
      };
    }, [open, pane]);

    if (!available) return null;

    const groups = state?.groups ?? [];
    const current = state?.current ?? state?.selection ?? state?.pending ?? null;
    const isPending = Boolean(state?.pending);
    const currentGroup = groups.find(g => g.id === current?.provider);
    const currentModel = currentGroup?.models?.find(m => m.id === current?.model);
    const astelumeParsed = current?.provider === 'astelume' ? parseAstelumeRouteId(current.model) : null;
    const triggerLabel = currentModel
      ? (astelumeParsed ? `${astelumeParsed.model} · ${astelumeParsed.group}` : currentModel.name)
      : t('pickerSelectModel');
    const effortLabel = current?.reasoningEffort ?? null;
    const efforts = currentModel?.reasoning?.efforts ?? [];

    const chooseModel = (providerId, modelEntry) => {
      const defaultEffort = modelEntry.reasoning?.defaultEffort;
      select({
        provider: providerId,
        model: modelEntry.id,
        ...(defaultEffort !== undefined ? { reasoningEffort: defaultEffort } : {}),
      });
      setOpen(false);
      setPane('root');
    };

    const chooseEffort = effortId => {
      if (!current) return;
      select({ provider: current.provider, model: current.model, reasoningEffort: effortId });
      setOpen(false);
      setPane('root');
    };

    const q = query.trim().toLowerCase();
    const matchText = text => !q || String(text ?? '').toLowerCase().includes(q);

    const renderLabel = (provider, model, placement, selected) => {
      if (typeof renderSlot === 'function') {
        return renderSlot('conversation.input.model.label', {
          provider: { id: provider.id, name: provider.name },
          model,
          placement,
          selected,
        });
      }
      return model.name;
    };

    const renderMenuContent = () => {
      if (state?.error && !groups.length) {
        return h('div', { className: 'ast-picker-empty' },
          h('p', null, String(state.error?.message || state.error)),
          h('button', { type: 'button', className: 'ast-picker-back', onClick: () => load() }, t('pickerRetry')));
      }
      if (pane === 'effort') {
        return h(React.Fragment, null,
          h('div', { className: 'ast-picker-hdr' },
            h('button', { type: 'button', className: 'ast-picker-back', onClick: () => setPane('root') }, `‹ ${t('pickerBack')}`),
            h('strong', null, t('pickerEffort'))),
          h('div', { className: 'ast-picker-body' },
            efforts.map(e => h('button', {
              key: e.id, type: 'button', className: 'ast-picker-row',
              onClick: () => chooseEffort(e.id),
            }, h('span', null, e.name || e.id), current?.reasoningEffort === e.id ? h('span', null, '✓') : null))));
      }
      if (pane === 'astelume-group' && activeModel) {
        return h(React.Fragment, null,
          h('div', { className: 'ast-picker-hdr' },
            h('button', { type: 'button', className: 'ast-picker-back', onClick: () => setPane('root') }, `‹ ${t('pickerBack')}`),
            h('strong', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, activeModel.model)),
          h('div', { className: 'ast-picker-body' },
            activeModel.groups.map(g => {
              const badgeText = typeof g.badge?.text === 'string' ? g.badge.text : (g.badge?.text ? resolveText?.(g.badge.text) : null);
              const isSelected = astelumeParsed?.model === activeModel.model && astelumeParsed?.group === g.group;
              return h('button', {
                key: g.group, type: 'button', className: 'ast-picker-row',
                onClick: () => {
                  if (g.routes.length === 1) chooseModel('astelume', g.routes[0]);
                  else { setActiveGroup(g); setPane('astelume-protocol'); }
                },
              },
              h('span', { className: 'ast-picker-row-main' }, g.group),
              h('span', { className: 'ast-row' },
                badgeText ? h('span', { className: 'ast-picker-pill' }, badgeText) : null,
                isSelected ? h('span', null, '✓') : h('span', { style: { opacity: 0.6 } }, g.routes.length > 1 ? '›' : '')));
            })));
      }
      if (pane === 'astelume-protocol' && activeModel && activeGroup) {
        return h(React.Fragment, null,
          h('div', { className: 'ast-picker-hdr' },
            h('button', { type: 'button', className: 'ast-picker-back', onClick: () => setPane('astelume-group') }, `‹ ${t('pickerBack')}`),
            h('strong', null, `${activeModel.model} · ${activeGroup.group}`)),
          h('div', { className: 'ast-picker-body' },
            activeGroup.routes.map(r => h('button', {
              key: r.id, type: 'button', className: 'ast-picker-row',
              onClick: () => chooseModel('astelume', r),
            },
            h('span', null, r.parsed.protocol),
            current?.model === r.id ? h('span', null, '✓') : null))));
      }

      // Root pane: Effort shortcut (when current model has efforts) + Search + Provider-grouped models
      let totalShown = 0;
      const groupNodes = groups.map(g => {
        if (g.id === 'astelume') {
          const tree = buildAstelumeTree(g.models).filter(m => matchText(m.model));
          if (!tree.length) return null;
          totalShown += tree.length;
          return h('div', { key: g.id },
            h('div', { className: 'ast-picker-grp' }, g.name || 'Astelume'),
            tree.map(m => {
              const isSelected = astelumeParsed?.model === m.model;
              const isVision = m.modalities.includes('image');
              return h('button', {
                key: m.model, type: 'button', className: 'ast-picker-row',
                onClick: () => {
                  if (m.groups.length === 1 && m.groups[0].routes.length === 1) {
                    chooseModel('astelume', m.groups[0].routes[0]);
                  } else {
                    setActiveModel(m);
                    setPane('astelume-group');
                  }
                },
              },
              h('span', { className: 'ast-picker-row-main' }, m.model),
              h('span', { className: 'ast-row' },
                isVision ? h('span', { className: 'ast-picker-pill' }, 'vision') : null,
                m.groups.length > 1 ? h('span', { className: 'ast-picker-pill' }, `${m.groups.length}`) : null,
                isSelected ? h('span', null, '✓') : h('span', { style: { opacity: 0.6 } }, '›')));
            }));
        }
        const matched = (g.models ?? []).filter(m => matchText(m.name) || matchText(m.id));
        if (!matched.length) return null;
        totalShown += matched.length;
        return h('div', { key: g.id },
          h('div', { className: 'ast-picker-grp' }, g.name || g.id),
          matched.map(m => {
            const isSelected = current?.provider === g.id && current?.model === m.id;
            return h('button', {
              key: m.id, type: 'button', className: 'ast-picker-row',
              onClick: () => chooseModel(g.id, m),
            },
            h('span', { className: 'ast-picker-row-main' }, renderLabel(g, m, 'option', isSelected)),
            isSelected ? h('span', null, '✓') : null);
          }));
      }).filter(Boolean);

      return h(React.Fragment, null,
        h('div', { className: 'ast-picker-hdr' },
          h('input', {
            type: 'search', className: 'ast-picker-search', placeholder: t('pickerSearch'),
            value: query, onChange: e => setQuery(e.target.value),
          })),
        efforts.length ? h('div', { style: { padding: '4px', borderBottom: '.5px solid var(--dsw-alias-border-l2)' } },
          h('button', { type: 'button', className: 'ast-picker-row', onClick: () => setPane('effort') },
            h('span', null, t('pickerEffort')),
            h('span', { className: 'ast-picker-eff' }, `${effortLabel || t('pickerNoEffort')} ›`))) : null,
        h('div', { className: 'ast-picker-body' },
          !groups.length ? h('div', { className: 'ast-picker-empty' }, t('pickerEmpty'))
            : !totalShown ? h('div', { className: 'ast-picker-empty' }, t('pickerNoMatch'))
              : groupNodes));
    };

    const menuEl = open ? h('div', {
      ref: menuRef, className: 'ast-picker-menu', role: 'dialog',
      style: { left: `${pos.left}px`, bottom: `${pos.bottom}px` },
    }, renderMenuContent()) : null;

    const ReactDOM = open ? getReactDOM(req) : null;
    const portal = menuEl && ReactDOM?.createPortal && globalThis.document?.body
      ? ReactDOM.createPortal(menuEl, globalThis.document.body)
      : menuEl;

    return h('div', { className: 'ast-picker-wrap' },
      h('style', null, pickerCss),
      h('button', {
        ref: triggerRef, type: 'button', className: 'ast-picker-trigger',
        disabled: Boolean(locked), 'aria-expanded': open,
        title: currentModel ? `${triggerLabel}${effortLabel ? ` · ${effortLabel}` : ''}` : t('pickerSelectModel'),
        onClick: () => { if (!locked) { setOpen(v => !v); setPane('root'); setQuery(''); } },
      },
      h('span', { className: 'ast-picker-txt' },
        currentModel && currentGroup && !astelumeParsed
          ? renderLabel(currentGroup, currentModel, 'trigger', true)
          : triggerLabel,
        effortLabel ? h('span', { className: 'ast-picker-eff' }, effortLabel) : null),
      h('span', { className: 'ast-picker-ico', 'aria-hidden': 'true' }, '▾'),
      h('span', { style: { fontSize: '11px', opacity: 0.7 } }, isPending ? '…' : '▾')),
      portal);
  };
}
