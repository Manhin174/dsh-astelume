import { NS, parseAstelumeRouteId, request } from './api.js';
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
  return field === 'group' ? `${row.group} · ${row.ratio}x · ${row.protocol}` : row.protocol;
}

async function readRouteLevel(session, raw, signal) {
  const legacy = parseAstelumeRouteId(raw);
  const model = legacy?.model ?? raw;
  const status = await request('status', 'GET', undefined, signal);
  const rows = routeRows(status, model);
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
        if (!active.signal.aborted) { setLevel({ ...level, current: row }); dismiss?.(); }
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

    return h(React.Fragment, null, Menu ? null : h('style', null, pickerCss), routeFields.map(kind => {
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

export function registerRouteControls(slots, models, RouteControls) {
  const name = 'conversation.input.model.options';
  const pane = 'conversation.input.model.pane';
  const inject = session => ({ directory: models.directoryFor(session) });
  slots.inject(name, () => slots.register({ name, id: NS, locale: NS, inject }, RouteControls));
  for (const field of routeFields) slots.inject(pane, () => slots.register({
    name: pane, key: routeKey(field), locale: NS, inject: session => ({ ...inject(session), field }),
  }, RouteControls));
}
