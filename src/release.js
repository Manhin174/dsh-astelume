import manifest from '../package.json' with { type: 'json' };
import { BASE_URL, PluginError, object } from './contract.js';
import { jsonResponse } from './http.js';

export const RELEASE_URL = BASE_URL + '/astelume/dsh-release.json';
const slug = 'Manhin174/dsh-astelume';
const repository = 'https://github.com/' + slug;
const invalid = () => new PluginError('INVALID_RELEASE', 502);

// Only stable, canonical tags from the two distribution channels are actionable.
// Never copy a command, URL or repository name from a remote document.
function parts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value)) throw invalid();
  return value.split('.').map(Number);
}

export function releaseInfo(value) {
  if (!object(value)) throw invalid();
  const { version, sha256 } = value;
  const current = manifest.version;
  const next = parts(version);
  const installed = parts(current);
  const download = BASE_URL + '/astelume/dsh-astelume-' + version + '.tgz';
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256) ||
      value.repository !== repository || value.release !== repository + '/releases/tag/v' + version ||
      value.download !== download) throw invalid();
  const difference = next.findIndex((n, i) => n !== installed[i]);
  return {
    current, version, available: difference >= 0 && next[difference] > installed[difference],
    sha256: sha256.toLowerCase(),
    github: 'dsh plugin --profile web add github:' + slug + '#v' + version,
    tgz: 'dsh plugin --profile web add ' + download,
  };
}

// Called only by an explicit user action. A custom endpoint and the user's
// credentials must never participate in release discovery.
export async function checkRelease(signal, fetcher = fetch) {
  const timeout = AbortSignal.timeout(10000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    combined.throwIfAborted();
    const response = await fetcher(RELEASE_URL, {
      method: 'GET', headers: { accept: 'application/json' }, signal: combined,
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (response.status !== 200 || response.redirected || (response.url && response.url !== RELEASE_URL)) {
      await response.body?.cancel();
      throw invalid();
    }
    const value = await jsonResponse(response, 16384);
    combined.throwIfAborted();
    return releaseInfo(value);
  } catch (error) {
    if (signal?.aborted) throw new PluginError('CANCELLED', 499);
    if (error instanceof PluginError) throw invalid();
    throw new PluginError('UPDATE_CHECK_FAILED', 503);
  }
}
