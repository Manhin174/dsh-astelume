import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { BASE_URL } from '../src/contract.js';
import { advancedFromPrefs, advancedPatch, ADVANCED_DEFAULTS } from '../src/advanced.js';
import { RELEASE_URL, releaseInfo, checkRelease } from '../src/release.js';
import { AstelumeState } from '../src/state.js';
import { recoveryFixture } from './recovery-fixture.js';

const release = (version = '0.4.1') => ({
  version, sha256: 'A1'.repeat(32), commit: 'a'.repeat(40),
  repository: 'https://github.com/Manhin174/dsh-astelume',
  release: 'https://github.com/Manhin174/dsh-astelume/releases/tag/v' + version,
  download: BASE_URL + '/astelume/dsh-astelume-' + version + '.tgz',
});

test('the package is private with optional DSH peers only and a checked-in browser entry point', async () => {
  assert.equal(manifest.version, '0.4.0');
  assert.equal(manifest.private, true);
  assert.equal(manifest.engines.node, '>=24.9.0');
  for (const field of ['dependencies', 'optionalDependencies', 'bundledDependencies', 'publishConfig']) {
    assert.equal(manifest[field], undefined);
  }
  assert.equal(manifest.peerDependencies['dsh-unified-model'], '^0.7.0 || ^0.9.0');
  for (const name of ['credentials', 'llm', 'tools', 'host-webserver']) {
    const key = '@deepseek-ai/dsh-' + name;
    assert.equal(manifest.peerDependencies[key], '^0.2.2-rc.1 || ^0.3.0-alpha.1 || ^0.4.0-alpha.1');
    assert.equal(manifest.peerDependenciesMeta[key].optional, true);
  }
  assert.equal(manifest.exports['./client'], './client.js');
  assert.match(await readFile(new URL('../icon.svg', import.meta.url), 'utf8'), /<svg/);
  for (const name of ['README.md', 'README.zh.md']) {
    const guide = await readFile(new URL('../' + name, import.meta.url), 'utf8');
    const releaseDoc = release(manifest.version);
    const commands = releaseInfo(releaseDoc);
    assert.ok(guide.includes(commands.github) && guide.includes(commands.tgz), name);
    assert.ok(guide.includes(RELEASE_URL) && guide.includes('SHA-256'), name);
    assert.doesNotMatch(guide, /npm (?:i|install|publish)\b|dsh plugin add /);
  }
});

test('the release file list covers the transitive host imports including the DSH Go panels', async () => {
  const visited = new Set();
  async function visit(file) {
    if (visited.has(file) || file === 'package.json') return;
    visited.add(file);
    assert.ok(manifest.files.some(pattern => posix.matchesGlob(file, pattern)), 'Missing from TGZ: ' + file);
    const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    for (const [, child] of source.matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      await visit(posix.join(posix.dirname(file), child));
    }
  }
  await visit(posix.normalize(manifest.main));
  assert.ok(visited.has('src/dsh-go/account-panel.js') && visited.has('src/dsh-go/models-panel.js'));
});

test('update metadata is numeric, stable and pinned to the website and exact GitHub tag', () => {
  for (const [version, available] of [['0.3.99', false], ['0.4.0', false], ['0.4.1', true], ['0.10.0', true], ['1.0.0', true]]) {
    const result = releaseInfo({ ...release(version), github: 'untrusted', command: 'untrusted' });
    assert.deepEqual(result, { current: '0.4.0', version, available, sha256: 'a1'.repeat(32),
      github: 'dsh plugin --profile web add github:Manhin174/dsh-astelume#v' + version,
      tgz: 'dsh plugin --profile web add ' + release(version).download });
  }
  for (const field of ['repository', 'release', 'download', 'sha256']) {
    assert.throws(() => releaseInfo({ ...release(), [field]: 'https://other.invalid/asset' }), { code: 'INVALID_RELEASE' });
  }
  for (const invalid of ['1', '0.4', '01.0.0', '0.4.1-rc.1', '1.0.0+build', '1.2.3 && command', '1.2.3\n', 5, null]) {
    assert.throws(() => releaseInfo(release(invalid)), { code: 'INVALID_RELEASE' });
  }
  assert.throws(() => releaseInfo({ ...release(), sha256: 'a'.repeat(63) }), { code: 'INVALID_RELEASE' });
});

test('only a protected POST checks for updates and a custom account cannot redirect public links', async t => {
  const checked = [], opened = [];
  const f = recoveryFixture({
    releaseFetch: async (url, init) => { checked.push({ url, init }); return Response.json(release()); },
    openBrowser: async (url, base) => { opened.push([url, base]); return { opened: true }; },
  });
  t.after(() => f.dispose());
  f.initial.payload.base_url = 'https://unrelated.invalid';
  await f.call('status');
  for (const name of ['workbench', 'downloads', 'update-check', 'advanced']) {
    assert.equal((await f.call(name, { method: 'GET' })).statusCode, 405);
    const method = name === 'advanced' ? 'PUT' : 'POST';
    assert.equal((await f.call(name, { method, headers: { 'x-astelume-action': '' } })).statusCode, 403);
    assert.equal((await f.call(name, { method, headers: { origin: 'https://other.invalid' } })).statusCode, 403);
  }
  assert.deepEqual(checked, []);
  assert.deepEqual(opened, []);
  const result = await f.call('update-check', { body: { url: 'https://other.invalid' } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.json, releaseInfo(release()));
  assert.equal(checked.length, 1);
  const [{ url, init }] = checked;
  assert.equal(url, 'https://astelume.cc.cd/astelume/dsh-release.json');
  assert.equal(url, RELEASE_URL);
  assert.deepEqual(init.headers, { accept: 'application/json' });
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
  for (const name of ['workbench', 'downloads']) assert.equal((await f.call(name)).statusCode, 200);
  assert.deepEqual(opened, [[BASE_URL + '/client/', BASE_URL], [BASE_URL + '/downloads/client/', BASE_URL]]);
  assert.deepEqual(f.requests, []);
});

test('update checker bounds bytes, refuses redirects, respects shutdown and publishes no raw errors', async () => {
  for (const response of [new Response('not JSON'), new Response(' '.repeat(16384) + JSON.stringify(release())),
    new Response('{}', { status: 503 }), { status: 200, redirected: true }, { status: 200, url: 'https://other.invalid' }]) {
    await assert.rejects(checkRelease(undefined, async () => response), { code: 'INVALID_RELEASE' });
  }
  await assert.rejects(checkRelease(undefined, async () => { throw new Error('private transport details'); }),
    { code: 'UPDATE_CHECK_FAILED', message: 'UPDATE_CHECK_FAILED' });
  let sent = false;
  await assert.rejects(checkRelease(AbortSignal.abort(), async () => { sent = true; }), { code: 'CANCELLED' });
  assert.equal(sent, false);
});

test('local cost settings persist atomically with the credential while model CAS, media flags and health stay separate', async t => {
  const f = recoveryFixture();
  t.after(() => f.dispose());
  f.initial.payload.prefs = { enabled_models: ['model'], version: 7, video_models: ['one'] };
  // A direct key can store these controls without any device API.
  f.initial.payload.mode = 'api_key';
  const api = { bearerModels: async () => ({ data: [{ id: 'model' }] }),
    publicPricing: async () => ({ success: true, data: [{ model_name: 'model', enable_groups: ['group'], supported_endpoint_types: ['openai'] }], group_ratio: { group: 1 } }) };
  f.state.api = api;
  const initial = await f.state.refresh();
  assert.equal(initial.config.version, 7);
  const connection = initial.preferences_write.connection;
  assert.ok(connection);
  assert.deepEqual(initial.advanced, ADVANCED_DEFAULTS);
  f.state.health.record('model', 'group', 65);
  const update = patch => f.call('advanced', { method: 'PUT', body: { connection, ...patch } });
  const writes = await Promise.all([update({ anthropic_cache: false }), update({ auxiliary_economy: false, low_balance_usd: 0 })]);
  for (const saved of writes) assert.equal(saved.statusCode, 200);
  const status = (await f.call('status')).json;
  assert.deepEqual(status.advanced, { anthropic_cache: false, auxiliary_economy: false, low_balance_usd: 0 });
  assert.equal(status.health[0].ttft_ms, 65);
  assert.equal(status.health[0].status, 'green');
  assert.equal(status.config.version, 7);
  assert.deepEqual(f.record.payload.prefs, { ...status.advanced, enabled_models: ['model'], video_models: ['one'], version: 7 });
  const restarted = new AstelumeState(api, f.vault);
  const reloaded = await restarted.refresh();
  assert.deepEqual(reloaded.advanced, status.advanced);
  assert.deepEqual(reloaded.health, []);
  assert.equal((await update({ video_generation: true })).statusCode, 400);
  assert.equal((await update({ connection: 'stale', low_balance_usd: 3 })).statusCode, 409);
  f.changeRecord({ ...f.record, payload: { ...f.record.payload, api_key: 'replacement-fixture' } });
  assert.equal((await update({ low_balance_usd: 3 })).statusCode, 409);
  assert.equal(f.record.payload.prefs.low_balance_usd, 0);
  f.state.clear();
  assert.deepEqual(f.state.view().advanced, ADVANCED_DEFAULTS);
  assert.deepEqual(f.state.view().health, []);
  assert.deepEqual(f.requests, []);
});

test('advanced controls accept just their own fields and recover safe defaults from invalid records', () => {
  for (const bad of [null, [], {}, { connection: 'only' }, { toString: true }, { auxiliary_economy: 1 },
    { anthropic_cache: 'false' }, { low_balance_usd: '1' }, { low_balance_usd: Infinity }, { low_balance_usd: -1 },
    { low_balance_usd: 1000001 }, { api_key: 'unexpected' }, { enabled_models: [] }, { audio_generation: true },
    JSON.parse('{"__proto__":true}')]) {
    assert.throws(() => advancedPatch(bad), { code: 'INVALID_ADVANCED_SETTINGS' });
  }
  assert.deepEqual(advancedFromPrefs({ low_balance_usd: NaN, auxiliary_economy: 'true', anthropic_cache: 0 }), ADVANCED_DEFAULTS);
  assert.deepEqual(advancedPatch({ low_balance_usd: 0.125 }), { low_balance_usd: 0.125 });
});
