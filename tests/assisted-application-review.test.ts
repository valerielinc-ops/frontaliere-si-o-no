import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { JPEG_2X2 } from './helpers/pdfImages';
import { candidateAnswerHistoryState, ORDER_QUESTION_ANSWER_EVIDENCE_VERSION } from '../functions/src/assistedApplicationCandidateEdits.js';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { handleAssistedApplicationReview, minDateFor, sendReviewResponse } = await import('../functions/src/assistedApplicationReview.js');
const { permitOptions } = await import('../functions/src/lib/permitStatus.js');
const { letterText, parseLetterText } = await import('../functions/src/assistedApplicationAiDraftCore.js');
const { mintReviewToken } = await import('../functions/src/assistedApplicationReviewToken.js');
const { CANDIDATE_REVIEW_MS } = await import('../functions/src/assistedApplicationFlow.js');
const { MAX_FIT_GAPS, fitNoticeOf, fitNoticeWording } = await import('../functions/src/assistedApplicationFitNotice.js');
const { default: itCore } = await import('../services/locales/it-core');
const { default: enCore } = await import('../services/locales/en-core');
const { default: deCore } = await import('../services/locales/de-core');
const { default: frCore } = await import('../services/locales/fr-core');
const { sanitizeTailoredCv } = await import('../functions/src/assistedApplicationTailoredCv.js');
const { DOCX_CONTENT_TYPE, paragraphInventory } = await import('../functions/src/assistedApplicationDocxInPlace.js');
const { entryData, readZip } = await import('../functions/src/lib/zipArchive.js');
const { formatLetterDate } = await import('../functions/src/assistedApplicationAiPrompts.js');
const { localizedQuestionWarning } = await import('../services/assistedApplicationQuestionLocalization');
const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
const { runAutomationAdminAction } = await import('../services/assistedApplicationAdminService');
const { saveAnswersWithCv } = await import('../functions/src/assistedApplicationCvCommit.js');
const { answerConfirmationSnapshotsFor } = await import('../functions/src/assistedApplicationAnswerEvidence.js');

const SECRET = 'r'.repeat(40);
const T0 = Date.UTC(2026, 8, 30, 10, 0, 0);
const ORDER = 'order_REV123';
const BASE = `assisted_applications/${ORDER}`;

function draft(extra: Record<string, any> = {}) {
  return {
    status: 'ready',
    round: 1,
    cvKey: `assisted-application-uploads/${ORDER}/review-cv.pdf`,
    verdict: 'weak',
    summaryIt: 'Profilo debole: manca il tedesco.',
    checksIt: ['Chiedere il diploma'],
    factCheck: { ok: false, unsupported: [{ kind: 'number', token: '7' }] },
    profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
    job: { source: 'job_detail', title: 'Infermiera', applyUrl: 'https://jobs.lever.co/x/1/apply' },
    channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.lever.co/x/1/apply' },
    portalContract: {
      version: 1,
      phase: 'review',
      channel: 'lever',
      status: 'ready',
      postingMatch: 'match',
      observedAt: T0,
      background: { status: 'observed', readOnly: true, requestCount: 11, mutatingRequestCount: 0 },
      submit: { capability: 'native_form', status: 'ready' },
    },
    coverLetter: { subject: 'Candidatura', text: 'Gentili Signori,\n\nTesto.\n\nCordiali saluti' },
    applicationEmail: { to: '', subject: 'x', body: 'y' },
    formAnswers: [{ key: 'motivationShort', label: 'Motivazione', value: 'Mi motiva il reparto.' }],
    questions: [{ id: 'work_permit', question: 'Hai un permesso?', why: 'Richiesto', type: 'choice', options: ['G', 'B'], required: true }],
    coverLetterPdfKey: `assisted-application-uploads/${ORDER}/ai-cover-letter-r1-1.pdf`,
    ...extra,
  };
}

let store: ReturnType<typeof createMemoryFirestore>;
const effects: any[] = [];
const runEffect = vi.fn(async (context: any) => { effects.push(context.effect); return { ok: true }; });
const deps = () => ({ db: store.db, runEffect, getSecret: async () => SECRET, signUrl: async () => 'https://signed.example/letter.pdf', nowMs: T0 });
const token = (round = 1) => mintReviewToken({ secret: SECRET, orderId: ORDER, round, nowMs: T0 });
const currentAnswerSnapshots = async () => {
  const result = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
  return result.body.answerQuestionSnapshots || {};
};
const postAnswers = async (answers: Record<string, string>, extra: Record<string, any> = {}, snapshots?: Record<string, string>) =>
  handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'answers', answers,
    answerQuestionSnapshots: snapshots || await currentAnswerSnapshots() } }, { ...deps(), ...extra });

// The commit guard reads the wall clock (`retentionWriteAllowed(…, Date.now())`): an order past its 90 days takes no
// write. The orders here are dated T0, so the clock stands at T0 too, or the suite expires 90 days after it.
beforeEach(() => { vi.useFakeTimers({ now: T0, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  effects.length = 0;
  store = createMemoryFirestore({
    [BASE]: { userId: 'candidate-review-test', jobId: 'job-review-test', jobUrl: 'https://example.test/jobs/review/',
      cvStorageKey: `assisted-application-uploads/${ORDER}/review-cv.pdf`, cvUploadedAt: T0,
      paymentStatus: 'paid', submissionStatus: 'in_progress', jobTitle: 'Infermiera', companyName: 'Clinica', locale: 'it', applicantName: 'Maria Rossi', applicantEmail: 'candidate@example.test' },
    [`${BASE}/automation/flow`]: { state: 'candidate_review', round: 1, deadlineAt: null, answers: {}, feedback: [] },
    [`${BASE}/ai_drafts/current`]: draft(),
  });
});

describe('candidate review API', () => {
  it('shows the texts and the questions, never the operator analysis', async () => {
    const { status, body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      stale: false,
      state: 'candidate_review',
      ready: true,
      coverLetterUrl: 'https://signed.example/letter.pdf',
      questions: [{ id: 'work_permit', required: true }],
      can: { approve: false, reject: true, answer: true, confirmSubmitted: false },
    });
    expect(body).not.toHaveProperty('portalContract');
    const serialized = JSON.stringify(body);
    for (const secret of ['verdict', 'summaryIt', 'checksIt', 'factCheck', 'Profilo debole', 'Chiedere il diploma']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('requires a withdrawal reason and cancels a one-off application transactionally', async () => {
    const missingReason = await handleAssistedApplicationReview({
      method: 'POST', body: { t: token(), action: 'withdraw' },
    }, deps());
    expect(missingReason).toMatchObject({ status: 400, body: { ok: false, error: 'withdrawal_reason_required' } });
    expect(store.read(BASE)).not.toHaveProperty('withdrawnAt');

    const cancelled = await handleAssistedApplicationReview({
      method: 'POST',
      body: { t: token(), action: 'withdraw', withdrawalReason: 'La posizione non mi interessa più' },
    }, deps());
    expect(cancelled).toMatchObject({ status: 200, body: { ok: true, state: 'withdrawn', slotReleased: false } });
    expect(store.read(BASE)).toMatchObject({
      submissionStatus: 'withdrawn', automationState: 'withdrawn', withdrawalReason: 'La posizione non mi interessa più',
    });
    expect(store.read(`${BASE}/automation/flow`).state).toBe('withdrawn');

    // A retried browser request is idempotent and does not need to resend the reason.
    await expect(handleAssistedApplicationReview({
      method: 'POST', body: { t: token(), action: 'withdraw' },
    }, deps())).resolves.toMatchObject({ status: 200, body: { state: 'withdrawn', slotReleased: false } });
  });

  it('preserves the native ATS question and marks failed translation for the candidate page', async () => {
    const applicationQuestion = 'Welche Region ist dein Herkunftskanton?';
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      questions: [{
        id: 'origin_region', question: applicationQuestion, applicationQuestion,
        applicationQuestionLocale: 'de', localizationStatus: 'fallback',
        why: 'Il portale richiede questa informazione.', type: 'text', options: [], required: true,
      }],
    }));
    const { status, body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(status).toBe(200);
    expect(body.questions).toMatchObject([{
      id: 'origin_region', localizationStatus: 'fallback',
      applicationQuestion, applicationQuestionLocale: 'de',
    }]);
  });

  it('shows and confirms answers in the owned concierge service locale for legacy orders', async () => {
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    const legacyOrder = store.read(BASE);
    await orderRef.set({ ...legacyOrder, locale: null, parentServiceId: 'legacy-service' });
    await store.db.collection('application_concierge_services').doc('legacy-service').set({
      userId: legacyOrder.userId, locale: 'de',
    });
    const question = { id: 'origin_region', question: 'Welche Region ist dein Herkunftskanton?', type: 'text', required: true };
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ formOverrides: { workPermit: 'G' } }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] }, questions: [question],
    }));

    const shown = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(shown.status).toBe(200);
    expect(shown.body.locale).toBe('de');
    expect(shown.body.answerQuestionSnapshots).toHaveProperty('origin_region');
    expect(shown.body.formAnswers.find((field: any) => field.key === 'workPermit')?.value).toBe(permitOptions('de')[4]);

    const saved = await postAnswers({ origin_region: 'Ticino' }, {}, shown.body.answerQuestionSnapshots);
    expect(saved).toMatchObject({ status: 200, body: { ok: true } });
    expect(store.read(`${BASE}/automation/flow`).answers).toMatchObject({ origin_region: 'Ticino' });
  });

  it('keeps the native ATS question visible as source evidence when candidate copy is translated', async () => {
    const applicationQuestion = 'Welche Region ist dein Herkunftskanton?';
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      questions: [{
        id: 'origin_region', question: 'Qual è la tua regione di origine?', applicationQuestion,
        applicationQuestionLocale: 'de', localizationStatus: 'translated',
        why: 'Indica la regione.', type: 'text', options: [], required: true, source: 'portal',
      }],
    }));
    const { status, body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(status).toBe(200);
    expect(body.questions).toMatchObject([{
      id: 'origin_region', question: 'Qual è la tua regione di origine?',
      applicationQuestion, applicationQuestionLocale: 'de',
    }]);
  });

  it('uses the candidate communication locale for the untranslated-question warning', () => {
    expect(localizedQuestionWarning('it-CH', 'de')).toMatchObject({
      message: expect.stringContaining('(DE)'), originalTextLabel: 'Testo originale del portale',
    });
    expect(localizedQuestionWarning('de', null)).toMatchObject({
      message: expect.stringContaining('Sprache nicht verifiziert'), originalTextLabel: 'Originaltext des Portals',
    });
    expect(localizedQuestionWarning('fr', null)).toMatchObject({
      message: expect.stringContaining('langue non vérifiée'), originalTextLabel: 'Texte original du portail',
    });
    expect(localizedQuestionWarning('en', null)).toMatchObject({
      message: expect.stringContaining('language not verified'), originalTextLabel: 'Portal original text',
    });
  });

  it('omits a stale required language question when the complete CV language list proves absence', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [
        { language: 'English', level: 'C1' },
        { language: 'Italian', level: 'C2' },
        { language: 'French', level: 'B2' },
        { language: 'Spanish', level: 'C1' },
      ] },
      factSources: { text: 'Languages\nEnglish C1\nItalian C2\nFrench B2\nSpanish C1' },
      questions: [{
        id: 'german_level',
        question: 'Do you speak German? If so, how would you describe your proficiency level?',
        required: true,
        type: 'text',
      }],
    }));
    const { body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(body.questions).toEqual([]);
    expect(body.can.approve).toBe(true);
  });

  it('shows an equivalent question once and carries its existing answer across changed ids', async () => {
    const first = {
      id: 'german_level', question: 'Qual è il tuo livello di tedesco?', type: 'choice',
      options: ['A1', 'A2', 'B1', 'B2'], required: true,
    };
    const second = {
      id: 'german_proficiency', question: 'Do you speak German? If so, how would you describe your proficiency level?', type: 'choice',
      options: ['A1', 'A2', 'B1', 'B2'], required: true,
    };
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ answers: { german_level: 'B1' } }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [first, second],
    }));
    const { body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(body.questions).toHaveLength(1);
    expect(body.questions[0]).toMatchObject({ id: 'german_level', required: true });
    expect(body.answers).toEqual({ german_level: 'B1' });
    expect(body.can.approve).toBe(true);
  });

  it('shows a reusable answer only while its attested source remains retained', async () => {
    const userId = 'candidate-synthetic';
    const sourceOrder = { userId, jobId: 'source', jobUrl: 'https://example.test/jobs/source/', locale: 'it',
      cvStorageKey: 'assisted-application-uploads/source/review-cv.pdf', cvUploadedAt: T0 };
    const sourceFlow = { state: 'candidate_review', round: 1, answers: {}, questionAnswers: {} };
    const sourceDraft = { round: 1, cvKey: sourceOrder.cvStorageKey,
      questions: [{ id: 'birth_date_source', question: 'What is your date of birth?', type: 'date', required: true }] };
    await store.db.collection('assisted_applications').doc('source').set(sourceOrder);
    await store.db.collection('assisted_applications').doc('source').collection('automation').doc('flow').set(sourceFlow);
    await store.db.collection('assisted_applications').doc('source').collection('ai_drafts').doc('current').set(sourceDraft);
    await store.db.collection('user_cv_profiles').doc(userId).set({ status: 'ready', profile: { languages: [] } });
    await saveAnswersWithCv({ db: store.db, bucket: null, orderId: 'source', order: sourceOrder, flow: sourceFlow,
      draft: sourceDraft, answers: { birth_date_source: '1996-02-20' },
      answerQuestionSnapshots: answerConfirmationSnapshotsFor({ userId, orderId: 'source', order: sourceOrder, flow: sourceFlow,
        questions: sourceDraft.questions, draft: sourceDraft, nowMs: T0 }), answerActor: 'candidate', nowMs: T0 });

    await store.db.collection('assisted_applications').doc(ORDER).set({ userId, cvUploadedAt: T0 }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      questions: [{ id: 'birth_date_target', question: 'Qual è la tua data di nascita?', type: 'date', required: true }],
    }));

    const { body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(body.answers).toEqual({ birth_date_target: '1996-02-20' });
    expect(body.can.approve).toBe(true);
    expect(store.read(`${BASE}/automation/flow`)?.questionAnswers).toBeUndefined();

    const sourceProfile = store.read(`user_cv_profiles/${userId}`);
    const sourceKey = Object.keys(sourceProfile.applicationQuestionAnswerEvidence)[0];
    expect(sourceProfile.applicationQuestionAnswerEvidence[sourceKey].provenance).toMatchObject({ actor: 'candidate', orderId: 'source' });

    await store.db.collection('assisted_applications').doc('source').set({ retentionPurgedAt: T0 + 1 }, { merge: true });
    const expired = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(expired.body.answers).toEqual({ birth_date_target: '' });
    expect(expired.body.can.approve).toBe(false);
  });

  it('keeps a candidate answer when the next draft gives the same question a new id', async () => {
    const first = {
      id: 'german_level', question: 'Qual è il tuo livello di tedesco?', type: 'choice',
      options: ['A1', 'A2', 'B1', 'B2'], required: true,
    };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [first],
    }));
    const saved = await postAnswers({ german_level: 'B1' });
    expect(saved).toMatchObject({ status: 200, body: { ok: true } });
    const flow = await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').get();
    expect(Object.values(flow.data()?.questionAnswers || {})).toContain('B1');
    expect(flow.data()?.orderQuestionAnswersEvidenceVersion).toBe(ORDER_QUESTION_ANSWER_EVIDENCE_VERSION);

    const nextQuestion = {
      id: 'german_skill_level', question: 'What is your German proficiency level?', type: 'choice',
      options: ['A1', 'A2', 'B1', 'B2'], required: true,
    };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [nextQuestion],
    }));
    const { body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(body.questions).toMatchObject([{ id: 'german_skill_level' }]);
    expect(body.answers).toEqual({ german_skill_level: 'B1' });
    expect(body.can.approve).toBe(true);
  });

  it('reuses the same passport question after its generated id and semantic key change, with the old option contract only', async () => {
    const first = {
      id: 'passport_prompt_old', source: 'portal', question: 'Do you hold a Swiss/EU/EFTA passport?',
      applicationQuestion: 'Do you hold a Swiss/EU/EFTA passport?', semanticKey: 'generated-key-old',
      type: 'choice', options: ['Yes', 'No'], required: true,
    };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [first],
    }));
    expect(await postAnswers({ [first.id]: 'Yes' })).toMatchObject({ status: 200, body: { ok: true } });

    const regenerated = { ...first, id: 'passport_prompt_new', semanticKey: 'generated-key-new' };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [regenerated],
    }));
    const reused = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(reused.body.answers).toEqual({ [regenerated.id]: 'Yes' });

    const incompatible = { ...regenerated, options: ['EU/EFTA passport', 'Swiss passport', 'Other'] };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [incompatible],
    }));
    const rejected = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(rejected.body.answers[incompatible.id]).toBe('');
    expect(rejected.body.can.approve).toBe(false);
  });

  it('uses the validated order answer projection for the displayed edit contract', async () => {
    const first = { id: 'notice_period', question: 'Qual è il tuo periodo di preavviso?', type: 'text', required: true };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [first],
    }));
    expect(await postAnswers({ notice_period: '3 mesi' })).toMatchObject({ status: 200, body: { ok: true } });

    const current = { ...first, id: 'availability' };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
      profile: { fullName: 'Maria Rossi', email: 'maria@example.com', location: 'Como', languages: [] },
      questions: [current],
    }));
    const shown = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(shown.body.answers).toEqual({ availability: '3 mesi' });
    expect(shown.body.formAnswers.find((field: any) => field.key === 'availability')).toMatchObject({ value: '3 mesi', locked: 'question' });

    const fields = Object.fromEntries(shown.body.formAnswers
      .filter((field: any) => field.editable).map((field: any) => [field.key, field.value]));
    fields.phone = '+41 91 000 00 00';
    const saved = await handleAssistedApplicationReview({ method: 'POST', body: {
      t: token(), action: 'edit', editSnapshot: shown.body.editSnapshot,
      coverLetterText: shown.body.coverLetter.text, fields,
    } }, deps());
    expect(saved).toMatchObject({ status: 200, body: { ok: true, changed: ['fields'] } });
    expect(store.read(`${BASE}/automation/flow`)?.formOverrides).toMatchObject({ phone: '+41 91 000 00 00' });
  });

  it('rejects a stale confirmation when a question id is reused for different text', async () => {
    const first = { id: 'region', question: 'In quale cantone vivi?', type: 'choice', options: ['Ticino', 'Zurigo'], required: true };
    const changed = { ...first, question: 'In quale cantone hai maturato esperienza lavorativa?' };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [first] }));
    const shownBeforeEdit = await currentAnswerSnapshots();
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [changed] }));

    const staleSave = await postAnswers({ region: 'Ticino' }, {}, shownBeforeEdit);
    expect(staleSave).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({});
  });

  // Owner decision 2026-10-08: the candidate's three rounds are the drafts they were shown. An order stood at
  // «round 3» with the page saying no new version was left, and its candidate had seen that one draft only.
  it('rechecks the question snapshot inside the Firestore save transaction', async () => {
    const first = { id: 'salary_expectation', question: 'Qual è la tua aspettativa salariale?', type: 'text', required: false };
    const changed = { ...first, question: 'Quale stipendio minimo accetteresti?' };
    const draftRef = store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current');
    await draftRef.set(draft({ questions: [first] }));
    const loadedDraft = store.read(`${BASE}/ai_drafts/current`);
    const loadedFlow = store.read(`${BASE}/automation/flow`);
    const loadedOrder = store.read(BASE);
    const snapshots = answerConfirmationSnapshotsFor({ userId: loadedOrder.userId, orderId: ORDER, order: loadedOrder, flow: loadedFlow,
      questions: [first], draft: loadedDraft, nowMs: T0 });
    const originalRunTransaction = store.db.runTransaction.bind(store.db);
    let changedBeforeCommit = false;
    store.db.runTransaction = async (callback: (transaction: any) => Promise<any>) => {
      if (!changedBeforeCommit) {
        changedBeforeCommit = true;
        await draftRef.set(draft({ questions: [changed] }));
      }
      return originalRunTransaction(callback);
    };

    await expect(saveAnswersWithCv({ db: store.db, bucket: null, orderId: ORDER, order: store.read(BASE),
      flow: loadedFlow, draft: loadedDraft, answers: { salary_expectation: 'CHF 80000' },
      answerQuestionSnapshots: snapshots, answerActor: 'candidate', nowMs: T0 }))
      .rejects.toMatchObject({ code: 'changed_meanwhile', status: 409 });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({});
  });

  it('reuses a new question id only when its typed semantic key and constraints still match', async () => {
    const first = { id: 'german_level', question: 'Qual è il tuo livello di tedesco?', type: 'choice',
      why: 'Indica il livello generale secondo la scala CEFR.', options: ['A1', 'A2', 'B1', 'B2'], required: true };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [first] }));
    expect(await postAnswers({ german_level: 'B1' })).toMatchObject({ status: 200 });

    const compatible = { ...first, id: 'german_skill_level', question: 'What is your German proficiency level?',
      why: 'Indica il livello generale secondo la scala CEFR.' };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [compatible] }));
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body.answers)
      .toEqual({ german_skill_level: 'B1' });

    const incompatible = { ...compatible, options: ['A1', 'A2'] };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [incompatible] }));
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body.answers)
      .toEqual({ german_skill_level: '' });

    const changedWhy = { ...compatible, why: 'Indica il livello scritto necessario per preparare documentazione tecnica.' };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [changedWhy] }));
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body.answers)
      .toEqual({ german_skill_level: '' });
    expect(candidateAnswerHistoryState(store.read(`${BASE}/automation/flow`)?.candidateAnswerHistory))
      .toContainEqual(expect.objectContaining({ id: 'german_level', answer: 'B1', status: 'answered' }));
  });

  it('counts the new versions left from the drafts the candidate was shown, not from the round\'s number', async () => {
    const order = store.db.collection('assisted_applications').doc(ORDER);
    await order.collection('ai_drafts').doc('current').set(draft({ round: 3 }));
    await order.collection('automation').doc('flow').set({ round: 3, shownRounds: [3] }, { merge: true });
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token(3) } }, deps())).body).toMatchObject({ round: 3, roundsLeft: 2 });
    await order.collection('automation').doc('flow').set({ shownRounds: [1, 3] }, { merge: true });
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token(3) } }, deps())).body).toMatchObject({ roundsLeft: 1 });
    // A flow written before the record counts every round up to its own, as it did.
    await order.collection('automation').doc('flow').set({ state: 'candidate_review', round: 3, deadlineAt: null, answers: {}, feedback: [] });
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token(3) } }, deps())).body).toMatchObject({ round: 3, roundsLeft: 0 });
  });

  // Owner decision 2026-10-03: a profile that is not a full match goes on, and the candidate reads why above the questions.
  it('tells the candidate which decisive requirements the CV does not show, and nothing else of the analysis', async () => {
    const requirements = [
      { requirement: 'Tedesco fluente', importance: 'high', basis: 'stated', quote: 'Business fluent German' },
      { requirement: 'Esperienza come concierge in un hotel 5 stelle', importance: 'critical', basis: 'stated', quote: 'Several years of experience as a Concierge within the 5-star hotel industry' },
      { requirement: 'Patente B', importance: 'meaningful', basis: 'stated', quote: 'Driving licence' },
      { requirement: 'Inglese fluente', importance: 'critical', basis: 'stated', quote: 'Business fluent English' },
    ];
    const matches = [
      { index: 0, status: 'partial', evidence: 'Tedesco B1' }, { index: 1, status: 'missing', evidence: '' },
      { index: 2, status: 'missing', evidence: '' }, { index: 3, status: 'met', evidence: 'Inglese C1' },
    ];
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ verdict: 'poor', requirements, matches }));
    const { body } = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    // The must-have first, then what is partly there; never a merely "asked for" requirement, nor one that is met.
    expect(body.fit).toEqual({
      level: 'low',
      gaps: [
        { requirement: 'Esperienza come concierge in un hotel 5 stelle', quote: 'Several years of experience as a Concierge within the 5-star hotel industry', importance: 'critical', status: 'missing' },
        { requirement: 'Tedesco fluente', quote: 'Business fluent German', importance: 'high', status: 'partial' },
      ],
    });
    const serialized = JSON.stringify(body);
    for (const secret of ['verdict', 'summaryIt', 'checksIt', 'factCheck', 'Profilo debole', 'Tedesco B1', 'Inglese C1']) expect(serialized).not.toContain(secret);
    // A draft of another round is not this round's notice.
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ round: 2 }, { merge: true });
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: token(2) } }, deps())).body.fit).toBeNull();
  });

  it('says nothing on a full match, «partial» when a requirement does not show, «low» when the verdict is poor', () => {
    const requirement = (importance: string, index: number) => ({ requirement: `Requisito ${index}`, importance, basis: 'stated', quote: `Quote ${index}` });
    const met = { verdict: 'good', requirements: [requirement('critical', 0), requirement('high', 1)], matches: [{ index: 0, status: 'met' }, { index: 1, status: 'met' }] };
    expect(fitNoticeOf(met)).toBeNull();
    expect(fitNoticeOf(null)).toBeNull();
    // A requirement the match never judged is not called missing.
    expect(fitNoticeOf({ ...met, matches: [{ index: 0, status: 'met' }] })).toBeNull();
    expect(fitNoticeOf({ ...met, verdict: 'weak', matches: [{ index: 0, status: 'met' }, { index: 1, status: 'missing' }] }))
      .toEqual({ level: 'partial', gaps: [{ requirement: 'Requisito 1', quote: 'Quote 1', importance: 'high', status: 'missing' }] });
    // The verdict alone still warns, with whatever gaps there are.
    expect(fitNoticeOf({ ...met, verdict: 'poor' })).toEqual({ level: 'low', gaps: [] });
    const many = Array.from({ length: 9 }, (_, index) => requirement(index % 2 ? 'high' : 'critical', index));
    const notice = fitNoticeOf({ verdict: 'weak', requirements: many, matches: many.map((_, index) => ({ index, status: index < 3 ? 'partial' : 'missing' })) });
    expect(notice?.gaps).toHaveLength(MAX_FIT_GAPS);
    expect(notice?.gaps.map((gap: any) => `${gap.importance}:${gap.status}`)).toEqual(['critical:missing', 'critical:missing', 'critical:missing', 'critical:partial', 'critical:partial', 'high:missing']);
  });

  // Close-out of 2026-10-03: a verdict «poor» may come with no gap to list, and a draft may have no
  // questions; the notice then neither promises a list nor sends the candidate to answers that are not there.
  it('words the notice for what the page shows: a list only when there is one, the answers only when it asks questions', () => {
    const gap = { requirement: 'Tedesco fluente', quote: 'Fluent German', importance: 'high', status: 'missing' };
    expect(fitNoticeWording({ level: 'low', gaps: [] }, { questions: true })).toEqual({ kind: 'far', via: 'answers' });
    expect(fitNoticeWording({ level: 'low', gaps: [gap] }, { questions: true })).toEqual({ kind: 'low', via: 'answers' });
    expect(fitNoticeWording({ level: 'partial', gaps: [gap] }, { questions: true })).toEqual({ kind: 'partial', via: 'answers' });
    // No questions in candidate review: the letter («Modifica») or a new version («Chiedi modifiche»).
    expect(fitNoticeWording({ level: 'low', gaps: [] }, { questions: false })).toEqual({ kind: 'far', via: 'edit' });
    expect(fitNoticeWording({ level: 'partial', gaps: [gap] }, { questions: false, edit: true })).toEqual({ kind: 'partial', via: 'edit' });
    // A portal that asked only for a document: the page offers neither, the notice points to nothing.
    expect(fitNoticeWording({ level: 'partial', gaps: [gap] }, { questions: false, edit: false })).toEqual({ kind: 'partial', via: null });
    expect(fitNoticeWording(null, { questions: true })).toBeNull();

    // Every title and sentence the notice can show, in the four languages, naming the page's own buttons.
    const answersWord: Record<string, string> = { it: 'risposte qui sotto', en: 'answers below', de: 'unten in die Antworten', fr: 'réponses ci-dessous' };
    const listWord: Record<string, RegExp> = { it: /\brequisito\b/, en: /\brequirement\b/, de: /\bAnforderung\b/, fr: /\bexigence\b/ };
    for (const [locale, copy] of Object.entries({ it: itCore, en: enCore, de: deCore, fr: frCore }) as Array<[string, Record<string, string>]>) {
      const key = (name: string) => copy[`jobBoard.assisted.review.fit.${name}`];
      for (const kind of ['partial', 'low', 'far']) {
        expect(key(`${kind}Title`), `${locale} ${kind}Title`).toBeTruthy();
        expect(key(`${kind}Body`), `${locale} ${kind}Body`).toContain(answersWord[locale]);
        const edit = key(`${kind}BodyEdit`);
        expect(edit, `${locale} ${kind}BodyEdit`).toBeTruthy();
        expect(edit).not.toContain(answersWord[locale]);
        expect(edit).toContain(copy['jobBoard.assisted.review.edit']);
        expect(edit).toContain(copy['jobBoard.assisted.review.requestChanges']);
      }
      // With no gap listed, neither the title nor the sentences name a requirement the page does not show.
      for (const name of ['farTitle', 'farBody', 'farBodyEdit']) expect(key(name), `${locale} ${name}`).not.toMatch(listWord[locale]);
    }
  });

  it('rejects forged, expired and superseded links', async () => {
    const forged = token().replace(/.$/, (char) => (char === '0' ? '1' : '0'));
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: forged } }, deps())).status).toBe(403);
    const expired = mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0 - 40 * 24 * 3600_000 });
    expect((await handleAssistedApplicationReview({ method: 'GET', query: { t: expired } }, deps())).body).toMatchObject({ error: 'link_expired' });

    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ round: 2 }, { merge: true });
    const old = await handleAssistedApplicationReview({ method: 'GET', query: { t: token(1) } }, deps());
    expect(old.body).toMatchObject({ stale: true, can: { approve: false, reject: false } });
    const post = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(1), action: 'approve' } }, deps());
    expect(post).toMatchObject({ status: 409, body: { error: 'stale_link' } });
  });

  it('takes an answer until the 90 days end, and refuses the write from that moment on', async () => {
    const day = 24 * 3600_000;
    vi.setSystemTime(T0 + 90 * day);
    expect(await postAnswers({ work_permit: 'G' })).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect(store.read(`${BASE}/automation/flow`).answers).toEqual({});

    vi.setSystemTime(T0 + 90 * day - 1);
    expect(await postAnswers({ work_permit: 'G' })).toMatchObject({ status: 200 });
    expect(store.read(`${BASE}/automation/flow`).answers).toEqual({ work_permit: 'G' });
  });

  it('keeps the application until the required answer arrives, then starts the 12 h clock', async () => {
    const approve = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'approve' } }, deps());
    expect(approve).toMatchObject({ status: 409, body: { error: 'questions_open' } });

    const bad = await postAnswers({ work_permit: 'Z', unknown: 'x' });
    // An option that does not exist: the field says so, nothing is saved.
    expect(bad).toMatchObject({ status: 400, body: { error: 'invalid_answers', fields: { work_permit: 'Scegli una delle opzioni.' } } });

    const answered = await postAnswers({ work_permit: 'G' });
    expect(answered).toMatchObject({ status: 200, body: { state: 'candidate_review' } });
    expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ answers: { work_permit: 'G' }, deadlineAt: T0 + CANDIDATE_REVIEW_MS });

    const approved = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'approve' } }, deps());
    expect(approved).toMatchObject({ status: 200, body: { state: 'submitting' } });
    expect(effects.at(-1)).toEqual({ type: 'dispatch', mode: 'submit', reason: 'candidate_approved' });
  });

  // Rolex 2026-10-02: the posting asks for school reports and the EVA test results besides the CV.
  describe('requested documents', () => {
    const PDF = Buffer.from('%PDF-1.4\nreport\n%%EOF');
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const docsDraft = () => draft({
      questions: [],
      requiredDocuments: [
        { id: 'reports', label: 'Bulletins scolaires', kind: 'school_report', keywords: ['bulletin'], required: true, quote: 'Vos bulletins' },
        { id: 'eva', label: 'Résultats du test EVA', kind: 'aptitude_test', keywords: ['EVA'], required: true, quote: 'test EVA' },
      ],
    });
    let saved: Map<string, { content: Buffer, options: any }>;
    let deleted: string[];
    const bucket = () => ({
      file: (key: string) => ({
        save: async (content: Buffer, options: any) => { saved.set(key, { content, options }); },
        delete: async () => { deleted.push(key); saved.delete(key); },
      }),
    });
    const post = (body: Record<string, unknown>) => handleAssistedApplicationReview({ method: 'POST', body: { t: token(), ...body } }, { ...deps(), bucket: bucket() });
    const upload = (documentId: string, content: Buffer, extra: Record<string, unknown> = {}) => post({
      action: 'document_upload', documentId, fileName: 'scan.pdf', contentBase64: content.toString('base64'), clientCheck: { verdict: 'match', matched: 'bulletin' }, ...extra,
    });

    beforeEach(async () => {
      saved = new Map();
      deleted = [];
      await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(docsDraft());
      // As the flow holds it after Valerie's approval.
      await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow')
        .set({ heldBy: ['document:reports', 'document:eva'], heldSince: T0 }, { merge: true });
    });

    it('shows what the posting asks and keeps the application until each document is given', async () => {
      const page = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      expect(page.body).toMatchObject({
        documents: [{ id: 'reports', label: 'Bulletins scolaires', required: true, quote: 'Vos bulletins', files: [] }, { id: 'eva', files: [] }],
        documentLimits: { maxBytes: 20 * 1024 * 1024, maxFiles: 15 },
        can: { approve: false, uploadDocuments: true },
      });
      expect((await post({ action: 'approve' })).body).toMatchObject({ error: 'questions_open' });

      expect(await upload('reports', PDF)).toMatchObject({ status: 200, body: { state: 'candidate_review' } });
      const [key] = [...saved.keys()];
      expect(key).toMatch(new RegExp(`^assisted-application-uploads/${ORDER}/doc-reports-${T0}-[0-9a-f]{8}\\.pdf$`));
      expect(saved.get(key)!.options).toMatchObject({ contentType: 'application/pdf' });
      expect(store.read(`${BASE}/automation/flow`).documents.reports.files[0]).toMatchObject({
        key, name: 'scan.pdf', size: PDF.length, detectedType: 'pdf', uploadedAt: T0, clientCheck: { verdict: 'match', matched: 'bulletin' },
      });
      // Still held by the EVA results: no clock yet.
      expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ heldBy: ['document:eva'], deadlineAt: null });

      // No «send without it» (owner decision 2026-10-08): an older page's request is no action, and holds as before.
      expect((await post({ action: 'document_waive', documentId: 'eva', waive: true })).status).toBe(400);
      expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ heldBy: ['document:eva'], deadlineAt: null });
      expect(store.read(`${BASE}/automation/flow`).documents.eva?.waivedAt ?? null).toBeNull();
      expect((await post({ action: 'approve' })).body).toMatchObject({ error: 'questions_open' });
      // The EVA results given: the 12 h clock starts, and the candidate can approve.
      expect(await upload('eva', PDF)).toMatchObject({ status: 200, body: { state: 'candidate_review' } });
      expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ heldBy: [], deadlineAt: T0 + CANDIDATE_REVIEW_MS });
      expect((await post({ action: 'approve' })).body).toMatchObject({ state: 'submitting' });
    });

    const filesGiven = (id = 'reports') => store.read(`${BASE}/automation/flow`).documents?.[id]?.files ?? [];

    it('keeps a photo, a scan and every other format as it is, and says what was not read', async () => {
      const ZIP = [0x50, 0x4b, 0x03, 0x04];
      const files: Array<[string, Buffer, string]> = [
        ['pagella.png', PNG, 'png'],
        ['IMG_0001.HEIC', Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(12)]), 'heic'],
        ['pagina.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'webp'],
        ['lettera.odt', Buffer.concat([Buffer.from(ZIP), Buffer.from('mimetypeapplication/vnd.oasis.opendocument.text')]), 'odt'],
        ['nota.rtf', Buffer.from('{\\rtf1 testo}'), 'rtf'],
        ['nota.txt', Buffer.from('Attestato di frequenza'), 'txt'],
        ['tesi.pages', Buffer.concat([Buffer.from(ZIP), Buffer.from('Index/Document.iwa')]), 'pages'],
        ['protetto.pdf', Buffer.from('%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >>'), 'pdf'],
        ['senza estensione', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]), 'bin'],
      ];
      for (const [fileName, content] of files) expect(await upload('reports', content, { fileName, clientCheck: { verdict: 'unreadable' } })).toMatchObject({ status: 200 });
      expect(filesGiven().map((file: any) => [file.name, file.detectedType])).toEqual(files.map(([name, , type]) => [name, type]));
      // The very bytes the person gave.
      expect([...saved.values()].map(({ content }) => content)).toEqual(files.map(([, content]) => content));
      // Every one is counted as given, and shown on the page.
      expect(store.read(`${BASE}/automation/flow`).heldBy).not.toContain('document:reports');
      const page = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      expect(page.body.documents[0].files).toHaveLength(files.length);
    });

    it('stores what a browser must not open as a download, never as HTML or SVG', async () => {
      await upload('reports', Buffer.from('<html><script>alert(1)</script></html>'), { fileName: 'pagina.html' });
      await upload('reports', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), { fileName: 'logo.svg' });
      await upload('reports', Buffer.from('echo ciao'), { fileName: 'script.sh' });
      await upload('reports', PDF);
      expect([...saved.values()].map(({ options }) => [options.contentType, options.contentDisposition])).toEqual([
        ['application/octet-stream', 'attachment'], ['application/octet-stream', 'attachment'], ['application/octet-stream', 'attachment'], ['application/pdf', undefined],
      ]);
      expect([...saved.keys()].map((key) => key.split('.').pop())).toEqual(['html', 'svg', 'bin', 'pdf']);
    });

    it('refuses only an empty file, a program and a file over the limit, each with its own reason in four languages', async () => {
      expect(await upload('reports', Buffer.alloc(0))).toMatchObject({ status: 400, body: { error: 'file_empty' } });
      for (const head of ['MZ not a document', '\x7fELF', '#!/bin/sh']) {
        expect(await upload('reports', Buffer.from(head, 'latin1'), { fileName: 'certificato.pdf' })).toMatchObject({ status: 400, body: { error: 'file_is_program' } });
      }
      expect(await upload('reports', Buffer.alloc(20 * 1024 * 1024 + 1, 0x25))).toMatchObject({ status: 413, body: { error: 'file_too_large', maxBytes: 20 * 1024 * 1024 } });
      expect(saved.size).toBe(0);
      // At the limit it is kept: the old limit was half of it.
      expect(await upload('reports', Buffer.concat([PDF, Buffer.alloc(20 * 1024 * 1024 - PDF.length)]))).toMatchObject({ status: 200 });
      for (const code of ['file_empty', 'file_is_program', 'file_too_large', 'too_many_files']) {
        for (const strings of [itCore, enCore, deCore, frCore]) expect(String(strings[`jobBoard.assisted.review.error.${code}`] || '').trim()).not.toBe('');
      }
    });

    it('counts the files of a document, and trusts no verdict it does not know', async () => {
      expect(await upload('nope', PDF)).toMatchObject({ status: 400, body: { error: 'invalid_document' } });
      for (let i = 0; i < 15; i += 1) expect(await upload('reports', PDF)).toMatchObject({ status: 200 });
      expect(await upload('reports', PDF)).toMatchObject({ status: 409, body: { error: 'too_many_files' } });
      expect(filesGiven()).toHaveLength(15);
      // An unknown browser verdict is recorded as "could not check", never trusted.
      await post({ action: 'document_remove', documentId: 'reports', fileId: filesGiven()[14].key.split('/').pop() });
      await upload('reports', PDF, { clientCheck: { verdict: 'trust_me' } });
      expect(filesGiven().at(-1).clientCheck).toEqual({ verdict: 'unreadable', matched: '' });
    });

    it('stores a file once when the page sends it again after a lost answer', async () => {
      const uploadId = '0d9f6a52-7b1e-4c55-9a39-1f2e3d4c5b6a';
      expect(await upload('reports', PDF, { uploadId })).toMatchObject({ status: 200 });
      expect(await upload('reports', PDF, { uploadId })).toMatchObject({ status: 200 });
      expect(filesGiven()).toHaveLength(1);
      expect(saved.size).toBe(1);
      // The same file chosen twice on purpose is two uploads.
      await upload('reports', PDF, { uploadId: '5b6a0d9f-7b1e-4c55-9a39-1f2e3d4c6a52' });
      expect(filesGiven()).toHaveLength(2);
    });

    const askForPhoto = async (limits: Record<string, unknown>) => {
      await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({
        questions: [], requiredDocuments: [{ id: 'portal_photo', label: 'Foto', kind: 'photo', required: true, ...limits }],
      }));
      await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow')
        .set({ state: 'candidate_review', heldBy: ['document:portal_photo'], heldSince: T0 }, { merge: true });
    };

    it('brings a required photo within the portal accept list and byte limit instead of refusing it', async () => {
      await askForPhoto({ accept: 'image/jpeg', maxBytes: 200 * 1024 });
      const { default: sharp } = await import('sharp');
      // Noise does not compress: a PNG of several MB, as a screenshot or a phone photo can be.
      const big = await sharp({ create: { width: 1400, height: 1800, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
      expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
      expect(await upload('portal_photo', big, { fileName: 'ritratto.png' })).toMatchObject({ status: 200 });
      const [stored] = [...saved.values()];
      expect(stored.options.contentType).toBe('image/jpeg');
      expect(stored.content.length).toBeLessThanOrEqual(200 * 1024);
      expect(filesGiven('portal_photo')[0]).toMatchObject({ detectedType: 'jpg', size: stored.content.length });
      expect(store.read(`${BASE}/automation/flow`).heldBy).toEqual([]);
    }, 60_000);

    it('keeps a photo it cannot convert, and keeps asking for one the portal takes', async () => {
      await askForPhoto({ accept: 'image/jpeg', maxBytes: 200 * 1024 });
      expect(await upload('portal_photo', PNG, { fileName: 'ritratto.png' })).toMatchObject({ status: 200 });
      expect(filesGiven('portal_photo')).toHaveLength(1);
      expect(store.read(`${BASE}/automation/flow`).heldBy).toEqual(['document:portal_photo']);
      const page = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      expect(page.body.documents[0].files[0]).toMatchObject({ name: 'ritratto.png', portalReady: false });
    });

    // A cut JPG would print half grey inside the grouped PDF of the documents (lib/dossier.mjs).
    it('keeps a JPG cut on the way, without vouching for it', async () => {
      expect(await upload('reports', JPEG_2X2.subarray(0, JPEG_2X2.length - 2), { fileName: 'scan.jpg' })).toMatchObject({ status: 200 });
      expect(filesGiven()[0]).toMatchObject({ detectedType: 'jpg', clientCheck: { verdict: 'unreadable' } });
      expect(await upload('reports', JPEG_2X2, { fileName: 'scan.jpg' })).toMatchObject({ status: 200 });
      expect(filesGiven()[1]).toMatchObject({ detectedType: 'jpg', clientCheck: { verdict: 'match' } });
    });

    it('removes a file, and a waiver an older flow recorded lifts nothing', async () => {
      await upload('reports', PDF);
      const fileId = store.read(`${BASE}/automation/flow`).documents.reports.files[0].key.split('/').pop();
      expect(await post({ action: 'document_remove', documentId: 'reports', fileId })).toMatchObject({ status: 200 });
      expect(store.read(`${BASE}/automation/flow`).documents.reports.files).toEqual([]);
      expect(deleted).toHaveLength(1);
      expect(store.read(`${BASE}/automation/flow`).heldBy).toContain('document:reports');
      expect(await post({ action: 'document_remove', documentId: 'reports', fileId })).toMatchObject({ status: 400, body: { error: 'invalid_file' } });

      // As a flow written before the decision of 2026-10-08 holds it.
      await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow')
        .set({ documents: { eva: { files: [], waivedAt: T0 } } }, { merge: true });
      const page = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      expect(page.body.can).toMatchObject({ approve: false, uploadDocuments: true });
      expect(page.body.documents.every((document: any) => !('waived' in document))).toBe(true);
      await upload('reports', PDF);
      expect(store.read(`${BASE}/automation/flow`).heldBy).toEqual(['document:eva']);
      await upload('eva', PDF);
      expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ heldBy: [], documents: { eva: { files: [{ detectedType: 'pdf' }] } } });
    });

    it('accepts documents only while the candidate can still give them', async () => {
      await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'submitting' }, { merge: true });
      expect(await upload('reports', PDF)).toMatchObject({ status: 409, body: { error: 'not_allowed' } });
      expect(saved.size).toBe(0);
    });

    it('keeps local-only postal scans off Storage and skips content checks for uploaded postal scans', async () => {
      const requestedDocuments = [
        { id: 'health', label: 'Health questionnaire', required: true, delivery: 'offline', localOnly: true },
        { id: 'study', label: 'Study certificates', required: true, delivery: 'offline' },
      ];
      await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [] }));
      await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
        requestedDocumentsOverride: true, requestedDocuments, postalSubmission: { enabled: true },
      }, { merge: true });

      const page = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      expect(page.body.documents).toMatchObject([
        { id: 'health', localOnly: true, files: [] },
        { id: 'study', delivery: 'offline', files: [] },
      ]);
      expect(await upload('health', PDF)).toMatchObject({ status: 409, body: { error: 'not_allowed' } });
      expect(saved.size).toBe(0);
      expect(await post({ action: 'document_recheck', documentId: 'health', fileId: 'private.pdf' })).toMatchObject({ status: 409, body: { error: 'not_allowed' } });

      expect(await upload('study', PDF)).toMatchObject({ status: 200 });
      expect(store.read(`${BASE}/automation/flow`).documents.study.files[0].clientCheck).toEqual({ verdict: 'unreadable', matched: '' });
      expect(await post({ action: 'document_set_prepared', documentId: 'study', prepared: true })).toMatchObject({ status: 409, body: { error: 'not_allowed' } });
    });
  });

  it('refuses a start date in the past or an impossible date, and tells the page the earliest one', async () => {
    const availability = { id: 'availability', question: 'Da quale data saresti disponibile a iniziare?', why: '', type: 'date', options: [], required: true };
    const birth = { id: 'birth_date', question: 'Data di nascita', why: '', type: 'date', options: [], required: false };
    // A question only the candidate answers keeps the platform's answers on the page, to be changed (2026-11-09).
    const licence = { id: 'licence', question: 'Hai la patente B?', why: '', type: 'yes_no', options: [], required: true };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [availability, birth, licence] }));
    const view = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    // T0 is 30-09-2026 10:00 UTC: the start date may be today at the earliest; a birth date has no minimum.
    expect(view.body.questions).toEqual([
      // Proposed start: three months after the submission (owner decision 2026-11-09).
      expect.objectContaining({ id: 'availability', minDate: '2026-09-30', suggested: '2026-12-30', answeredByPlatform: true }),
      expect.objectContaining({ id: 'birth_date', minDate: null, suggested: null }),
      expect.objectContaining({ id: 'licence' }),
    ]);
    const answer = (answers: Record<string, string>) => postAnswers(answers);
    expect(await answer({ availability: '1985-09-12' })).toMatchObject({ status: 400, body: { error: 'invalid_answers', fields: { availability: 'La data non può essere nel passato.' } } });
    expect(await answer({ availability: '2026-02-30' })).toMatchObject({ status: 400, body: { error: 'invalid_answers', fields: { availability: 'Inserisci una data valida.' } } });
    expect(await answer({ availability: 'domani' })).toMatchObject({ status: 400, body: { error: 'invalid_answers' } });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({});
    expect(await answer({ availability: '2026-11-01', birth_date: '1985-09-12' })).toMatchObject({ status: 200 });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({ availability: '2026-11-01', birth_date: '1985-09-12' });
    // Start-date wording in the four languages, German included.
    for (const question of ['Ab wann verfügbar?', 'Ab wann könnten Sie beginnen?', 'Quand êtes-vous disponible ?', 'When can you start?']) {
      expect(minDateFor({ type: 'date', question }, T0)).toBe('2026-09-30');
    }
    expect(minDateFor({ type: 'date', question: 'Geburtsdatum' }, T0)).toBeNull();
  });

  it('checks each answer with the rule written with its question, and says which field to fix', async () => {
    const notice = {
      id: 'notice_period', question: 'Qual è il tuo periodo di preavviso?', why: '', type: 'text', options: [], required: true,
      validation: { pattern: '^\\d{1,2}\\s?(mesi|mese|settimane)$', minLength: 0, maxLength: 40, min: null, max: null, minDate: '', example: '3 mesi', message: 'Indica il preavviso in mesi o settimane, per esempio 3 mesi.' },
    };
    const years = {
      id: 'years', question: 'Anni di esperienza in geriatria?', why: '', type: 'number', options: [], required: false,
      validation: { pattern: '', minLength: 0, maxLength: 10, min: 0, max: 50, minDate: '', example: '5', message: 'Un numero di anni tra 0 e 50.' },
    };
    const licence = { id: 'licence', question: 'Hai la patente B?', why: '', type: 'yes_no', options: [], required: true };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft({ questions: [notice, years, licence] }));
    const view = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    // The page receives the rule and checks it while the candidate types.
    expect(view.body.questions[0].validation).toMatchObject({ example: '3 mesi', maxLength: 40 });
    const save = (answers: Record<string, string>) => postAnswers(answers);
    expect(await save({ notice_period: 'boh', years: '120' })).toMatchObject({
      status: 400,
      body: { error: 'invalid_answers', fields: { notice_period: 'Indica il preavviso in mesi o settimane, per esempio 3 mesi.', years: 'Un numero di anni tra 0 e 50.' } },
    });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({});
    expect(await save({ notice_period: '3 mesi', years: '12' })).toMatchObject({ status: 200 });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({ notice_period: '3 mesi', years: '12' });
  });

  it('runs the optional AI answer check before saving and returns its field guidance', async () => {
    const checkAnswers = vi.fn(async () => ({ ok: false, fields: { work_permit: 'Scegli il tuo permesso.' }, checkedBy: 'codex' }));
    const refused = await postAnswers({ work_permit: 'G' }, { checkAnswers });
    expect(refused).toMatchObject({ status: 400, body: { error: 'invalid_answers', fields: { work_permit: 'Scegli il tuo permesso.' } } });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({});
    expect(checkAnswers).toHaveBeenCalledWith(expect.objectContaining({
      answers: { work_permit: 'G' },
      locale: 'it',
      todayIso: '2026-09-30',
      questions: [expect.objectContaining({ id: 'work_permit' })],
    }));

    const accepted = await postAnswers({ work_permit: 'G' }, { checkAnswers: async () => ({ ok: true, fields: {}, checkedBy: 'codex' }) });
    expect(accepted.status).toBe(200);
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({ work_permit: 'G' });
  });

  it('turns feedback into a new round', async () => {
    const empty = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'reject', feedback: 'no' } }, deps());
    expect(empty).toMatchObject({ status: 400, body: { error: 'feedback_required' } });
    const rejected = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'reject', feedback: 'Più breve e meno formale' } }, deps());
    expect(rejected).toMatchObject({ status: 200, body: { state: 'regenerating' } });
    expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ round: 2, feedback: [{ round: 1, text: 'Più breve e meno formale' }] });
    // Reopened right after sending the changes: the new version is being prepared, not "an older version".
    const reopened = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(reopened.body).toMatchObject({ stale: true, preparingNext: true, state: 'regenerating', round: 2 });
    // The old link still cannot act.
    expect(await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'approve' } }, deps())).toMatchObject({ status: 409 });
  });

  it('lets the candidate correct the letter and their data before approving', async () => {
    const saved: string[] = [];
    const bucket = { file: (key: string) => ({ save: async () => { saved.push(key); } }) };
    const view = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(view.body.can.edit).toBe(true);
    const fields = Object.fromEntries(view.body.formAnswers.map((field: any) => [field.key, field]));
    expect(fields.email).toMatchObject({ editable: false, locked: 'alias' });
    expect(fields.workPermit).toMatchObject({ editable: false, locked: 'question' });
    expect(fields.phone).toMatchObject({ editable: true, inLetter: true });

    const letter = `Gentili Signori,\n\n${'Ho assistito 20 persone al giorno in reparto per sei anni, con turni di notte e di giorno. '.repeat(3)}\n\nCordiali saluti`;
    const edit = async (body: Record<string, unknown>) => {
      const current = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
      return handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'edit', editSnapshot: current.body.editSnapshot, ...body } }, { ...deps(), bucket });
    };
    expect(await edit({ coverLetterText: letter, fields: { phone: 'chiamami' } })).toMatchObject({
      status: 400,
      body: { error: 'invalid_edits', fields: { phone: 'Un numero di telefono, per esempio +41 91 123 45 67.' } },
    });
    expect(saved).toEqual([]);

    // One long paragraph is kept to its last word; past the limit the letter is refused, never shortened.
    const long = `Gentili Signori,\n\n${'Ho assistito 20 persone al giorno in reparto per sei anni. '.repeat(70)}Ultima parola: girasole.\n\nCordiali saluti`;
    expect(parseLetterText(long).paragraphs.join('')).toContain('girasole');
    expect(letterText(parseLetterText(long))).toBe(long);
    expect(await edit({ coverLetterText: `${long}${' Ancora una frase sul reparto.'.repeat(150)}` })).toMatchObject({
      status: 400, body: { error: 'invalid_edits', fields: { coverLetterText: expect.any(String) } },
    });
    expect(saved).toEqual([]);

    expect(await edit({ coverLetterText: letter, fields: { phone: '+41 91 000 00 00' } })).toMatchObject({
      status: 200, body: { ok: true, state: 'candidate_review', changed: ['fields', 'coverLetter'] },
    });
    const stored = store.read(`${BASE}/ai_drafts/current`);
    expect(stored.coverLetter.text).toContain('20 persone');
    // The PDF is rebuilt with the new text and the new phone in the header.
    expect(saved).toEqual([expect.stringMatching(/ai-cover-letter-r1-candidate-/)]);
    expect(stored.coverLetterPdfKey).toBe(saved[0]);
    // The writer that produced the letter now on the draft is kept with it.
    expect(['typst', 'legacy']).toContain(stored.coverLetterRenderer);
    expect(stored.factSources.candidate).toContain('20 persone');
    expect(stored.candidateEditedAt).toBe(T0);
    expect(store.read(`${BASE}/automation/flow`)).toMatchObject({ state: 'candidate_review', formOverrides: { phone: '+41 91 000 00 00' } });
    const after = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(after.body.formAnswers.find((field: any) => field.key === 'phone').value).toBe('+41 91 000 00 00');
    expect(after.body.editedAt).toBe(T0);
  });

  it('rejects locale-specific edits when the concierge locale changes after GET', async () => {
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    const serviceRef = store.db.collection('application_concierge_services').doc('legacy-service');
    await orderRef.set({ ...store.read(BASE), locale: null, parentServiceId: 'legacy-service' });
    await serviceRef.set({ userId: 'candidate-review-test', locale: 'de' });
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow')
      .set({ formOverrides: { workPermit: 'G' } }, { merge: true });
    const shown = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    expect(shown.body.locale).toBe('de');
    expect(shown.body.editSnapshot).toMatch(/^[a-f0-9]{64}$/);
    const shownFields = Object.fromEntries(shown.body.formAnswers.map((field: any) => [field.key, field]));
    expect(shownFields.workPermit.value).toBe(permitOptions('de')[4]);
    await serviceRef.set({ locale: 'it' }, { merge: true });

    const bucket = { file: () => ({ save: async () => { throw new Error('stale edit must not rebuild'); } }) };
    const saved = await handleAssistedApplicationReview({ method: 'POST', body: {
      t: token(), action: 'edit', editSnapshot: shown.body.editSnapshot,
      fields: Object.fromEntries(shown.body.formAnswers.filter((field: any) => field.editable).map((field: any) => [field.key, field.value])),
    } }, { ...deps(), bucket });
    expect(saved).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect(store.read(`${BASE}/automation/flow`)?.formOverrides).toEqual({ workPermit: 'G' });
    expect(store.read(`${BASE}/ai_drafts/current`)?.candidateEditedAt).toBeUndefined();
  });

  it('rechecks a legacy concierge locale inside the edit transaction before persisting', async () => {
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    const serviceRef = store.db.collection('application_concierge_services').doc('legacy-service');
    await orderRef.set({ ...store.read(BASE), locale: null, parentServiceId: 'legacy-service' });
    await serviceRef.set({ userId: 'candidate-review-test', locale: 'de' });
    const shown = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps());
    const savedKeys: string[] = [];
    const deletedKeys: string[] = [];
    const bucket = { file: (key: string) => ({
      save: async () => { savedKeys.push(key); await serviceRef.delete(); },
      delete: async () => { deletedKeys.push(key); },
    }) };
    const saved = await handleAssistedApplicationReview({ method: 'POST', body: {
      t: token(), action: 'edit', editSnapshot: shown.body.editSnapshot,
      fields: { phone: '+41 91 000 00 00' },
    } }, { ...deps(), bucket });
    expect(saved).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect(savedKeys).toHaveLength(1);
    expect(deletedKeys).toEqual(savedKeys);
    expect(store.read(`${BASE}/automation/flow`)?.formOverrides).toBeUndefined();
    expect(store.read(`${BASE}/ai_drafts/current`)?.candidateEditedAt).toBeUndefined();
  });

  it('accepts edits only while the candidate reviews the current round', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'owner_review' }, { merge: true });
    const refused = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'edit', fields: { phone: '+41 91 000 00 00' } } }, deps());
    expect(refused).toMatchObject({ status: 409, body: { error: 'not_allowed' } });
    expect(store.read(`${BASE}/automation/flow`)?.formOverrides).toBeUndefined();
  });

  // Owner decision 2026-10-03: a WhatsApp application is sent once the candidate has its link.
  it('repeats the WhatsApp link of an application sent that way, once it is sent', async () => {
    const link = 'https://prod.pastahr.com/api/v1/redirect/COFU2003?remote_job_id=167757';
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    const view = async () => (await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body;
    await orderRef.set({ submissionChannel: 'whatsapp', whatsappApplyUrl: link }, { merge: true });
    expect((await view()).whatsappUrl).toBeNull();
    await orderRef.collection('automation').doc('flow').set({ state: 'submitted', submittedVia: 'whatsapp' }, { merge: true });
    expect(await view()).toMatchObject({ state: 'submitted', whatsappUrl: link });
    await orderRef.set({ whatsappApplyUrl: 'javascript:alert(1)' }, { merge: true });
    expect((await view()).whatsappUrl).toBeNull();
  });

  it('confirms a portal handoff only from the handoff state', async () => {
    const early = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'confirm_submitted' } }, deps());
    expect(early.status).toBe(409);
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'candidate_handoff' }, { merge: true });
    const confirmed = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'confirm_submitted' } }, deps());
    expect(confirmed).toMatchObject({ status: 200, body: { state: 'submitted' } });
    expect(effects.at(-1)).toEqual({ type: 'mark_submitted', by: 'candidate' });
  });

  it('does not persist a candidate receipt when the live flow advances after the precheck', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'candidate_handoff' }, { merge: true });
    const originalTransaction = store.db.runTransaction.bind(store.db);
    const transaction = vi.spyOn(store.db, 'runTransaction').mockImplementation(async (callback: any) => {
      store.docs.set(`${BASE}/automation/flow`, { state: 'candidate_handoff', round: 2, answers: {}, feedback: [] });
      return originalTransaction(callback);
    });

    try {
      const result = await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'confirm_submitted' } }, deps());
      expect(result).toMatchObject({ status: 409, body: { error: 'stale_round' } });
      expect(store.read(`${BASE}/automation/submission`)?.r1).toBeUndefined();
    } finally {
      transaction.mockRestore();
    }
  });
});

// Owner decisions of 2026-10-03 (P4): the Swiss status on the review page, legacy values kept.
describe('the candidate’s Swiss status on the review page', () => {
  const labels = permitOptions('it');
  const permitQuestion = { id: 'work_permit', question: 'Hai la cittadinanza svizzera o un permesso svizzero valido oggi?', why: '', type: 'choice', options: labels, required: true };
  const notice = { id: 'notice', question: 'Preavviso?', why: '', type: 'text', options: [], required: false };
  const orderRef = () => store.db.collection('assisted_applications').doc(ORDER);
  const seed = async (draftExtra: Record<string, any>, flowPatch: Record<string, any> = {}) => {
    await orderRef().collection('ai_drafts').doc('current').set(draft(draftExtra));
    await orderRef().collection('automation').doc('flow').set(flowPatch, { merge: true });
  };
  const view = async () => (await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, deps())).body;
  const answer = (answers: Record<string, string>) => postAnswers(answers);

  it('shows a stored answer that is no option as the last option, and takes it back unchanged', async () => {
    await seed({ questions: [permitQuestion, notice] }, { answers: { work_permit: 'Permesso B in rinnovo' } });
    const body = await view();
    expect(body.questions[0].options).toEqual([...labels, 'Permesso B in rinnovo']);
    expect(body.answers.work_permit).toBe('Permesso B in rinnovo');
    expect(await answer({ work_permit: 'Permesso B in rinnovo', notice: '3 mesi' })).toMatchObject({ status: 200 });
    expect(store.read(`${BASE}/automation/flow`)?.answers).toEqual({ work_permit: 'Permesso B in rinnovo', notice: '3 mesi' });
    // Any other text is still no option.
    expect(await answer({ work_permit: 'Permesso B scaduto' })).toMatchObject({ status: 400, body: { fields: { work_permit: 'Scegli una delle opzioni.' } } });
  });

  it('shows a legacy answer as the option that names the same status', async () => {
    await seed({ questions: [permitQuestion] }, { answers: { work_permit: 'G' } });
    const body = await view();
    expect(body.questions[0].options).toEqual(labels);
    expect(body.answers.work_permit).toBe(labels[4]);
  });

  it('shows an e-mail application the fields its tailored CV prints, the permit as a closed list', async () => {
    await seed({ questions: [], channel: { type: 'email', label: 'E-mail', email: 'hr@clinica.ch' }, applicationEmail: { to: 'hr@clinica.ch', subject: 'x', body: 'y' } });
    const fields = Object.fromEntries((await view()).formAnswers.map((field: any) => [field.key, field]));
    for (const key of ['dateOfBirth', 'nationality', 'workPermit', 'availability', 'languages', 'linkedin']) expect([key, fields[key].inCv]).toEqual([key, true]);
    expect(fields.workPermit).toMatchObject({ editable: true, options: labels });
    expect(fields.salary.inCv).toBe(false);
  });

  it('says when the permit G is left out of the tailored CV', async () => {
    const tailored = { tailoredCv: { status: 'ready', pdfKey: `assisted-application-uploads/${ORDER}/ai-cv-r1-1.pdf`, language: 'it' }, questions: [] };
    await seed({ ...tailored, profile: { ...draft().profile, nationality: 'albanese' } }, { answers: { work_permit: labels[4] } });
    expect((await view()).tailoredCv.permitOmitted).toBe(true);
    await seed({ ...tailored, profile: { ...draft().profile, nationality: 'italiana' } });
    expect((await view()).tailoredCv.permitOmitted).toBe(false);
  });
});

// Close-out P8 (owner decisions of 2026-10-03): after the sending the candidate keeps the documents that
// left, and the letter and the tailored CV come as an editable Word copy, built at each request, never stored.
describe('the candidate keeps the documents', () => {
  const DAY = 86_400_000;
  const KEY = (name: string) => `assisted-application-uploads/${ORDER}/${name}`;
  const TAILORED = KEY('ai-cv-r1-1.pdf');
  const ORIGINAL = KEY(`${T0}-abc-cv.pdf`);
  // An invented nurse, as in the rest of this file.
  const profile = {
    fullName: 'Maria Rossi', email: 'maria@example.com', phone: '+41 91 123 45 67', location: 'Como', summary: 'Infermiera con 6 anni in medicina interna.',
    languages: [{ language: 'Italiano', level: 'madrelingua' }], skills: [], education: [], certifications: [],
    experience: [{ role: 'Infermiera', employer: 'Ospedale Esempio', location: 'Como', start: '2019', end: 'oggi', kind: 'job', highlights: ['Turni in medicina interna con 12 pazienti', 'Referente per la gestione del dolore'] }],
  };
  const cv = sanitizeTailoredCv({
    headline: 'Infermiera', summary: 'Infermiera con 6 anni in medicina interna.', competencies: [], skills: [],
    experience: [{ index: 0, bullets: [{ text: 'Turni in medicina interna con 12 pazienti', source: 0, requirement: 0 }] }],
  }, { profile, cvText: JSON.stringify(profile), language: 'it' });
  const keptDraft = (extra: Record<string, any> = {}) => draft({
    profile,
    language: 'it',
    questions: [],
    coverLetter: {
      subject: '', salutation: 'Gentili signore e signori,', paragraphs: ['ho lavorato & imparato <molto>.', 'Riga uno.\nRiga due.'], closing: 'Cordiali saluti',
      text: 'Gentili signore e signori,\n\nho lavorato & imparato <molto>.\n\nRiga uno.\nRiga due.\n\nCordiali saluti',
    },
    letterAddress: { contactPerson: '', streetAddress: 'Via Esempio 1', postalCode: '6900', location: 'Lugano' },
    tailoredCv: { status: 'ready', pdfKey: TAILORED, cv },
    ...extra,
  });
  // The Word copies are built in memory: no Storage call at all.
  const bucket = { file: vi.fn(() => { throw new Error('storage touched'); }) };
  const signUrl = vi.fn(async (key: string) => `https://signed.example/${key.split('/').pop()}`);
  const keptDeps = () => ({ ...deps(), bucket, signUrl });
  const orderRef = () => store.db.collection('assisted_applications').doc(ORDER);
  const seed = async ({ order = {}, flow = {}, draftExtra = {} }: { order?: Record<string, any>, flow?: Record<string, any>, draftExtra?: Record<string, any> } = {}) => {
    await orderRef().set({ cvStorageKey: ORIGINAL, ...order }, { merge: true });
    await orderRef().collection('automation').doc('flow').set(flow, { merge: true });
    await orderRef().collection('ai_drafts').doc('current').set(keptDraft(draftExtra));
  };
  const view = async (t = token()) => (await handleAssistedApplicationReview({ method: 'GET', query: { t } }, keptDeps())).body;
  const word = (file: unknown, t = token()) => handleAssistedApplicationReview({ method: 'GET', query: { t, file } }, keptDeps()) as Promise<any>;
  const texts = (buffer: Buffer) => paragraphInventory(entryData(readZip(buffer).find((entry: any) => entry.name === 'word/document.xml'), 1 << 24).toString('utf8'))
    .map((paragraph: any) => paragraph.text);
  const sentFiles = [
    { kind: 'letter', name: 'Lettera_di_presentazione_Maria_Rossi.pdf', key: KEY(`sent-r1-${T0}-letter.pdf`) },
    { kind: 'cv', name: 'CV_Maria_Rossi.pdf', key: TAILORED },
    { kind: 'documents', name: 'Allegati_Maria_Rossi.pdf', key: KEY(`sent-r1-${T0}-documents.pdf`) },
    { kind: 'cv', name: 'CV_altro.pdf', key: 'assisted-application-uploads/order_OTHER1/x.pdf' },
    { kind: 'cv', name: 'CV_esterno.pdf', key: 'https://evil.example/x.pdf' },
    { kind: 'evil', name: 'x.pdf', key: KEY('x.pdf') },
  ];

  beforeEach(() => {
    bucket.file.mockClear();
    signUrl.mockClear();
  });

  it('offers the Word copies during the review and builds them on request, storing nothing', async () => {
    await seed();
    expect((await view()).word).toEqual({ letter: true, cv: true });
    const before = { draft: store.read(`${BASE}/ai_drafts/current`), flow: store.read(`${BASE}/automation/flow`) };
    const letter = await word('letter.docx');
    expect(letter).toMatchObject({ status: 200, file: { contentType: DOCX_CONTENT_TYPE, fileName: 'Lettera_di_presentazione_Maria_Rossi.docx' } });
    expect(letter.body).toBeUndefined();
    const lines = texts(letter.file.buffer);
    expect(lines).toContain('ho lavorato & imparato <molto>.');
    expect(lines).toContain('Riga uno.\nRiga due.');
    // Before the sending, the day of the download.
    expect(lines.some((text: string) => text.includes(formatLetterDate('it', new Date(T0))))).toBe(true);
    expect(await word('cv.docx')).toMatchObject({ status: 200, file: { contentType: DOCX_CONTENT_TYPE, fileName: 'CV_Maria_Rossi.docx' } });
    expect(store.read(`${BASE}/ai_drafts/current`)).toEqual(before.draft);
    expect(store.read(`${BASE}/automation/flow`)).toEqual(before.flow);
    expect(bucket.file).not.toHaveBeenCalled();
  });

  it('builds the Word CV with the candidate’s corrections and line choices', async () => {
    const line = cv.experience?.[0]?.lines?.[0]?.id;
    expect(line).toBeTruthy();
    await seed({ flow: { formOverrides: { phone: '+41 91 000 00 00' }, cvChoices: { [line]: { use: 'own', text: 'Turni di notte in medicina interna e pronto soccorso' } }, cvChoicesRound: 1 } });
    const lines = texts((await word('cv.docx')).file.buffer);
    expect(lines.some((text: string) => text.includes('+41 91 000 00 00'))).toBe(true);
    expect(lines).toContain('Turni di notte in medicina interna e pronto soccorso');
  });

  it('answers 404 when there is nothing to build from, and only to a review link', async () => {
    await seed({ draftExtra: { tailoredCv: { status: 'fact_check_failed' } } });
    expect((await view()).word).toEqual({ letter: true, cv: false });
    expect(await word('cv.docx')).toMatchObject({ status: 404, body: { error: 'not_found' } });
    // A letter without paragraphs (older drafts): no copy.
    await orderRef().collection('ai_drafts').doc('current').set(draft());
    expect((await view()).word).toEqual({ letter: false, cv: false });
    expect(await word('letter.docx')).toMatchObject({ status: 404, body: { error: 'not_found' } });
    await seed();
    for (const file of ['x.docx', '', ['letter.docx', 'cv.docx']]) expect(await word(file)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    const followup = mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0, kind: 'followup' });
    expect(await word('letter.docx', followup)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    const forged = token().replace(/.$/, (char) => (char === '0' ? '1' : '0'));
    expect(await word('letter.docx', forged)).toMatchObject({ status: 403, body: { error: 'invalid_link' } });
    // A new round on its way: the round-1 draft is no copy of the current round.
    await orderRef().collection('automation').doc('flow').set({ round: 2, state: 'regenerating' }, { merge: true });
    expect(await word('letter.docx', token(2))).toMatchObject({ status: 404 });
    expect((await view(token(2))).word).toEqual({ letter: false, cv: false });
  });

  it('dates the Word letter of a sent application with the day it left', async () => {
    await seed({ order: { submittedAt: new Date(T0 - 5 * DAY) }, flow: { state: 'submitted' } });
    const dated = async () => texts((await word('letter.docx')).file.buffer).join('\n');
    expect(await dated()).toContain(formatLetterDate('it', new Date(T0 - 5 * DAY)));
    // The runner's record: the day the letter that left was built.
    await orderRef().collection('ai_drafts').doc('current').set({ sent: { at: T0 - 6 * DAY, files: [] } }, { merge: true });
    expect(await dated()).toContain(formatLetterDate('it', new Date(T0 - 6 * DAY)));
    expect(await dated()).not.toContain(formatLetterDate('it', new Date(T0)));
  });

  it('lists what really left, signed, from the order’s folder only', async () => {
    await seed({ flow: { state: 'submitted' }, draftExtra: { sent: { at: T0, channel: 'email', packaging: 'separate', files: sentFiles } } });
    const body = await view();
    expect(body.keptDocuments).toEqual({
      source: 'sent',
      whatsapp: false,
      files: [
        { kind: 'letter', name: 'Lettera_di_presentazione_Maria_Rossi.pdf', url: `https://signed.example/sent-r1-${T0}-letter.pdf`, word: ['letter.docx'], suggested: false },
        { kind: 'cvTailored', name: 'CV_Maria_Rossi.pdf', url: 'https://signed.example/ai-cv-r1-1.pdf', word: ['cv.docx'], suggested: false },
        { kind: 'documents', name: 'Allegati_Maria_Rossi.pdf', url: `https://signed.example/sent-r1-${T0}-documents.pdf`, word: [], suggested: false },
      ],
    });
    const signed = signUrl.mock.calls.map(([key]) => key);
    expect(signed).not.toContain('assisted-application-uploads/order_OTHER1/x.pdf');
    expect(signed).not.toContain('https://evil.example/x.pdf');
    // One signature per key and request: the tailored CV is the review's and a kept file.
    expect(signed.filter((key) => key === TAILORED)).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain('assisted-application-uploads/');
    // The candidate's own Word file with the adapted lines, recorded by its key.
    const inplace = { status: 'ready', docxKey: KEY('ai-cv-inplace-r1-1.docx') };
    await seed({ flow: { state: 'submitted' }, draftExtra: { tailoredCv: { status: 'ready', pdfKey: TAILORED, cv, inplace }, sent: { at: T0, files: [{ kind: 'cv', name: 'CV_Maria_Rossi.docx', key: inplace.docxKey }] } } });
    expect((await view()).keptDocuments.files).toEqual([{ kind: 'cvInplace', name: 'CV_Maria_Rossi.docx', url: 'https://signed.example/ai-cv-inplace-r1-1.docx', word: [], suggested: false }]);
  });

  it('keeps the stored letter and the CV that leaves for an older order, or a record it cannot sign', async () => {
    await seed({ flow: { state: 'submitted' } });
    expect((await view()).keptDocuments).toEqual({
      source: 'prepared',
      whatsapp: false,
      files: [
        { kind: 'letter', name: 'Lettera_di_presentazione_Maria_Rossi.pdf', url: 'https://signed.example/ai-cover-letter-r1-1.pdf', word: ['letter.docx'], suggested: false },
        { kind: 'cvTailored', name: 'CV_Maria_Rossi.pdf', url: 'https://signed.example/ai-cv-r1-1.pdf', word: ['cv.docx'], suggested: false },
      ],
    });
    // A record whose only file cannot be signed: the prepared files, not an empty block.
    await orderRef().collection('ai_drafts').doc('current').set({ sent: { at: T0, files: [{ kind: 'cv', name: 'CV.pdf', key: 'https://evil.example/x.pdf' }] } }, { merge: true });
    expect((await view()).keptDocuments).toMatchObject({ source: 'prepared', files: [{ kind: 'letter' }, { kind: 'cvTailored' }] });
    // The original chosen on the review page: named by the type of its bytes, as the runner sent it.
    await orderRef().set({ cvFileCheck: { key: ORIGINAL, verdict: 'ok', detectedType: 'docx' } }, { merge: true });
    await orderRef().collection('automation').doc('flow').set({ cvChoice: 'original' }, { merge: true });
    expect((await view()).keptDocuments.files[1]).toEqual({ kind: 'cvOriginal', name: 'CV_Maria_Rossi.docx', url: `https://signed.example/${T0}-abc-cv.pdf`, word: [], suggested: false });
  });

  // Owner decision 2026-10-03: in a WhatsApp application the candidate chooses the CV they send in the chat.
  it('offers a WhatsApp candidate the tailored CV, highlighted, and their own, and stores no choice', async () => {
    await seed({
      order: { submissionChannel: 'whatsapp', whatsappApplyUrl: 'https://prod.pastahr.com/api/v1/redirect/COFU2003?remote_job_id=167757' },
      flow: { state: 'submitted', cvChoice: 'original' },
      // Whatever a record says, no file left from us.
      draftExtra: { sent: { at: T0, channel: 'whatsapp', packaging: 'whatsapp', files: sentFiles } },
    });
    const before = { draft: store.read(`${BASE}/ai_drafts/current`), flow: store.read(`${BASE}/automation/flow`) };
    expect((await view()).keptDocuments).toEqual({
      source: 'prepared',
      whatsapp: true,
      files: [
        { kind: 'letter', name: 'Lettera_di_presentazione_Maria_Rossi.pdf', url: 'https://signed.example/ai-cover-letter-r1-1.pdf', word: ['letter.docx'], suggested: false },
        { kind: 'cvTailored', name: 'CV_Maria_Rossi.pdf', url: 'https://signed.example/ai-cv-r1-1.pdf', word: ['cv.docx'], suggested: true },
        { kind: 'cvOriginal', name: 'CV_Maria_Rossi.pdf', url: `https://signed.example/${T0}-abc-cv.pdf`, word: [], suggested: false },
      ],
    });
    expect(store.read(`${BASE}/ai_drafts/current`)).toEqual(before.draft);
    expect(store.read(`${BASE}/automation/flow`)).toEqual(before.flow);
    // A CV whose link cannot be made is not offered, and then nothing is left to choose between.
    const unsigned = await handleAssistedApplicationReview({ method: 'GET', query: { t: token() } }, {
      ...keptDeps(), signUrl: async (key: string) => (key === ORIGINAL ? null : `https://signed.example/${key.split('/').pop()}`),
    });
    expect(unsigned.body.keptDocuments.files.map((file: any) => [file.kind, file.suggested])).toEqual([['letter', false], ['cvTailored', false]]);
    // No tailored CV past the gate: the candidate's own, nothing to choose between.
    await orderRef().collection('ai_drafts').doc('current').set(keptDraft({ tailoredCv: { status: 'fact_check_failed' } }));
    expect((await view()).keptDocuments.files.map((file: any) => [file.kind, file.suggested])).toEqual([['letter', false], ['cvOriginal', false]]);
    // The page's words for both cases, in the four languages.
    for (const strings of [itCore, enCore, deCore, frCore] as Array<Record<string, string>>) {
      for (const key of ['introWhatsapp', 'introWhatsappChoice', 'suggested', 'cvTailored', 'cvOriginal']) expect(String(strings[`jobBoard.assisted.review.kept.${key}`] || '').trim()).not.toBe('');
    }
  });

  it('keeps nothing before the sending, and never takes a Word copy as the CV that leaves', async () => {
    await seed();
    expect((await view()).keptDocuments).toBeNull();
    expect(await handleAssistedApplicationReview({ method: 'POST', body: { t: token(), action: 'cv_choice', cvChoice: 'docx' } }, keptDeps()))
      .toMatchObject({ status: 400, body: { error: 'invalid_cv_choice' } });
  });

  it('answers a Word copy as a download no cache keeps, anything else as JSON', () => {
    const calls: unknown[] = [];
    const res: any = {
      set: (headers: unknown) => { calls.push(['set', headers]); return res; },
      status: (code: number) => { calls.push(['status', code]); return res; },
      send: (data: unknown) => { calls.push(['send', data]); return res; },
      json: (data: unknown) => { calls.push(['json', data]); return res; },
    };
    const buffer = Buffer.from('docx');
    sendReviewResponse(res, { status: 200, file: { buffer, contentType: DOCX_CONTENT_TYPE, fileName: 'CV_Maria_Rossi.docx' } });
    expect(calls).toEqual([
      ['set', { 'Content-Type': DOCX_CONTENT_TYPE, 'Content-Disposition': 'attachment; filename="CV_Maria_Rossi.docx"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }],
      ['status', 200],
      ['send', buffer],
    ]);
    calls.length = 0;
    sendReviewResponse(res, { status: 404, body: { ok: false, error: 'not_found' } });
    expect(calls).toEqual([['status', 404], ['json', { ok: false, error: 'not_found' }]]);
  });

  // The letter the candidate keeps stays the one that left: the owner's edit stops with the sending.
  it('refuses the owner’s edit of a draft whose application left, with its own code and message', async () => {
    const edit = { action: 'automationEditDraft', orderId: ORDER, emailSubject: 'Candidatura per il posto di infermiera' };
    await seed({ flow: { state: 'submitted' } });
    const before = store.read(`${BASE}/ai_drafts/current`);
    await expect(handleAutomationAdminAction(store.db, edit, 'owner@example.com', { runEffect, nowMs: T0 })).rejects.toMatchObject({ code: 'draft_submitted', status: 409 });
    expect(store.read(`${BASE}/ai_drafts/current`)).toEqual(before);
    // The queue tells Valerie why, in Italian.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'draft_submitted' }), { status: 409 })));
    try {
      await expect(runAutomationAdminAction({ getIdToken: async () => 'id-token' } as any, ORDER, 'automationEditDraft', edit))
        .rejects.toMatchObject({ code: 'draft_submitted', message: 'La candidatura è già stata inviata: la bozza non si può più modificare.' });
    } finally {
      vi.unstubAllGlobals();
    }
    // Before the sending the same edit goes through.
    await orderRef().collection('automation').doc('flow').set({ state: 'owner_review' }, { merge: true });
    await expect(handleAutomationAdminAction(store.db, edit, 'owner@example.com', { runEffect, nowMs: T0 })).resolves.toMatchObject({ ok: true });
  });

  // Owner decision 2026-10-05, «Fino a fine consenso»: a talent-pool order's link lasts as long as the consent.
  describe('the link of an order kept for the talent pool', () => {
    const consentToken = () => mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0 - 200 * DAY, untilConsentEnds: true });
    const at = (nowMs: number, t = consentToken()) => handleAssistedApplicationReview({ method: 'GET', query: { t } }, { ...keptDeps(), nowMs }) as Promise<any>;

    it('opens while the consent lasts, well beyond 30 days and the purge', async () => {
      await seed({ order: { talentPoolConsent: true, cvUploadedAt: new Date(T0 - 200 * DAY) }, flow: { state: 'submitted' } });
      const opened = await at(T0 + 400 * DAY);
      expect(opened.status).toBe(200);
      expect(opened.body.keptDocuments.files.length).toBeGreaterThan(0);
      expect((await word('cv.docx', consentToken())).status).toBe(200);
    });

    it('answers as an expired link once the consent is withdrawn, the documents are gone or the order is not kept', async () => {
      await seed({ order: { talentPoolConsent: true }, flow: { state: 'submitted' } });
      expect((await at(T0)).status).toBe(200);
      for (const order of [{ talentPoolConsent: false }, { talentPoolConsent: true, retentionPurgedAt: new Date(T0) }]) {
        await orderRef().set({ talentPoolConsent: true, retentionPurgedAt: null, ...order }, { merge: true });
        expect(await at(T0)).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
        const post = await handleAssistedApplicationReview({ method: 'POST', body: { t: consentToken(), action: 'approve' } }, keptDeps());
        expect(post).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
      }
      // The flow is no longer the sent one (or no longer there): the same answer.
      await orderRef().set({ talentPoolConsent: true, retentionPurgedAt: null }, { merge: true });
      await orderRef().collection('automation').doc('flow').set({ state: 'candidate_review' }, { merge: true });
      expect(await at(T0)).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
      await orderRef().collection('automation').doc('flow').delete();
      expect(await at(T0)).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
    });

    it('leaves every other link as it was: the expiry signed in it decides', async () => {
      // A consent given later does not stretch a link minted with an end.
      await seed({ order: { talentPoolConsent: true }, flow: { state: 'submitted' } });
      const ended = mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0 - 200 * DAY, ttlMs: 90 * DAY });
      expect(await at(T0, ended)).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
      // Without the consent an ordinary link opens until its expiry (the purge), nothing more is read.
      await orderRef().set({ talentPoolConsent: false }, { merge: true });
      const ordinary = mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: T0, ttlMs: 90 * DAY });
      expect((await at(T0 + 89 * DAY, ordinary)).status).toBe(200);
      expect(await at(T0 + 91 * DAY, ordinary)).toEqual({ status: 403, body: { ok: false, error: 'link_expired' } });
      // A follow-up link is never bound to the consent.
      expect(() => mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, kind: 'followup', untilConsentEnds: true })).toThrow('invalid_token_kind');
    });
  });
});
