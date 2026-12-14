import { NS, parseAstelumeRouteId, request } from './api.js';
import { createRouteControls, routeChoices, routeRows } from './group-level.js';

function validSharedPicker(candidate) {
  return candidate != null && typeof candidate.ModelSelect === 'function' &&
    typeof candidate.ExtraMenu === 'function' && typeof candidate.config?.composer === 'function';
}

export function resolveSharedPickerSync(req) {
  if (typeof req !== 'function') return undefined;
  try {
    const loaded = req('dsh-unified-model');
    const candidate = validSharedPicker(loaded) ? loaded : loaded?.default;
    return validSharedPicker(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export async function loadSharedPicker(req) {
  const sync = resolveSharedPickerSync(req);
  if (sync) return sync;
  if (typeof req?.async !== 'function') return undefined;
  try {
    const loaded = await req.async('dsh-unified-model');
    const candidate = validSharedPicker(loaded) ? loaded : loaded?.default;
    return validSharedPicker(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function attachAstelumeGroups(groups, status) {
  return (groups ?? []).map(group => {
    if (group.id !== 'astelume') return group;
    const models = (group.models ?? []).map(entry => {
      const legacy = parseAstelumeRouteId(entry.id);
      const model = legacy?.model ?? entry.id;
      const rows = status ? routeRows(status, model) : [];
      if (!rows.length) return entry;
      const byGroup = new Map();
      for (const row of rows) {
        if (!byGroup.has(row.group)) byGroup.set(row.group, { group: row.group, ratio: `${row.ratio}x` });
      }
      return { ...entry, groups: [...byGroup.values()] };
    });
    return { ...group, models };
  });
}

export function createUnifiedPicker(React) {
  const h = React.createElement;
  const RouteControls = createRouteControls(React);
  return function AstelumeUnifiedPicker({ sessionId, directory, locked, shared, t, reportFailure }) {
    const { ModelSelect, ExtraMenu } = shared;
    const store = directory.store;
    const state = React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot());
    const current = state?.current ?? state?.selection ?? null;
    const raw = current?.provider === 'astelume' ? current.model : null;
    const legacy = raw ? parseAstelumeRouteId(raw) : null;
    const activeModel = legacy?.model ?? raw;
    const [status, setStatus] = React.useState(null);
    const [activeGroup, setActiveGroup] = React.useState(null);
    const [error, setError] = React.useState(null);
    const [revision, reload] = React.useState(0);

    React.useEffect(() => {
      const controller = new AbortController();
      setError(null);
      request('status', 'GET', undefined, controller.signal).then(next => {
        if (!controller.signal.aborted) setStatus(next);
      }).catch(() => { if (!controller.signal.aborted) setError('NETWORK_UNAVAILABLE'); });
      return () => controller.abort();
    }, [revision, state?.groups]);

    React.useEffect(() => {
      setActiveGroup(legacy?.group ?? null);
      if (!activeModel || !sessionId || legacy) return;
      const controller = new AbortController();
      request(`session-route?session=${encodeURIComponent(sessionId)}&model=${encodeURIComponent(activeModel)}`, 'GET', undefined, controller.signal)
        .then(saved => { if (!controller.signal.aborted) setActiveGroup(saved?.group ?? null); })
        .catch(() => { if (!controller.signal.aborted) setActiveGroup(null); });
      return () => controller.abort();
    }, [sessionId, activeModel, legacy?.group, revision]);

    const catalog = React.useMemo(() => ({
      groups: attachAstelumeGroups(state?.groups, status),
      failures: state?.failures,
    }), [state?.groups, state?.failures, status]);

    const onChange = async next => {
      if (!next || next.provider !== 'astelume' || !next.group || !sessionId || !status) return true;
      const parsed = parseAstelumeRouteId(next.model);
      const model = parsed?.model ?? next.model;
      const rows = routeRows(status, model);
      const choices = routeChoices(rows, { model, group: next.group, protocol: parsed?.protocol }, 'group');
      const target = choices.find(row => row.group === next.group) ?? rows.find(row => row.group === next.group);
      if (!target) return false;
      const saved = await request('session-route', 'PUT', {
        session: sessionId, model: target.model, group: target.group, protocol: target.protocol,
      });
      if (!saved || saved.group !== target.group) return false;
      setActiveGroup(target.group);
      return true;
    };

    return h(ModelSelect, {
      session: sessionId,
      catalog,
      value: current && activeGroup ? { ...current, group: activeGroup } : current,
      showGroup: !activeModel || Boolean(activeGroup),
      disabled: Boolean(locked || state?.pending),
      error: error ? t('requestFailed') : null,
      onReload: () => reload(n => n + 1),
      onChange,
      extra: activeModel ? [
        h(RouteControls, {
          key: `${sessionId}:${activeModel}`,
          sessionId,
          directory,
          locked: Boolean(locked || state?.pending),
          t,
          reportFailure,
          Menu: ExtraMenu,
        }),
      ] : [],
    });
  };
}

export function registerUnifiedPicker(slots, models, shared, UnifiedPicker) {
  return slots.inject('conversation.input.model', () => {
    const release = slots.register({
      name: 'conversation.input.model',
      priority: -100,
      locale: NS,
      inject: sessionId => ({ directory: models.directoryFor(sessionId), shared }),
    }, UnifiedPicker);
    shared.config.composer({ enable: false });
    return () => {
      release();
      shared.config.composer({ enable: true });
    };
  });
}
