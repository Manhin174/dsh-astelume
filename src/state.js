import { createHash, randomUUID } from 'node:crypto';
import { identity as grantIdentity } from './vault.js';
import { SessionPreferences } from './session-preference.js';
import { Health } from './health.js';
import { advancedFromPrefs, advancedPatch } from './advanced.js';
import { MEDIA_KINDS, mediaKind, PATHS, PluginError, configDocument, preferences, publicAccount, deviceStatus, routingDocument, routingPolicy, version } from './contract.js';
import { catalogFromCatalog, effectiveCatalog, validateSelection } from './catalog.js';
import { mediaOffers } from './media.js';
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

function normalizedSwitches(config) {
  return preferences({ ...config, video_generation: config.video_generation ?? false, audio_generation: config.audio_generation ?? false });
}
function selectedOffers(local) {
  return Object.fromEntries(MEDIA_KINDS.map(kind => {
    const stored = local?.prefs?.[`${kind}_models`];
    return [kind, stored == null ? null : Array.isArray(stored) ? stored : []];
  }));
}

export class AstelumeState {
  constructor(api, vault, changed = () => {}, { routeCacheTtlMs = 30_000, clock = () => Date.now() } = {}) {
    this.api = api; this.vault = vault; this.changed = changed;
    this.routeCacheTtlMs = routeCacheTtlMs; this.clock = clock;
    this.config = null; this.account = null; this.routing = null; this.catalog = []; this.media = null; this.grant = null;
    this.backendMode = 'unknown';
    this.errors = {}; this.updated = null; this.refreshing = null; this.writing = false; this.epoch = 0;
    this.credentialIdentity = this.preferenceGrant = this.preferenceConnection = null;
    this.mediaReviewEpoch = { image: 0, video: 0, audio: 0 };
    this.health = new Health(); this.advanced = advancedFromPrefs();
    this.sessionPrefs = new SessionPreferences(); this.mediaModels = selectedOffers();
    this.routeCache = null; this.routeFetch = null;
  }
  invalidateRouteCache() { this.routeCache = this.routeFetch = null; }
  clear() {
    ++this.epoch;
    this.health.clear(); this.advanced = advancedFromPrefs();
    for (const kind of MEDIA_KINDS) ++this.mediaReviewEpoch[kind];
    this.sessionPrefs.clear(); this.mediaModels = selectedOffers();
    this.refreshing = this.routeFetch = null;
    this.invalidateRouteCache();
    this.config = this.account = this.routing = null; this.catalog = [];
    this.media = this.grant = this.credentialIdentity = this.preferenceGrant = this.preferenceConnection = null;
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
  mediaEnableSnapshot(kind, models, snapshot) {
    this.requirePreferences();
    const code = mediaKind(kind).toUpperCase(); const view = this.view(); const tool = view[`${kind}_tool`];
    if (!tool.can_enable) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
    if (snapshot !== undefined && snapshot !== tool.snapshot) throw new PluginError('MEDIA_CAPABILITIES_CHANGED', 409);
    const permitted = this.permittedMedia(view, kind, models, true);
    return { identity: this.preferenceGrant, connection: this.preferenceConnection, version: this.config.version,
      kind, models: models === null ? null : [...models], config: this.config.config, snapshot: tool.snapshot, epoch: this.mediaReviewEpoch[kind],
      expires_at: Math.min(Date.now() + 300000, this.grant.expires_at * 1000, ...permitted.map(row => row.valid_until * 1000)) };
  }
  verifyMediaEnable(review, kind, expectedVersion, config, models) {
    const code = mediaKind(kind).toUpperCase();
    if (!review || review.kind !== kind || review.expires_at <= Date.now() || JSON.stringify(models) !== JSON.stringify(review.models)) {
      throw new PluginError(`${code}_ENABLE_CONFIRMATION_REQUIRED`, 409);
    }
    if (review.identity !== this.preferenceGrant || review.connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    if (review.version !== expectedVersion || this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
    const tool = this.view()[`${kind}_tool`];
    if (!tool.can_enable) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
    if (review.epoch !== this.mediaReviewEpoch[kind] || review.snapshot !== tool.snapshot) throw new PluginError(`${code}_ENABLE_CONFIRMATION_REQUIRED`, 409);
    const expected = { ...normalizedSwitches(review.config), [`${kind}_generation`]: true };
    if (JSON.stringify(normalizedSwitches(config)) !== JSON.stringify(expected) ||
        JSON.stringify(this.config.config) !== JSON.stringify(review.config)) throw new PluginError(`${code}_ENABLE_PREFERENCES_UNSAVED`, 409);
  }
  permittedMedia(view, kind, models, enabled) {
    const code = mediaKind(kind).toUpperCase();
    const list = this.config.config.enabled_models;
    const rows = view.media_catalog.filter(row => row.kind === kind && (list === null || list.includes(row.model)));
    if (models === null) {
      if (enabled && !rows.length) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
      return rows;
    }
    if (!Array.isArray(models) || models.length > 1000 || new Set(models).size !== models.length ||
        models.some(id => !rows.some(row => row.id === id))) throw new PluginError(`INVALID_${code}_CAPABILITY`);
    if (enabled && !models.length) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
    return rows.filter(row => models.includes(row.id));
  }
  view() {
    const now = Date.now();
    const grantCurrent = !this.errors.grant && this.grant && (!this.grant.expires_at || this.grant.expires_at * 1000 > now);
    const mediaGranted = grantCurrent && this.grant.scopes.includes('media') && !this.grant.requires_reauthorization;
    const preferencesReason = this.preferenceError() ?? (this.preferenceGrant ? null : 'CONFIG_UNAVAILABLE');
    const enabled = this.config?.config.enabled_models;
    const writable = Boolean(grantCurrent && this.grant.scopes.includes('routing:write') && !this.grant.requires_reauthorization && this.routing?.authorization && !this.errors.routing &&
      (!this.routing.expires_at || this.routing.expires_at * 1000 > now));
    const scopeStatus = {
      account: this.backendMode === 'legacy' ? null : grantCurrent && !this.grant.scopes.includes('account:read') ? 'DSH_SCOPE_REQUIRED' : this.errors.account ?? null,
      catalog: this.backendMode === 'legacy' ? null : grantCurrent && !this.grant.scopes.includes('catalog:read') ? 'CATALOG_SCOPE_REQUIRED' : this.errors.catalog ?? null,
      media: this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : !mediaGranted ? (this.errors.grant ?? 'DSH_SCOPE_REQUIRED') : this.errors.media ?? null,
      routing: writable ? null : this.backendMode === 'legacy' ? 'BACKEND_NOT_DEPLOYED' : 'ROUTING_SCOPE_REQUIRED',
    };
    const offers = mediaGranted && !this.errors.media && this.media ? this.media.rows.filter(row => row.valid_until * 1000 > now) : [];
    const media = { media_catalog: offers, image_catalog: offers.filter(row => row.kind === 'image') };
    for (const kind of MEDIA_KINDS) {
      const code = kind.toUpperCase(); const key = `${kind}_generation`;
      const models = this.mediaModels[kind];
      const rows = offers.filter(row => row.kind === kind && (enabled === null || enabled?.includes(row.model)));
      const permitted = rows.filter(row => models === null || models.includes(row.id));
      // A 0.3 server can advertise a native video route but cannot persist
      // separate consent for it. Only a declared switch can be opted into.
      const unsupported = this.config && !Object.hasOwn(this.config.config, key);
      const failure = scopeStatus.media ?? (unsupported ? 'BACKEND_NOT_DEPLOYED' : this.media?.errors[kind]);
      const authorized = Boolean(mediaGranted && !failure && this.media);
      const admitted = authorized && rows.length > 0 && !preferencesReason;
      const on = this.config?.config[key] === true;
      // Dynamic offers refresh valid_until on every read. Pin all effective
      // terms here, and check both original and current expiry separately.
      const terms = rows.map(({ valid_until, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id));
      const snapshot = admitted ? createHash('sha256').update(JSON.stringify([kind, this.preferenceConnection, this.grant,
        this.routing?.version, this.config, terms])).digest('hex') : null;
      media[`${kind}_models`] = models;
      media[`${kind}_tool`] = { authorized, snapshot, can_enable: Boolean(admitted && !on),
        available: Boolean(admitted && on && permitted.length), reason: failure ?? preferencesReason ??
          (!on ? `${code}_DISABLED_BY_USER` : permitted.length ? null : `NO_AUTHORIZED_${code}_CAPABILITY`) };
    }
    const config = this.config && { ...this.config, config: normalizedSwitches(this.config.config) };
    return { ...media, config, account: this.account, health: this.health.snapshot(), advanced: { ...this.advanced },
      routing: this.routing, catalog: this.errors.catalog || this.errors.routing ? [] : effectiveCatalog(this.catalog, this.routing),
      offered_routes: this.catalog, grant: this.errors.grant ? null : this.grant,
      backend_mode: this.backendMode, scope_status: scopeStatus, errors: { ...this.errors }, updated_at: this.updated,
      preferences_write: { available: !preferencesReason, reason: preferencesReason, connection: this.preferenceConnection },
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
    const previous = this.view();
    const before = JSON.stringify([this.config, this.routing, this.catalog, this.media, this.mediaModels, this.grant, this.backendMode, this.errors]);
    this.preferenceGrant = null;
    this.advanced = advancedFromPrefs(local.prefs);
    this.mediaModels = selectedOffers(local);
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
      if (JSON.stringify([this.config, this.routing, this.catalog, this.media, this.mediaModels, this.grant, this.backendMode, this.errors]) !== before) await this.changed();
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
      readers.media = [PATHS.imageCatalog, mediaOffers];
    } else {
      this.media = null;
      delete this.errors.media;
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
      const next = this.view();
      for (const kind of MEDIA_KINDS) {
        const key = `${kind}_tool`;
        if (previous[key].snapshot !== next[key].snapshot) ++this.mediaReviewEpoch[kind];
      }
      this.updated = new Date().toISOString();
      if (JSON.stringify([this.config, this.routing, this.catalog, this.media, this.mediaModels, this.grant, this.backendMode, this.errors]) !== before) await this.changed();
    }
    return this.view();
  }
  async saveAdvanced(input) {
    const patch = advancedPatch(input);
    const connection = input.connection;
    if (!connection || connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    const local = await this.vault.record();
    if (!local || connection !== this.preferenceConnection || grantIdentity(local) !== this.credentialIdentity) throw new PluginError('CONNECTION_CHANGED', 409);
    const prefs = await this.vault.saveAdvanced(patch, local);
    if (connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    this.advanced = advancedFromPrefs(prefs);
  }
  async saveConfig(expectedVersion, input, signal, expectedGrant = this.preferenceGrant, review, requestedModels) {
    version(expectedVersion);
    if (this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    this.requirePreferences();
    if (this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
    const view = this.view();
    const config = preferences(input);
    // Preserve 0.3 omissions on both sides. Never turn a missing flag into true
    // or send unsupported false fields back to an older strict config decoder.
    const previous = this.config.config;
    for (const name of ['video_generation', 'audio_generation']) {
      if (!Object.hasOwn(config, name) && Object.hasOwn(previous, name)) config[name] = previous[name];
      if (config[name] === false && !Object.hasOwn(previous, name)) delete config[name];
    }
    validateSelection(config, [...view.catalog, ...view.media_catalog.map(({ model }) => ({ model }))]);
    const enabling = MEDIA_KINDS.filter(kind => config[`${kind}_generation`] === true && previous[`${kind}_generation`] !== true);
    for (const kind of enabling) {
      if (!view[`${kind}_tool`].can_enable) throw new PluginError(`${kind.toUpperCase()}_CAPABILITY_NOT_AUTHORIZED`, 403);
    }
    if (enabling.length > 1 || review && enabling.length !== 1) throw new PluginError('MEDIA_ENABLE_CONFIRMATION_REQUIRED', 409);
    this.writing = true; const epoch = this.epoch;
    try {
      const local = await this.preferenceCredential(expectedGrant);
      if (enabling.length) this.verifyMediaEnable(review, enabling[0], expectedVersion, config, requestedModels);
      if (this.config.version !== expectedVersion) throw new PluginError('VERSION_CONFLICT', 409);
      if (local.mode) {
        if (MEDIA_KINDS.some(kind => config[`${kind}_generation`]) || config.selection) throw new PluginError('DEVICE_REQUIRED', 403);
        const prefs = await this.vault.savePrefs({ enabled_models: config.enabled_models }, local);
        if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
        this.config = { version: prefs.version, config };
        this.invalidateRouteCache(); await this.changed(); return this.config;
      }
      const saved = configDocument(await this.api.request(PATHS.config, { method: 'PUT', body: { version: expectedVersion, config }, signal, expected: local }));
      if (epoch !== this.epoch) throw new PluginError('CONNECTION_CHANGED', 409);
      if (saved.version <= expectedVersion || MEDIA_KINDS.some(kind => {
        const key = `${kind}_generation`;
        return Boolean(saved.config[key]) !== Boolean(config[key]);
      })) throw new PluginError('INVALID_CAS_RESPONSE', 502);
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
    const { catalog, media_catalog } = this.view();
    const enabled = model => config.enabled_models === null || config.enabled_models?.includes(model);
    const s = config.selection;
    if (s && (!enabled(s.model) || !catalog.some(r => r.model === s.model && r.protocol === s.protocol && r.group === s.group &&
        (s.reasoning === null || r.reasoning.includes(s.reasoning))))) config.selection = null;
    for (const kind of MEDIA_KINDS) {
      const key = `${kind}_generation`; const models = this.mediaModels[kind];
      if (config[key] && !media_catalog.some(row => row.kind === kind && enabled(row.model) && (models === null || models.includes(row.id)))) {
        config[key] = false;
      }
    }
    return this.saveConfig(input.version, config, signal);
  }
  async saveMediaSettings(input, signal, review) {
    this.requirePreferences();
    const { kind, enabled, models, connection, version: expected, snapshot } = input;
    const code = mediaKind(kind).toUpperCase(); const key = `${kind}_generation`;
    if (connection !== this.preferenceConnection) throw new PluginError('CONNECTION_CHANGED', 409);
    if (expected !== this.config.version) throw new PluginError('VERSION_CONFLICT', 409);
    if (typeof enabled !== 'boolean') throw new PluginError(`INVALID_${code}_PREFERENCE`);
    const view = this.view(); const tool = view[`${kind}_tool`];
    if (enabled && !tool.authorized) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
    if (enabled && snapshot !== undefined && snapshot !== tool.snapshot) throw new PluginError('MEDIA_CAPABILITIES_CHANGED', 409);
    this.permittedMedia(view, kind, models, enabled);
    const grant = this.preferenceGrant;
    const config = { ...this.config.config, [key]: enabled };
    const enabling = enabled && !this.config.config[key];
    if (enabling || review) this.verifyMediaEnable(review, kind, expected, config, models);
    if (this.mediaChanging || this.writing) throw new PluginError('WRITE_IN_PROGRESS', 409);
    this.mediaChanging = true;
    try {
      const local = await this.preferenceCredential(grant);
      const lock = enabled !== Boolean(this.config.config[key]) || JSON.stringify(this.mediaModels[kind]) !== JSON.stringify(models);
      // Lock only this kind until CAS and local persistence both succeed. An
      // ambiguous write cannot broaden paid access, including after restart.
      if (lock) {
        await this.vault.savePrefs({ [`${kind}_models`]: [] }, local);
        if (this.preferenceConnection !== connection) throw new PluginError('CONNECTION_CHANGED', 409);
        this.mediaModels[kind] = [];
        await this.changed();
      }
      const saved = await this.saveConfig(expected, config, signal, grant, review, models);
      if (lock) {
        await this.vault.savePrefs({ [`${kind}_models`]: models }, local);
        if (this.preferenceConnection !== connection) throw new PluginError('CONNECTION_CHANGED', 409);
        this.mediaModels[kind] = models;
        await this.changed();
      }
      return saved;
    } finally { this.mediaChanging = false; }
  }
  async saveImageSettings(input, signal, review) { return this.saveMediaSettings({ ...input, kind: 'image' }, signal, review); }
  routingProposal(input) {
    const policy = routingPolicy(input);
    if (!this.routing || policy.version !== this.routing.version) throw new PluginError('VERSION_CONFLICT', 409);
    if (this.errors.routing || this.errors.catalog) throw new PluginError(this.errors.routing ?? this.errors.catalog, 409);
    // Text offers and live media capabilities are separate evidence. A media
    // pair can inform a proposal but cannot manufacture a text route or a grant.
    const pairs = [...this.catalog, ...this.view().media_catalog];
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
    const selected = selectedOffers(local);
    return { config: config.config, grant, local, imageModels: selected.image, videoModels: selected.video, audioModels: selected.audio };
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
  async routeFor(id, signal, onConfig, onGrant, session, onRoutes) {
    signal?.throwIfAborted();
    // Fail closed on policy/config read failure, while reusing a short TTL admission
    // cache across consecutive resolveModel() + stream() calls on the same grant.
    const local = await this.vault.record(); if (!local) throw new PluginError('NOT_CONNECTED', 401);
    const idHash = grantIdentity(local);
    if (this.credentialIdentity !== null && this.credentialIdentity !== idHash) this.clear();
    this.credentialIdentity = idHash;
    // The runtime can prepare a call during activation before the settings
    // refresh finishes. A stored opt-out must already apply to that call.
    if (!this.preferenceConnection && local.prefs) this.advanced = advancedFromPrefs(local.prefs);
    let snapshot = this.routeCache && this.routeCache.identity === idHash && this.clock() < this.routeCache.expiresAt
      ? this.routeCache : null;
    if (!snapshot) {
      if (!this.routeFetch || this.routeFetch.identity !== idHash || this.routeFetch.signal !== signal) {
        const read = local.mode ? directSnapshot(this.api, local, signal) : Promise.all([
          this.api.request(PATHS.config, { signal, expected: local }).then(configDocument),
          this.api.request(PATHS.routing, { signal, expected: local }).then(routingDocument),
          this.api.request(PATHS.catalog, { signal, expected: local }).then(catalogFromCatalog),
        ]).then(([config, document, rows]) => ({ config, document, rows }));
        const promise = read.then(async ({ config, document, rows }) => {
          await this.vault.boundKey(local);
          const entry = { identity: idHash, expiresAt: this.clock() + this.routeCacheTtlMs, config, document, rows };
          // A refresh, write or connection switch may have invalidated this
          // admission while its HTTP reads were still in flight.
          if (this.routeCacheTtlMs > 0 && this.routeFetch?.promise === promise && !signal?.aborted) this.routeCache = entry;
          return entry;
        }).finally(() => { if (this.routeFetch?.promise === promise) this.routeFetch = null; });
        this.routeFetch = { identity: idHash, promise, signal };
      }
      snapshot = await this.routeFetch.promise;
    }
    await this.vault.boundKey(local);
    signal?.throwIfAborted();
    if (this.credentialIdentity !== idHash) throw new PluginError('CONNECTION_CHANGED', 409);
    const rows = effectiveCatalog(snapshot.rows, snapshot.document);
    const row = this.sessionPrefs.resolve(rows, id, session, snapshot.config.config.selection);
    if (!row) throw new PluginError('ROUTE_NOT_IN_POLICY');
    if (snapshot.config.config.enabled_models !== null && !snapshot.config.config.enabled_models.includes(row.model)) throw new PluginError('MODEL_NOT_WHITELISTED');
    // Only this fresh, admitted request's preferences may supply provider defaults.
    onConfig?.(snapshot.config.config);
    onGrant?.(local);
    onRoutes?.(rows.filter(candidate => candidate.model === row.model), snapshot.document.expires_at);
    return row;
  }
}
