import test from 'node:test';
import assert from 'node:assert/strict';
import { Vault } from '../src/vault.js';
import { PluginError } from '../src/contract.js';

const key = 'record';
function credentials(initial) {
  let value = initial;
  return { readRecord: async () => value, deleteRecord: async () => { value = undefined; }, modifyRecord: async (_, fn) => {
    const next = await fn(value); if (next !== undefined) value = next; return value;
  }, get value() { return value; } };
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

test('local reset requires explicit unknown-revocation acknowledgement and separate confirmation', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  let beforeDeletes = 0; const vault = new Vault(c, key, () => 1000);
  const review = await vault.prepareLocalReset();
  assert.equal(review.local_only, true); assert.equal(review.server_revoked, false); assert.equal(review.revoke_status, 'UNKNOWN');
  await assert.rejects(() => vault.localReset({ confirmation: review.confirmation }), /REVOCATION_UNKNOWN_ACK_REQUIRED/);
  assert.ok(c.value); assert.equal(beforeDeletes, 0);
  const result = await vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true }, () => { beforeDeletes++; });
  assert.equal(beforeDeletes, 1); assert.equal(result.local_forgotten, true); assert.equal(result.revocation_check_required, true);
  assert.equal(c.value, undefined);
});

test('local reset cancel preserves credential and consumes confirmation', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  const vault = new Vault(c, key, () => 1000); const review = await vault.prepareLocalReset();
  assert.deepEqual(vault.cancelLocalReset({ confirmation: review.confirmation }), { cancelled: true });
  assert.ok(c.value);
  await assert.rejects(() => vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true }), /LOCAL_RESET_CONFIRMATION_REQUIRED/);
});

test('local reset confirmation expires and local delete errors stay explicit', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  let now = 1000; const vault = new Vault(c, key, () => now); const review = await vault.prepareLocalReset();
  now += 5 * 60 * 1000;
  await assert.rejects(() => vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true }), /LOCAL_RESET_CONFIRMATION_REQUIRED/);
  assert.ok(c.value);

  now = 1000; const failing = credentials({ kind: 'grant', payload: { api_key: 'sk-secret', device_id: 9 } });
  failing.deleteRecord = async () => { throw new Error('local storage unavailable'); };
  const failedVault = new Vault(failing, key, () => now); const failedReview = await failedVault.prepareLocalReset();
  await assert.rejects(() => failedVault.localReset({ confirmation: failedReview.confirmation, acknowledge_revocation_unknown: true }), /LOCAL_RESET_FAILED/);
  assert.ok(failing.value);
});

for (const [label, api] of [
  ['missing transport', null],
  ['authorization denied', { request: async () => { throw new PluginError('AUTH_REQUIRED', 401); } }],
  ['false revoke', { request: async () => ({ revoked: false, device_id: 9 }) }],
  ['wrong device', { request: async () => ({ revoked: true, device_id: 10 }) }],
  ['malformed response', { request: async () => null }],
]) test(`default forget retains local grant on ${label}`, async () => {
  const initial = { kind: 'grant', payload: { api_key: 'unit-only-grant', device_id: 9 } };
  const c = credentials(initial); const vault = new Vault(c, key);
  await assert.rejects(() => vault.forget(api)); assert.equal(c.value, initial);
});

test('unknown revoke never upgrades into local reset even after a previous review', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-grant', device_id: 9 } }); const vault = new Vault(c, key);
  const review = await vault.prepareLocalReset();
  await assert.rejects(() => vault.forget({ request: async () => { throw new PluginError('AUTH_REQUIRED', 401); } }), /AUTH_REQUIRED/);
  await assert.rejects(() => vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true }), /LOCAL_RESET_CONFIRMATION_REQUIRED/);
  assert.ok(c.value);
});

test('same-plugin replacement queued before confirmation cannot be silently deleted', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-grant', device_id: 9 } }); const vault = new Vault(c, key);
  const review = await vault.prepareLocalReset();
  const storing = vault.store('unit-only-replacement', 10);
  const reset = vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true });
  await storing; await assert.rejects(() => reset, /CONNECTION_CHANGED/);
  assert.equal(c.value.payload.api_key, 'unit-only-replacement');
});

test('revoke refuses local delete when the credential changes during server confirmation', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-grant', device_id: 9 } }); const vault = new Vault(c, key);
  await assert.rejects(() => vault.forget({ request: async () => {
    await c.modifyRecord(key, async () => ({ kind: 'grant', payload: { api_key: 'unit-only-replacement', device_id: 10 } }));
    return { revoked: true, device_id: 9 };
  } }), /CONNECTION_CHANGED/);
  assert.equal(c.value.payload.device_id, 10);
});

test('local reset cancellation cannot invalidate another review and missing grants fail closed', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-grant', device_id: 9 } }); const vault = new Vault(c, key);
  const review = await vault.prepareLocalReset();
  assert.throws(() => vault.cancelLocalReset({ confirmation: 'wrong' }), /LOCAL_RESET_CONFIRMATION_REQUIRED/);
  const result = await vault.localReset({ confirmation: review.confirmation, acknowledge_revocation_unknown: true });
  assert.equal(result.local_forgotten, true);
  await assert.rejects(() => vault.prepareLocalReset(), /NOT_CONNECTED/);
  await assert.rejects(() => vault.forget({ request: async () => {} }), /NOT_CONNECTED/);
});

const attemptHash = 'a'.repeat(64); const requestHash = 'b'.repeat(64); const intentHash = 'c'.repeat(64);
async function reservedFixture() {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-image-grant', device_id: 9 } });
  const vault = new Vault(c, key, () => 1000); const grant = await vault.record();
  await vault.reserveImageAttempt(attemptHash, requestHash, grant, intentHash);
  return { c, vault, grant };
}

test('no-job evidence updates only the existing durable reservation and keeps old intent blocked', async () => {
  const { c, vault, grant } = await reservedFixture();
  await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, grant);
  const persisted = JSON.parse(JSON.stringify(c.value)); const restarted = new Vault(credentials(persisted), key, () => 2000);
  assert.deepEqual(await restarted.imageAttempts(), [{ attempt_id: attemptHash, state: 'NOT_SUBMITTED', created_at: 1000, updated_at: 1000, replay_blocked: true }]);
  assert.equal(Object.hasOwn(persisted.payload.image_attempts[attemptHash], 'id'), false);
  const repeated = await restarted.reserveImageAttempt('d'.repeat(64), requestHash, grant, intentHash);
  assert.equal(repeated.created, false); assert.equal(repeated.attempt.attempt_id, attemptHash); assert.equal(repeated.attempt.state, 'NOT_SUBMITTED');
  assert.equal(Object.keys((await restarted.record()).image_attempts).length, 1);
});

test('observation validates hash/state/id and requires the expected current owner before mutating', async () => {
  const { c, vault, grant } = await reservedFixture(); const before = structuredClone(c.value);
  for (const [attempt, observation, expected, error] of [
    ['invalid', { attempt_id: 'invalid', state: 'UNKNOWN' }, grant, /INVALID_IMAGE_ATTEMPT/],
    [attemptHash, { attempt_id: 'd'.repeat(64), state: 'NOT_SUBMITTED' }, grant, /IMAGE_ATTEMPT_MISMATCH/],
    [attemptHash, { attempt_id: attemptHash, state: 'bogus' }, grant, /INVALID_IMAGE_STATE/],
    [attemptHash, { attempt_id: attemptHash, state: 'RUNNING', id: -1 }, grant, /INVALID_IMAGE_JOB_ID/],
    [attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, undefined, /CONNECTION_CHANGED/],
    [attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, { ...grant, api_key: 'unit-only-other' }, /CONNECTION_CHANGED/],
    [attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, { ...grant, device_id: 10 }, /CONNECTION_CHANGED/],
  ]) {
    await assert.rejects(() => vault.observeImageAttempt(attempt, observation, expected), error); assert.deepEqual(c.value, before);
  }
  await c.deleteRecord(key);
  await assert.rejects(() => vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, grant), /CONNECTION_CHANGED/);
  assert.equal(c.value, undefined);
});

test('unreserved evidence does not create or rebind any record', async () => {
  const c = credentials({ kind: 'grant', payload: { api_key: 'unit-only-image-grant', device_id: 9 } }); const vault = new Vault(c, key);
  const original = c.value; const grant = await vault.record();
  await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, grant);
  assert.equal(c.value, original); assert.deepEqual(await vault.imageAttempts(), []);
});

for (const state of ['SUBMITTED', 'RUNNING', 'SUCCESS', 'COMPLETED', 'FAILED', 'NOT_SUBMITTED']) {
  test(`late observations cannot regress ${state} or clear an existing job id`, async () => {
    const { c, vault, grant } = await reservedFixture(); const id = state === 'NOT_SUBMITTED' ? {} : { id: 7 };
    await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state, ...id }, grant);
    // Same-state no-job evidence preserves a known ID, rather than assigning undefined.
    await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state }, grant);
    assert.equal(c.value.payload.image_attempts[attemptHash].id, id.id);
    const before = structuredClone(c.value);
    for (const next of ['UNKNOWN', 'DISPATCHING']) {
      await assert.rejects(() => vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: next }, grant), /IMAGE_ATTEMPT_CONFLICT/);
      assert.deepEqual(c.value, before);
    }
  });
}

test('conflicting terminal states, changed job ids and negative proof after submission stay explicit', async () => {
  for (const [state, next] of [
    ['RUNNING', { state: 'SUBMITTED', id: 7 }], ['RUNNING', { state: 'RUNNING', id: 8 }],
    ['RUNNING', { state: 'NOT_SUBMITTED' }], ['SUCCESS', { state: 'FAILED', id: 7 }],
    ['NOT_SUBMITTED', { state: 'SUCCESS', id: 7 }], ['FAILED', { state: 'RUNNING', id: 7 }],
  ]) {
    const { c, vault, grant } = await reservedFixture();
    await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state, ...(state === 'NOT_SUBMITTED' ? {} : { id: 7 }) }, grant);
    const before = structuredClone(c.value);
    await assert.rejects(() => vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, ...next }, grant), /IMAGE_ATTEMPT_CONFLICT/);
    assert.deepEqual(c.value, before);
  }
});

test('forward job observations retain reservation hashes and accept success aliases', async () => {
  const { c, vault, grant } = await reservedFixture();
  for (const state of ['DISPATCHING', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS']) {
    await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state, id: 7 }, grant);
    const row = c.value.payload.image_attempts[attemptHash];
    assert.equal(row.state, state); assert.equal(row.id, 7); assert.equal(row.intent_hash, intentHash); assert.equal(row.request_hash, requestHash);
  }
});

test('negative proof cannot coexist with a known job id or unlock a frozen unknown attempt', async () => {
  const { c, vault, grant } = await reservedFixture();
  await vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'UNKNOWN', id: 7 }, grant);
  const before = structuredClone(c.value);
  await assert.rejects(() => vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, grant), /IMAGE_ATTEMPT_CONFLICT/);
  assert.deepEqual(c.value, before);
  await assert.rejects(() => vault.reserveImageAttempt('d'.repeat(64), requestHash, grant, 'e'.repeat(64)), /IMAGE_UNKNOWN_ATTEMPT_FROZEN/);
  assert.deepEqual(c.value, before);
});

test('NOT_SUBMITTED carrying a job id is contradictory even without an existing reservation', async () => {
  for (const hasReservation of [false, true]) {
    const { c, vault, grant } = await reservedFixture(); const before = structuredClone(c.value);
    const attempt_id = hasReservation ? attemptHash : 'd'.repeat(64);
    await assert.rejects(() => vault.observeImageAttempt(attempt_id, { attempt_id, state: 'NOT_SUBMITTED', id: 7 }, grant), /IMAGE_ATTEMPT_CONFLICT/);
    assert.deepEqual(c.value, before);
  }
});

test('failed durable observation does not resolve successfully or mutate the reservation', async () => {
  const { c, vault, grant } = await reservedFixture(); const before = structuredClone(c.value);
  c.modifyRecord = async (_, mutate) => { await mutate(structuredClone(c.value)); throw new Error('unit-only storage unavailable'); };
  await assert.rejects(() => vault.observeImageAttempt(attemptHash, { attempt_id: attemptHash, state: 'NOT_SUBMITTED' }, grant), /unit-only storage unavailable/);
  assert.deepEqual(c.value, before); assert.equal((await new Vault(c, key).imageAttempts())[0].state, 'UNKNOWN');
});
