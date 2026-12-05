import { createHash, randomBytes } from 'node:crypto';
import { PATHS, PluginError, text, object, unwrap, ensure } from './contract.js';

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
const identity = grant => createHash('sha256').update(JSON.stringify([grant.api_key, grant.device_id])).digest('hex');

// Only this module touches a credentials record. No env fallback or file access.
export class Vault {
  constructor(credentials, recordKey, clock = () => Date.now()) {
    this.credentials = credentials; this.recordKey = recordKey; this.clock = clock;
    this.localResetConfirmation = null; this.mutating = Promise.resolve();
  }
  async record() {
    const r = await this.credentials.readRecord(this.recordKey);
    return r?.kind === 'grant' && object(r.payload) && text(r.payload.api_key, 8192) ? r.payload : undefined;
  }
  async key() { const r = await this.record(); if (!r) throw new PluginError('NOT_CONNECTED', 401); return r.api_key; }
  async boundKey(expected) {
    const current = await this.record();
    if (!current || identity(current) !== identity(expected)) throw new PluginError('CONNECTION_CHANGED', 409);
    return current.api_key;
  }
  async configured() { return Boolean(await this.record()); }
  async connectionIdentity() { const record = await this.record(); return record ? identity(record) : null; }
  async imageAttempts() {
    const record = await this.record();
    return Object.values(object(record?.image_attempts) ? record.image_attempts : {}).map(({ attempt_id, state, id, created_at, updated_at }) =>
      ({ attempt_id, state, ...(id ? { id } : {}), created_at, ...(updated_at ? { updated_at } : {}), replay_blocked: true }));
  }
  mutate(operation) {
    // Serialize this plugin's grant writes/deletes across the asynchronous steps.
    const result = this.mutating.then(operation);
    this.mutating = result.catch(() => {});
    return result;
  }
  async store(api_key, device_id) {
    if (!text(api_key, 8192) || !Number.isSafeInteger(device_id) || device_id <= 0) throw new PluginError('INVALID_GRANT', 502);
    return this.mutate(async () => {
      this.localResetConfirmation = null;
      await this.credentials.modifyRecord(this.recordKey, async () => ({ kind: 'grant', payload: { api_key, device_id } }));
    });
  }
  reserveImageAttempt(attempt_id, request_hash, expected, intent_hash) {
    ensure([attempt_id, request_hash, intent_hash].every(hash => /^[a-f0-9]{64}$/.test(hash)), 'INVALID_IMAGE_ATTEMPT');
    return this.mutate(async () => {
      let result;
      await this.credentials.modifyRecord(this.recordKey, async record => {
        const current = record?.kind === 'grant' ? record.payload : null;
        ensure(current && identity(current) === identity(expected), 'CONNECTION_CHANGED');
        const attempts = object(current.image_attempts) ? current.image_attempts : {};
        const prior = Object.values(attempts).find(item => item.intent_hash === intent_hash);
        if (prior) {
          ensure(prior.request_hash === request_hash, 'IMAGE_INTENT_CONFLICT');
          const { request_hash: _request, intent_hash: _intent, ...attempt } = prior;
          result = { created: false, attempt }; return record;
        }
        ensure(!Object.values(attempts).some(item => ['UNKNOWN', 'DISPATCHING'].includes(item.state)), 'IMAGE_UNKNOWN_ATTEMPT_FROZEN');
        ensure(Object.keys(attempts).length < 512, 'IMAGE_ATTEMPT_CAPACITY');
        const attempt = { attempt_id, request_hash, intent_hash, state: 'UNKNOWN', created_at: this.clock() };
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
      if (!api || typeof api.request !== 'function') throw new PluginError('REVOKE_UNKNOWN', 503);
      let response;
      try {
        response = await api.request(PATHS.revoke, { method: 'POST', body: {}, signal: undefined });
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
