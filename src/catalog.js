import { ensure, object, text, PluginError, unwrap } from './contract.js';

export const PROTOCOLS = Object.freeze({ openai: '/v1/chat/completions', 'openai-response': '/v1/responses', anthropic: '/v1/messages', gemini: '/v1beta/models/{model}:streamGenerateContent?alt=sse' });
export const NATIVE_CATALOG_EVIDENCE = 'NATIVE_AUTHORIZED_NOT_SUPPLIER_TESTED';
const VISION_MODEL_RE = /^(?:claude-(?:3|4)|gpt-(?:4o|4\.1|4\.5|5|o1|o3|o4)|chatgpt-4o|gemini-(?:1\.5|2|2\.5|3)|qwen(?:2\.5|3)?-vl|qvq|glm-4v|glm-4\.5v|doubao-.*vision|kimi-vl|llama-3\.2-.*vision|pixtral|mistral-small-3\.1)/i;
const PROTOCOL_ORDER = ['openai', 'openai-response', 'anthropic', 'gemini'];

export function inferInputModalities(modelName, declaredModalities, visionFlag) {
  if (Array.isArray(declaredModalities)) {
    const valid = [...new Set(declaredModalities.filter(m => m === 'text' || m === 'image'))];
    if (valid.length > 0) return valid.includes('text') ? valid : ['text', ...valid];
  }
  if (visionFlag === true) return ['text', 'image'];
  if (visionFlag === false) return ['text'];
  const bare = String(modelName ?? '').replace(/^(?:anthropic|openai|google|meta|xai|mistralai)\//i, '');
  return VISION_MODEL_RE.test(bare) ? ['text', 'image'] : ['text'];
}

export function preferredProtocol(modelName, protocols) {
  const list = Array.isArray(protocols) ? protocols.filter(p => Object.hasOwn(PROTOCOLS, p)) : [];
  if (!list.length) return null;
  const bare = String(modelName ?? '').replace(/^(?:anthropic|openai|google)\//i, '').toLowerCase();
  if (bare.startsWith('claude') && list.includes('anthropic')) return 'anthropic';
  if (bare.startsWith('gemini') && list.includes('gemini')) return 'gemini';
  if (/^(?:gpt-5|o1|o3|o4|codex)/.test(bare) && list.includes('openai-response')) return 'openai-response';
  for (const p of PROTOCOL_ORDER) if (list.includes(p)) return p;
  return list[0];
}

export function routeId(model, group, protocol) { return [model, group, protocol].map(encodeURIComponent).join('::'); }
export function parseRoute(id) {
  const parts = id.split('::'); ensure(parts.length === 3, 'INVALID_MODEL_ROUTE');
  let decoded; try { decoded = parts.map(decodeURIComponent); } catch { throw new PluginError('INVALID_MODEL_ROUTE'); }
  const [model, group, protocol] = decoded;
  ensure(text(model) && text(group) && Object.hasOwn(PROTOCOLS, protocol), 'INVALID_MODEL_ROUTE');
  return { model, group, protocol };
}
export function catalogFromCatalog(value) {
  const data = unwrap(value);
  const ratios = object(value) && object(value.group_ratio) ? value.group_ratio : {};
  ensure(Array.isArray(data), 'INVALID_CATALOG');
  const rows = []; const seen = new Set();
  for (const m of data) {
    if (!object(m) || !text(m.model_name) || !Array.isArray(m.enable_groups) || !Array.isArray(m.supported_endpoint_types)) continue;
    for (const group of m.enable_groups) for (const protocol of m.supported_endpoint_types) {
      if (!text(group) || !Object.hasOwn(PROTOCOLS, protocol)) continue;
      const id = routeId(m.model_name, group, protocol); if (seen.has(id)) continue; seen.add(id);
      const ratio = ratios[group];
      rows.push({ id, model: m.model_name, group, protocol,
        ratio: Number.isFinite(ratio) && ratio >= 0 ? ratio : null,
        protocol_evidence: text(m.protocol_evidence, 80) ? m.protocol_evidence : 'DECLARED_NOT_SUPPLIER_VERIFIED',
        context_window: Number.isSafeInteger(m.context_window) && m.context_window > 0 ? m.context_window : null,
        max_tokens: Number.isSafeInteger(m.max_tokens) && m.max_tokens > 0 ? m.max_tokens : null,
        reasoning: Array.isArray(m.reasoning_levels) ? [...new Set(m.reasoning_levels.filter(x => text(x, 32)))] : [],
        input_modalities: inferInputModalities(m.model_name, m.input_modalities, m.vision),
      });
    }
  }
  return rows;
}
export function routeAllowed(row, document, rows = []) {
  if (!document || row.group === 'auto' || !Number.isFinite(row.ratio) || row.ratio < 0) return false;
  // A device grant is an independent upper bound. Its zero is literal,
  // whereas a policy ceiling of zero anchors to the first group's ratio.
  const grant = document.authorization;
  if (grant && (!grant.models.includes(row.model) || !grant.model_groups[row.model]?.includes(row.group) ||
      row.ratio > grant.max_group_ratio || document.expires_at && document.expires_at * 1000 <= Date.now())) return false;
  if (document.legacy && document.policy === null) return true;
  const policy = document.policy;
  if (!policy) return false;
  const groups = policy.mode === 'custom' ? policy.model_groups[row.model] : policy.groups;
  if (!Array.isArray(groups) || !groups.includes(row.group) || policy.auto_failover === false && row.group !== groups[0]) return false;
  if (policy.include_future_models === false && !policy.authorized_models?.includes(row.model)) return false;
  let ceiling = Object.hasOwn(policy.model_max_group_ratios ?? {}, row.model)
    ? policy.model_max_group_ratios[row.model] : policy.max_group_ratio;
  if (ceiling === 0) {
    // Use a present first-group ratio, never a guessed fallback ratio. If the
    // first group is absent, the authenticated server catalog owns the anchor.
    const anchor = rows.find(candidate => candidate.model === row.model && candidate.group === groups[0]);
    if (!anchor || !Number.isFinite(anchor.ratio) || anchor.ratio < 0) return true;
    ceiling = anchor.ratio;
  }
  return row.ratio <= ceiling;
}
export function effectiveCatalog(rows, document) {
  const allowed = rows.filter(row => routeAllowed(row, document, rows));
  const policy = document?.policy;
  if (!policy) return allowed;
  // Keep each model's ordered fallback preference without inventing an auto
  // route. Every actual dispatch narrows to one authenticated catalog group.
  return allowed.sort((a, b) => a.model.localeCompare(b.model) ||
    (policy.mode === 'custom' ? policy.model_groups[a.model] : policy.groups).indexOf(a.group) -
    (policy.mode === 'custom' ? policy.model_groups[b.model] : policy.groups).indexOf(b.group));
}

export function validateSelection(config, rows) {
  if (config.enabled_models !== null) {
    const known = new Set(rows.map(r => r.model));
    ensure(config.enabled_models.every(m => known.has(m)), 'MODEL_NOT_IN_CATALOG');
  }
  if (!config.selection) return;
  const s = config.selection;
  const row = rows.find(r => r.model === s.model && r.group === s.group && r.protocol === s.protocol);
  ensure(row, 'ROUTE_NOT_IN_POLICY');
  ensure(config.enabled_models === null || config.enabled_models.includes(s.model), 'MODEL_NOT_WHITELISTED');
  ensure(s.reasoning === null || row.reasoning.includes(s.reasoning), 'REASONING_NOT_DECLARED');
}
