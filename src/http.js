import { BASE_URL, PATHS, PluginError, normalizeBaseUrl, unwrap } from './contract.js';

const EMPTY_TEXT_CATALOG_CODES = ['ASTELUME_PROTOCOL_UNSUPPORTED', 'ASTELUME_EMPTY_MODEL_PERMISSION'];
export const isEmptyTextCatalogError = error => error instanceof PluginError && error.status === 403 && EMPTY_TEXT_CATALOG_CODES.includes(error.code);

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
  async fetchResponse(path, { method = 'GET', body, auth = true, signal, extraHeaders = {}, expected, base, timeout = 20000 } = {}) {
    // Fixed endpoints plus narrowly constructed read-only media paths. No arbitrary
    // URL, native relay path, query, redirect, or caller-supplied Authorization.
    const mediaRead = /^\/api\/astelume\/dsh\/media\/(?:status\/[1-9][0-9]{0,15}|attempt\/[a-f0-9]{64}|download\/[1-9][0-9]{0,15}(?:\?artifact=[0-9])?)$/.test(path);
    const usage = /^\/api\/astelume\/dsh\/usage\?range=(day|week|month)$/.test(path);
    const ordinary = path === '/v1/models' || path === '/api/pricing';
    if (!Object.values(PATHS).includes(path) && !(method === 'GET' && (mediaRead || usage || ordinary))) throw new PluginError('UNAPPROVED_ENDPOINT');
    if (path === '/api/pricing' && auth) throw new PluginError('UNAPPROVED_ENDPOINT');
    if (auth && !expected && this.vault.record) {
      expected = await this.vault.record();
      if (!expected) throw new PluginError('NOT_CONNECTED', 401);
    }
    if (expected?.mode && !ordinary) throw new PluginError('DEVICE_REQUIRED', 403);
    const origin = normalizeBaseUrl(expected ? expected.base_url ?? BASE_URL : base ?? BASE_URL);
    const headers = { accept: 'application/json', ...extraHeaders };
    if (auth) headers.authorization = `Bearer ${expected ? await this.vault.boundKey(expected) : await this.vault.key()}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await this.fetcher(origin + path, { method, headers, redirect: 'error', credentials: 'omit',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) });
    } catch {
      if (signal?.aborted) throw new PluginError('CANCELLED', 499);
      throw new PluginError('NETWORK_UNAVAILABLE', 503);
    }
    if (!response.ok) {
      const status = response.status;
      let failure; try { failure = await jsonResponse(response, 65536); } catch { /* no raw error body is published */ }
      const nestedCode = failure?.error?.code;
      const noText = auth && path === PATHS.catalog && method === 'GET' && status === 403 && EMPTY_TEXT_CATALOG_CODES.includes(nestedCode);
      const code = failure?.code === 'DSH_SCOPE_REQUIRED' ? 'DSH_SCOPE_REQUIRED' : noText ? nestedCode
        : status === 409 ? 'VERSION_CONFLICT' : status === 404 ? 'BACKEND_NOT_DEPLOYED'
        : status === 401 || status === 403 ? 'AUTH_REQUIRED' : status === 429 ? 'RATE_LIMIT' : 'UPSTREAM_FAILURE';
      throw new PluginError(code, status);
    }
    return response;
  }
  async request(path, options) {
    const value = await jsonResponse(await this.fetchResponse(path, options));
    if (options?.expected) await this.vault.boundKey(options.expected);
    return value;
  }
  async keyRequest(path, body, signal, base) { return unwrap(await this.request(path, { method: 'POST', body, auth: false, signal, base })); }
  bearerModels(signal, expected) { return this.request('/v1/models', { signal, expected }); }
  publicPricing(signal, expected) { return this.request('/api/pricing', { auth: false, signal, expected }); }
  imageTransport() {
    return {
      catalog: (signal, expected) => this.request(PATHS.imageCatalog, { signal, expected }),
      submit: (body, key, signal, expected) => this.request(PATHS.imageSubmit, { method: 'POST', body, signal, expected, timeout: 150000, extraHeaders: { 'Idempotency-Key': key } }),
      get: (id, signal, expected) => this.request(`/api/astelume/dsh/media/status/${id}`, { signal, expected }),
      attempt: (id, signal, expected) => this.request(`/api/astelume/dsh/media/attempt/${id}`, { signal, expected }),
      download: async (id, index, signal, expected) => {
        const response = await this.fetchResponse(`/api/astelume/dsh/media/download/${id}?artifact=${index}`, { signal, expected, extraHeaders: { accept: 'image/png, image/jpeg, image/webp, image/gif' } });
        const mediaType = response.headers.get('content-type')?.split(';')[0];
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType)) { await response.body?.cancel(); throw new PluginError('UNSUPPORTED_IMAGE_CONTENT', 502); }
        const reader = response.body?.getReader(); if (!reader) throw new PluginError('EMPTY_IMAGE_CONTENT', 502);
        const chunks = []; let length = 0;
        try {
          for (;;) {
            signal?.throwIfAborted(); const { done, value } = await reader.read(); if (done) break;
            length += value.byteLength; if (length > 32 * 1024 * 1024) throw new PluginError('IMAGE_CONTENT_TOO_LARGE', 502);
            chunks.push(value);
          }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        if (!length) throw new PluginError('EMPTY_IMAGE_CONTENT', 502);
        if (expected) await this.vault.boundKey(expected);
        return { data: Buffer.concat(chunks), mediaType };
      },
    };
  }
}
