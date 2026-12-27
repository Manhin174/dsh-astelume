import { NS, parseAstelumeRouteId, request, routeHealth } from './api.js';
import { watchPickerStatus } from './surface.js';
import { createRouteControls, publishRoute, routeChoices, routeRows, subscribeRoute } from './group-level.js';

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

// DSH exports ModelDirectory but keeps modelSelectable internal.
export function modelSelectable(address) {
  return address === undefined || address?.mode === 'continuable';
}

// Unified 0.9.2 keys a variant by provider, model ID AND billingGroup.group.
// Keep the host model ID intact. Different protocols for a compact ID live in
// our extra menu instead of becoming duplicate keys in the shared group list.
export function attachAstelumeGroups(groups, status) {
  return (groups ?? []).map(provider => {
    if (provider.id !== 'astelume' || !status) return provider;
    const enabled = status.config?.config?.enabled_models;
    const allowed = enabled === null ? null : new Set(enabled ?? []);
    const byModel = new Map();
    if (status.connected && !status.errors?.config && !status.errors?.routing && !status.errors?.catalog) {
      for (const row of status.catalog ?? []) {
        if (allowed && !allowed.has(row.model) || !row.group || !row.protocol || !row.id ||
            !Number.isFinite(row.ratio) || row.ratio < 0) continue;
        if (!byModel.has(row.model)) byModel.set(row.model, new Map());
        const choices = byModel.get(row.model);
        if (!choices.has(row.group)) choices.set(row.group, row);
      }
    }
    const models = (provider.models ?? []).flatMap(entry => {
      const legacy = parseAstelumeRouteId(entry.id);
      const model = legacy?.model ?? entry.id;
      const choices = byModel.get(model);
      if (!choices) return [];
      const rows = legacy ? [choices.get(legacy.group)].filter(Boolean) : [...choices.values()];
      return rows.map(row => {
        const health = routeHealth(status, model, row.group);
        const details = [legacy?.protocol, health && `${health.symbol} ${health.detail}`].filter(Boolean).join(' · ');
        const ratio = `${row.ratio}x`;
        return { ...entry, name: model, billingGroup: { group: row.group, ratio },
          description: [entry.description, row.group, ratio, details].filter(Boolean).join(' · '),
          // The shared picker renders the ratio capsule itself, including 0x.
          badge: details ? {
            text: details,
            tone: health?.status === 'green' ? 'success' : health ? 'warning' : 'neutral',
          } : undefined };
      });
    });
    return { ...provider, models };
  });
}

const subscribeNothing = () => () => {};
const noProjection = () => undefined;

// Read the DSH-owned Team pane's injected actions. This retains its confirmation
// modal, default-setting persistence and remote permission checks. The shared
// picker can also be used on hosts that expose a Team action without that pane.
function teamBridge(scope, slots) {
  const key = 'conversation.input.model.pane';
  const listeners = new Set();
  let remote;
  if (slots.spec?.('conversation.input.model.teamIcon')) {
    scope.inject?.(['remote', 'remote:agentTeams'], host => {
      const service = host.remote?.agentTeams;
      if (typeof service?.setEnabled !== 'function') return;
      remote = service;
      for (const notify of listeners) notify();
      host.effect?.(() => () => {
        if (remote === service) remote = undefined;
        for (const notify of listeners) notify();
      });
    });
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      const off = slots.subscribe?.(key, listener);
      return () => { listeners.delete(listener); off?.(); };
    },
    getSnapshot() {
      const entries = slots.entriesOfSlot?.(key) ?? slots.entries?.(key) ?? [];
      return entries.find(entry => entry.options?.key === 'agent-team' && typeof entry.inject === 'function') ?? remote;
    },
  };
}

function useTeam(React, props, disabled) {
  const { sessionId, rootSession, teamSource, showTeam, team, t, useProjection = noProjection,
    useSession = noProjection, useSessions = noProjection } = props;
  const addressed = useSession(snapshot => snapshot.subagent != null);
  const listed = useSessions(snapshot => snapshot.byId[sessionId]?.origin === 'subagent');
  const mode = useProjection('agentTeam');
  const selection = useProjection('modelSelection');
  const source = React.useSyncExternalStore(teamSource?.subscribe ?? subscribeNothing, teamSource?.getSnapshot ?? noProjection);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState(null);
  const active = React.useRef(null);
  React.useEffect(() => {
    active.current = { saving: false, sessionId };
    setError(null);
    setPending(false);
    return () => { active.current = null; };
  }, [sessionId, source]);

  if (showTeam === false || rootSession === false || addressed || listed) return undefined;
  if (typeof team?.enabled === 'boolean' && typeof team.onToggle === 'function') return team;
  if (typeof mode?.enabled !== 'boolean' || !source) return undefined;
  const pane = source.inject?.(sessionId);
  const canWrite = typeof pane?.selectTeamMode === 'function' || typeof source.setEnabled === 'function';
  const blocked = disabled || pending || !canWrite || selection === undefined;
  return {
    enabled: mode.enabled, disabled: blocked, error,
    onToggle(enabled) {
      const current = active.current;
      if (!current || current.sessionId !== sessionId || blocked || current.saving || typeof enabled !== 'boolean' || enabled === mode.enabled ||
          teamSource.getSnapshot() !== source) return;
      setError(null);
      if (!enabled && selection?.lastUsed != null) {
        if (pane?.requestDisableConfirmation) { pane.requestDisableConfirmation(); return true; }
        if (!globalThis.confirm?.(t('teamDisableConfirm'))) return;
      }
      current.saving = true;
      setPending(true);
      const submit = async () => {
        if (pane?.selectTeamMode) {
          const warning = await pane.selectTeamMode(enabled);
          if (warning && current === active.current) setError(t('teamDefaultFailed'));
        } else if (!(await source.setEnabled(sessionId, enabled))?.ok) throw new Error('TEAM_SAVE_FAILED');
      };
      submit().catch(() => { if (current === active.current) setError(t('requestFailed')); })
        .finally(() => {
          current.saving = false;
          if (current === active.current) setPending(false);
        });
    },
  };
}

export function createUnifiedPicker(React) {
  const h = React.createElement;
  const RouteControls = createRouteControls(React);
  return function AstelumeUnifiedPicker(props) {
    const { sessionId, directory, locked, available = true, shared, t, reportFailure } = props;
    const { ModelSelect, ExtraMenu } = shared;
    const store = directory.store;
    const state = React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot());
    const current = state?.current ?? state?.selection ?? null;
    const raw = current?.provider === 'astelume' ? current.model : null;
    const legacy = raw ? parseAstelumeRouteId(raw) : null;
    const activeModel = legacy?.model ?? raw;
    const [status, setStatus] = React.useState(null);
    const [saved, setSaved] = React.useState(null);
    const [error, setError] = React.useState(false);
    const [revision, reload] = React.useState(0);
    const [pending, setPending] = React.useState(null);
    const lifetime = React.useRef(null);
    const disabled = Boolean(!available || locked || state?.pending || pending);
    const team = useTeam(React, props, disabled);
    const preferences = shared.useUnifiedModelPreferences?.() ?? shared.getPreferences?.();
    // SessionModelSelect in 0.9.2 overwrites the team prop. In controlled mode
    // let the same ModelDirectory as /model own selection. Older hosts without
    // a Team projection can continue using the shared session wrapper.
    const controlled = Boolean(team || props.nativeTeam);
    const activeGroup = legacy?.group ?? (saved?.session === sessionId && saved.model === activeModel ? saved.group : undefined);

    React.useEffect(() => {
      if (!available || !sessionId) return;
      const controller = new AbortController();
      lifetime.current = { signal: controller.signal, saving: false, sessionId, store };
      setPending(null);
      return () => { controller.abort(); lifetime.current = null; };
    }, [sessionId, store, available]);

    React.useEffect(() => {
      if (!available || !controlled || !directory.load) return;
      let disposed = false;
      if (revision || ['idle', 'loading'].includes(store.getSnapshot().status)) {
        directory.load().catch(() => { if (!disposed) setError(true); });
      }
      return () => { disposed = true; };
    }, [available, controlled, directory, revision]);

    React.useEffect(() => {
      if (!available) return;
      const controller = new AbortController();
      setError(false);
      let updated = false;
      const unwatch = watchPickerStatus(next => { updated = true; setStatus(next); });
      request('status', 'GET', undefined, controller.signal).then(next => {
        if (!controller.signal.aborted && !updated) setStatus(next);
      }).catch(() => { if (!controller.signal.aborted && !updated) setError(true); });
      return () => { controller.abort(); unwatch(); };
    }, [revision, state?.groups, available]);

    React.useEffect(() => {
      if (!available || !activeModel || !sessionId || legacy) return;
      const controller = new AbortController();
      let updated = false;
      setSaved(null);
      const off = subscribeRoute((session, row) => {
        if (session !== sessionId || row.model !== activeModel) return;
        updated = true; setSaved({ ...row, session });
      });
      request(`session-route?session=${encodeURIComponent(sessionId)}&model=${encodeURIComponent(activeModel)}`, 'GET', undefined, controller.signal)
        .then(row => { if (!updated && !controller.signal.aborted && row?.model === activeModel) setSaved({ ...row, session: sessionId }); })
        .catch(() => { if (!updated && !controller.signal.aborted) setError(true); });
      return () => { controller.abort(); off(); };
    }, [sessionId, activeModel, legacy?.group, revision, available]);

    const catalog = React.useMemo(() => ({
      groups: attachAstelumeGroups(state?.groups, status), failures: state?.failures ?? [],
    }), [state?.groups, state?.failures, status]);
    if (!available) return null;

    const onChange = async next => {
      const active = lifetime.current;
      if (!active || active.sessionId !== sessionId || active.store !== store || active.saving || disabled || !next || active.signal.aborted) return false;
      active.saving = true;
      setError(false); setPending(next);
      try {
        const { provider, model: id, group, reasoningEffort } = next;
        const groupOnly = group !== undefined && current?.provider === provider && current.model === id;
        if (provider === 'astelume' && group !== undefined) {
          if (!status) return false;
          const parsed = parseAstelumeRouteId(id);
          if (parsed && group !== parsed.group) return false;
          const model = parsed?.model ?? id;
          const rows = routeRows(status, model);
          const protocol = parsed?.protocol ?? (saved?.model === model && saved.session === sessionId ? saved.protocol : undefined);
          const row = routeChoices(rows, { protocol }, 'group').find(r => r.group === group);
          if (!row || parsed && row.protocol !== parsed.protocol) return false;
          const choice = await request('session-route', 'PUT', { session: sessionId, model, group, protocol: row.protocol }, active.signal);
          if (active.signal.aborted || choice?.model !== model || choice.group !== group || choice.protocol !== row.protocol) return false;
          publishRoute(sessionId, { ...row, health: routeHealth(status, model, group) });
        }
        if (controlled && !groupOnly) {
          const target = { provider, model: id, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
          if (active.signal.aborted || !(await directory.select(target))?.ok) throw new Error('SELECTION_FAILED');
        }
        return !active.signal.aborted;
      } catch {
        if (!active.signal.aborted) setError(true);
        return false;
      } finally {
        active.saving = false;
        if (!active.signal.aborted) setPending(null);
      }
    };

    return h(ModelSelect, {
      ...(controlled ? { triggerVariant: 'composer' } : { session: sessionId }),
      catalog,
      value: current && activeGroup ? { ...current, group: activeGroup } : current,
      showGroup: true,
      ...(team ? { showTeam: true, team } : props.showTeam === false ? { showTeam: false } : {}),
      reasoningSlider: props.reasoningSlider ?? preferences?.slider ?? true,
      disabled, loading: state?.status === 'loading', pending: pending ?? state?.pending,
      error: error || state?.error ? t('requestFailed') : null,
      onReload: () => reload(n => n + 1),
      onChange,
      extra: activeModel ? [
        h(RouteControls, { key: `${sessionId}:${activeModel}:${activeGroup ?? ''}`, sessionId, directory,
          locked: disabled, t, reportFailure, Menu: ExtraMenu }),
      ] : [],
    });
  };
}

export function registerUnifiedPicker(slots, models, shared, UnifiedPicker, scope = {}) {
  const teamSource = teamBridge(scope, slots);
  return slots.inject('conversation.input.model', () => {
    const release = slots.register({
      name: 'conversation.input.model',
      priority: -100,
      locale: NS,
      inject: sessionId => {
        const address = scope.sessions?.subagentAddress(sessionId);
        return { directory: models.directoryFor(sessionId), shared, available: modelSelectable(address),
          rootSession: address === undefined, teamSource, nativeTeam: Boolean(slots.spec?.('conversation.input.model.teamIcon')) };
      },
    }, UnifiedPicker);
    shared.config.composer({ enable: false });
    return () => {
      release();
      shared.config.composer({ enable: true });
    };
  });
}
