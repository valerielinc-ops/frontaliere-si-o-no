import { contactsMode } from '../../../functions/src/applicationContactsCore.js';
import { canSearchOrderContacts, contactsClaimBlock, contactsRefFor } from '../../../functions/src/applicationContactsStore.js';
import { findContactsAfterSend, requestCodexAgentJson } from './contacts.mjs';

// Remote Config v321 switched APPLICATION_CONTACTS_PROMISE on at this instant.
export const CONTACTS_PROMISE_STARTED_AT = Date.parse('2026-12-20T14:18:49Z');
const PAGE_SIZE = 24;
const SEARCHES_PER_CYCLE = 2;

export async function sweepSubmittedContacts({
  db, startBroker, cursor = null, nowMs = Date.now(), since = CONTACTS_PROMISE_STARTED_AT,
  readConfig, find = findContactsAfterSend,
}) {
  const mode = await contactsMode({ env: {}, read: readConfig });
  if (mode === 'off') return cursor;
  let query = db.collection('assisted_applications')
    .where('submittedAt', '>=', new Date(since))
    .orderBy('submittedAt')
    .select('submittedAt', 'submissionStatus', 'paymentStatus', 'retentionPurgedAt');
  if (cursor) query = query.startAfter(cursor);
  const { docs } = await query.limit(PAGE_SIZE).get();
  let broker;
  let searches = 0;
  try {
    for (const order of docs) {
      if (!canSearchOrderContacts(order.data())) continue;
      const snapshot = await contactsRefFor(db, order.id).get();
      if (contactsClaimBlock(snapshot.data() || {}, nowMs)) continue;
      broker ??= await startBroker();
      const draft = await order.ref.collection('ai_drafts').doc('current').get();
      await find({
        db, orderRef: order.ref, orderId: order.id, draft: draft.data(),
        env: { APPLICATION_CONTACTS: mode, CODEX_AUTH_BROKER_SOCKET: broker.socket },
        requestJson: (args) => requestCodexAgentJson({ ...args, socketPath: broker.socket, profile: 'function' }),
        wait: async () => {},
      });
      searches += 1;
      if (searches >= SEARCHES_PER_CYCLE) return order;
    }
    return docs.length === PAGE_SIZE ? docs.at(-1) : null;
  } finally {
    if (broker) await broker.stop().catch(() => {});
  }
}
