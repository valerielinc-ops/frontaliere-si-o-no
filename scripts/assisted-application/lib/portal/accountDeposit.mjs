/**
 * One portal account per candidate and portal (owner decision 2026-12-17), behind the Remote Config switch
 * ASSISTED_APPLICATION_CANDIDATE_IDENTITY. `portalAccountStore` (account.mjs) returns the store this module wraps:
 * the interface is today's (`load`, `save`, `mark`, `discard`, `beginRecovery`, ...), and which document it works on is
 * decided on first use (functions/src/assistedApplicationPortalDeposit.js portalAccountsScopeFor):
 *
 *   - switch off, or an order that does not hold the candidate's own address, or one that already holds accounts of
 *     its own → the order's `automation/accounts`, exactly as before;
 *   - otherwise the candidate's deposit, shared by their orders. There, besides the same methods:
 *       reserve / release       one order at a time works a portal's account: a lease with an expiry, so two launches
 *                               never create two accounts nor take each other's session; whoever finds it taken
 *                               comes back later (`account_busy`, a retry that spends none of the portal's attempts);
 *       rejectPassword          the portal refused the stored password: the account is paused (password unknown),
 *                               that password is never typed again and the existing recovery takes over;
 *       the entry's `operationOrderId` says which order has a code, a verification or a reset in progress: the
 *       inbound mail routes the message to that order (assistedApplicationInboundMatch.js).
 *
 * Passwords stay in their AES-GCM envelope; the only thing kept about a refused one is a keyed fingerprint.
 */

import { createHmac } from 'node:crypto';
import { ASSISTED_APPLICATIONS_COLLECTION } from '../../../../functions/src/assistedApplicationConstants.js';
import {
  PORTAL_DEPOSIT_LEASE_TTL_MS, PORTAL_DEPOSIT_SCOPE_FIELD, candidateDepositFlagOn, candidateDepositRef, candidateLeaseRef,
  orderUsesCandidateDeposit, ownAccountsRef, portalAccountsScopeFor,
} from '../../../../functions/src/assistedApplicationPortalDeposit.js';
import { portalAccountHostKey } from '../../../../functions/src/lib/applicationExistsReconciliation.js';
import { decryptJson } from '../secure-run.mjs';

const REJECTED_KEPT = 5;

/** Keyed fingerprint of a password: enough to recognise it again, useless to recover it. */
export function passwordFingerprint(password, key) {
  return createHmac('sha256', key).update(`portal-password:${String(password ?? '')}`).digest('hex').slice(0, 32);
}

/** The fingerprints of the passwords the portal refused for this entry (none on an order's own entry). */
export function rejectedFingerprints(entry) {
  return new Set(Array.isArray(entry?.rejectedPasswordHashes) ? entry.rejectedPasswordHashes.map(String) : []);
}

function depositExtras({ db, orderId, userId, key, nowMs }) {
  const me = String(orderId);
  const depositRef = candidateDepositRef(db, userId);
  const held = new Set();
  return {
    /**
     * Take (or renew) the right to work this portal's account for this order.
     * @returns {Promise<{status:'reserved', expiresAt:number}|{status:'busy', retryAt:number, owner:string}>}
     */
    async reserve(host, { ttlMs = PORTAL_DEPOSIT_LEASE_TTL_MS } = {}) {
      const normalizedHost = String(host || '').toLowerCase();
      const entryKey = portalAccountHostKey(normalizedHost);
      const leaseRef = candidateLeaseRef(db, userId, normalizedHost);
      let result = null;
      await db.runTransaction(async (transaction) => {
        result = null; // a retried transaction must not keep the answer of an earlier attempt
        const [lease, accounts] = await Promise.all([transaction.get(leaseRef), transaction.get(depositRef)]);
        const current = lease.exists ? lease.data() || {} : null;
        const now = nowMs();
        if (current && Number(current.expiresAt) > now && String(current.owner) !== me) {
          result = { status: 'busy', retryAt: Number(current.expiresAt), owner: String(current.owner) };
          return;
        }
        const expiresAt = now + Math.max(1000, Number(ttlMs) || PORTAL_DEPOSIT_LEASE_TTL_MS);
        transaction.set(leaseRef, {
          owner: me, host: normalizedHost, expiresAt,
          // Firestore TTL (firestore.indexes.json): a lease left by a killed run, on a host that never comes back, goes away a day after it expires.
          expires_at: new Date(expiresAt + 24 * 60 * 60 * 1000),
          acquiredAt: current && String(current.owner) === me ? Number(current.acquiredAt) || now : now,
        });
        // The operation in progress on this account is now this order's: the next code or reset reaches it.
        const entry = (accounts.data() || {})[entryKey];
        if (entry && String(entry.operationOrderId || '') !== me) {
          transaction.set(depositRef, { [entryKey]: { operationOrderId: me, operationAt: now } }, { merge: true });
        }
        result = { status: 'reserved', expiresAt };
      });
      if (result?.status === 'reserved') held.add(normalizedHost);
      return result;
    },
    /** Give back every lease this order took (the end of its run); a lease of another order is never touched. */
    async release() {
      for (const host of [...held]) {
        const leaseRef = candidateLeaseRef(db, userId, host);
        await db.runTransaction(async (transaction) => {
          const lease = await transaction.get(leaseRef);
          if (lease.exists && String(lease.data()?.owner) === me) transaction.delete(leaseRef);
        });
        held.delete(host);
      }
    },
    /**
     * The portal refused the stored password: pause the account (password unknown), remember the refused one and never
     * type it again. The recovery that already exists (beginRecovery, with its limits) takes it from here.
     * @returns {Promise<boolean>} whether there was a stored password to pause
     */
    async rejectPassword(host) {
      const entryKey = portalAccountHostKey(host);
      let paused = false;
      await db.runTransaction(async (transaction) => {
        paused = false;
        const current = ((await transaction.get(depositRef)).data() || {})[entryKey];
        if (!current?.passwordEnc) return;
        let fingerprint = '';
        try {
          fingerprint = passwordFingerprint(decryptJson(current.passwordEnc, key)?.password, key);
        } catch { return; }
        const refused = [...new Set([...(Array.isArray(current.rejectedPasswordHashes) ? current.rejectedPasswordHashes.map(String) : []), fingerprint])]
          .slice(-REJECTED_KEPT);
        transaction.set(depositRef, {
          [entryKey]: {
            ...current,
            passwordEnc: null,
            lastGoodPasswordEnc: null,
            status: 'exists_unknown_password',
            verifiedAt: null,
            rejectedPasswordHashes: refused,
            pausedAt: nowMs(),
            pausedBy: me,
            pausedReason: 'password_rejected',
          },
        }, { merge: true });
        paused = true;
      });
      return paused;
    },
    async sharedAcrossOrders() { return true; },
  };
}

const ORDER_SCOPE_EXTRAS = Object.freeze({
  async reserve() { return { status: 'reserved', expiresAt: 0 }; },
  async release() {},
  async rejectPassword() { return false; },
  async sharedAcrossOrders() { return false; },
});

/**
 * @param {object} options what portalAccountStore receives (`env`: the switch's source, tests)
 * @param {(options:object) => object} createStore account.mjs portalAccountStoreAt
 */
export function depositAwarePortalAccountStore(options, createStore) {
  const { db, orderId, key, nowMs = () => Date.now(), env = process.env } = options;
  const orderStore = createStore(options);
  let pending = null;

  const decide = async () => {
    const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
    const order = (await orderRef.get()).data() || {};
    const marked = orderUsesCandidateDeposit(order);
    // Switch off and nothing marked: today's behaviour, without a single extra read.
    if (!marked && !candidateDepositFlagOn(env)) return { ...orderStore, ...ORDER_SCOPE_EXTRAS };
    const ownAccounts = marked ? {} : (await ownAccountsRef(db, orderId).get()).data() || {};
    if (portalAccountsScopeFor({ order, ownAccounts, flagOn: candidateDepositFlagOn(env) }) !== 'candidate') {
      return { ...orderStore, ...ORDER_SCOPE_EXTRAS };
    }
    const userId = String(order.userId);
    if (!marked) await orderRef.set({ [PORTAL_DEPOSIT_SCOPE_FIELD]: 'candidate' }, { merge: true });
    const depositStore = createStore({
      ...options,
      accountsRef: candidateDepositRef(db, userId),
      entryStamp: () => ({ operationOrderId: String(orderId), operationAt: nowMs() }),
    });
    return { ...depositStore, ...depositExtras({ db, orderId, userId, key, nowMs }) };
  };
  const resolve = () => {
    pending ||= decide().catch((error) => { pending = null; throw error; });
    return pending;
  };

  const names = [...new Set([...Object.keys(orderStore), ...Object.keys(ORDER_SCOPE_EXTRAS)])].filter((name) => name !== 'mask');
  const store = { mask: orderStore.mask };
  for (const name of names) {
    store[name] = async (...args) => {
      const target = await resolve();
      return target[name](...args);
    };
  }
  return store;
}

/**
 * The start of a login page: take the candidate's lease on this portal. `null` = go on (the order's own accounts take
 * no lease); a busy one is a handoff that comes back later and spends none of the portal's attempts (`portal:account_busy`).
 */
export async function reserveOrBusyHandoff(accounts, host) {
  if (typeof accounts?.reserve !== 'function') return null;
  const lease = await accounts.reserve(host);
  return lease?.status === 'busy' ? { handoff: 'account_busy', retryAt: lease.retryAt } : null;
}

/** The portal refused the stored password of a shared account: paused, and the account as the recovery must see it (else null). */
export async function accountAfterRejectedPassword(accounts, host) {
  if (typeof accounts?.rejectPassword !== 'function' || !await accounts.rejectPassword(host)) return null;
  return accounts.load(host);
}
