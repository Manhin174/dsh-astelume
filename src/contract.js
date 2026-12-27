export const BASE_URL = 'https://astelume.cc.cd';
export const PROVIDER = 'astelume';
export const OWNER = 'dsh-astelume';
export const PREFIX = '/astelume-plugin';
export const SCOPES = Object.freeze(['inference', 'account:read', 'catalog:read', 'media', 'routing:write']);
export const ENV_API_KEY = 'ASTELUME_API_KEY';
export const DEFAULT_SCOPES = SCOPES;
export const MEDIA_KINDS = Object.freeze(['image', 'video', 'audio']);
export const MEDIA_TYPES = Object.freeze({
  image: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  video: Object.freeze(['video/mp4', 'video/webm']),
  audio: Object.freeze(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4']),
});
export const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
export function mediaKind(kind) {
  ensure(MEDIA_KINDS.includes(kind), 'INVALID_MEDIA_KIND');
  return kind;
}
export const PATHS = Object.freeze({
  usage: '/api/astelume/dsh/usage',
  start: '/api/astelume/dsh/device/start', poll: '/api/astelume/dsh/device/poll',
  account: '/api/astelume/dsh/account', config: '/api/astelume/dsh/config',
  routing: '/api/astelume/dsh/routing', catalog: '/api/astelume/dsh/catalog',
  revoke: '/api/astelume/dsh/device/revoke', deviceStatus: '/api/astelume/dsh/device/status',
  imageCatalog: '/api/astelume/dsh/media/capabilities', imageSubmit: '/api/astelume/dsh/media/submit',
});
export class PluginError extends Error {
  constructor(code, status = 400) { super(code); this.name = 'AstelumeError'; this.code = code; this.status = status; }
}
export function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function ensure(ok, code = 'INVALID_CONTRACT') { if (!ok) throw new PluginError(code); }
export function text(value, max = 256) { return typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).length <= max && value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/u.test(value); }
export function version(value) { ensure(Number.isSafeInteger(value) && value >= 0, 'INVALID_VERSION'); return value; }
export function unwrap(value) {
  ensure(object(value), 'INVALID_RESPONSE');
  if (value.success === false) throw new PluginError('UPSTREAM_REJECTED', 502);
  return value.success === true && value.data !== undefined ? value.data : value;
}
export function normalizeBaseUrl(raw) {
  ensure(text(raw, 512) && /^https?:\/\/[^/?#@\\\s]+\/?$/i.test(raw), 'INVALID_ENDPOINT');
  let url;
  try { url = new URL(raw); } catch { throw new PluginError('INVALID_ENDPOINT'); }
  ensure(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname), 'INVALID_ENDPOINT');
  return url.origin;
}
export function safeSiteLink(value, fallback = BASE_URL, base = BASE_URL) {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  try {
    const u = new URL(value, base);
    if (u.origin !== base || u.username || u.password || u.hash) return fallback;
    if ([...u.searchParams.keys()].some(k => /key|token|secret|verifier|device_code/i.test(k))) return fallback;
    return u.href;
  } catch { return fallback; }
}
export function stringList(value, max = 2000) {
  ensure(Array.isArray(value) && value.length <= max && value.every(v => text(v)), 'INVALID_LIST');
  ensure(new Set(value).size === value.length, 'DUPLICATE_VALUE');
  return [...value];
}
const ROUTING_REQUIRED_FIELDS = Object.freeze(['version', 'mode', 'groups', 'model_groups', 'max_group_ratio', 'max_requests_per_minute']);
const ROUTING_OPTIONAL_FIELDS = Object.freeze(['auto_failover', 'include_future_models', 'authorized_models', 'model_max_group_ratios']);
const ROUTING_FIELDS = new Set([...ROUTING_REQUIRED_FIELDS, ...ROUTING_OPTIONAL_FIELDS]);

function exactModelList(value, code, max = 5000) {
  ensure(Array.isArray(value) && value.length <= max && value.every(model => text(model, 255) && !model.includes('*')), code);
  ensure(new Set(value).size === value.length, 'DUPLICATE_VALUE');
  return [...value];
}

export function routingPolicy(input) {
  ensure(object(input), 'INVALID_ROUTING');
  ensure(Object.keys(input).every(field => ROUTING_FIELDS.has(field)), 'UNKNOWN_ROUTING_FIELD');
  ensure(ROUTING_REQUIRED_FIELDS.every(field => Object.hasOwn(input, field) && input[field] !== null), 'INVALID_ROUTING');
  ensure(['fixed', 'auto', 'custom'].includes(input.mode), 'INVALID_ROUTING_MODE');
  const groups = stringList(input.groups, 64);
  ensure(groups.every(group => text(group, 64) && group !== 'auto'), 'INVALID_GROUP');
  if (input.mode === 'custom') ensure(groups.length === 0, 'CUSTOM_GROUPS_MUST_BE_EMPTY');
  else ensure(groups.length > 0, 'EMPTY_ROUTING_GROUPS');
  if (input.mode === 'fixed') ensure(groups.length === 1, 'FIXED_REQUIRES_ONE_GROUP');
  ensure(object(input.model_groups), 'INVALID_MODEL_GROUPS');
  const modelGroups = Object.create(null);
  for (const [model, values] of Object.entries(input.model_groups)) {
    ensure(text(model, 255) && !model.includes('*') && Array.isArray(values), 'INVALID_MODEL_GROUP');
    const ordered = stringList(values, 64);
    ensure(ordered.every(group => text(group, 64) && group !== 'auto'), 'INVALID_GROUP');
    ensure(input.mode === 'custom' ? ordered.length > 0 : ordered.length === 0, 'INVALID_MODEL_GROUP');
    modelGroups[model] = ordered;
  }
  if (input.mode === 'custom') ensure(Object.keys(modelGroups).length > 0, 'EMPTY_MODEL_GROUPS');
  else ensure(Object.keys(modelGroups).length === 0, 'UNEXPECTED_MODEL_GROUPS');
  ensure(Object.keys(modelGroups).length <= 1000, 'TOO_MANY_MODEL_GROUPS');
  ensure(Number.isFinite(input.max_group_ratio) && input.max_group_ratio >= 0 && input.max_group_ratio <= 1000000, 'INVALID_GROUP_RATIO');
  ensure(Number.isSafeInteger(input.max_requests_per_minute) && input.max_requests_per_minute >= 1 && input.max_requests_per_minute <= 10000, 'INVALID_RATE_LIMIT');

  const result = { version: version(input.version), mode: input.mode, groups, model_groups: modelGroups,
    max_group_ratio: input.max_group_ratio, max_requests_per_minute: input.max_requests_per_minute };
  if (Object.hasOwn(input, 'auto_failover')) {
    ensure(typeof input.auto_failover === 'boolean', 'INVALID_AUTO_FAILOVER'); result.auto_failover = input.auto_failover;
  }
  if (Object.hasOwn(input, 'include_future_models')) {
    ensure(typeof input.include_future_models === 'boolean', 'INVALID_INCLUDE_FUTURE_MODELS'); result.include_future_models = input.include_future_models;
  }
  if (Object.hasOwn(input, 'authorized_models')) result.authorized_models = exactModelList(input.authorized_models, 'INVALID_AUTHORIZED_MODELS');
  if (Object.hasOwn(input, 'model_max_group_ratios')) {
    ensure(object(input.model_max_group_ratios), 'INVALID_MODEL_GROUP_RATIOS');
    const ratios = Object.create(null);
    ensure(Object.keys(input.model_max_group_ratios).length <= 1000, 'TOO_MANY_MODEL_GROUP_RATIOS');
    for (const [model, ratio] of Object.entries(input.model_max_group_ratios)) {
      ensure(input.mode === 'custom' && Object.hasOwn(modelGroups, model), 'INVALID_MODEL_GROUP_RATIO');
      ensure(Number.isFinite(ratio) && ratio >= 0 && ratio <= 1000000, 'INVALID_MODEL_GROUP_RATIO');
      ratios[model] = ratio;
    }
    result.model_max_group_ratios = ratios;
  }
  return result;
}
export function routingAutoFailover(policy) { return policy?.auto_failover !== false; }
export function routingIncludesFutureModels(policy) { return policy?.include_future_models !== false; }
export function routingDocument(value) {
  const doc = unwrap(value);
  ensure(object(doc) && Object.hasOwn(doc, 'policy') && Object.hasOwn(doc, 'version') && typeof doc.legacy === 'boolean', 'INVALID_ROUTING_DOCUMENT');
  ensure(Object.keys(doc).every(field => ['version', 'policy', 'legacy', 'authorization', 'expires_at'].includes(field)), 'UNKNOWN_ROUTING_DOCUMENT_FIELD');
  const policy = doc.policy === null ? null : routingPolicy(doc.policy);
  ensure(version(doc.version) === (policy?.version ?? doc.version), 'ROUTING_VERSION_MISMATCH');
  ensure(doc.legacy === (policy === null), 'INVALID_ROUTING_LEGACY');
  const result = { version: doc.version, policy, legacy: doc.legacy };
  if (doc.authorization !== undefined) {
    const a = doc.authorization;
    ensure(object(a) && object(a.model_groups) && Number.isFinite(a.max_group_ratio) && a.max_group_ratio >= 0 && a.max_group_ratio <= 1000000, 'INVALID_ROUTING_AUTHORIZATION');
    const models = exactModelList(a.models, 'INVALID_AUTHORIZED_MODELS'); const groups = Object.create(null);
    for (const [model, values] of Object.entries(a.model_groups)) {
      ensure(models.includes(model), 'INVALID_ROUTING_AUTHORIZATION'); groups[model] = stringList(values, 64);
      ensure(groups[model].every(group => text(group, 64) && group !== 'auto'), 'INVALID_ROUTING_AUTHORIZATION');
    }
    result.authorization = { models, model_groups: groups, max_group_ratio: a.max_group_ratio };
  }
  if (doc.expires_at !== undefined) {
    ensure(Number.isSafeInteger(doc.expires_at) && doc.expires_at >= 0, 'INVALID_DEVICE_EXPIRY'); result.expires_at = doc.expires_at;
  }
  return result;
}
export function preferences(value, { allowImage = true } = {}) {
  ensure(object(value), 'INVALID_CONFIG');
  const enabled_models = value.enabled_models === null ? null : stringList(value.enabled_models, 1000);
  const selection = value.selection === null ? null : (() => {
    ensure(object(value.selection) && text(value.selection.model) && text(value.selection.group), 'INVALID_SELECTION');
    ensure(['openai', 'openai-response', 'anthropic', 'gemini'].includes(value.selection.protocol), 'INVALID_PROTOCOL');
    ensure(value.selection.reasoning === null || text(value.selection.reasoning, 32), 'INVALID_REASONING');
    return { model: value.selection.model, group: value.selection.group, protocol: value.selection.protocol, reasoning: value.selection.reasoning };
  })();
  // A preference is not a device grant. Media scope and current capability are
  // checked separately on each request; only the human UI may turn this on.
  const result = { enabled_models, selection };
  for (const kind of MEDIA_KINDS) {
    const key = `${kind}_generation`;
    // Keep optional fields absent on the 0.3 wire. Absence never enables a tool.
    if (kind !== 'image' && !Object.hasOwn(value, key)) continue;
    ensure(typeof value[key] === 'boolean', `INVALID_${kind.toUpperCase()}_PREFERENCE`);
    if (!allowImage && value[key]) throw new PluginError(`${kind.toUpperCase()}_CAPABILITY_UNVERIFIED`);
    result[key] = value[key];
  }
  return result;
}
export function configDocument(value) {
  const v = unwrap(value);
  return { version: version(v.version), config: preferences(v.config, { allowImage: true }) };
}
export const EMPTY_CONFIG = Object.freeze({ enabled_models: null, selection: null, image_generation: false, video_generation: false, audio_generation: false });
export function deviceStatus(value) {
  const data = unwrap(value);
  ensure(object(data) && Number.isSafeInteger(data.device_id) && data.device_id > 0 &&
    Array.isArray(data.scopes) && data.scopes.every(scope => SCOPES.includes(scope)) && new Set(data.scopes).size === data.scopes.length &&
    Number.isSafeInteger(data.expires_at) && data.expires_at >= 0 && typeof data.requires_reauthorization === 'boolean', 'INVALID_DEVICE_STATUS');
  ensure(data.requires_reauthorization || data.expires_at > 0, 'INVALID_DEVICE_EXPIRY');
  if (data.expires_at > 0 && data.expires_at * 1000 <= Date.now()) throw new PluginError('DEVICE_EXPIRED', 401);
  return { device_id: data.device_id, scopes: [...data.scopes], expires_at: data.expires_at, requires_reauthorization: data.requires_reauthorization };
}
export function publicAccount(value, base = BASE_URL) {
  const a = unwrap(value);
  const quota = x => object(x) && Number.isSafeInteger(x.amount) && x.amount >= 0 && x.currency === 'SITE_QUOTA'
    ? { amount: x.amount, currency: 'SITE_QUOTA' } : null;
  const reward = object(a.reward) && a.reward.type === 'SITE_CREDIT_REFERRAL' && a.reward.rate === 0.05
    ? { type: 'SITE_CREDIT_REFERRAL', rate: 0.05, activation: text(a.reward.activation, 80) ? a.reward.activation : 'UNKNOWN' }
    : { type: 'SITE_CREDIT_REFERRAL', rate: 0.05, activation: 'UNKNOWN' };
  return {
    display_name: text(a.display_name, 80) ? a.display_name : null,
    group: text(a.group, 64) ? a.group : null,
    balance: quota(a.balance),
    quota_per_unit: Number.isSafeInteger(a.quota_per_unit) && a.quota_per_unit > 0 ? a.quota_per_unit : null,
    usage: object(a.usage) ? {
      spent: quota(a.usage.spent), tokens: Number.isSafeInteger(a.usage.tokens) && a.usage.tokens >= 0 ? a.usage.tokens : null,
      period: text(a.usage.period, 80) ? a.usage.period : null,
    } : null,
    recharge_url: safeSiteLink(a.recharge_url, `${base}/wallet`, base),
    invite_url: safeSiteLink(a.invite_url, `${base}/wallet`, base),
    discount: { available: false, rate: null, conditions: null },
    reward,
  };
}
