import fs from 'node:fs';
import path from 'node:path';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { contactsMode } from '../../../functions/src/applicationContactsCore.js';
import { canSearchOrderContacts, contactsClaimBlock, contactsRefFor } from '../../../functions/src/applicationContactsStore.js';
import { findContactsAfterSend, requestCodexAgentJson } from './contacts.mjs';

// Remote Config v321 switched APPLICATION_CONTACTS_PROMISE on at this instant.
export const CONTACTS_PROMISE_STARTED_AT = Date.parse('2026-12-20T14:18:49Z');
const PAGE_SIZE = 24;
const SEARCHES_PER_CYCLE = 2;

const SWEEP_INTERVAL_MS = 5 * 60_000;

function cursorFor(doc) {
  const { seconds, nanoseconds } = doc.data().submittedAt;
  return { seconds, nanoseconds, id: doc.id };
}

function readSweepState(file, since) {
  try {
    const { cursor, nextAt } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(nextAt) || nextAt < 0) throw new Error('invalid_sweep_time');
    if (cursor !== null) {
      const { seconds, nanoseconds, id } = cursor;
      if (!Number.isInteger(seconds) || !Number.isInteger(nanoseconds)
        || typeof id !== 'string' || !id || id.includes('/')
        || new Timestamp(seconds, nanoseconds).toMillis() < since) throw new Error('invalid_sweep_cursor');
    }
    return { cursor, nextAt };
  } catch {
    return { cursor: null, nextAt: 0 };
  }
}

/** Called with the runner lock held. Reserve the interval before starting, then commit the new cursor. */
export async function runContactsSweep({ dir, nowMs = Date.now(), since = CONTACTS_PROMISE_STARTED_AT, ...options }) {
  const file = path.join(dir, 'contacts-sweep.json');
  const { cursor, nextAt } = readSweepState(file, since);
  if (nowMs < nextAt) return;
  const save = (value) => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ cursor: value, nextAt: nowMs + SWEEP_INTERVAL_MS }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  save(cursor);
  const next = await sweepSubmittedContacts({ ...options, cursor, nowMs, since });
  save(next);
}

export async function sweepSubmittedContacts({
  db, startBroker, cursor = null, nowMs = Date.now(), since = CONTACTS_PROMISE_STARTED_AT,
  readConfig, find = findContactsAfterSend,
}) {
  const mode = await contactsMode({ env: {}, read: readConfig });
  if (mode === 'off') return cursor;
  let query = db.collection('assisted_applications')
    .where('submittedAt', '>=', new Date(since))
    .orderBy('submittedAt')
    .orderBy(FieldPath.documentId())
    .select('submittedAt', 'submissionStatus', 'paymentStatus', 'retentionPurgedAt');
  if (cursor) query = query.startAfter(new Timestamp(cursor.seconds, cursor.nanoseconds), cursor.id);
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
      if (searches >= SEARCHES_PER_CYCLE) return cursorFor(order);
    }
    return docs.length === PAGE_SIZE ? cursorFor(docs.at(-1)) : null;
  } finally {
    if (broker) await broker.stop().catch(() => {});
  }
}
