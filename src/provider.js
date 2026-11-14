import { BASE_URL, PROVIDER, PluginError } from './contract.js';
import { PROTOCOLS, effectiveCatalog } from './catalog.js';
import { serialize, parseStream } from './wire.js';

// A factory isolates the DSH seam for meaningful protocol and lifecycle tests.
export function adapterClass({ LlmAdapter, LlmError, attributionHeaders }) {
  return class AstelumeAdapter extends LlmAdapter {
    constructor(state, vault, fetcher = fetch) { super(); this.state = state; this.vault = vault; this.fetcher = fetcher; }
    providerInfo() { return { id: PROVIDER, name: 'Astelume' }; }
    async listModels() {
      await this.state.refresh();
      if (!this.state.config || Object.keys(this.state.errors).some(k => ['routing', 'catalog', 'config'].includes(k))) return [];
      const enabled = this.state.config.config.enabled_models;
      return effectiveCatalog(this.state.catalog, this.state.routing).filter(r => enabled === null || enabled.includes(r.model))
        .map(r => ({ provider: PROVIDER, id: r.id, name: `${r.model} · ${r.group} · ${r.protocol}`, inputModalities: ['text'] }));
    }
    async resolveModel(provider, id) {
      const row = await this.state.routeFor(id);
      return { provider: PROVIDER, id, name: `${row.model} · ${row.group}`, inputModalities: ['text'],
        ...(row.context_window ? { context: { contextWindow: row.context_window } } : {}),
        ...(row.max_tokens ? { defaultMaxTokens: row.max_tokens } : {}),
        ...(row.reasoning.length ? { reasoning: { efforts: row.reasoning.map(id => ({ id, name: id })) } } : {}) };
    }
    async *stream(options) {
      try {
        if (options.provider !== PROVIDER) throw new PluginError('WRONG_PROVIDER');
        const row = await this.state.routeFor(options.model, options.signal);
        if (options.reasoningEffort && !row.reasoning.includes(options.reasoningEffort)) throw new PluginError('REASONING_NOT_DECLARED');
        const body = serialize(row.protocol, { ...options, maxTokens: options.maxTokens ?? row.max_tokens }, row.model);
        const key = await this.vault.key();
        const path = PROTOCOLS[row.protocol].replace('{model}', encodeURIComponent(row.model));
        const headers = { ...attributionHeaders(), 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${key}`,
          'X-Astelume-Group': row.group };
        if (row.protocol === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01'; }
        if (row.protocol === 'gemini') headers['x-goog-api-key'] = key;
        const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000);
        const response = await this.fetcher(BASE_URL + path, { method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error' });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          const code = response.status === 429 ? 'RATE_LIMIT' : response.status === 401 || response.status === 403 ? 'AUTH' : response.status === 402 ? 'QUOTA' : response.status >= 500 ? 'SERVER' : 'INVALID_REQUEST';
          throw new LlmError(`Astelume HTTP ${response.status}`, code);
        }
        if (!response.headers.get('content-type')?.includes('text/event-stream')) { await response.body?.cancel(); throw new PluginError('EXPECTED_SSE', 502); }
        yield* parseStream(row.protocol, response.body, signal);
      } catch (error) {
        if (options.signal?.aborted) throw new LlmError('Astelume request cancelled', 'ABORTED');
        if (error instanceof LlmError) throw error;
        // Never surface raw fetch errors, response bodies, request headers or keys.
        throw new LlmError(error instanceof PluginError ? `Astelume: ${error.code}` : 'Astelume transport failed', error instanceof PluginError ? 'INVALID_REQUEST' : 'TRANSPORT');
      }
    }
  };
}
