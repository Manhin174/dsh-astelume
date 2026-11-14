import { PATHS, PluginError, configDocument, preferences, publicAccount, routingDocument, routingPolicy, unwrap, version } from './contract.js';
import { catalogFromCatalog, effectiveCatalog, validateSelection } from './catalog.js';

export class AstelumeState {
  constructor(api, vault, changed = () => {}) {
    this.api = api; this.vault = vault; this.changed = changed;
    this.config = null; this.account = null; this.routing = null; this.catalog = [];
    this.errors = {}; this.updated = null; this.refreshing = null; this.writing = false; this.epoch = 0;
  }
  clear() { ++this.epoch; this.config = this.account = this.routing = null; this.catalog = []; this.errors = {}; this.updated = null; }
  view() {
    return { config: this.config, account: this.account, routing: this.routing, catalog: effectiveCatalog(this.catalog, this.routing),
      offered_routes: this.catalog, errors: { ...this.errors }, updated_at: this.updated,
      image_tool: { available: false, reason: 'IMAGE_CAPABILITY_UNVERIFIED' },
      routing_write: { available: false, reason: 'OWNER_AUTH_CONTRACT_REQUIRED' } };
  }
  refresh(signal) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.refreshAll(signal).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async refreshAll(signal) {
    if (!await this.vault.configured()) { this.clear(); return this.view(); }
    const epoch = this.epoch;
    const before = JSON.stringify([this.config, this.routing, this.catalog, this.errors]);
    const readers = { account: [PATHS.account, publicAccount], config: [PATHS.config, configDocument],
      routing: [PATHS.routing, routingDocument], catalog: [PATHS.catalog, catalogFromCatalog] };
    await Promise.all(Object.entries(readers).map(async ([name, [path, parse]]) => {
      try {
        const value = parse(await this.api.request(path, { auth: true, signal }));
        if (epoch !== this.epoch) return;
        // A slow GET may not roll back a successfully committed CAS response.
        if (name === 'config' && this.config && value.version < this.config.version) return;
        this[name] = value; delete this.errors[name];
      } catch (error) {
        if (epoch === this.epoch) this.errors[name] = error instanceof PluginError ? error.code : 'INVALID_RESPONSE';
      }
    }));
    if (epoch === this.epoch) {
      this.updated = new Date().toISOString();
      if (JSON.stringify([this.config, this.routing, this.catalog, this.errors]) !== before) await this.changed();
    }
    return this.view();
  }
  async saveConfig(expectedVersion, input, signal) {
    version(expectedVersion);
    if (this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    if (!this.config || this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
    const config = preferences(input); validateSelection(config, effectiveCatalog(this.catalog, this.routing));
    this.writing = true; const epoch = this.epoch;
    try {
      const saved = configDocument(await this.api.request(PATHS.config, { method: 'PUT', body: { version: expectedVersion, config }, signal }));
      if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
      if (saved.version <= expectedVersion) throw new PluginError('INVALID_CAS_RESPONSE', 502);
      this.config = saved; delete this.errors.config; await this.changed(); return saved;
    } catch (error) {
      if (error.code === 'VERSION_CONFLICT') await this.refresh(signal);
      // Never retry a write: a network error can mean the server already committed it.
      throw error;
    } finally { this.writing = false; }
  }
  routingProposal(input) {
    const policy = routingPolicy(input);
    if (!this.routing || policy.version !== this.routing.version) throw new PluginError('VERSION_CONFLICT', 409);
    const groups = new Set(this.catalog.map(r => r.group));
    if (policy.groups.some(g => !groups.has(g))) throw new PluginError('GROUP_NOT_IN_CATALOG');
    for (const [model, ordered] of Object.entries(policy.model_groups)) {
      for (const group of ordered) if (!this.catalog.some(r => r.model === model && r.group === group)) throw new PluginError('INVALID_MODEL_GROUP');
    }
    // This is the exact owner API body, not a write or a success claim.
    return { applied: false, owner_endpoint: 'PUT /api/token/:id/routing', body: policy, reason: 'OWNER_AUTH_CONTRACT_REQUIRED' };
  }
  async routeFor(id, signal) {
    // Fail closed on policy/config read failure. No stale whitelist or guessed routing.
    const [config, document, rows] = await Promise.all([
      this.api.request(PATHS.config, { signal }).then(configDocument),
      this.api.request(PATHS.routing, { signal }).then(routingDocument),
      this.api.request(PATHS.catalog, { signal }).then(catalogFromCatalog),
    ]);
    const row = effectiveCatalog(rows, document).find(r => r.id === id);
    if (!row) throw new PluginError('ROUTE_NOT_IN_POLICY');
    if (config.config.enabled_models !== null && !config.config.enabled_models.includes(row.model)) throw new PluginError('MODEL_NOT_WHITELISTED');
    return row;
  }
}
