import { createHash, randomUUID } from 'node:crypto';
import { PluginError, ensure, object, text, unwrap } from './contract.js';

export const imageIntent = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
export const imageAttempt = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const imageId = value => Number.isSafeInteger(value) && value > 0;
const mediaTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function imageCatalog(value, now = Date.now()) {
  const data = unwrap(value);
  ensure(Array.isArray(data) && data.length <= 2000, 'INVALID_IMAGE_CATALOG');
  const rows = []; const seen = new Set();
  for (const row of data) {
    if (!object(row) || row.kind !== 'image') continue;
    ensure(text(row.id, 100) && /^[A-Za-z0-9_-]+$/.test(row.id) && !seen.has(row.id), 'INVALID_IMAGE_CAPABILITY');
    ensure(text(row.model, 255) && text(row.group, 64) && row.group !== 'auto', 'INVALID_IMAGE_CAPABILITY');
    ensure(['generate', 'edit', 'reference'].includes(row.mode), 'INVALID_IMAGE_MODE');
    ensure(Number.isSafeInteger(row.valid_until) && row.valid_until > 0, 'INVALID_IMAGE_EXPIRY');
    if (row.valid_until * 1000 <= now) continue;
    ensure(Array.isArray(row.sizes) && row.sizes.length > 0 && row.sizes.length <= 40 && row.sizes.every(s => text(s, 40)), 'INVALID_IMAGE_SIZES');
    ensure(row.qualities == null || Array.isArray(row.qualities) && row.qualities.length <= 40 && row.qualities.every(q => text(q, 40)), 'INVALID_IMAGE_QUALITIES');
    ensure(row.max_count == null || Number.isSafeInteger(row.max_count) && row.max_count >= 1 && row.max_count <= 10, 'INVALID_IMAGE_COUNTS');
    ensure(row.max_reference_images == null || Number.isSafeInteger(row.max_reference_images) && row.max_reference_images >= 0 && row.max_reference_images <= 16, 'INVALID_IMAGE_REFERENCES');
    const maximum = Number.isSafeInteger(row.max_quota) && row.max_quota > 0 ? row.max_quota : null;
    const pricingMode = row.pricing_mode ?? (maximum !== null ? 'bounded' : null);
    ensure(['bounded', 'native_usage'].includes(pricingMode) && (pricingMode === 'native_usage' || maximum !== null), 'INVALID_IMAGE_PRICING');
    seen.add(row.id);
    rows.push({ id: row.id, kind: 'image', model: row.model, group: row.group, mode: row.mode,
      valid_until: row.valid_until, sizes: [...new Set(row.sizes)], qualities: [...new Set(row.qualities ?? [])],
      max_count: row.max_count ?? 1, counts: Array.from({ length: row.max_count ?? 1 }, (_, index) => index + 1),
      max_reference_images: row.max_reference_images ?? (row.mode === 'generate' ? 0 : 1),
      supports_mask: row.supports_mask === true, max_quota: maximum, pricing_mode: pricingMode,
      billing_basis: Array.isArray(row.billing_basis) ? row.billing_basis.filter(item => text(item, 40)).slice(0, 12) : [],
      parameter_source: text(row.parameter_source, 100) ? row.parameter_source : null,
      pricing_source: text(row.pricing_source, 100) ? row.pricing_source : 'native_relay',
      evidence: 'NATIVE_AUTHORIZED_NOT_SUPPLIER_TESTED' });
  }
  return rows;
}

export function imageAttemptDocument(value) {
  const data = unwrap(value);
  ensure(object(data) && imageAttempt(data.attempt_id), 'INVALID_IMAGE_ATTEMPT');
  ensure(['NOT_SUBMITTED', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'FAILED', 'UNKNOWN', 'DISPATCHING', 'SUCCESS'].includes(data.state), 'INVALID_IMAGE_STATE');
  if (!data.job) return { attempt_id: data.attempt_id, state: data.state, replay_blocked: true, images: [],
    native_quota: Number.isSafeInteger(data.native_quota) && data.native_quota >= 0 ? data.native_quota : null };
  const job = imageJob(data.job);
  ensure(job.attempt_id === data.attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
  return { job };
}

export function imageJob(value) {
  const job = unwrap(value);
  ensure(object(job) && imageId(job.id) && job.kind === 'image' && text(job.model, 255), 'INVALID_IMAGE_JOB');
  ensure(['DISPATCHING', 'UNKNOWN', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED', 'NOT_SUBMITTED'].includes(job.state), 'INVALID_IMAGE_STATE');
  ensure(imageAttempt(job.attempt_id), 'INVALID_IMAGE_ATTEMPT');
  const quota = Number.isSafeInteger(job.native_quota) && job.native_quota >= 0 ? job.native_quota : null;
  const bound = Number.isSafeInteger(job.max_quota) && job.max_quota > 0 ? job.max_quota : null;
  const count = Number.isSafeInteger(job.artifact_count) && job.artifact_count >= 0 && job.artifact_count <= 10 ? job.artifact_count : 0;
  return { id: job.id, attempt_id: job.attempt_id, capability_id: text(job.capability_id, 100) ? job.capability_id : null,
    kind: 'image', model: job.model, state: job.state, downloadable: job.downloadable === true && ['SUCCESS', 'COMPLETED'].includes(job.state),
    artifact_count: count, deleted: job.deleted === true, expires_at: Number.isSafeInteger(job.expires_at) ? job.expires_at : null,
    max_quota: bound, native_quota: quota, quota_source: text(job.quota_source, 100) ? job.quota_source : null,
    pricing_note: quota === null ? 'Native settlement is not yet observed; unknown is not zero.' : 'Observed native quota; not a locally calculated charge.' };
}

export function validateImageInput(args, row) {
  ensure(object(args) && Object.keys(args).every(key => ['intent_id', 'capability_id', 'prompt', 'size', 'quality', 'n', 'image', 'images', 'mask'].includes(key)), 'INVALID_IMAGE_REQUEST');
  ensure(imageIntent(args.intent_id) && args.capability_id === row.id, 'INVALID_IMAGE_INTENT');
  ensure(typeof args.prompt === 'string' && args.prompt.trim().length > 0 && Buffer.byteLength(args.prompt, 'utf8') <= 8000 && !args.prompt.includes('\u0000'), 'INVALID_IMAGE_PROMPT');
  ensure(row.sizes.includes(args.size), 'IMAGE_SIZE_NOT_DECLARED');
  if (args.quality !== undefined) ensure(row.qualities.includes(args.quality), 'IMAGE_QUALITY_NOT_DECLARED');
  if (args.n !== undefined) ensure(row.counts.includes(args.n), 'IMAGE_COUNT_NOT_DECLARED');
  if (row.mode === 'generate') ensure(args.image === undefined && args.images === undefined && args.mask === undefined, 'IMAGE_INPUT_NOT_DECLARED');
  if (args.images !== undefined) ensure(Array.isArray(args.images) && args.images.length > 0 && args.images.length <= row.max_reference_images && args.images.every(object) && args.image === undefined, 'INVALID_IMAGE_REFERENCES');
  if (args.image !== undefined && row.mode !== 'generate' && object(args.image)) ensure(row.max_reference_images >= 1 && args.images === undefined, 'INVALID_IMAGE_REFERENCES');
  if (row.mode !== 'generate') ensure(object(args.image) || Array.isArray(args.images) && args.images.length > 0, 'IMAGE_REFERENCE_REQUIRED');
  if (args.mask !== undefined) ensure(row.mode === 'edit' && row.supports_mask && object(args.mask), 'IMAGE_MASK_NOT_DECLARED');
  return { capability_id: row.id, prompt: args.prompt, size: args.size,
    ...(args.quality !== undefined ? { quality: args.quality } : {}), ...(args.n !== undefined ? { n: args.n } : {}) };
}

export class ImageService {
  constructor({ transport, vault, attachments, admit }) {
    this.transport = transport; this.vault = vault; this.attachments = attachments; this.admit = admit;
  }
  async catalog(signal, { internal = false } = {}) {
    const admission = await this.admit(signal);
    const rows = imageCatalog(await this.transport.catalog(signal, admission.local));
    const enabled = admission.config.enabled_models;
    return { available: admission.config.image_generation === true, reason: admission.config.image_generation ? null : 'IMAGE_DISABLED_BY_USER',
      catalog: rows.filter(row => (enabled === null || enabled.includes(row.model)) &&
        (admission.imageModels == null || admission.imageModels.includes(row.id))),
      ...(internal ? { local: admission.local } : {}),
      pricing_note: 'Native estimation, reservation and settlement are authoritative. A missing max_quota is not zero or free; native_usage has no independent total bound.' };
  }
  async reference(ref, signal) {
    ensure(object(ref) && text(ref.attachmentId, 256) && mediaTypes.includes(ref.mediaType) &&
      ['bytes', 'width', 'height'].every(key => Number.isSafeInteger(ref[key]) && ref[key] > 0), 'INVALID_IMAGE_REFERENCE');
    ensure(ref.bytes <= 4 * 1024 * 1024 && ['image/png', 'image/jpeg'].includes(ref.mediaType), 'IMAGE_REFERENCE_FORMAT_UNSUPPORTED');
    let stored;
    try { stored = await this.attachments.readImage(ref, signal); }
    catch { throw new PluginError(signal?.aborted ? 'CANCELLED' : 'IMAGE_REFERENCE_UNAVAILABLE', signal?.aborted ? 499 : 400); }
    ensure(stored.data instanceof Uint8Array && stored.data.byteLength <= 4 * 1024 * 1024, 'IMAGE_REFERENCE_TOO_LARGE');
    ensure(['image/png', 'image/jpeg'].includes(stored.ref?.mediaType), 'IMAGE_REFERENCE_FORMAT_UNSUPPORTED');
    return `data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`;
  }
  async submit(args, signal) {
    const { available, catalog, local } = await this.catalog(signal, { internal: true });
    if (!available) throw new PluginError('IMAGE_DISABLED_BY_USER', 403);
    const row = catalog.find(item => item.id === args?.capability_id);
    if (!row) throw new PluginError('IMAGE_CAPABILITY_NOT_AUTHORIZED', 403);
    const body = validateImageInput(args, row);
    if (args.image) body.image = await this.reference(args.image, signal);
    if (args.images) body.images = await Promise.all(args.images.map(ref => this.reference(ref, signal)));
    if (args.mask) body.mask = await this.reference(args.mask, signal);
    signal?.throwIfAborted();
    const grant = local ?? await this.vault.record();
    if (!grant) throw new PluginError('NOT_CONNECTED', 401);
    await this.vault.boundKey(grant);
    // The idempotency secret never enters output. The safe hash can be queried
    // across a restart; reservations never expire or unlock from gallery absence.
    const key = randomUUID();
    const attempt_id = sha256(key); const request_hash = sha256(JSON.stringify(body));
    const intent_hash = sha256(args.intent_id);
    const reserved = await this.vault.reserveImageAttempt(attempt_id, request_hash, grant, intent_hash);
    if (!reserved.created) return { ...reserved.attempt, submitted: false, replay_blocked: true, images: [], next: 'Use astelume_image_attempt; POST was not repeated.' };
    let job;
    try {
      job = imageJob(await this.transport.submit(body, key, signal, grant));
      ensure(job.attempt_id === attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
      await this.vault.observeImageAttempt(attempt_id, job, grant);
    } catch (error) {
      return { attempt_id, state: 'UNKNOWN', submitted: null, replay_blocked: true, images: [],
        error: error instanceof PluginError ? error.code : signal?.aborted ? 'CANCELLED' : 'IMAGE_SUBMISSION_UNKNOWN',
        next: 'Read astelume_image_attempt. Do not retry POST or create a replacement intent.' };
    }
    return this.attach(job, signal, grant);
  }
  async get({ id } = {}, signal) {
    ensure(imageId(id), 'INVALID_IMAGE_JOB_ID'); const admission = await this.admit(signal, { readOnly: true });
    const job = imageJob(await this.transport.get(id, signal, admission?.local));
    ensure(job.id === id, 'IMAGE_JOB_MISMATCH');
    await this.vault.observeImageAttempt(job.attempt_id, job, admission?.local);
    return this.attach(job, signal, admission?.local);
  }
  async attempt({ attempt_id } = {}, signal) {
    ensure(imageAttempt(attempt_id), 'INVALID_IMAGE_ATTEMPT'); const admission = await this.admit(signal, { readOnly: true });
    const parsed = imageAttemptDocument(await this.transport.attempt(attempt_id, signal, admission?.local));
    if (!parsed.job) {
      ensure(parsed.attempt_id === attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
      await this.vault.observeImageAttempt(attempt_id, parsed, admission?.local);
      return { ...parsed, next: parsed.state === 'UNKNOWN' ? 'No server job was located. Absence does not certify non-submission; POST remains frozen.' : 'Server evidence is not yet a downloadable image.' };
    }
    const job = parsed.job;
    ensure(job.attempt_id === attempt_id, 'IMAGE_ATTEMPT_MISMATCH');
    await this.vault.observeImageAttempt(attempt_id, job, admission?.local);
    return this.attach(job, signal, admission?.local);
  }
  async attach(job, signal, expected) {
    const result = { ...job, replay_blocked: true, images: [] };
    if (!job.downloadable) return result;
    const count = job.artifact_count || 1;
    const inputs = [];
    try {
      for (let index = 0; index < count; index++) {
        const image = await this.transport.download(job.id, index, signal, expected);
        ensure(mediaTypes.includes(image.mediaType), 'UNSUPPORTED_IMAGE_CONTENT');
        inputs.push({ data: image.data, mediaType: image.mediaType, name: `astelume-${job.id}-${index + 1}.${image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType.slice(6)}` });
      }
      if (expected) await this.vault.boundKey(expected);
      const refs = await this.attachments.saveImages(inputs);
      if (expected) await this.vault.boundKey(expected);
      result.images = refs.map(attachment => ({ attachment, ...(this.attachments.imageHostPath?.(attachment) ? { path: this.attachments.imageHostPath(attachment) } : {}) }));
    } catch (error) {
      // The paid result is still successful even if artifact storage/download
      // fails. A read-only get may retry this step without issuing a paid POST.
      result.attachment_error = error instanceof PluginError ? error.code : signal?.aborted ? 'CANCELLED' : 'IMAGE_ATTACHMENT_FAILED';
      result.next = 'Read astelume_image_get to retrieve the existing result; do not generate it again.';
    }
    return result;
  }
}
