import { describe, expect, it, vi } from 'vitest';
import { candidateApplicationFeedback, declineCandidateApplicationProposal, queueCandidateApplicationProposals, runCandidateApplicationProposal,
  selectCandidateApplicationProposal } from '../functions/src/candidateApplicationProposals.js';
import { formatCandidateProposalReasons } from '../functions/src/candidateProposalReasons.js';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';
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
  })).resolves.toBeNull();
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
    const result = await selectCandidateApplicationProposal({
      db: null, userId, profileRecord, jobs, orders: [{ paymentStatus: 'paid', jobId: 'chosen' }],
      nowMs, evaluate,
    });
    expect(result).toMatchObject({ jobId: 'good', company: 'Test employer', verifiedAt: nowMs });
    expect(result?.reasons.length).toBeGreaterThan(0);
    expect(formatCandidateProposalReasons(result?.reasonDetails, 'en').join(' ')).toContain('Skills in your CV');
    expect(formatCandidateProposalReasons(result?.reasonDetails, 'fr').join(' ')).toContain('Compétences dans votre CV');
    expect(evaluate.mock.calls.map(([{ job }]) => job.id)).toEqual(['a-unverified', 'good']);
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
  const fetchIndex = vi.fn(async () => [job]);
  await expect(resolveCandidateProposalCheckout({ db, userId: 'other-user', proposalId, fetchIndex })).resolves.toBeNull();
  await expect(resolveCandidateProposalCheckout({ db, userId, proposalId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', fetchIndex })).resolves.toBeNull();
  expect(fetchIndex).not.toHaveBeenCalled();
  await expect(resolveCandidateProposalCheckout({ db, userId, proposalId, fetchIndex })).resolves.toMatchObject({ id: 'good' });
  fetchIndex.mockResolvedValueOnce([{ ...job, active: false }]);
  await expect(resolveCandidateProposalCheckout({ db, userId, proposalId, fetchIndex })).resolves.toBeNull();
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
  const fetchIndex = vi.fn();
  await expect(resolveCandidateProposalCheckout({ db, userId, proposalId, fetchIndex })).resolves.toBeNull();
  expect(fetchIndex).not.toHaveBeenCalled();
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

it('processes a queued profile, keeps the proposal ID across passes and skips disabled email', async () => {
  const records = new Map<string, Record<string, any>>([[userId, profileRecord]]);
  const db = proposalRefreshStore(records);
  const deliver = vi.fn();
  const fetchIndex = vi.fn(async () => [listing('verified')]);
  const select = vi.fn(async () => ({ jobId: 'verified', jobUrl: listing('verified').url }));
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
    return null;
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

it('discards a result when a newer pass supersedes the request during matching', async () => {
  const records = new Map([[userId, profileRecord]]);
  const db = proposalRefreshStore(records);
  await queueCandidateApplicationProposals({ db, scheduledAt: nowMs });
  const deliver = vi.fn();
  await expect(runCandidateApplicationProposal({
    db, userId, scheduledAt: nowMs, fetchIndex: async () => [], deliver,
    select: async () => {
      await queueCandidateApplicationProposals({ db, scheduledAt: nowMs + 1 });
      return { jobId: 'stale', jobUrl: listing('stale').url };
    },
  })).resolves.toMatchObject({ status: 'stale' });
  expect(records.get(userId)).not.toHaveProperty('currentApplicationProposal');
  expect(deliver).not.toHaveBeenCalled();
});
