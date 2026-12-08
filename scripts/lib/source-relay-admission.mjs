#!/usr/bin/env node

import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { readBoundedResponseBytes } from './bounded-response-body.mjs';
import {
  relayRequestHeaders,
  requestGithubOidcToken,
  SOURCE_RELAY_OIDC_AUDIENCE,
} from './source-relay-fetch.mjs';

export const SOURCE_RELAY_ADMISSION_TIMEOUT_MS = 120_000;
const ADMISSION_REQUEST_TIMEOUT_MS = 10_000;
const ADMISSION_RETRY_MS = 1_000;
const ADMISSION_MAX_RETRY_AFTER_MS = 5_000;
const ADMISSION_RESPONSE_MAX_BYTES = 4_096;

function envValue(env, name) {
  const value = env?.[name];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function retryDelayMs(response) {
  const value = response?.headers?.get?.('retry-after');
  if (!value) return ADMISSION_RETRY_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, ADMISSION_MAX_RETRY_AFTER_MS);
  }
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.min(Math.max(0, date - Date.now()), ADMISSION_MAX_RETRY_AFTER_MS)
    : ADMISSION_RETRY_MS;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait for the trusted dispatcher to publish this exact job's relay grant. */
export async function awaitSourceRelayAdmission({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleepImpl = sleep,
  timeoutMs = SOURCE_RELAY_ADMISSION_TIMEOUT_MS,
} = {}) {
  const relayUrl = envValue(env, 'JOBS_SOURCE_RELAY_URL');
  if (!relayUrl) throw new Error('source_relay_admission_url_missing');
  if (!envValue(env, 'JOBS_SOURCE_RELAY_ID_TOKEN')) {
    throw new Error('source_relay_admission_google_token_missing');
  }
  const endpoint = new URL(relayUrl);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port) {
    throw new Error('source_relay_admission_url_invalid');
  }
  endpoint.searchParams.set('admission', 'wait');

  const deadline = now() + timeoutMs;
  const githubToken = await requestGithubOidcToken({
    fetchImpl,
    env,
    audience: SOURCE_RELAY_OIDC_AUDIENCE,
    timeoutMs: Math.min(timeoutMs, ADMISSION_REQUEST_TIMEOUT_MS),
  });
  if (!githubToken) throw new Error('source_relay_admission_github_token_missing');

  while (now() < deadline) {
    let response;
    try {
      const requestTimeout = Math.min(ADMISSION_REQUEST_TIMEOUT_MS, Math.max(1, deadline - now()));
      response = await fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'error',
        headers: relayRequestHeaders(githubToken, env),
        signal: AbortSignal.timeout(requestTimeout),
      });
      const bytes = await readBoundedResponseBytes(response, ADMISSION_RESPONSE_MAX_BYTES);
      if (bytes === null) throw new Error('source_relay_admission_response_too_large');
      if (response.status === 200) {
        let payload;
        try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch {
          throw new Error('source_relay_admission_response_invalid');
        }
        if (payload?.admitted !== true) throw new Error('source_relay_admission_response_invalid');
        return { admitted: true };
      }
      if (response.status !== 202 && response.status !== 503) {
        throw new Error(`source_relay_admission_rejected_${response.status || 'unavailable'}`);
      }
    } catch (error) {
      if (error?.message?.startsWith('source_relay_admission_rejected_')
          || error?.message?.startsWith('source_relay_admission_response_')) throw error;
    }

    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleepImpl(Math.min(retryDelayMs(response), remaining));
  }

  throw new Error('source_relay_admission_timeout');
}

if (process.argv[1] && (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})()) {
  await awaitSourceRelayAdmission();
  process.stdout.write('Source relay admission confirmed for this workflow run.\n');
}
