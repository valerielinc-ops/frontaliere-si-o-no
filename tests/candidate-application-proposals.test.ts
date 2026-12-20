import { describe, expect, it, vi } from 'vitest';
import { CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS, candidateApplicationFeedback,
  createCandidateProposalJobIndexSnapshot, declineCandidateApplicationProposal,
  queueCandidateApplicationProposals, runCandidateApplicationProposal, selectCandidateApplicationProposal } from '../functions/src/candidateApplicationProposals.js';
import { formatCandidateProposalReasons } from '../functions/src/candidateProposalReasons.js';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';
import { buildActiveJobIdIndex } from '../functions/src/assistedApplicationActiveJobIndex.js';
import { preflightExistingCvEligibility } from '../functions/src/applicationConciergeEligibility.js';

const userId = 'test-owner';
const nowMs = Date.now();
const profileRecord = {
  userId,
  status: 'ready',
  applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: nowMs },
  profile: {
    headline: 'Software Engineer',
    workPosition: 'Software Engineer',
    skills: ['TypeScript', 'React', 'JavaScript'],
    experienceSummary: ['Software engineering with React and JavaScript'],
  },
};

it.each([
  null,
  { ...profileRecord, userId: 'other-owner' },
  { ...profileRecord, profileDeletionPending: true },
  { ...profileRecord, profileDeletedAt: nowMs },
  { ...profileRecord, cvDataDeletedAt: nowMs },
])('stops private eligibility when the profile snapshot is no longer usable', async current => {
  const db = {
    collection: () => ({ doc: () => ({ get: async () => ({ exists: current !== null, data: () => current }) }) }),
  };
  const readPosting = vi.fn();
  const evaluate = vi.fn(input => preflightExistingCvEligibility({ ...input, readPosting }));

  await expect(selectCandidateApplicationProposal({
    db, userId, profileRecord, nowMs,
    orders: [], jobs: [listing('first'), listing('second')],
    readCv: async () => profileRecord.profile, evaluate,
  })).resolves.toEqual({ proposal: null, scan: null });
  expect(evaluate).toHaveBeenCalledOnce();
  expect(readPosting).not.toHaveBeenCalled();
});
const listing = (id: string, patch = {}) => ({
  id,
  url: `https://jobs.example/${id}/`,
  title: 'Software Engineer TypeScript React',
  company: 'Test employer',
  description: 'Software engineering with TypeScript, JavaScript, React and frontend development',
  ...patch,
});

describe('one-off candidate proposals', () => {
  it('accumulates paid application choices, keeps explicit declines and ignores silence', () => {
    const { excludes, feedback } = candidateApplicationFeedback([
      { paymentStatus: 'paid', jobId: 'chosen', jobTitle: 'Software Engineer' },
      { paymentStatus: 'pending', jobId: 'pending' },
    ], [
      { status: 'declined', jobUrl: 'https://jobs.example/declined#details' },
      { status: 'proposed', jobId: 'silent' },
    ]);
    expect(feedback.map(row => row.status)).toEqual(['accepted', 'declined']);
    for (const [id, expected] of [['chosen', true], ['declined', true], ['pending', false], ['silent', false]] as const) {
      const job = listing(id);
      expect(excludes(job, job.url)).toBe(expected);
    }
  });

  it('returns one verified match and skips expired, duplicate, chosen and unverified offers', async () => {
    const evaluate = vi.fn(async ({ job }) => ({ status: job.id === 'good' ? 'compatible' : 'unverified', gaps: [] }));
    const invalid = listing('a-unverified');
    const jobs = [
      listing('closed', { active: false }), listing('chosen'), invalid, { ...invalid, url: invalid.url + '#details' },
      listing('good'),
    ];
    const { proposal: result } = await selectCandidateApplicationProposal({
      db: null, userId, profileRecord, jobs, orders: [{ paymentStatus: 'paid', jobId: 'chosen' }],
      nowMs, evaluate,
    });
    expect(result).toMatchObject({ jobId: 'good', company: 'Test employer', verifiedAt: nowMs });
    expect(result?.reasons.length).toBeGreaterThan(0);
    expect(formatCandidateProposalReasons(result?.reasonDetails, 'en').join(' ')).toContain('Skills in your CV');
    expect(formatCandidateProposalReasons(result?.reasonDetails, 'fr').join(' ')).toContain('Compétences dans votre CV');
    expect(evaluate.mock.calls.map(([{ job }]) => job.id)).toEqual(['a-unverified', 'good']);
  });

  it('ranks a batch-shared frozen index snapshot without mutating it', async () => {
    const jobs = createCandidateProposalJobIndexSnapshot([
      listing('good', { skills: ['TypeScript', 'React'] }),
    ]);
    const before = JSON.stringify(jobs);
    const evaluate = vi.fn(async () => ({ status: 'compatible', gaps: [] }));
    const { proposal: result } = await selectCandidateApplicationProposal({
      db: null, userId, profileRecord, jobs, jobsNormalized: true, orders: [], nowMs,
      readCv: async () => profileRecord.profile, evaluate,
    });

    expect(result).toMatchObject({ jobId: 'good', company: 'Test employer' });
    expect(evaluate).toHaveBeenCalledOnce();
    expect(Object.isFrozen(jobs)).toBe(true);
    expect(Object.isFrozen(jobs[0])).toBe(true);
    expect(Object.isFrozen(jobs[0].skills)).toBe(true);
    expect(JSON.stringify(jobs)).toBe(before);
  });
});

it('binds checkout to an opaque proposal on the authenticated owner profile', async () => {
  const { resolveCandidateProposalCheckout } = await import('../functions/src/candidateApplicationProposals.js');
  const job = listing('good');
  const proposalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const profile = { ...profileRecord, currentApplicationProposal: { jobId: job.id, jobUrl: job.url, proposalId } };
  const db = {
    collection: () => ({
      doc: (id: string) => ({ get: async () => ({ data: () => id === userId ? profile : undefined }) }),
      where: () => ({ get: async () => ({ docs: [] }) }),
    }),
  };
  const activeAsset = (ids: Array<{ id: string }>, generatedAt = nowMs) =>
    new Response(JSON.stringify(buildActiveJobIdIndex(ids, new Date(generatedAt).toISOString())));
  const detail = { applyUrl: job.url, publicListing: { jobId: job.id }, company: job.company, companyKey: 'test-key' };
  const fetchImpl = vi.fn(async (url: string) => {
    if (url.endsWith('/jobs-active-ids.json')) return activeAsset([job]);
    if (url.endsWith('/job-detail/good.json')) return Response.json(detail);
    throw new Error('unexpected corpus fetch');
  });
  const input = { db, userId, proposalId, nowMs, fetchImpl };
  await expect(resolveCandidateProposalCheckout({ ...input, userId: 'other-user' })).resolves.toBeNull();
  await expect(resolveCandidateProposalCheckout({ ...input, proposalId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })).resolves.toBeNull();
  expect(fetchImpl).not.toHaveBeenCalled();

  await expect(resolveCandidateProposalCheckout(input)).resolves.toMatchObject({
    id: job.id, url: job.url, company: job.company, companyKey: 'test-key',
  });
  expect(fetchImpl.mock.calls.map(([url]) => new URL(url).pathname))
    .toEqual(['/data/jobs-active-ids.json', '/data/job-detail/good.json']);

  fetchImpl.mockClear().mockResolvedValueOnce(activeAsset([{ id: 'another-job' }]));
  await expect(resolveCandidateProposalCheckout(input)).resolves.toBeNull();
  expect(fetchImpl).toHaveBeenCalledOnce();

  fetchImpl.mockResolvedValueOnce(activeAsset([job], nowMs - 2 * 86_400_000));
  await expect(resolveCandidateProposalCheckout(input)).rejects.toThrow('candidate_proposal_active_index_unavailable');

  fetchImpl.mockResolvedValueOnce(activeAsset([job]))
    .mockResolvedValueOnce(Response.json({ ...detail, applyUrl: 'https://example.test/another-job/' }));
  await expect(resolveCandidateProposalCheckout(input)).resolves.toBeNull();

  fetchImpl.mockResolvedValueOnce(activeAsset([job]))
    .mockResolvedValueOnce(Response.json({ ...detail, validThrough: new Date(nowMs - 86_400_000).toISOString(), validThroughSource: 'source' }));
  await expect(resolveCandidateProposalCheckout(input)).resolves.toBeNull();

  fetchImpl.mockResolvedValueOnce(activeAsset([job])).mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(resolveCandidateProposalCheckout(input)).resolves.toBeNull();
});


it('records only an explicit authenticated decline and blocks stale links', async () => {
  const proposalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const job = listing('declined');
  const proposal = { proposalId, jobId: job.id, jobUrl: job.url };
  const profile: Record<string, any> = {
    ...profileRecord, currentApplicationProposal: proposal, emailedApplicationProposals: { [proposalId]: proposal },
  };
  const db = {
    collection: () => ({
      doc: (id: string) => ({ get: async () => ({ data: () => id === userId ? profile : undefined }) }),
    }),
    runTransaction: async (run: (tx: any) => Promise<unknown>) => run({
      get: (ref: { get: () => Promise<unknown> }) => ref.get(),
      update: (_ref: unknown, changes: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(changes)) {
          const [field, child] = key.split('.');
          if (child) (profile[field] ||= {})[child] = value;
          else profile[field] = value;
        }
      },
    }),
  };
  await expect(declineCandidateApplicationProposal({ db, userId: 'other-user', proposalId })).resolves.toEqual({ declined: false });
  await expect(declineCandidateApplicationProposal({ db, userId, proposalId })).resolves.toEqual({ declined: true });
  await expect(declineCandidateApplicationProposal({ db, userId, proposalId })).resolves.toEqual({ declined: true });
  expect(profile.currentApplicationProposal).toBeNull();
  expect(profile.declinedApplicationProposals[proposalId]).toMatchObject({ status: 'declined', jobId: 'declined' });
  const { resolveCandidateProposalCheckout } = await import('../functions/src/candidateApplicationProposals.js');
  const fetchImpl = vi.fn();
  await expect(resolveCandidateProposalCheckout({ db, userId, proposalId, fetchImpl })).resolves.toBeNull();
  expect(fetchImpl).not.toHaveBeenCalled();
});


function proposalRefreshStore(records: Map<string, Record<string, any>>) {
  let version = nowMs;
  const versions = new Map<string, number>();
  const profileRef = (id: string) => ({
    id,
    get: async () => {
      const document = structuredClone(records.get(id));
      const updatedAt = versions.get(id) ?? nowMs;
      return { data: () => document, updateTime: { toMillis: () => updatedAt } };
    },
  });
  return {
    collection: (name: string) => ({
      doc: profileRef,
      where: () => ({
        get: async () => ({
          docs: name === 'user_cv_profiles'
            ? [...records.keys()].map(id => ({ id, ref: profileRef(id) }))
            : [],
        }),
      }),
    }),
    runTransaction: async (run: (tx: any) => Promise<unknown>) => run({
      get: (ref: ReturnType<typeof profileRef>) => ref.get(),
      update: (ref: ReturnType<typeof profileRef>, changes: Record<string, unknown>) => {
        records.set(ref.id, { ...records.get(ref.id), ...changes });
        versions.set(ref.id, ++version);
      },
    }),
  };
}

it('queues all 53 profiles without running matching and deduplicates the same and older passes', async () => {
  const records = new Map(Array.from({ length: 53 }, (_, index) => {
    const id = `test-owner-${index}`;
    return [id, { ...profileRecord, userId: id }];
  }));
  const db = proposalRefreshStore(records);
  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs })).resolves.toEqual({ queued: 53, failed: 0 });
  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs })).resolves.toEqual({ queued: 0, failed: 0 });
  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs - 1 })).resolves.toEqual({ queued: 0, failed: 0 });
  for (const record of records.values()) {
    expect(record).toMatchObject({ proposalRefresh: { attempts: 0, scheduledAt: nowMs, status: 'pending' } });
    expect(record).not.toHaveProperty('currentApplicationProposal');
  }
});

it('does not replace a live worker lease or a terminal result for the same schedule', async () => {
  const live = {
    ...profileRecord,
    proposalRefresh: { scheduledAt: nowMs, attempts: 1, status: 'working', leaseId: 'live', leaseUntil: nowMs + 1 },
  };
  const done = {
    ...profileRecord,
    proposalRefresh: { scheduledAt: nowMs, attempts: 1, status: 'done' },
  };
  const records = new Map([[userId, live], ['done-owner', { ...done, userId: 'done-owner' }]]);
  const db = proposalRefreshStore(records);

  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs, now: () => nowMs })).resolves.toEqual({ queued: 0, failed: 0 });
  await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs + 1, now: () => nowMs })).resolves.toEqual({ queued: 1, failed: 0 });
  expect(records.get(userId)).toMatchObject({ proposalRefresh: {
    scheduledAt: nowMs, attempts: 1, status: 'working', leaseId: 'live', leaseUntil: nowMs + 1,
  } });
  expect(records.get('done-owner')).toMatchObject({ proposalRefresh: {
    scheduledAt: nowMs + 1, attempts: 0, status: 'pending',
  } });
});

it('processes a queued profile, keeps the proposal ID across passes and skips disabled email', async () => {
  const records = new Map<string, Record<string, any>>([[userId, profileRecord]]);
  const db = proposalRefreshStore(records);
  const deliver = vi.fn();
  const fetchIndex = vi.fn(async () => [listing('verified')]);
  const select = vi.fn(async () => ({ scan: null, proposal: { jobId: 'verified', jobUrl: listing('verified').url } }));
  const execute = (scheduledAt: number) => runCandidateApplicationProposal({
    db, userId, scheduledAt, select, fetchIndex, deliver,
  });
  await queueCandidateApplicationProposals({ db, scheduledAt: nowMs });
  await expect(execute(nowMs)).resolves.toEqual({ status: 'done', proposed: true, emailed: false });
  const proposalId = records.get(userId)?.currentApplicationProposal.proposalId;
  await expect(execute(nowMs)).resolves.toMatchObject({ status: 'stale' });
  expect(select).toHaveBeenCalledOnce();
  await queueCandidateApplicationProposals({ db, scheduledAt: nowMs + 1 });
  await expect(execute(nowMs + 1)).resolves.toMatchObject({ status: 'done' });
  expect(records.get(userId)?.currentApplicationProposal.proposalId).toBe(proposalId);
  expect(deliver).not.toHaveBeenCalled();
});

it('bounds retries when a profile fails while another profile completes independently', async () => {
  const other = 'other-test-owner';
  const records = new Map([[userId, profileRecord], [other, { ...profileRecord, userId: other }]]);
  const db = proposalRefreshStore(records);
  const select = vi.fn(async input => {
    if (input.userId === userId) throw new Error('provider_unavailable');
    return { proposal: null, scan: null };
  });
  const execute = (owner: string) => runCandidateApplicationProposal({
    db, userId: owner, scheduledAt: nowMs, select, fetchIndex: async () => [],
  });
  await queueCandidateApplicationProposals({ db, scheduledAt: nowMs });
  await expect(execute(userId)).rejects.toThrow('provider_unavailable');
  await expect(execute(other)).resolves.toEqual({ status: 'done', proposed: false, emailed: false });
  await expect(execute(userId)).rejects.toThrow('provider_unavailable');
  await expect(execute(userId)).resolves.toMatchObject({ status: 'failed' });
  await expect(execute(userId)).resolves.toMatchObject({ status: 'stale' });
  expect(records.get(userId)).toMatchObject({ proposalRefresh: { attempts: 3, status: 'failed' } });
});

it('defers a deadline abort without consuming the final profile attempt', async () => {
  const records = new Map([[userId, {
    ...profileRecord,
    proposalRefresh: { scheduledAt: nowMs, attempts: 2, status: 'pending' },
  }]]);
  const db = proposalRefreshStore(records);
  const deadline = new AbortController();
  const select = vi.fn(async () => {
    deadline.abort();
    deadline.signal.throwIfAborted();
  });

  await expect(runCandidateApplicationProposal({
    db, userId, scheduledAt: nowMs, select, fetchIndex: async () => [], signal: deadline.signal,
    now: () => nowMs,
  })).resolves.toMatchObject({ status: 'deferred' });
  expect(records.get(userId)).toMatchObject({ proposalRefresh: {
    attempts: 2, status: 'deferred', retryAfter: nowMs + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS,
  } });

  await expect(runCandidateApplicationProposal({
    db, userId, scheduledAt: nowMs, select: async () => { throw new Error('provider_unavailable'); },
    fetchIndex: async () => [], signal: new AbortController().signal,
    now: () => nowMs + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS,
  })).resolves.toMatchObject({ status: 'failed' });
  expect(records.get(userId)).toMatchObject({ proposalRefresh: { attempts: 3, status: 'failed' } });
});

it('does not replace an active worker when a new schedule arrives during matching', async () => {
  const records = new Map([[userId, profileRecord]]);
  const db = proposalRefreshStore(records);
  await queueCandidateApplicationProposals({ db, scheduledAt: nowMs });
  const deliver = vi.fn();
  await expect(runCandidateApplicationProposal({
    db, userId, scheduledAt: nowMs, fetchIndex: async () => [], deliver,
    select: async () => {
      await expect(queueCandidateApplicationProposals({ db, scheduledAt: nowMs + 1 })).resolves.toEqual({ queued: 0, failed: 0 });
      return { scan: null, proposal: { jobId: 'stale', jobUrl: listing('stale').url } };
    },
  })).resolves.toMatchObject({ status: 'done', proposed: true });
  expect(records.get(userId)).toMatchObject({ proposalRefresh: { scheduledAt: nowMs, status: 'done' } });
  expect(records.get(userId)?.currentApplicationProposal).toMatchObject({ jobId: 'stale' });
  expect(deliver).not.toHaveBeenCalled();
});


it('resumes after twelve unverified offers and keeps a compatible current offer on later passes', async () => {
  const jobs = Array.from({ length: 13 }, (_, i) => listing(String(i).padStart(2, '0')));
  const evaluate = vi.fn(async ({ job }) => ({
    status: job.id === '12' ? 'compatible' : 'unverified', gaps: [],
  }));
  const input = { db: null, userId, profileRecord, jobs, orders: [], nowMs, evaluate };
  const first = await selectCandidateApplicationProposal(input);
  expect(first.proposal).toBeNull();
  expect(evaluate.mock.calls.map(([{ job }]) => job.id)).toEqual(jobs.slice(0, 12).map(job => job.id));

  evaluate.mockClear();
  const second = await selectCandidateApplicationProposal({
    ...input, profileRecord: { ...profileRecord, applicationProposalScan: first.scan },
  });
  expect(second.proposal?.jobId).toBe('12');
  expect(evaluate.mock.calls.map(([{ job }]) => job.id)).toEqual(['00', '12']);

  evaluate.mockClear();
  const third = await selectCandidateApplicationProposal({
    ...input, profileRecord: { ...profileRecord, applicationProposalScan: second.scan, currentApplicationProposal: second.proposal },
  });
  expect(evaluate.mock.calls[0][0].job.id).toBe('12');
  expect(third.proposal?.jobId).toBe('12');
});

it('saves only completed eligibility checks when the pass reaches its deadline', async () => {
  const controller = new AbortController();
  const jobs = [listing('00'), listing('01'), listing('02')];
  const evaluate = vi.fn(async ({ job }) => {
    if (job.id === '01') {
      controller.abort();
      controller.signal.throwIfAborted();
    }
    return { status: 'unverified', gaps: [] };
  });
  const first = await selectCandidateApplicationProposal({
    db: null, userId, profileRecord, jobs, orders: [], nowMs, evaluate, signal: controller.signal,
  });
  expect(first.proposal).toBeNull();
  expect(first.scan?.cursor).toBe(jobs[0].url);
});


it('restarts the ranking after profile edits and preserves the best verified ranked offer', async () => {
  const jobs = Array.from({ length: 13 }, (_, i) => listing(String(i).padStart(2, '0')));
  const evaluate = vi.fn(async ({ job }) => ({
    status: job.id === '00' || job.id === '12' ? 'compatible' : 'unverified', gaps: [],
  }));
  const input = { db: null, userId, profileRecord, jobs, orders: [], nowMs, evaluate };
  evaluate.mockResolvedValue({ status: 'unverified', gaps: [] });
  const first = await selectCandidateApplicationProposal(input);
  expect(first.scan?.cursor).toBe(jobs[11].url);
  evaluate.mockReset().mockImplementation(async ({ job }) => ({
    status: job.id === '00' || job.id === '12' ? 'compatible' : 'unverified', gaps: [],
  }));
  const updated = await selectCandidateApplicationProposal({
    ...input, profileRecord: {
      ...profileRecord, profile: { ...profileRecord.profile, municipality: 'Lugano' },
      applicationProposalScan: first.scan, currentApplicationProposal: { jobId: jobs[12].id, jobUrl: jobs[12].url },
    },
  });
  expect(updated.scan?.context).not.toBe(first.scan?.context);
  expect(updated.proposal?.jobId).toBe('00');
  expect(evaluate.mock.calls.map(([{ job }]) => job.id)).toEqual(['12', '00']);
});

it('continues past a provider failure without qualifying the unchecked posting', async () => {
  const jobs = [listing('00'), listing('01')];
  const evaluate = vi.fn(async ({ job }) => {
    if (job.id === '00') throw new Error('eligibility_provider_unavailable');
    return { status: 'compatible', gaps: [] };
  });
  const result = await selectCandidateApplicationProposal({ db: null, userId, profileRecord, jobs, orders: [], nowMs, evaluate });
  expect(result.proposal?.jobId).toBe('01');
});
