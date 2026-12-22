import { getFirestoreDb } from '../firestore-admin.mjs';
import { PLACES_SKUS } from './skus.mjs';

export const MONTHLY_LIMIT_MICROS = 20_000_000;
export const BACKLOG_LIMIT_MICROS = 100_000_000;
const MAX_BATCH_ATTEMPTS = 500;
const ROOT = 'placesSpendLedger';
const monthFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit',
});
const uses = new Set(['prospector', 'seco_backlog', 'pharmacy', 'hospital', 'pilot']);
const DENIED = Object.freeze({ allowed: false, reason: 'ledger_unavailable' });
const isAttemptId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const isBatchId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
const isBatchUse = use => use === 'prospector' || use === 'seco_backlog';
const isBillingMonth = value => typeof value === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
const isHttpStatus = status => Number.isInteger(status) && status >= 100 && status <= 599;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

export function placesBillingMonth(epochMs) {
  const parts = monthFormat.formatToParts(new Date(epochMs));
  const year = parts.find(part => part.type === 'year').value;
  const month = parts.find(part => part.type === 'month').value;
  return `${year}-${month}`;
}

export function reservationMonth(now, until) {
  if (!Number.isFinite(now) || !Number.isFinite(until) || until <= now) return null;
  const month = placesBillingMonth(now);
  return month === placesBillingMonth(until) ? month : null;
}

function deny(reason) {
  return { allowed: false, reason };
}

function belongsToAttempt(receipt, { batchId, use, skuId, month }) {
  return receipt?.batchId === batchId && receipt.use === use
    && receipt.skuId === skuId && receipt.month === month;
}

function validBatchAttempt({ id, batchId, use, skuId, month }) {
  return isAttemptId(id) && isBatchId(batchId) && isBatchUse(use) && Object.hasOwn(PLACES_SKUS, skuId)
    && isBillingMonth(month);
}

/** Report a complete injected receipt set against the batch's durable reservation count. */
export function summarizeBatchAttempts(batchId, batch, receipts) {
  const bySku = {};
  const seen = new Set();
  let unsettled = false;
  if (!isBatchId(batchId) || batch?.version !== 1 || !['open', 'closed'].includes(batch.status)
    || !isBatchUse(batch.use) || !isBillingMonth(batch.month) || !isCount(batch.attempts) || batch.attempts > MAX_BATCH_ATTEMPTS
    || !Array.isArray(receipts) || receipts.length !== batch.attempts) {
    return { reconciled: false, definitive: false };
  }
  for (const receipt of receipts) {
    if (!receipt || !validBatchAttempt(receipt) || receipt.batchId !== batchId
      || receipt.use !== batch.use || receipt.month !== batch.month || seen.has(receipt.id.toLowerCase())) {
      return { reconciled: false, definitive: false };
    }
    seen.add(receipt.id.toLowerCase());
    const row = bySku[receipt.skuId] ??= { reserved: 0, notSent: 0, httpResponses: 0, uncertain: 0, upperBound: 0 };
    switch (receipt.state) {
      case 'reserved':
        row.reserved++;
        unsettled = true;
        break;
      case 'not-sent':
        row.notSent++;
        continue;
      case 'http-response':
        if (!isHttpStatus(receipt.httpStatus)) return { reconciled: false, definitive: false };
        row.httpResponses++;
        break;
      case 'dispatch-intent':
        unsettled = true;
        row.uncertain++;
        break;
      case 'network-unknown':
      case undefined: // Receipts written before attempt outcomes were introduced.
        row.uncertain++;
        break;
      default:
        return { reconciled: false, definitive: false };
    }
    row.upperBound++;
  }
  return { reconciled: true, definitive: batch.status === 'closed' && !unsettled, bySku };
}

/** Only reconciled, explicitly provisioned monthly state can authorize Places.
 * Each SKU row carries externally reconciled use plus our reserved attempts.
 * An optional preopened P13 batch counts reserved attempts across all its SKUs.
 * The separate receipt path makes an uncertain transaction non-replayable
 * without growing the counters document. Never run provider I/O in a transaction.
 */
export function createPlacesLedger({ getDb = getFirestoreDb, now = Date.now } = {}) {
  return {
    /** @param {{id: string, skuId: string, use: string, until: number, batchId?: string}} input */
    async reserve({ id, skuId, use, until, batchId }) {
      if (!isAttemptId(id) || !Object.hasOwn(PLACES_SKUS, skuId) || !uses.has(use)) return DENIED;
      if (batchId !== undefined && (!isBatchId(batchId) || !isBatchUse(use))) return deny('invalid_batch');
      try {
        const db = await getDb();
        const month = reservationMonth(now(), until);
        if (!month) return deny('billing_boundary');
        const monthRef = db.doc(`${ROOT}/month-${month}`);
        const receipt = db.doc(`${ROOT}/attempts/receipts/${id}`);
        const backlogRef = use === 'seco_backlog' ? db.doc(`${ROOT}/seco-backlog`) : null;
        const batchRef = batchId === undefined ? null : db.doc(`${ROOT}/p13/batches/${batchId}`);
        return await db.runTransaction(async tx => {
          if (reservationMonth(now(), until) !== month) return deny('billing_boundary');
          const [state, previous, campaign, batchSnapshot] = await Promise.all([
            tx.get(monthRef), tx.get(receipt), backlogRef ? tx.get(backlogRef) : null,
            batchRef ? tx.get(batchRef) : null,
          ]);
          if (reservationMonth(now(), until) !== month) return deny('billing_boundary');
          if (previous.exists) return deny('duplicate_attempt');
          const monthly = state.data();
          const sku = PLACES_SKUS[skuId];
          const row = monthly?.sku?.[skuId];
          const used = monthly?.usedByUse?.[use]?.[skuId];
          const limit = monthly?.limitsByUse?.[use]?.[skuId];
          if (monthly?.version !== 1 || monthly.month !== month || monthly.reconciled !== true
            || !isCount(monthly.recurringMicros) || !isCount(row?.requests) || !isCount(row?.limit)
            || !isCount(used) || !isCount(limit) || row.requests < used) return DENIED;
          if (row.requests >= row.limit || used >= limit) return deny('unit_limit');
          const costMicros = row.requests >= sku.freeUnits ? sku.unitMicros : 0;
          const batch = batchSnapshot?.data();
          if (batchRef) {
            if (batch?.version !== 1 || batch.status !== 'open' || batch.use !== use || batch.month !== month
              || !isCount(batch.attempts) || typeof batch.freeOnly !== 'boolean') return deny('batch_unavailable');
            if (batch.attempts >= MAX_BATCH_ATTEMPTS) return deny('batch_limit');
            if (batch.freeOnly && costMicros > 0) return deny('batch_free_limit');
          }
          let recurringMicros = monthly.recurringMicros;
          if (recurringMicros > MONTHLY_LIMIT_MICROS) return DENIED;
          if (backlogRef) {
            const backlog = campaign.data();
            if (backlog?.version !== 1 || backlog.enabled !== true || !isCount(backlog.spentMicros)) return DENIED;
            if (backlog.spentMicros + costMicros > BACKLOG_LIMIT_MICROS) return deny('backlog_limit');
            tx.update(backlogRef, { spentMicros: backlog.spentMicros + costMicros });
          } else {
            recurringMicros += costMicros;
            if (recurringMicros > MONTHLY_LIMIT_MICROS) return deny('monthly_limit');
          }
          tx.update(monthRef, {
            recurringMicros,
            [`sku.${skuId}.requests`]: row.requests + 1,
            [`usedByUse.${use}.${skuId}`]: used + 1,
          });
          if (batchRef) tx.update(batchRef, { attempts: batch.attempts + 1 });
          tx.create(receipt, { month, skuId, use, costMicros, ...(batchRef ? { batchId, until, state: 'reserved' } : {}) });
          return { allowed: true, month, costMicros };
        });
      } catch {
        return DENIED;
      }
    },
    async claimDispatch(attempt) {
      if (!validBatchAttempt(attempt) || !isAttemptId(attempt.claimId)) return DENIED;
      const { id, batchId, use, month, until, claimId } = attempt;
      try {
        const db = await getDb();
        const receiptRef = db.doc(`${ROOT}/attempts/receipts/${id}`);
        const batchRef = db.doc(`${ROOT}/p13/batches/${batchId}`);
        return await db.runTransaction(async tx => {
          if (reservationMonth(now(), until) !== month) return deny('billing_boundary');
          const [snapshot, batchSnapshot] = await Promise.all([tx.get(receiptRef), tx.get(batchRef)]);
          if (reservationMonth(now(), until) !== month) return deny('billing_boundary');
          const receipt = snapshot.data();
          const batch = batchSnapshot.data();
          if (batch?.version !== 1 || batch.status !== 'open' || batch.use !== use || batch.month !== month) {
            return deny('batch_unavailable');
          }
          if (!belongsToAttempt(receipt, attempt) || receipt.until !== until || receipt.state !== 'reserved') {
            return deny('dispatch_unavailable');
          }
          tx.update(receiptRef, { state: 'dispatch-intent', claimId });
          return { allowed: true };
        });
      } catch {
        return DENIED;
      }
    },

    async finalizeAttempt(attempt, { state, httpStatus } = {}) {
      if (!validBatchAttempt(attempt) || !['not-sent', 'network-unknown', 'http-response'].includes(state)
        || (state === 'http-response' ? !isHttpStatus(httpStatus) : httpStatus !== undefined)) return DENIED;
      try {
        const db = await getDb();
        const receiptRef = db.doc(`${ROOT}/attempts/receipts/${attempt.id}`);
        return await db.runTransaction(async tx => {
          const receipt = (await tx.get(receiptRef)).data();
          if (!belongsToAttempt(receipt, attempt) || receipt.claimId !== attempt.claimId) return DENIED;
          if (receipt.state === state && receipt.httpStatus === httpStatus) return { allowed: true };
          if (receipt.state !== 'dispatch-intent' && !(receipt.state === 'reserved' && state === 'not-sent')) return DENIED;
          tx.update(receiptRef, { state, ...(state === 'http-response' ? { httpStatus } : {}) });
          return { allowed: true };
        });
      } catch {
        return DENIED;
      }
    },
  };
}
