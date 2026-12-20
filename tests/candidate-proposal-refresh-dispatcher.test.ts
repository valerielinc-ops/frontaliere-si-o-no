import { expect, it, vi } from 'vitest';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';
import {
  CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS,
  queueCandidateApplicationProposals,
  runCandidateApplicationProposal,
} from '../functions/src/candidateApplicationProposals.js';
import {
  CANDIDATE_PROPOSAL_REFRESH_BATCH_SIZE,
  CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK,
  CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  dispatchCandidateProposalRefreshBatch,
} from '../functions/src/candidateProposalRefreshDispatcher.js';

const now = 1_800_000_000_000;

type CandidateProposalProfileRecord = {
  profile?: { marker?: string };
};

type CandidateProposalJob = {
  id: string;
  url: string;
  title: string;
  company: string;
  location: string;
  skills?: readonly string[];
};

type CandidateProposalSelectArgs = {
  userId: string;
  profileRecord: CandidateProposalProfileRecord;
  jobs: readonly CandidateProposalJob[];
  jobsNormalized?: boolean;
};

type CandidateProposalSelectResult = {
  proposal: {
    jobId: string;
    jobUrl: string;
    title: string;
    company: string;
    location: string;
  };
  scan: { context: string; cursor: string };
};

function pathValue(record: Record<string, any> | undefined, path: string) {
  return path.split('.').reduce((value, key) => value?.[key], record as any);
}

function matches(record: Record<string, any> | undefined, path: string, operator: string, expected: unknown) {
  const actual = pathValue(record, path);
  if (operator === '==') return actual === expected;
  if (operator === '<=') return actual <= expected;
  return false;
}

function cloneFirestoreValue(value: any): any {
  if (value && typeof value === 'object' && typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return { toMillis: () => millis };
  }
  if (Array.isArray(value)) return value.map(cloneFirestoreValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, cloneFirestoreValue(nested)]));
  }
  return value;
}

function proposalProfile(userId: string, status: 'pending' | 'working' | 'deferred' | 'done' = 'pending', patch = {}) {
  return {
    userId,
    applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: now - 100 },
    proposalRefresh: {
      scheduledAt: now - 100,
      attempts: status === 'working' ? 1 : 0,
      status,
      ...(status === 'working' ? { leaseId: `lease-${userId}`, leaseUntil: now - 1 } : {}),
    },
    ...patch,
  };
}

function makeDb(seed: Record<string, Record<string, any>>) {
  const records = new Map<string, Map<string, Record<string, any>>>();
  const profileRecords = new Map(Object.entries(seed).map(([id, value]) => [id, cloneFirestoreValue(value)]));
  records.set('user_cv_profiles', profileRecords);
  let transactionChain = Promise.resolve();

  function collection(name: string) {
    const docs = records.get(name) || new Map<string, Record<string, any>>();
    records.set(name, docs);
    const doc = (id: string) => {
      const reference = { collection: name, id };
      return { ...reference, get: async () => makeSnapshot(reference) };
    };
    const makeSnapshot = (reference: { collection: string; id: string }) => {
      const value = records.get(reference.collection)?.get(reference.id);
      return {
        id: reference.id,
        ref: reference,
        exists: value !== undefined,
        data: () => cloneFirestoreValue(value),
      };
    };
    const query = (filters: Array<[string, string, unknown]> = [], sort?: [string, 'asc' | 'desc'], take = Infinity) => ({
      where: (field: string, operator: string, expected: unknown) => query([...filters, [field, operator, expected]], sort, take),
      orderBy: (field: string, direction: 'asc' | 'desc' = 'asc') => query(filters, [field, direction], take),
      limit: (limit: number) => query(filters, sort, limit),
      get: async () => {
        let snapshots = [...(records.get(name) || new Map()).keys()]
          .map(id => makeSnapshot(doc(id)))
          .filter(snapshot => filters.every(([field, operator, expected]) => matches(snapshot.data(), field, operator, expected)));
        if (sort) {
          const [field, direction] = sort;
          snapshots = snapshots.sort((a, b) => {
            const left = pathValue(a.data(), field);
            const right = pathValue(b.data(), field);
            return (left - right) * (direction === 'asc' ? 1 : -1);
          });
        }
        return { docs: snapshots.slice(0, take) };
      },
    });
    return { doc, where: (field: string, operator: string, expected: unknown) => query().where(field, operator, expected) };
  }

  const db = {
    collection,
    runTransaction: async (callback: (tx: any) => Promise<unknown>) => {
      const previous = transactionChain;
      let release!: () => void;
      transactionChain = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
        return await callback({
          get: async (reference: { collection: string; id: string }) => {
            const value = records.get(reference.collection)?.get(reference.id);
            return {
              id: reference.id,
              exists: value !== undefined,
              data: () => cloneFirestoreValue(value),
            };
          },
          set: (reference: { collection: string; id: string }, value: Record<string, any>) => {
            const target = records.get(reference.collection) || new Map();
            target.set(reference.id, cloneFirestoreValue(value));
            records.set(reference.collection, target);
          },
          update: (reference: { collection: string; id: string }, patch: Record<string, any>) => {
            const target = records.get(reference.collection) || new Map();
            const current = target.get(reference.id) || {};
            target.set(reference.id, { ...current, ...cloneFirestoreValue(patch) });
            records.set(reference.collection, target);
          },
          delete: (reference: { collection: string; id: string }) => records.get(reference.collection)?.delete(reference.id),
        });
      } finally {
        release();
      }
    },
    read: (collectionName: string, id: string) => cloneFirestoreValue(records.get(collectionName)?.get(id)),
    list: (collectionName: string) => [...(records.get(collectionName) || new Map()).entries()]
      .map(([id, value]) => [id, cloneFirestoreValue(value)] as const),
  };
  return db;
}

it('limits active workers while processing the full batch and drains the next batch on the next tick', async () => {
  const db = makeDb(Object.fromEntries(Array.from({ length: 7 }, (_, index) => [
    `owner-${index}`, proposalProfile(`owner-${index}`),
  ])));
  let active = 0;
  let peak = 0;
  const run = vi.fn(async ({ db: currentDb, userId, scheduledAt }) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
      proposalRefresh: { scheduledAt, attempts: 1, status: 'done' },
    }));
    active -= 1;
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true,
    scanned: CANDIDATE_PROPOSAL_REFRESH_BATCH_SIZE,
    processed: 4,
    failed: 0,
    workersStarted: 4,
    workerLimit: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
    peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(peak).toBe(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY);
  expect(run).toHaveBeenCalledTimes(4);
  expect(db.list('user_cv_profiles').filter(([, value]) => value.proposalRefresh.status === 'pending')).toHaveLength(3);

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true,
    scanned: 3,
    processed: 3,
    workersStarted: 3,
    peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(run).toHaveBeenCalledTimes(7);
});

it('makes overlapping ticks a fast no-op while the global lease is held', async () => {
  const db = makeDb(Object.fromEntries(Array.from({ length: 6 }, (_, index) => [
    `owner-${index}`, proposalProfile(`owner-${index}`),
  ])));
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  let active = 0;
  let peak = 0;
  let enteredCount = 0;
  const run = vi.fn(async () => {
    active += 1;
    peak = Math.max(peak, active);
    enteredCount += 1;
    await blocked;
    active -= 1;
    return { status: 'done', proposed: false, emailed: false };
  });

  const first = dispatchCandidateProposalRefreshBatch({ db, run, now });
  try {
    await vi.waitFor(() => expect(enteredCount).toBe(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY), { timeout: 1_000 });
    await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toEqual({
      acquired: false, scanned: 0, processed: 0, failed: 0, stale: 0, deferred: 0,
    });
    expect(run).toHaveBeenCalledTimes(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY);
    expect(peak).toBe(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY);
  } finally {
    unblock();
  }
  await expect(first).resolves.toMatchObject({
    acquired: true,
    scanned: 4,
    processed: 4,
    workersStarted: 4,
    peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
});

it('stops dequeuing after the shared batch deadline aborts and releases the global lease', async () => {
  const db = makeDb(Object.fromEntries(Array.from({ length: 4 }, (_, index) => [
    `owner-${index}`, proposalProfile(`owner-${index}`),
  ])));
  const controller = new AbortController();
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  let enteredCount = 0;
  const run = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
    enteredCount += 1;
    await blocked;
    signal.throwIfAborted();
    return { status: 'done', proposed: false, emailed: false };
  });

  const running = dispatchCandidateProposalRefreshBatch({ db, run, now, signal: controller.signal });
  try {
    await vi.waitFor(() => expect(enteredCount).toBe(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY), { timeout: 1_000 });
    controller.abort();
  } finally {
    unblock();
  }

  await expect(running).resolves.toMatchObject({
    acquired: true,
    scanned: 4,
    processed: 0,
    failed: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
    workersStarted: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
    peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(run).toHaveBeenCalledTimes(CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY);
  expect(db.read(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK, 'global')).toBeUndefined();
  expect(db.list('user_cv_profiles').every(([, value]) => value.proposalRefresh.status === 'pending')).toBe(true);
});

it('preserves completed first-wave profiles and gives only timed-out profiles a fresh scheduler window', async () => {
  const userIds = ['owner-0', 'owner-1', 'owner-2', 'owner-3', 'owner-4', 'owner-5'];
  const db = makeDb(Object.fromEntries(userIds.map(userId => [
    userId,
    proposalProfile(userId, 'pending', {
      ...(userId === 'owner-2' || userId === 'owner-3'
        ? { proposalRefresh: { scheduledAt: now - 100, attempts: 2, status: 'pending' } }
        : {}),
    }),
  ])));
  const firstDeadline = new AbortController();
  const nextDeadline = new AbortController();
  const finalDeadline = new AbortController();
  let releaseSecondWave!: () => void;
  const secondWaveBlocked = new Promise<void>(resolve => { releaseSecondWave = resolve; });
  let secondWaveEntered = 0;
  let nextTick = false;
  let clock = now;
  const observedSignals = new Map<string, AbortSignal[]>();
  const select = vi.fn(async ({ userId, signal }: { userId: string; signal: AbortSignal }) => {
    const signals = observedSignals.get(userId) || [];
    signals.push(signal);
    observedSignals.set(userId, signals);
    if (!nextTick && (userId === 'owner-2' || userId === 'owner-3')) {
      secondWaveEntered += 1;
      await secondWaveBlocked;
      signal.throwIfAborted();
    }
    expect(signal.aborted).toBe(false);
    return { proposal: null, scan: null };
  });
  const fetchIndex = vi.fn(async () => []);
  const dispatch = (signal: AbortSignal) => dispatchCandidateProposalRefreshBatch({
    db, now: () => clock, signal, select, fetchIndex, run: runCandidateApplicationProposal,
  });

  const firstTick = dispatch(firstDeadline.signal);
  try {
    await vi.waitFor(() => expect(secondWaveEntered).toBe(2), { timeout: 1_000 });
    firstDeadline.abort();
  } finally {
    releaseSecondWave();
  }
  await expect(firstTick).resolves.toMatchObject({
    acquired: true, scanned: 4, processed: 2, deferred: 2, failed: 0,
    workersStarted: 4, peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(db.read('user_cv_profiles', 'owner-0')?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });
  expect(db.read('user_cv_profiles', 'owner-1')?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });
  for (const userId of ['owner-2', 'owner-3']) {
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({
      status: 'deferred', attempts: 2, retryAfter: now + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS,
    });
  }
  expect(db.list('user_cv_profiles').filter(([, value]) => value.proposalRefresh.status === 'pending')).toHaveLength(2);

  clock = now + 5 * 60_000;
  nextTick = true;
  await expect(dispatch(nextDeadline.signal)).resolves.toMatchObject({
    acquired: true, scanned: 2, processed: 2, deferred: 0, failed: 0,
    workersStarted: 2, peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(db.read('user_cv_profiles', 'owner-4')?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });
  expect(db.read('user_cv_profiles', 'owner-5')?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });

  clock = now + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS;
  await expect(dispatch(finalDeadline.signal)).resolves.toMatchObject({
    acquired: true, scanned: 2, processed: 2, deferred: 0, failed: 0,
    workersStarted: 2, peakWorkers: CANDIDATE_PROPOSAL_REFRESH_WORKER_CONCURRENCY,
  });
  expect(select.mock.calls.map(([{ userId }]) => userId)).toEqual([
    'owner-0', 'owner-1', 'owner-2', 'owner-3', 'owner-4', 'owner-5', 'owner-2', 'owner-3',
  ]);
  for (const userId of ['owner-2', 'owner-3']) {
    expect(observedSignals.get(userId)).toEqual([firstDeadline.signal, finalDeadline.signal]);
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({ status: 'done', attempts: 3 });
  }
});

it('rotates pending peers ahead of repeatedly deferred profiles across scheduler ticks', async () => {
  const userIds = ['heavy-a', 'heavy-b', 'peer-c', 'peer-d', 'peer-e', 'peer-f', 'peer-g', 'peer-h'];
  const db = makeDb(Object.fromEntries(userIds.map(userId => [userId, proposalProfile(userId)])));
  let clock = now;
  let heavyEntered = 0;
  let unblockHeavy!: () => void;
  let heavyBlocked = new Promise<void>(resolve => { unblockHeavy = resolve; });
  const select = vi.fn(async ({ userId, signal }: { userId: string; signal: AbortSignal }) => {
    if (userId === 'heavy-a' || userId === 'heavy-b') {
      heavyEntered += 1;
      await heavyBlocked;
      signal.throwIfAborted();
    }
    return { proposal: null, scan: null };
  });
  const fetchIndex = vi.fn(async () => []);
  const dispatch = (signal: AbortSignal) => dispatchCandidateProposalRefreshBatch({
    db, now: () => clock, signal, select, fetchIndex, run: runCandidateApplicationProposal,
  });
  const abortHeavyTick = async (signal: AbortController, expectedEntered: number) => {
    const tick = dispatch(signal.signal);
    try {
      await vi.waitFor(() => expect(heavyEntered).toBe(expectedEntered), { timeout: 1_000 });
      signal.abort();
    } finally {
      unblockHeavy();
    }
    await tick;
  };

  await abortHeavyTick(new AbortController(), 2);
  for (const userId of ['heavy-a', 'heavy-b']) {
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({
      status: 'deferred', attempts: 0, retryAfter: now + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS,
    });
  }

  clock = now + 5 * 60_000;
  await expect(dispatch(new AbortController().signal)).resolves.toMatchObject({ scanned: 4, processed: 4, deferred: 0 });
  expect(select.mock.calls.slice(2).map(([{ userId }]) => userId)).toEqual(['peer-c', 'peer-d', 'peer-e', 'peer-f']);

  clock = now + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS;
  heavyBlocked = new Promise<void>(resolve => { unblockHeavy = resolve; });
  await abortHeavyTick(new AbortController(), 4);
  expect(select.mock.calls.slice(6).map(([{ userId }]) => userId)).toEqual(['heavy-a', 'peer-g', 'heavy-b']);
  expect(db.read('user_cv_profiles', 'peer-g')?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });
  expect(db.read('user_cv_profiles', 'peer-h')?.proposalRefresh).toMatchObject({ status: 'pending', attempts: 0 });

  clock = now + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS + 5 * 60_000;
  await expect(dispatch(new AbortController().signal)).resolves.toMatchObject({ scanned: 1, processed: 1, deferred: 0 });
  expect(select.mock.calls.slice(9).map(([{ userId }]) => userId)).toEqual(['peer-h']);
  for (const userId of ['peer-c', 'peer-d', 'peer-e', 'peer-f', 'peer-g', 'peer-h']) {
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({ status: 'done', attempts: 1 });
  }
  for (const userId of ['heavy-a', 'heavy-b']) {
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({ status: 'deferred', attempts: 0 });
  }
});

it('recovers only working profiles whose per-profile lease has expired', async () => {
  const db = makeDb({
    stale: proposalProfile('stale', 'working'),
    active: proposalProfile('active', 'working', {
      proposalRefresh: { scheduledAt: now - 100, attempts: 1, status: 'working', leaseUntil: now + 60_000 },
    }),
  });
  const run = vi.fn(async ({ userId }) => {
    const current = db.read('user_cv_profiles', userId)!;
    expect(current.proposalRefresh.status).toBe('working');
    expect(current.proposalRefresh.leaseUntil).toBeLessThanOrEqual(now);
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true, scanned: 1, processed: 1,
  });
  expect(run.mock.calls.map(([{ userId }]) => userId)).toEqual(['stale']);
});

it('retires a stale ineligible request transactionally and does not select it on later ticks', async () => {
  const db = makeDb({
    'a-deleting': proposalProfile('a-deleting', 'pending', { profileDeletionPending: true }),
    'b-ready': proposalProfile('b-ready', 'pending'),
  });
  const run = vi.fn(async ({ db: currentDb, userId, scheduledAt }) => {
    await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
      proposalRefresh: { scheduledAt, attempts: 1, status: 'done' },
    }));
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true, scanned: 2, processed: 1, stale: 1,
  });
  expect(db.read('user_cv_profiles', 'a-deleting')).toMatchObject({
    profileDeletionPending: true,
    applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION },
    proposalRefresh: { scheduledAt: now - 100, attempts: 0, status: 'failed' },
  });
  expect(run.mock.calls.map(([{ userId }]) => userId)).toEqual(['b-ready']);

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now: now + 5 * 60_000 })).resolves.toMatchObject({
    acquired: true, scanned: 0, processed: 0,
  });
  expect(run).toHaveBeenCalledOnce();
});

it.each([
  ['Infinity', Number.POSITIVE_INFINITY],
  ['NaN', Number.NaN],
  ['Timestamp-like value', { toMillis: () => now - 100 }],
])('retires an unchanged malformed %s schedule without leaving it pending', async (_label, scheduledAt) => {
  const db = makeDb({
    malformed: proposalProfile('malformed', 'pending', {
      proposalRefresh: { scheduledAt, attempts: 0, status: 'pending' },
    }),
  });
  const run = vi.fn(async ({ db: currentDb, userId, scheduledAt }) => {
    await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
      proposalRefresh: { scheduledAt, attempts: 1, status: 'done' },
    }));
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true, scanned: 1, processed: 0, stale: 1,
  });
  const retired = db.read('user_cv_profiles', 'malformed')?.proposalRefresh;
  expect(retired.status).toBe('failed');
  if (typeof scheduledAt === 'number') expect(Object.is(retired.scheduledAt, scheduledAt)).toBe(true);
  else expect(retired.scheduledAt.toMillis()).toBe(now - 100);
  expect(run).not.toHaveBeenCalled();

  const nextSchedule = now + 5 * 60_000;
  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nextSchedule, now: () => nextSchedule })).resolves.toEqual({
    queued: 1, failed: 0,
  });
  expect(db.read('user_cv_profiles', 'malformed')?.proposalRefresh).toMatchObject({
    scheduledAt: nextSchedule, status: 'pending', attempts: 0,
  });
  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now: nextSchedule })).resolves.toMatchObject({
    acquired: true, scanned: 1, processed: 1,
  });
  expect(run).toHaveBeenCalledOnce();
});

it('normalizes a numeric dispatcher clock while retiring an expired ineligible profile', async () => {
  const seed = {
    'a-deleting': proposalProfile('a-deleting', 'working', { profileDeletionPending: true }),
    ...Object.fromEntries(Array.from({ length: 4 }, (_, index) => [
      `b-ready-${index}`, proposalProfile(`b-ready-${index}`, 'working'),
    ])),
  };
  const db = makeDb(seed);
  const run = vi.fn(async ({ db: currentDb, userId, scheduledAt }) => {
    await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
      proposalRefresh: { scheduledAt, attempts: 2, status: 'done' },
    }));
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true, scanned: 4, processed: 3, failed: 0, stale: 1,
  });
  expect(db.read('user_cv_profiles', 'a-deleting')).toMatchObject({
    profileDeletionPending: true,
    applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION },
    proposalRefresh: { scheduledAt: now - 100, status: 'failed' },
  });
  expect(run).toHaveBeenCalledTimes(3);
  expect(db.read('user_cv_profiles', 'b-ready-3')?.proposalRefresh.status).toBe('working');

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now: now + 5 * 60_000 })).resolves.toMatchObject({
    acquired: true, scanned: 1, processed: 1, failed: 0,
  });
  expect(run).toHaveBeenCalledTimes(4);
});

it('keeps failed profiles pending, continues peers, and retries them on a later scheduler tick', async () => {
  const db = makeDb(Object.fromEntries(['a', 'b', 'c'].map(userId => [userId, proposalProfile(userId)])));
  let failFirst = true;
  const run = vi.fn(async ({ db: currentDb, userId, scheduledAt }) => {
    if (userId === 'a' && failFirst) {
      failFirst = false;
      await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
        proposalRefresh: { scheduledAt, attempts: 1, status: 'pending' },
      }));
      throw new Error('transient worker failure');
    }
    await currentDb.runTransaction(async (tx: any) => tx.update(currentDb.collection('user_cv_profiles').doc(userId), {
      proposalRefresh: { scheduledAt, attempts: 2, status: 'done' },
    }));
    return { status: 'done', proposed: false, emailed: false };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now })).resolves.toMatchObject({
    acquired: true, scanned: 3, processed: 2, failed: 1,
  });
  expect(db.read('user_cv_profiles', 'a')?.proposalRefresh.status).toBe('pending');
  expect(db.read('user_cv_profiles', 'b')?.proposalRefresh.status).toBe('done');
  expect(db.read('user_cv_profiles', 'c')?.proposalRefresh.status).toBe('done');

  await expect(dispatchCandidateProposalRefreshBatch({ db, run, now: now + 5 * 60_000 })).resolves.toMatchObject({
    acquired: true, scanned: 1, processed: 1, failed: 0,
  });
  expect(db.read('user_cv_profiles', 'a')?.proposalRefresh.status).toBe('done');
});

it('shares one immutable normalized job index across four isolated profile workers', async () => {
  const userIds = ['owner-a', 'owner-b', 'owner-c', 'owner-d'];
  const db = makeDb(Object.fromEntries(userIds.map(userId => [
    userId, proposalProfile(userId, 'pending', { profile: { marker: userId } }),
  ])));
  const sourceJobs = userIds.map(userId => ({
    id: `job-${userId}`,
    url: `https://jobs.example.test/${userId}`,
    title: `Role for ${userId}`,
    company: 'Example employer',
    location: 'Lugano',
    skills: [userId],
  }));
  const fetchIndex = vi.fn(async () => sourceJobs);
  const observedIndexes: unknown[] = [];
  const select = vi.fn(async ({ userId, profileRecord, jobs, jobsNormalized }: CandidateProposalSelectArgs): Promise<CandidateProposalSelectResult> => {
    expect(profileRecord.profile.marker).toBe(userId);
    expect(jobsNormalized).toBe(true);
    expect(Object.isFrozen(jobs)).toBe(true);
    expect(Object.isFrozen(jobs[0])).toBe(true);
    expect(Object.isFrozen(jobs[0].skills)).toBe(true);
    observedIndexes.push(jobs);
    const job = jobs.find(entry => entry.id === `job-${userId}`);
    expect(job).toBeDefined();
    if (!job) throw new Error(`Missing fixture job for ${userId}`);
    return {
      proposal: {
        jobId: job.id, jobUrl: job.url, title: job.title, company: job.company, location: job.location,
      },
      scan: { context: `scan-${userId}`, cursor: '' },
    };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, now, fetchIndex, select })).resolves.toMatchObject({
    acquired: true, scanned: 4, processed: 4, failed: 0,
  });

  expect(fetchIndex).toHaveBeenCalledOnce();
  expect(observedIndexes).toHaveLength(4);
  expect(observedIndexes.every(index => index === observedIndexes[0])).toBe(true);
  for (const userId of userIds) {
    expect(db.read('user_cv_profiles', userId)).toMatchObject({
      currentApplicationProposal: { jobId: `job-${userId}` },
      applicationProposalScan: { context: `scan-${userId}` },
      proposalRefresh: { status: 'done' },
    });
  }
});

it('keeps profiles pending and releases the batch lease when the shared index fetch fails, then retries next tick', async () => {
  const userIds = ['owner-a', 'owner-b', 'owner-c', 'owner-d'];
  const db = makeDb(Object.fromEntries(userIds.map(userId => [userId, proposalProfile(userId)])));
  const sourceJobs = userIds.map(userId => ({
    id: `job-${userId}`, url: `https://jobs.example.test/${userId}`,
    title: `Role for ${userId}`, company: 'Example employer', location: 'Lugano',
  }));
  const fetchIndex = vi.fn()
    .mockRejectedValueOnce(new Error('temporary index failure'))
    .mockResolvedValueOnce(sourceJobs);
  const select = vi.fn(async ({ userId, jobs }: CandidateProposalSelectArgs): Promise<CandidateProposalSelectResult> => {
    const job = jobs.find(entry => entry.id === `job-${userId}`);
    if (!job) throw new Error(`Missing fixture job for ${userId}`);
    return { proposal: { jobId: job.id, jobUrl: job.url, title: job.title, company: job.company, location: job.location },
      scan: { context: userId, cursor: '' } };
  });

  await expect(dispatchCandidateProposalRefreshBatch({ db, now, fetchIndex, select })).resolves.toMatchObject({
    acquired: true, scanned: 4, processed: 0, failed: 4,
  });
  expect(fetchIndex).toHaveBeenCalledOnce();
  expect(db.read(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK, 'global')).toBeUndefined();
  for (const userId of userIds) {
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).toMatchObject({
      scheduledAt: now - 100, attempts: 1, status: 'pending',
    });
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).not.toHaveProperty('leaseId');
    expect(db.read('user_cv_profiles', userId)?.proposalRefresh).not.toHaveProperty('leaseUntil');
  }

  await expect(dispatchCandidateProposalRefreshBatch({ db, now: now + 5 * 60_000, fetchIndex, select })).resolves.toMatchObject({
    acquired: true, scanned: 4, processed: 4, failed: 0,
  });
  expect(fetchIndex).toHaveBeenCalledTimes(2);
  expect(db.read(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK, 'global')).toBeUndefined();
  for (const userId of userIds) {
    expect(db.read('user_cv_profiles', userId)).toMatchObject({
      currentApplicationProposal: { jobId: `job-${userId}` },
      proposalRefresh: { status: 'done' },
    });
  }
});

it('releases the global lease after an infrastructure query failure so a later scheduler retry can run', async () => {
  const db = makeDb({ owner: proposalProfile('owner') });
  const originalCollection = db.collection;
  let failOnce = true;
  db.collection = ((name: string) => {
    if (name === 'user_cv_profiles' && failOnce) {
      failOnce = false;
      return { where: () => { throw new Error('temporary query failure'); } } as any;
    }
    return originalCollection(name);
  }) as typeof db.collection;

  await expect(dispatchCandidateProposalRefreshBatch({ db, now })).rejects.toThrow('temporary query failure');
  expect(db.read(CANDIDATE_PROPOSAL_REFRESH_DISPATCH_LOCK, 'global')).toBeUndefined();
  db.collection = originalCollection;
  await expect(dispatchCandidateProposalRefreshBatch({ db, now })).resolves.toMatchObject({ acquired: true, scanned: 1 });
});
