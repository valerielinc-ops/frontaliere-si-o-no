/**
 * The queue «da abbinare»: employer mail that arrived on a candidate's own
 * address (assistedApplicationAlias.js) and that two or more of their orders
 * could own (assistedApplicationInboundMatch.js). Nothing is lost and nothing
 * changes by itself: the candidate gets the message forwarded at once
 * (assistedApplicationInbound.js, forwardUnmatchedInbound); the owner assigns
 * it to an order in the panel, and from then on it is treated like any other
 * message of that order, without a second forward.
 *
 * `assisted_application_unmatched_mail/{messageId}`, the raw message encrypted
 * in Storage like an order's inbox. 90 days at most, and gone with the
 * candidate's address (retention).
 */

import { ASSISTED_APPLICATIONS_COLLECTION, PORTAL_ACCOUNTS_DOC_ID } from './assistedApplicationConstants.js';
import { hostOfAddress } from './assistedApplicationInboundMatch.js';
import { outboundFacts } from './assistedApplicationOutboundMail.js';

export const UNMATCHED_COLLECTION = 'assisted_application_unmatched_mail';
const UNMATCHED_RAW_PREFIX = 'assisted-application-uploads/unmatched/';
const MAX_ORDERS = 25;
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

/**
 * The orders of a candidate that hold this address, with what the matcher
 * reads: employer/portal hosts, what we sent, the operations waiting. Newest
 * first; an order whose data is already gone is left out.
 */
export async function candidateOrderFacts({ db, userId, address }) {
  const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', String(userId)).get();
  const wanted = String(address || '').toLowerCase();
  const orders = (snapshot.docs || [])
    .map((doc) => ({ id: doc.id, order: doc.data() || {} }))
    .filter(({ order }) => !order.retentionPurgedAt && String(order.candidateAlias?.address || '').toLowerCase() === wanted)
    .sort((left, right) => Number(right.order.createdAtMs || right.order.createdAt?.toMillis?.() || right.order.createdAt || 0)
      - Number(left.order.createdAtMs || left.order.createdAt?.toMillis?.() || left.order.createdAt || 0))
    .slice(0, MAX_ORDERS);
  return Promise.all(orders.map(async ({ id, order }) => {
    const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(id);
    const [draftSnapshot, accountsSnapshot] = await Promise.all([
      orderRef.collection('ai_drafts').doc('current').get(),
      orderRef.collection('automation').doc(PORTAL_ACCOUNTS_DOC_ID).get(),
    ]);
    const draft = draftSnapshot.exists ? draftSnapshot.data() || {} : {};
    const accounts = accountsSnapshot.exists ? accountsSnapshot.data() || {} : {};
    const outbound = outboundFacts(order);
    const waiting = waitingAccounts(accounts);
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
      waiting,
      ...outbound,
    };
  }));
}

/**
 * Put the message in the queue (once per message). The raw message is already
 * stored by the caller at `rawKey`. The forward to the candidate is queued with it.
 */
export async function queueUnmatchedMessage({ db, userId, address, identity, from, subject, receivedAt, rawKey, hostOrderId, orders, reason, nowMs }) {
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
      candidateOrders: orders.map((order) => ({ id: order.id, companyName: order.companyName, jobTitle: order.jobTitle })).slice(0, MAX_ORDERS),
      forwardDelivery: delivery,
      forwarded: { status: 'queued' },
    });
    created = true;
  });
  return { created };
}

/**
 * The owner decides: this message belongs to that order. It becomes an inbox
 * message of the order, processed as any other (classified, recorded, its
 * effects applied) but never forwarded again when the candidate already has it.
 * @returns {Promise<{ok:boolean, error?:string, duplicate?:boolean, alreadyForwarded?:boolean}>}
 */
export async function assignUnmatchedMessage({ db, bucket, messageId, orderId, adminEmail = '', nowMs = Date.now() }) {
  const ref = db.collection(UNMATCHED_COLLECTION).doc(String(messageId));
  const queued = (await ref.get()).data();
  if (!queued) return { ok: false, error: 'unmatched_message_not_found' };
  if (queued.status === 'assigned') return { ok: true, duplicate: true, orderId: queued.assignedOrderId };
  if (!(queued.candidateOrders || []).some((order) => order.id === String(orderId))) return { ok: false, error: 'order_not_possible' };
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
  const order = (await orderRef.get()).data();
  if (!order || order.retentionPurgedAt || String(order.userId || '') !== queued.userId) return { ok: false, error: 'order_not_possible' };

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
    const delivery = current.forwardDelivery || {};
    // sent, in flight or of unknown outcome: the candidate has it, or may; anything else is never sent from the queue again.
    const alreadyForwarded = ['sent', 'sending', 'ambiguous'].includes(delivery.status);
    const settled = alreadyForwarded ? delivery : { ...delivery, status: 'skipped', reason: 'assigned', retryAt: null, leaseUntil: null };
    transaction.set(ref, {
      status: 'assigned', assignedOrderId: String(orderId), assignedAt: nowMs, assignedBy: String(adminEmail).slice(0, 200),
      forwardDelivery: settled, forwarded: { status: settled.status },
    }, { merge: true });
    transaction.set(inboxRef, {
      receivedAt: current.receivedAt,
      status: 'received',
      rawKey: targetKey,
      messageId: current.messageId,
      ...(current.sourceMessageId ? { sourceMessageId: current.sourceMessageId } : {}),
      assignedFromQueue: true,
      ...(alreadyForwarded ? { unmatchedForwardedAt: Number(delivery.sentAt || current.processedAt || nowMs) } : {}),
    });
    outcome = { ok: true, alreadyForwarded };
  });
  return outcome || { ok: false, error: 'unmatched_message_not_found' };
}

/** What the panel shows for a candidate: the messages still waiting, with the orders they could belong to. */
export async function unmatchedForAdmin(db, userId) {
  if (!userId) return [];
  const snapshot = await db.collection(UNMATCHED_COLLECTION).where('userId', '==', String(userId)).limit(MAX_LIST).get();
  return (snapshot.docs || [])
    .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .filter((item) => item.status === 'pending')
    .sort((left, right) => Number(right.receivedAt || 0) - Number(left.receivedAt || 0))
    .map((item) => ({
      messageId: item.id,
      receivedAt: item.receivedAt || null,
      from: item.from || '',
      subject: item.subject || '',
      forwarded: item.forwarded?.status || null,
      reason: item.reason || null,
      orders: (item.candidateOrders || []).map((order) => ({ orderId: order.id, companyName: order.companyName || '', jobTitle: order.jobTitle || '' })),
    }));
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
