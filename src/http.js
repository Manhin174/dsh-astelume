import { BASE_URL, PATHS, PluginError, unwrap } from './contract.js';

export async function jsonResponse(response, limit = 2 * 1024 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) throw new PluginError('EMPTY_RESPONSE', 502);
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new PluginError('RESPONSE_TOO_LARGE', 502);
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new PluginError('INVALID_JSON_RESPONSE', 502); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export class SiteApi {
  constructor(vault, fetcher = fetch) { this.vault = vault; this.fetcher = fetcher; }
  async request(path, { method = 'GET', body, auth = true, signal } = {}) {
    // All callers use fixed paths. Reject absolute addresses and redirect-based key leaks.
    if (!Object.values(PATHS).includes(path)) throw new PluginError('UNAPPROVED_ENDPOINT');
    const headers = { accept: 'application/json' };
    if (auth) headers.authorization = `Bearer ${await this.vault.key()}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await this.fetcher(BASE_URL + path, { method, headers, redirect: 'error', credentials: 'omit',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
    } catch {
      if (signal?.aborted) throw new PluginError('CANCELLED', 499);
      throw new PluginError('NETWORK_UNAVAILABLE', 503);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const code = response.status === 409 ? 'VERSION_CONFLICT' : response.status === 404 ? 'BACKEND_NOT_DEPLOYED'
        : response.status === 401 || response.status === 403 ? 'AUTH_REQUIRED' : response.status === 429 ? 'RATE_LIMIT' : 'UPSTREAM_FAILURE';
      throw new PluginError(code, response.status);
    }
    return jsonResponse(response);
  }
  async keyRequest(path, body, signal) { return unwrap(await this.request(path, { method: 'POST', body, auth: false, signal })); }
}
