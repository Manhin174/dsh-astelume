import test from 'node:test';
import assert from 'node:assert/strict';
import { Vault } from '../src/vault.js';

const key = 'record';
function credentials(initial) {
  let value = initial;
  return { readRecord: async () => value, deleteRecord: async () => { value = undefined; }, modifyRecord: async (_, fn) => { value = await fn(value); return value; }, get value() { return value; } };
}

test('forget revokes before deleting credential', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  const calls = [];
  let deleted = false;
  const originalDelete = c.deleteRecord;
  c.deleteRecord = async (...args) => { calls.push(['delete']); deleted = true; return originalDelete(...args); };
  const vault = new Vault(c, key);
  const result = await vault.forget({ request: async (path, options) => { calls.push(['revoke', path, options]); return { success: true, data: { revoked: true, device_id: 9 } }; } });
  assert.equal(result.server_revoked, true); assert.equal(c.value, undefined); assert.equal(calls[0][1], '/api/astelume/dsh/device/revoke');
  assert.equal(deleted, true); assert.deepEqual(calls.map(call => call[0]), ['revoke', 'delete']);
});

test('unknown revoke keeps credential', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  await assert.rejects(() => new Vault(c, key).forget({ request: async () => { throw new Error('timeout'); } }), /REVOKE_UNKNOWN/);
  assert.ok(c.value);
});
