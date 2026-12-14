import { BASE_URL, PROVIDER, PluginError } from './contract.js';
import { PROTOCOLS, effectiveCatalog } from './catalog.js';
import { serialize, parseStream } from './wire.js';

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const CONTEXT_OVERFLOW_RE = /(?:context[\s_-](?:length|window)[\s_-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)|too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?(?:model(?:'s)?\s+)?context|maximum\s+context\s+(?:length|window))/i;
const QUOTA_EXCEEDED_RE = /(?:\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b)/i;

function savedReasoning(row, selection) {
  return selection?.model === row.model && selection.group === row.group && selection.protocol === row.protocol &&
    row.reasoning.includes(selection.reasoning) ? selection.reasoning : undefined;
}

function reasoningInfo(row, selection) {
  if (!row.reasoning.length) return {};
  const defaultEffort = savedReasoning(row, selection);
  return { reasoning: { efforts: row.reasoning.map(id => ({ id, name: id })),
    ...(defaultEffort !== undefined ? { defaultEffort } : {}) } };
}

function redactErrorText(text, activeKey) {
  let clean = String(text ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (activeKey) clean = clean.split(activeKey).join('[REDACTED]');
  clean = clean
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/([?&](?:key|token|secret|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

async function readErrorSummary(response, activeKey) {
  const reader = response.body?.getReader();
  if (!reader) return { code: '', detail: '' };
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.byteLength, 16384 - size);
      if (take > 0) { chunks.push(value.subarray(0, take)); size += take; }
      if (size >= 16384) break;
    }
  } catch { return { code: '', detail: '' }; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return { code: '', detail: '' };
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed;
    const code = typeof err?.code === 'string' ? err.code : typeof err?.type === 'string' ? err.type : '';
    const msg = typeof err?.message === 'string' ? err.message : '';
    return { code, detail: redactErrorText([code, msg].filter(Boolean).join(': '), activeKey) };
  } catch {
    return { code: '', detail: redactErrorText(raw, activeKey) };
  }
}

function classifyHttpError(status, detail) {
  if (CONTEXT_OVERFLOW_RE.test(detail)) return 'CONTEXT_WINDOW_EXCEEDED';
  if (status === 402 || QUOTA_EXCEEDED_RE.test(detail)) return 'QUOTA';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 401 || status === 403) return 'AUTH';
  if (status >= 500) return 'SERVER';
  return 'INVALID_REQUEST';
}

// A factory isolates the DSH seam for meaningful protocol and lifecycle tests.
export function adapterClass({ LlmAdapter, LlmError, attributionHeaders }) {
  return class AstelumeAdapter extends LlmAdapter {
    constructor(state, vault, fetcher = fetch, attachments = null) {
      super(); this.state = state; this.vault = vault; this.fetcher = fetcher; this.attachments = attachments;
    }
    providerInfo() { return { id: PROVIDER, name: 'Astelume' }; }
    // The Host otherwise defaults to retrying transport failures. A relay
    // request with an unknown outcome may already have run and been billed.
    providerRetryPolicy() {
      return { mode: 'normal', maxRetries: 0, retryableCodes: ['RATE_LIMIT'], initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 };
    }
    async listModels() {
      await this.state.refresh();
      if (!this.state.config || Object.keys(this.state.errors).some(k => ['routing', 'catalog', 'config'].includes(k))) return [];
      const enabled = this.state.config.config.enabled_models;
      const rows = effectiveCatalog(this.state.catalog, this.state.routing).filter(r => enabled === null || enabled.includes(r.model));
      const visible = this.compact ? [...new Map(rows.map(row => [row.model, row])).keys()].map(name =>
        this.state.sessionPrefs.resolve(rows, name, undefined, this.state.config.config.selection)) : rows;
      return visible.map(r => ({
          provider: PROVIDER, id: this.compact ? r.model : r.id, name: this.compact ? r.model : `${r.model} · ${r.group} · ${r.protocol}`,
          inputModalities: r.input_modalities ?? ['text'],
          ...reasoningInfo(r, this.state.config.config.selection),
          badge: { text: r.ratio !== null ? `${r.group} · ${r.ratio}x` : r.group, tone: 'neutral' },
        }));
    }
    async resolveModel(provider, id, signal) {
      if (provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
      let selection;
      const row = await this.state.routeFor(id, signal, config => { selection = config.selection; });
      return { provider: PROVIDER, id, name: `${row.model} · ${row.group}`, inputModalities: row.input_modalities ?? ['text'],
        ...(row.context_window ? { context: { contextWindow: row.context_window } } : {}),
        ...(row.max_tokens ? { defaultMaxTokens: row.max_tokens } : {}),
        ...reasoningInfo(row, selection) };
    }
    async resolveRequestImages(messages, signal) {
      const refs = new Map();
      for (const message of messages ?? []) {
        for (const block of message.content ?? []) {
          if (block.type === 'image' && !block.offloaded && block.attachment?.attachmentId) {
            refs.set(block.attachment.attachmentId, block.attachment);
          }
        }
      }
      if (!refs.size) return null;
      if (!this.attachments) throw new PluginError('INPUT_MODALITY_UNVERIFIED');
      const resolved = new Map();
      for (const [id, ref] of refs.entries()) {
        const stored = typeof this.attachments.readImageRequest === 'function'
          ? await this.attachments.readImageRequest(ref, { maxLongEdge: 2048, maxBytes: 4 * 1024 * 1024 }, signal)
          : await this.attachments.readImage(ref, signal);
        const mediaType = stored?.ref?.mediaType ?? stored?.mediaType ?? ref.mediaType;
        if (!ALLOWED_IMAGE_TYPES.includes(mediaType) || !(stored?.data instanceof Uint8Array) || stored.data.byteLength > MAX_IMAGE_BYTES) {
          throw new PluginError('INPUT_MODALITY_UNVERIFIED');
        }
        resolved.set(id, { base64: Buffer.from(stored.data).toString('base64'), mediaType });
      }
      return resolved;
    }
    async *stream(options) {
      try {
        if (options.provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
        let selection, grant;
        const row = await this.state.routeFor(options.model, options.signal,
          config => { selection = config.selection; }, admitted => { grant = admitted; }, options.sessionId);
        const reasoningEffort = options.reasoningEffort === undefined ? savedReasoning(row, selection) : options.reasoningEffort;
        if (reasoningEffort !== undefined && !row.reasoning.includes(reasoningEffort)) throw new PluginError('REASONING_NOT_DECLARED');
        const allowImage = Array.isArray(row.input_modalities) && row.input_modalities.includes('image');
        const hasImages = (options.messages ?? []).some(m => (m.content ?? []).some(b => b.type === 'image' && !b.offloaded));
        if (hasImages && !allowImage) throw new PluginError('INPUT_MODALITY_UNVERIFIED');
        const images = hasImages ? await this.resolveRequestImages(options.messages, options.signal) : null;
        const body = serialize(row.protocol, { ...options, reasoningEffort, maxTokens: options.maxTokens ?? row.max_tokens }, row.model, { allowImage, images });
        const key = await this.vault.boundKey(grant);
        const path = PROTOCOLS[row.protocol].replace('{model}', encodeURIComponent(row.model));
        const headers = { ...attributionHeaders(), 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${key}`,
          'X-Astelume-Group': row.group };
        if (options.sessionId && /^[\x21-\x7e]{1,512}$/.test(options.sessionId)) headers['X-Session-Id'] = String(options.sessionId);
        if (row.protocol === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01'; }
        if (row.protocol === 'gemini') headers['x-goog-api-key'] = key;
        const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000);
        signal.throwIfAborted();
        const response = await this.fetcher((grant?.base_url ?? BASE_URL) + path, { method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error' });
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) this.state.invalidateRouteCache?.();
          const { detail } = await readErrorSummary(response, key);
          const code = classifyHttpError(response.status, detail);
          throw new LlmError(detail ? `Astelume HTTP ${response.status}: ${detail}` : `Astelume HTTP ${response.status}`, code);
        }
        if (!response.headers.get('content-type')?.includes('text/event-stream')) { await response.body?.cancel(); throw new PluginError('EXPECTED_SSE', 502); }
        yield* parseStream(row.protocol, response.body, signal);
      } catch (error) {
        if (options.signal?.aborted) throw new LlmError('Astelume request cancelled', 'ABORTED');
        if (error instanceof LlmError) throw error;
        if (error instanceof PluginError && error.code === 'EMPTY_RESPONSE') {
          throw new LlmError('Astelume returned an empty response', 'EMPTY_RESPONSE');
        }
        // Never surface raw fetch errors, response bodies, request headers or keys.
        throw new LlmError(error instanceof PluginError ? `Astelume: ${error.code}` : 'Astelume transport failed', error instanceof PluginError ? 'INVALID_REQUEST' : 'TRANSPORT');
      }
    }
  };
}
