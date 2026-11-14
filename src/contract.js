export const BASE_URL = 'https://astelume.cc.cd';
export const PROVIDER = 'astelume';
export const OWNER = 'dsh-astelume';
export const PREFIX = '/astelume-plugin';
export const PATHS = Object.freeze({
  start: '/api/astelume/dsh/device/start', poll: '/api/astelume/dsh/device/poll',
  account: '/api/astelume/dsh/account', config: '/api/astelume/dsh/config',
  routing: '/api/astelume/dsh/routing', catalog: '/api/astelume/dsh/catalog',
  revoke: '/api/astelume/dsh/device/revoke',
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
export function safeSiteLink(value, fallback = BASE_URL) {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  try {
    const u = new URL(value, BASE_URL);
    if (u.origin !== BASE_URL || u.username || u.password || u.hash) return fallback;
    if ([...u.searchParams.keys()].some(k => /key|token|secret|verifier|device_code/i.test(k))) return fallback;
    return u.href;
  } catch { return fallback; }
}
export function stringList(value, max = 2000) {
  ensure(Array.isArray(value) && value.length <= max && value.every(v => text(v)), 'INVALID_LIST');
  ensure(new Set(value).size === value.length, 'DUPLICATE_VALUE');
  return [...value];
}
export function routingPolicy(input) {
  ensure(object(input), 'INVALID_ROUTING');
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
  return { version: version(input.version), mode: input.mode, groups, model_groups: modelGroups,
    max_group_ratio: input.max_group_ratio, max_requests_per_minute: input.max_requests_per_minute };
}
export function routingDocument(value) {
  const doc = unwrap(value);
  ensure(object(doc) && Object.hasOwn(doc, 'policy') && typeof doc.legacy === 'boolean', 'INVALID_ROUTING_DOCUMENT');
  const policy = doc.policy === null ? null : routingPolicy(doc.policy);
  ensure(version(doc.version) === (policy?.version ?? doc.version), 'ROUTING_VERSION_MISMATCH');
  ensure(doc.legacy === (policy === null), 'INVALID_ROUTING_LEGACY');
  return { version: doc.version, policy, legacy: doc.legacy };
}
export function preferences(value) {
  ensure(object(value), 'INVALID_CONFIG');
  const enabled_models = value.enabled_models === null ? null : stringList(value.enabled_models, 1000);
  const selection = value.selection === null ? null : (() => {
    ensure(object(value.selection) && text(value.selection.model) && text(value.selection.group), 'INVALID_SELECTION');
    ensure(['openai', 'openai-response', 'anthropic', 'gemini'].includes(value.selection.protocol), 'INVALID_PROTOCOL');
    ensure(value.selection.reasoning === null || text(value.selection.reasoning, 32), 'INVALID_REASONING');
    return { model: value.selection.model, group: value.selection.group, protocol: value.selection.protocol, reasoning: value.selection.reasoning };
  })();
  // No unknown field is echoed to the browser or persisted. Image admission is closed.
  ensure(value.image_generation === false, 'IMAGE_CAPABILITY_UNVERIFIED');
  return { enabled_models, selection, image_generation: false };
}
export function configDocument(value) {
  const v = unwrap(value);
  return { version: version(v.version), config: preferences(v.config) };
}
export const EMPTY_CONFIG = Object.freeze({ enabled_models: null, selection: null, image_generation: false });
export function publicAccount(value) {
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
    recharge_url: safeSiteLink(a.recharge_url, `${BASE_URL}/wallet`),
    invite_url: safeSiteLink(a.invite_url, `${BASE_URL}/wallet`),
    discount: { available: false, rate: null, conditions: null },
    reward,
  };
}
