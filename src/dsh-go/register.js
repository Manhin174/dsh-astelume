import { accountPanel } from './account-panel.js';
import { modelsPanel } from './models-panel.js';

// DSH Go views are synchronous JSON, not a place to await a site request. Keep
// the feed, view and tap handlers on the same per-conversation snapshot.
function mount(service, id, panel) {
  const scopes = new Map();
  function stateFor({ sessionId } = {}) {
    if (scopes.has(sessionId)) return scopes.get(sessionId);
    const state = { session: sessionId, ...panel.initial(), sinks: new Set(), generation: 0 };
    scopes.set(sessionId, state);
    state.live = () => scopes.get(sessionId) === state;
    state.dispose = () => {
      clearTimeout(state.redraw); clearTimeout(state.poll); clearTimeout(state.expire);
      state.sinks.clear(); scopes.delete(sessionId);
    };
    state.idle = () => {
      clearTimeout(state.poll); clearTimeout(state.redraw);
      // A structural refresh can briefly leave a view with no subscribers.
      state.expire = setTimeout(state.dispose, 60_000); state.expire.unref?.();
    };
    state.idle();
    state.publish = () => {
      if (!state.live() || !state.sinks.size) return;
      const data = panel.snapshot(state);
      for (const emit of state.sinks) emit(data);
      // Push bindings first. An inline refresh effect invalidates the tap that
      // caused it; the first view may also precede the App's subscription.
      clearTimeout(state.redraw);
      if (JSON.stringify(panel.view(state)) !== state.rendered) {
        state.redraw = setTimeout(() => service.refresh(id, sessionId ? { sessionId } : undefined),
          state.firstRead ? 1200 : 250);
        state.redraw.unref?.();
      }
      clearTimeout(state.poll);
      state.poll = setTimeout(state.read, state.pending ? 2000 : 30_000); state.poll.unref?.();
    };
    state.read = async () => {
      if (state.busy || state.reading) return;
      state.reading = true;
      const generation = state.generation;
      try {
        const patch = await panel.read(state);
        if (generation === state.generation) Object.assign(state, patch, { readError: false });
      } catch {
        if (generation === state.generation) state.readError = true;
      } finally {
        state.reading = false;
        if (generation === state.generation) state.publish();
        state.firstRead = false;
      }
    };
    state.firstRead = true;
    return state;
  }
  function tap(handler, scope, event) {
    const state = stateFor(scope);
    if (state.busy) return [{ type: 'toast', text: '正在处理，请稍候' }];
    ++state.generation;
    state.error = null; state.notice = null;
    try {
      const result = handler(state, event);
      if (!result?.then) { state.publish(); return result ?? []; }
      // Never return operation results or thrown site errors to the bridge.
      state.busy = true;
      result.catch(() => { state.error = panel.failure; }).finally(() => {
        state.busy = false; state.publish();
      });
    } catch { state.error = panel.failure; }
    state.publish();
    return [];
  }
  const unregister = service.panel(id, {
    view(scope) {
      const state = stateFor(scope);
      const tree = panel.view(state);
      state.rendered = JSON.stringify(tree);
      return tree;
    },
    data(scope, emit) {
      const state = stateFor(scope);
      clearTimeout(state.expire);
      state.sinks.add(emit); emit(panel.snapshot(state));
      void state.read();
      return () => {
        if (state.sinks.delete(emit) && !state.sinks.size) state.idle();
      };
    },
    actions: Object.fromEntries(Object.entries(panel.actions).map(([name, fn]) =>
      [name, (scope, event) => tap(fn, scope, event)])),
  });
  return () => {
    for (const state of scopes.values()) state.dispose();
    unregister?.();
  };
}

export function registerDshGo(ctx, operations) {
  ctx.inject(['dshGo'], go => {
    const service = go.dshGo;
    if (typeof service?.panel !== 'function' || typeof service.refresh !== 'function') return;
    let controller;
    const host = typeof go.inject === 'function' ? go : ctx;
    host.inject(['sessionController'], session => {
      controller = session.sessionController;
      session.effect?.(() => () => { if (controller === session.sessionController) controller = undefined; });
    });
    const register = () => {
      const account = mount(service, 'account', accountPanel(operations));
      const models = mount(service, 'models', modelsPanel(operations, () => controller));
      return () => { models(); account(); };
    };
    if (typeof go.effect === 'function') go.effect(register);
    else return register();
  });
}
