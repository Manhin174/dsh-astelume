import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DeviceFlow } from '../src/device.js';

const validStart = { device_code: 'd'.repeat(43), user_code: 'ABCD-1234', verification_uri: 'https://astelume.cc.cd/dsh/authorize', expires_in: 600, interval: 5 };

test('device start is single-flight, nonce remains Host-only and poll binds PKCE', async () => {
  let complete; let startBody; let pollBody; let starts = 0; let polls = 0; let now = 0;
  const api = { keyRequest: async (path, body) => {
    if (path.endsWith('/start')) { starts++; startBody = body; return new Promise(resolve => { complete = resolve; }); }
    polls++; pollBody = body; return { status: 'slowdown', interval: 9 };
  } };
  const flow = new DeviceFlow(api, { store: async () => {} }, async () => {}, () => now);
  const a = flow.start(); const b = flow.start(); complete(validStart);
  assert.deepEqual(await a, await b); assert.equal(starts, 1);
  assert.deepEqual(Object.keys(startBody).sort(), ['client_nonce', 'code_challenge', 'device_name']);
  assert.match(startBody.client_nonce, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(Object.hasOwn(flow.view(), 'client_nonce'), false);
  assert.equal(Object.hasOwn(flow.view(), 'device_code'), false);
  assert.equal(Object.hasOwn(flow.view(), 'code_verifier'), false);
  flow.pending.next = now; await flow.poll();
  assert.deepEqual(Object.keys(pollBody).sort(), ['code_verifier', 'device_code']);
  assert.equal(createHash('sha256').update(pollBody.code_verifier).digest('base64url'), startBody.code_challenge);
  assert.equal(polls, 1); assert.equal(flow.pending.interval, 9); flow.dispose();
});

test('device approval stores backend api_key once; unknown storage is not redeemed again', async () => {
  let stored; let polls = 0; const now = 10000;
  const api = { keyRequest: async () => { polls++; return { status: 'approved', api_key: 'sk-dsh-unit-only', device_id: 42 }; } };
  const flow = new DeviceFlow(api, { store: async (...args) => { stored = args; throw Error('storage'); } }, async () => {}, () => now);
  flow.pending = { device_code: validStart.device_code, code_verifier: 'v'.repeat(43), user_code: 'code', verification_uri: 'https://astelume.cc.cd/', expires_at: now + 10000, interval: 1, next: now, status: 'pending' };
  await flow.poll(); await flow.poll();
  assert.deepEqual(stored, ['sk-dsh-unit-only', 42]);
  assert.equal(flow.pending, null); assert.equal(flow.failure, 'CREDENTIAL_STORE_FAILED'); assert.equal(polls, 1);
});

test('expired flow never sends a poll and cancellation invalidates late starts', async () => {
  const now = 1000; let calls = 0;
  const expired = new DeviceFlow({ keyRequest: async () => { calls++; } }, {}, () => {}, () => now);
  expired.pending = { expires_at: now, next: now }; await expired.poll();
  assert.equal(expired.failure, 'DEVICE_EXPIRED'); assert.equal(calls, 0);
  let complete;
  const flow = new DeviceFlow({ keyRequest: () => new Promise(resolve => { complete = resolve; }) }, {}, () => {}, () => now);
  const started = flow.start(); flow.cancel(); complete(validStart);
  await assert.rejects(started, /CANCELLED/); assert.equal(flow.pending, null);
});
