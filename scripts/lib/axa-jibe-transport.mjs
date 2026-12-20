import { fetchJson } from './crawler-template.mjs';
import { fetchSourceViaRelay } from './source-relay-fetch.mjs';
import { isConnectionLevelFetchError, WAF_IP_BLOCK_STATUS } from './transient-fetch.mjs';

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
  try {
    return await fetchJsonImpl(url, {
      timeoutMs,
      headers: { Accept: 'application/json' },
    });
  } catch (directError) {
    // fetchJson tags an invalid body as retryable, but it proves AXA answered;
    // switching egress cannot repair a response/protocol defect.
    if (directError?.cause instanceof SyntaxError) throw directError;
    if (!isConnectionLevelFetchError(directError) && !WAF_IP_BLOCK_STATUS.has(directError?.status)) {
      throw directError;
    }

    const relayed = await relayImpl(url, { timeoutMs, env, method: 'GET' });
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
      relayError.cause = directError;
      throw relayError;
    }
    if (relayed) {
      console.warn(`⚠️ AXA source relay returned HTTP ${relayed.status} for ${url}; preserving the direct-fetch failure.`);
    }
    throw directError;
  }
}
