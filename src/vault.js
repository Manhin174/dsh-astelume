import { PATHS, PluginError, text, object, unwrap, ensure } from './contract.js';

// Only this module touches a credentials record. No env fallback or file access.
export class Vault {
  constructor(credentials, recordKey) { this.credentials = credentials; this.recordKey = recordKey; }
  async record() {
    const r = await this.credentials.readRecord(this.recordKey);
    return r?.kind === 'grant' && object(r.payload) && text(r.payload.api_key, 8192) ? r.payload : undefined;
  }
  async key() { const r = await this.record(); if (!r) throw new PluginError('NOT_CONNECTED', 401); return r.api_key; }
  async configured() { return Boolean(await this.record()); }
  async store(api_key, device_id) {
    if (!text(api_key, 8192) || !Number.isSafeInteger(device_id) || device_id <= 0) throw new PluginError('INVALID_GRANT', 502);
    await this.credentials.modifyRecord(this.recordKey, async () => ({ kind: 'grant', payload: { api_key, device_id } }));
  }
  async forget(api) {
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
  }
}
