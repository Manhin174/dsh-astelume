export const NS = 'dsh-astelume';
export const PREFIX = '/astelume-plugin';

export async function request(action, method = 'GET', body, signal) {
  // Keep the local path and its query intact. Never surface transport errors or echoed credentials.
  const options = {
    method,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: method === 'GET'
      ? { accept: 'application/json' }
      : { accept: 'application/json', 'content-type': 'application/json', 'x-astelume-action': '1' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  };
  let response;
  try { response = await fetch(`${PREFIX}/${action}`, options); }
  catch { throw new Error('NETWORK_UNAVAILABLE'); }
  let value;
  try { value = await response.json(); }
  catch { throw new Error('INVALID_HOST_RESPONSE'); }
  if (!response.ok || value?.error) {
    const code = value?.error;
    const safe = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(code) &&
      !(body?.api_key && code.includes(body.api_key));
    throw new Error(safe ? code : 'HOST_OPERATION_FAILED');
  }
  return value;
}

export function formatQuota(quota, quotaPerUnit, unknownLabel = 'Unavailable') {
  if (!quota || typeof quota.amount !== 'number') return { primary: unknownLabel, native: null };
  const native = `${quota.amount.toLocaleString()} ${quota.currency || 'SITE_QUOTA'}`;
  if (Number.isSafeInteger(quotaPerUnit) && quotaPerUnit > 0) {
    const dollars = (quota.amount / quotaPerUnit).toFixed(4).replace(/\.?0+$/, '');
    return { primary: `$${dollars}`, native };
  }
  return { primary: native, native: null };
}

export function parseAstelumeRouteId(id) {
  if (typeof id !== 'string') return null;
  const parts = id.split('::');
  if (parts.length !== 3) return null;
  try {
    const [model, group, protocol] = parts.map(decodeURIComponent);
    return model && group && protocol ? { model, group, protocol } : null;
  } catch {
    return null;
  }
}
