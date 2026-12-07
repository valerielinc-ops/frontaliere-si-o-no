import { describe, expect, it, vi } from 'vitest';
import { candidateApplicationFeedback, declineCandidateApplicationProposal, selectCandidateApplicationProposal } from '../functions/src/candidateApplicationProposals.js';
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
