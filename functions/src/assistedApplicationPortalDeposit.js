/**
 * The portal accounts of a candidate, kept once per candidate and portal (owner decision 2026-12-17: one account
 * per candidate and portal, not one per order). Shared by the runner (scripts/assisted-application/lib/portal/
 * accountDeposit.mjs) and the Cloud Functions that read the accounts (inbound mail, reconciliation, panel).
 *
 * Where the accounts live:
 *   - an order started with the candidate's own address (`candidateAlias.scope: 'candidate'`) while the switch
 *     ASSISTED_APPLICATION_CANDIDATE_IDENTITY is on keeps them in the candidate's deposit,
 *     `assisted_application_identities/{userId}/automation/accounts` (same shape and same AES-GCM envelope as the
 *     order's own `automation/accounts`, server side only), and carries the marker `portalAccountsScope: 'candidate'`;
 *   - every other order, and every order that already holds an account of its own, keeps `{order}/automation/accounts`.
 *
 * One order at a time works a portal's account: a lease per candidate and portal
 * (`.../portal_account_leases/{hostKey}`, with an expiry so a dead run never blocks for good). The order that holds
 * it is also the one an employer or portal message is routed to (`operationOrderId` on the entry): the deposit is
 * read by the inbound mail through `portalAccountsSnapshotFor`, with the entries of the order that has the
 * operation waiting.
 *
 * The deposit goes with the candidate's identity (assistedApplicationAlias.js removeOrderAlias).
 */

import { ASSISTED_APPLICATIONS_COLLECTION, PORTAL_ACCOUNTS_DOC_ID } from './assistedApplicationConstants.js';
import { portalAccountHostKey } from './lib/applicationExistsReconciliation.js';

/** Same collection as assistedApplicationAlias.js IDENTITIES_COLLECTION (spelled here: that module imports this one lazily). */
export const PORTAL_DEPOSIT_IDENTITIES_COLLECTION = 'assisted_application_identities';
export const PORTAL_DEPOSIT_SCOPE_FIELD = 'portalAccountsScope';
export const PORTAL_DEPOSIT_LEASES_COLLECTION = 'portal_account_leases';
/**
 * A run lasts at most PORTAL_RUN_MAX_RUNTIME_MS (90 minutes, scripts/assisted-application/lib/portal/portal.mjs, which
 * this module cannot import: the runner imports it): the lease covers a whole run plus 5 minutes, and is renewed at
 * every login page. tests/assisted-application-account-per-candidate.test.ts fails if the two drift apart.
 */
export const PORTAL_DEPOSIT_LEASE_TTL_MS = (90 + 5) * 60 * 1000;
/** The runner's switch, read from the environment the Remote Config loader fills (scripts/load-rc-env.mjs). */
export const PORTAL_DEPOSIT_FLAG = 'ASSISTED_APPLICATION_CANDIDATE_IDENTITY';

export function candidateDepositRef(db, userId) {
  return db.collection(PORTAL_DEPOSIT_IDENTITIES_COLLECTION).doc(String(userId)).collection('automation').doc(PORTAL_ACCOUNTS_DOC_ID);
}

export function candidateLeaseRef(db, userId, host) {
  return db.collection(PORTAL_DEPOSIT_IDENTITIES_COLLECTION).doc(String(userId))
    .collection(PORTAL_DEPOSIT_LEASES_COLLECTION).doc(portalAccountHostKey(host));
}

export function ownAccountsRef(db, orderId) {
  return db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId)).collection('automation').doc(PORTAL_ACCOUNTS_DOC_ID);
}

/** The order keeps its accounts in the candidate's deposit (decided when it first used a portal account). */
export function orderUsesCandidateDeposit(order) {
  return order?.[PORTAL_DEPOSIT_SCOPE_FIELD] === 'candidate' && Boolean(String(order?.userId || ''));
}

/** The switch is `on` (a missing or any other value is today's behaviour: one account per order). */
export function candidateDepositFlagOn(env = process.env) {
  return String(env?.[PORTAL_DEPOSIT_FLAG] || '').trim().toLowerCase() === 'on';
}

const isAccountEntry = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Boolean(value.host);

/** Whether a doc of accounts holds any entry (an account, a trace of a refused one included). */
export function hasAccountEntries(accounts) {
  return Object.values(accounts || {}).some(isAccountEntry);
}

/**
 * Where a NEW use of the portal accounts goes: the candidate's deposit only for an order that holds the candidate's
 * own address, has no account of its own yet, and only while the switch is on. An order already marked keeps its
 * deposit whatever the switch says; one that already holds accounts of its own never moves.
 * @returns {'candidate'|'order'}
 */
export function portalAccountsScopeFor({ order, ownAccounts, flagOn }) {
  if (orderUsesCandidateDeposit(order)) return 'candidate';
  if (hasAccountEntries(ownAccounts)) return 'order';
  const alias = order?.candidateAlias;
  return flagOn === true && alias?.scope === 'candidate' && alias?.address && String(order?.userId || '') ? 'candidate' : 'order';
}

/** The entries of `accounts` whose operation (a code, a verification, a reset) belongs to this order. */
export function entriesOperatedBy(accounts, orderId) {
  return Object.fromEntries(Object.entries(accounts || {})
    .filter(([, entry]) => isAccountEntry(entry) && String(entry.operationOrderId || '') === String(orderId)));
}

/**
 * The accounts an order sees. `operation`: what the inbound mail needs, only the entries this order works now;
 * `all`: every entry of the deposit (reconciliation and the panel look at the account itself).
 * @returns {Promise<Record<string, object>>}
 */
export async function portalAccountsFor({ db, orderId, order = null, view = 'operation' }) {
  const own = (await ownAccountsRef(db, orderId).get()).data() || {};
  const current = order || (await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId)).get()).data() || {};
  if (!orderUsesCandidateDeposit(current)) return own;
  const deposit = (await candidateDepositRef(db, current.userId).get()).data() || {};
  return view === 'all' ? deposit : entriesOperatedBy(deposit, orderId);
}

/** A document snapshot's two accessors over `portalAccountsFor`, for code that read `automation/accounts` directly. */
export async function portalAccountsSnapshotFor(args) {
  const accounts = await portalAccountsFor(args);
  return { exists: Object.keys(accounts).length > 0, data: () => accounts };
}

/** The document that holds this order's accounts (the panel's «reveal password» writes `revealedAt` on it). */
export async function portalAccountsRefFor({ db, orderId, order = null }) {
  const current = order || (await db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId)).get()).data() || {};
  return orderUsesCandidateDeposit(current) ? candidateDepositRef(db, current.userId) : ownAccountsRef(db, orderId);
}

/** Gone with the candidate's identity: the accounts and every lease. */
export async function deleteCandidateDeposit({ db, userId }) {
  if (!userId) return;
  await candidateDepositRef(db, userId).delete();
  const leases = await db.collection(PORTAL_DEPOSIT_IDENTITIES_COLLECTION).doc(String(userId)).collection(PORTAL_DEPOSIT_LEASES_COLLECTION).get();
  for (const doc of leases.docs || []) await doc.ref.delete();
}
