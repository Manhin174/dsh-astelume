import { PATHS, PluginError, ensure, object, text, unwrap } from './contract.js';

function count(n) {
  ensure(Number.isSafeInteger(n) && n >= 0, 'INVALID_USAGE');
  return n;
}

// Whitelist fields: do not expose raw logs, keys or arbitrary server metadata.
export async function readUsage(api, vault, range = 'day', signal) {
  ensure(['day', 'week', 'month'].includes(range), 'INVALID_USAGE_RANGE');
  const local = await vault.record();
  if (!local || local.mode) return { available: false, reason: 'DEVICE_REQUIRED' };
  try {
    const data = unwrap(await api.request(`${PATHS.usage}?range=${range}`, { expected: local, signal }));
    ensure(object(data) && data.range === range && object(data.totals) && Array.isArray(data.models) &&
      Array.isArray(data.buckets) && data.buckets.length === ({ day: 24, week: 7, month: 30 })[range], 'INVALID_USAGE');
    const unit = count(data.quota_per_unit);
    ensure(unit > 0, 'INVALID_USAGE');
    const common = row => {
      ensure(object(row), 'INVALID_USAGE');
      return { quota: count(row.quota), requests: count(row.requests), amount: row.quota / unit };
    };
    return { available: true, range, quota_per_unit: unit,
      start_at: count(data.start_at), end_at: count(data.end_at),
      totals: { ...common(data.totals), prompt_tokens: count(data.totals.prompt_tokens), completion_tokens: count(data.totals.completion_tokens) },
      models: data.models.map(row => {
        ensure(text(row?.model) || row?.model === '', 'INVALID_USAGE');
        return { ...common(row), model: row.model, tokens: count(row.tokens) };
      }),
      buckets: data.buckets.map(row => ({ ...common(row), timestamp: count(row.timestamp), tokens: count(row.tokens) })),
    };
  } catch (error) {
    if (error instanceof PluginError && ['BACKEND_NOT_DEPLOYED', 'DSH_SCOPE_REQUIRED'].includes(error.code)) {
      return { available: false, reason: error.code };
    }
    throw error;
  }
}
