import { randomUUID } from 'node:crypto';
import { identity as grantIdentity } from './vault.js';
import { SessionPreferences } from './session-preference.js';
import { PATHS, PluginError, configDocument, preferences, publicAccount, deviceStatus, routingDocument, routingPolicy, version } from './contract.js';
import { catalogFromCatalog, effectiveCatalog, validateSelection } from './catalog.js';
import { imageCatalog } from './media.js';
import { isEmptyTextCatalogError } from './http.js';

// Public pricing alone must never admit a model missing from this key's directory.
async function directSnapshot(api, local, signal) {
  const [models, pricing] = await Promise.all([api.bearerModels(signal, local), api.publicPricing(signal, local)]);
  if (!Array.isArray(models?.data) || models.success === false) throw new PluginError('INVALID_CATALOG', 502);
  const allowed = new Set(models.data.map(item => item?.id).filter(id => typeof id === 'string'));
  const rows = catalogFromCatalog(pricing).filter(row => allowed.has(row.model));
  const document = { version: 0, policy: null, legacy: true };
  const config = { version: local.prefs?.version ?? 0, config: preferences({ enabled_models: local.prefs?.enabled_models ?? null, selection: null, image_generation: false }) };
  return { rows, config, document };
}

export class AstelumeState {
  constructor(api, vault, changed = () => {}, { routeCacheTtlMs = 30_000, clock = () => Date.now() } = {}) {
    this.api = api; this.vault = vault; this.changed = changed;
    this.routeCacheTtlMs = routeCacheTtlMs; this.clock = clock;
    this.config = null; this.account = null; this.routing = null; this.catalog = []; this.images = null; this.grant = null;
    this.backendMode = 'unknown';
    this.errors = {}; this.updated = null; this.refreshing = null; this.writing = false; this.epoch = 0;
    this.credentialIdentity = this.preferenceGrant = this.preferenceConnection = null;
    this.imageReviewEpoch = 0;
    this.sessionPrefs = new SessionPreferences(); this.imageModels = null;
    this.routeCache = null; this.routeFetch = null;
  }
  invalidateRouteCache() { this.routeCache = null; }
  clear() {
    ++this.epoch; ++this.imageReviewEpoch;
    this.sessionPrefs.clear(); this.imageModels = null;
    this.refreshing = this.routeFetch = null;
    this.invalidateRouteCache();
    this.config = this.account = this.routing = null; this.catalog = [];
    this.images = this.grant = this.credentialIdentity = this.preferenceGrant = this.preferenceConnection = null;
    this.backendMode = 'unknown';
    this.errors = {}; this.updated = null;
  }
  preferenceError() {
    if (this.grant && !this.grant.scopes.includes('catalog:read')) return 'CATALOG_SCOPE_REQUIRED';
    if (this.grant?.expires_at && this.grant.expires_at * 1000 <= Date.now()) return 'DEVICE_EXPIRED';
    // A pre-scope backend can lack device/status. Existing text preferences
    // still depend on independently authorized config, routing and catalog reads.
    if (this.errors.grant && this.errors.grant !== 'BACKEND_NOT_DEPLOYED') return this.errors.grant;
    return this.errors.config ?? this.errors.catalog ?? this.errors.routing ?? (this.config ? null : 'CONFIG_UNAVAILABLE');
  }
  requirePreferences() {
    const error = this.preferenceError();
    if (error) throw new PluginError(error, error === 'CATALOG_SCOPE_REQUIRED' ? 403 : 409);
  }
  async preferenceCredential(snapshot) {
    const local = await this.vault.record();
    if (!local) throw new PluginError('NOT_CONNECTED', 401);
    if (!snapshot || snapshot !== this.preferenceGrant || grantIdentity(local) !== snapshot) throw new PluginError('CONNECTION_CHANGED', 409);
    this.requirePreferences();
    return local;
  }
  imageEnableSnapshot() {
    this.requirePreferences();
    if (!this.view().image_tool.can_enable) throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    return { identity: this.preferenceGrant, connection: this.preferenceConnection, version: this.config.version,
      epoch: this.imageReviewEpoch, config: this.config.config, grantExpiry: this.grant.expires_at * 1000 };
  }
  verifyImageEnable(review, expectedVersion, config) {
    if (!review || review.expires_at <= Date.now()) throw new PluginError('IMAGE_ENABLE_CONFIRMATION_REQUIRED', 409);
    if (review.identity !== this.preferenceGrant || review.connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    if (review.version !== expectedVersion || this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
    if (!this.view().image_tool.can_enable) throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    if (review.epoch !== this.imageReviewEpoch) throw new PluginError('IMAGE_ENABLE_CONFIRMATION_REQUIRED', 409);
    if (JSON.stringify({ ...config, image_generation: false }) !== JSON.stringify(review.config) ||
        JSON.stringify(this.config.config) !== JSON.stringify(review.config)) throw new PluginError('IMAGE_ENABLE_PREFERENCES_UNSAVED', 409);
  }
  view() {
    const now = Date.now();
    const images = this.errors.images || !this.images ? [] : this.images.filter(row => row.valid_until * 1000 > now);
    const grantCurrent = !this.errors.grant && this.grant && (!this.grant.expires_at || this.grant.expires_at * 1000 > now);
    const mediaGranted = grantCurrent && this.grant.scopes.includes('media') && !this.grant.requires_reauthorization;
    const preferencesReason = this.preferenceError() ?? (this.preferenceGrant ? null : 'CONFIG_UNAVAILABLE');
    const enabled = this.config?.config.enabled_models;
    const admittedImages = images.some(row => enabled === null || enabled?.includes(row.model));
    const canEnableImages = Boolean(!preferencesReason && mediaGranted && admittedImages && this.config.config.image_generation === false);
    const writable = Boolean(grantCurrent && this.grant.scopes.includes('routing:write') && !this.grant.requires_reauthorization && this.routing?.authorization && !this.errors.routing &&
      (!this.routing.expires_at || this.routing.expires_at * 1000 > Date.now()));
    const scopeStatus = {
      account: this.backendMode === 'legacy' ? null : grantCurrent && !this.grant.scopes.includes('account:read') ? 'DSH_SCOPE_REQUIRED' : this.errors.account ?? null,
      catalog: this.backendMode === 'legacy' ? null : grantCurrent && !this.grant.scopes.includes('catalog:read') ? 'CATALOG_SCOPE_REQUIRED' : this.errors.catalog ?? null,
      media: this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : !grantCurrent ? (this.errors.grant ?? 'DSH_SCOPE_REQUIRED') : !this.grant.scopes.includes('media') || this.grant.requires_reauthorization ? 'DSH_SCOPE_REQUIRED' : this.errors.images ?? null,
      routing: writable ? null : this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : 'ROUTING_SCOPE_REQUIRED',
    };
    const selectedImages = images.some(row => (enabled === null || enabled?.includes(row.model)) &&
      (this.imageModels === null || this.imageModels.includes(row.id)));
    return { image_models: this.imageModels, config: this.config, account: this.account, routing: this.routing, catalog: this.errors.catalog || this.errors.routing ? [] : effectiveCatalog(this.catalog, this.routing),
      offered_routes: this.catalog, image_catalog: mediaGranted ? images : [], grant: this.errors.grant ? null : this.grant,
      backend_mode: this.backendMode, scope_status: scopeStatus, errors: { ...this.errors }, updated_at: this.updated,
      preferences_write: { available: !preferencesReason, reason: preferencesReason, connection: this.preferenceConnection },
      image_tool: { available: Boolean(mediaGranted && admittedImages && this.config?.config.image_generation && selectedImages && !preferencesReason),
        authorized: Boolean(mediaGranted && !this.errors.images && this.images !== null), can_enable: canEnableImages,
        reason: !mediaGranted ? (this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : this.errors.grant ?? 'DSH_SCOPE_REQUIRED') : this.errors.images ?? preferencesReason ?? (!this.config?.config.image_generation ? 'IMAGE_DISABLED_BY_USER' : admittedImages ? null : 'NO_AUTHORIZED_IMAGE_CAPABILITY') },
      routing_write: { available: writable, reason: writable ? null : this.errors.routing ?? (this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : 'ROUTING_SCOPE_REQUIRED') } };
  }
  refresh(signal) {
    if (this.refreshing) return this.refreshing;
    const pending = this.refreshAll(signal).finally(() => { if (this.refreshing === pending) this.refreshing = null; });
    this.refreshing = pending;
    return this.refreshing;
  }
  async refreshAll(signal) {
    const requestedEpoch = this.epoch;
    const local = await this.vault.record();
    if (requestedEpoch !== this.epoch) return this.view();
    if (!local) { this.clear(); return this.view(); }
    const identity = grantIdentity(local);
    if (this.credentialIdentity !== null && this.credentialIdentity !== identity) this.clear();
    this.credentialIdentity = identity;
    // Correlate UI drafts without returning the grant or a hash of its key.
    this.preferenceConnection ??= randomUUID();
    this.invalidateRouteCache();
    const epoch = this.epoch;
    const couldEnableImages = this.view().image_tool.can_enable;
    const before = JSON.stringify([this.config, this.routing, this.catalog, this.images, this.grant, this.backendMode, this.errors]);
    this.preferenceGrant = null;
    this.imageModels = local.prefs?.image_models ?? null;
    if (local.mode) {
      try {
        const { config, rows, document } = await directSnapshot(this.api, local, signal);
        await this.vault.boundKey(local);
        if (epoch !== this.epoch) return this.view();
        this.backendMode = 'direct'; this.config = config; this.catalog = rows; this.routing = document;
        this.errors = {}; this.preferenceGrant = identity;
      } catch (err) {
        if (epoch !== this.epoch) return this.view();
        this.errors = { catalog: err instanceof PluginError ? err.code : 'INVALID_CATALOG' };
        this.catalog = []; this.config = null;
      }
      this.updated = new Date().toISOString();
      if (JSON.stringify([this.config, this.routing, this.catalog, this.images, this.grant, this.backendMode, this.errors]) !== before) await this.changed();
      return this.view();
    }
    let grant;
    try {
      grant = deviceStatus(await this.api.request(PATHS.deviceStatus, { signal, expected: local }));
      if (grant.device_id !== local.device_id) throw new PluginError('CONNECTION_CHANGED', 409);
      if (epoch !== this.epoch) return this.view();
      this.grant = grant; this.backendMode = 'scoped'; delete this.errors.grant;
    } catch (error) {
      if (epoch !== this.epoch) return this.view();
      grant = this.grant = null;
      const code = error instanceof PluginError ? error.code : 'INVALID_RESPONSE';
      if (code === 'BACKEND_NOT_DEPLOYED') {
        this.backendMode = 'legacy';
        delete this.errors.grant;
      } else {
        this.backendMode = 'unknown';
        this.errors.grant = code;
      }
    }
    const readers = { routing: [PATHS.routing, routingDocument] };
    if (this.backendMode === 'legacy' || grant?.scopes.includes('account:read')) {
      readers.account = [PATHS.account, value => publicAccount(value, local.base_url)];
    } else {
      this.account = null;
      delete this.errors.account;
    }
    if (grant?.scopes.includes('media') && !grant.requires_reauthorization) {
      readers.images = [PATHS.imageCatalog, imageCatalog];
    } else {
      this.images = null;
      delete this.errors.images;
    }
    if (grant?.scopes.includes('catalog:read') || this.backendMode === 'legacy') {
      readers.config = [PATHS.config, configDocument];
      readers.catalog = [PATHS.catalog, catalogFromCatalog];
    } else {
      this.config = null; this.catalog = [];
      delete this.errors.config; delete this.errors.catalog;
    }
    await Promise.all(Object.entries(readers).map(async ([name, [path, parse]]) => {
      try {
        const value = await this.api.request(path, { auth: true, signal, expected: local }).then(parse, async error => {
          if (name !== 'catalog' || !isEmptyTextCatalogError(error)) throw error;
          await this.vault.boundKey(local);
          return [];
        });
        if (epoch !== this.epoch) return;
        // A slow GET may not roll back a successfully committed CAS response.
        if (['config', 'routing'].includes(name) && this[name] && value.version < this[name].version) return;
        this[name] = value; delete this.errors[name];
      } catch (error) {
        if (epoch === this.epoch) this.errors[name] = error instanceof PluginError ? error.code : 'INVALID_RESPONSE';
      }
    }));
    if (epoch === this.epoch) {
      if (!this.preferenceError()) this.preferenceGrant = identity;
      if (couldEnableImages && !this.view().image_tool.can_enable) ++this.imageReviewEpoch;
      this.updated = new Date().toISOString();
      if (JSON.stringify([this.config, this.routing, this.catalog, this.images, this.grant, this.backendMode, this.errors]) !== before) await this.changed();
    }
    return this.view();
  }
  async saveConfig(expectedVersion, input, signal, expectedGrant = this.preferenceGrant, imageReview) {
    version(expectedVersion);
    if (this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    this.requirePreferences();
    if (this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
    const view = this.view();
    const config = preferences(input, { allowImage: true });
    // Images contribute names to a whitelist, never model/group/protocol routes.
    validateSelection(config, [...view.catalog, ...view.image_catalog.map(({ model }) => ({ model }))]);
    if (config.image_generation && (!view.image_tool.authorized || !view.image_catalog.some(row => config.enabled_models === null || config.enabled_models.includes(row.model)))) {
      throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    }
    this.writing = true; const epoch = this.epoch;
    try {
      const local = await this.preferenceCredential(expectedGrant);
      if (imageReview || config.image_generation && !this.config.config.image_generation) this.verifyImageEnable(imageReview, expectedVersion, config);
      if (this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
      if (local.mode) {
        if (config.image_generation || config.selection) throw new PluginError('DEVICE_REQUIRED', 403);
        const prefs = await this.vault.savePrefs({ enabled_models: config.enabled_models }, local);
        if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
        this.config = { version: prefs.version, config };
        this.invalidateRouteCache(); await this.changed(); return this.config;
      }
      const saved = configDocument(await this.api.request(PATHS.config, { method: 'PUT', body: { version: expectedVersion, config }, signal, expected: local }));
      if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
      if (saved.version <= expectedVersion) throw new PluginError('INVALID_CAS_RESPONSE', 502);
      this.config = saved; delete this.errors.config; this.invalidateRouteCache(); await this.changed(); return saved;
    } catch (error) {
      if (error.code === 'VERSION_CONFLICT') await this.refresh(signal);
      // Never retry a write: a network error can mean the server already committed it.
      throw error;
    } finally { this.writing = false; }
  }
  async saveWhitelist(input, signal) {
    this.requirePreferences();
    if (input.connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    const config = { ...this.config.config, enabled_models: input.enabled_models };
    const { catalog, image_catalog } = this.view();
    const enabled = model => config.enabled_models === null || config.enabled_models?.includes(model);
    const s = config.selection;
    if (s && (!enabled(s.model) || !catalog.some(r => r.model === s.model && r.protocol === s.protocol && r.group === s.group &&
        (s.reasoning === null || r.reasoning.includes(s.reasoning))))) config.selection = null;
    if (config.image_generation && !image_catalog.some(r => enabled(r.model) && (this.imageModels === null || this.imageModels.includes(r.id)))) config.image_generation = false;
    return this.saveConfig(input.version, config, signal);
  }
  async saveImageSettings(input, signal) {
    this.requirePreferences();
    const { enabled, models, connection, version: expected } = input;
    if (connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    if (expected !== this.config.version) throw new PluginError('VERSION_CONFLICT', 409);
    const view = this.view();
    if (!view.image_tool.authorized || typeof enabled !== 'boolean') throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    const permitted = view.image_catalog.filter(r => this.config.config.enabled_models === null || this.config.config.enabled_models.includes(r.model));
    if (models !== null && (!Array.isArray(models) || models.some(id => !permitted.some(r => r.id === id)))) throw new PluginError('INVALID_IMAGE_CAPABILITY');
    if (enabled && !(models ?? permitted).length) throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    const grant = this.preferenceGrant;
    const local = await this.preferenceCredential(grant);
    const config = { ...this.config.config, image_generation: enabled };
    // A human toggle binds the decision to this connection, version and offer snapshot.
    const review = enabled && !this.config.config.image_generation ? this.imageEnableSnapshot() : undefined;
    if (review) review.expires_at = Math.min(Date.now() + 30000, review.grantExpiry);
    // Do not broaden a paid capability on an ambiguous CAS. Store an empty
    // local allowlist first, and unlock the selected IDs only after success.
    if (this.imageChanging || this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    this.imageChanging = true;
    try {
      const changed = JSON.stringify(this.imageModels) !== JSON.stringify(models);
      if (changed) {
        await this.vault.savePrefs({ image_models: [] }, local);
        this.imageModels = [];
      }
      const saved = await this.saveConfig(expected, config, signal, grant, review);
      if (changed) {
        await this.vault.savePrefs({ image_models: models }, local);
        if (this.preferenceConnection !== connection) throw new PluginError('CONNECTION_CHANGED', 409);
        this.imageModels = models;
        await this.changed();
      }
      return saved;
    } finally { this.imageChanging = false; }
  }
  routingProposal(input) {
    const policy = routingPolicy(input);
    if (!this.routing || policy.version !== this.routing.version) throw new PluginError('VERSION_CONFLICT', 409);
    if (this.errors.routing || this.errors.catalog) throw new PluginError(this.errors.routing ?? this.errors.catalog, 409);
    // Text offers and live media capabilities are separate evidence. A media
    // pair can inform a proposal but cannot manufacture a text route or a grant.
    const pairs = [...this.catalog, ...this.view().image_catalog];
    const groups = new Set(pairs.map(row => row.group));
    if (policy.groups.some(group => !groups.has(group))) throw new PluginError('GROUP_NOT_IN_CATALOG');
    for (const [model, ordered] of Object.entries(policy.model_groups)) {
      for (const group of ordered) if (!pairs.some(row => row.model === model && row.group === group)) throw new PluginError('INVALID_MODEL_GROUP');
    }
    // A proposal is never a write or a success claim.
    const scoped = this.view().routing_write.available;
    return { applied: false, owner_endpoint: scoped ? `PUT ${PATHS.routing}` : 'PUT /api/token/:id/routing', body: policy,
      reason: scoped ? 'SCOPED_WRITE_AVAILABLE_REQUIRES_EXPLICIT_SAVE' : 'OWNER_AUTH_CONTRACT_REQUIRED' };
  }
  async imageAdmission(signal, { readOnly = false } = {}) {
    const local = await this.vault.record(); if (!local) throw new PluginError('NOT_CONNECTED', 401);
    const grant = deviceStatus(await this.api.request(PATHS.deviceStatus, { signal, expected: local }));
    await this.vault.boundKey(local);
    if (local.device_id !== grant.device_id) throw new PluginError('CONNECTION_CHANGED', 409);
    if (grant.requires_reauthorization || !grant.scopes.includes('media')) throw new PluginError('DSH_SCOPE_REQUIRED', 403);
    if (readOnly) return { grant, local };
    if (!grant.scopes.includes('catalog:read')) throw new PluginError('CATALOG_SCOPE_REQUIRED', 403);
    const config = configDocument(await this.api.request(PATHS.config, { signal, expected: local }));
    return { config: config.config, grant, local, imageModels: local.prefs?.image_models ?? null };
  }
  async saveRouting(input, signal) {
    const policy = routingPolicy(input);
    if (this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    this.writing = true; const epoch = this.epoch;
    try {
      const local = await this.vault.record(); if (!local) throw new PluginError('NOT_CONNECTED', 401);
      const grant = deviceStatus(await this.api.request(PATHS.deviceStatus, { signal, expected: local }));
      if (local.device_id !== grant.device_id) throw new PluginError('CONNECTION_CHANGED', 409);
      if (grant.requires_reauthorization || !grant.scopes.includes('routing:write')) throw new PluginError('DSH_SCOPE_REQUIRED', 403);
      const current = routingDocument(await this.api.request(PATHS.routing, { signal, expected: local }));
      const auth = current.authorization;
      if (!auth || current.expires_at && current.expires_at * 1000 <= Date.now()) throw new PluginError('ROUTING_SCOPE_REQUIRED', 403);
      if (policy.version !== current.version) throw new PluginError('VERSION_CONFLICT', 409);
      if (policy.include_future_models !== false || policy.max_group_ratio > auth.max_group_ratio) throw new PluginError('ROUTING_EXCEEDS_AUTHORIZATION', 403);
      const models = policy.mode === 'custom' ? Object.keys(policy.model_groups) : policy.authorized_models ?? auth.models;
      for (const model of models) {
        const groups = policy.mode === 'custom' ? policy.model_groups[model] : policy.groups;
        if (!auth.models.includes(model) || groups.some(group => !auth.model_groups[model]?.includes(group))) throw new PluginError('ROUTING_EXCEEDS_AUTHORIZATION', 403);
        if (Object.hasOwn(policy.model_max_group_ratios ?? {}, model) && policy.model_max_group_ratios[model] > auth.max_group_ratio) throw new PluginError('ROUTING_EXCEEDS_AUTHORIZATION', 403);
      }
      const saved = routingDocument(await this.api.request(PATHS.routing, { method: 'PUT', body: policy, signal, expected: local }));
      if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
      if (saved.version <= policy.version) throw new PluginError('INVALID_CAS_RESPONSE', 502);
      this.routing = saved; delete this.errors.routing; this.invalidateRouteCache(); await this.changed(); return saved;
    } catch (error) {
      if (error.code === 'VERSION_CONFLICT') await this.refresh(signal);
      throw error; // No retry after an ambiguous commit.
    } finally { this.writing = false; }
  }
  async routeFor(id, signal, onConfig, onGrant, session) {
    // Fail closed on policy/config read failure, while reusing a short TTL admission
    // cache across consecutive resolveModel() + stream() calls on the same grant.
    const local = await this.vault.record(); if (!local) throw new PluginError('NOT_CONNECTED', 401);
    const idHash = grantIdentity(local);
    if (this.credentialIdentity !== null && this.credentialIdentity !== idHash) this.clear();
    this.credentialIdentity = idHash;
    let snapshot = this.routeCache && this.routeCache.identity === idHash && this.clock() < this.routeCache.expiresAt
      ? this.routeCache : null;
    if (snapshot) {
      await this.vault.boundKey(local);
    } else {
      if (!this.routeFetch || this.routeFetch.identity !== idHash) {
        const read = local.mode ? directSnapshot(this.api, local, signal) : Promise.all([
          this.api.request(PATHS.config, { signal, expected: local }).then(configDocument),
          this.api.request(PATHS.routing, { signal, expected: local }).then(routingDocument),
          this.api.request(PATHS.catalog, { signal, expected: local }).then(catalogFromCatalog),
        ]).then(([config, document, rows]) => ({ config, document, rows }));
        const promise = read.then(async ({ config, document, rows }) => {
          await this.vault.boundKey(local);
          const entry = { identity: idHash, expiresAt: this.clock() + this.routeCacheTtlMs, config, document, rows };
          if (this.routeCacheTtlMs > 0) this.routeCache = entry;
          return entry;
        }).finally(() => { if (this.routeFetch?.promise === promise) this.routeFetch = null; });
        this.routeFetch = { identity: idHash, promise };
      }
      snapshot = await this.routeFetch.promise;
      await this.vault.boundKey(local);
    }
    onGrant?.(local);
    const row = this.sessionPrefs.resolve(effectiveCatalog(snapshot.rows, snapshot.document), id, session, snapshot.config.config.selection);
    if (!row) throw new PluginError('ROUTE_NOT_IN_POLICY');
    if (snapshot.config.config.enabled_models !== null && !snapshot.config.config.enabled_models.includes(row.model)) throw new PluginError('MODEL_NOT_WHITELISTED');
    // Only this fresh, admitted request's preferences may supply provider defaults.
    onConfig?.(snapshot.config.config);
    return row;
  }
}
