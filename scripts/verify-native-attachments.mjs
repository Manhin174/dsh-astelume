// Optional offline contract test. Point at an isolated host installation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MediaService } from '../src/media.js';
import { requestTarget } from '../src/request-images.js';

if (!process.argv[2]) throw new Error('Pass the directory containing the isolated host node_modules');
const installed = createRequire(join(resolve(process.argv[2]), 'package.json'));
const load = name => import(pathToFileURL(installed.resolve(name)).href);
globalThis.fetch = () => { throw new Error('Network disabled in attachment checks'); };
const { Context } = await load('@deepseek-ai/cordis');
const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const sources = new Map([
  ['image', { mediaType: 'image/png', data: png }],
  ['audio', { mediaType: 'audio/mpeg', data: Buffer.from([0xff, 0xfb, 0x90, 0]) }],
  ['video', { mediaType: 'video/mp4', data: Buffer.from('000000186674797069736f6d0000000069736f6d6d703432', 'hex') }],
]);
const home = await mkdtemp(join(tmpdir(), 'dsh-astelume-attachments-'));
try {
  const attachments = new LocalAttachmentStore(new Context(), { dshHome: home });
  assert.equal(attachments.root, join(home, 'attachments', 'v1'));
  const transport = { download: async (_id, _index, _signal, _expected, kind) => sources.get(kind) };
  const service = new MediaService({ attachments, transport });
  for (const [kind, { data }] of sources) {
    const result = await service.attach({ kind, id: 7, state: 'COMPLETED', downloadable: true, artifact_count: 1 });
    assert.equal(result.attachment_error, undefined, kind);
    const ref = (kind === 'image' ? result.images : result.files)[0].attachment;
    assert.match(ref.attachmentId, /^sha256:[a-f0-9]{64}$/);
    if (kind === 'image') {
      const stored = await attachments.readImage(ref);
      const formats = ['image/png', 'image/jpeg', 'image/webp'];
      assert.equal(await service.reference(ref, undefined, formats), 'data:' + ref.mediaType + ';base64,' + Buffer.from(stored.data).toString('base64'));
      const version = await attachments.readImageRequest(ref, requestTarget('openai', ref));
      assert.ok(version.data.byteLength > 0);
      assert.equal(version.width, 1);
    } else {
      assert.equal(ref.attachmentId, 'sha256:' + createHash('sha256').update(data).digest('hex'));
      assert.deepEqual(await readFile(attachments.fileHostPath(ref)), data);
    }
  }
  console.log('LocalAttachmentStore saved and read all three kinds. Image projection passed.');
} finally {
  await rm(home, { recursive: true, force: true });
}
