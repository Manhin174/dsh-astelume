import { credentialKey } from '@deepseek-ai/dsh-credentials';
import * as llm from '@deepseek-ai/dsh-llm';
import { BASE_URL, ENV_API_KEY, PROVIDER, OWNER } from './src/contract.js';
import { registerDshGo } from './src/dsh-go/register.js';
import { Vault } from './src/vault.js';
import { SiteApi } from './src/http.js';
import { DeviceFlow } from './src/device.js';
import { AstelumeState } from './src/state.js';
import { adapterClass } from './src/provider.js';
import { actions, hasNativeWebAuth, registerRoutes } from './src/host.js';
import { ImageService } from './src/media.js';
import { registerTools } from './src/tools.js';

export const inject = ['llm', 'credentials', 'tools', 'attachments'];

const providerEntry = error => ({
  provider: PROVIDER, displayName: 'Astelume', settingsNs: OWNER, settingsPath: [],
  defaultBaseURL: BASE_URL, declared: false, nativeAuth: { env: [ENV_API_KEY], oauth: true },
  ...(error ? { error } : {}),
});

export function apply(ctx) {
  const credentials = ctx.get('credentials');
  if (typeof credentials?.modifyRecord !== 'function') throw new Error('Astelume requires credentials record APIs');
  const recordKey = credentialKey(OWNER, 'device');
  const vault = new Vault(credentials, recordKey, Date.now, () => process.env[ENV_API_KEY]);

  const controller = new AbortController();
  const fiber = ctx.fiber;
  const lifetime = fiber?.signal ? AbortSignal.any([fiber.signal, controller.signal]) : controller.signal;
  // Cordis 4.3 binds task to Fiber. Some hosts expose the context alias.
  // A strict context rejects direct reads of undeclared optional services.
  const runTask = async work => {
    lifetime.throwIfAborted();
    if (typeof fiber?.task === 'function') return fiber.task(work);
    if ('task' in ctx && typeof ctx.task === 'function') return ctx.task(work);
    return work();
  };
  const api = new SiteApi(vault, (url, init) => fetch(url, {
    ...init, signal: init.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime,
  }));
  let registration, updateTools, diagnostic, connectionIdentity, previousModels;
  let syncGeneration = 0;
  // Configuration surfaces can repair a dormant provider before sign-in.
  const directory = ctx.llm.registerConfigurableProviders?.([providerEntry()]);
  const setDiagnostic = error => {
    if (diagnostic === error || lifetime.aborted) return;
    diagnostic = error;
    directory?.replace?.([providerEntry(error)]);
  };
  const refreshDirectory = () => {
    if (lifetime.aborted) return;
    const view = state.view();
    const enabled = [view.image_tool, view.video_tool, view.audio_tool].some(tool => tool?.available);
    updateTools?.(enabled ? view : false);
    if (!registration) return;
    const failure = view.errors.config ?? view.errors.catalog ?? view.errors.routing;
    setDiagnostic(failure ? 'Astelume model discovery failed. Check connection and permissions in Settings.' : undefined);
    // Only model metadata should trigger a new model read. Rolling account
    // numbers and media quote expiry must not create an event/refresh loop.
    const models = JSON.stringify([adapter.compact, view.catalog, view.config?.config.enabled_models, view.config?.config.selection, failure]);
    if (models === previousModels) return;
    previousModels = models;
    if (typeof ctx.emit === 'function' && (fiber?.signal || 'task' in ctx)) {
      try { ctx.emit('llm/models-updated', PROVIDER); } catch { /* Observer failure cannot veto a durable save. */ }
    } else registration.replace?.([PROVIDER]);
  };
  const state = new AstelumeState(api, vault, refreshDirectory);
  const Adapter = adapterClass(llm);
  const adapter = new Adapter(state, vault, fetch, ctx.attachments, {
    signal: lifetime,
    resolveFilePath(ref) {
      try {
        const hostPath = ctx.attachments.fileHostPath?.(ref);
        if (hostPath === undefined) return;
        return ctx.get('fs')?.processPathFromHostPath?.(hostPath);
      } catch { /* No execution-world path for this attachment. */ }
    },
  });
  const sync = async () => {
    const generation = ++syncGeneration;
    let identity;
    try { identity = await vault.connectionIdentity(); }
    catch {
      if (generation === syncGeneration) setDiagnostic('Astelume credentials are unavailable. Check Settings.');
    }
    if (lifetime.aborted || generation !== syncGeneration) return false;
    const changed = connectionIdentity !== identity;
    if (changed) {
      state.clear(); connectionIdentity = identity; previousModels = undefined; updateTools?.(false);
    }
    if (changed && identity !== undefined) setDiagnostic(undefined);
    if (identity && !registration) registration = ctx.llm.registerAdapter([PROVIDER], adapter);
    if (!identity && registration) { registration(); registration = undefined; }
    return changed;
  };
  const device = new DeviceFlow(api, vault, async () => { await sync(); await state.refresh(lifetime); },
    Date.now, { signal: lifetime, runTask });
  const images = new ImageService({ transport: api.imageTransport(), vault, attachments: ctx.attachments,
    admit: (signal, options) => state.imageAdmission(signal, options) });
  const operations = actions({ api, vault, device, state, images, onConnection: sync, lifetime, adapter });
  updateTools = registerTools(ctx, operations);
  registerDshGo(ctx, operations);
  ctx.on('credentials/record-updated', key => {
    if (key !== recordKey || lifetime.aborted) return;
    void runTask(async () => { if (await sync()) await state.refresh(lifetime); }).catch(() => {});
  });
  ctx.inject(['webServer'], routeCtx => {
    adapter.compact = hasNativeWebAuth(routeCtx.get('webServer'));
    registerRoutes(routeCtx, operations);
    refreshDirectory();
  });
  ctx.effect(() => {
    const refresh = () => runTask(() => state.refresh(lifetime)).catch(() => {});
    const interval = setInterval(refresh, 60_000);
    interval.unref?.();
    lifetime.addEventListener('abort', () => clearInterval(interval), { once: true });
    return () => {
      controller.abort(); clearInterval(interval); device.dispose();
      directory?.(); registration?.(); state.clear();
    };
  }, 'dsh-astelume lifetime');
  void runTask(async () => {
    await sync();
    if (!lifetime.aborted) await state.refresh(lifetime);
  }).catch(() => {});
}
