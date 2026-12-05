import { randomBytes, createHash } from 'node:crypto';
import { PATHS, SCOPES, PluginError, ensure, text, safeSiteLink } from './contract.js';

export class DeviceFlow {
  constructor(api, vault, changed = () => {}, clock = () => Date.now()) {
    this.api = api; this.vault = vault; this.changed = changed; this.clock = clock;
    this.pending = null; this.failure = null; this.generation = 0; this.timer = null; this.polling = null; this.starting = null;
  }
  view() {
    const p = this.pending;
    return p ? { user_code: p.user_code, verification_uri: p.verification_uri, expires_at: p.expires_at, interval: p.interval, status: p.status,
      ...(p.requested_scopes ? { requested_scopes: p.requested_scopes } : {}) } : null;
  }
  start(device_name = 'DSH Astelume', scopes) {
    if (this.starting) return this.starting;
    if (this.pending) return Promise.resolve(this.view());
    const attempt = this.startOnce(device_name, scopes);
    this.starting = attempt;
    attempt.finally(() => { if (this.starting === attempt) this.starting = null; }).catch(() => {});
    return attempt;
  }
  async startOnce(device_name, scopes) {
    ensure(text(device_name, 80), 'INVALID_DEVICE_NAME');
    if (scopes !== undefined) ensure(Array.isArray(scopes) && scopes.length > 0 && scopes.length <= SCOPES.length &&
      new Set(scopes).size === scopes.length && scopes.every(scope => SCOPES.includes(scope)), 'INVALID_REQUESTED_SCOPES');
    const generation = ++this.generation;
    const code_verifier = randomBytes(32).toString('base64url');
    const code_challenge = createHash('sha256').update(code_verifier).digest('base64url');
    const client_nonce = randomBytes(24).toString('base64url');
    const controller = new AbortController(); this.startController = controller;
    try {
      const result = await this.api.keyRequest(PATHS.start, { device_name, code_challenge, client_nonce, ...(scopes !== undefined ? { scopes } : {}) }, controller.signal);
      if (generation !== this.generation) throw new PluginError('CANCELLED', 499);
      ensure(text(result.device_code, 2048) && text(result.user_code, 80), 'INVALID_DEVICE_RESPONSE');
      ensure(Number.isInteger(result.expires_in) && result.expires_in > 0 && result.expires_in <= 3600, 'INVALID_DEVICE_EXPIRY');
      ensure(Number.isInteger(result.interval) && result.interval >= 1 && result.interval <= 300, 'INVALID_POLL_INTERVAL');
      const verification_uri = safeSiteLink(result.verification_uri, null);
      ensure(verification_uri, 'INVALID_VERIFICATION_URI');
      this.pending = { device_code: result.device_code, code_verifier, user_code: result.user_code, verification_uri,
        expires_at: this.clock() + result.expires_in * 1000, interval: result.interval, status: 'pending', next: this.clock() + result.interval * 1000,
        ...(scopes !== undefined ? { requested_scopes: [...scopes] } : {}) };
      this.failure = null; this.schedule(); return this.view();
    } catch (error) {
      if (generation === this.generation) this.failure = error instanceof PluginError ? error.code : 'DEVICE_START_FAILED';
      throw error instanceof PluginError ? error : new PluginError('DEVICE_START_FAILED', 503);
    } finally { if (this.startController === controller) this.startController = null; }
  }
  schedule() {
    clearTimeout(this.timer);
    if (!this.pending) return;
    this.timer = setTimeout(() => { this.poll().catch(() => {}); }, Math.max(0, Math.min(this.pending.next, this.pending.expires_at) - this.clock()));
    this.timer.unref?.();
  }
  poll() {
    if (this.polling) return this.polling;
    const attempt = this.pollOnce(); this.polling = attempt;
    attempt.finally(() => { if (this.polling === attempt) this.polling = null; }).catch(() => {});
    return attempt;
  }
  async pollOnce() {
    const p = this.pending; if (!p) return;
    if (this.clock() >= p.expires_at) { this.cancel(); this.failure = 'DEVICE_EXPIRED'; return; }
    if (this.clock() < p.next) { this.schedule(); return; }
    const generation = this.generation;
    const controller = new AbortController(); this.pollController = controller;
    try {
      // Poll accepts exactly these two fields; the nonce is unique to start.
      const r = await this.api.keyRequest(PATHS.poll, { device_code: p.device_code, code_verifier: p.code_verifier }, controller.signal);
      if (generation !== this.generation) return;
      if (r.status === 'pending' || r.status === 'slowdown') {
        if (r.interval !== undefined) ensure(Number.isInteger(r.interval) && r.interval >= 1 && r.interval <= 300, 'INVALID_POLL_INTERVAL');
        p.interval = Math.max(p.interval, r.interval ?? Math.min(300, r.status === 'slowdown' ? p.interval + 5 : p.interval));
        p.status = r.status; p.next = this.clock() + p.interval * 1000; this.schedule(); return;
      }
      if (r.status !== 'approved') throw new PluginError(r.status === 'expired' ? 'DEVICE_EXPIRED' : r.status === 'denied' ? 'DEVICE_DENIED' : 'INVALID_POLL_RESPONSE', 502);
      // Redemption is single-use. Network/storage unknowns are never replayed.
      clearTimeout(this.timer); this.pending = null;
      await this.vault.store(r.api_key, r.device_id);
      await this.changed();
    } catch (error) {
      if (generation !== this.generation) return;
      this.failure = error instanceof PluginError ? error.code : 'CREDENTIAL_STORE_FAILED';
      this.pending = null; clearTimeout(this.timer);
    } finally { if (this.pollController === controller) this.pollController = null; }
  }
  cancel() {
    ++this.generation; clearTimeout(this.timer); this.startController?.abort(); this.pollController?.abort(); this.pending = null;
  }
  dispose() { this.cancel(); }
}
