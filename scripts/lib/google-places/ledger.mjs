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
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || !Object.hasOwn(PLACES_SKUS, skuId) || !uses.has(use)) return DENIED;
      if (batchId !== undefined && (typeof batchId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(batchId)
        || (use !== 'prospector' && use !== 'seco_backlog'))) return deny('invalid_batch');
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
          tx.create(receipt, { month, skuId, use, costMicros, ...(batchRef ? { batchId } : {}) });
          return { allowed: true, month, costMicros };
        });
      } catch {
        return DENIED;
      }
    },
  };
}
