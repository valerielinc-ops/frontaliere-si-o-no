/**
 * The queue «da abbinare»: employer mail that arrived on a candidate's own
 * address (assistedApplicationAlias.js) and that two or more of their orders
 * could own (assistedApplicationInboundMatch.js). Nothing is lost and nothing
 * changes by itself: the candidate gets the message forwarded at once
 * (assistedApplicationInbound.js, forwardUnmatchedInbound); the owner assigns
 * it to an order in the panel, and from then on it is treated like any other
 * message of that order. The forward stays with the queue until it is settled
 * (sent, or of unknown outcome and then never repeated): assigning does not
 * stop it, and the candidate never gets the message twice.
 *
 * `assisted_application_unmatched_mail/{messageId}`, the raw message encrypted
 * in Storage like an order's inbox. 90 days at most, and gone with the
 * candidate's address (retention).
 */

import { ASSISTED_APPLICATIONS_COLLECTION, PORTAL_ACCOUNTS_DOC_ID } from './assistedApplicationConstants.js';
import { candidateDepositRef, entriesOperatedBy, orderUsesCandidateDeposit } from './assistedApplicationPortalDeposit.js';
import { hostOfAddress } from './assistedApplicationInboundMatch.js';
import { outboundFacts } from './assistedApplicationOutboundMail.js';

export const UNMATCHED_COLLECTION = 'assisted_application_unmatched_mail';
const UNMATCHED_RAW_PREFIX = 'assisted-application-uploads/unmatched/';
const ORDER_PAGE = 100;
// A candidate with more orders than this is not a person: stop reading rather than loop.
const ORDER_PAGES_MAX = 20;
const ENRICH_CHUNK = 20;
const MAX_SUGGESTED = 10;
const MAX_LIST = 50;
export const UNMATCHED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export const unmatchedRawKey = (messageId) => `${UNMATCHED_RAW_PREFIX}${messageId}.eml.json.enc`;

const hostOfUrl = (value) => {
  try {
    return new URL(String(value || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** Accounts of the order waiting for a code, a verification or a reset: where, and since when. */
function waitingAccounts(accounts) {
  return Object.values(accounts || {})
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry) && entry.host
      && entry.passwordEnc && entry.verifiedAt == null && entry.status !== 'discarded')
    .map((entry) => ({ host: String(entry.host).toLowerCase(), since: Number(entry.recoveryRequestedAt || entry.createdAt) || 0 }));
}

const orderMillis = (order) => Number(order.createdAtMs || order.createdAt?.toMillis?.() || order.createdAt || 0);

/**
 * Every order of the candidate that holds this address, newest first, read in
 * pages (no order is left out: a reply to the 26th must find it). Orders whose
 * data is already gone are left out.
 */
async function holdingOrders({ db, userId, address }) {
  const wanted = String(address || '').toLowerCase();
  const found = [];
  let cursor = null;
  for (let page = 0; page < ORDER_PAGES_MAX; page += 1) {
    let query = db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', String(userId)).orderBy('__name__').limit(ORDER_PAGE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    const docs = snapshot.docs || [];
    for (const doc of docs) {
      const order = doc.data() || {};
      if (!order.retentionPurgedAt && String(order.candidateAlias?.address || '').toLowerCase() === wanted) found.push({ id: doc.id, order });
    }
    if (docs.length < ORDER_PAGE) break;
    cursor = docs[docs.length - 1];
  }
  return found.sort((left, right) => orderMillis(right.order) - orderMillis(left.order));
}

/** What the panel needs to assign a message: every order that could take it, light. */
export async function candidateOrderSummaries({ db, userId, address }) {
  return (await holdingOrders({ db, userId, address })).map(({ id, order }) => ({
    orderId: id, companyName: String(order.companyName || ''), jobTitle: String(order.jobTitle || ''),
  }));
}

/**
 * The orders of a candidate that hold this address, with what the matcher
 * reads: employer/portal hosts, what we sent, the operations waiting. Newest first.
 */
export async function candidateOrderFacts({ db, userId, address }) {
  const orders = await holdingOrders({ db, userId, address });
  // Orders that keep their accounts in the candidate's deposit: each one waits only for what it has in progress.
  const deposit = orders.some(({ order }) => orderUsesCandidateDeposit(order))
    ? (await candidateDepositRef(db, userId).get()).data() || {}
    : {};
  const facts = [];
  for (let from = 0; from < orders.length; from += ENRICH_CHUNK) {
    facts.push(...await Promise.all(orders.slice(from, from + ENRICH_CHUNK).map(async ({ id, order }) => {
      const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(id);
      const [draftSnapshot, accountsSnapshot] = await Promise.all([
        orderRef.collection('ai_drafts').doc('current').get(),
        orderRef.collection('automation').doc(PORTAL_ACCOUNTS_DOC_ID).get(),
      ]);
      const draft = draftSnapshot.exists ? draftSnapshot.data() || {} : {};
      const accounts = orderUsesCandidateDeposit(order) ? entriesOperatedBy(deposit, id) : accountsSnapshot.exists ? accountsSnapshot.data() || {} : {};
      const outbound = outboundFacts(order);
      const employerHosts = [...new Set([
        hostOfUrl(order.jobUrl), hostOfUrl(draft.job?.applyUrl), hostOfUrl(draft.job?.postingUrl), hostOfUrl(draft.channel?.applyUrl),
        hostOfAddress(draft.applicationEmail?.to), hostOfAddress(draft.channel?.email),
        ...outbound.outbound.map((item) => hostOfAddress(item.to)),
        ...Object.values(accounts).map((entry) => String(entry?.host || '').toLowerCase()),
      ].filter(Boolean))];
      return {
        id,
        companyName: String(order.companyName || ''),
        jobTitle: String(order.jobTitle || ''),
        employerHosts,
        waiting: waitingAccounts(accounts),
        ...outbound,
      };
    })));
  }
  return facts;
}

/**
 * Put the message in the queue (once per message). The raw message is already
 * stored by the caller at `rawKey`. The forward to the candidate is queued with it.
 */
export async function queueUnmatchedMessage({ db, userId, address, identity, from, subject, receivedAt, rawKey, hostOrderId, suggestedOrderIds = [], reason, nowMs }) {
  const ref = db.collection(UNMATCHED_COLLECTION).doc(identity.messageId);
  let created = false;
  await db.runTransaction(async (transaction) => {
    created = false;
    if ((await transaction.get(ref)).exists) return;
    const delivery = { status: 'queued', attempts: 0, retryAt: nowMs, lastError: null };
    transaction.set(ref, {
      userId: String(userId),
      address: String(address).toLowerCase(),
      status: 'pending',
      reason,
      receivedAt,
      processedAt: nowMs,
      rawKey,
      from: String(from || '').slice(0, 320),
      subject: String(subject || '').slice(0, 300),
      ...identity,
      hostOrderId: String(hostOrderId || ''),
      // The orders the matcher narrowed it to, if it did (few); the panel loads all the candidate's orders itself.
      suggestedOrderIds: suggestedOrderIds.slice(0, MAX_SUGGESTED),
      forwardDelivery: delivery,
      forwarded: { status: 'queued' },
    });
    created = true;
  });
  return { created };
}

/**
 * The owner decides: this message belongs to that order (any order of the
 * candidate that holds the address). It becomes an inbox message of the order,
 * processed as any other (classified, recorded, its effects applied). The
 * forward to the candidate is not touched here: the queue keeps owning it until
 * it is sent (or of unknown outcome, never repeated) and the order's inbox
 * mirrors its outcome, so the candidate gets the message once even when the
 * provider refuses it after the assignment.
 * @returns {Promise<{ok:boolean, error?:string, duplicate?:boolean, forwardStatus?:string}>}
 */
export async function assignUnmatchedMessage({ db, bucket, messageId, orderId, adminEmail = '', nowMs = Date.now() }) {
  const ref = db.collection(UNMATCHED_COLLECTION).doc(String(messageId));
  const queued = (await ref.get()).data();
  if (!queued) return { ok: false, error: 'unmatched_message_not_found' };
  if (queued.status === 'assigned') return { ok: true, duplicate: true, orderId: queued.assignedOrderId };
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
  const order = (await orderRef.get()).data();
  if (!order || order.retentionPurgedAt || String(order.userId || '') !== queued.userId
    || String(order.candidateAlias?.address || '').toLowerCase() !== queued.address) return { ok: false, error: 'order_not_possible' };

  // The raw message goes into the order's own folder first: a failure here leaves the queue untouched.
  const targetKey = `assisted-application-uploads/${orderId}/inbox-${messageId}.eml.json.enc`;
  const [file] = await bucket.file(queued.rawKey).download();
  await bucket.file(targetKey).save(Buffer.from(file).toString('utf8'), { contentType: 'application/octet-stream', resumable: false });

  let outcome = null;
  const inboxRef = orderRef.collection('inbox').doc(String(messageId));
  await db.runTransaction(async (transaction) => {
    outcome = null;
    const current = (await transaction.get(ref)).data();
    if (!current || current.status !== 'pending') { outcome = { ok: true, duplicate: true }; return; }
    transaction.set(ref, {
      status: 'assigned', assignedOrderId: String(orderId), assignedAt: nowMs, assignedBy: String(adminEmail).slice(0, 200),
    }, { merge: true });
    transaction.set(inboxRef, {
      receivedAt: current.receivedAt,
      status: 'received',
      rawKey: targetKey,
      messageId: current.messageId,
      ...(current.sourceMessageId ? { sourceMessageId: current.sourceMessageId } : {}),
      assignedFromQueue: true,
    });
    outcome = { ok: true, forwardStatus: current.forwardDelivery?.status || null };
  });
  return outcome || { ok: false, error: 'unmatched_message_not_found' };
}

/**
 * The queue's forward moved on after the message was assigned: the order's
 * inbox shows it too (sent, failed, of unknown outcome). Before the order has
 * processed the message there is nothing to mirror: processing reads the queue.
 */
export async function mirrorQueueForward({ db, messageId }) {
  const queued = (await db.collection(UNMATCHED_COLLECTION).doc(String(messageId)).get()).data();
  if (!queued || queued.status !== 'assigned' || !queued.assignedOrderId) return false;
  const inboxRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(queued.assignedOrderId).collection('inbox').doc(String(messageId));
  let mirrored = false;
  await db.runTransaction(async (transaction) => {
    mirrored = false;
    const inbox = (await transaction.get(inboxRef)).data();
    if (!inbox?.processedAt || inbox.forwardDelivery?.reason !== 'forward_by_queue') return;
    transaction.set(inboxRef, { forwardDelivery: { ...queued.forwardDelivery, reason: 'forward_by_queue' }, forwarded: queued.forwarded }, { merge: true });
    mirrored = true;
  });
  return mirrored;
}

/** What the panel shows for a candidate: the messages still waiting, with every order that could take them. */
export async function unmatchedForAdmin(db, userId, address) {
  if (!userId) return [];
  const snapshot = await db.collection(UNMATCHED_COLLECTION).where('userId', '==', String(userId)).limit(MAX_LIST).get();
  const pending = (snapshot.docs || [])
    .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .filter((item) => item.status === 'pending')
    .sort((left, right) => Number(right.receivedAt || 0) - Number(left.receivedAt || 0));
  if (!pending.length) return [];
  const orders = await candidateOrderSummaries({ db, userId, address });
  return pending.map((item) => {
    const suggested = new Set(item.suggestedOrderIds || []);
    return {
      messageId: item.id,
      receivedAt: item.receivedAt || null,
      from: item.from || '',
      subject: item.subject || '',
      forwarded: item.forwarded?.status || null,
      reason: item.reason || null,
      orders: [...orders.filter((order) => suggested.has(order.orderId)), ...orders.filter((order) => !suggested.has(order.orderId))]
        .map((order) => ({ ...order, suggested: suggested.has(order.orderId) })),
    };
  });
}

async function deleteQueued(db, bucket, doc) {
  const rawKey = doc.data()?.rawKey;
  if (rawKey && bucket) await bucket.file(rawKey).delete?.({ ignoreNotFound: true });
  await doc.ref.delete();
}

/** The candidate's address goes away: so does what is still waiting on it. */
export async function purgeUnmatchedForCandidate({ db, bucket = null, userId }) {
  const snapshot = await db.collection(UNMATCHED_COLLECTION).where('userId', '==', String(userId)).get();
  for (const doc of snapshot.docs || []) await deleteQueued(db, bucket, doc);
  return (snapshot.docs || []).length;
}

/** Nothing waits longer than the 90 days of the rest of the data. */
export async function purgeExpiredUnmatched({ db, bucket = null, nowMs = Date.now() }) {
  const snapshot = await db.collection(UNMATCHED_COLLECTION).where('receivedAt', '<', nowMs - UNMATCHED_RETENTION_MS).limit(200).get();
  for (const doc of snapshot.docs || []) await deleteQueued(db, bucket, doc);
  return (snapshot.docs || []).length;
}
