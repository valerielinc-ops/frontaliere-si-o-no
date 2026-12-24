/**
 * exchangeRate.js — server-side CHF/EUR live rate so TWELVEDATA_API_KEY stays
 * off the browser.
 *
 * The client keeps its memory/Firestore/localStorage cache cascade; it only
 * calls this when the shared Firestore cache is stale. This handler owns that
 * cache: it answers with the stored rate while it is younger than
 * RATE_FRESH_MS, otherwise asks TwelveData once and stores the result in
 * `config/exchange_rate` with the Admin SDK.
 *
 * Firestore is best effort on both sides: a failing or hanging read or write
 * never keeps the caller from getting a rate.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { ensureAdminApp, getAdminDb } from './newsletterResendWebhookCore.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';

const TWELVEDATA_URL = 'https://api.twelvedata.com/exchange_rate?symbol=CHF/EUR';

/** Below the 10 minutes after which the browser asks again. */
export const RATE_FRESH_MS = 5 * 60 * 1000;
/** After a failed provider call, answer with that failure instead of retrying. */
export const RATE_FAILURE_COOLDOWN_MS = 60 * 1000;
export const RATE_READ_TIMEOUT_MS = 2000;
export const RATE_WRITE_TIMEOUT_MS = 3000;
/** Same CHF→EUR band as scripts/snapshot-exchange-history.mjs. */
const RATE_MIN = 0.6;
const RATE_MAX = 1.6;
/** Clock difference tolerated between Firestore and this instance. */
const CLOCK_SKEW_MS = 60 * 1000;

function isPlausibleRate(rate) {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= RATE_MIN && rate <= RATE_MAX;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

function defaultRateRef() {
  return getAdminDb().collection('config').doc('exchange_rate');
}

async function defaultApiKey() {
  // Remote Config reads the default app: initialise it here rather than rely on
  // whoever imported this module.
  ensureAdminApp();
  return getRemoteConfigValue('TWELVEDATA_API_KEY');
}

/**
 * Each handler keeps its own per-instance state: the last rate served, the
 * provider call in flight and the last failure. Together with the function's
 * `maxInstances` this bounds how often TwelveData is asked when many callers
 * arrive at once.
 */
export function createExchangeRateHandler({
  getRateRef = defaultRateRef,
  getApiKey = defaultApiKey,
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  logger = console,
} = {}) {
  let recent = null; // { rate, at }
  let failure = null; // { body, at }
  let inflight = null;

  const ok = (rate) => ({ status: 200, body: { ok: true, rate } });
  const isFresh = (at) => now() - at < RATE_FRESH_MS && at - now() < CLOCK_SKEW_MS;

  async function readStoredRate() {
    try {
      const snapshot = await withTimeout(getRateRef().get(), RATE_READ_TIMEOUT_MS);
      const data = snapshot.exists ? snapshot.data() : null;
      const at = data?.timestamp?.toMillis?.();
      if (data?.source !== 'twelvedata' || !isPlausibleRate(data.rate) || !Number.isFinite(at)) return null;
      return isFresh(at) ? { rate: data.rate, at } : null;
    } catch (error) {
      logger.warn('[getExchangeRate] stored rate unreadable:', errorMessage(error));
      return null;
    }
  }

  async function storeRate(rate) {
    try {
      // merge: previousRate / previousRateDate belong to the daily history job.
      await withTimeout(
        getRateRef().set(
          {
            rate,
            timestamp: FieldValue.serverTimestamp(),
            updatedAt: new Date(now()).toISOString(),
            source: 'twelvedata',
            writtenBy: 'server',
          },
          { merge: true },
        ),
        RATE_WRITE_TIMEOUT_MS,
      );
      logger.log('[getExchangeRate] config/exchange_rate updated');
    } catch (error) {
      logger.error('[getExchangeRate] config/exchange_rate not updated:', errorMessage(error));
    }
  }

  async function fetchFromProvider() {
    const apiKey = await getApiKey();
    if (!apiKey) return { ok: false, rate: null, error: 'not_configured' };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl(`${TWELVEDATA_URL}&apikey=${encodeURIComponent(apiKey)}`, {
        signal: controller.signal,
      });
      // clearTimeout must run AFTER the body is fully read, not right after
      // fetch() resolves: the AbortController has to stay armed across res.json()
      // so a server that stalls the response body still trips the 5s timeout
      // instead of hanging the Cloud Function. See #4123 (anti-hang sweep).
      const data = await res.json().catch(() => ({}));
      if (!data?.rate) return { ok: false, rate: null, error: data?.message || 'no_rate' };
      const rate = parseFloat(data.rate);
      return isPlausibleRate(rate) ? { ok: true, rate } : { ok: false, rate: null, error: 'implausible_rate' };
    } catch (error) {
      return { ok: false, rate: null, error: error instanceof Error ? error.message : 'fetch_failed' };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function refresh() {
    const stored = await readStoredRate();
    if (stored) {
      recent = stored;
      return ok(stored.rate);
    }
    if (failure && now() - failure.at < RATE_FAILURE_COOLDOWN_MS) return { status: 200, body: failure.body };

    const body = await fetchFromProvider();
    if (!body.ok) {
      failure = { body, at: now() };
      return { status: 200, body };
    }
    failure = null;
    recent = { rate: body.rate, at: now() };
    await storeRate(body.rate);
    return ok(body.rate);
  }

  return async function handleExchangeRate() {
    if (recent && isFresh(recent.at)) return ok(recent.rate);
    // Callers that arrive while a refresh is running share it.
    inflight ??= refresh().finally(() => {
      inflight = null;
    });
    return inflight;
  };
}

export const handleGetExchangeRate = createExchangeRateHandler();
