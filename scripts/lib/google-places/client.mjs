import { randomUUID } from 'node:crypto';
import { isGooglePlacesStopStatus } from '../google-places-budget.mjs';
import { createPlacesLedger, reservationMonth } from './ledger.mjs';
import { classifyPlacesMask } from './skus.mjs';

const BASE = 'https://places.googleapis.com/v1/';
const SCHEDULING_MARGIN_MS = 60_000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createPlacesClient({
  apiKey = '', enabled = false, now = Date.now, ledger = createPlacesLedger({ now }),
  fetchImpl = globalThis.fetch, sleep = wait, timeoutMs = 10_000, maxRetries = 1,
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000
    || !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2) {
    throw new TypeError('Invalid Places timeout or retry count');
  }
  let stoppedStatus;
  const ledgerUnavailable = { ok: false, reason: 'ledger_unavailable' };

  async function recordOutcome(attempt, outcome) {
    try {
      return (await ledger.finalizeAttempt(attempt, outcome))?.allowed === true;
    } catch {
      return false;
    }
  }

  /** @param {{mask?: string, use?: string, batchId?: string}} [options] */
  async function request(method, query, { mask, use, batchId } = {}) {
    const sku = classifyPlacesMask(method, mask);
    if (!enabled || !apiKey) return { ok: false, reason: 'disabled' };
    let endpoint;
    let body;
    if (method === 'details') {
      if (typeof query !== 'string' || !/^[A-Za-z0-9_-]+$/.test(query)) throw new TypeError('Invalid Place ID');
      endpoint = `places/${query}`;
    } else {
      if (!query || typeof query !== 'object' || Array.isArray(query)) throw new TypeError('Invalid Places search');
      endpoint = method === 'text' ? 'places:searchText' : 'places:searchNearby';
      body = JSON.stringify(query);
    }

    let failure;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (stoppedStatus) return { ok: false, reason: 'stopped', status: stoppedStatus };
      const until = now() + SCHEDULING_MARGIN_MS + timeoutMs;
      const month = reservationMonth(now(), until);
      if (!month) return { ok: false, reason: 'billing_boundary' };
      const binding = { id: randomUUID(), skuId: sku.id, use, batchId, month, until };
      let reservation;
      try {
        reservation = await ledger.reserve({
          id: binding.id, skuId: sku.id, use, until,
          ...(batchId === undefined ? {} : { batchId }),
        });
      } catch {
        return { ok: false, reason: 'ledger_unavailable' };
      }
      if (!reservation?.allowed) return { ok: false, reason: reservation?.reason ?? 'ledger_unavailable' };
      const dispatchBlock = () => {
        if (stoppedStatus) return { ok: false, reason: 'stopped', status: stoppedStatus };
        const dispatchNow = now();
        if (reservation.month !== month || reservationMonth(dispatchNow, until) !== month
          || until - dispatchNow < timeoutMs) return { ok: false, reason: 'billing_boundary' };
        return null;
      };
      let blocked = dispatchBlock();
      if (blocked) {
        if (batchId !== undefined && !await recordOutcome(binding, { state: 'not-sent' })) return ledgerUnavailable;
        return blocked;
      }

      const dispatchAttempt = { ...binding, claimId: batchId === undefined ? undefined : randomUUID() };
      if (batchId !== undefined) {
        let claim;
        try {
          claim = await ledger.claimDispatch(dispatchAttempt);
        } catch {
          return ledgerUnavailable;
        }
        // An uncertain or denied claim cannot finalize someone else's intent.
        if (!claim?.allowed) return { ok: false, reason: claim?.reason ?? 'ledger_unavailable' };
        blocked = dispatchBlock();
        if (blocked) {
          if (!await recordOutcome(dispatchAttempt, { state: 'not-sent' })) return ledgerUnavailable;
          return blocked;
        }
      }

      let response;
      try {
        response = await fetchImpl(BASE + endpoint, {
          method: body === undefined ? 'GET' : 'POST',
          body,
          headers: { 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': sku.mask, 'Content-Type': 'application/json' },
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        failure = { ok: false, reason: 'network' };
      }

      if (response && isGooglePlacesStopStatus(response.status)) stoppedStatus = response.status;
      if (batchId !== undefined) {
        const outcome = response
          ? { state: 'http-response', httpStatus: response.status }
          : { state: 'network-unknown' };
        if (!await recordOutcome(dispatchAttempt, outcome)) return ledgerUnavailable;
      }

      if (response?.ok) {
        try {
          return { ok: true, skuId: sku.id, data: await response.json() };
        } catch {
          return { ok: false, reason: 'invalid_response' };
        }
      }
      if (response) {
        failure = { ok: false, reason: 'http', status: response.status };
        if (response.status < 500 || response.status > 599) return failure;
      }
      if (attempt < maxRetries) await sleep(500 * 2 ** attempt);
    }
    return failure;
  }

  return {
    searchText: (query, options) => request('text', query, options),
    searchNearby: (query, options) => request('nearby', query, options),
    placeDetails: (id, options) => request('details', id, options),
  };
}
