import { PluginError, object } from './contract.js';

export const ADVANCED_DEFAULTS = Object.freeze({
  anthropic_cache: true,
  auxiliary_economy: true,
  low_balance_usd: 1,
});

function valid(field, value) {
  if (field === 'low_balance_usd') return Number.isFinite(value) && value >= 0 && value <= 1000000;
  return Object.hasOwn(ADVANCED_DEFAULTS, field) && typeof value === 'boolean';
}

export function advancedFromPrefs(prefs) {
  const settings = { ...ADVANCED_DEFAULTS };
  for (const field of Object.keys(settings)) {
    if (valid(field, prefs?.[field])) settings[field] = prefs[field];
  }
  return settings;
}

// Advanced preferences are local and connection-bound. This endpoint has no
// authority over a media toggle, model allowlist, endpoint or routing policy.
export function advancedPatch(input) {
  if (!object(input)) throw new PluginError('INVALID_ADVANCED_SETTINGS');
  const { connection, ...patch } = input;
  if (!Object.keys(patch).length || !Object.entries(patch).every(([field, value]) => valid(field, value))) {
    throw new PluginError('INVALID_ADVANCED_SETTINGS');
  }
  return patch;
}
