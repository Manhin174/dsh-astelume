import { ensure } from './contract.js';
import { effectiveCatalog, parseRoute, preferredProtocol } from './catalog.js';

const MiB = 1024 * 1024;
const MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

// Conservative local limits, not upstream capacity or billing guarantees.
// Individual byte limits apply before encoding, aggregate limits after base64.
const openai = { edge: 2048, pixels: 3_145_728, maxImageBytes: 4 * MiB,
  budget: { representation: 'base64', maxImages: 20, maxBytes: 16 * MiB } };
const policies = {
  openai, 'openai-response': openai,
  anthropic: { edge: 1568, pixels: 1_150_000, maxImageBytes: 3 * MiB,
    budget: { representation: 'base64', maxImages: 20, maxBytes: 16 * MiB } },
  gemini: { edge: 3072, pixels: 3_145_728, maxImageBytes: 4 * MiB,
    budget: { representation: 'base64', maxImages: 16, maxBytes: 12 * MiB } },
};

// Metering is synchronous. Only already available catalog data may be read.
export function imageRoute(state, id) {
  const rows = state.routeCache?.rows ?? state.catalog ?? [];
  const exact = rows.find(row => row.id === id);
  if (exact) return exact;
  const candidates = rows.filter(row => row.model === id);
  const policy = state.routeCache?.document ?? state.routing;
  const matches = policy ? effectiveCatalog(candidates, policy) : candidates;
  if (matches.length) {
    const selected = state.routeCache ? state.routeCache.config.config.selection : state.config?.config?.selection;
    const preferred = preferredProtocol(id, matches.filter(r => r.group === matches[0].group).map(r => r.protocol));
    return matches.find(r => selected?.model === id && r.group === selected.group && r.protocol === selected.protocol)
      ?? matches.find(r => r.protocol === preferred) ?? matches[0];
  }
  if (id.includes('::')) {
    try { return parseRoute(id); } catch { /* An unlisted id gets the default projection. */ }
  }
  return { protocol: preferredProtocol(id, Object.keys(policies)) };
}

export function requestTarget(protocol, image) {
  const { width, height } = image;
  ensure([width, height].every(n => Number.isSafeInteger(n) && n > 0), 'INVALID_IMAGE_DIMENSIONS');
  const { edge, pixels, maxImageBytes } = policies[protocol] ?? openai;
  const scale = Math.min(1, edge / Math.max(width, height), Math.sqrt(pixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)),
    maxImageBytes, imageTargetBytes: MiB };
}

function estimatedTokens(protocol, { width, height }) {
  // Provider-family heuristics for the meter only. Usage comes from the stream.
  if (protocol === 'anthropic') return Math.ceil(width * height / 750);
  if (protocol === 'gemini') return 258 * Math.ceil(width / 768) * Math.ceil(height / 768);
  return 85 + 170 * Math.ceil(width / 512) * Math.ceil(height / 512);
}

export function imageText(block, version, helpers) {
  const ref = block.attachment;
  if (block.offloaded) return ref && helpers.offloadedImageText ? helpers.offloadedImageText(ref) : '[Image offloaded by DSH]';
  return ref && helpers.requestImageHandleText ? helpers.requestImageHandleText(ref, version) : '';
}

export function requestPricing(row, helpers) {
  return {
    priceImages: images => images.map(block => {
      if (row.input_modalities && !row.input_modalities.includes('image')) {
        return { visualTokens: 0, text: helpers.textOnlyImageText?.(block.attachment) ?? '[Image omitted by DSH]' };
      }
      if (block.offloaded) return { visualTokens: 0, text: imageText(block, undefined, helpers) };
      const target = requestTarget(row.protocol, block.attachment);
      return { visualTokens: estimatedTokens(row.protocol, target), text: imageText(block, target, helpers) };
    }),
  };
}

async function loadImage(block, protocol, attachments, signal) {
  const ref = block.attachment;
  let source = block;
  if (ref?.attachmentId) {
    if (typeof attachments?.readImageRequest === 'function') {
      try {
        source = await attachments.readImageRequest(ref, requestTarget(protocol, ref), signal);
      } catch (error) {
        if (error?.code !== 'ATTACHMENT_PROJECTION_UNSUPPORTED' || typeof attachments.readImage !== 'function') throw error;
        source = await attachments.readImage(ref, signal);
      }
    } else {
      ensure(typeof attachments?.readImage === 'function', 'INPUT_MODALITY_UNVERIFIED');
      source = await attachments.readImage(ref, signal);
    }
  }
  const mediaType = source?.mediaType ?? source?.ref?.mediaType ?? ref?.mediaType ?? 'image/png';
  ensure(MEDIA_TYPES.has(mediaType), 'INPUT_MODALITY_UNVERIFIED');
  let bytes, base64;
  if (!ref && typeof source?.data === 'string') {
    base64 = source.data;
    ensure(base64.length && base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64), 'INPUT_MODALITY_UNVERIFIED');
    bytes = Buffer.byteLength(base64, 'base64');
  } else {
    ensure(source?.data instanceof Uint8Array && source.data.byteLength, 'INPUT_MODALITY_UNVERIFIED');
    bytes = source.data.byteLength;
    if (bytes <= policies[protocol].maxImageBytes) base64 = Buffer.from(source.data).toString('base64');
  }
  return { bytes, base64, mediaType, width: source.width ?? ref?.width, height: source.height ?? ref?.height };
}

// The smallest removable prefix is the complement of the longest fitting
// suffix. Walk newest first, counting each occurrence but deriving each
// attachment only once. Never allocate encoded buffers for a discarded prefix.
export async function resolveRequestImages(messages, protocol, attachments, signal, LlmError) {
  const blocks = [];
  for (const message of messages) for (const block of message.content ?? []) {
    if (block.type === 'image' && !block.offloaded) blocks.push(block);
  }
  const { maxImageBytes, budget } = policies[protocol];
  const images = new Map();
  let encodedBytes = 0;
  for (let i = blocks.length - 1; i >= 0; --i) {
    signal?.throwIfAborted();
    const block = blocks[i];
    const key = block.attachment?.attachmentId ?? block;
    if (blocks.length - i <= budget.maxImages) {
      const version = images.get(key) ?? await loadImage(block, protocol, attachments, signal);
      encodedBytes += 4 * Math.ceil(version.bytes / 3);
      if (version.bytes <= maxImageBytes && encodedBytes <= budget.maxBytes) {
        images.set(key, version);
        continue;
      }
    }
    throw new LlmError('Astelume request exceeds the image budget. Offload the oldest images before dispatch.',
      'IMAGE_OFFLOAD_REQUIRED', { offloadImages: i + 1 });
  }
  return images;
}
