import { createHash, randomBytes } from 'node:crypto';
import { advancedPatch } from './advanced.js';
import { BASE_URL, PATHS, PluginError, text, object, unwrap, ensure, normalizeBaseUrl, stringList, mediaKind } from './contract.js';

const LOCAL_RESET_TTL = 5 * 60 * 1000;
// Observations may advance evidence, never erase a known result. Success labels
// are equivalent; a conflicting/late read fails without rewriting the record.
const IMAGE_TRANSITIONS = Object.freeze({
  UNKNOWN: ['UNKNOWN', 'DISPATCHING', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED', 'NOT_SUBMITTED'],
  DISPATCHING: ['DISPATCHING', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED'],
  SUBMITTED: ['SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED'],
  RUNNING: ['RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED'],
  COMPLETED: ['COMPLETED', 'SUCCESS'], SUCCESS: ['SUCCESS', 'COMPLETED'], FAILED: ['FAILED'], NOT_SUBMITTED: ['NOT_SUBMITTED'],
});
export const identity = grant => createHash('sha256').update(JSON.stringify([
  grant.api_key, grant.device_id, grant.mode ?? 'device', grant.base_url ?? BASE_URL,
])).digest('hex');

function validateKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  ensure(text(key, 8192) && /^[\x21-\x7e]+$/.test(key) && !/^sk-dsh_/i.test(key), 'INVALID_API_KEY');
  return key;
}

// Use the host's grant envelope for structured data on both DSH generations.
// Environment secrets are resolved only for the official origin, never stored.
export class Vault {
  constructor(credentials, recordKey, clock = () => Date.now(), envKey = () => undefined) {
    this.envKey = envKey;
    this.credentials = credentials; this.recordKey = recordKey; this.clock = clock;
    this.localResetConfirmation = null; this.mutating = Promise.resolve();
  }
  async payload() {
    const r = await this.credentials.readRecord(this.recordKey);
    if (!r) return {};
    ensure(r.kind === 'grant' && object(r.payload), 'INVALID_LOCAL_RECORD');
    return r.payload;
  }
  async record() {
    const data = await this.payload();
    const base = normalizeBaseUrl(data.base_url ?? BASE_URL);
    if (text(data.api_key, 8192)) return data;
    if (base !== BASE_URL) return undefined;
    const env = await this.envKey();
    if (!env) return undefined;
    return { ...data, mode: 'env', api_key: validateKey(env), base_url: BASE_URL };
  }
  async authMode() {
    const local = await this.record();
    return local ? local.mode ?? 'device' : null;
  }
  async baseUrl() { return normalizeBaseUrl((await this.payload()).base_url ?? BASE_URL); }
  async readPrefs() { return (await this.payload()).prefs ?? {}; }
  setEndpoint(raw) {
    return this.mutate(async () => {
      const base_url = normalizeBaseUrl(raw);
      if (await this.configured()) throw new PluginError('DISCONNECT_BEFORE_ENDPOINT_CHANGE', 409);
      await this.credentials.modifyRecord(this.recordKey, async current => {
        if (current?.payload?.api_key) throw new PluginError('DISCONNECT_BEFORE_ENDPOINT_CHANGE', 409);
        return { kind: 'grant', payload: { base_url } };
      });
    });
  }
  storeApiKey(raw, endpoint) {
    return this.mutate(async () => {
      const api_key = validateKey(raw);
      if (await this.configured()) throw new PluginError('ALREADY_CONNECTED', 409);
      const base_url = await this.baseUrl();
      if (base_url !== normalizeBaseUrl(endpoint)) throw new PluginError('CONNECTION_CHANGED', 409);
      await this.credentials.modifyRecord(this.recordKey, async current => {
        if (current?.payload?.api_key || (current?.payload?.base_url ?? BASE_URL) !== base_url) throw new PluginError('CONNECTION_CHANGED', 409);
        return { kind: 'grant', payload: { mode: 'api_key', api_key, base_url } };
      });
    });
  }
  clearApiKey() {
    return this.mutate(async () => {
      if (await this.authMode() !== 'api_key') throw new PluginError('API_KEY_CONNECTION_REQUIRED', 409);
      await this.credentials.deleteRecord(this.recordKey);
    });
  }
  savePrefs(patch, expected) {
    const clean = {};
    for (const field of ['enabled_models', 'image_models', 'video_models', 'audio_models']) {
      if (Object.hasOwn(patch, field)) clean[field] = patch[field] === null ? null : stringList(patch[field], 1000);
    }
    return this.#writePreferences(clean, expected, true);
  }
  saveAdvanced(patch, expected) {
    // Device-local controls never advance the direct API-key whitelist CAS.
    return this.#writePreferences(advancedPatch(patch), expected, false);
  }
  #writePreferences(clean, expected, versioned) {
    return this.mutate(async () => {
      await this.boundKey(expected);
      await this.credentials.modifyRecord(this.recordKey, async r => {
        const data = r?.payload ?? {};
        if (expected.mode === 'env' ? data.api_key || (data.base_url ?? BASE_URL) !== BASE_URL : identity(data) !== identity(expected)) {
          throw new PluginError('CONNECTION_CHANGED', 409);
        }
        const prefs = { ...data.prefs, ...clean };
        if (versioned) prefs.version = (data.prefs?.version ?? 0) + 1;
        return { kind: 'grant', payload: { ...data, prefs } };
      });
      await this.boundKey(expected);
      return this.readPrefs();
    });
  }
  async key() { const r = await this.record(); if (!r) throw new PluginError('NOT_CONNECTED', 401); return r.api_key; }
  async boundKey(expected) {
    const current = await this.record();
    if (!current || identity(current) !== identity(expected)) throw new PluginError('CONNECTION_CHANGED', 409);
    return current.api_key;
  }
  async configured() { return Boolean(await this.record()); }
  async connectionIdentity() { const record = await this.record(); return record ? identity(record) : null; }
  // Keep 0.3 reservations in place. Their implicit kind is image. Never return
  // request/intent hashes or private grant fields from the durable ledger.
  async mediaAttempts() {
    const record = await this.record();
    return Object.values(object(record?.image_attempts) ? record.image_attempts : {}).map(({ kind = 'image', attempt_id, state, id, created_at, updated_at }) =>
      ({ kind: mediaKind(kind), attempt_id, state, ...(id ? { id } : {}), created_at, ...(updated_at ? { updated_at } : {}), replay_blocked: true }));
  }
  async imageAttempts() {
    return (await this.mediaAttempts()).filter(row => row.kind === 'image').map(({ kind, ...rest }) => rest);
  }
  mutate(operation) {
    // Serialize this plugin's grant writes/deletes across the asynchronous steps.
    const result = this.mutating.then(operation);
    this.mutating = result.catch(() => {});
    return result;
  }
  async store(api_key, device_id, endpoint) {
    if (!text(api_key, 8192) || !Number.isSafeInteger(device_id) || device_id <= 0) throw new PluginError('INVALID_GRANT', 502);
    return this.mutate(async () => {
      this.localResetConfirmation = null;
      const base_url = normalizeBaseUrl(endpoint ?? BASE_URL);
      await this.credentials.modifyRecord(this.recordKey, async current => {
        if (endpoint && (current?.payload?.api_key || (current?.payload?.base_url ?? BASE_URL) !== base_url)) throw new PluginError('CONNECTION_CHANGED', 409);
        return { kind: 'grant', payload: { api_key, device_id, base_url } };
      });
    });
  }
  reserveImageAttempt(attempt_id, request_hash, expected, intent_hash, kind = 'image') {
    mediaKind(kind);
    const code = kind.toUpperCase();
    ensure([attempt_id, request_hash, intent_hash].every(hash => /^[a-f0-9]{64}$/.test(hash)), 'INVALID_IMAGE_ATTEMPT');
    return this.mutate(async () => {
      let result;
      await this.credentials.modifyRecord(this.recordKey, async record => {
        const current = record?.kind === 'grant' ? record.payload : null;
        ensure(current && identity(current) === identity(expected), 'CONNECTION_CHANGED');
        const attempts = object(current.image_attempts) ? current.image_attempts : {};
        const prior = Object.values(attempts).find(item => item.intent_hash === intent_hash);
        if (prior) {
          ensure((prior.kind ?? 'image') === kind && prior.request_hash === request_hash, `${code}_INTENT_CONFLICT`);
          const { attempt_id, state, id, created_at } = prior;
          result = { created: false, attempt: { kind, attempt_id, state, created_at, ...(id ? { id } : {}) } };
          return record;
        }
        const list = `${kind}_models`;
        ensure(JSON.stringify(current.prefs?.[list] ?? null) === JSON.stringify(expected.prefs?.[list] ?? null), 'MEDIA_PREFERENCES_CHANGED');
        ensure(!Object.values(attempts).some(item => ['UNKNOWN', 'DISPATCHING'].includes(item.state)), `${code}_UNKNOWN_ATTEMPT_FROZEN`);
        ensure(!Object.hasOwn(attempts, attempt_id), `${code}_ATTEMPT_CONFLICT`);
        ensure(Object.keys(attempts).length < 512, `${code}_ATTEMPT_CAPACITY`);
        const attempt = { kind, attempt_id, request_hash, intent_hash, state: 'UNKNOWN', created_at: this.clock() };
        result = { created: true, attempt: { attempt_id, state: 'UNKNOWN', created_at: attempt.created_at } };
        return { ...record, payload: { ...current, image_attempts: { ...attempts, [attempt_id]: attempt } } };
      });
      ensure(result, 'IMAGE_RESERVATION_FAILED'); return result;
    });
  }
  observeImageAttempt(attempt_id, job, expected) {
    return this.mutate(async () => {
      ensure(typeof attempt_id === 'string' && /^[a-f0-9]{64}$/.test(attempt_id), 'INVALID_IMAGE_ATTEMPT');
      ensure(object(job) && job.attempt_id === attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
      ensure(Object.hasOwn(IMAGE_TRANSITIONS, job.state), 'INVALID_IMAGE_STATE');
      if (job.id !== undefined) ensure(Number.isSafeInteger(job.id) && job.id > 0, 'INVALID_IMAGE_JOB_ID');
      if (job.state === 'NOT_SUBMITTED' && job.id !== undefined) throw new PluginError('IMAGE_ATTEMPT_CONFLICT', 409);
      await this.credentials.modifyRecord(this.recordKey, async record => {
        const current = record?.kind === 'grant' ? record.payload : null;
        if (!current || !expected || !text(expected.api_key, 8192) || !Number.isSafeInteger(expected.device_id) || expected.device_id <= 0 || identity(current) !== identity(expected)) {
          throw new PluginError('CONNECTION_CHANGED', 409);
        }
        const attempts = object(current.image_attempts) ? current.image_attempts : {};
        const old = attempts[attempt_id];
        // A read must not create/rebind another device's local reservation.
        if (!old) return undefined;
        ensure(old.attempt_id === attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
        if (job.kind && (old.kind ?? 'image') !== job.kind) throw new PluginError('MEDIA_ATTEMPT_KIND_MISMATCH', 409);
        if (!Object.hasOwn(IMAGE_TRANSITIONS, old.state) || !IMAGE_TRANSITIONS[old.state].includes(job.state) ||
          job.state === 'NOT_SUBMITTED' && old.id !== undefined ||
          old.id !== undefined && job.id !== undefined && old.id !== job.id) throw new PluginError('IMAGE_ATTEMPT_CONFLICT', 409);
        const id = job.id ?? old.id;
        return { ...record, payload: { ...current, image_attempts: { ...attempts,
          [attempt_id]: { ...old, state: job.state, ...(id !== undefined ? { id } : {}), updated_at: this.clock() } } } };
      });
    });
  }
  forget(api) {
    return this.mutate(async () => {
      this.localResetConfirmation = null;
      const current = await this.record();
      if (!current) throw new PluginError('NOT_CONNECTED', 401);
      if (current.mode) throw new PluginError('DEVICE_REQUIRED', 403);
      if (!api || typeof api.request !== 'function') throw new PluginError('REVOKE_UNKNOWN', 503);
      let response;
      try {
        response = await api.request(PATHS.revoke, { method: 'POST', body: {}, signal: undefined, expected: current });
      } catch (error) {
        // Unknown server outcome is dangerous: retain the credential for retry.
        throw new PluginError(error instanceof PluginError ? error.code : 'REVOKE_UNKNOWN', error?.status ?? 503);
      }
      const result = unwrap(response);
      ensure(result.revoked === true && Number.isSafeInteger(result.device_id) && result.device_id > 0 &&
        result.device_id === current.device_id, 'REVOKE_NOT_CONFIRMED');
      const latest = await this.record();
      ensure(latest?.api_key === current.api_key && latest?.device_id === current.device_id, 'CONNECTION_CHANGED');
      await this.credentials.deleteRecord(this.recordKey);
      return { server_revoked: true, revoke_status: 'REVOKED', device_id: result.device_id };
    });
  }
  prepareLocalReset() {
    return this.mutate(async () => {
      const current = await this.record();
      if (!current) throw new PluginError('NOT_CONNECTED', 401);
      if (current.mode) throw new PluginError('DEVICE_REQUIRED', 403);
      const confirmation = randomBytes(24).toString('base64url');
      const expires_at = this.clock() + LOCAL_RESET_TTL;
      this.localResetConfirmation = { confirmation, expires_at, identity: identity(current) };
      return { confirmation, expires_at, local_only: true, server_revoked: false, revoke_status: 'UNKNOWN' };
    });
  }
  cancelLocalReset({ confirmation } = {}) {
    const pending = this.localResetConfirmation;
    if (pending && pending.confirmation !== confirmation) throw new PluginError('LOCAL_RESET_CONFIRMATION_REQUIRED', 409);
    this.localResetConfirmation = null;
    return { cancelled: true };
  }
  async localReset({ confirmation, acknowledge_revocation_unknown } = {}, beforeDelete = () => {}) {
    const pending = this.localResetConfirmation;
    if (!pending || pending.confirmation !== confirmation || this.clock() >= pending.expires_at) {
      if (pending && this.clock() >= pending.expires_at) this.localResetConfirmation = null;
      throw new PluginError('LOCAL_RESET_CONFIRMATION_REQUIRED', 409);
    }
    if (acknowledge_revocation_unknown !== true) throw new PluginError('REVOCATION_UNKNOWN_ACK_REQUIRED', 409);
    // Consume before any await: double submissions and failed deletes need a new review.
    this.localResetConfirmation = null;
    // Invalidate any device redemption before queuing the delete. A store that
    // was already queued runs first and is checked against the reviewed grant.
    beforeDelete();
    return this.mutate(async () => {
      const current = await this.record();
      if (!current || identity(current) !== pending.identity) throw new PluginError('CONNECTION_CHANGED', 409);
      try { await this.credentials.deleteRecord(this.recordKey); }
      catch { throw new PluginError('LOCAL_RESET_FAILED', 503); }
      // This action deliberately makes no claim about the server-side grant.
      return { local_only: true, local_forgotten: true, server_revoked: false, revoke_status: 'UNKNOWN',
        revocation_check_required: true, rebind_required: true };
    });
  }
}
