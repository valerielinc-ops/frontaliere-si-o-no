import { verify } from 'node:crypto';
import { CLAIM_COLLECTION, isUtcSlot } from './cloudSchedulerWorkflowContract.js';
import { normalizeOrchestratorSlot } from './lib/orchestratorSlot.js';
import { ORCHESTRATOR_SLOTS_UTC } from './orchestratorSchedule.js';

const sha1 = /^[a-f0-9]{40}$/;

export function slotMessage({ authority, epoch, scheduledAt, expiresAtMs, siteCodeCommit, corpusCodeCommit }) {
  const slot = normalizeOrchestratorSlot(scheduledAt);
  requireThat(isUtcSlot(slot, ORCHESTRATOR_SLOTS_UTC), 'outside crawler slot');
  requireThat(actors.has(authority) && Number.isSafeInteger(epoch) && epoch >= 1, 'invalid authority epoch');
  requireThat(Number.isSafeInteger(expiresAtMs) && expiresAtMs > +slot && expiresAtMs <= +slot + 86_400_000,
    'invalid expiry');
  requireThat(typeof siteCodeCommit === 'string' && sha1.test(siteCodeCommit)
    && typeof corpusCodeCommit === 'string' && sha1.test(corpusCodeCommit), 'invalid approved source');
  return {
    schema: 1, authority, epoch, workflow: 'orchestrate-crawlers.yml', repoId: 13,
    slotIso: slot.toISOString(), expiresAtMs, siteCodeCommit, corpusCodeCommit,
  };
}

export const controlPath = 'orchestrate-crawlers-authority-v1';
const keyPrefix = 'orchestrate-crawlers.yml_';
const actors = new Set(['cloud', 'mac']);

function requireThat(valid, reason) {
  if (!valid) throw new Error(reason);
}

async function readBeforeAbort(read, signal) {
  if (!signal) return read();
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([read(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function createSharedCrawlerFence({ db, stationPublicKey, source, verifyProviderTerminal, now = Date.now }) {
  requireThat(typeof verifyProviderTerminal === 'function', 'crawler terminal verifier is required');
  const { siteCodeCommit, corpusCodeCommit } = source;
  const pins = { siteCodeCommit, corpusCodeCommit };
  const doc = (id) => db.collection(CLAIM_COLLECTION).doc(id);
  const control = doc(controlPath);
  const assertSlot = (slotIso, expiresAtMs) => {
    const time = now();
    requireThat(Number.isSafeInteger(time) && time >= Date.parse(slotIso) && time < expiresAtMs,
      'outside admitted slot window');
  };
  const checkControl = (row) => {
    requireThat(actors.has(row?.authority) && Number.isSafeInteger(row.epoch) && row.epoch > 0
      && typeof row.drainAnchor === 'string' && /^sha256:[a-f0-9]{64}$/.test(row.drainAnchor)
      && (row.activeClaim === null || (typeof row.activeClaim === 'string' && row.activeClaim.startsWith(keyPrefix))),
    'unprovisioned or invalid crawler authority fence');
    return row;
  };
  const reserve = async ({ authority, epoch, slotIso, expiresAtMs }) => {
    const claimKey = keyPrefix + slotIso;
    const ref = doc(claimKey);
    return db.runTransaction(async (tx) => {
      const current = checkControl((await tx.get(control)).data());
      const previous = (await tx.get(ref)).data();
      assertSlot(slotIso, expiresAtMs);
      if (current.authority !== authority || (epoch !== undefined && current.epoch !== epoch)) return 'inactive';
      if (previous?.status === 'dispatched' || previous?.status === 'crawler-fence-terminal') return 'duplicate';
      if (current.activeClaim !== null) return 'held';
      if (previous) {
        // An unexpected legacy row freezes every future slot and transition
        // until an independent drain, rather than silently holding this slot alone.
        tx.update(control, { activeClaim: claimKey });
        return 'held';
      }
      // A still-reachable older revision treats this as in flight instead of
      // attempting a second provider request for the same key.
      tx.create(ref, { status: 'crawler-fence-pending', authority,
        leaseUntilMs: Number.MAX_SAFE_INTEGER, epoch: current.epoch, slotIso, ...pins });
      tx.update(control, { activeClaim: claimKey });
      return 'reserved';
    });
  };

  return {
    /** Pass claimStore and fetchImpl together to dispatchOrchestrator. */
    cloudTransport(expiresAtMs, post, expectedEndpoint) {
      let acquiredSlot;
      let sent = false;
      const claimStore = {
        async acquire(key) {
          requireThat(key.startsWith(keyPrefix), 'unexpected legacy workflow claim');
          const slotIso = key.slice(keyPrefix.length);
          const expected = slotMessage({ authority: 'cloud', epoch: 1, scheduledAt: slotIso, expiresAtMs, ...pins });
          requireThat(expected.slotIso === slotIso, 'legacy claim is not a nominal slot');
          const state = await reserve({ authority: 'cloud', slotIso, expiresAtMs });
          if (state === 'reserved') acquiredSlot = slotIso;
          return state === 'reserved' ? 'acquired' : state === 'duplicate' ? 'dispatched' : 'in_flight';
        },
        async markDispatched(key, observedAt) {
          const row = doc(key);
          await db.runTransaction(async (tx) => {
            const current = checkControl((await tx.get(control)).data());
            const claim = (await tx.get(row)).data();
            requireThat(current.activeClaim === key && claim?.authority === 'cloud'
              && claim.status === 'crawler-fence-pending', 'missing active crawler dispatch intent');
            tx.update(row, { acknowledgedAtMs: observedAt });
          });
        },
      };
      return {
        claimStore,
        fetchImpl: (url, options) => {
          requireThat(acquiredSlot && !sent && url === expectedEndpoint && options?.method === 'POST',
            'cloud POST outside exact acquired slot');
          assertSlot(acquiredSlot, expiresAtMs);
          sent = true;
          return post(url, options);
        },
      };
    },
    async reserveMac(message, signature) {
      const canonical = slotMessage({ ...message, scheduledAt: message.slotIso });
      requireThat(canonical.authority === 'mac' && canonical.corpusCodeCommit === corpusCodeCommit
        && canonical.siteCodeCommit === siteCodeCommit
        && Object.keys(canonical).length === Object.keys(message).length
        && Object.entries(canonical).every(([k, v]) => Object.hasOwn(message, k) && message[k] === v)
        && verify(null, Buffer.from(JSON.stringify(canonical)), stationPublicKey, signature), 'invalid station slot authority');
      return reserve(canonical);
    },
    /** Administrative call. Wire only behind the operator control plane. */
    async switchAuthority(expected, authority) {
      requireThat(actors.has(authority) && authority !== expected.authority, 'invalid authority transition');
      return db.runTransaction(async (tx) => {
        const current = checkControl((await tx.get(control)).data());
        requireThat(current.authority === expected.authority && current.epoch === expected.epoch,
          'stale authority transition');
        requireThat(current.activeClaim === null, 'provider disposition is unresolved');
        requireThat(current.epoch < Number.MAX_SAFE_INTEGER, 'crawler authority epoch exhausted');
        const next = { authority, epoch: current.epoch + 1 };
        tx.update(control, next);
        return next;
      });
    },
    async finishFromProvider(claimKey, receipt, { signal } = {}) {
      requireThat(typeof claimKey === 'string' && claimKey.startsWith(keyPrefix)
        && typeof receipt?.id === 'string' && receipt.id.length > 0 && receipt.id.length <= 128,
      'invalid crawler terminal proof');
      const ref = doc(claimKey);
      const snapshot = (await readBeforeAbort(() => ref.get(), signal)).data();
      requireThat(snapshot?.status === 'crawler-fence-pending'
        && await readBeforeAbort(() => verifyProviderTerminal({ claimKey, snapshot, receipt }), signal) === true,
      'provider terminal proof missing');
      signal?.throwIfAborted();
      await db.runTransaction(async (tx) => {
        const current = checkControl((await tx.get(control)).data());
        const claim = (await tx.get(ref)).data();
        requireThat(current.activeClaim === claimKey && current.epoch === snapshot.epoch
          && current.authority === snapshot.authority && claim?.status === 'crawler-fence-pending' && claim.authority === snapshot.authority
          && claim.epoch === snapshot.epoch && claim.slotIso === snapshot.slotIso
          && claim.siteCodeCommit === snapshot.siteCodeCommit && claim.corpusCodeCommit === snapshot.corpusCodeCommit,
        'provider terminal proof does not match current intent');
        tx.update(ref, { status: 'dispatched', providerReceiptId: receipt.id, terminalVerified: true });
        tx.update(control, { activeClaim: null });
      });
    },
  };
}
