import { createHash } from 'node:crypto';

import {
  CLAIM_COLLECTION, CLOUD_SCHEDULER_TRIGGER_SOURCE, CRAWLER_OUTBOX_STATUS, isUtcSlot,
} from './cloudSchedulerWorkflowContract.js';
import { normalizeOrchestratorSlot } from './lib/orchestratorSlot.js';
import { ORCHESTRATOR_SLOTS_UTC } from './orchestratorSchedule.js';

const workflow = 'orchestrate-crawlers.yml';
const hexCommit = /^[a-f0-9]{40}$/;
const dayMs = 24 * 60 * 60 * 1_000;

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function envelope({ scheduledAt, expiresAtMs, repoId, corpusCodeCommit, siteCodeCommit }) {
  const slot = normalizeOrchestratorSlot(scheduledAt);
  requireThat(isUtcSlot(slot, ORCHESTRATOR_SLOTS_UTC), 'Not a crawler scheduler slot');
  const slotIso = slot.toISOString();
  requireThat(Number.isSafeInteger(expiresAtMs) && expiresAtMs > +slot
    && expiresAtMs <= +slot + dayMs, 'Invalid scheduler delivery window');
  requireThat(repoId === 13 && typeof corpusCodeCommit === 'string' && hexCommit.test(corpusCodeCommit)
    && typeof siteCodeCommit === 'string' && hexCommit.test(siteCodeCommit),
    'Invalid approved crawler source identity');
  const body = {
    schema: 1, workflow, slotIso, expiresAtMs, repoId, corpusCodeCommit, siteCodeCommit,
    triggerSource: CLOUD_SCHEDULER_TRIGGER_SOURCE,
  };
  return { ...body, id: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

function checkEnvelope(message) {
  const expected = envelope({ ...message, scheduledAt: message.slotIso });
  requireThat(Object.keys(message).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => Object.hasOwn(message, key) && message[key] === value),
  'Invalid crawler outbox envelope');
  return expected;
}

function claimKey({ slotIso }) {
  return `${workflow}_${slotIso}`;
}

/** A candidate transaction adapter. Its caller supplies an already-approved claim database. */
export function createCrawlerSlotOutbox(db) {
  const ref = (message) => db.collection(CLAIM_COLLECTION).doc(claimKey(message));
  return {
    async enqueue(slotAndSource) {
      const message = envelope(slotAndSource);
      return db.runTransaction(async (tx) => {
        const record = ref(message);
        const snapshot = await tx.get(record);
        if (!snapshot.exists) {
          tx.create(record, { status: CRAWLER_OUTBOX_STATUS, handoff: message });
          return message;
        }
        const data = snapshot.data();
        requireThat(data?.status === CRAWLER_OUTBOX_STATUS && data.handoff?.id === message.id,
          'Scheduler slot already belongs to a different delivery');
        return checkEnvelope(data.handoff);
      });
    },
    async read(message) {
      const expected = checkEnvelope(message);
      const snapshot = await ref(expected).get();
      const data = snapshot.data();
      requireThat(data?.status === CRAWLER_OUTBOX_STATUS && data.handoff?.id === expected.id,
        'No matching independently stored crawler outbox');
      return checkEnvelope(data.handoff);
    },
  };
}

/** A candidate executor adapter. Persist one intent before calling the approved launcher. */
export async function consumeCrawlerSlot({ message, outbox, journal, launcher, now = Date.now }) {
  const candidate = checkEnvelope(message);
  const approved = checkEnvelope(await outbox.read(candidate));
  requireThat(candidate.id === approved.id, 'Crawler delivery differs from the outbox');
  const fresh = () => {
    const observedAt = now();
    return Number.isSafeInteger(observedAt) && observedAt >= Date.parse(approved.slotIso)
      && observedAt < approved.expiresAtMs;
  };
  if (!fresh()) {
    return { status: 'expired-or-early', ack: false };
  }

  const state = await journal.reserve(claimKey(approved), approved.id);
  switch (state) {
    case 'reserved':
      break;
    case 'pending':
      return { status: 'reconcile-only', ack: false };
    case 'submitted':
      return { status: 'duplicate', ack: true };
    default:
      throw new Error('Invalid crawler execution journal state');
  }

  // A thrown error or process death leaves the reservation pending. The caller
  // must corroborate provider evidence before any separate recovery decision.
  if (!fresh()) return { status: 'reconcile-only', ack: false };
  const authorizeLaunch = () => requireThat(fresh(), 'Crawler delivery expired before launch');
  const checkpoint = await launcher(approved, authorizeLaunch);
  requireThat(checkpoint?.corpusCodeCommit === approved.corpusCodeCommit
    && checkpoint.siteCodeCommit === approved.siteCodeCommit
    && /^sha256:[a-f0-9]{64}$/.test(checkpoint.digest), 'Crawler launcher checkpoint does not bind the approved source');
  await journal.markSubmitted(claimKey(approved), approved.id);
  return { status: 'submitted', ack: true };
}
