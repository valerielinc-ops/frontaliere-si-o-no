#!/usr/bin/env node

import { readBoundedResponseBytes } from './bounded-response-body.mjs';
import { SOURCE_RELAY_URL } from '../../functions/src/sourceRelayConfig.js';

export const SOURCE_RELAY_OIDC_AUDIENCE = 'frontaliere-jobs-source-relay';
export const SOURCE_RELAY_GCP_AUDIENCE = SOURCE_RELAY_URL;
export const SOURCE_RELAY_TIMEOUT_MS = 20_000;
export const SOURCE_RELAY_MAX_ATTEMPTS = 3;
export const SOURCE_RELAY_RETRY_DELAY_MS = 1_200;
export const SOURCE_RELAY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const GITHUB_OIDC_REQUEST_HOSTS = new Set([
  'token.actions.githubusercontent.com',
  'vstoken.actions.githubusercontent.com',
  'pipelines.actions.githubusercontent.com',
]);
// Hosted runners get a regional runtime host (e.g. pipelinesghubeus22.…)
// directly under GitHub's own actions.githubusercontent.com zone, so the
// exact-match list above rejected every real ACTIONS_ID_TOKEN_REQUEST_URL
// (#20279: the relay never got its token, for Workday and for stadt-chur
// alike). Exactly ONE label under that zone is accepted: nested names such as
// evil.pipelines.actions.githubusercontent.com stay rejected. The https,
// authority, userinfo and port checks below still apply.
const GITHUB_OIDC_REGIONAL_HOST_RE = /^[a-z0-9][a-z0-9-]*\.actions\.githubusercontent\.com$/u;

function isGithubOidcRequestHost(hostname) {
  return GITHUB_OIDC_REQUEST_HOSTS.has(hostname) || GITHUB_OIDC_REGIONAL_HOST_RE.test(hostname);
}
/** Workflow flag set only on the relay members' launch steps (see the crawler group generator). */
export const SOURCE_RELAY_REQUIRED_ENV = 'JOBS_SOURCE_RELAY_REQUIRED';
/** Google ID token minted by google-github-actions/auth for the private Cloud Run invoker gate. */
export const SOURCE_RELAY_ID_TOKEN_ENV = 'JOBS_SOURCE_RELAY_ID_TOKEN';
/** GCP runner auth mode; its token is minted lazily and never put in process.env. */
export const SOURCE_RELAY_GCP_AUTH_ENV = 'JOBS_SOURCE_RELAY_GCP_AUTH';

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function envValue(env, name) {
  const value = env?.[name];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function relayTimeoutMs(timeoutMs, env) {
  return positiveNumber(
    timeoutMs ?? envValue(env, 'JOBS_SOURCE_RELAY_TIMEOUT_MS'),
    SOURCE_RELAY_TIMEOUT_MS,
  );
}

function relayDeadline(timeoutMs) {
  const controller = new AbortController();
  const deadlineAt = Date.now() + timeoutMs;
  const timeoutError = new Error('source_relay_deadline_exceeded');
  timeoutError.code = 'source_relay_deadline_exceeded';
  let rejectTimeout;
  const timeoutPromise = new Promise((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => {
    controller.abort();
    rejectTimeout(timeoutError);
  }, timeoutMs);

  return {
    controller,
    deadlineAt,
    timeoutError,
    timeoutPromise,
    clear() {
      clearTimeout(timer);
    },
  };
}

function assertRelayDeadline(deadline) {
  if (deadline.controller.signal.aborted || Date.now() >= deadline.deadlineAt) {
    throw deadline.timeoutError;
  }
}

function withinRelayDeadline(value, deadline) {
  assertRelayDeadline(deadline);
  return Promise.race([value, deadline.timeoutPromise]);
}

function fetchWithinRelayDeadline(fetchImpl, input, init, deadline) {
  return withinRelayDeadline(
    Promise.resolve().then(() => fetchImpl(input, {
      ...init,
      signal: deadline.controller.signal,
    })),
    deadline,
  );
}

function sleepWithinRelayDeadline(delayMs, deadline) {
  assertRelayDeadline(deadline);
  const remainingMs = Math.max(0, deadline.deadlineAt - Date.now());
  const effectiveDelayMs = Math.min(Math.max(0, Number(delayMs) || 0), remainingMs);
  if (effectiveDelayMs <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      deadline.controller.signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(deadline.timeoutError);
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, effectiveDelayMs);
    deadline.controller.signal.addEventListener('abort', onAbort, { once: true });
  });
}

function responseHeader(response, name) {
  return typeof response?.headers?.get === 'function'
    ? response.headers.get(name)
    : null;
}

function retryAfterMs(response, fallbackMs) {
  const header = responseHeader(response, 'retry-after');
  if (!header) return fallbackMs;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const dateMs = Date.parse(header);
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - Date.now()) : fallbackMs;
}

function relayErrorCode(text) {
  if (typeof text !== 'string') return '';
  try {
    const payload = JSON.parse(text);
    return typeof payload?.error === 'string' ? payload.error : '';
  } catch {
    return '';
  }
}

/**
 * GitHub Actions keeps its existing pair of credentials: Cloud Run checks the
 * Google ID token in X-Serverless-Authorization, then the handler verifies the
 * GitHub OIDC token in Authorization. The GCP runner uses its single
 * audience-bound identity token for both headers; the handler applies the
 * narrower service-account and AXA target policy.
 */
function relayRequestHeaders(token, env, { json = false } = {}) {
  const gcpAuth = envValue(env, SOURCE_RELAY_GCP_AUTH_ENV) === '1';
  const headers = {
    Accept: 'text/html, application/json',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
  if (gcpAuth) {
    headers.Authorization = `Bearer ${token}`;
    headers['X-Serverless-Authorization'] = `Bearer ${token}`;
    return headers;
  }
  headers.Authorization = `Bearer ${token}`;
  const googleIdToken = envValue(env, SOURCE_RELAY_ID_TOKEN_ENV);
  if (googleIdToken) headers['X-Serverless-Authorization'] = `Bearer ${googleIdToken}`;
  return headers;
}

/**
 * Fail closed before crawling when a required relay member lacks its configured
 * GitHub Actions credentials or the exact GCP relay URL for AXA. AXA's short-
 * lived metadata token is intentionally minted later, only on relay fallback.
 */
export function assertSourceRelayReady(env = process.env) {
  if (envValue(env, SOURCE_RELAY_REQUIRED_ENV) !== '1') return false;
  const gcpAuth = envValue(env, SOURCE_RELAY_GCP_AUTH_ENV) === '1';
  const missing = [];
  const relayUrl = envValue(env, 'JOBS_SOURCE_RELAY_URL');
  if (!relayUrl) missing.push('JOBS_SOURCE_RELAY_URL');
  else {
    if (gcpAuth) {
      if (relayUrl !== SOURCE_RELAY_URL) missing.push('JOBS_SOURCE_RELAY_URL (exact Cloud Run audience)');
    } else {
      let protocol = '';
      try { protocol = new URL(relayUrl).protocol; } catch { /* reported below */ }
      if (protocol !== 'https:') missing.push('JOBS_SOURCE_RELAY_URL (https)');
    }
  }
  if (!gcpAuth) {
    if (!envValue(env, SOURCE_RELAY_ID_TOKEN_ENV)) missing.push(SOURCE_RELAY_ID_TOKEN_ENV);
    if (!envValue(env, 'ACTIONS_ID_TOKEN_REQUEST_URL') || !envValue(env, 'ACTIONS_ID_TOKEN_REQUEST_TOKEN')) {
      missing.push('ACTIONS_ID_TOKEN_REQUEST_URL/ACTIONS_ID_TOKEN_REQUEST_TOKEN (permissions: id-token: write)');
    }
  }
  if (missing.length === 0) return true;
  const source = gcpAuth
    ? 'the GCP metadata-server identity token was unavailable for this AXA crawler'
    : 'the google-github-actions/auth step of this crawler group did not deliver the relay credentials';
  const error = new Error(
    `source_relay_auth_unavailable: ${SOURCE_RELAY_REQUIRED_ENV}=1 but missing ${missing.join(', ')}; `
      + source,
  );
  error.code = 'source_relay_auth_unavailable';
  throw error;
}

/** Mint the relay's audience-bound identity token from the active GCP runner only. */
export async function requestGcpMetadataIdToken({
  fetchImpl = globalThis.fetch,
  audience = SOURCE_RELAY_GCP_AUDIENCE,
  timeoutMs = 5_000,
  signal,
} = {}) {
  if (audience !== SOURCE_RELAY_GCP_AUDIENCE) throw new Error('gcp_metadata_audience_not_allowed');
  const endpoint = new URL('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity');
  endpoint.searchParams.set('audience', audience);
  endpoint.searchParams.set('format', 'full');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromParent = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortFromParent, { once: true });
  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: { 'Metadata-Flavor': 'Google' },
      signal: controller.signal,
    });
    if (!response?.ok) throw new Error(`gcp_metadata_http_${response?.status || 'unavailable'}`);
    const token = String(await response.text() || '').trim();
    if (!token || token.length > 8_192) throw new Error('gcp_metadata_token_missing');
    return token;
  } catch (error) {
    if (error?.message?.startsWith('gcp_metadata_')) throw error;
    throw new Error('gcp_metadata_id_token_unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromParent);
  }
}

async function readRelayBody(response, deadline, { binary = false } = {}) {
  const pdf = binary && response?.status === 200 && responseHeader(response, 'content-type') === 'application/pdf';
  const contentLength = Number.parseInt(responseHeader(response, 'content-length') || '', 10);
  if (Number.isFinite(contentLength) && contentLength > SOURCE_RELAY_MAX_RESPONSE_BYTES) {
    throw new Error('source_relay_response_too_large');
  }

  if (typeof response?.body?.getReader === 'function') {
    const bytes = await withinRelayDeadline(
      readBoundedResponseBytes(response, SOURCE_RELAY_MAX_RESPONSE_BYTES),
      deadline,
    );
    if (bytes === null) throw new Error('source_relay_response_too_large');
    return pdf ? Buffer.from(bytes) : new TextDecoder().decode(bytes);
  }

  if (!pdf && typeof response?.text === 'function') {
    const text = await withinRelayDeadline(
      Promise.resolve().then(() => response.text()),
      deadline,
    );
    if (typeof text !== 'string') throw new Error('source_relay_body_unreadable');
    if (Buffer.byteLength(text, 'utf8') > SOURCE_RELAY_MAX_RESPONSE_BYTES) {
      throw new Error('source_relay_response_too_large');
    }
    return text;
  }

  throw new Error('source_relay_body_unreadable');
}

async function requestGithubOidcToken({
  fetchImpl,
  env,
  audience = SOURCE_RELAY_OIDC_AUDIENCE,
  deadline,
  timeoutMs,
}) {
  const requestUrl = envValue(env, 'ACTIONS_ID_TOKEN_REQUEST_URL');
  const requestToken = envValue(env, 'ACTIONS_ID_TOKEN_REQUEST_TOKEN');
  if (!requestUrl || !requestToken) return null;

  const ownedDeadline = deadline || relayDeadline(relayTimeoutMs(timeoutMs, env));

  try {
    const tokenUrl = new URL(requestUrl);
    // WHATWG URL drops an explicit default port, so compare the raw authority too.
    const requestAuthority = requestUrl.match(/^https:\/\/([^/?#]*)/iu)?.[1] || '';
    if (
      tokenUrl.protocol !== 'https:'
      || !isGithubOidcRequestHost(tokenUrl.hostname)
      || requestAuthority.toLowerCase() !== tokenUrl.hostname
      || tokenUrl.username
      || tokenUrl.password
      || tokenUrl.port
    ) throw new Error('github_oidc_request_url_not_allowed');
    tokenUrl.searchParams.set('audience', audience);
    const response = await fetchWithinRelayDeadline(fetchImpl, tokenUrl, {
      method: 'GET',
      headers: {
        Authorization: `bearer ${requestToken}`,
        Accept: 'application/json',
      },
    }, ownedDeadline);
    if (!response?.ok) throw new Error(`github_oidc_token_${response?.status || 'unavailable'}`);
    const payload = await withinRelayDeadline(
      Promise.resolve().then(() => response.json()),
      ownedDeadline,
    );
    if (typeof payload?.value !== 'string' || !payload.value) throw new Error('github_oidc_token_missing');
    return payload.value;
  } finally {
    if (!deadline) ownedDeadline.clear();
  }
}

/**
 * Fetch one allowlisted source URL through Firebase when direct egress fails.
 * An unset JOBS_SOURCE_RELAY_URL is deliberately a no-op so local runs and
 * workflows without the second-step wiring retain their existing behavior.
 * A relay response is returned as { status, text } after bounded body
 * consumption, not as a live Response whose body could outlive the deadline.
 * Con binary: true, un PDF riuscito restituisce { status, bytes }.
 * Upstream-marked responses may also carry their Retry-After hint.
 */
export async function fetchSourceViaRelay(
  sourceUrl,
  {
    relayUrl,
    fetchImpl = globalThis.fetch,
    env = process.env,
    audience = SOURCE_RELAY_OIDC_AUDIENCE,
    timeoutMs,
    retryDelayMs = SOURCE_RELAY_RETRY_DELAY_MS,
    method = 'GET',
    body,
    binary = false,
    maxAttempts = SOURCE_RELAY_MAX_ATTEMPTS,
  } = {},
) {
  const configuredRelayUrl = envValue(
    { JOBS_SOURCE_RELAY_URL: relayUrl ?? env?.JOBS_SOURCE_RELAY_URL },
    'JOBS_SOURCE_RELAY_URL',
  );
  const gcpAuth = envValue(env, SOURCE_RELAY_GCP_AUTH_ENV) === '1';
  if (!configuredRelayUrl) {
    if (gcpAuth) throw new Error('source_relay_gcp_url_missing');
    return null;
  }

  const deadline = relayDeadline(relayTimeoutMs(timeoutMs, env));
  try {
    const endpoint = new URL(configuredRelayUrl);
    if (endpoint.protocol !== 'https:') throw new Error('relay_url_must_use_https');
    if (gcpAuth && endpoint.toString().replace(/\/$/u, '') !== SOURCE_RELAY_URL) {
      throw new Error('source_relay_gcp_url_not_allowed');
    }
    if (typeof sourceUrl !== 'string' || !sourceUrl) throw new Error('source_url_missing');

    let token;
    if (gcpAuth) {
      assertRelayDeadline(deadline);
      token = await withinRelayDeadline(requestGcpMetadataIdToken({
        fetchImpl,
        audience: SOURCE_RELAY_GCP_AUDIENCE,
        timeoutMs: Math.min(5_000, Math.max(1, deadline.deadlineAt - Date.now())),
        signal: deadline.controller.signal,
      }), deadline);
    } else {
      token = await requestGithubOidcToken({ fetchImpl, env, audience, deadline });
    }
    if (!token) {
      console.warn('  ⚠️ Source relay configured but GitHub Actions OIDC is unavailable; keeping direct-fetch behavior.');
      return null;
    }

    if (method !== 'GET' && method !== 'POST') throw new Error('relay_method_not_supported');
    if (method === 'POST' && typeof body !== 'string') throw new Error('relay_post_body_missing');
    endpoint.searchParams.set('url', sourceUrl);
    const relayRequest = () => fetchWithinRelayDeadline(fetchImpl, endpoint, {
      method,
      redirect: 'error',
      headers: relayRequestHeaders(token, env, { json: method === 'POST' }),
      ...(method === 'POST' ? { body } : {}),
    }, deadline);
    // Set by the relay on responses whose status/body come from the source
    // itself, as opposed to the relay's own auth, cap or timeout errors.
    const relayResult = (res, bodyText) => {
      const upstream = responseHeader(res, 'x-relay-source') === 'upstream';
      const retryAfter = upstream ? responseHeader(res, 'retry-after') : null;
      const boundedRetryAfter = typeof retryAfter === 'string' && retryAfter.trim().length <= 128
        ? retryAfter.trim()
        : '';
      return {
        status: res?.status,
        ...(Buffer.isBuffer(bodyText) ? { bytes: bodyText } : { text: bodyText }),
        ...(upstream ? { upstream: true } : {}),
        ...(boundedRetryAfter ? { retryAfter: boundedRetryAfter } : {}),
      };
    };
    let response = await relayRequest();
    let text = await readRelayBody(response, deadline, { binary });

    for (let attempt = 1; attempt < maxAttempts && response?.status === 429; attempt += 1) {
      const errorCode = relayErrorCode(text);
      if (errorCode === 'daily_cap') return null;
      if (errorCode !== 'rate_limited') return relayResult(response, text);
      await sleepWithinRelayDeadline(retryAfterMs(response, retryDelayMs), deadline);
      response = await relayRequest();
      text = await readRelayBody(response, deadline, { binary });
    }

    if (response?.status === 429 && relayErrorCode(text) === 'daily_cap') return null;
    return relayResult(response, text);
  } catch (error) {
    console.warn(`  ⚠️ Source relay fetch failed: ${error?.message || error}`);
    if (gcpAuth) throw error;
    return null;
  } finally {
    deadline.clear();
  }
}

export { requestGithubOidcToken, relayRequestHeaders };
