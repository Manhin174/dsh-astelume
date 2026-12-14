import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { BASE_URL, PREFIX, PluginError, object, preferences, safeSiteLink } from './contract.js';
import { readUsage } from './usage.js';

export function openSite(address, base = BASE_URL) {
  if (safeSiteLink(address, null, base) !== address) throw new PluginError('INVALID_SITE_LINK');
  const command = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
    : process.platform === 'darwin' ? ['open'] : ['xdg-open'];
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], [...command.slice(1), address], { shell: false, detached: true, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new PluginError('BROWSER_OPEN_FAILED', 503)));
    child.once('spawn', () => { child.unref(); resolve({ opened: true }); });
  });
}
export function actions({ api, vault, device, state, images, onConnection, lifetime, openBrowser = openSite, adapter }) {
  const status = async () => ({ connected: await vault.configured(), auth_mode: await vault.authMode(),
    base_url: await vault.baseUrl(), compact_catalog: Boolean(adapter?.compact), pending: device.view(), failure: device.failure,
    ...state.view(), image_attempts: await vault.imageAttempts() });
  const launch = async () => {
    const p = device.view();
    if (!p) throw new PluginError('NO_PENDING_AUTHORIZATION', 409);
    return openBrowser(p.verification_uri_complete, await vault.baseUrl());
  };
  const changeConnection = async operation => {
    if (device.starting || device.pending || device.polling) throw new PluginError('AUTHORIZATION_IN_PROGRESS', 409);
    invalidateReview();
    await operation();
    state.clear(); await onConnection(); await state.refresh(lifetime);
    return status();
  };
  const sessionChoice = async (body, save) => {
    const { catalog, config } = await state.refresh(lifetime);
    if (!config || (config.config.enabled_models !== null && !config.config.enabled_models.includes(body.model))) throw new PluginError('MODEL_NOT_WHITELISTED', 403);
    if (save) return state.sessionPrefs.save(catalog, body);
    const { model, group, protocol } = state.sessionPrefs.resolve(catalog, body.model, body.session, config.config.selection);
    return { model, group, protocol };
  };
  let imageReview = null;
  let reviewGeneration = 0;
  const invalidateReview = () => { imageReview = null; return ++reviewGeneration; };
  return {
    status,
    refresh: async (_body, signal) => { await state.refresh(signal ?? lifetime); return status(); },
    start: async body => {
      if (await vault.configured()) throw new PluginError('ALREADY_CONNECTED', 409);
      const pending = await device.start('DSH Astelume', body?.scopes);
      let browser_opened = false;
      if (body?.openBrowser !== false && pending) {
        try { browser_opened = (await launch())?.opened === true; } catch { /* Remote host: copy the verified link instead. */ }
      }
      return { ...await status(), browser_opened };
    },
    cancel: async () => { device.cancel(); return status(); },
    open: launch,
    recharge: async () => { const base = await vault.baseUrl(); return openBrowser(state.account?.recharge_url ?? `${base}/wallet`, base); },
    invitations: async () => { const base = await vault.baseUrl(); return openBrowser(state.account?.invite_url ?? `${base}/wallet`, base); },
    site: async () => { const base = await vault.baseUrl(); return openBrowser(`${base}/`, base); },
    usage: body => readUsage(api, vault, body?.range, lifetime),
    endpoint: body => changeConnection(() => vault.setEndpoint(body.base_url)),
    apiKey: body => changeConnection(() => vault.storeApiKey(body.api_key, body.base_url)),
    clearApiKey: () => changeConnection(() => vault.clearApiKey()),
    whitelist: async body => { await state.saveWhitelist(body, lifetime); return status(); },
    imageSettings: async body => { await state.refresh(lifetime); await state.saveImageSettings(body, lifetime); return status(); },
    sessionRoute: body => sessionChoice(body, false),
    saveSessionRoute: body => sessionChoice(body, true),
    forget: async () => {
      invalidateReview(); device.cancel();
      const revoke = await vault.forget(api);
      state.clear(); await onConnection();
      return { ...(await status()), ...revoke };
    },
    // Recovery confirmation stays user-only; it never calls the site API.
    localResetPrepare: async () => { invalidateReview(); return vault.prepareLocalReset(); },
    localResetCancel: async body => vault.cancelLocalReset(body),
    localResetConfirm: async body => {
      const reset = await vault.localReset(body, () => device.cancel());
      state.clear(); await onConnection();
      return { ...(await status()), ...reset };
    },
    config: async (body, signal) => {
      if (!object(body?.config)) throw new PluginError('INVALID_CONFIG');
      const effectiveSignal = signal ?? lifetime;
      const review = body.confirmation && imageReview?.confirmation === body.confirmation ? imageReview : null;
      const generation = review ? invalidateReview() : reviewGeneration;
      await state.refresh(effectiveSignal);
      state.requirePreferences();
      const expectedGrant = state.preferenceGrant;
      if (body.connection !== undefined && body.connection !== state.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
      if (body.confirmation !== undefined || (body.config.image_generation === true && !state.config.config.image_generation)) {
        if (!review || reviewGeneration !== generation) throw new PluginError('IMAGE_ENABLE_CONFIRMATION_REQUIRED', 409);
        const requested = preferences(body.config);
        if (!requested.image_generation) throw new PluginError('IMAGE_ENABLE_CONFIRMATION_REQUIRED', 409);
        state.verifyImageEnable(review, body.version, requested);
      }
      return state.saveConfig(body.version, body.config, effectiveSignal, expectedGrant, review);
    },
    toolConfig: async (body, signal) => {
      if (!object(body?.config)) throw new PluginError('INVALID_CONFIG');
      await state.refresh(signal ?? lifetime);
      state.requirePreferences();
      if (body.config.image_generation === true && state.config?.config.image_generation !== true) throw new PluginError('USER_IMAGE_ENABLE_REQUIRED', 403);
      return state.saveConfig(body.version, body.config, signal ?? lifetime);
    },
    imageEnablePrepare: async body => {
      const generation = invalidateReview();
      await state.refresh(lifetime);
      const snapshot = state.imageEnableSnapshot();
      await state.preferenceCredential(snapshot.identity);
      if (generation !== reviewGeneration) throw new PluginError('IMAGE_ENABLE_CONFIRMATION_REQUIRED', 409);
      if (body?.connection !== snapshot.connection) throw new PluginError('CONNECTION_CHANGED', 409);
      if (body.version !== snapshot.version) throw new PluginError('VERSION_CONFLICT', 409);
      const draft = preferences(body.config);
      if (draft.image_generation) throw new PluginError('IMAGE_ENABLE_PREFERENCES_UNSAVED', 409);
      const review = { ...snapshot, confirmation: randomBytes(24).toString('base64url'), expires_at: Math.min(Date.now() + 5 * 60 * 1000, snapshot.grantExpiry) };
      state.verifyImageEnable(review, body.version, draft);
      imageReview = review;
      return { confirmation: review.confirmation, expires_at: review.expires_at, version: review.version, connection: review.connection };
    },
    imageEnableCancel: async () => { invalidateReview(); return { cancelled: true }; },
    routingProposal: async body => state.routingProposal(body),
    routing: async (body, signal) => state.saveRouting(body, signal ?? lifetime),
    imageCatalog: async (_body, signal) => images.catalog(signal ?? lifetime),
    imageSubmit: async (body, signal) => images.submit(body, signal ?? lifetime),
    imageGet: async (body, signal) => images.get(body, signal ?? lifetime),
    imageAttempt: async (body, signal) => images.attempt(body, signal ?? lifetime),
  };
}
export function sendJson(res, status, value) {
  res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store'); res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(value));
}
async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new PluginError('JSON_REQUIRED', 415);
  const chunks = []; let bytes = 0;
  for await (const part of req) {
    bytes += part.length; if (bytes > 65536) throw new PluginError('REQUEST_TOO_LARGE', 413); chunks.push(part);
  }
  try { const result = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!object(result)) throw new Error(); return result; }
  catch { throw new PluginError('INVALID_JSON'); }
}
export function hasNativeWebAuth(server) {
  return typeof server?.authorize === 'function' && typeof server.authPolicy === 'function';
}
export function registerRoutes(ctx, operations) {
  const server = ctx.get('webServer'); const connection = ctx.get('connection');
  const routes = { status: ['GET', 'status'], refresh: ['POST', 'refresh'], start: ['POST', 'start'], cancel: ['POST', 'cancel'],
    open: ['POST', 'open'], recharge: ['POST', 'recharge'], invitations: ['POST', 'invitations'], site: ['POST', 'site'], forget: ['POST', 'forget'],
    'local-reset/prepare': ['POST', 'localResetPrepare'], 'local-reset/cancel': ['POST', 'localResetCancel'],
    'local-reset/confirm': ['POST', 'localResetConfirm'], config: ['PUT', 'config'], 'routing-proposal': ['POST', 'routingProposal'], routing: ['PUT', 'routing'],
    usage: ['GET', 'usage'], whitelist: ['PUT', 'whitelist'], endpoint: ['PUT', 'endpoint'],
    'image-settings': ['PUT', 'imageSettings'], 'api-key': ['PUT', 'apiKey', { DELETE: 'clearApiKey' }],
    'session-route': ['GET', 'sessionRoute', { PUT: 'saveSessionRoute' }],
    'image-enable/prepare': ['POST', 'imageEnablePrepare'], 'image-enable/cancel': ['POST', 'imageEnableCancel'] };
  const native = hasNativeWebAuth(server);
  for (const [path, [method, action, other = {}]] of Object.entries(routes)) ctx.effect(() => server.register({
    kind: 'exact', path: `${PREFIX}/${path}`, auth: 'required',
    handler: async (req, res) => {
      try {
        const legacy = typeof connection?.requestRejection === 'function';
        if (!legacy && !native) throw new PluginError('HOST_AUTH_UNAVAILABLE', 503);
        if (legacy) {
          const rejected = connection.requestRejection(req);
          if (rejected !== undefined) throw new PluginError('HOST_ACCESS_DENIED', rejected);
        }
        const origin = server.getOrigin?.();
        if (legacy && (!origin || req.headers.host !== new URL(origin).host)) throw new PluginError('ORIGIN_REJECTED', 403);
        if (origin && req.headers.origin && req.headers.origin !== origin) throw new PluginError('ORIGIN_REJECTED', 403);
        const selected = req.method === method ? action : Object.hasOwn(other, req.method) ? other[req.method] : null;
        if (!selected) { res.setHeader('allow', [method, ...Object.keys(other)].join(', ')); throw new PluginError('METHOD_NOT_ALLOWED', 405); }
        if (req.method !== 'GET' && req.headers['x-astelume-action'] !== '1') throw new PluginError('ACTION_HEADER_REQUIRED', 403);
        const body = req.method === 'GET' ? Object.fromEntries(new URL(req.url ?? '/', 'http://localhost').searchParams) : await readBody(req);
        sendJson(res, 200, await operations[selected](body));
      } catch (error) {
        sendJson(res, error instanceof PluginError ? error.status : 500, { error: error instanceof PluginError ? error.code : 'HOST_OPERATION_FAILED' });
      }
    },
  }), `dsh-astelume ${method} ${path}`);
}
