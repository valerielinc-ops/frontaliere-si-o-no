import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { handleAssistedApplicationReview } = await import('../functions/src/assistedApplicationReview.js');
const { mintReviewToken: mintToken } = await import('../functions/src/assistedApplicationReviewToken.js');
const { handleAutomationAdminAction, loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js') as any;
const { runAutomationEffect } = await import('../functions/src/assistedApplicationAutomationEffects.js');
const { asksForTechnicalHelp } = await import('../functions/src/assistedApplicationAutomationEmails.js');
const { keptAnswerEntries, MAX_KEPT_ANSWER_CHARS, nextKeptAnswers } = await import('../functions/src/assistedApplicationKeptAnswers.js');
const { answerMaxLength, MAX_ANSWER_CHARS, validateAnswer } = await import('../functions/src/lib/answerRules.js');
const mintReviewToken = mintToken as unknown as (input: Record<string, unknown>) => string;

const SECRET = 'k'.repeat(40);
const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
const ORDER = 'order_KEPT42';
const BASE = `assisted_applications/${ORDER}`;
const FLOW = `${BASE}/automation/flow`;
const DRAFT = `${BASE}/ai_drafts/current`;

const years = { id: 'years', question: 'Anni di esperienza?', type: 'number', required: true,
  validation: { pattern: '', minLength: 0, maxLength: 500, min: 0, max: 60, minDate: '', example: '6', message: '' } };
const motive = { id: 'motive', question: 'Perché questo ruolo?', type: 'text', required: false };
const notice = { id: 'notice_period', question: 'Periodo di preavviso?', type: 'text', required: true };

let store: ReturnType<typeof createMemoryFirestore>;
const effects: any[] = [];
const runEffect = vi.fn(async (context: any) => { effects.push(context.effect); return { ok: true }; });
const deps = () => ({ db: store.db, runEffect, getSecret: async () => SECRET, signUrl: async () => 'https://signed.example/x.pdf', nowMs: T0 });
const token = () => mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0 });
const load = async () => (await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body;
const post = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  handleAssistedApplicationReview({ method: 'POST', body: { t: token(), ...body } }, { ...deps(), ...extra });
const save = (shown: any, answers: Record<string, string>, extra: Record<string, unknown> = {}) => post({ action: 'answers',
  answers: { ...shown.answers, ...answers }, answerQuestionSnapshots: shown.answerQuestionSnapshots, answerRevisions: shown.answerRevisions,
  answersWritten: Object.keys(answers), keptAnswersShown: (shown.keptAnswers || []).map((item: any) => item.id) }, extra);
const setQuestions = (questions: any[]) => store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current')
  .set({ questions }, { merge: true });

beforeEach(() => { vi.useFakeTimers({ now: T0, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  effects.length = 0;
  store = createMemoryFirestore({
    [BASE]: { userId: 'candidate-kept-test', jobId: 'job-kept-test', jobUrl: 'https://jobs.example.test/42',
      cvStorageKey: `assisted-application-uploads/${ORDER}/cv.pdf`, cvUploadedAt: T0, paymentStatus: 'paid', submissionStatus: 'in_progress',
      jobTitle: 'Product Owner', companyName: 'Example AG', locale: 'it', applicantName: 'Alex Esempio', applicantEmail: 'alex@example.test' },
    [FLOW]: { state: 'candidate_review', round: 1, deadlineAt: null, answers: {}, feedback: [], updatedAt: T0 - 60_000 },
    [DRAFT]: { status: 'ready', round: 1, cvKey: `assisted-application-uploads/${ORDER}/cv.pdf`,
      profile: { fullName: 'Alex Esempio', email: 'alex@example.test', location: 'Como', languages: [] },
      job: { source: 'job_detail', title: 'Product Owner', applyUrl: 'https://jobs.example.test/apply' },
      channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.example.test/apply' },
      coverLetter: { subject: 'Candidatura', text: 'Gentili Signori,\n\nTesto.\n\nCordiali saluti' },
      applicationEmail: { to: '', subject: 'x', body: 'y' }, formAnswers: [], questions: [years, motive, notice],
      coverLetterPdfKey: `assisted-application-uploads/${ORDER}/letter.pdf` },
  });
});

describe('answers the save could not take', () => {
  it('refuses an answer over the limit and keeps every word, instead of cutting it at 500 characters', async () => {
    const shown = await load();
    const long = `Inizio ${'parola '.repeat(120)}fine`;
    const refused = await save(shown, { motive: long, years: '6' });
    expect(refused).toMatchObject({ status: 400, body: { error: 'invalid_answers', fields: { motive: expect.stringContaining('troppo lunga') } } });
    expect([...refused.body.kept].sort()).toEqual(['motive', 'years']);
    // Nothing counts as answered, no transition ran: the hold is what it was.
    expect(store.read(FLOW).answers).toEqual({});
    expect(effects).toEqual([]);
    const again = await load();
    expect(again.keptAnswers).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'motive', text: long, matched: true, message: expect.stringContaining('troppo lunga') }),
      expect.objectContaining({ id: 'years', text: '6', matched: true, message: '' }),
    ]));
    expect(again.answers.motive).toBe('');
  });

  it('keeps what an AI check refuses, then forgets it once the answer is saved', async () => {
    const shown = await load();
    const refused = await save(shown, { notice_period: 'da vedere' }, { checkAnswers: async () => ({ ok: false, fields: { notice_period: 'Indica un periodo.' } }) });
    expect(refused).toMatchObject({ status: 400, body: { kept: ['notice_period'] } });
    const again = await load();
    expect(again.keptAnswers).toEqual([{ id: 'notice_period', text: 'da vedere', question: 'Periodo di preavviso?', message: 'Indica un periodo.', matched: true }]);
    expect(await save(again, { notice_period: '3 mesi', years: '6' })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await load()).keptAnswers).toEqual([]);
    expect(store.read(FLOW).keptAnswers).toEqual({});
  });

  it('a save that never showed a kept text does not delete it', async () => {
    const before = await load();
    await save(before, { motive: 'x '.repeat(400) });
    // Another tab, opened earlier, saves a different question.
    expect(await save(before, { notice_period: '3 mesi' })).toMatchObject({ status: 200 });
    expect((await load()).keptAnswers.map((item: any) => item.id)).toEqual(['motive']);
  });

  it('keeps and reports the answer to a question that is no longer asked', async () => {
    const shown = await load();
    await setQuestions([years, notice]);
    const saved = await save(shown, { motive: 'Mi interessa il prodotto', years: '6', notice_period: '3 mesi' });
    expect(saved).toMatchObject({ status: 200, body: { ok: true, unmatched: ['motive'] } });
    expect(store.read(FLOW).answers).toMatchObject({ years: '6', notice_period: '3 mesi' });
    expect((await load()).keptAnswers).toEqual([expect.objectContaining({ id: 'motive', text: 'Mi interessa il prodotto', matched: false })]);
  });

  it('shows them to the owner and never to the runner', async () => {
    const shown = await load();
    await save(shown, { motive: 'x'.repeat(600) });
    const { loadRunnerAnswerContext } = await import('../functions/src/assistedApplicationAnswerEvidence.js') as any;
    const runner = await loadRunnerAnswerContext({ db: store.db, orderId: ORDER, order: store.read(BASE), flow: store.read(FLOW), draft: store.read(DRAFT), nowMs: T0 });
    expect(runner.flow.answers?.motive ?? '').toBe('');
  });

  it('takes no id that could reach a prototype, and never pushes out a text already kept', () => {
    const raw = JSON.parse('{"__proto__":"a","constructor":"b","ok_id":"testo"}');
    const entries = keptAnswerEntries({ raw, visible: [], round: 1, nowMs: T0 });
    expect(Object.keys(entries).sort()).toEqual(['constructor', 'ok_id']);
    expect(Object.getPrototypeOf(entries)).toBe(Object.prototype);
    expect(keptAnswerEntries({ raw: { a: 'x'.repeat(MAX_KEPT_ANSWER_CHARS + 1) }, round: 1, nowMs: T0 })).toEqual({});
    const full = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`q${index}`, { text: 't', at: index, round: 1 }]));
    const { map, kept } = nextKeptAnswers(full, { add: { later: { text: 'nuovo', at: 999, round: 1 } } as any });
    expect(kept).toEqual([]);
    expect(Object.keys(map)).toHaveLength(80);
  });
});

describe('the limit the page and the server share', () => {
  it('counts against the same number, and never refuses an option the portal wrote', () => {
    expect(answerMaxLength({})).toBe(MAX_ANSWER_CHARS);
    expect(answerMaxLength({ validation: { maxLength: 120 } })).toBe(120);
    expect(validateAnswer('x'.repeat(MAX_ANSWER_CHARS), { type: 'text' })).toEqual({ ok: true });
    expect(validateAnswer('x'.repeat(MAX_ANSWER_CHARS + 1), { type: 'text' })).toMatchObject({ ok: false, reason: 'too_long' });
    const declaration = `Dichiaro che ${'quanto indicato è vero '.repeat(40)}`.trim();
    expect(validateAnswer(declaration, { type: 'choice', options: [declaration, 'No'], validation: { maxLength: 500 } })).toEqual({ ok: true });
  });
});

describe('the text of a rejection', () => {
  it('is refused with its limit when too long, never cut', async () => {
    expect((await load()).feedbackMaxChars).toBe(5000);
    const refused = await post({ action: 'reject', feedback: 'x'.repeat(5001) });
    expect(refused).toMatchObject({ status: 400, body: { error: 'feedback_too_long', maxChars: 5000 } });
    expect(store.read(FLOW).state).toBe('candidate_review');
    const long = `Inizio ${'y'.repeat(4900)} fine`;
    expect(await post({ action: 'reject', feedback: long })).toMatchObject({ status: 200, body: { state: 'regenerating' } });
    expect(store.read(FLOW).feedback[0].text).toBe(long);
  });

  it('reaches the owner with the candidate’s own words, besides the new draft', async () => {
    const words = 'Non riesco ad allegare il diploma,\nil pulsante non risponde <b>';
    await post({ action: 'reject', feedback: words });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'candidate_feedback' },
      { type: 'email', kind: 'owner_candidate_feedback', feedbackRound: 1 }]);
    // The words are in the e-mail, never in the effect (an effect may be logged).
    expect(JSON.stringify(effects)).not.toContain('diploma');
    const sent: any[] = [];
    const sendNotification = vi.fn(async (input: any) => { sent.push({ key: input.key, audience: input.audience, email: input.build(store.read(BASE)) }); return { ok: true }; });
    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: effects[1], flow: store.read(FLOW), nowMs: T0 } as any, { sendNotification } as any);
    expect(sent[0]).toMatchObject({ key: 'auto_owner_candidate_feedback_r1', audience: 'owner' });
    expect(sent[0].email.subject).toContain('Il candidato chiede aiuto');
    expect(sent[0].email.text).toContain(words);
    expect(sent[0].email.html).toContain('non risponde &lt;b&gt;');
    expect(sent[0].email.html).toContain('mailto:');
  });

  it.each([
    ['Non riesco ad allegare il file', true], ['la pagina non funziona', true], ['ho bisogno di aiuto', true],
    ['I can’t upload my certificate', true], ['Der Anhang lässt sich nicht hochladen', true], ['Je n’arrive pas à joindre le fichier', true],
    ['Più breve e meno formale', false], ['Togli l’incarico del 2019 dalla lettera', false], ['Bitte kürzer und weniger förmlich', false],
    ['Plus court, s’il vous plaît', false],
  ])('heads «%s» as a request for help: %s', (text, expected) => {
    expect(asksForTechnicalHelp(text)).toBe(expected);
  });
});

describe('the owner’s side', () => {
  it('keeps a text of the candidate when the owner saves the other answers, and forgets it once its own changes', async () => {
    expect(await save(await load(), { motive: 'Mi piace.', years: '6', notice_period: '3 mesi' })).toMatchObject({ status: 200 });
    await save(await load(), { motive: 'x'.repeat(600) });
    const ownerSaves = async (typed: Record<string, string>) => {
      const view = await loadAutomationForAdmin(store.db, ORDER);
      // The panel sends the answer of every question it shows, as it came, with what was typed.
      const shown = Object.fromEntries(view.draft.questions.map((question: any) => [question.id, view.flow.answers[question.id]]));
      await handleAutomationAdminAction(store.db, { orderId: ORDER, action: 'automationSetAnswers', answers: { ...shown, ...typed },
        answerQuestionSnapshots: view.draft.questionSnapshots }, 'owner@example.test', { nowMs: T0, runEffect });
      return Object.keys(store.read(FLOW).keptAnswers);
    };
    expect(await ownerSaves({ years: '7' })).toEqual(['motive']);
    expect(store.read(FLOW).answers).toMatchObject({ motive: 'Mi piace.', years: '7' });
    expect(await ownerSaves({ motive: 'Il motivo, in breve.' })).toEqual([]);
  });

  it('lists what the candidate could not save, and refuses an answer over the limit instead of cutting it', async () => {
    const shown = await load();
    await save(shown, { motive: 'x'.repeat(600) });
    const view = await loadAutomationForAdmin(store.db, ORDER);
    expect(view.flow.keptAnswers).toEqual([expect.objectContaining({ id: 'motive', reason: 'invalid', text: 'x'.repeat(600), round: 1 })]);
    await expect(handleAutomationAdminAction(store.db, { orderId: ORDER, action: 'automationSetAnswers', answers: { motive: 'y'.repeat(501) } }, 'owner@example.test', { nowMs: T0 }))
      .rejects.toMatchObject({ code: 'answer_too_long', status: 400 });
  });
});
