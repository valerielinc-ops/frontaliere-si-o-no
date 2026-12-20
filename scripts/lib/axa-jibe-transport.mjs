import { fetchJson } from './crawler-template.mjs';
import { fetchSourceViaRelay } from './source-relay-fetch.mjs';
import { withResidentialStore } from './residential-store-gate.mjs';
import { isConnectionLevelFetchError, WAF_IP_BLOCK_STATUS } from './transient-fetch.mjs';
import { looksLikeAntiBotChallenge } from './jina-proxy.mjs';

function isExactAxaJibeListingUrl(rawUrl) {
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    return false;
  }
  if (
    target.protocol !== 'https:'
    || target.hostname.toLowerCase() !== 'careers.axa.com'
    || target.username
    || target.password
    || target.port
    || target.pathname !== '/api/jobs'
    || target.hash
  ) return false;

  const params = [...target.searchParams.entries()];
  const keys = new Set(params.map(([key]) => key));
  const page = target.searchParams.get('page');
  return params.length === 3
    && keys.size === 3
    && keys.has('country')
    && keys.has('page')
    && keys.has('limit')
    && target.searchParams.get('country') === 'Switzerland'
    && /^(?:[1-9]|1\d|20)$/u.test(page || '')
    && target.searchParams.get('limit') === '100';
}

function isAxaJibeWafChallenge(url, error) {
  if (
    !isExactAxaJibeListingUrl(url)
    || error?.status !== 200
    || error?.cause?.name !== 'SyntaxError'
  ) return false;

  const response = error.response;
  if (response?.status !== 200 || !isExactAxaJibeListingUrl(response.url)) return false;
  const contentType = String(response.headers?.get?.('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
  return contentType === 'text/html' && looksLikeAntiBotChallenge(error.responseBody);
}

/**
 * Fetch one AXA Jibe listing page as JSON. The public API is structured data,
 * so the HTML-only Jina fallback is not a valid transport for this request.
 * On a direct connection failure or a known egress-IP block, use the
 * authenticated source relay and parse its original response body as JSON.
 *
 * @param {string} url
 * @param {{ timeoutMs?: number, fetchJsonImpl?: typeof fetchJson,
 *   relayImpl?: typeof fetchSourceViaRelay, env?: Record<string, string | undefined> }} [options]
 * @returns {Promise<object>}
 */
export async function fetchAxaJibeListingJson(url, {
  timeoutMs = 20_000,
  fetchJsonImpl = fetchJson,
  relayImpl = fetchSourceViaRelay,
  env = process.env,
} = {}) {
  if (!isExactAxaJibeListingUrl(url)) {
    throw new TypeError(`AXA Jibe relay accepts only the Swiss listing endpoint: ${url}`);
  }

  try {
    const direct = await fetchJsonImpl(url, {
      timeoutMs,
      method: 'GET',
      headers: { Accept: 'application/json' },
      returnResponse: true,
      fetchImpl: withResidentialStore(globalThis.fetch),
    });
    if (!direct || typeof direct !== 'object' || !Object.hasOwn(direct, 'data') || !Object.hasOwn(direct, 'response')) {
      throw new TypeError('AXA Jibe JSON transport did not return its response envelope');
    }
    return direct.data;
  } catch (directError) {
    const isChallenge = isAxaJibeWafChallenge(url, directError);
    if (
      !isChallenge
      && !isConnectionLevelFetchError(directError)
      && !WAF_IP_BLOCK_STATUS.has(directError?.status)
    ) {
      throw directError;
    }

    const deadline = Date.now() + timeoutMs;
    let relayed;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      relayed = await relayImpl(url, { timeoutMs: remaining, env, method: 'GET' });
      if (relayed?.upstream !== true || relayed.status !== 429 || attempt === 2) break;
      const hint = String(relayed.retryAfter || '').trim();
      const seconds = /^\d+$/.test(hint) ? Number(hint) * 1000 : NaN;
      const date = Date.parse(hint);
      const delay = Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 1000;
      if (delay >= deadline - Date.now()) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (relayed?.upstream === true && relayed.status >= 200 && relayed.status < 300) {
      try {
        return JSON.parse(relayed.text);
      } catch (parseError) {
        throw new Error(
          `AXA source relay returned invalid JSON for ${url}: ${parseError?.message || parseError}`,
          { cause: parseError },
        );
      }
    }

    // Only an upstream-marked response is evidence that AXA answered. A relay
    // auth/cap/transport error (including its own 422) must not be relabelled
    // as an AXA HTTP status.
    if (relayed?.upstream === true) {
      const relayError = new Error(`AXA listing endpoint returned HTTP ${relayed.status} via source relay for ${url}`);
      relayError.status = relayed.status;
      relayError.retryAfter = relayed.retryAfter;
      relayError.cause = directError;
      throw relayError;
    }
    if (relayed) {
      console.warn(`⚠️ AXA source relay returned HTTP ${relayed.status} for ${url}; preserving the direct-fetch failure.`);
    }
    throw directError;
  }
}
