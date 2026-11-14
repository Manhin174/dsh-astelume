import { ensure, object, text, PluginError, unwrap } from './contract.js';

export const PROTOCOLS = Object.freeze({ openai: '/v1/chat/completions', 'openai-response': '/v1/responses', anthropic: '/v1/messages', gemini: '/v1beta/models/{model}:streamGenerateContent?alt=sse' });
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
      });
    }
  }
  return rows;
}
export function routeAllowed(row, document) {
  if (!document || row.group === 'auto' || row.ratio === null) return false;
  if (document.legacy && document.policy === null) return true;
  const policy = document.policy;
  if (!policy) return false;
  const groups = policy.mode === 'custom' ? policy.model_groups[row.model] : policy.groups;
  // The authenticated catalog has already applied the backend's zero-ceiling
  // first-group anchor, token permissions and live channel availability.
  return groups?.includes(row.group) === true && (policy.max_group_ratio === 0 || row.ratio <= policy.max_group_ratio);
}
export function effectiveCatalog(rows, document) {
  const allowed = rows.filter(row => routeAllowed(row, document));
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
