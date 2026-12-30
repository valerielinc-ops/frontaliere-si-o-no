import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { groupReviewQuestions, questionGroupOf } from '../services/assistedApplicationReviewGroups';
import type { ReviewQuestion } from '../services/assistedApplicationReviewService';
import { reviewQuestionGroup } from '../functions/src/assistedApplicationReviewGroups.js';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { handleAssistedApplicationReview } = await import('../functions/src/assistedApplicationReview.js');
const { mintReviewToken } = await import('../functions/src/assistedApplicationReviewToken.js');
const { candidateAnswerScope } = await import('../functions/src/assistedApplicationAnswerEvidence.js');
const { default: itCore } = await import('../services/locales/it-core');
const { default: enCore } = await import('../services/locales/en-core');
const { default: deCore } = await import('../services/locales/de-core');
const { default: frCore } = await import('../services/locales/fr-core');

const SECRET = 'r'.repeat(40);
const T0 = Date.UTC(2026, 8, 30, 10, 0, 0);
const ORDER = 'order_GRP123';
const BASE = `assisted_applications/${ORDER}`;
const CV_KEY = `assisted-application-uploads/${ORDER}/cv.pdf`;

// Invented questions: a fact only the candidate holds, an answer about this posting, a platform rule, a portable preference.
const QUESTIONS = [
  { id: 'dob', question: 'What is your date of birth?', why: 'Asked by the form', type: 'date', options: [], required: true },
  { id: 'why_us', question: 'Why do you want to work for this clinic?', why: 'Asked by the form', type: 'text', options: [], required: true },
  { id: 'relocate', question: 'Are you willing to relocate?', why: 'Asked by the form', type: 'yes_no', options: [], required: false },
  { id: 'notice', question: 'What is your notice period?', why: 'Asked by the form', type: 'text', options: [], required: false },
];

function setup() {
  const store = createMemoryFirestore({
    [BASE]: { userId: 'synthetic-user', jobId: 'job-groups', jobUrl: 'https://example.test/jobs/groups/', cvStorageKey: CV_KEY, cvUploadedAt: T0,
      paymentStatus: 'paid', submissionStatus: 'in_progress', jobTitle: 'Infermiera', companyName: 'Clinica', locale: 'en',
      applicantName: 'Maria Rossi', applicantEmail: 'maria@example.com' },
    [`${BASE}/automation/flow`]: { state: 'candidate_review', round: 1, deadlineAt: null, answers: {}, feedback: [] },
    'user_cv_profiles/synthetic-user': { userId: 'synthetic-user' },
    [`${BASE}/ai_drafts/current`]: {
      status: 'ready', round: 1, cvKey: CV_KEY, factCheck: { ok: true, unsupported: [] },
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      job: { source: 'job_detail', title: 'Infermiera', applyUrl: 'https://jobs.lever.co/x/1/apply' },
      channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.lever.co/x/1/apply' },
      coverLetter: { subject: 'Candidatura', text: 'Gentili Signori,\n\nTesto.' },
      applicationEmail: { to: '', subject: 'x', body: 'y' }, formAnswers: [], questions: QUESTIONS,
    },
  });
  const deps = { db: store.db, runEffect: async () => ({ ok: true }), getSecret: async () => SECRET, signUrl: async () => 'https://signed.example/letter.pdf', nowMs: T0 };
  const token = mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0 });
  const get = () => handleAssistedApplicationReview({ method: 'GET', query: { t: token } }, deps);
  return { store, deps, token, get };
}

// The commit guard reads the wall clock (`retentionWriteAllowed(…, Date.now())`): an order past its 90 days takes no
// write. The orders here are dated T0, so the clock stands at T0 too, or the suite expires 90 days after it.
beforeEach(() => { vi.useFakeTimers({ now: T0, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('the server decides the group of each question', () => {
  it('puts what only the candidate knows, what is valid for all and what we filled in apart', async () => {
    const { body } = await setup().get();
    const byId = Object.fromEntries(body.questions.map((question: any) => [question.id, question]));
    expect(byId.dob).toMatchObject({ group: 'only_you', savesToProfile: true });
    expect(byId.why_us.group).toBe('only_you');
    expect(byId.relocate).toMatchObject({ group: 'prepared', answeredByPlatform: true });
    expect(byId.notice).toMatchObject({ group: 'all', savesToProfile: true });
    expect(byId.relocate.savesToProfile).toBeUndefined();
    expect(byId.why_us.savesToProfile).toBeUndefined();
  });

  it('sends the same questions as before: none added, none hidden', async () => {
    const { body } = await setup().get();
    expect(body.questions.map((question: any) => question.id)).toEqual(QUESTIONS.map((question) => question.id));
  });

  it('keeps an answer valid for all applications in the profile when the candidate saves (the existing save)', async () => {
    const { store, deps, token, get } = setup();
    const { body } = await get();
    const saved = await handleAssistedApplicationReview({ method: 'POST', body: {
      t: token, action: 'answers', answers: { notice: '2 months', why_us: 'The ward matches my training.' },
      answerQuestionSnapshots: body.answerQuestionSnapshots, answerRevisions: body.answerRevisions,
    } }, deps);
    expect(saved).toMatchObject({ status: 200, body: { ok: true } });
    const profile = store.read('user_cv_profiles/synthetic-user');
    const kept = Object.values<any>(profile.applicationQuestionAnswerEvidence).filter((record) => !record.cleared);
    // Only the answer the grouping calls «valid for all» is kept; the one about this posting leaves no text in the profile.
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ answer: '2 months', scope: 'candidate', sourceKind: 'direct_user', question: { id: 'notice' } });
    expect(JSON.stringify(profile)).not.toContain('The ward matches');
    // The page reads the candidate's answer back as before.
    const again = await get();
    expect(again.body.answers).toMatchObject({ notice: '2 months', why_us: 'The ward matches my training.' });
  });
});

describe('the rule behind the groups', () => {
  it('reviewQuestionGroup: no value is only_you; a value is all when portable, prepared when ours, else only_you', () => {
    expect(reviewQuestionGroup({ value: '' })).toBe('only_you');
    expect(reviewQuestionGroup({ value: '   ', portable: true, byPlatform: true })).toBe('only_you');
    expect(reviewQuestionGroup({ value: '3 months', portable: true })).toBe('all');
    expect(reviewQuestionGroup({ value: 'Yes', byPlatform: true })).toBe('prepared');
    expect(reviewQuestionGroup({ value: 'In my own words' })).toBe('only_you');
    expect(reviewQuestionGroup({ value: false, byPlatform: true })).toBe('prepared');
  });

  it('candidateAnswerScope follows the profile save: candidate for portable facts, null for what belongs to one posting', () => {
    expect(candidateAnswerScope({ id: 'n', question: 'What is your notice period?', type: 'text' }, '3 months', T0)).toBe('candidate');
    expect(candidateAnswerScope({ id: 'p', question: 'Do you hold the PMP certification?', type: 'yes_no' }, 'Yes', T0)).toBe('candidate');
    expect(candidateAnswerScope({ id: 'w', question: 'Why do you want to work for this clinic?', type: 'text' }, 'Because.', T0)).toBeNull();
    expect(candidateAnswerScope(null, 'x', T0)).toBeNull();
    // With no answer yet the rule reads the kind of question: a birth date and a notice period are kept, the rest is not.
    expect(candidateAnswerScope({ id: 'd', question: 'What is your date of birth?', type: 'date' }, undefined, T0)).toBe('candidate');
    expect(candidateAnswerScope({ id: 'n', question: 'What is your notice period?', type: 'text' }, undefined, T0)).toBe('candidate');
    expect(candidateAnswerScope({ id: 'w', question: 'Why do you want to work for this clinic?', type: 'text' }, undefined, T0)).toBeNull();
    expect(candidateAnswerScope({ id: 'r', question: 'Are you willing to relocate?', type: 'yes_no' }, undefined, T0)).not.toBe('candidate');
    expect(candidateAnswerScope({ id: 'x', question: 'a'.repeat(2000), type: 'text' }, 'x', T0)).toBeNull();
  });
});

const question = (extra: Partial<ReviewQuestion>): ReviewQuestion => ({ id: 'q', question: 'Invented question', why: '', type: 'text', options: [], required: false, ...extra });

describe('the candidate\'s own remembered answer', () => {
  it('server: is valid for all applications, whatever else says the platform filled it in; without a value it stays only_you', () => {
    expect(reviewQuestionGroup({ value: 'In my own words', remembered: true })).toBe('all');
    expect(reviewQuestionGroup({ value: 'In my own words', remembered: true, byPlatform: false })).toBe('all');
    expect(reviewQuestionGroup({ value: 'In my own words', byPlatform: true })).toBe('prepared');
    expect(reviewQuestionGroup({ value: '', remembered: true })).toBe('only_you');
  });

  it('page: is in «valid for all» even when the server group is another or missing, and never «prepared»', () => {
    const remembered = { answerFromMemory: { savedAt: 1000 }, suggestedAnswer: 'In my own words' };
    expect(questionGroupOf(question({ ...remembered }))).toBe('all');
    expect(questionGroupOf(question({ ...remembered, group: 'prepared' }))).toBe('all');
    expect(questionGroupOf(question({ ...remembered, group: 'only_you', answeredByPlatform: true }))).toBe('all');
    expect(questionGroupOf(question({ suggestedAnswer: 'In my own words' }))).toBe('prepared');
    expect(groupReviewQuestions([question({ id: 'a', ...remembered }), question({ id: 'b', group: 'prepared', suggestedAnswer: 'x' })])
      .map((entry) => [entry.group, entry.questions.map((item) => item.id)])).toEqual([['all', ['a']], ['prepared', ['b']]]);
  });

  it('the label says «Tua risposta del» in the four languages', () => {
    for (const core of [itCore, enCore, deCore, frCore]) {
      expect(String((core as Record<string, string>)['jobBoard.assisted.review.answerFromMemory'] || '')).toContain('{date}');
    }
  });
});

describe('the page groups what the server sent', () => {
  it('uses the group of the server, and for an older server what the fields say', () => {
    expect(questionGroupOf(question({ group: 'all' }))).toBe('all');
    expect(questionGroupOf(question({ answeredByPlatform: true }))).toBe('prepared');
    expect(questionGroupOf(question({ suggestedAnswer: 'A proposal' }))).toBe('prepared');
    expect(questionGroupOf(question({}))).toBe('only_you');
  });

  it('orders the groups only you, all, prepared; leaves out the empty ones; keeps each order', () => {
    const groups = groupReviewQuestions([
      question({ id: 'a', group: 'prepared' }), question({ id: 'b', group: 'only_you' }),
      question({ id: 'c', group: 'prepared' }), question({ id: 'd', group: 'only_you' }),
    ]);
    expect(groups.map((entry) => [entry.group, entry.questions.map((item) => item.id)])).toEqual([['only_you', ['b', 'd']], ['prepared', ['a', 'c']]]);
    expect(groupReviewQuestions([])).toEqual([]);
  });

  it('never loses a question', () => {
    const all = ['only_you', 'all', 'prepared', undefined].map((group, index) => question({ id: `q${index}`, group: group as any }));
    expect(groupReviewQuestions(all).flatMap((entry) => entry.questions)).toHaveLength(all.length);
  });
});

describe('the group texts exist in the four languages', () => {
  const keys = [
    'groups.onlyYou.title', 'groups.onlyYou.hint', 'groups.all.title', 'groups.all.hint', 'groups.prepared.title',
    'groups.prepared.hint', 'groups.savesToProfile', 'groups.portalTitle', 'groups.previewTitle', 'groups.previewHint',
  ].map((key) => `jobBoard.assisted.review.${key}`);
  for (const [locale, core] of Object.entries({ it: itCore, en: enCore, de: deCore, fr: frCore })) {
    it(`${locale}`, () => {
      for (const key of keys) expect(String((core as Record<string, string>)[key] || '').trim().length, key).toBeGreaterThan(5);
    });
  }
});
