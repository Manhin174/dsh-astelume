import { NS, parseAstelumeRouteId, request, routeHealth } from './api.js';
import { watchPickerStatus } from './surface.js';
import { pickerCss } from './styles.js';

const routeFields = ['group', 'protocol'];
const routeKey = field => `${NS}-${field}`;
const routeTitle = (field, t) => `Astelume · ${t(field === 'group' ? 'pickerGroup' : 'pickerProtocol')}`;
const sameRoute = (a, b) => a.model === b?.model && a.group === b.group && a.protocol === b.protocol;

// The Host catalog is unfolded even when DSH publishes a single bare id per model.
export function routeRows(status, model) {
  const enabled = status.config?.config?.enabled_models;
  if (!status.connected || status.errors?.config || status.errors?.routing || status.errors?.catalog ||
      !(enabled === null || Array.isArray(enabled) && enabled.includes(model))) return [];
  return (status.catalog ?? []).filter(row => row.model === model && row.group && row.protocol && row.id &&
    Number.isFinite(row.ratio) && row.ratio >= 0);
}

export function routeChoices(rows, current, field) {
  if (field === 'protocol') return rows.filter(r => r.group === current.group);
  // Keep the protocol when possible. Otherwise show the exact fallback before the click.
  const groups = new Map();
  for (const row of rows) if (!groups.has(row.group) || row.protocol === current.protocol) groups.set(row.group, row);
  return [...groups.values()];
}

function routeCaption(row, field) {
  const health = row.health;
  const suffix = health ? ` · ${health.symbol} ${health.detail}` : '';
  return field === 'group' ? `${row.group} · ${row.ratio}x · ${row.protocol}${suffix}` : row.protocol;
}

async function readRouteLevel(session, raw, signal) {
  const legacy = parseAstelumeRouteId(raw);
  const model = legacy?.model ?? raw;
  const status = await request('status', 'GET', undefined, signal);
  const rows = routeRows(status, model).map(row => ({ ...row, health: routeHealth(status, model, row.group) }));
  if (!rows.length) return { rows };
  // Opening the picker never migrates a persisted selection or writes preferences.
  const saved = legacy ?? await request(`session-route?session=${encodeURIComponent(session)}&model=${encodeURIComponent(model)}`, 'GET', undefined, signal);
  const current = rows.find(row => sameRoute(row, saved));
  if (!current) throw new Error('ROUTE_NOT_IN_POLICY');
  return { current, rows, compact: status.compact_catalog === true };
}

// Both UIs consume the same session store as /model. A route-only change for a
// compact id never performs a second model selection or rewrites global defaults.
export function createRouteControls(React) {
  const h = React.createElement;
  return function RouteControls({ sessionId, directory, locked, t, openPane, dismiss, reportFailure, field, Menu }) {
    const store = directory.store;
    const snapshot = React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot());
    const selected = snapshot.current;
    const raw = selected?.provider === 'astelume' ? selected.model : null;
    const [level, setLevel] = React.useState(null);
    const [revision, reload] = React.useState(0);
    const lifetime = React.useRef(null);
    React.useEffect(() => {
      if (!raw || !sessionId) return;
      const controller = new AbortController();
      const active = { raw, sessionId, signal: controller.signal, saving: false };
      lifetime.current = active;
      setLevel(null);
      readRouteLevel(sessionId, raw, active.signal).then(value => {
        if (!active.signal.aborted) setLevel({ ...value, active });
      }).catch(() => { if (!active.signal.aborted) setLevel({ active, failed: true }); });
      return () => { controller.abort(); lifetime.current = null; };
    }, [sessionId, raw, store, revision]);

    if (!raw || !sessionId) return null;
    const disabled = Boolean(locked || snapshot.pending || level?.saving);
    const active = level?.active;
    if (!active || active.raw !== raw || active.sessionId !== sessionId) return h('small', { role: 'status' }, t('loading'));
    if (level.failed) return h('button', { type: 'button', role: 'menuitem', disabled, onClick: () => reload(n => n + 1) },
      `Astelume · ${t('requestFailed')} · ${t('pickerRetry')}`);
    if (!level.current) return field ? h('small', null, t('noRoutes')) : null;

    const live = () => {
      const state = store.getSnapshot();
      return active === lifetime.current && !state.pending && state.current?.provider === 'astelume' && state.current.model === raw;
    };
    const choose = async row => {
      if (disabled || active.saving || !live()) return false;
      if (sameRoute(row, level.current)) { dismiss?.(); return true; }
      active.saving = true;
      setLevel({ ...level, saving: true });
      try {
        const { model, group, protocol } = row;
        const saved = await request('session-route', 'PUT', { session: sessionId, model, group, protocol }, active.signal);
        if (!sameRoute(row, saved) || !live()) throw new Error('ROUTE_MISMATCH');
        const id = level.compact ? model : row.id;
        if (raw !== id) {
          const result = await directory.select({ ...store.getSnapshot().current, model: id });
          if (!result?.ok) throw new Error('SELECTION_FAILED');
        }
        if (!active.signal.aborted) { setLevel({ ...level, current: row }); publishRoute(sessionId, row); dismiss?.(); }
        return true;
      } catch {
        if (!active.signal.aborted) { setLevel({ active, failed: true }); reportFailure?.(t('requestFailed')); }
        return false;
      } finally { active.saving = false; }
    };

    const { rows, current } = level;
    if (field) return h('div', { className: 'ast-picker-body' }, h('style', null, pickerCss),
      routeChoices(rows, current, field).map(row => {
        const checked = sameRoute(row, current);
        return h('button', { type: 'button', role: 'menuitemradio', className: 'ast-picker-row', key: row.id,
          'aria-checked': checked, autoFocus: checked, disabled, onClick: () => choose(row) },
        routeCaption(row, field), checked ? '✓' : null);
      }));

    return h(React.Fragment, null, Menu ? null : h('style', null, pickerCss), (Menu ? ['protocol'] : routeFields).map(kind => {
      const key = routeKey(kind);
      const label = routeTitle(kind, t);
      const value = routeCaption(current, kind);
      const choices = routeChoices(rows, current, kind);
      const blocked = disabled || choices.length < 2;
      if (Menu) return h(Menu, { key, label, value, disabled: blocked }, choices.map(row =>
        h(Menu.Item, { key: row.id, label: routeCaption(row, kind), checked: sameRoute(row, current), disabled, onSelect: () => choose(row) })));
      return h('button', { type: 'button', key, className: 'ast-picker-row', role: 'menuitem', disabled: blocked,
        'data-model-menu-pane': key, onClick: () => { if (!blocked) openPane({ key, title: label }); } },
      label, h('span', null, value, blocked ? null : ' ›'));
    }));
  };
}

// Compact selections do not change directory.current when only the group changes.
const routeListeners = new Set();
export function publishRoute(session, row) {
  for (const listener of routeListeners) listener(session, row);
}

export function subscribeRoute(listener) {
  routeListeners.add(listener);
  return () => routeListeners.delete(listener);
}

export function createModelLabel(React) {
  const h = React.createElement;
  return function ModelLabel({ provider, model, placement, selected, sessionId, resolveText }) {
    const [level, setLevel] = React.useState(null);
    const raw = selected && provider?.id === 'astelume' ? model.id : null;
    React.useEffect(() => {
      if (!raw || !sessionId) return;
      const controller = new AbortController();
      let updated = false;
      readRouteLevel(sessionId, raw, controller.signal).then(({ current }) => {
        if (!updated && !controller.signal.aborted) setLevel({ sessionId, raw, current });
      }).catch(() => { if (!updated && !controller.signal.aborted) setLevel(null); });
      const off = subscribeRoute((session, row) => {
        if (session !== sessionId || (row.id !== raw && row.model !== raw)) return;
        updated = true;
        setLevel({ sessionId, raw, current: row });
      });
      const unwatch = watchPickerStatus(status => {
        setLevel(previous => {
          if (previous?.sessionId !== sessionId || previous.raw !== raw || !previous.current) return previous;
          const { model, group } = previous.current;
          const match = routeRows(status, model).find(row => sameRoute(row, previous.current));
          return match ? { sessionId, raw, current: { ...match, health: routeHealth(status, model, group) } } : null;
        });
      });
      return () => { controller.abort(); off(); unwatch(); };
    }, [sessionId, raw, model]);
    const row = level?.sessionId === sessionId && level?.raw === raw ? level.current : null;
    const badge = model.badge?.text;
    const label = typeof badge === 'string' ? badge : badge && resolveText?.(badge);
    const health = row?.health;
    const detail = row ? `${row.group} · ${row.ratio}x${health ? ` · ${health.symbol} ${health.detail}` : ''}` : label;
    const tag = detail && h('span', { style: { fontSize: '.9em', whiteSpace: 'nowrap' }, title: detail }, detail);
    const name = row ? row.model : model.name;
    return h('span', { style: { display: 'inline-flex', gap: 5, alignItems: 'center', maxWidth: '100%' } },
      placement === 'trigger' && tag, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, name), placement !== 'trigger' && tag);
  };
}

export function registerRouteControls(slots, models, RouteControls, ModelLabel, resolveText) {
  const name = 'conversation.input.model.options';
  const pane = 'conversation.input.model.pane';
  const inject = session => ({ directory: models.directoryFor(session) });
  const label = 'conversation.input.model.label';
  // Avoid overriding other label providers on DSH 0.3. DSH 0.4 keeps sole
  // ownership of the trigger and teamIcon. A lower-priority label can coexist.
  if (ModelLabel) slots.inject(label, () => {
    if (!slots.spec?.('conversation.input.model.teamIcon')) return () => {};
    return slots.register({ name: label, priority: 40, locale: NS, inject: () => ({ resolveText }) }, ModelLabel);
  });
  slots.inject(name, () => slots.register({ name, id: NS, locale: NS, inject }, RouteControls));
  for (const field of routeFields) slots.inject(pane, () => slots.register({
    name: pane, key: routeKey(field), locale: NS, inject: session => ({ ...inject(session), field }),
  }, RouteControls));
}
