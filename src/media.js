import { createHash, randomUUID } from 'node:crypto';
import { MAX_ARTIFACT_BYTES, MEDIA_KINDS, MEDIA_TYPES, PluginError, ensure, mediaKind, object, text, unwrap } from './contract.js';

export const imageIntent = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
export const imageAttempt = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const imageId = value => Number.isSafeInteger(value) && value > 0;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const publicText = (value, n) => text(value, n) && !/(?:\bsk-|bearer\s|code_verifier|device_code|idempotency-key|[?&](?:key|token|secret)=)/i.test(value);
const modes = { image: ['generate', 'edit', 'reference'], video: ['generate', 'image_to_video'], audio: ['tts', 'music'] };
const states = ['DISPATCHING', 'UNKNOWN', 'SUBMITTED', 'RUNNING', 'COMPLETED', 'SUCCESS', 'FAILED', 'NOT_SUBMITTED'];
const nativeNote = 'Native reservation and settlement are authoritative. A missing max_quota is unknown. Native usage has no independent total bound.';
const files = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };
const legacyReferenceTypes = ['image/png', 'image/jpeg'];
const referenceTypes = [...legacyReferenceTypes, 'image/webp'];

function choices(values, code, required, check = item => publicText(item, 40)) {
  if (!required && values == null) return [];
  ensure(Array.isArray(values) && (!required || values.length) && values.length <= 40 && values.every(check), code);
  return [...new Set(values)];
}

function capability(row, now) {
  const kind = mediaKind(row.kind); const code = kind.toUpperCase();
  ensure(publicText(row.id, 100) && /^[A-Za-z0-9_-]+$/.test(row.id), `INVALID_${code}_CAPABILITY`);
  ensure(publicText(row.model, 255) && publicText(row.group, 64) && row.group !== 'auto', `INVALID_${code}_CAPABILITY`);
  ensure(modes[kind].includes(row.mode), `INVALID_${code}_MODE`);
  ensure(Number.isSafeInteger(row.valid_until) && row.valid_until > 0, `INVALID_${code}_EXPIRY`);
  if (row.valid_until * 1000 <= now) return null;
  ensure(row.max_quota == null || Number.isSafeInteger(row.max_quota) && row.max_quota >= 0, `INVALID_${code}_PRICING`);
  const maximum = row.max_quota > 0 ? row.max_quota : null;
  const pricingMode = row.pricing_mode ?? (maximum !== null ? 'bounded' : null);
  ensure(pricingMode === 'bounded' && maximum !== null || pricingMode === 'native_usage' && maximum === null, `INVALID_${code}_PRICING`);
  const base = { id: row.id, kind, model: row.model, group: row.group, mode: row.mode, valid_until: row.valid_until,
    max_quota: maximum, pricing_mode: pricingMode,
    billing_basis: Array.isArray(row.billing_basis) ? row.billing_basis.filter(item => publicText(item, 40)).slice(0, 12) : [],
    parameter_source: publicText(row.parameter_source, 100) ? row.parameter_source : null,
    pricing_source: publicText(row.pricing_source, 100) ? row.pricing_source : 'native_relay',
    evidence: 'NATIVE_AUTHORIZED_NOT_SUPPLIER_TESTED' };
  if (kind === 'audio') {
    const tts = row.mode === 'tts';
    return { ...base,
      voices: choices(row.voices, 'INVALID_AUDIO_VOICES', tts, item => publicText(item, 80)),
      formats: choices(row.formats, 'INVALID_AUDIO_FORMATS', tts, item => ['mp3', 'wav', 'ogg', 'mp4', 'm4a', 'opus'].includes(item)),
      speeds: choices(row.speeds, 'INVALID_AUDIO_SPEEDS', false, item => Number.isFinite(item) && item > 0 && item <= 4) };
  }
  const sizes = choices(row.sizes, `INVALID_${code}_SIZES`, true);
  const limit = row.max_reference_images ?? (row.mode === 'generate' ? 0 : 1);
  ensure(Number.isSafeInteger(limit) && limit >= 0 && limit <= 16, `INVALID_${code}_REFERENCES`);
  if (row.mode !== 'generate' && row.reference_formats !== undefined) {
    base.reference_formats = choices(row.reference_formats, 'INVALID_REFERENCE_FORMATS', true, type => referenceTypes.includes(type));
  }
  if (kind === 'video') {
    const durations = choices(row.durations ?? row.seconds, 'INVALID_VIDEO_DURATIONS', true,
      item => Number.isSafeInteger(item) && item > 0 && item <= 3600);
    if (row.durations != null && row.seconds != null) {
      ensure(Array.isArray(row.seconds) && row.seconds.length === durations.length &&
        durations.every(seconds => row.seconds.includes(seconds)), 'INVALID_VIDEO_DURATIONS');
    }
    const aspect_ratios = choices(row.aspect_ratios, 'INVALID_VIDEO_ASPECT_RATIOS', false,
      item => typeof item === 'string' && /^[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(item));
    ensure(row.mode === 'generate' || limit > 0, 'INVALID_VIDEO_REFERENCES');
    return { ...base, sizes, aspect_ratios, durations, max_reference_images: row.mode === 'generate' ? 0 : limit };
  }
  const qualities = choices(row.qualities, 'INVALID_IMAGE_QUALITIES', false);
  const max_count = row.max_count ?? 1;
  ensure(Number.isSafeInteger(max_count) && max_count >= 1 && max_count <= 10, 'INVALID_IMAGE_COUNTS');
  return { ...base, sizes, qualities, max_count, counts: Array.from({ length: max_count }, (_, index) => index + 1),
    max_reference_images: limit, supports_mask: row.supports_mask === true };
}

// A malformed row fails its own modality closed without breaking unrelated
// authorized offers. Reject colliding IDs even across different modalities.
export function mediaOffers(value, now = Date.now()) {
  const data = unwrap(value);
  ensure(Array.isArray(data) && data.length <= 2000, 'INVALID_MEDIA_CATALOG');
  const rows = []; const seen = new Map(); const errors = {};
  for (const row of data) {
    if (!object(row) || !MEDIA_KINDS.includes(row.kind)) continue;
    const prior = seen.get(row.id);
    if (prior) {
      errors[prior] = errors[row.kind] = 'DUPLICATE_MEDIA_CAPABILITY';
      continue;
    }
    seen.set(row.id, row.kind);
    try {
      const parsed = capability(row, now);
      if (parsed) rows.push(parsed);
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      errors[row.kind] = error.code;
    }
  }
  return { rows: rows.filter(row => !errors[row.kind]), errors };
}

export function mediaCatalog(value, now = Date.now(), kind = null) {
  if (kind !== null) mediaKind(kind);
  const { rows, errors } = mediaOffers(value, now);
  if (kind !== null && errors[kind]) throw new PluginError(errors[kind]);
  return kind === null ? rows : rows.filter(row => row.kind === kind);
}
export function imageCatalog(value, now = Date.now()) { return mediaCatalog(value, now, 'image'); }

function jobParameters(job) {
  let params = job.parameters;
  if (typeof params === 'string' && params.length < 4096) {
    try { params = JSON.parse(params); } catch { params = null; }
  }
  if (!object(params)) params = {};
  const result = {};
  for (const key of ['size', 'aspect_ratio', 'format', 'voice', 'quality', 'mode']) {
    const value = job[key] ?? params[key];
    if (publicText(value, 80)) result[key] = value;
  }
  const seconds = job.seconds ?? params.seconds; const speed = job.speed ?? params.speed;
  if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 3600) result.seconds = seconds;
  if (Number.isFinite(speed) && speed > 0 && speed <= 4) result.speed = speed;
  return result;
}

export function mediaJob(value, expectedKind = null) {
  const job = unwrap(value);
  ensure(object(job) && imageId(job.id) && MEDIA_KINDS.includes(job.kind) && publicText(job.model, 255), 'INVALID_MEDIA_JOB');
  const kind = job.kind; const code = kind.toUpperCase();
  ensure(expectedKind === null || kind === expectedKind, 'MEDIA_JOB_KIND_MISMATCH');
  ensure(states.includes(job.state), `INVALID_${code}_STATE`);
  ensure(imageAttempt(job.attempt_id), `INVALID_${code}_ATTEMPT`);
  const quota = Number.isSafeInteger(job.native_quota) && job.native_quota >= 0 ? job.native_quota : null;
  const bound = Number.isSafeInteger(job.max_quota) && job.max_quota > 0 ? job.max_quota : null;
  const count = job.artifact_count ?? 0;
  ensure(Number.isSafeInteger(count) && count >= 0 && count <= (kind === 'image' ? 10 : 64), 'INVALID_ARTIFACT_COUNT');
  const expires_at = Number.isSafeInteger(job.expires_at) && job.expires_at > 0 ? job.expires_at : null;
  const available = !job.deleted && (!expires_at || expires_at * 1000 > Date.now());
  return { id: job.id, job_id: job.id, attempt_id: job.attempt_id, capability_id: publicText(job.capability_id, 100) ? job.capability_id : null,
    kind, model: job.model, group: publicText(job.group, 64) ? job.group : null, ...jobParameters(job), state: job.state,
    downloadable: Boolean(available && job.downloadable === true && ['SUCCESS', 'COMPLETED'].includes(job.state)),
    artifact_count: count, content_type: MEDIA_TYPES[kind].includes(job.content_type) ? job.content_type : null,
    deleted: job.deleted === true, expires_at, max_quota: bound, native_quota: quota,
    quota_source: publicText(job.quota_source, 100) ? job.quota_source : null,
    pricing_note: quota === null ? 'Native settlement is not yet observed; unknown is not zero.' : 'Observed native quota from settlement.' };
}
export function imageJob(value) { return mediaJob(value, 'image'); }

export function mediaAttemptDocument(value, expectedKind = null) {
  const data = unwrap(value);
  const code = expectedKind?.toUpperCase() ?? 'MEDIA';
  ensure(object(data) && imageAttempt(data.attempt_id), `INVALID_${code}_ATTEMPT`);
  ensure(states.includes(data.state), `INVALID_${code}_STATE`);
  if (data.kind != null) ensure(MEDIA_KINDS.includes(data.kind) && (!expectedKind || data.kind === expectedKind), 'MEDIA_JOB_KIND_MISMATCH');
  if (!data.job) return { attempt_id: data.attempt_id, state: data.state, replay_blocked: true, images: [],
    ...(data.kind || expectedKind ? { kind: data.kind ?? expectedKind } : {}),
    native_quota: Number.isSafeInteger(data.native_quota) && data.native_quota >= 0 ? data.native_quota : null };
  const job = mediaJob(data.job, data.kind ?? expectedKind);
  ensure(job.attempt_id === data.attempt_id, `${code}_ATTEMPT_MISMATCH`);
  if (data.state === 'RUNNING' && job.state === 'SUBMITTED') job.state = 'RUNNING';
  return { job };
}
export function imageAttemptDocument(value) { return mediaAttemptDocument(value, 'image'); }

const fields = {
  image: ['size', 'quality', 'n', 'image', 'images', 'mask'],
  video: ['size', 'seconds', 'aspect_ratio', 'image', 'images'],
  audio: ['voice', 'format', 'speed'],
};
function checkReferences(args, row) {
  if (row.mode === 'generate') {
    ensure(args.image === undefined && args.images === undefined && args.mask === undefined, 'IMAGE_INPUT_NOT_DECLARED');
    return;
  }
  if (args.images !== undefined) {
    ensure(Array.isArray(args.images) && args.images.length > 0 && args.images.length <= row.max_reference_images &&
      args.images.every(object) && args.image === undefined, 'INVALID_IMAGE_REFERENCES');
  } else {
    ensure(object(args.image), 'IMAGE_REFERENCE_REQUIRED');
    ensure(row.max_reference_images >= 1, 'INVALID_IMAGE_REFERENCES');
  }
  if (args.mask !== undefined) ensure(row.mode === 'edit' && row.supports_mask && object(args.mask), 'IMAGE_MASK_NOT_DECLARED');
}

export function validateMediaInput(args, row) {
  const kind = mediaKind(row.kind); const code = kind.toUpperCase();
  const allowed = ['intent_id', 'capability_id', 'prompt', ...fields[kind]];
  ensure(object(args) && Object.keys(args).every(key => allowed.includes(key)), `INVALID_${code}_REQUEST`);
  ensure(imageIntent(args.intent_id) && args.capability_id === row.id, `INVALID_${code}_INTENT`);
  ensure(typeof args.prompt === 'string' && args.prompt.trim().length && Buffer.byteLength(args.prompt, 'utf8') <= 8000 &&
    [...args.prompt].length <= 4000 && args.prompt.isWellFormed() && !args.prompt.includes('\u0000'), `INVALID_${code}_PROMPT`);
  const body = { capability_id: row.id, prompt: args.prompt };
  if (kind !== 'audio') {
    ensure(row.sizes.includes(args.size), `${code}_SIZE_NOT_DECLARED`);
    checkReferences(args, row);
    body.size = args.size;
  }
  if (kind === 'image') {
    if (args.quality !== undefined) { ensure(row.qualities.includes(args.quality), 'IMAGE_QUALITY_NOT_DECLARED'); body.quality = args.quality; }
    if (args.n !== undefined) { ensure(row.counts.includes(args.n), 'IMAGE_COUNT_NOT_DECLARED'); body.n = args.n; }
  } else if (kind === 'video') {
    ensure(row.durations.includes(args.seconds), 'VIDEO_DURATION_NOT_DECLARED');
    body.seconds = args.seconds;
    if (args.aspect_ratio !== undefined) {
      ensure(row.aspect_ratios.includes(args.aspect_ratio), 'VIDEO_ASPECT_RATIO_NOT_DECLARED');
      const [x, y] = args.aspect_ratio.split(':').map(Number);
      const [width, height] = args.size.split('x').map(Number);
      ensure(width > 0 && height > 0 && width * y === height * x, 'VIDEO_ASPECT_RATIO_MISMATCH');
      body.aspect_ratio = args.aspect_ratio;
    }
  } else if (row.mode === 'tts') {
    ensure(row.voices.includes(args.voice), 'AUDIO_VOICE_NOT_DECLARED');
    body.voice = args.voice;
    if (args.format !== undefined) { ensure(row.formats.includes(args.format), 'AUDIO_FORMAT_NOT_DECLARED'); body.format = args.format; }
    if (args.speed !== undefined) { ensure(row.speeds.includes(args.speed), 'AUDIO_SPEED_NOT_DECLARED'); body.speed = args.speed; }
  } else {
    ensure(fields.audio.every(key => args[key] === undefined), 'AUDIO_INPUT_NOT_DECLARED');
  }
  return body;
}
export function validateImageInput(args, row) {
  ensure(row?.kind === 'image', 'INVALID_IMAGE_CAPABILITY');
  return validateMediaInput(args, row);
}

// LocalAttachmentStore brands both image and file digests as sha256:<hex>.
// Older and remote stores may use opaque IDs. No URI or path is an ID.
function imageIdValid(id) {
  return publicText(id, 256) && (/^sha256:[a-f0-9]{64}$/.test(id) ||
    !/[\\/:]/.test(id) && id !== '.' && id !== '..');
}

function imageRef(ref) {
  ensure(imageIdValid(ref?.attachmentId) && MEDIA_TYPES.image.includes(ref.mediaType) &&
    ['bytes', 'width', 'height'].every(key => Number.isSafeInteger(ref[key]) && ref[key] > 0), 'INVALID_IMAGE_ATTACHMENT');
  const { attachmentId, mediaType, bytes, width, height } = ref;
  const attachment = { attachmentId, mediaType, bytes, width, height };
  if (publicText(ref.name, 255) && !/[\\/:]/.test(ref.name)) attachment.name = ref.name;
  for (const key of ['coordinateSpace', 'originalDimensions']) {
    const dimensions = ref[key];
    if (Number.isSafeInteger(dimensions?.width) && dimensions.width > 0 && Number.isSafeInteger(dimensions.height) && dimensions.height > 0) {
      attachment[key] = { width: dimensions.width, height: dimensions.height };
    }
  }
  return attachment;
}

function fileUnsupported(job) {
  return `This host cannot save files. Use astelume_media_get for job ${job.id} on a file-capable host or make an authenticated read-only GET /api/astelume/dsh/media/download/${job.id}?index=0. Do not submit again.`;
}

export class MediaService {
  constructor({ transport, vault, attachments, admit }) {
    this.transport = transport; this.vault = vault; this.attachments = attachments; this.admit = admit;
  }
  async catalog(signal, { kind = 'image', internal = false } = {}) {
    if (kind !== null) mediaKind(kind);
    const admission = await this.admit(signal);
    const rows = mediaCatalog(await this.transport.catalog(signal, admission.local), Date.now(), kind);
    const enabled = admission.config.enabled_models;
    const catalog = rows.filter(row => {
      const selected = admission[`${row.kind}Models`] ?? admission.local?.prefs?.[`${row.kind}_models`] ?? null;
      return (enabled === null || enabled.includes(row.model)) && (selected === null || Array.isArray(selected) && selected.includes(row.id));
    });
    const switches = Object.fromEntries(MEDIA_KINDS.map(name => [name, admission.config[`${name}_generation`] === true]));
    const available = catalog.some(row => switches[row.kind]);
    const code = kind?.toUpperCase() ?? 'MEDIA';
    const active = kind ? switches[kind] : Object.values(switches).some(Boolean);
    const reason = available ? null : active ? `NO_AUTHORIZED_${code}_CAPABILITY` : `${code}_DISABLED_BY_USER`;
    return { available, reason, catalog,
      ...(kind ? {} : { switches }), ...(internal ? { local: admission.local, grant: admission.grant } : {}), pricing_note: nativeNote };
  }
  async reference(ref, signal, formats = legacyReferenceTypes) {
    signal?.throwIfAborted();
    ensure(object(ref) && imageIdValid(ref.attachmentId) && MEDIA_TYPES.image.includes(ref.mediaType) &&
      ['bytes', 'width', 'height'].every(key => Number.isSafeInteger(ref[key]) && ref[key] > 0), 'INVALID_IMAGE_REFERENCE');
    ensure(ref.bytes <= 4 * 1024 * 1024 && referenceTypes.includes(ref.mediaType) && formats.includes(ref.mediaType), 'IMAGE_REFERENCE_FORMAT_UNSUPPORTED');
    let stored;
    try { stored = await this.attachments.readImage(ref, signal); }
    catch { throw new PluginError(signal?.aborted ? 'CANCELLED' : 'IMAGE_REFERENCE_UNAVAILABLE', signal?.aborted ? 499 : 400); }
    ensure(stored.data instanceof Uint8Array && stored.data.byteLength <= 4 * 1024 * 1024, 'IMAGE_REFERENCE_TOO_LARGE');
    ensure(formats.includes(stored.ref?.mediaType), 'IMAGE_REFERENCE_FORMAT_UNSUPPORTED');
    ensure(stored.data.byteLength === ref.bytes && stored.ref.attachmentId === ref.attachmentId && stored.ref.mediaType === ref.mediaType &&
      stored.ref.width === ref.width && stored.ref.height === ref.height && ref.width <= 8192 && ref.height <= 8192 && ref.width * ref.height <= 16000000, 'INVALID_IMAGE_REFERENCE');
    return `data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`;
  }
  async submit(args, signal, kind = 'image') {
    const code = mediaKind(kind).toUpperCase();
    const { reason, catalog, local, grant: device } = await this.catalog(signal, { internal: true, kind });
    if (reason === `${code}_DISABLED_BY_USER`) throw new PluginError(reason, 403);
    const row = catalog.find(item => item.id === args?.capability_id);
    if (!row) throw new PluginError(`${code}_CAPABILITY_NOT_AUTHORIZED`, 403);
    const body = validateMediaInput(args, row);
    const refs = args.images ?? (args.image ? [args.image] : []);
    const uploads = args.mask ? [...refs, args.mask] : refs;
    ensure(uploads.every(ref => Number.isSafeInteger(ref.bytes) && ref.bytes > 0), 'INVALID_IMAGE_REFERENCE');
    ensure(uploads.reduce((bytes, ref) => bytes + 4 * Math.ceil(ref.bytes / 3), 0) <= 12 * 1024 * 1024, 'MEDIA_REQUEST_TOO_LARGE');
    if (args.image) body.image = await this.reference(args.image, signal, row.reference_formats);
    if (args.images) {
      body.images = [];
      for (const ref of args.images) body.images.push(await this.reference(ref, signal, row.reference_formats));
    }
    if (args.mask) body.mask = await this.reference(args.mask, signal, row.reference_formats);
    const encoded = JSON.stringify(body);
    ensure(Buffer.byteLength(encoded) <= 12 * 1024 * 1024, 'MEDIA_REQUEST_TOO_LARGE');
    const grant = local ?? await this.vault.record();
    if (!grant) throw new PluginError('NOT_CONNECTED', 401);
    await this.vault.boundKey(grant);
    signal?.throwIfAborted();
    ensure(row.valid_until * 1000 > Date.now() && (!device || device.expires_at * 1000 > Date.now()), 'MEDIA_CAPABILITY_EXPIRED');
    // Persist the attempt hash before handing over to transport. Neither this
    // process nor a restarted host can recover the raw key to retry a POST.
    const key = randomUUID();
    const attempt_id = sha256(key); const request_hash = sha256(encoded);
    const intent_hash = sha256(args.intent_id);
    const reserved = await this.vault.reserveImageAttempt(attempt_id, request_hash, grant, intent_hash, kind);
    const recovery = kind === 'image' ? 'astelume_image_attempt' : 'astelume_media_attempt';
    if (!reserved.created) return { ...reserved.attempt, submitted: false, replay_blocked: true, images: [], next: `Use ${recovery}. POST was not repeated.` };
    let job;
    try {
      signal?.throwIfAborted();
      job = mediaJob(await this.transport.submit(body, key, signal, grant, kind), kind);
      ensure(!JSON.stringify(job).includes(key), 'PRIVATE_MEDIA_RESULT');
      ensure(job.attempt_id === attempt_id && job.model === row.model && (!job.capability_id || job.capability_id === row.id) &&
        (!job.group || job.group === row.group), `${code}_ATTEMPT_MISMATCH`);
      await this.vault.observeImageAttempt(attempt_id, job, grant);
    } catch (error) {
      return { attempt_id, kind, model: row.model, group: row.group, state: 'UNKNOWN', submitted: null, replay_blocked: true, images: [],
        error: error instanceof PluginError ? error.code : signal?.aborted ? 'CANCELLED' : `${code}_SUBMISSION_UNKNOWN`,
        next: `Read ${recovery}. Do not retry POST or create a replacement intent.` };
    }
    return this.attach({ ...jobParameters(body), ...job, group: row.group }, signal, grant);
  }
  async get({ id } = {}, signal, kind = 'image') {
    ensure(imageId(id), kind === 'image' ? 'INVALID_IMAGE_JOB_ID' : 'INVALID_MEDIA_JOB_ID');
    const admission = await this.admit(signal, { readOnly: true });
    const job = mediaJob(await this.transport.get(id, signal, admission?.local), kind);
    ensure(job.id === id, kind === 'image' ? 'IMAGE_JOB_MISMATCH' : 'MEDIA_JOB_MISMATCH');
    await this.vault.observeImageAttempt(job.attempt_id, job, admission?.local);
    return this.attach(job, signal, admission?.local);
  }
  async attempt({ attempt_id } = {}, signal, kind = 'image') {
    const code = kind === 'image' ? 'IMAGE' : 'MEDIA';
    ensure(imageAttempt(attempt_id), `INVALID_${code}_ATTEMPT`);
    const admission = await this.admit(signal, { readOnly: true });
    const parsed = mediaAttemptDocument(await this.transport.attempt(attempt_id, signal, admission?.local), kind);
    const job = parsed.job ?? parsed;
    ensure(job.attempt_id === attempt_id, `${code}_ATTEMPT_MISMATCH`);
    await this.vault.observeImageAttempt(attempt_id, job, admission?.local);
    if (!parsed.job) return { ...parsed, next: parsed.state === 'UNKNOWN'
      ? 'No server job was located. Absence does not certify non-submission. POST remains frozen.'
      : 'Server evidence is not yet a downloadable job.' };
    return this.attach(job, signal, admission?.local);
  }

  async saveFile(input) {
    // The RC.1 AttachmentStore uses saveFile. Batch-capable stores may expose
    // saveFiles. Pick exactly one API, never fall back after an ambiguous write.
    const digest = sha256(input.data); const bytes = input.data.byteLength;
    const ref = typeof this.attachments.saveFiles === 'function'
      ? (await this.attachments.saveFiles([input]))[0]
      : await this.attachments.saveFile(input);
    ensure((ref?.attachmentId === `sha256:${digest}` || ref?.attachmentId === digest) && ref.bytes === bytes &&
      publicText(ref.name, 255) && !/[\\/:]/.test(ref.name) && !['.', '..'].includes(ref.name), 'INVALID_FILE_ATTACHMENT');
    return { attachmentId: ref.attachmentId, name: ref.name, bytes: ref.bytes };
  }
  async attach(job, signal, expected) {
    const result = { ...job, replay_blocked: true, images: [] };
    const isImage = job.kind === 'image'; const code = job.kind.toUpperCase();
    if (!isImage) result.files = [];
    if (!job.downloadable) {
      if (['SUBMITTED', 'RUNNING', 'DISPATCHING', 'UNKNOWN'].includes(job.state)) {
        result.next = `Poll ${isImage ? 'astelume_image_get' : 'astelume_media_get'} with id ${job.id}. Do not submit again.`;
      }
      return result;
    }
    if (!isImage && typeof this.attachments?.saveFiles !== 'function' && typeof this.attachments?.saveFile !== 'function') {
      return { ...result, attachment_error: 'ATTACHMENT_FILES_UNSUPPORTED', next: fileUnsupported(job) };
    }
    const count = job.artifact_count || 1;
    try {
      for (let index = 0; index < count; index++) {
        signal?.throwIfAborted();
        const { mediaType, data } = await this.transport.download(job.id, index, signal, expected, job.kind);
        ensure(MEDIA_TYPES[job.kind].includes(mediaType), `UNSUPPORTED_${code}_CONTENT`);
        ensure(data instanceof Uint8Array && data.byteLength > 0 && data.byteLength <= MAX_ARTIFACT_BYTES, `INVALID_${code}_CONTENT`);
        const extension = isImage ? mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice(6) : files[mediaType];
        const name = `astelume-${job.id}-${index + 1}.${extension}`;
        // Commit one bounded artifact at a time. Never accept a server-supplied
        // filename, URL or path, even for a remote execution host.
        if (expected) await this.vault.boundKey(expected);
        signal?.throwIfAborted();
        if (isImage) {
          const [ref] = await this.attachments.saveImages([{ data, mediaType, name }]);
          if (expected) await this.vault.boundKey(expected);
          const attachment = imageRef(ref);
          let path;
          try { path = this.attachments.imageHostPath?.(attachment); } catch { /* Durable references need no host path. */ }
          result.images.push({ attachment, ...(publicText(path, 4096) && !path.includes('://') ? { path } : {}) });
        } else {
          const attachment = await this.saveFile({ data, name });
          if (expected) await this.vault.boundKey(expected);
          result.files.push({ attachment, mediaType });
        }
      }
    } catch (error) {
      // A download/storage failure never changes billing or dispatch evidence.
      const unsupported = !isImage && error?.code === 'ATTACHMENT_FILES_UNSUPPORTED';
      result.attachment_error = unsupported ? 'ATTACHMENT_FILES_UNSUPPORTED' :
        error instanceof PluginError ? error.code : signal?.aborted ? 'CANCELLED' : `${code}_ATTACHMENT_FAILED`;
      result.next = unsupported ? fileUnsupported(job) :
        `Read ${isImage ? 'astelume_image_get' : 'astelume_media_get'} to retrieve the existing result. Do not generate it again.`;
    }
    return result;
  }
}

// Preserve the constructor used by 0.3 and downstream integrations.
export { MediaService as ImageService };
