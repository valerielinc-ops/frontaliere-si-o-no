import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const memory = await import('../functions/src/assistedApplicationAnswerMemory.js');
const { handleAssistedApplicationReview } = await import('../functions/src/assistedApplicationReview.js');
const { mintReviewToken } = await import('../functions/src/assistedApplicationReviewToken.js');
const { deleteCandidateApplicationProfile } = await import('../functions/src/candidateProfileApplicationImport.js');
const { cleanupSavedJobsForDeletedUser } = await import('../functions/src/authAccountCleanup.js');

const {
  answerMemoryEnabled, answerMemoryKey, answerMemoryMode, answerMemoryProposals, updateAnswerMemory,
  purgeAnswerMemoryForOrder, ANSWER_MEMORY_MAX_CHARS, ANSWER_MEMORY_VERSION,
} = memory;

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const question = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'q_free', question: text, type: 'text', source: 'portal', required: false, ...extra,
});
const order = { userId: 'candidate-memory-a', companyName: 'Officina Esempio', location: 'Mendrisio' };

describe('the answer memory switch', () => {
  it('is on only for the word on, and an unreadable Remote Config is off', async () => {
    expect(answerMemoryMode('on')).toBe('on');
    expect(answerMemoryMode(' ON ')).toBe('on');
    for (const value of ['', 'true', '1', 'yes', 'off', undefined, null]) expect(answerMemoryMode(value)).toBe('off');
    expect(await answerMemoryEnabled(async () => 'on')).toBe(true);
    expect(await answerMemoryEnabled(async () => 'off')).toBe(false);
    expect(await answerMemoryEnabled(async () => { throw new Error('rc down'); })).toBe(false);
    expect(await answerMemoryEnabled(undefined as any)).toBe(false);
  });
});

describe('which questions may be remembered', () => {
  const ok = (text: string, locale = 'it', extra: Record<string, unknown> = {}) => answerMemoryKey(question(text, extra), { locale, order });

  it('accepts a general open question and keys it by language', () => {
    const it = ok('Raccontaci qualcosa di te');
    expect(it).toMatch(/^it_question_[a-z0-9]+$/);
    expect(ok('Describe your greatest strengths', 'en')).toMatch(/^en_question_/);
    expect(ok('Beschreiben Sie Ihre Stärken', 'de')).toMatch(/^de_question_/);
    expect(ok('Parlez-nous de vous', 'fr')).toMatch(/^fr_question_/);
    expect(ok('Raccontaci qualcosa di te', 'en')).not.toBe(it);
  });

  it('refuses a question that names the employer, a place or this posting', () => {
    expect(ok('Perché vuoi lavorare con noi?')).toBe('');
    expect(ok('Cosa ti attira di Officina Esempio?')).toBe('');
    expect(ok('Sei disposto a lavorare a Mendrisio?')).toBe('');
    expect(ok('Hai già lavorato a Lugano?')).toBe('');
    expect(ok('Cosa sai di Rossi Trasporti SA?')).toBe('');
    expect(ok('What do you know about Acme Works?', 'en')).toBe('');
    expect(ok('Why do you want this position?', 'en')).toBe('');
    expect(ok('Warum möchten Sie bei uns arbeiten?', 'de')).toBe('');
    expect(ok('Pourquoi voulez-vous ce poste ?', 'fr')).toBe('');
  });

  it('refuses sensitive, factual and posting-specific questions', () => {
    for (const text of ['Hai problemi di salute?', 'Qual è la tua religione?', 'Qual è la tua pretesa salariale?',
      'Hai un permesso di lavoro?', 'Hai precedenti penali?', 'Che esperienza hai con i carrelli elevatori?',
      'Qual è il tuo numero di passaporto?', 'Quando puoi iniziare?']) expect(ok(text), text).toBe('');
  });

  it('refuses anything that is not free text, has options, or is a platform default or consent', () => {
    expect(ok('Raccontaci qualcosa di te', 'it', { type: 'choice', options: ['a', 'b'] })).toBe('');
    expect(ok('Raccontaci qualcosa di te', 'it', { type: 'yes_no' })).toBe('');
    expect(ok('Raccontaci qualcosa di te', 'it', { type: 'number' })).toBe('');
    expect(ok('Raccontaci qualcosa di te', 'it', { source: 'policy_default' })).toBe('');
    expect(ok('Raccontaci qualcosa di te', 'it', { requiresAffirmativeConsent: true })).toBe('');
    expect(ok('Raccontaci qualcosa di te', 'es')).toBe('');
  });

  it('leaves the facts the platform already knows to their own ledger', () => {
    for (const text of ['Qual è il tuo numero di telefono?', 'In quale città abiti?', 'Qual è la tua data di nascita?']) {
      expect(ok(text), text).toBe('');
    }
  });
});

describe('what is kept and what is proposed', () => {
  const asked = [question('Raccontaci qualcosa di te')];
  const save = (answers: Record<string, string>, previous: any = null, nowMs = T0, orderId = 'order-one') => updateAnswerMemory({
    memory: previous, userId: order.userId, orderId, questions: asked, answers, locale: 'it', order, nowMs,
  });

  it('keeps a confirmed answer with its language and date, and proposes it to the same question', () => {
    const saved = save({ q_free: '  Lavoro con metodo e curo i dettagli.  ' })!;
    expect(saved).toMatchObject({ version: ANSWER_MEMORY_VERSION, userId: order.userId });
    const [entry] = Object.values(saved.entries) as any[];
    expect(entry).toEqual({ answer: 'Lavoro con metodo e curo i dettagli.', locale: 'it', savedAt: T0, orderId: 'order-one' });
    const proposals = answerMemoryProposals({ memory: saved, userId: order.userId, questions: [{ ...asked[0], id: 'q_other_id' }],
      locale: 'it', order: { ...order, companyName: 'Altra Ditta' }, nowMs: T0 + 1000 });
    expect(proposals).toEqual({ q_other_id: { answer: 'Lavoro con metodo e curo i dettagli.', savedAt: T0 } });
  });

  it('never proposes in another language, to another candidate, over an answer, or for a reworded question', () => {
    const saved = save({ q_free: 'Lavoro con metodo.' })!;
    const base = { memory: saved, userId: order.userId, questions: asked, locale: 'it', order, nowMs: T0 + 1 };
    expect(Object.keys(answerMemoryProposals(base))).toEqual(['q_free']);
    expect(answerMemoryProposals({ ...base, locale: 'en' })).toEqual({});
    expect(answerMemoryProposals({ ...base, userId: 'candidate-memory-b' })).toEqual({});
    expect(answerMemoryProposals({ ...base, answers: { q_free: 'Già risposto' } })).toEqual({});
    expect(answerMemoryProposals({ ...base, questions: [question('Presentati in due righe')] })).toEqual({});
    expect(answerMemoryProposals({ ...base, questions: [question('Raccontaci qualcosa di te', { type: 'text', context: 'Hai fatto a Lugano?' })] })).toEqual({});
    expect(answerMemoryProposals({ ...base, nowMs: T0 - 1 })).toEqual({});
  });

  it('does not propose an answer the question\'s own rule would refuse', () => {
    const saved = save({ q_free: 'x'.repeat(300) })!;
    const short = { ...asked[0], validation: { pattern: '', minLength: 0, maxLength: 200, min: null, max: null, minDate: '', example: '', message: '' } };
    expect(answerMemoryProposals({ memory: saved, userId: order.userId, questions: [short], locale: 'it', order })).toEqual({});
    expect(Object.keys(answerMemoryProposals({ memory: saved, userId: order.userId, questions: asked, locale: 'it', order }))).toEqual(['q_free']);
  });

  it('keeps at most 600 characters and drops what an emptied, unknown or longer answer replaces', () => {
    expect(save({ q_free: 'x'.repeat(ANSWER_MEMORY_MAX_CHARS + 1) })).toBeNull();
    const kept = save({ q_free: 'x'.repeat(ANSWER_MEMORY_MAX_CHARS) })!;
    expect(Object.values(kept.entries as Record<string, any>)[0].answer).toHaveLength(ANSWER_MEMORY_MAX_CHARS);
    const longer = save({ q_free: 'x'.repeat(ANSWER_MEMORY_MAX_CHARS + 1) }, kept)!;
    expect(longer.entries).toEqual({});
    expect(save({ q_free: '' }, kept)!.entries).toEqual({});
    expect(save({ q_free: 'Non so' }, kept)!.entries).toEqual({});
  });

  it('writes nothing when nothing changes, for an ineligible question, or without a candidate', () => {
    const kept = save({ q_free: 'Lavoro con metodo.' })!;
    expect(save({ q_free: 'Lavoro con metodo.' }, kept, T0)).toBeNull();
    expect(save({ other: 'x' }, kept)).toBeNull();
    expect(updateAnswerMemory({ memory: null, userId: order.userId, orderId: 'o', questions: [question('Perché vuoi lavorare con noi?')],
      answers: { q_free: 'Perché mi piace.' }, locale: 'it', order })).toBeNull();
    expect(updateAnswerMemory({ memory: null, userId: '', orderId: 'o', questions: asked, answers: { q_free: 'Ciao' }, locale: 'it', order })).toBeNull();
  });

  it('never carries another candidate\'s memory over: a foreign document is replaced, not extended', () => {
    const foreign = save({ q_free: 'Risposta di un\'altra persona.' })!;
    const mine = updateAnswerMemory({ memory: { ...foreign, userId: 'candidate-memory-b' }, userId: order.userId, orderId: 'order-two',
      questions: asked, answers: { q_free: 'La mia.' }, locale: 'it', order, nowMs: T0 })!;
    expect(mine.userId).toBe(order.userId);
    expect(Object.values(mine.entries as Record<string, any>).map((entry) => entry.answer)).toEqual(['La mia.']);
  });

  it('keeps only the 30 most recent entries', () => {
    let current: any = null;
    for (let index = 0; index < 33; index += 1) {
      current = updateAnswerMemory({ memory: current, userId: order.userId, orderId: 'o', locale: 'it', order, nowMs: T0 + index,
        questions: [question(`Descrivi il progetto ${String.fromCharCode(97 + index)}${String.fromCharCode(97 + (index % 7))} che ricordi meglio`, { id: `q${index}` })],
        answers: { [`q${index}`]: `Risposta ${index}` } }) || current;
    }
    expect(Object.keys(current.entries)).toHaveLength(30);
    expect(Object.values(current.entries as Record<string, any>).some((entry) => entry.answer === 'Risposta 0')).toBe(false);
    expect(Object.values(current.entries as Record<string, any>).some((entry) => entry.answer === 'Risposta 32')).toBe(true);
  });
});

// ── The review page: saving, proposing, deleting ───────────────────────────────────────────────────────────────
const SECRET = 'm'.repeat(40);
const USER = 'candidate-memory-page';
const ORDER_A = 'order_MEMA1';
const ORDER_B = 'order_MEMB2';
const OPEN = { id: 'about_you', question: 'Raccontaci qualcosa di te', type: 'text', source: 'portal', required: false };

function draftFor(orderId: string, questions: unknown[]) {
  return {
    status: 'ready', round: 1, cvKey: `assisted-application-uploads/${orderId}/cv.pdf`,
    profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
    job: { title: 'Magazziniera', applyUrl: 'https://jobs.lever.co/x/1/apply' },
    channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.lever.co/x/1/apply' },
    coverLetter: { subject: 'Candidatura', text: 'Gentili Signori,\n\nTesto.\n\nCordiali saluti' },
    applicationEmail: { to: '', subject: 'x', body: 'y' }, formAnswers: [], questions,
    coverLetterPdfKey: `assisted-application-uploads/${orderId}/ai-cover-letter-r1-1.pdf`,
  };
}

let store: ReturnType<typeof createMemoryFirestore>;
const seed = (orderId: string, userId: string, questions: unknown[], company = 'Magazzini Esempio') => ({
  [`assisted_applications/${orderId}`]: { userId, jobId: `job-${orderId}`, jobUrl: `https://example.test/jobs/${orderId}/`,
    cvStorageKey: `assisted-application-uploads/${orderId}/cv.pdf`, cvUploadedAt: T0, paymentStatus: 'paid', submissionStatus: 'in_progress',
    jobTitle: 'Magazziniera', companyName: company, locale: 'it' },
  [`assisted_applications/${orderId}/automation/flow`]: { state: 'candidate_review', round: 1, deadlineAt: null, answers: {}, feedback: [] },
  [`assisted_applications/${orderId}/ai_drafts/current`]: draftFor(orderId, questions),
});
const deps = (answerMemory: boolean) => ({ db: store.db, runEffect: vi.fn(async () => ({ ok: true })), getSecret: async () => SECRET,
  signUrl: async () => 'https://signed.example/letter.pdf', nowMs: T0, answerMemory });
const token = (orderId: string) => mintReviewToken({ secret: SECRET, orderId, round: 1, nowMs: T0 });
const open = (orderId: string, answerMemory = true) =>
  handleAssistedApplicationReview({ method: 'GET', query: { t: token(orderId) } }, deps(answerMemory));
const saveAnswer = async (orderId: string, value: string, answerMemory = true) => {
  const { body } = await open(orderId, answerMemory);
  return handleAssistedApplicationReview({ method: 'POST', body: { t: token(orderId), action: 'answers', answers: { [OPEN.id]: value },
    answerQuestionSnapshots: body.answerQuestionSnapshots } }, deps(answerMemory));
};
const memoryOf = () => store.read(`user_cv_profiles/${USER}`)?.freeAnswerMemory;

beforeEach(() => {
  store = createMemoryFirestore({
    ...seed(ORDER_A, USER, [OPEN]),
    ...seed(ORDER_B, USER, [{ ...OPEN, id: 'about_you_again' }], 'Altra Ditta'),
    [`user_cv_profiles/${USER}`]: { userId: USER, status: 'ready', profile: { languages: [] } },
  });
});

describe('the review page and the answer memory', () => {
  it('with the switch off keeps nothing and proposes nothing', async () => {
    expect(await saveAnswer(ORDER_A, 'Lavoro con metodo.', false)).toMatchObject({ status: 200 });
    expect(memoryOf()).toBeUndefined();
    const { body } = await open(ORDER_B, false);
    expect(body.questions[0]).not.toHaveProperty('answerFromMemory');
  });

  it('keeps the saved answer and proposes it, with its origin, on the same question of another application', async () => {
    expect(await saveAnswer(ORDER_A, 'Lavoro con metodo.')).toMatchObject({ status: 200, body: { ok: true } });
    expect(Object.values(memoryOf().entries as Record<string, any>)).toMatchObject([{ answer: 'Lavoro con metodo.', locale: 'it', orderId: ORDER_A, savedAt: T0 }]);
    const { body } = await open(ORDER_B);
    expect(body.questions[0]).toMatchObject({ id: 'about_you_again', suggestedAnswer: 'Lavoro con metodo.', answerFromMemory: { savedAt: T0 } });
    expect(body.answers.about_you_again || '').toBe('');
    // The candidate wrote it: «valid for all», never «filled in by us», and no platform label.
    expect(body.questions[0]).toMatchObject({ group: 'all' });
    expect(body.questions[0]).not.toHaveProperty('answeredByPlatform');
    expect(body.questions[0]).not.toHaveProperty('answerProvenance');
  });

  it('keeps the origin and the group once the remembered answer is saved on the other order', async () => {
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    const { body } = await open(ORDER_B);
    expect(await handleAssistedApplicationReview({ method: 'POST', body: { t: token(ORDER_B), action: 'answers',
      answers: { about_you_again: 'Lavoro con metodo.' }, answerQuestionSnapshots: body.answerQuestionSnapshots } }, deps(true))).toMatchObject({ status: 200 });
    const saved = await open(ORDER_B);
    expect(saved.body.answers.about_you_again).toBe('Lavoro con metodo.');
    expect(saved.body.questions[0]).toMatchObject({ group: 'all', answerFromMemory: { savedAt: T0 } });
    // A changed answer is confirmed again: the memory now holds the new text, and the page still shows it as theirs.
    await handleAssistedApplicationReview({ method: 'POST', body: { t: token(ORDER_B), action: 'answers',
      answers: { about_you_again: 'Una risposta diversa.' }, answerQuestionSnapshots: saved.body.answerQuestionSnapshots } }, deps(true));
    expect(Object.values(memoryOf().entries as Record<string, any>).map((entry) => entry.answer)).toEqual(['Una risposta diversa.']);
    expect((await open(ORDER_B)).body.questions[0]).toMatchObject({ group: 'all', suggestedAnswer: 'Una risposta diversa.' });
  });

  it('with the switch off the page is as before: no group from the memory, no origin', async () => {
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    const { body } = await open(ORDER_B, false);
    expect(body.questions[0]).toMatchObject({ group: 'only_you' });
    expect(body.questions[0]).not.toHaveProperty('answerFromMemory');
  });

  it('never proposes it to another candidate', async () => {
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    store = createMemoryFirestore({
      ...seed(ORDER_B, 'candidate-memory-other', [{ ...OPEN, id: 'about_you_again' }]),
      [`user_cv_profiles/candidate-memory-other`]: { userId: 'candidate-memory-other', status: 'ready', profile: { languages: [] } },
    });
    const { body } = await open(ORDER_B);
    expect(body.questions[0]).not.toHaveProperty('answerFromMemory');
  });

  it('does not touch a deleted profile or recreate a missing one', async () => {
    store = createMemoryFirestore({ ...seed(ORDER_A, USER, [OPEN]) });
    expect(await saveAnswer(ORDER_A, 'Lavoro con metodo.')).toMatchObject({ status: 200 });
    expect(store.read(`user_cv_profiles/${USER}`)).toBeUndefined();
    store = createMemoryFirestore({ ...seed(ORDER_A, USER, [OPEN]), [`user_cv_profiles/${USER}`]: { userId: USER, profileDeletedAt: T0 - 5 } });
    expect(await saveAnswer(ORDER_A, 'Lavoro con metodo.')).toMatchObject({ status: 200 });
    expect(store.read(`user_cv_profiles/${USER}`)).toEqual({ userId: USER, profileDeletedAt: T0 - 5 });
  });

  it('a cleared answer removes what was kept, so the proposal does not come back', async () => {
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    expect(await saveAnswer(ORDER_A, '')).toMatchObject({ status: 200 });
    expect(memoryOf().entries).toEqual({});
    const { body } = await open(ORDER_B);
    expect(body.questions[0]).not.toHaveProperty('answerFromMemory');
  });

  it('is removed with the order\'s retention purge, the profile deletion and the account deletion', async () => {
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    expect(await purgeAnswerMemoryForOrder({ db: store.db, userId: USER, orderId: ORDER_B })).toEqual({ purged: 0 });
    expect(await purgeAnswerMemoryForOrder({ db: store.db, userId: USER, orderId: ORDER_A })).toEqual({ purged: 1 });
    expect(memoryOf().entries).toEqual({});

    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    expect(Object.keys(memoryOf().entries)).toHaveLength(1);
    await deleteCandidateApplicationProfile({ db: store.db, bucket: { deleteFiles: vi.fn(async () => {}) }, userId: USER, nowMs: T0 + 10 });
    expect(store.read(`user_cv_profiles/${USER}`)).toEqual({ userId: USER, profileDeletedAt: T0 + 10 });

    store = createMemoryFirestore({ ...seed(ORDER_A, USER, [OPEN]), [`user_cv_profiles/${USER}`]: { userId: USER, status: 'ready', profile: { languages: [] } } });
    await saveAnswer(ORDER_A, 'Lavoro con metodo.');
    expect(memoryOf()).toBeDefined();
    await cleanupSavedJobsForDeletedUser(USER, store.db);
    expect(store.read(`user_cv_profiles/${USER}`)).toBeUndefined();
  });
});
