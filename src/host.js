import { spawn } from 'node:child_process';
import { BASE_URL, PREFIX, PluginError, object, safeSiteLink } from './contract.js';

export function openSite(address) {
  if (safeSiteLink(address, null) !== address) throw new PluginError('INVALID_SITE_LINK');
  const command = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
    : process.platform === 'darwin' ? ['open'] : ['xdg-open'];
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], [...command.slice(1), address], { shell: false, detached: true, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new PluginError('BROWSER_OPEN_FAILED', 503)));
    child.once('spawn', () => { child.unref(); resolve({ opened: true }); });
  });
}
export function actions({ api, vault, device, state, onConnection, lifetime }) {
  const status = async () => ({ connected: await vault.configured(), pending: device.view(), failure: device.failure, ...state.view() });
  return {
    status,
    refresh: async () => { await state.refresh(lifetime); return status(); },
    start: async () => {
      if (await vault.configured()) throw new PluginError('ALREADY_CONNECTED', 409);
      await device.start(); return status();
    },
    cancel: async () => { device.cancel(); return status(); },
    open: async () => {
      const p = device.view(); if (!p) throw new PluginError('NO_PENDING_AUTHORIZATION', 409);
      return openSite(p.verification_uri);
    },
    recharge: async () => openSite(state.account?.recharge_url ?? `${BASE_URL}/wallet`),
    invitations: async () => openSite(state.account?.invite_url ?? `${BASE_URL}/wallet`),
    site: async () => openSite(BASE_URL),
    forget: async () => {
      device.cancel();
      const revoke = await vault.forget(api);
      state.clear(); await onConnection();
      return { ...(await status()), ...revoke };
    },
    config: async body => state.saveConfig(body.version, body.config, lifetime),
    routingProposal: async body => state.routingProposal(body),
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
export function registerRoutes(ctx, operations) {
  const server = ctx.get('webServer'); const connection = ctx.get('connection');
  const routes = { status: ['GET', 'status'], refresh: ['POST', 'refresh'], start: ['POST', 'start'], cancel: ['POST', 'cancel'],
    open: ['POST', 'open'], recharge: ['POST', 'recharge'], invitations: ['POST', 'invitations'], site: ['POST', 'site'], forget: ['POST', 'forget'],
    config: ['PUT', 'config'], 'routing-proposal': ['POST', 'routingProposal'] };
  for (const [path, [method, action]] of Object.entries(routes)) ctx.effect(() => server.register({
    kind: 'exact', path: `${PREFIX}/${path}`,
    handler: async (req, res) => {
      try {
        // Same DSH browser admission seam used by the inspected package; absence denies.
        if (typeof connection?.requestRejection !== 'function') throw new PluginError('HOST_AUTH_UNAVAILABLE', 503);
        const rejected = connection.requestRejection(req);
        if (rejected !== undefined) throw new PluginError('HOST_ACCESS_DENIED', rejected);
        const origin = server.getOrigin();
        if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) throw new PluginError('ORIGIN_REJECTED', 403);
        if (req.method !== method) { res.setHeader('allow', method); throw new PluginError('METHOD_NOT_ALLOWED', 405); }
        if (method !== 'GET' && req.headers['x-astelume-action'] !== '1') throw new PluginError('ACTION_HEADER_REQUIRED', 403);
        const body = method === 'GET' ? {} : await readBody(req);
        sendJson(res, 200, await operations[action](body));
      } catch (error) {
        sendJson(res, error instanceof PluginError ? error.status : 500, { error: error instanceof PluginError ? error.code : 'HOST_OPERATION_FAILED' });
      }
    },
  }), `dsh-astelume ${method} ${path}`);
}
