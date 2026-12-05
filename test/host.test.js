import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryFixture } from './recovery-fixture.js';
import { SiteApi } from '../src/http.js';
import { PATHS } from '../src/contract.js';

for (const status of [401, 403, 503]) test(`failed revoke ${status} retains grant and never silently resets`, async t => {
  const f = recoveryFixture({ revokeStatus: status }); t.after(() => f.dispose());
  const result = await f.call('forget', { body: { local_only: true, force: true, acknowledge_revocation_unknown: true } });
  assert.equal(result.statusCode, status); assert.equal(result.json.error, status === 503 ? 'UPSTREAM_FAILURE' : 'AUTH_REQUIRED');
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 0); assert.equal(f.syncs, 0);
  assert.equal(f.state.config.version, 4);
  const start = await f.call('start'); assert.equal(start.json.error, 'ALREADY_CONNECTED'); assert.equal(f.starts, 0);
});

test('default forget still confirms server revoke before local delete', async t => {
  const f = recoveryFixture({ revokeStatus: 200 }); t.after(() => f.dispose());
  const result = await f.call('forget');
  assert.equal(result.statusCode, 200); assert.equal(result.json.server_revoked, true); assert.equal(result.json.revoke_status, 'REVOKED');
  assert.equal(result.json.connected, false); assert.equal(f.record, undefined); assert.equal(f.deletes, 1); assert.equal(f.syncs, 1);
  assert.deepEqual(f.requests, [{ path: PATHS.revoke, method: 'POST' }]);
});

test('explicit local review and acknowledgement unblock new device authorization without server claim', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  assert.equal((await f.call('forget')).json.error, 'AUTH_REQUIRED'); const before = f.requests.length;
  const review = (await f.call('local-reset/prepare')).json;
  assert.deepEqual(Object.keys(review).sort(), ['confirmation', 'expires_at', 'local_only', 'revoke_status', 'server_revoked']);
  assert.equal(f.requests.length, before); assert.equal(f.record, f.initial);
  const withoutAck = await f.call('local-reset/confirm', { body: { confirmation: review.confirmation } });
  assert.equal(withoutAck.json.error, 'REVOCATION_UNKNOWN_ACK_REQUIRED'); assert.equal(f.deletes, 0);
  const result = await f.call('local-reset/confirm', { body: { confirmation: review.confirmation, acknowledge_revocation_unknown: true } });
  assert.equal(result.statusCode, 200);
  for (const field of ['local_only', 'local_forgotten', 'revocation_check_required', 'rebind_required']) assert.equal(result.json[field], true);
  assert.equal(result.json.server_revoked, false); assert.equal(result.json.revoke_status, 'UNKNOWN'); assert.equal(result.json.connected, false);
  assert.equal(f.record, undefined); assert.equal(f.state.config, null); assert.equal(f.state.account, null); assert.equal(f.state.routing, null);
  assert.equal(f.syncs, 1); assert.equal(f.deletes, 1); assert.equal(f.requests.length, before); assert.equal(f.starts, 0);
  assert.doesNotMatch(JSON.stringify(result.json), /unit-only-stale-grant|api_key|confirmation/);
  const rebound = await f.call('start');
  assert.equal(rebound.statusCode, 200); assert.equal(rebound.json.pending.user_code, 'TEST-1234'); assert.equal(f.starts, 1);
  const replay = await f.call('local-reset/confirm', { body: { confirmation: review.confirmation, acknowledge_revocation_unknown: true } });
  assert.equal(replay.json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED'); assert.equal(f.deletes, 1);
});

test('cancel, unknown confirmation and expiry retain credential and cached state', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  const review = (await f.call('local-reset/prepare')).json;
  assert.equal((await f.call('local-reset/confirm', { body: { confirmation: 'wrong', acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');
  assert.equal((await f.call('local-reset/cancel', { body: { confirmation: review.confirmation } })).json.cancelled, true);
  assert.equal((await f.call('local-reset/confirm', { body: { confirmation: review.confirmation, acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');
  const expiring = (await f.call('local-reset/prepare')).json; f.advance(5 * 60 * 1000);
  assert.equal((await f.call('local-reset/confirm', { body: { confirmation: expiring.confirmation, acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 0); assert.equal(f.syncs, 0); assert.equal(f.requests.length, 0);
  assert.equal(f.state.config.version, 4);
});

test('replacement grant invalidates review and is never deleted', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  const review = (await f.call('local-reset/prepare')).json;
  const replacement = { kind: 'grant', payload: { api_key: 'unit-only-replacement', device_id: 12 } }; f.changeRecord(replacement);
  const result = await f.call('local-reset/confirm', { body: { confirmation: review.confirmation, acknowledge_revocation_unknown: true } });
  assert.equal(result.json.error, 'CONNECTION_CHANGED'); assert.equal(f.record, replacement); assert.equal(f.deletes, 0);
});

test('local delete failure is sanitized, not retried, and never reported as disconnected', async t => {
  const f = recoveryFixture({ deleteError: true }); t.after(() => f.dispose());
  const review = (await f.call('local-reset/prepare')).json;
  const body = { confirmation: review.confirmation, acknowledge_revocation_unknown: true };
  const result = await f.call('local-reset/confirm', { body });
  assert.equal(result.statusCode, 503); assert.deepEqual(result.json, { error: 'LOCAL_RESET_FAILED' });
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 1); assert.equal(f.syncs, 0); assert.equal(f.state.config.version, 4);
  assert.equal((await f.call('local-reset/confirm', { body })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED'); assert.equal(f.deletes, 1);
});

test('recovery routes retain host admission, origin, action-header, method and JSON guards', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  f.deny(401); assert.equal((await f.call('local-reset/prepare')).json.error, 'HOST_ACCESS_DENIED'); f.deny(undefined);
  assert.equal((await f.call('local-reset/prepare', { headers: { origin: 'https://invalid.example' } })).json.error, 'ORIGIN_REJECTED');
  assert.equal((await f.call('local-reset/prepare', { headers: { 'x-astelume-action': undefined } })).json.error, 'ACTION_HEADER_REQUIRED');
  assert.equal((await f.call('local-reset/prepare', { method: 'GET' })).json.error, 'METHOD_NOT_ALLOWED');
  assert.equal((await f.call('local-reset/prepare', { body: '[]' })).json.error, 'INVALID_JSON');
  assert.equal(f.record, f.initial); assert.equal(f.deletes, 0); assert.equal(f.requests.length, 0);
});

test('new preparation replaces old review and duplicate confirmation deletes at most once', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  const old = (await f.call('local-reset/prepare')).json; const current = (await f.call('local-reset/prepare')).json;
  assert.notEqual(old.confirmation, current.confirmation);
  assert.equal((await f.call('local-reset/confirm', { body: { confirmation: old.confirmation, acknowledge_revocation_unknown: true } })).json.error, 'LOCAL_RESET_CONFIRMATION_REQUIRED');
  const body = { confirmation: current.confirmation, acknowledge_revocation_unknown: true };
  const results = await Promise.all([f.call('local-reset/confirm', { body }), f.call('local-reset/confirm', { body })]);
  assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 409]); assert.equal(f.deletes, 1);
});

test('Host confirmation enables image preferences once and remains user- and grant-bound', async t => {
  const f = recoveryFixture(); t.after(() => f.dispose());
  const posts = [];
  let scopes = ['media'];
  let version = 8;
  let losePut = false;
  const expires_at = Math.floor(Date.now() / 1000) + 600;
  let saved = { enabled_models: null, selection: null, image_generation: false };
  const config = { ...saved, image_generation: true };
  const ok = data => Response.json({ success: true, data });
  f.state.api = new SiteApi(f.vault, async (address, { method, body, headers }) => {
    const path = new URL(address).pathname;
    if (path === PATHS.deviceStatus) return ok({ device_id: headers.authorization.endsWith('replacement') ? 12 : 9, scopes, expires_at, requires_reauthorization: false });
    if (path === PATHS.imageCatalog) return ok([{ id: 'img-1', kind: 'image', model: 'image-fixture', group: 'safe', mode: 'generate',
      sizes: ['1024x1024'], pricing_mode: 'native_usage', valid_until: expires_at }]);
    if (path === PATHS.routing) return ok({ version: 0, legacy: true, policy: null });
    if (path === PATHS.catalog) return Response.json({ error: { code: 'ASTELUME_PROTOCOL_UNSUPPORTED', type: 'invalid_request_error' } }, { status: 403 });
    if (path === PATHS.config && method === 'PUT') {
      const write = JSON.parse(body); posts.push(write);
      if (losePut) throw new Error('synthetic unknown preference result');
      saved = write.config; return ok({ version: ++version, config: saved });
    }
    if (path === PATHS.config) return ok({ version, config: saved });
    return Response.json({ success: false, code: 'DSH_SCOPE_REQUIRED' }, { status: 403 });
  });
  const confirm = body => f.call('config', { method: 'PUT', body: { version, config, ...body } });
  let connection;
  const prepare = () => f.call('image-enable/prepare', { body: { version, config: saved, connection } });
  assert.equal((await prepare()).json.error, 'CATALOG_SCOPE_REQUIRED');
  assert.equal((await confirm({ confirmation: 'fabricated' })).json.error, 'CATALOG_SCOPE_REQUIRED');
  scopes = ['catalog:read', 'media'];
  connection = (await f.call('refresh')).json.preferences_write.connection;
  await assert.rejects(() => f.operations.toolConfig({ version, config }), /USER_IMAGE_ENABLE_REQUIRED/);
  assert.equal((await confirm({})).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED');
  const narrowed = { ...saved, enabled_models: ['image-fixture'] };
  assert.equal((await f.call('image-enable/prepare', { body: { version, connection, config: narrowed } })).json.error, 'IMAGE_ENABLE_PREFERENCES_UNSAVED');
  const cancelled = (await prepare()).json.confirmation;
  assert.equal((await f.call('image-enable/cancel')).statusCode, 200);
  assert.equal((await confirm({ confirmation: cancelled })).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED');

  const prepared = (await prepare()).json;
  assert.equal(prepared.version, 8);
  assert.equal((await confirm({ confirmation: prepared.confirmation, config: { ...narrowed, image_generation: true } })).json.error, 'IMAGE_ENABLE_PREFERENCES_UNSAVED');
  assert.equal(posts.length, 0);
  const stale = (await prepare()).json.confirmation;
  version++; // Another writer, even if the attempted config still equals the saved content.
  assert.equal((await confirm({ confirmation: stale })).json.error, 'VERSION_CONFLICT');
  assert.equal(posts.length, 0);
  const revoked = (await prepare()).json.confirmation;
  scopes = ['catalog:read'];
  assert.equal((await confirm({ confirmation: revoked })).json.error, 'IMAGE_CAPABILITY_NOT_AUTHORIZED');
  scopes = ['catalog:read', 'media'];
  assert.equal((await confirm({ confirmation: revoked })).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED');
  const interrupted = (await prepare()).json.confirmation;
  scopes = ['catalog:read']; await f.call('refresh');
  scopes = ['catalog:read', 'media']; await f.call('refresh');
  assert.equal((await confirm({ confirmation: interrupted })).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED', 'known permission loss invalidates an unused review');
  assert.equal(posts.length, 0);

  const old = (await prepare()).json.confirmation;
  assert.equal(typeof old, 'string');
  f.changeRecord({ kind: 'grant', payload: { api_key: 'unit-only-replacement', device_id: 12 } });
  assert.equal((await confirm({ confirmation: old })).json.error, 'CONNECTION_CHANGED');
  assert.equal((await prepare()).json.error, 'CONNECTION_CHANGED', 'same version, different device');
  assert.equal(posts.length, 0);
  connection = (await f.call('status')).json.preferences_write.connection;
  losePut = true;
  const unknown = (await prepare()).json.confirmation;
  assert.equal((await confirm({ confirmation: unknown })).json.error, 'NETWORK_UNAVAILABLE');
  assert.equal((await confirm({ confirmation: unknown })).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED');
  assert.deepEqual(posts.splice(0), [{ version: 9, config }]);
  losePut = false;
  const review = (await prepare()).json;
  assert.equal((await confirm({ confirmation: review.confirmation })).statusCode, 200);
  assert.equal((await confirm({ version: 9, confirmation: review.confirmation })).json.error, 'IMAGE_ENABLE_CONFIRMATION_REQUIRED');
  assert.deepEqual(posts, [{ version: 9, config }]);
});
