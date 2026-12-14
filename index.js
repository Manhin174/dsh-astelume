import { credentialKey } from '@deepseek-ai/dsh-credentials';
import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm';
import { ENV_API_KEY, PROVIDER, OWNER } from './src/contract.js';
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
export function apply(ctx) {
  const credentials = ctx.get('credentials');
  if (typeof credentials?.modifyRecord !== 'function') throw new Error('Astelume requires credentials record APIs');
  const recordKey = credentialKey(OWNER, 'device');
  const vault = new Vault(credentials, recordKey, Date.now, () => process.env[ENV_API_KEY]);
  const api = new SiteApi(vault);
  const lifetime = new AbortController();
  let registration; let directory; let disposed = false; let syncGeneration = 0; let connectionIdentity;
  let updateImageTool;
  const refreshDirectory = () => {
    if (disposed) return;
    registration?.replace([PROVIDER]);
    updateImageTool?.(state.view().image_tool.available);
  };
  const state = new AstelumeState(api, vault, refreshDirectory);
  const Adapter = adapterClass({ LlmAdapter, LlmError, attributionHeaders });
  const adapter = new Adapter(state, vault, fetch, ctx.attachments);
  const sync = async () => {
    const generation = ++syncGeneration;
    const identity = await vault.connectionIdentity(); const connected = Boolean(identity);
    if (disposed || generation !== syncGeneration) return;
    if (connectionIdentity !== identity) { state.clear(); connectionIdentity = identity; updateImageTool?.(false); }
    if (connected && !registration) {
      registration = ctx.llm.registerAdapter([PROVIDER], adapter);
      directory = ctx.llm.registerConfigurableProviders([{ provider: PROVIDER, displayName: 'Astelume', settingsNs: OWNER,
        settingsPath: [], defaultBaseURL: 'https://astelume.cc.cd' }]);
    } else if (!connected) {
      directory?.(); registration?.(); directory = registration = undefined; state.clear();
    }
  };
  const device = new DeviceFlow(api, vault, async () => { await sync(); await state.refresh(lifetime.signal); });
  const images = new ImageService({ transport: api.imageTransport(), vault, attachments: ctx.attachments,
    admit: (signal, options) => state.imageAdmission(signal, options) });
  const operations = actions({ api, vault, device, state, images, onConnection: sync, lifetime: lifetime.signal, adapter });
  updateImageTool = registerTools(ctx, operations);
  registerDshGo(ctx, operations);
  ctx.on('credentials/record-updated', key => {
    if (key === recordKey) sync().catch(() => {});
  });
  ctx.inject(['webServer'], routeCtx => {
    adapter.compact = hasNativeWebAuth(routeCtx.get('webServer'));
    registerRoutes(routeCtx, operations);
    refreshDirectory();
  });
  // Only plugin-owned state is registered; existing providers and selections are untouched.
  ctx.effect(() => {
    const interval = setInterval(() => { state.refresh(lifetime.signal).catch(() => {}); }, 60000); interval.unref?.();
    return () => { disposed = true; lifetime.abort(); clearInterval(interval); device.dispose(); directory?.(); registration?.(); state.clear(); };
  }, 'dsh-astelume lifetime');
  sync().then(() => { if (!disposed) return state.refresh(lifetime.signal); }).catch(() => {});
}
