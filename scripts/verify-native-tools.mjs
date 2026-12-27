// Optional RC integration check. Supply the node_modules directory of an
// isolated DSH 0.4.0-rc.1 installation, e.g.
// node scripts/verify-native-tools.mjs X:/scratch/dsh-rc/node_modules
// Uses only synthetic operations. No credentials, external hosts or network.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { toolDefinitions } from '../src/tools.js';

if (!process.argv[2]) throw new Error('Usage: node scripts/verify-native-tools.mjs <isolated-node_modules>');
globalThis.fetch = () => { throw new Error('Network is disabled in this check'); };
const root = join(resolve(process.argv[2]), '@deepseek-ai', 'dsh-tools');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@deepseek-ai/dsh-tools');
assert.equal(manifest.version, '0.4.0-rc.1');
const { NativeToolRegistry, ToolExecutionPipeline } = await import(pathToFileURL(join(root, 'lib', 'pipeline.js')));
const { assertObjectJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(join(root, 'lib', 'index.js')));

const digest = createHash('sha256').update('test').digest('hex');
const attachment = { attachmentId: 'sha256:' + digest, name: 'test.mp4', bytes: 4 };
const job = { kind: 'video', state: 'COMPLETED', id: 9, model: 'm', group: 'safe', native_quota: null, files: [{ attachment }] };
const image = { kind: 'image', images: [{ attachment: { ...attachment, mediaType: 'image/png', width: 1, height: 1, name: 'p.png' } }] };
const fake = {
  status: async () => ({ connected: true, catalog: [], config: { version: 4, config: { image_generation: true } } }),
  mediaCatalog: async () => ({ available: true, catalog: [] }),
  imageCatalog: async () => ({ available: true, catalog: [] }),
  mediaGet: async () => job, mediaAttempt: async () => job, videoSubmit: async () => job,
  imageGet: async () => image, imageAttempt: async () => image, imageSubmit: async () => image,
  audioSubmit: async () => ({ ...job, kind: 'audio', files: [{ attachment: { ...attachment, name: 'test.mp3' } }] }),
};
const registry = new NativeToolRegistry();
const ctx = { tools: { checkGuards() {} }, waterfall: (...args) => args.at(-1)(), events: { dispatch: () => [] } };
const pipeline = new ToolExecutionPipeline(ctx, registry);
const signal = new AbortController().signal;
let hostLookups = 0;
for (const item of toolDefinitions(fake)) {
  const definition = { ...item, resolveHost() { hostLookups++; return { id: 'remote' }; } };
  registry.register(definition);
  assertObjectJsonSchema(definition.parameters);
  const { name } = definition;
  let body = {};
  if (name.endsWith('_settings')) body = { action: 'read' };
  if (name.endsWith('_get')) body = { id: 9 };
  if (name.endsWith('_attempt')) body = { attempt_id: digest };
  if (name.endsWith('_generate')) {
    body = { intent_id: 'unique-request-0001', capability_id: 'test', prompt: 'fixture' };
    if (name.includes('audio')) body.voice = 'test';
    else body.size = '1280x720';
    if (name.includes('video')) body.seconds = 4;
  }
  assert.deepEqual(validateJsonSchemaValue(definition.parameters, body, 'args'), []);
  const prep = await pipeline.prepare({ name, arguments: body, callId: `test-${name}`, signal });
  assert.equal(prep.kind, 'dispatch', name);
  const result = await pipeline.complete(prep.exec, await pipeline.dispatch(prep.exec));
  assert.equal(result.isError, false, name);
  const view = definition.presentResult(body, result);
  assert.equal(view.card, 'generic');
  assert.deepEqual(view, definition.presentResult(body, JSON.parse(JSON.stringify(result))));
  if (name.endsWith('_generate')) assert.equal(view.content[1].type, name.includes('image') ? 'image' : 'file');
}
assert.equal(registry.getAll().length, 10);
assert.equal(hostLookups, 0);
console.log(`DSH ${manifest.version} registered, executed and replayed 10 tools with 0 host lookups.`);
