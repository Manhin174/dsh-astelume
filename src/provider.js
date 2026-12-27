import { BASE_URL, PROVIDER, PluginError } from './contract.js';
import { PROTOCOLS, effectiveCatalog } from './catalog.js';
import { serialize, parseStream } from './wire.js';
import { imageRoute, requestPricing, requestTarget, resolveRequestImages } from './request-images.js';

const CONTEXT_OVERFLOW_RE = /(?:context[\s_-](?:length|window)[\s_-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)|too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?(?:model(?:'s)?\s+)?context|maximum\s+context\s+(?:length|window))/i;
const QUOTA_EXCEEDED_RE = /(?:\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b)/i;

function savedReasoning(row, selection) {
  return selection?.model === row.model && selection.group === row.group && selection.protocol === row.protocol &&
    row.reasoning.includes(selection.reasoning) ? selection.reasoning : undefined;
}

function reasoningInfo(row, selection) {
  if (!row.reasoning.length) return {};
  const defaultEffort = savedReasoning(row, selection);
  return { reasoning: { efforts: row.reasoning.map(id => ({ id, name: id === 'off' ? 'Off' : id })),
    ...(defaultEffort !== undefined ? { defaultEffort } : {}) } };
}

// IDs are the only opaque provider strings allowed in diagnostics. Never
// expose error bodies, credentials, URLs, or arbitrary exception messages.
function safeLabel(value, key) {
  return typeof value === 'string' && /^[\p{L}\p{N}_.:@+-]{1,192}$/u.test(value) &&
    !/(?:sk-|bearer|device_code|code_verifier|idempotency[-_]key)/i.test(value) &&
    (!key || !value.includes(key));
}

export function responseFacts(response, key, now = Date.now()) {
  const header = (...names) => names.map(name => response.headers.get(name)).find(value => safeLabel(value, key));
  const requestId = header('x-request-id', 'request-id', 'x-ds-request-id', 'x-deepseek-request-id', 'x-new-api-request-id');
  const traceId = header('x-trace-id', 'trace-id', 'x-ds-trace-id');
  const retry = response.headers.get('retry-after')?.trim();
  const delay = !retry ? NaN : /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000
    : /[a-z]{3}/i.test(retry) ? Date.parse(retry) - now : NaN;
  return {
    ...(Number.isInteger(response.status) && response.status >= 100 && response.status < 600 ? { status: response.status } : {}),
    ...(Number.isFinite(delay) && delay > 0 ? { providerRetryAfterMs: delay } : {}),
    ...(requestId ? { requestId } : {}), ...(traceId ? { traceId } : {}),
  };
}

async function readErrorSummary(response, signal) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks = []; let size = 0;
  try {
    while (size < 16384) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.byteLength, 16384 - size);
      chunks.push(value.subarray(0, take)); size += take;
    }
  } catch { return ''; }
  finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {}); reader.releaseLock();
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed;
    return [err?.code, err?.type, err?.message].filter(v => typeof v === 'string').join(' ');
  } catch { return raw; }
}

function classifyHttpError(status, detail) {
  if (CONTEXT_OVERFLOW_RE.test(detail)) return 'CONTEXT_WINDOW_EXCEEDED';
  if (status === 402 || QUOTA_EXCEEDED_RE.test(detail)) return 'QUOTA';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 401 || status === 403) return 'AUTH';
  if (status >= 500) return 'SERVER';
  return 'INVALID_REQUEST';
}

function resolvedModel(id, row, selection) {
  return { provider: PROVIDER, id, name: `${row.model} · ${row.group}`, inputModalities: [...(row.input_modalities ?? ['text'])],
    ...(row.context_window ? { context: { contextWindow: row.context_window } } : {}),
    ...(row.max_tokens ? { defaultMaxTokens: row.max_tokens } : {}),
    ...reasoningInfo(row, selection) };
}

// Multiple catalog entries can name the same model. Never move an auxiliary
// or session request onto a row that changes the resolved model contract.
function sameCapabilities(a, b) {
  return a.model === b.model && a.max_tokens === b.max_tokens && a.context_window === b.context_window &&
    JSON.stringify(a.input_modalities) === JSON.stringify(b.input_modalities) &&
    JSON.stringify(a.reasoning) === JSON.stringify(b.reasoning);
}

function healthyAlternative(call, current) {
  return call.routes.find(row => row.group !== current.group && call.health.get(row.group) === 'green');
}

function dispatchRoute(call, options) {
  const { row, routes, prefs, selection, advanced, health } = call;
  // A legacy compound id is an explicit group pin. Compact ids select among
  // the captured, policy-filtered routes, even when a newer catalog exists.
  if (row.id === options.model) return row;
  if (options.purpose !== undefined && advanced.auxiliary_economy !== false) {
    const green = routes.filter(candidate => health.get(candidate.group) === 'green');
    const candidates = green.length ? green : routes.filter(candidate => !health.has(candidate.group));
    const cheapest = candidates.reduce((best, candidate) =>
      Number.isFinite(candidate.ratio) && (!best || candidate.ratio < best.ratio) ? candidate : best, null);
    if (cheapest) {
      const group = candidates.filter(candidate => candidate.group === cheapest.group);
      return group.find(candidate => candidate.protocol === row.protocol) ?? cheapest;
    }
  }
  return prefs?.resolve(routes, options.model, options.sessionId, selection) ?? row;
}

function effortFor(row, selection, options) {
  if (options.reasoningEffort !== undefined) {
    if (!row.reasoning.includes(options.reasoningEffort)) throw new PluginError('REASONING_NOT_DECLARED');
    return options.reasoningEffort;
  }
  if (options.purpose !== undefined) return ['off', 'minimal', 'low'].find(effort => row.reasoning.includes(effort));
  return savedReasoning(row, selection);
}

function mergedSignal(a, b) {
  return a && b && a !== b ? AbortSignal.any([a, b]) : a ?? b;
}

function providerFailure(error, LlmError, signal, facts = {}) {
  if (signal?.aborted) return new LlmError('Astelume request cancelled', 'ABORTED', facts);
  if (error instanceof LlmError) return error;
  if (error instanceof PluginError) {
    if (error.code === 'EMPTY_RESPONSE') return new LlmError('Astelume returned an empty response', 'EMPTY_RESPONSE', facts);
    const code = error.code === 'UPSTREAM_STREAM_ERROR' ? 'SERVER' : error.status === 502 ? 'INVALID_RESPONSE' : 'INVALID_REQUEST';
    return new LlmError(`Astelume: ${error.code}`, code, facts);
  }
  return new LlmError('Astelume transport failed', 'TRANSPORT', facts);
}

// A factory isolates the DSH seam for meaningful protocol and lifecycle tests.
export function adapterClass(helpers) {
  const { LlmAdapter, LlmError, attributionHeaders } = helpers;
  return class AstelumeAdapter extends LlmAdapter {
    constructor(state, vault, fetcher = fetch, attachments = null, { signal, resolveFilePath } = {}) {
      super(); this.state = state; this.vault = vault; this.fetcher = fetcher; this.attachments = attachments;
      this.lifetime = signal; this.resolveFilePath = resolveFilePath;
    }
    providerInfo() { return { id: PROVIDER, name: 'Astelume' }; }
    // The Host otherwise defaults to retrying transport failures. A relay
    // request with an unknown outcome may already have run and been billed.
    providerRetryPolicy() {
      return { mode: 'normal', maxRetries: 0, retryableCodes: ['RATE_LIMIT'], initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 };
    }
    async listModels() {
      this.lifetime?.throwIfAborted();
      await this.state.refresh(this.lifetime);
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
    imageRequestTarget(provider, id, image) {
      if (provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
      return requestTarget(imageRoute(this.state, id).protocol, image);
    }
    imageRequestPricing(provider, id) {
      return provider === PROVIDER ? requestPricing(imageRoute(this.state, id), helpers) : undefined;
    }
    async resolveModel(provider, id, signal) {
      if (provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
      let selection;
      const row = await this.state.routeFor(id, mergedSignal(signal, this.lifetime), config => { selection = config.selection; });
      return resolvedModel(id, row, selection);
    }
    async prepareCall(provider, id, signal) {
      const live = mergedSignal(signal, this.lifetime);
      try {
        live?.throwIfAborted();
        if (provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
        let selection, grant, candidates, expiresAt;
        const row = await this.state.routeFor(id, live,
          config => { selection = config.selection; }, admitted => { grant = admitted; }, undefined,
          (rows, expiry) => { candidates = rows; expiresAt = expiry; });
        // Session and purpose arrive only at stream(). Detach all choices
        // synchronously, before awaiting the last binding check. All rows for
        // this model were admitted against one catalog and routing document.
        const call = {
          row: structuredClone(row), expiresAt, signal: live,
          routes: structuredClone((candidates ?? [row]).filter(candidate => sameCapabilities(candidate, row))),
          prefs: this.state.sessionPrefs?.snapshot?.(row.model),
          selection: structuredClone(selection), advanced: { ...this.state.advanced },
          epoch: this.state.epoch, origin: grant?.base_url ?? BASE_URL,
          health: new Map((this.state.health?.snapshot() ?? []).filter(s => s.model === row.model).map(s => [s.group, s.status])),
          key: await this.vault.boundKey(grant),
        };
        live?.throwIfAborted();
        let dispatched = false;
        // LlmRuntime eagerly materializes reasoning.defaultEffort before it
        // hands us purpose. Apply saved conversation defaults only at dispatch.
        return {
          model: resolvedModel(id, call.row),
          stream: options => {
            if (dispatched || options.provider !== provider || options.model !== id) {
              throw new LlmError('Astelume prepared call changed or already used', 'INVALID_PREPARED_CALL');
            }
            dispatched = true;
            return this.dispatch(options, call);
          },
        };
      } catch (error) { throw providerFailure(error, LlmError, live); }
    }
    async *stream(options) {
      const prepared = await this.prepareCall(options.provider, options.model, options.signal);
      yield* prepared.stream(options);
    }
    async *dispatch(options, call) {
      const live = mergedSignal(options.signal, call.signal ?? this.lifetime);
      const signal = mergedSignal(live, AbortSignal.timeout(300000));
      let row, started, ttft, facts = {};
      const observe = code => {
        if (started !== undefined && this.state.epoch === call.epoch) {
          this.state.health?.record(row.model, row.group, ttft, code);
        }
      };
      try {
        signal.throwIfAborted();
        const { key, origin } = call;
        row = dispatchRoute(call, options);
        const reasoningEffort = effortFor(row, call.selection, options);
        const allowImage = row.input_modalities?.includes('image') === true;
        const hasImages = options.messages.some(m => m.content.some(b => b.type === 'image' && !b.offloaded));
        if (hasImages && !allowImage) throw new PluginError('INPUT_MODALITY_UNVERIFIED');
        const images = hasImages ? await resolveRequestImages(options.messages, row.protocol, this.attachments, signal, LlmError) : null;

        // The 0.4 runtime runs fitOutputCap before dispatch and adds its
        // lowered value to max-tokens. Never replace a fitted cap with the
        // catalog default. Direct callers also respect an explicit model cap.
        const requested = options.maxTokens ?? row.max_tokens ?? undefined;
        if (requested !== undefined && (!Number.isSafeInteger(requested) || requested <= 0)) {
          throw new PluginError('INVALID_MAX_TOKENS');
        }
        const maxTokens = row.max_tokens ? Math.min(requested, row.max_tokens) : requested;
        const body = serialize(row.protocol, { ...options, reasoningEffort, maxTokens }, row.model, {
          allowImage, images, helpers, resolveFilePath: this.resolveFilePath,
          anthropicCacheEnabled: call.advanced.anthropic_cache !== false,
        });
        const path = PROTOCOLS[row.protocol].replace('{model}', encodeURIComponent(row.model));
        const headers = { ...attributionHeaders(), 'content-type': 'application/json', accept: 'text/event-stream',
          authorization: `Bearer ${key}`, 'X-Astelume-Group': row.group };
        if (options.sessionId && /^[\x21-\x7e]{1,512}$/.test(options.sessionId)) headers['X-Session-Id'] = String(options.sessionId);
        if (row.protocol === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01'; }
        if (row.protocol === 'gemini') headers['x-goog-api-key'] = key;
        const payload = JSON.stringify(body);
        signal.throwIfAborted();
        if (this.state.epoch !== call.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
        if (call.expiresAt && call.expiresAt * 1000 <= Date.now()) throw new PluginError('DEVICE_EXPIRED', 401);
        started = performance.now();
        const response = await this.fetcher(origin + path, {
          method: 'POST', headers, body: payload, signal, credentials: 'omit', redirect: 'error',
        });
        facts = responseFacts(response, key);
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) this.state.invalidateRouteCache?.();
          const code = classifyHttpError(response.status, await readErrorSummary(response, signal));
          const alternative = response.status === 429 || response.status >= 500 ? healthyAlternative(call, row) : null;
          const hint = alternative && safeLabel(row.group, key) && safeLabel(alternative.group, key)
            ? ` Group ${row.group} is unavailable. Consider switching to ${alternative.group}.` : '';
          throw new LlmError(`Astelume HTTP ${response.status} (${code}).${hint}`, code, facts);
        }
        if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
          await response.body?.cancel(); throw new PluginError('EXPECTED_SSE', 502);
        }
        for await (const chunk of parseStream(row.protocol, response.body, signal, {
          ...facts, loweredMaxTokens: maxTokens < requested ? maxTokens : undefined,
        })) {
          if (ttft === undefined && chunk.type.endsWith('-delta')) ttft = performance.now() - started;
          if (chunk.type === 'finish') observe();
          yield chunk;
        }
      } catch (error) {
        const failure = signal.aborted && !live?.aborted
          ? new LlmError('Astelume request timed out', 'TIMEOUT', facts)
          : providerFailure(error, LlmError, live, facts);
        observe(failure.code);
        throw failure;
      }
    }
  };
}
