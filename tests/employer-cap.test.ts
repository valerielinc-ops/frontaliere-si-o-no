import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import {
  MAX_JOBS_PER_EMPLOYER,
  capJobsPerEmployer,
  createEmployerLedger,
  employerCapKey,
  isSingleEmployerAlert,
} from '../functions/src/lib/employerCap.js';
import { JOB_EMAIL_RANKING_DEFAULTS, rankEmailJobs } from '../functions/src/lib/jobEmailRanking.js';
import { candidateEmployerLedger, selectCandidateApplicationProposal } from '../functions/src/candidateApplicationProposals.js';
import { PROFILE_APPLICATION_IMPORT_VERSION } from '../functions/src/candidateProfileApplicationImport.js';

vi.mock('firebase-admin/firestore', () => {
  class DeleteTransform {}
  return {
    DeleteTransform,
    FieldValue: {
      serverTimestamp: () => '__server_timestamp__',
      increment: (value: number) => ({ __increment: value }),
      delete: () => new DeleteTransform(),
    },
    Timestamp: { now: () => new Date() },
  };
});
vi.mock('../functions/src/newsletterResendWebhookCore.js', () => ({ getAdminDb: vi.fn() }));
vi.mock('../functions/src/applicationConciergeEligibility.js', () => ({
  CONCIERGE_ELIGIBILITY_VERSION: 'test-eligibility-v1',
  CONCIERGE_ELIGIBILITY_UNRESOLVED_STATUS: 'unresolved',
  CONCIERGE_ELIGIBILITY_UNRESOLVED_REASON: 'eligibility_unresolved',
  normalizeConciergeJobRecord: (job: any) => ({
    ...job,
    id: job.id || job.jobId || '',
    url: job.url || job.jobUrl || job.applyUrl || job.canonicalUrl || '',
    title: job.title || job.jobTitle || '',
    company: job.company || job.companyName || '',
    location: job.location || '',
  }),
  preflightExistingCvEligibility: vi.fn(),
  prepareConciergeEligibility: vi.fn(),
}));

const { runApplicationConciergeMatching, conciergeEmployerLedger } =
  await import('../functions/src/applicationConciergeMatching.js');

const job = (slug: string, company: string, relevanceScore: number, extra = {}) => ({
  slug, company, companyKey: `crawler-${company.toLowerCase().replace(/\W+/g, '-')}`, relevanceScore, ...extra,
});

describe('employer key and cap', () => {
  it('uses the displayed employer name, not the crawler key shared by aggregators', () => {
    expect(employerCapKey({ company: 'Café Zürich SA', companyKey: 'ipersonal' }))
      .toBe(employerCapKey({ company: 'cafe  zurich sa', companyKey: 'jobmatchpro' }));
    expect(employerCapKey({ company: 'Alfa AG', companyKey: 'ipersonal' }))
      .not.toBe(employerCapKey({ company: 'Beta AG', companyKey: 'ipersonal' }));
    expect(employerCapKey({ company: '', companyKey: 'some-key' })).toBe('some-key');
    expect(employerCapKey({ companyName: 'Alfa AG' })).toBe('alfa-ag');
    expect(employerCapKey({ company: 'Lidl Svizzera Sagl' })).toBe('lidl');
    expect(employerCapKey({})).toBe('');
  });

  it('drops the overflow instead of moving it to the tail, keeping the order', () => {
    const items = ['a1', 'a2', 'b1', 'a3', 'a4', 'b2'].map((id) => ({ id, company: id[0] }));
    expect(MAX_JOBS_PER_EMPLOYER).toBe(3);
    expect(capJobsPerEmployer(items).map((item) => item.id)).toEqual(['a1', 'a2', 'b1', 'a3', 'b2']);
    expect(capJobsPerEmployer(items, { max: null })).toHaveLength(6);
    // Unknown employers are never grouped together.
    expect(capJobsPerEmployer(Array.from({ length: 5 }, () => ({})))).toHaveLength(5);
  });

  it('recognises an alert created for a single company', () => {
    expect(isSingleEmployerAlert({ specificCompanyKey: 'eoc' })).toBe(true);
    expect(isSingleEmployerAlert({ specificCompanyKey: '  ' })).toBe(false);
    expect(isSingleEmployerAlert({ keywords: ['infermiere'] })).toBe(false);
  });

  it('counts a ledger per employer', () => {
    const ledger = createEmployerLedger();
    for (let index = 0; index < 3; index += 1) ledger.add({ company: 'Alfa AG' });
    expect(ledger.room({ company: 'Alfa AG' })).toBe(false);
    expect(ledger.room({ company: 'Beta AG' })).toBe(true);
    expect(ledger.room({})).toBe(true);
  });
});

describe('rankEmailJobs employer cap', () => {
  const options = { config: JOB_EMAIL_RANKING_DEFAULTS, limit: 10 };

  it('shows only 3 cards when one employer dominates, and does not refill from the tail', () => {
    const pool = Array.from({ length: 8 }, (_, index) => job(`dominant-${index}`, 'Dominante SA', 10 - index));
    const ranked = rankEmailJobs(pool, options);
    expect(ranked.map((entry: any) => entry.slug)).toEqual(['dominant-0', 'dominant-1', 'dominant-2']);
  });

  it('keeps the relevance order with mixed employers and only removes the excess', () => {
    const pool = [
      job('a1', 'Alfa AG', 10), job('a2', 'Alfa AG', 9), job('b1', 'Beta AG', 8), job('a3', 'Alfa AG', 7),
      job('a4', 'Alfa AG', 6), job('c1', 'Gamma AG', 5), job('a5', 'Alfa AG', 4),
    ];
    expect(rankEmailJobs(pool, options).map((entry: any) => entry.slug)).toEqual(['a1', 'a2', 'b1', 'a3', 'c1']);
  });

  it('applies the cap before the limit so other employers fill the cards', () => {
    const pool = [
      ...Array.from({ length: 5 }, (_, index) => job(`a${index}`, 'Alfa AG', 20 - index)),
      job('b1', 'Beta AG', 5), job('c1', 'Gamma AG', 4),
    ];
    expect(rankEmailJobs(pool, { ...options, limit: 5 }).map((entry: any) => entry.slug))
      .toEqual(['a0', 'a1', 'a2', 'b1', 'c1']);
  });

  it('has no cap for an alert created for a single company', () => {
    const pool = Array.from({ length: 6 }, (_, index) => job(`only-${index}`, 'Unica SA', 10 - index));
    expect(rankEmailJobs(pool, { ...options, maxPerEmployer: null })).toHaveLength(6);
  });

  it('does not mutate the pool: excluded jobs stay available for the next email', () => {
    const pool = Array.from({ length: 5 }, (_, index) => job(`a${index}`, 'Alfa AG', 10 - index));
    const shown = rankEmailJobs(pool, options).map((entry: any) => entry.slug);
    const next = rankEmailJobs(pool.filter((entry) => !shown.includes(entry.slug)), options).map((entry: any) => entry.slug);
    expect(next).toEqual(['a3', 'a4']);
  });
});

describe('concierge employer cap', () => {
  const SERVICE_ID = 'service-cap';
  const SERVICE_PATH = `application_concierge_services/${SERVICE_ID}`;
  const CV_KEY = `application-concierge-uploads/${SERVICE_ID}/cv.pdf`;
  const PROFILE = { searchText: 'IT Manager SAP', workPosition: 'IT Manager', skills: ['SAP'] };
  const row = (id: string, status: string, company = 'Esempio AG') => ({
    jobId: id, jobUrl: `https://jobs.example.test/${id}`, companyName: company, jobTitle: 'IT Manager SAP', status,
  });
  const listing = (id: string, company: string) => ({
    id, url: `https://jobs.example.test/${id}`, title: 'IT Manager SAP', company,
  });

  function fixture(statuses: string[]) {
    const docs: Record<string, Record<string, unknown>> = {
      [SERVICE_PATH]: {
        userId: 'candidate-cap', paymentStatus: 'paid', serviceStatus: 'active',
        expiresAt: new Date(Date.now() + 10 * 86400000), cvStorageKey: CV_KEY, maxPositions: 10,
        acceptedPositionsCount: 0, matchingStatus: 'complete',
      },
      'user_cv_profiles/candidate-cap': { status: 'ready', profile: PROFILE },
    };
    statuses.forEach((status, index) => { docs[`${SERVICE_PATH}/proposals/old-${index}`] = row(`old-${index}`, status); });
    return createMemoryFirestore(docs);
  }
  const stubIndex = (jobs: unknown[]) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => jobs })));
  const created = (store: ReturnType<typeof createMemoryFirestore>) => store.list(`${SERVICE_PATH}/proposals/`)
    .filter((path) => !path.includes('/old-')).map((path) => store.read(path)!.jobId);

  afterEach(() => vi.unstubAllGlobals());

  it('counts open and accepted proposals, not declined, expired or retracted ones', () => {
    const ledger = conciergeEmployerLedger(['proposed', 'accepted', 'declined', 'expired', 'retracted']
      .map((status) => row(status, status)));
    expect(ledger.count({ company: 'Esempio AG' })).toBe(2);
    expect(ledger.room({ company: 'Esempio AG' })).toBe(true);
  });

  it('does not create a fourth proposal for the same employer and does not call the AI for it', async () => {
    const store = fixture(['proposed', 'accepted', 'accepted']);
    stubIndex([listing('fourth', 'Esempio AG')]);
    const eligibility = vi.fn(async () => ({ status: 'compatible' }));
    const result = await runApplicationConciergeMatching({ db: store.db, serviceId: SERVICE_ID, eligibility });
    expect(result).toMatchObject({ status: 'complete', proposals: 0 });
    expect(eligibility).not.toHaveBeenCalled();
    expect(created(store)).toEqual([]);
  });

  it('still proposes other employers while one is at the cap', async () => {
    const store = fixture(['proposed', 'accepted', 'accepted']);
    stubIndex([listing('fourth', 'Esempio AG'), listing('other', 'Altra SA')]);
    const eligibility = vi.fn(async () => ({ status: 'compatible' }));
    await runApplicationConciergeMatching({ db: store.db, serviceId: SERVICE_ID, eligibility });
    expect(created(store)).toEqual(['other']);
    expect(eligibility.mock.calls.map(([entry]: any[]) => entry.id)).toEqual(['other']);
  });

  it('frees a place when a proposal was declined', async () => {
    const store = fixture(['proposed', 'declined', 'expired']);
    stubIndex([listing('next', 'Esempio AG')]);
    const eligibility = vi.fn(async () => ({ status: 'compatible' }));
    await runApplicationConciergeMatching({ db: store.db, serviceId: SERVICE_ID, eligibility });
    expect(created(store)).toEqual(['next']);
  });

  it('never goes over the cap inside a single run', async () => {
    const store = fixture(['accepted']);
    stubIndex(['x1', 'x2', 'x3', 'x4'].map((id) => listing(id, 'Esempio AG')));
    const eligibility = vi.fn(async () => ({ status: 'compatible' }));
    await runApplicationConciergeMatching({ db: store.db, serviceId: SERVICE_ID, eligibility });
    expect(created(store)).toHaveLength(2);
  });
});

describe('candidate proposals employer cap', () => {
  const userId = 'cap-owner';
  const nowMs = Date.now();
  const profileRecord = {
    userId,
    status: 'ready',
    applicationImportAuthorization: { version: PROFILE_APPLICATION_IMPORT_VERSION, confirmedAt: nowMs },
    profile: {
      headline: 'Software Engineer', workPosition: 'Software Engineer',
      skills: ['TypeScript', 'React', 'JavaScript'],
      experienceSummary: ['Software engineering with React and JavaScript'],
    },
  };
  const listing = (id: string, company: string) => ({
    id, url: `https://jobs.example/${id}/`, title: 'Software Engineer TypeScript React', company,
    description: 'Software engineering with TypeScript, JavaScript, React and frontend development',
  });
  const paid = (jobId: string, companyName: string, paidAt = nowMs - 86_400_000) =>
    ({ paymentStatus: 'paid', jobId, companyName, paidAt });

  it('counts accepted, emailed and current proposals of the last 30 days once per listing', () => {
    const record = {
      ...profileRecord,
      currentApplicationProposal: { proposalId: 'p-current', jobId: 'j1', company: 'Alfa AG', verifiedAt: nowMs },
      emailedApplicationProposals: {
        'p-current': { proposalId: 'p-current', jobId: 'j1', company: 'Alfa AG', verifiedAt: nowMs },
        'p-old': { proposalId: 'p-old', jobId: 'j-old', company: 'Alfa AG', verifiedAt: nowMs - 40 * 86_400_000 },
        'p-declined': { proposalId: 'p-declined', jobId: 'j-declined', company: 'Alfa AG', verifiedAt: nowMs },
      },
      declinedApplicationProposals: { 'p-declined': { status: 'declined' } },
    };
    const { ledger } = candidateEmployerLedger(record, [paid('j2', 'Alfa AG'), paid('j1', 'Alfa AG'),
      paid('j-old-order', 'Alfa AG', nowMs - 40 * 86_400_000)], nowMs);
    expect(ledger.count({ company: 'Alfa AG' })).toBe(2);
  });

  it('counts an application paid at sending: a registered card (authorized) takes a place, from its authorization', () => {
    const onSubmission = (jobId: string, companyName: string, extra: Record<string, unknown> = {}) =>
      ({ paymentStatus: 'authorized', paymentOption: 'on_submission', jobId, companyName, authorizedAt: nowMs - 86_400_000, ...extra });
    const { ledger, countedJobs } = candidateEmployerLedger(profileRecord, [
      onSubmission('s1', 'Alfa AG'),
      // No paidAt yet and no authorizedAt on an older record: the creation time counts.
      onSubmission('s2', 'Alfa AG', { authorizedAt: undefined, createdAt: nowMs - 2 * 86_400_000 }),
      // Authorized long ago: outside the 30 days.
      onSubmission('s-old', 'Alfa AG', { authorizedAt: nowMs - 40 * 86_400_000 }),
      // A failed charge after sending still occupies the place; before sending it does not.
      onSubmission('s3', 'Beta SA', { paymentStatus: 'charge_failed', submissionStatus: 'submitted' }),
      onSubmission('s4', 'Gamma SA', { paymentStatus: 'charge_failed', submissionStatus: 'in_progress' }),
      // `authorized` without the on_submission option is never trusted.
      { paymentStatus: 'authorized', jobId: 's5', companyName: 'Delta SA', authorizedAt: nowMs },
    ], nowMs);
    expect(ledger.count({ company: 'Alfa AG' })).toBe(2);
    expect(ledger.count({ company: 'Beta SA' })).toBe(1);
    expect(ledger.count({ company: 'Gamma SA' })).toBe(0);
    expect(ledger.count({ company: 'Delta SA' })).toBe(0);
    expect([...countedJobs].sort()).toEqual(['s1', 's2', 's3']);
  });

  it('does not propose, nor check, an employer that already has 3 places', async () => {
    const evaluate = vi.fn(async () => ({ status: 'compatible', gaps: [] }));
    const { proposal } = await selectCandidateApplicationProposal({
      db: null, userId, profileRecord, nowMs, evaluate,
      orders: ['o1', 'o2', 'o3'].map((id) => paid(id, 'Alfa AG')),
      jobs: [listing('fourth', 'Alfa AG'), listing('other', 'Beta SA')],
      readCv: async () => profileRecord.profile,
    });
    expect(proposal?.jobId).toBe('other');
    expect(evaluate.mock.calls.map(([input]: any[]) => input.job.id)).toEqual(['other']);
  });

  it('keeps the current proposal eligible even when it is one of the 3', async () => {
    const evaluate = vi.fn(async () => ({ status: 'compatible', gaps: [] }));
    const current = { proposalId: 'p1', jobId: 'cur', company: 'Alfa AG', verifiedAt: nowMs };
    const { proposal } = await selectCandidateApplicationProposal({
      db: null, userId, nowMs, evaluate,
      profileRecord: { ...profileRecord, currentApplicationProposal: current },
      orders: [paid('o1', 'Alfa AG'), paid('o2', 'Alfa AG')],
      jobs: [listing('cur', 'Alfa AG')],
      readCv: async () => profileRecord.profile,
    });
    expect(proposal?.jobId).toBe('cur');
  });
});
