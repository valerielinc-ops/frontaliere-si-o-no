import { randomUUID } from 'node:crypto';
import { PROFILE_APPLICATION_IMPORT_VERSION } from './candidateProfileApplicationImport.js';
import {
  CANDIDATE_PROPOSAL_WORKER_SECONDS,
  createCandidateProposalJobIndexSnapshot,
  isCandidateProposalRefreshEligible,
  retireIneligibleCandidateProposalRefresh,
  runCandidateApplicationProposal,
} from './candidateApplicationProposals.js';
import { fetchConciergeJobIndex } from './applicationConciergeMatching.js';

export const CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK = 'candidate_proposal_refresh_dispatch';
export const CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK_ID = 'global';
export const CANDIDATE_PROPOSAL_REFRESH_BATCH_SIZE = 4;
export const CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY = 2;
export const CANDIDATE_PROPOSAL_REFRESH_GLOBAL_LEASE_MS = (CANDIDATE_PROPOSAL_WORKER_SECONDS * 1000) + 60_000;

const PROFILE_COLLECTION = 'user_cv_profiles';

/** @typedef {number | (() => number)} CandidateProposalClock */

/**
 * @typedef {Omit<Partial<Parameters<typeof runCandidateApplicationProposal>[0]>, 'now' | 'loadJobIndex' | 'fetchIndex'> & {
 *   db: Parameters<typeof runCandidateApplicationProposal>[0]['db'],
 *   run?: (args: Parameters<typeof runCandidateApplicationProposal>[0]) => ReturnType<typeof runCandidateApplicationProposal>,
 *   fetchIndex?: typeof fetchConciergeJobIndex,
 *   now?: CandidateProposalClock,
 *   batchSize?: number,
 *   leaseMs?: number,
 *   signal?: AbortSignal,
 * }} CandidateProposalRefreshDispatcherOptions
 */

function readClock(now) {
  const value = typeof now === 'function' ? now() : now;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('candidate_proposal_invalid_clock');
  return value;
}

function normalizedClock(now) {
  const clock = () => readClock(now);
  readClock(clock);
  return clock;
}

async function acquireGlobalLease({ db, now, leaseMs }) {
  const ref = db.collection(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK)
    .doc(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK_ID);
  const leaseId = randomUUID();
  const acquired = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    if (snapshot.exists && snapshot.data()?.leaseUntil > readClock(now)) return false;
    tx.set(ref, { leaseId, leaseUntil: readClock(now) + leaseMs });
    return true;
  });
  return acquired ? { ref, leaseId } : null;
}

async function releaseGlobalLease({ db, lease }) {
  if (!lease) return;
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(lease.ref);
    if (snapshot.exists && snapshot.data()?.leaseId === lease.leaseId) tx.delete(lease.ref);
  });
}

async function pendingProfiles(db, batchSize) {
  return db.collection(PROFILE_COLLECTION)
    .where('applicationImportAuthorization.version', '==', PROFILE_APPLICATION_IMPORT_VERSION)
    .where('proposalRefresh.status', '==', 'pending')
    .orderBy('proposalRefresh.scheduledAt', 'asc')
    .limit(batchSize)
    .get();
}

async function deferredProfiles(db, now, batchSize) {
  return db.collection(PROFILE_COLLECTION)
    .where('applicationImportAuthorization.version', '==', PROFILE_APPLICATION_IMPORT_VERSION)
    .where('proposalRefresh.status', '==', 'deferred')
    .where('proposalRefresh.retryAfter', '<=', readClock(now))
    .orderBy('proposalRefresh.retryAfter', 'asc')
    .limit(batchSize)
    .get();
}

async function expiredWorkerProfiles(db, now, batchSize) {
  return db.collection(PROFILE_COLLECTION)
    .where('applicationImportAuthorization.version', '==', PROFILE_APPLICATION_IMPORT_VERSION)
    .where('proposalRefresh.status', '==', 'working')
    .where('proposalRefresh.leaseUntil', '<=', readClock(now))
    .orderBy('proposalRefresh.leaseUntil', 'asc')
    .limit(batchSize)
    .get();
}

function nextBatch(expired, deferred, pending, batchSize) {
  const selected = [];
  const seen = new Set();
  const groups = [expired.docs, deferred.docs, pending.docs];
  const offsets = groups.map(() => 0);
  while (selected.length < batchSize) {
    let advanced = false;
    for (const [groupIndex, group] of groups.entries()) {
      while (offsets[groupIndex] < group.length) {
        const snapshot = group[offsets[groupIndex]];
        offsets[groupIndex] += 1;
        advanced = true;
        if (seen.has(snapshot.id)) continue;
        seen.add(snapshot.id);
        selected.push(snapshot);
        break;
      }
      if (selected.length === batchSize) break;
    }
    if (!advanced) break;
  }
  return selected;
}

function createBatchJobIndexLoader(fetchIndex, signal) {
  let snapshotPromise;
  return () => {
    if (!snapshotPromise) {
      snapshotPromise = Promise.resolve()
        .then(() => fetchIndex(undefined, signal))
        .then(createCandidateProposalJobIndexSnapshot);
    }
    return snapshotPromise;
  };
}

/**
 * Drains a bounded batch from the durable profile state. The global lease
 * prevents overlapping scheduler invocations, and the existing per-profile
 * lease remains the authority for each worker claim.
 * @param {CandidateProposalRefreshDispatcherOptions} options
 */
export async function dispatchCandidateProposalRefreshBatch({
  db,
  run = runCandidateApplicationProposal,
  deliver,
  select,
  fetchIndex = fetchConciergeJobIndex,
  now = Date.now,
  batchSize = CANDIDATE_PROPOSAL_REFRESH_BATCH_SIZE,
  leaseMs = CANDIDATE_PROPOSAL_REFRESH_GLOBAL_LEASE_MS,
  signal = AbortSignal.timeout((CANDIDATE_PROPOSAL_WORKER_SECONDS - 60) * 1000),
}) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > CANDIDATE_PROPOSAL_REFRESH_BATCH_SIZE
    || !Number.isSafeInteger(leaseMs) || leaseMs < CANDIDATE_PROPOSAL_WORKER_SECONDS * 1000) {
    throw new Error('candidate_proposal_dispatch_bounds_invalid');
  }
  const clock = normalizedClock(now);
  const lease = await acquireGlobalLease({ db, now: clock, leaseMs });
  if (!lease) return { acquired: false, scanned: 0, processed: 0, failed: 0, stale: 0, deferred: 0 };

  try {
    const [expired, deferred, pending] = await Promise.all([
      expiredWorkerProfiles(db, clock, batchSize),
      deferredProfiles(db, clock, batchSize),
      pendingProfiles(db, batchSize),
    ]);
    const batch = nextBatch(expired, deferred, pending, batchSize);
    const stats = {
      acquired: true,
      scanned: batch.length,
      processed: 0,
      failed: 0,
      stale: 0,
      deferred: 0,
      workersStarted: 0,
      workerLimit: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
      peakWorkers: 0,
    };
    const loadJobIndex = createBatchJobIndexLoader(fetchIndex, signal);
    let nextIndex = 0;
    let activeWorkers = 0;

    const processProfile = async snapshot => {
      const profile = snapshot.data();
      const scheduledAt = profile?.proposalRefresh?.scheduledAt;
      if (!Number.isSafeInteger(scheduledAt)) {
        try {
          await retireIneligibleCandidateProposalRefresh({
            db, userId: snapshot.id, scheduledAt, now: clock, force: true,
          });
        } catch {
          stats.failed += 1;
          return;
        }
        stats.stale += 1;
        return;
      }
      if (!isCandidateProposalRefreshEligible(profile, snapshot.id)) {
        try {
          await retireIneligibleCandidateProposalRefresh({ db, userId: snapshot.id, scheduledAt, now: clock });
        } catch {
          stats.failed += 1;
          return;
        }
        stats.stale += 1;
        return;
      }
      try {
        const result = await run({
          db, userId: snapshot.id, scheduledAt, deliver, select, now: clock, loadJobIndex, signal,
        });
        if (result.status === 'deferred') stats.deferred += 1;
        else stats.processed += 1;
        if (result.status === 'stale' || result.status === 'busy') stats.stale += 1;
        if (result.status === 'failed') stats.failed += 1;
        if (result.status === 'stale') {
          try {
            await retireIneligibleCandidateProposalRefresh({ db, userId: snapshot.id, scheduledAt, now: clock });
          } catch {
            stats.failed += 1;
          }
        }
      } catch {
        // The worker has already released its profile lease and left the
        // request pending for the next five-minute tick. Keep draining peers.
        stats.failed += 1;
      }
    };

    const workers = Array.from(
      { length: Math.min(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY, batch.length) },
      async () => {
        while (nextIndex < batch.length && !signal.aborted) {
          const snapshot = batch[nextIndex];
          nextIndex += 1;
          activeWorkers += 1;
          stats.workersStarted += 1;
          stats.peakWorkers = Math.max(stats.peakWorkers, activeWorkers);
          try {
            await processProfile(snapshot);
          } finally {
            activeWorkers -= 1;
          }
        }
      },
    );
    await Promise.all(workers);
    return stats;
  } finally {
    await releaseGlobalLease({ db, lease });
  }
}
