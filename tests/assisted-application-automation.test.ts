import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

const rc = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async (key: string) => rc.values[key] || ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const {
  RUN_WATCHDOG_MS,
  applyAutomationEvent,
  claimWatchdogDispatch,
  computeDueAt,
  handleRunnerEvent,
  isAutomationEnabled,
  isAutomationEnabledFor,
  maybeStartAutomation,
  relaunchAuthorizedOwnerTakeover,
  parseAutomationFlag,
  runAutomationSweep,
  sweepStaleCandidateOrders,
  reconcilePortalRetrySchedule,
  reconcileFactRepairSchedule,
  startAutomation,
} = await import('../functions/src/assistedApplicationAutomation.js');
const { CANDIDATE_REMINDER_BEFORE_MS, CANDIDATE_REVIEW_MS, CANDIDATE_STALE_ARCHIVE_AFTER_MS, PORTAL_AUTO_RETRY_DELAYS_MS, URGENT_FIELD_DISPATCH_TIMEOUT_MS } = await import('../functions/src/assistedApplicationFlow.js');
const { autoRetryDelaysForFlow, portalAutoRetryAttemptsRemaining, portalRetryDueAt } = await import('../functions/src/assistedApplicationPortalRetryPolicy.js');
const { draftRetryDueAt } = await import('../functions/src/assistedApplicationDraftRetryPolicy.js');
const { candidateQuestionAnswerKey, rememberCandidateAnswerHistory } = await import('../functions/src/assistedApplicationCandidateEdits.js');
const { saveAnswersWithCv } = await import('../functions/src/assistedApplicationCvCommit.js');
const { answerConfirmationSnapshotsFor } = await import('../functions/src/assistedApplicationAnswerEvidence.js');
const { automationEmailKey, runAutomationEffect } = await import('../functions/src/assistedApplicationAutomationEffects.js');
const { boundRunnerEvent, MAX_RUNNER_EVENT_BYTES, MAX_RUNNER_EVENT_QUESTION_DETAILS, questionDetailsForEvent } = await import('../scripts/assisted-application/lib/question-details.mjs');
const { getAccountFailure, serializeAccountFailure, submissionGuard } = await import('../functions/src/assistedApplicationSubmissionGuard.js');
const { handleAuth, portalQuestionKey, verifyAccount } = await import('../scripts/assisted-application/lib/portal/portal.mjs');

const T0 = Date.UTC(2026, 8, 30, 8, 0, 0);
const ORDER = 'order_ABC123';
const ORDER_PATH = `assisted_applications/${ORDER}`;
const CV_KEY = `assisted-application-uploads/${ORDER}/1-cv.pdf`;

function paidOrder(extra: Record<string, any> = {}) {
  return {
    orderId: ORDER,
    paymentStatus: 'paid',
    submissionStatus: 'ready_for_manual_submission',
    jobTitle: 'Infermiere',
    companyName: 'Ospedale',
    locale: 'it',
    applicantEmail: 'candidate@example.test',
    cvStorageKey: CV_KEY,
    cvFileCheck: { key: CV_KEY, verdict: 'ok', detectedType: 'pdf' },
    ...extra,
  };
}

const readyDraft = (round = 1) => ({
  status: 'ready',
  round,
  verdict: 'good',
  job: { source: 'job_detail', title: 'Infermiere' },
  channel: { type: 'lever', label: 'Lever' },
  factCheck: { ok: true, unsupported: [] },
  questions: [],
});

let store: ReturnType<typeof createMemoryFirestore>;
let effects: any[];
const runEffect = vi.fn(async (context: any) => {
  effects.push(context.effect);
  return { ok: true };
});

// The commit guard reads the wall clock (`retentionWriteAllowed(…, Date.now())`): an order past its 90 days takes no
// write. The orders here are dated T0, so the clock stands at T0 too, or the suite expires 90 days after it.
beforeEach(() => { vi.useFakeTimers({ now: T0, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  store = createMemoryFirestore({ [ORDER_PATH]: paidOrder() });
  effects = [];
  runEffect.mockClear();
  rc.values = {};
});

describe('provider recovery proof in CI', () => {
  it('executes the deterministic pre-click recovery invariants', async () => {
    await expect(import('../scripts/assisted-application/verify-provider-recovery.mjs')).resolves.toBeDefined();
  });
});

describe('starting the flow', () => {
  it('does not reuse an opaque legacy answer without its confirmed source', async () => {
    const userId = 'candidate-1';
    const question = { id: 'work_permit', question: 'Hai un permesso svizzero?', type: 'text' };
    const key = candidateQuestionAnswerKey(question);
    store = createMemoryFirestore({
      [ORDER_PATH]: paidOrder({ userId }),
      [`user_cv_profiles/${userId}`]: { applicationQuestionAnswers: { [key]: 'Permit G' } },
    });

    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });

    expect(store.read(`${ORDER_PATH}/automation/flow`)?.questionAnswers).toEqual({});
  });

  it('persists a typed answer only when its confirmed source is complete', async () => {
    const userId = 'candidate-1';
    const question = { id: 'work_permit', question: 'Hai un permesso svizzero?', type: 'text' };
    const key = candidateQuestionAnswerKey(question);
    const order = paidOrder({ userId, jobUrl: 'https://jobs.example.test/roles/permit', cvUploadedAt: T0 });
    const flow = { state: 'submitted', round: 1, answers: {}, questionAnswers: { legacy_unverified: 'Yes' } };
    const draft = { round: 1, cvKey: order.cvStorageKey, questions: [question] };
    store = createMemoryFirestore({
      [ORDER_PATH]: order,
      [`${ORDER_PATH}/automation/flow`]: flow,
      [`${ORDER_PATH}/ai_drafts/current`]: draft,
      [`user_cv_profiles/${userId}`]: { status: 'ready', profile: { languages: [] } },
    });

    await saveAnswersWithCv({
      db: store.db,
      bucket: null,
      orderId: ORDER,
      order,
      flow,
      draft,
      answers: { work_permit: 'Permit G' },
      answerQuestionSnapshots: answerConfirmationSnapshotsFor({ userId, orderId: ORDER, order, flow, questions: [question], draft, nowMs: T0 }),
      answerActor: 'candidate',
      nowMs: T0,
    });

    const profile = store.read(`user_cv_profiles/${userId}`);
    expect(profile).toMatchObject({ applicationQuestionAnswers: { [key]: 'Permit G' } });
    expect(profile.applicationQuestionAnswerEvidence[key]).toMatchObject({
      key, category: 'work_authorization', scope: 'job',
      provenance: { actor: 'candidate', userId, orderId: ORDER, round: 1 },
    });
    expect(store.read(`${ORDER_PATH}/automation/flow`).questionAnswers).toEqual({ [key]: 'Permit G' });
  });

  it('starts only when the flag is on and a CV has just been verified', async () => {
    const before = paidOrder({ cvFileCheck: null });
    const after = paidOrder();
    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'false';
    expect(await maybeStartAutomation(before, after, ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ skipped: 'automation_disabled' });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toBeUndefined();

    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'true';
    expect(await maybeStartAutomation(after, after, ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ skipped: 'no_new_cv' });
    expect(await maybeStartAutomation(before, after, ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ started: true });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'drafting', round: 1, dispatch: { mode: 'draft', attempts: 1 } });
    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'drafting', automationDueAt: T0 + RUN_WATCHDOG_MS });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'cv_verified' }]);

    // A second verified CV write never restarts a live flow.
    expect(await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 + 1 })).toMatchObject({ skipped: 'already_started_or_ineligible' });
  });

  // Owner rule of 2027-01-01: no format stops an order, and an unreadable CV asks for another one instead of losing it.
  it.each(['jpg', 'heic', 'odt', 'rtf', 'bin'])('starts on a CV of any format: %s', async (detectedType) => {
    const key = `assisted-application-uploads/${ORDER}/1-cv.${detectedType}`;
    store = createMemoryFirestore({ [ORDER_PATH]: paidOrder({ cvStorageKey: key, cvFileCheck: { key, verdict: 'ok', detectedType } }) });
    expect(await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 })).toMatchObject({ started: true });
  });

  it('asks for another CV when nothing can be read in the first, and starts again by itself with it', async () => {
    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'true';
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    expect(store.read(ORDER_PATH)?.automationNeedsCv).toBe(false);
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_failed', error: 'cv_unreadable:heic' }, runEffect, nowMs: T0 + 1000 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'owner_takeover', draftFailureKind: 'cv_unreadable' });
    // The order keeps its file, and its page may take another.
    expect(store.read(ORDER_PATH)).toMatchObject({ automationNeedsCv: true, cvStorageKey: CV_KEY, paymentStatus: 'paid' });
    effects = [];

    // The same CV, or one still to be checked, restarts nothing.
    const stopped = store.read(ORDER_PATH)!;
    expect(await maybeStartAutomation(stopped, stopped, ORDER, { db: store.db, runEffect, nowMs: T0 + 2000 })).toMatchObject({ skipped: 'no_new_cv' });
    const key = `assisted-application-uploads/${ORDER}/2-cv.pdf`;
    const replaced = { ...stopped, cvStorageKey: key };
    expect(await maybeStartAutomation(stopped, replaced, ORDER, { db: store.db, runEffect, nowMs: T0 + 2000 })).toMatchObject({ skipped: 'no_new_cv' });

    const checked = { ...replaced, cvFileCheck: { key, verdict: 'ok', detectedType: 'pdf' } };
    await store.db.collection('assisted_applications').doc(ORDER).set(checked);
    expect(await maybeStartAutomation(replaced, checked, ORDER, { db: store.db, runEffect, nowMs: T0 + 3000 })).toMatchObject({ started: true });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'drafting' });
    expect(store.read(ORDER_PATH)?.automationNeedsCv).toBe(false);
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'cv_verified' }]);
  });

  it('never restarts a takeover for another reason because a CV arrived', async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_failed', error: 'cv_unavailable:not_found' }, runEffect, nowMs: T0 + 1000 });
    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'owner_takeover', automationNeedsCv: false });
    expect(await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 + 2000, reason: 'cv_verified' })).toMatchObject({ skipped: 'already_started_or_ineligible' });
  });

  it('reopens a withdrawn flow only after an explicit owner CV-replacement marker', async () => {
    const oldKey = CV_KEY;
    const newKey = `assisted-application-uploads/${ORDER}/reopen-eliana-cv-20261105.pdf`;
    const answeredQuestion = { id: 'permit_before', question: 'Which permit do you hold?', type: 'choice', options: ['Permit G', 'Permit B'] };
    const candidateAnswerHistory = rememberCandidateAnswerHistory({ questions: [answeredQuestion],
      changed: { [answeredQuestion.id]: 'Permit G' }, round: 2, confirmedAt: T0 - 1, actor: 'candidate' });
    const before = paidOrder({
      cvStorageKey: oldKey,
      cvFileCheck: { key: oldKey, verdict: 'ok', detectedType: 'pdf' },
      submissionStatus: 'withdrawn',
      automationState: 'withdrawn',
      withdrawnAt: T0 - 1,
    });
    const after = {
      ...before,
      cvStorageKey: newKey,
      cvFileCheck: { key: newKey, verdict: 'ok', detectedType: 'pdf' },
      submissionStatus: 'in_progress',
      automationState: undefined,
      reopenAfterWithdrawal: { status: 'pending', requestId: 'eliana-cv-20261105', cvSha256: 'sha256' },
    };
    store = createMemoryFirestore({
      [ORDER_PATH]: after,
      [`${ORDER_PATH}/automation/flow`]: {
        state: 'withdrawn', round: 2, heldBy: [], feedback: [{ round: 2, text: 'old feedback' }],
        history: [{ at: T0 - 1, event: 'candidate_withdraw', state: 'withdrawn' }],
        candidateAnswerHistory,
      },
    });
    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'true';

    const result = await maybeStartAutomation(before, after, ORDER, { db: store.db, runEffect, nowMs: T0 });

    expect(result).toMatchObject({ started: true });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({
      state: 'drafting', round: 3, feedback: [], dispatch: { mode: 'draft', round: 3, reason: 'owner_reopen_after_withdrawal' },
      candidateAnswerHistory,
    });
    expect(store.list(`${ORDER_PATH}/events/`).map((path) => store.read(path))).toEqual(
      expect.arrayContaining([expect.objectContaining({ eventType: 'start:owner_reopen_after_withdrawal', round: 3 })]),
    );
    expect(store.read(ORDER_PATH)).toMatchObject({
      automationState: 'drafting',
      reopenAfterWithdrawal: { status: 'started', requestId: 'eliana-cv-20261105' },
    });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'owner_reopen_after_withdrawal' }]);
  });

  it('automates only the orders the flag names during the trial run', async () => {
    expect(parseAutomationFlag(' TRUE ')).toMatchObject({ all: true });
    expect(parseAutomationFlag('false').orders.size + parseAutomationFlag('').orders.size).toBe(0);
    expect([...parseAutomationFlag('order_A, order_B  order_C').orders]).toEqual(['order_A', 'order_B', 'order_C']);

    const before = paidOrder({ cvFileCheck: null });
    const after = paidOrder();
    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'order_OTHER';
    expect(await isAutomationEnabled()).toBe(true);
    expect(await isAutomationEnabledFor(ORDER)).toBe(false);
    expect(await maybeStartAutomation(before, after, ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ skipped: 'automation_disabled' });

    rc.values.ASSISTED_APPLICATION_AUTOMATION = `order_OTHER,${ORDER}`;
    expect(await isAutomationEnabledFor(ORDER)).toBe(true);
    expect(await maybeStartAutomation(before, after, ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ started: true });

    // A Remote Config error is "off" for everyone.
    expect(await isAutomationEnabled(async () => { throw new Error('rc_down'); })).toBe(false);
    expect(await isAutomationEnabledFor(ORDER, async () => { throw new Error('rc_down'); })).toBe(false);
  });

  it('refuses unpaid, closed or unverified orders', async () => {
    store = createMemoryFirestore({ [ORDER_PATH]: paidOrder({ submissionStatus: 'submitted' }) });
    rc.values.ASSISTED_APPLICATION_AUTOMATION = 'true';
    expect(await maybeStartAutomation(null, paidOrder({ submissionStatus: 'submitted' }), ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ skipped: 'order_closed' });
    expect(await maybeStartAutomation(null, paidOrder({ paymentStatus: 'pending' }), ORDER, { db: store.db, runEffect, nowMs: T0 })).toMatchObject({ skipped: 'not_paid' });
  });
});

describe('applying events', () => {
  beforeEach(async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    effects = [];
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
  });

  it('runs the draft again after a transient Codex failure, counting the attempt', async () => {
    const result = await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_failed', round: 1, error: 'codex auth broker rejected the request' }, actor: 'runner', runEffect, nowMs: T0 + 1000 });
    expect(result.ok).toBe(true);
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'drafting', dispatch: { mode: 'draft', attempts: 2, reason: 'transient_retry' } });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'transient_retry', attempts: 2 }]);
  });

  it('moves the flow, mirrors the clock on the order and runs the effects', async () => {
    const result = await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, actor: 'runner', runEffect, nowMs: T0 + 1000 });
    expect(result).toMatchObject({ ok: true, fromState: 'drafting' });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'candidate_review', deadlineAt: T0 + 1000 + CANDIDATE_REVIEW_MS });
    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'candidate_review', automationDueAt: T0 + 1000 + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS });
    expect(effects).toEqual([{ type: 'email', kind: 'candidate_review', held: false, round: 1 }]);
    const audit = store.list(`${ORDER_PATH}/events/`).map((path) => store.read(path));
    expect(audit.some((entry) => entry?.eventType === 'draft_ready' && entry?.toState === 'candidate_review')).toBe(true);
  });

  it('ignores a runner event of a superseded round', async () => {
    const result = await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 2 }, runEffect, nowMs: T0 });
    expect(result).toMatchObject({ ok: false, ignored: 'stale_round' });
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.state).toBe('drafting');
  });

  it('applies a runner event document exactly once', async () => {
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({ type: 'draft_ready', round: 1 });
    const data = store.read(ref.path);
    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({ ok: true });
    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({ ignored: 'already_applied' });
    expect(store.read(ref.path)).toMatchObject({ result: 'applied' });
    expect(effects.filter((effect) => effect.kind === 'candidate_review')).toHaveLength(1);
  });

  it('passes portal documents from the runner to the candidate hold', async () => {
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    await flowRef.set({
      state: 'submitting',
      round: 1,
      heldBy: [],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set({
      ...readyDraft(),
      questions: [{ id: 'portal_question', question: 'Qual è la risposta?', type: 'text', required: true }],
      requiredDocuments: [{ id: 'portal_certificate', label: 'Certificato', kind: 'certificate', required: true }],
    });
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({
      type: 'submit_needs_candidate',
      round: 1,
      questions: [{ id: 'portal_question' }],
      documents: ['portal_certificate'],
    });
    const data = store.read(ref.path);

    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({
      ok: true,
      flow: { state: 'needs_candidate_action', heldBy: ['question:portal_question', 'document:portal_certificate'] },
    });
  });

  it('holds a runner question absent from the draft for four-hour operator review without a candidate-action email', async () => {
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    await flowRef.set({
      state: 'submitting', round: 1, heldBy: [],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({
      type: 'submit_needs_candidate', round: 1,
      questions: [{ id: 'unpersisted_portal_question' }], documents: [],
    });

    const result = await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data: store.read(ref.path), runEffect, nowMs: T0 });
    expect(result).toMatchObject({
      ok: true,
      flow: {
        state: 'operator_expedited_review',
        heldBy: ['unpredicted_ats_field'],
        deadlineAt: T0 + URGENT_FIELD_DISPATCH_TIMEOUT_MS,
      },
    });
    expect(effects).toEqual([]);
    expect(effects).not.toContainEqual(expect.objectContaining({ kind: 'candidate_action_needed' }));
  });

  it('passes portal question details so regenerated ids can reuse a known answer', async () => {
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    await flowRef.set({
      state: 'submitting',
      round: 1,
      heldBy: [],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set({
      ...readyDraft(),
      portalAnswers: { answers: [{ question: 'Disponibilità', semanticKey: 'availability', answer: 'Sì' }] },
    });
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({
      type: 'submit_needs_candidate',
      round: 1,
      questions: [{ id: 'regenerated_question' }],
      questionDetails: [{ id: 'regenerated_question', question: 'Disponibilità', semanticKey: 'availability' }],
      documents: [],
    });
    const data = store.read(ref.path);

    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({
      ok: true,
      flow: { state: 'submitting', dispatch: { mode: 'submit', attempts: 2, reason: 'existing_candidate_answers' } },
    });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
  });

  it('uses the persisted full draft contract when the event byte budget omits a question descriptor', async () => {
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    await flowRef.set({
      state: 'submitting', round: 1, heldBy: [],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set({
      ...readyDraft(),
      questions: [{ id: 'regenerated_question', question: 'Disponibilità', semanticKey: 'availability', type: 'text' }],
      portalAnswers: { answers: [{ question: 'Disponibilità', semanticKey: 'availability', answer: 'Sì' }] },
    });
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({
      type: 'submit_needs_candidate', round: 1,
      questions: [{ id: 'regenerated_question' }], documents: [],
    });
    const data = store.read(ref.path);

    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({
      ok: true,
      flow: { state: 'submitting', dispatch: { mode: 'submit', attempts: 2, reason: 'existing_candidate_answers' } },
    });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
  });

  it('recognizes ATS answer memory for a translated question when the runner reports the source label', async () => {
    const userId = 'candidate-translated-question';
    const nativeQuestion = {
      id: 'region_native', source: 'portal', question: 'Welche Region ist dein Herkunftskanton?',
      applicationQuestion: 'Welche Region ist dein Herkunftskanton?', type: 'text', required: true,
    };
    const translatedQuestion = {
      id: 'region_candidate', source: 'portal',
      question: 'Qual è la tua regione di provenienza?',
      applicationQuestion: 'Welche Region ist dein Herkunftskanton?',
      applicationQuestionLocale: 'de', localizationStatus: 'translated', type: 'text', required: true,
    };
    const order = paidOrder({ userId, jobId: 'job', jobUrl: 'https://jobs.example.test/roles/job' });
    await store.db.collection('assisted_applications').doc(ORDER).set(order, { merge: true });
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    const sourceFlow = {
      state: 'submitting',
      round: 1,
      answers: {},
      heldBy: [],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    };
    await flowRef.set(sourceFlow);
    const draftRef = store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current');
    const sourceDraft = {
      ...readyDraft(),
      cvKey: order.cvStorageKey,
      questions: [nativeQuestion],
    };
    await draftRef.set(sourceDraft);
    await saveAnswersWithCv({
      db: store.db,
      bucket: null,
      orderId: ORDER,
      order,
      flow: sourceFlow,
      draft: sourceDraft,
      answers: { [nativeQuestion.id]: 'Soletta' },
      answerQuestionSnapshots: answerConfirmationSnapshotsFor({
        userId, orderId: ORDER, order, flow: sourceFlow, questions: [nativeQuestion], draft: sourceDraft, nowMs: T0,
      }),
      answerSnapshotQuestions: [nativeQuestion],
      answerActor: 'candidate',
      nowMs: T0,
    });
    await draftRef.set({ questions: [translatedQuestion] }, { merge: true });
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const runnerQuestionId = 'region_runner';
    const runnerQuestionDetails = questionDetailsForEvent([{
      ...translatedQuestion,
      id: runnerQuestionId,
    }], portalQuestionKey);
    expect(runnerQuestionDetails[0]).toMatchObject({
      source: 'portal',
      question: 'Qual è la tua regione di provenienza?',
      applicationQuestion: 'Welche Region ist dein Herkunftskanton?',
      required: true,
    });
    const ref = await events.add({
      type: 'submit_needs_candidate',
      round: 1,
      questions: [{ id: runnerQuestionId }],
      questionDetails: runnerQuestionDetails,
      documents: [],
    });
    const data = store.read(ref.path);

    expect(await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({
      ok: true,
      flow: { state: 'submitting', dispatch: { mode: 'submit', attempts: 2, reason: 'existing_candidate_answers' } },
    });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
  });

  it('keeps portal versus matcher provenance in bounded question descriptors', () => {
    const [portal, matcher, untrusted] = questionDetailsForEvent([
      { id: 'portal_q', source: 'portal', question: 'Do you hold a passport?', type: 'text' },
      { id: 'match_q', source: 'match', question: 'Describe your experience.', type: 'text' },
      { id: 'other_q', source: 'owner', question: 'Internal note', type: 'text' },
    ]);
    expect(portal.source).toBe('portal');
    expect(matcher.source).toBe('match');
    expect(untrusted.source).toBeUndefined();
  });

  it('preserves answer constraints in runner question descriptors', () => {
    const question = {
      id: 'bounded_contract', source: 'portal', question: 'Translated prompt', applicationQuestion: 'Native prompt',
      why: 'A synthetic explanation', type: 'text', required: true,
      validation: { minLength: 2, maxLength: 40, pattern: '^[A-Z]+$' },
      minLength: 2, maxLength: 40, pattern: '^[A-Z]+$', requiresAffirmativeConsent: true,
    };

    expect(questionDetailsForEvent([question])[0]).toMatchObject({
      why: question.why,
      type: 'text',
      required: true,
      validation: question.validation,
      minLength: 2,
      maxLength: 40,
      pattern: question.pattern,
      requiresAffirmativeConsent: true,
    });
    expect(questionDetailsForEvent([{ ...question, required: false }])[0].required).toBe(false);
  });

  it('preserves semantic identity when the ATS option catalogue exceeds the event descriptor limit', () => {
    const applicationOptions = Array.from({ length: 41 }, (_, index) => `Native option ${index}`);
    const sourceQuestion = {
      id: 'choice_native', source: 'portal', question: 'Choose a region', applicationQuestion: 'Choose a region',
      type: 'choice', required: true, options: applicationOptions, applicationOptions,
    };
    const translatedQuestion = {
      ...sourceQuestion,
      id: 'choice_candidate',
      question: 'Scegli una regione',
      options: applicationOptions.map((_, index) => `Opzione ${index}`),
      localizationStatus: 'translated',
    };
    const descriptor = questionDetailsForEvent([translatedQuestion], portalQuestionKey)[0];

    expect(descriptor.applicationOptions).toHaveLength(40);
    expect(descriptor.applicationOptionsFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(candidateQuestionAnswerKey(translatedQuestion)).toBe(candidateQuestionAnswerKey(sourceQuestion));
    expect(candidateQuestionAnswerKey(descriptor)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('preserves long-prompt and option fingerprints when a bounded descriptor is serialized twice', () => {
    const applicationQuestion = `Native prompt ${'specific details '.repeat(20)}`;
    const applicationOptions = Array.from({ length: 41 }, (_, index) => `Native option ${index}`);
    const sourceQuestion = {
      id: 'bounded_twice', source: 'portal', question: 'Prompto tradotto', applicationQuestion,
      type: 'choice', required: true, options: applicationOptions.map((_, index) => `Opzione ${index}`), applicationOptions,
    };
    const first = questionDetailsForEvent([sourceQuestion], portalQuestionKey)[0];
    const second = questionDetailsForEvent([first], portalQuestionKey)[0];

    expect(first.questionIdentityFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(first.applicationOptionsFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(second.questionIdentityFingerprint).toBe(first.questionIdentityFingerprint);
    expect(second.applicationOptionsFingerprint).toBe(first.applicationOptionsFingerprint);
    expect(candidateQuestionAnswerKey(second)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('keeps a fingerprint when truncation ends with whitespace', () => {
    const applicationQuestion = `${'N'.repeat(239)} tail text`;
    const sourceQuestion = {
      id: 'bounded_whitespace', source: 'portal', question: 'Prompto tradotto', applicationQuestion,
      type: 'text', required: true,
    };
    const first = questionDetailsForEvent([sourceQuestion], portalQuestionKey)[0];
    const second = questionDetailsForEvent([first], portalQuestionKey)[0];

    expect(applicationQuestion.length).toBeGreaterThan(240);
    expect(first.applicationQuestion).toHaveLength(240);
    expect(first.applicationQuestion.endsWith(' ')).toBe(true);
    expect(first.questionIdentityFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(second.questionIdentityFingerprint).toBe(first.questionIdentityFingerprint);
    expect(candidateQuestionAnswerKey(second)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('fingerprints the full option list before truncation even when the first 40 contain a duplicate', () => {
    const applicationOptions = Array.from({ length: 39 }, (_, index) => `Native option ${index}`);
    applicationOptions.push(applicationOptions[0], 'Unique option beyond descriptor limit');
    const sourceQuestion = {
      id: 'duplicate_before_tail', source: 'portal', question: 'Choose a region', applicationQuestion: 'Choose a region',
      type: 'choice', required: true, options: applicationOptions, applicationOptions,
    };
    const descriptor = questionDetailsForEvent([sourceQuestion], portalQuestionKey)[0];

    expect(applicationOptions).toHaveLength(41);
    expect(new Set(applicationOptions).size).toBe(40);
    expect(descriptor.applicationOptions).toHaveLength(40);
    expect(descriptor.applicationOptionsFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(candidateQuestionAnswerKey(descriptor)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('keeps a maximum runner event under its aggregate byte budget with 40-entry option arrays', () => {
    const maxText = '😀'.repeat(120);
    const maxOption = index => `${'😀'.repeat(79)}${String(index).padStart(2, '0')}`;
    const optionList = Array.from({ length: 40 }, (_, index) => maxOption(index));
    const questions = Array.from({ length: MAX_RUNNER_EVENT_QUESTION_DETAILS }, (_, index) => ({
      id: `question_${String(index).padStart(2, '0')}`,
      source: 'portal', question: maxText, applicationQuestion: maxText,
      context: maxText, section: maxText, autocomplete: '😀'.repeat(50), type: 'choice',
      options: optionList, applicationOptions: optionList,
    }));
    const event = {
      type: 'submit_needs_candidate', round: 1, mode: 'submit', createdAt: T0, runId: 'probe',
      questions: questions.map(({ id }) => ({ id })), documents: [],
    };
    const details = questionDetailsForEvent(questions, () => '😀'.repeat(500));
    const bounded = boundRunnerEvent({ ...event, questionDetails: details });
    const bytes = Buffer.byteLength(JSON.stringify(bounded), 'utf8');

    expect(details).toHaveLength(MAX_RUNNER_EVENT_QUESTION_DETAILS);
    expect(bounded.questionDetails.length).toBeLessThan(details.length);
    expect(bytes).toBeLessThanOrEqual(MAX_RUNNER_EVENT_BYTES);
    expect(bounded.questions).toHaveLength(MAX_RUNNER_EVENT_QUESTION_DETAILS);

    const overLimitArrays = boundRunnerEvent({
      ...event,
      questions: Array.from({ length: MAX_RUNNER_EVENT_QUESTION_DETAILS + 5 }, (_, index) => ({ id: `q${index}` })),
      documents: Array.from({ length: MAX_RUNNER_EVENT_QUESTION_DETAILS + 5 }, (_, index) => ({ id: `d${index}` })),
      questionDetails: details,
    });
    expect(overLimitArrays.questions).toHaveLength(MAX_RUNNER_EVENT_QUESTION_DETAILS);
    expect(overLimitArrays.documents).toHaveLength(MAX_RUNNER_EVENT_QUESTION_DETAILS);
  });

  it('preserves semantic identity when the ATS prompt exceeds the event descriptor limit', () => {
    const applicationQuestion = 'Bitte wählen Sie die gewünschte Region für Ihre Bewerbung aus und geben Sie weitere Details an. '.repeat(4);
    const sourceQuestion = {
      id: 'long_native', source: 'portal', question: applicationQuestion, applicationQuestion,
      type: 'text', required: true,
    };
    const translatedQuestion = {
      ...sourceQuestion,
      id: 'long_candidate',
      question: 'Seleziona la regione desiderata per la candidatura e aggiungi i dettagli richiesti.',
      localizationStatus: 'translated',
    };
    const descriptor = questionDetailsForEvent([translatedQuestion], portalQuestionKey)[0];

    expect(descriptor.applicationQuestion).toHaveLength(240);
    expect(descriptor.questionIdentityFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(candidateQuestionAnswerKey(translatedQuestion)).toBe(candidateQuestionAnswerKey(sourceQuestion));
    expect(candidateQuestionAnswerKey(descriptor)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('does not classify a truncated conditional workload question as a portable preference', () => {
    const applicationQuestion = `What is your desired workload? ${'additional context '.repeat(12)}currently required`;
    const sourceQuestion = {
      id: 'conditional_workload', source: 'portal', question: applicationQuestion, applicationQuestion,
      type: 'number', required: true,
    };
    const translatedQuestion = {
      ...sourceQuestion,
      id: 'conditional_workload_candidate',
      question: `Qual è il tuo grado di occupazione? ${'contesto aggiuntivo '.repeat(12)}attualmente richiesto`,
      localizationStatus: 'translated',
    };
    const descriptor = questionDetailsForEvent([translatedQuestion], portalQuestionKey)[0];

    expect(descriptor.questionIdentityFingerprint).toMatch(/^v1_[a-z0-9]+$/);
    expect(candidateQuestionAnswerKey(sourceQuestion)).not.toBe('preference_workload_percentage_v1');
    expect(candidateQuestionAnswerKey(descriptor)).toBe(candidateQuestionAnswerKey(sourceQuestion));
  });

  it('relaunches exactly one explicitly authorised approved owner-takeover round', async () => {
    const flowRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow');
    await flowRef.set({
      state: 'owner_takeover',
      round: 1,
      heldBy: ['portal:account'],
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft(1));

    const result = await relaunchAuthorizedOwnerTakeover({
      db: store.db,
      orderId: ORDER,
      authorizedOrderId: ORDER,
      runEffect,
      nowMs: T0,
    });
    expect(result).toMatchObject({ ok: true, flow: { state: 'submitting', round: 1 } });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'owner_retry' }]);

    const second = await relaunchAuthorizedOwnerTakeover({
      db: store.db,
      orderId: ORDER,
      authorizedOrderId: ORDER,
      runEffect,
      nowMs: T0 + 1,
    });
    expect(second).toMatchObject({ ok: false, ignored: 'not_retryable' });
    expect(effects).toHaveLength(1);
  });

  it('fails closed for an unauthorised order and for a draft-only round', async () => {
    const unauthorised = await relaunchAuthorizedOwnerTakeover({
      db: store.db,
      orderId: ORDER,
      authorizedOrderId: 'order_OTHER',
      runEffect,
      nowMs: T0,
    });
    expect(unauthorised).toEqual({ ok: false, ignored: 'order_not_authorized' });
    expect(effects).toEqual([]);

    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
      state: 'owner_takeover',
      round: 1,
      heldBy: ['owner'],
      dispatch: { mode: 'draft', round: 1, attempts: 1 },
    });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft(1));
    const draftOnly = await relaunchAuthorizedOwnerTakeover({
      db: store.db,
      orderId: ORDER,
      authorizedOrderId: ORDER,
      runEffect,
      nowMs: T0,
    });
    expect(draftOnly).toMatchObject({ ok: false, ignored: 'not_approved' });
    expect(effects).toEqual([]);
  });

  it('never leaves an event marked applied when its transition failed: the redelivery applies it', async () => {
    const events = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events');
    const ref = await events.add({ type: 'draft_ready', round: 1 });
    const data = store.read(ref.path);
    let failures = 1;
    const flaky = {
      ...store.db,
      runTransaction: async (callback: any) => {
        if (failures-- > 0) throw new Error('transaction aborted');
        return store.db.runTransaction(callback);
      },
    };
    await expect(handleRunnerEvent({ db: flaky, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).rejects.toThrow('transaction aborted');
    expect(store.read(ref.path)?.appliedAt).toBeUndefined();
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.state).toBe('drafting');
    expect(await handleRunnerEvent({ db: flaky, orderId: ORDER, eventRef: ref, data, runEffect, nowMs: T0 })).toMatchObject({ ok: true });
    expect(store.read(ref.path)).toMatchObject({ appliedAt: T0, result: 'applied' });
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.state).toBe('candidate_review');
  });
});

// Owner decision 2026-11-11: the automatic refund of a closed ad holds only for an order under the older Terms
// (this order has no mandate v3). An order under the new Terms is never refunded by the effect:
// assisted-application-no-refund-after-start.test.ts.
describe('closed ad refund', () => {
  it('sends the "refunded" e-mail only after the refund went through, retrying a failed one', async () => {
    const sent: string[] = [];
    const sendNotification = vi.fn(async (args: any) => {
      sent.push(args.key);
      return { ok: true, key: args.key };
    });
    let refundOk = false;
    const issueRefund = vi.fn(async () => {
      if (!refundOk) throw Object.assign(new Error('stripe_unavailable'), { code: 'stripe_unavailable' });
      return { status: 200, body: { ok: true } };
    });
    const effect = { type: 'refund', reason: 'posting_closed', notify: 'candidate_posting_closed' };
    const failed: any = await runAutomationEffect({ db: store.db, orderId: ORDER, effect, flow: { round: 1 }, nowMs: T0 }, { issueRefund, sendNotification });
    expect(failed).toMatchObject({ ok: false, attempts: 1 });
    expect(sent).toEqual([]);
    expect(store.read(ORDER_PATH)).toMatchObject({ automationRefundDueAt: T0 + 15 * 60_000, automationRefund: { status: 'retrying', attempts: 1, notify: 'candidate_posting_closed' } });

    // The sweep retries it; this time the refund goes through: one e-mail.
    refundOk = true;
    await runAutomationSweep({ db: store.db, runEffect: (context: any) => runAutomationEffect(context, { issueRefund, sendNotification }), nowMs: T0 + 16 * 60_000 });
    expect(sent).toEqual(['auto_candidate_posting_closed']);
    expect(store.read(ORDER_PATH)).toMatchObject({ automationRefundDueAt: null, automationRefund: { status: 'refunded' } });
  });

  it('closes the automatic refund of a card-registered order quietly: nothing was charged, no «refunded» e-mail, no alarm', async () => {
    const sendNotification = vi.fn(async (args: any) => ({ ok: true, key: args.key }));
    const issueRefund = vi.fn(async () => ({ status: 200, body: { ok: true, nothingToRefund: true } }));
    const effect = { type: 'refund', reason: 'posting_closed', notify: 'candidate_posting_closed' };
    const result: any = await runAutomationEffect({ db: store.db, orderId: ORDER, effect, flow: { round: 1 }, nowMs: T0 }, { issueRefund, sendNotification });
    expect(result).toMatchObject({ ok: true, skipped: 'nothing_to_refund' });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(store.read(ORDER_PATH)).toMatchObject({ automationRefundDueAt: null, automationRefund: { status: 'not_charged' } });
  });

  it('alerts the owner at once when the refund is refused for good', async () => {
    const sent: string[] = [];
    const sendNotification = vi.fn(async (args: any) => { sent.push(args.key); return { ok: true }; });
    const issueRefund = vi.fn(async () => { throw Object.assign(new Error('already_submitted'), { code: 'already_submitted' }); });
    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: { type: 'refund', reason: 'posting_closed', notify: 'candidate_posting_closed' }, flow: { round: 1 }, nowMs: T0 }, { issueRefund, sendNotification });
    expect(sent).toEqual(['auto_owner_takeover_refund_failed_r1']);
    expect(store.read(ORDER_PATH)).toMatchObject({ automationRefundDueAt: null, automationRefund: { status: 'failed' } });
  });
});

describe('owner queue', () => {
  // The owner's edit is written only on the draft it was built from, as the candidate's own writes are.
  it('refuses an owner edit when the candidate changed the draft meanwhile, and writes it otherwise', async () => {
    const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const draftPath = `${ORDER_PATH}/ai_drafts/current`;
    const draft = {
      ...readyDraft(),
      language: 'it',
      factSources: {},
      coverLetter: { salutation: 'Gentili signore e signori,', paragraphs: ['Mi candido per il posto di infermiere.'], closing: 'Cordiali saluti', subject: '' },
      applicationEmail: { to: 'hr@example.com', subject: 'Candidatura infermiere', body: 'In allegato la mia candidatura.' },
    };
    const draftRef = store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current');
    await draftRef.set(draft);
    const edit = { action: 'automationEditDraft', orderId: ORDER, emailSubject: 'Candidatura per il posto di infermiere' };

    // A candidate edit lands between the owner's read and the owner's write.
    const runTransaction = store.db.runTransaction.bind(store.db);
    const once = vi.spyOn(store.db, 'runTransaction').mockImplementationOnce(async (callback: any) => {
      await draftRef.set({ candidateEditedAt: T0 + 1, applicationEmail: { ...draft.applicationEmail, subject: 'Oggetto del candidato' } }, { merge: true });
      return runTransaction(callback);
    });
    await expect(handleAutomationAdminAction(store.db, edit, 'owner@example.com', { runEffect, nowMs: T0 + 2 }))
      .rejects.toMatchObject({ code: 'changed_meanwhile', status: 409 });
    expect(store.read(draftPath)).toMatchObject({ applicationEmail: { subject: 'Oggetto del candidato' } });
    expect(store.read(draftPath)?.editedAt).toBeUndefined();
    once.mockRestore();

    // Two owner edits of the letter in the same millisecond: one wins, and the file it points to survives.
    const saved = new Map<string, Buffer>();
    const bucket = { file: (key: string) => ({ save: async (data: Buffer) => { saved.set(key, data); }, delete: async () => { saved.delete(key); } }) };
    const letter = (text: string) => ({ action: 'automationEditDraft', orderId: ORDER, coverLetterText: `Gentili signore e signori,\n\n${text}\n\nCordiali saluti` });
    const results = await Promise.allSettled([
      handleAutomationAdminAction(store.db, letter('Mi candido per il posto di infermiere in reparto.'), 'owner@example.com', { runEffect, bucket, nowMs: T0 + 5 }),
      handleAutomationAdminAction(store.db, letter('Mi candido per il posto di infermiere in pronto soccorso.'), 'owner@example.com', { runEffect, bucket, nowMs: T0 + 5 }),
    ]);
    // Whether the two overlap or run one after the other, the file the draft names exists, and each
    // edit that went through left a file of its own (a refused one deletes only its own).
    const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
    expect(fulfilled).toBeGreaterThanOrEqual(1);
    expect(saved.has(store.read(draftPath)?.coverLetterPdfKey)).toBe(true);
    expect(saved.size).toBe(fulfilled);

    // Reloaded on the current draft, the same edit goes through.
    await expect(handleAutomationAdminAction(store.db, edit, 'owner@example.com', { runEffect, nowMs: T0 + 3 }))
      .resolves.toMatchObject({ ok: true });
    expect(store.read(draftPath)).toMatchObject({ applicationEmail: { subject: 'Candidatura per il posto di infermiere' }, editedAt: T0 + 3, editedBy: 'owner@example.com' });
  });

  // #11026 took `knock_out` out of the owner flags: approving no longer records an acknowledgement of
  // it, and the queue no longer shows one. The field an older draft stored stays there, unread.
  it('approves without the old knock-out acknowledgement, leaving the one an older draft stored', async () => {
    const { handleAutomationAdminAction, loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const order = store.db.collection('assisted_applications').doc(ORDER);
    await order.collection('automation').doc('flow').set({ state: 'owner_review', round: 1, heldBy: ['no_posting'], answers: {} });
    await order.collection('ai_drafts').doc('current').set({ ...readyDraft(), verdict: 'poor', job: { source: 'none', title: 'Infermiere' }, knockOutAcknowledgedAt: T0 - 1 });
    await expect(handleAutomationAdminAction(store.db, {
      action: 'automationApprove', orderId: ORDER, acknowledgeKnockOut: true, acknowledgeFlags: ['knock_out', 'no_posting'],
    }, 'owner@example.com', { runEffect, nowMs: T0 })).resolves.toEqual({ ok: true, state: 'candidate_review' });
    const draft = store.read(`${ORDER_PATH}/ai_drafts/current`);
    expect(draft?.acknowledgedFlags).toEqual({ no_posting: T0 });
    expect(draft?.knockOutAcknowledgedAt).toBe(T0 - 1);
    expect((await loadAutomationForAdmin(store.db, ORDER))?.draft).not.toHaveProperty('knockOutAcknowledgedAt');
  });

  // 2026-10-01: three orders paid before the automation was on are started from the queue.
  it('gives an order the owner starts the same alias the trigger gives', async () => {
    const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    await store.db.collection('assisted_applications').doc(ORDER).set(paidOrder());
    const steps: string[] = [];
    const ensureAlias = vi.fn(async () => { steps.push('alias'); return { address: 'c-abcdefghjk@candidature.frontaliereticino.ch', active: true }; });
    const dispatched: any[] = [];
    await expect(handleAutomationAdminAction(store.db, { action: 'automationStart', orderId: ORDER }, 'owner@example.com', {
      runEffect: async ({ effect }: any) => { steps.push('dispatch'); dispatched.push(effect); return { ok: true }; }, isEnabled: async () => true, ensureAlias, nowMs: T0,
    })).resolves.toEqual({ ok: true, state: 'drafting' });
    expect(ensureAlias).toHaveBeenCalledWith({ db: store.db, orderId: ORDER, nowMs: T0 });
    // The alias exists before the draft is dispatched: the runner writes it into the letter and the portal.
    expect(steps).toEqual(['alias', 'dispatch']);
    expect(dispatched).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'owner_request' }]);
  });

  it('cannot start the flow while the Remote Config flag is off', async () => {
    const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const dispatch = vi.fn();
    await expect(handleAutomationAdminAction(store.db, { action: 'automationStart', orderId: ORDER }, 'owner@example.com', {
      runEffect: dispatch, isEnabled: async () => false, nowMs: T0,
    })).rejects.toMatchObject({ code: 'automation_disabled', status: 409 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });

  // Close-out of 2026-10-03: the runner stops a send the fact gate of the day no longer passes
  // (fact_check_not_acknowledged) and stores what it found; the owner confirms it from the takeover.
  it('retries a send the fact gate stopped with the owner’s confirmation, written as an approval writes it', async () => {
    const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const { evaluateRedFlags } = await import('../functions/src/assistedApplicationFlow.js');
    const order = store.db.collection('assisted_applications').doc(ORDER);
    const stopped = { state: 'owner_takeover', round: 1, heldBy: ['fact_check_not_acknowledged'], answers: {}, dispatch: { mode: 'submit', round: 1, requestedAt: T0, attempts: 1, reason: 'candidate_approved' } };
    const failing = { ok: false, unsupported: [{ field: 'coverLetter', kind: 'number', token: '45', context: 'un team di 45 persone' }], advisories: [], basis: 'pdf_text' };
    await order.collection('ai_drafts').doc('current').set({ ...readyDraft(), factCheck: failing });
    const retry = (extra: Record<string, unknown> = {}) => handleAutomationAdminAction(
      store.db, { action: 'automationRetrySubmit', orderId: ORDER, ...extra }, 'owner@example.com', { runEffect, nowMs: T0 },
    );

    // Without the confirmation nothing is written on the draft: the runner would stop the send again.
    await order.collection('automation').doc('flow').set(stopped);
    expect(await retry()).toEqual({ ok: true, state: 'submitting' });
    expect(store.read(`${ORDER_PATH}/ai_drafts/current`)?.factCheckAcknowledgedAt).toBeUndefined();
    expect(evaluateRedFlags(store.read(`${ORDER_PATH}/ai_drafts/current`)).owner).toEqual(['fact_check']);

    await order.collection('automation').doc('flow').set(stopped);
    effects = [];
    expect(await retry({ acknowledgeFactWarnings: true })).toEqual({ ok: true, state: 'submitting' });
    // The confirmation names the warnings the owner saw, so a later one is not covered by it.
    expect(store.read(`${ORDER_PATH}/ai_drafts/current`)).toMatchObject({ factCheckAcknowledgedAt: T0, factCheckAcknowledgedTokens: ['coverLetter:number:45'], acknowledgedBy: 'owner@example.com', factCheck: failing });
    expect(evaluateRedFlags(store.read(`${ORDER_PATH}/ai_drafts/current`)).owner).toEqual([]);
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'submitting', heldBy: [], dispatch: { mode: 'submit', reason: 'owner_retry' } });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'owner_retry' }]);
  });

  // A real order of 2026-10-07: «Riprova l'invio automatico» on an order taken over while in the owner's
  // review sent its draft to the portal, never seen by the candidate.
  it('refuses to send again a round the candidate has not approved, and tells the queue which rounds may be', async () => {
    const { handleAutomationAdminAction, loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const order = store.db.collection('assisted_applications').doc(ORDER);
    await order.collection('ai_drafts').doc('current').set(readyDraft());
    const retry = () => handleAutomationAdminAction(store.db, { action: 'automationRetrySubmit', orderId: ORDER }, 'owner@example.com', { runEffect, nowMs: T0 });
    const paused = { state: 'owner_takeover', round: 1, heldBy: ['owner'], answers: {}, dispatch: { mode: 'draft', round: 1, requestedAt: T0, attempts: 1, reason: 'cv_verified' } };
    await order.collection('automation').doc('flow').set(paused);
    effects = [];
    await expect(retry()).rejects.toMatchObject({ code: 'not_approved', status: 409 });
    expect(effects).toEqual([]);
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'owner_takeover', heldBy: ['owner'] });
    expect((await loadAutomationForAdmin(store.db, ORDER))?.flow).toMatchObject({ state: 'owner_takeover', roundSent: false });
    // The same order once the candidate approved and the portal stopped the robot.
    await order.collection('automation').doc('flow').set({ ...paused, heldBy: ['portal:account'], dispatch: { ...paused.dispatch, mode: 'submit', reason: 'candidate_approved' } });
    expect((await loadAutomationForAdmin(store.db, ORDER))?.flow).toMatchObject({ roundSent: true });
    expect(await retry()).toEqual({ ok: true, state: 'submitting' });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'owner_retry' }]);
  });

  it('drops the confirmation, whichever way it was given, when an edit brings in an unverified fact', async () => {
    const { handleAutomationAdminAction } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const { evaluateRedFlags } = await import('../functions/src/assistedApplicationFlow.js');
    const order = store.db.collection('assisted_applications').doc(ORDER);
    await order.collection('automation').doc('flow').set({ state: 'owner_review', round: 1, heldBy: [], answers: {} });
    await order.collection('ai_drafts').doc('current').set({
      ...readyDraft(),
      language: 'it',
      coverLetter: { salutation: 'Gentili signore, egregi signori,', paragraphs: ['lavoro in reparto dal 2018.'], closing: 'Cordiali saluti', text: '' },
      applicationEmail: { to: 'hr@ospedale.example', subject: 'Candidatura', body: 'In allegato CV e lettera.' },
      factSources: { text: 'Maria Rossi\nInfermiera di reparto, Ospedale Civico, 2018 – 2023. Reparto da 24 letti.', posting: 'Cerchiamo un’infermiera.', order: 'Infermiere\nOspedale\nMaria Rossi' },
      factCheckAcknowledgedAt: T0 - 1,
      acknowledgedFlags: { fact_check: T0 - 1, no_posting: T0 - 1 },
    });
    const edit = (emailBody: string) => handleAutomationAdminAction(
      store.db, { action: 'automationEditDraft', orderId: ORDER, emailBody }, 'owner@example.com', { runEffect, nowMs: T0 },
    );
    // A text the sources back keeps the confirmation.
    expect(await edit('In allegato CV e lettera: lavoro in un reparto da 24 letti.')).toMatchObject({ ok: true, factCheck: { ok: true } });
    expect(store.read(`${ORDER_PATH}/ai_drafts/current`)).toMatchObject({ factCheckAcknowledgedAt: T0 - 1, acknowledgedFlags: { fact_check: T0 - 1 } });

    expect(await edit('In allegato CV e lettera: ho guidato un team di 45 persone.')).toMatchObject({ ok: true, factCheck: { ok: false } });
    const edited = store.read(`${ORDER_PATH}/ai_drafts/current`);
    expect(edited).toMatchObject({ factCheckAcknowledgedAt: null, acknowledgedFlags: { fact_check: null, no_posting: T0 - 1 } });
    expect(evaluateRedFlags(edited).owner).toEqual(['fact_check']);
  });
});

describe('sweep', () => {
  it('fires the candidate reminder and then the automatic submission clock', async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, runEffect, nowMs: T0 });
    effects = [];

    const candidateReminder = T0 + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS;
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: candidateReminder - 1 })).toMatchObject({ ticks: 0 });
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: candidateReminder })).toMatchObject({ ticks: 1 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'candidate_review', deadlineAt: T0 + CANDIDATE_REVIEW_MS, reminderAt: null });
    expect(effects).toEqual([{ type: 'email', kind: 'candidate_reminder', deadlineAt: T0 + CANDIDATE_REVIEW_MS }]);

    const candidateDeadline = T0 + CANDIDATE_REVIEW_MS;
    await runAutomationSweep({ db: store.db, runEffect, nowMs: candidateDeadline });
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.state).toBe('submitting');
    expect(effects.at(-1)).toEqual({ type: 'dispatch', mode: 'submit', reason: 'auto_approved_12h' });
  });

  it('does not clear a candidate hold from unverified legacy answers', async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    const draft = { ...readyDraft(), questions: [
      { id: 'work_permit', required: true, question: 'Permesso svizzero?', options: ['C', 'B', 'L', 'G', 'none'] },
      // A fact only the candidate states (category B licence is defaulted yes since 2026-11-27).
      { id: 'driving_licence_c', required: true, question: 'Patente di categoria C?', options: ['yes', 'no'] },
    ] };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(draft);
    effects = [];
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, runEffect, nowMs: T0 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({
      state: 'candidate_review',
      heldBy: ['question:work_permit', 'question:driving_licence_c'],
      deadlineAt: null,
    });
    expect(effects).toEqual([{ type: 'email', kind: 'candidate_review', held: true, round: 1 }]);

    effects = [];
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
      ...store.read(`${ORDER_PATH}/automation/flow`),
      answers: { work_permit: 'C', driving_licence_c: 'yes' },
    });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'candidate_answers' }, actor: 'candidate', runEffect, nowMs: T0 + 1000 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'candidate_review',
      heldBy: ['question:work_permit', 'question:driving_licence_c'], deadlineAt: null });
    expect(effects).toEqual([]);
  });

  it('clears the candidate hold only after the direct answer proof is committed', async () => {
    const userId = 'candidate-direct-answer';
    const order = paidOrder({ userId, jobId: 'job', jobUrl: 'https://jobs.example.test/roles/job/', cvUploadedAt: T0 });
    const question = { id: 'relocation_to_ticino', required: true, question: 'Trasferimento in Ticino?', options: ['yes', 'no'], type: 'choice' };
    const draft = { ...readyDraft(), cvKey: order.cvStorageKey, questions: [question] };
    const flow = { state: 'candidate_review', round: 1, heldBy: ['question:relocation_to_ticino'], answers: {} };
    store = createMemoryFirestore({ [ORDER_PATH]: order, [`${ORDER_PATH}/automation/flow`]: flow,
      [`${ORDER_PATH}/ai_drafts/current`]: draft, [`user_cv_profiles/${userId}`]: { applicationQuestionAnswers: {}, applicationQuestionAnswerEvidence: {} } });
    const snapshots = answerConfirmationSnapshotsFor({ userId, orderId: ORDER, order, flow, questions: [question], draft, nowMs: T0 });

    await saveAnswersWithCv({ db: store.db, bucket: null, orderId: ORDER, order, flow, draft,
      answers: { relocation_to_ticino: 'yes' }, answerQuestionSnapshots: snapshots, answerSnapshotQuestions: [question],
      answerActor: 'candidate', nowMs: T0 });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'candidate_answers' }, actor: 'candidate', runEffect, nowMs: T0 + 1 });

    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'candidate_review', heldBy: [],
      deadlineAt: T0 + 1 + CANDIDATE_REVIEW_MS });
  });

  it('re-dispatches a silent run once, then hands the order to Valerie', async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    effects = [];
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 + RUN_WATCHDOG_MS })).toMatchObject({ redispatched: 1 });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'watchdog' }]);
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.dispatch).toMatchObject({ attempts: 2 });
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 + 2 * RUN_WATCHDOG_MS })).toMatchObject({ timedOut: 1 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'owner_takeover', heldBy: ['draft_failed'] });
    expect(effects.at(-1)).toMatchObject({ type: 'email', kind: 'owner_takeover', reason: 'runner_timeout' });
  });

  it.each(['owner_review', 'owner_takeover'])('recovers a legacy %s fact hold through the existing sweep without an owner confirmation', async state => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
      state, round: 1, shownRounds: [1], heldBy: ['fact_check_not_acknowledged'], answers: {},
    });
    expect(await reconcileFactRepairSchedule({ db: store.db, orderId: ORDER })).toEqual({ changed: true });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBeUndefined();
    expect(await reconcileFactRepairSchedule({ db: store.db, orderId: ORDER, apply: true })).toEqual({ changed: true });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBe(1);
    await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({ state: 'regenerating', round: 2, factRepairAttempts: 1 });
    expect(effects).toContainEqual({ type: 'dispatch', mode: 'draft', reason: 'fact_repair' });
    expect(effects.some(effect => effect.kind === 'owner_takeover')).toBe(false);
  });

  it.each(['repair_facts', 'tick'])('rechecks a scheduled %s recovery after the order is refunded', async type => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'owner_review', round: 1, heldBy: ['fact_check'] });
    await reconcileFactRepairSchedule({ db: store.db, orderId: ORDER, apply: true });
    await store.db.collection('assisted_applications').doc(ORDER).set({ paymentStatus: 'refunded', submissionStatus: 'refunded' }, { merge: true });
    expect(await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type }, runEffect, nowMs: T0 })).toMatchObject({ ok: false, ignored: 'not_paid' });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBeNull();
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.state).toBe('owner_review');
    expect(effects).toEqual([]);
  });

  it('does not send a repaired draft to the candidate after a refund begins during generation', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'regenerating', round: 1, factRepairAttempts: 1 });
    await store.db.collection('assisted_applications').doc(ORDER).set({ refundStatus: 'pending' }, { merge: true });
    expect(await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, runEffect, nowMs: T0 })).toMatchObject({ ok: false, ignored: 'refund_in_progress' });
    expect(effects).toEqual([]);
  });

  it('does not reconcile fact holds on closed or unpaid orders', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'owner_review', round: 1, heldBy: ['fact_check'] });
    for (const patch of [{ submissionStatus: 'submitted' }, { submissionStatus: 'ready_for_manual_submission', paymentStatus: 'pending' }, { paymentStatus: 'paid', refundStatus: 'pending' }]) {
      await store.db.collection('assisted_applications').doc(ORDER).set(patch, { merge: true });
      expect(await reconcileFactRepairSchedule({ db: store.db, orderId: ORDER, apply: true })).toEqual({ changed: false });
    }
  });

  it('automatically retries an approved unsupported-page handoff when its backoff expires', async () => {
    const reason = 'portal_needs_candidate';
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, runEffect, nowMs: T0 });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'candidate_approve' }, actor: 'candidate', runEffect, nowMs: T0 + 1_000 });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'submit_handoff', reason }, actor: 'runner', runEffect, nowMs: T0 + 2_000 });
    effects = [];

    const retryAt = T0 + 2_000 + autoRetryDelaysForFlow({ heldBy: [`portal:${reason}`] })[0];
    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'owner_takeover', automationDueAt: retryAt });
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: retryAt - 1 })).toMatchObject({ portalRetries: 0 });
    expect(effects).toEqual([]);

    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: retryAt })).toMatchObject({ portalRetries: 1 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({
      state: 'submitting',
      portalAutoRetryCount: 1,
      transportAutoRetryCount: 0,
      portalAutoRetryAt: null,
      dispatch: { mode: 'submit', round: 1, requestedAt: retryAt, attempts: 1, reason: 'portal_auto_retry' },
    });
    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'submitting', automationDueAt: retryAt + RUN_WATCHDOG_MS });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);
  });

  it('automatically re-dispatches one missing draft after a failed regeneration', async () => {
    store = createMemoryFirestore({
      [ORDER_PATH]: { ...paidOrder(), automationState: 'owner_takeover', automationDueAt: T0 },
      [`${ORDER_PATH}/automation/flow`]: {
        state: 'owner_takeover', round: 2, heldBy: ['draft_failed'], draftAutoRetryCount: 0,
        draftAutoRetryAt: T0, dispatch: { mode: 'draft', round: 2, attempts: 1 },
      },
      [`${ORDER_PATH}/ai_drafts/current`]: { status: 'ready', round: 1 },
      [`${ORDER_PATH}/automation/submission`]: { r1: { state: 'failed', channel: 'portal', confirmedNotSent: true } },
    });
    effects = [];

    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 })).toMatchObject({ redispatched: 1 });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({
      state: 'regenerating', round: 2, draftAutoRetryCount: 1, draftAutoRetryAt: null,
      dispatch: { mode: 'draft', round: 2, reason: 'draft_auto_retry' },
    });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'draft_auto_retry' }]);
  });

  it('bounds candidate-reply recovery to the per-order cap before dispatching draft_auto_retry', async () => {
    const { CANDIDATE_REPLY_RECOVERY_PER_ORDER_CAP } = await import('../functions/src/assistedApplicationCandidateReply.js');
    const docs: Record<string, any> = {
      [ORDER_PATH]: { ...paidOrder(), automationState: 'owner_takeover', automationDueAt: T0 },
      [`${ORDER_PATH}/automation/flow`]: {
        state: 'owner_takeover', round: 2, heldBy: ['draft_failed'], draftAutoRetryCount: 0,
        draftAutoRetryAt: T0, dispatch: { mode: 'draft', round: 2, attempts: 1 },
      },
      [`${ORDER_PATH}/ai_drafts/current`]: { status: 'ready', round: 1 },
      [`${ORDER_PATH}/automation/submission`]: { r1: { state: 'failed', channel: 'portal', confirmedNotSent: true } },
    };
    for (let i = 0; i < 100; i += 1) {
      const id = `re-${String(i).padStart(3, '0')}`;
      docs[`${ORDER_PATH}/candidate_replies/${id}`] = {
        id,
        orderId: ORDER,
        status: 'failed',
        attempts: 3,
        lastError: 'codex_http_429',
        failedAt: T0 - 1000,
        body: 'Disponibile subito, +39 333 123 4567',
        subject: 'Re: candidatura',
      };
    }
    store = createMemoryFirestore(docs);
    effects = [];
    const extractCandidateReply = vi.fn(async () => ({ phone: '+39 333 123 4567', phonePassage: '+39 333 123 4567' }));

    expect(await runAutomationSweep({ db: store.db, runEffect, extractCandidateReply, nowMs: T0 })).toMatchObject({ redispatched: 1 });
    expect(extractCandidateReply).toHaveBeenCalledTimes(CANDIDATE_REPLY_RECOVERY_PER_ORDER_CAP);
    expect(effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'draft_auto_retry' }]);
  });

  it('does not expose a scheduler due time after the portal retry budget is exhausted', () => {
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'],
      portalAutoRetryAt: T0, portalAutoRetryCount: PORTAL_AUTO_RETRY_DELAYS_MS.length })).toBeNull();
  });

  it('exposes the due time for the single queued exhausted-budget repair', () => {
    const version = 'c'.repeat(64);
    const flow = { state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: T0,
      portalAutoRetryCount: PORTAL_AUTO_RETRY_DELAYS_MS.length, portalRecoveryVersion: version,
      portalExhaustedRecoveryVersion: version };
    expect(portalRetryDueAt(flow)).toBe(T0);
    expect(computeDueAt(flow)).toBe(T0);
  });

  it('fails closed for malformed persisted portal retry counts', () => {
    for (const portalAutoRetryCount of ['   ', true, [], ['1']]) {
      const flow = { state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: T0, portalAutoRetryCount };
      expect(portalAutoRetryAttemptsRemaining(flow)).toBe(false);
      expect(portalRetryDueAt(flow)).toBeNull();
      expect(computeDueAt(flow)).toBeNull();
    }
  });

  it('does not schedule legacy CAPTCHA provider failures for another automatic submit', async () => {
    await startAutomation({ db: store.db, orderId: ORDER, runEffect, nowMs: T0 });
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'draft_ready', round: 1 }, runEffect, nowMs: T0 });
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'candidate_approve' }, actor: 'candidate', runEffect, nowMs: T0 + 1_000 });
    effects = [];
    await applyAutomationEvent({ db: store.db, orderId: ORDER, event: { type: 'submit_handoff', reason: 'captcha_provider_unavailable' }, actor: 'runner', runEffect, nowMs: T0 + 2_000 });

    expect(store.read(ORDER_PATH)).toMatchObject({ automationState: 'owner_takeover', automationDueAt: null });
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toMatchObject({
      state: 'owner_takeover',
      heldBy: ['portal:captcha_provider_unavailable'],
      portalAutoRetryAt: null,
    });
    expect(effects).toEqual([expect.objectContaining({ type: 'email', kind: 'owner_takeover', reason: 'portal:captcha_provider_unavailable' })]);
    expect(await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 + RUN_WATCHDOG_MS + 1 })).toMatchObject({ portalRetries: 0 });
    expect(effects).toHaveLength(1);
  });

  it('does not reuse a candidate-wide answer without its confirmed source', async () => {
    const userId = 'candidate-1';
    const question = { id: 'work_permit', question: 'Hai un permesso svizzero?', type: 'text', required: true };
    const key = candidateQuestionAnswerKey(question);
    store = createMemoryFirestore({
      [ORDER_PATH]: paidOrder({ userId }),
      [`${ORDER_PATH}/automation/flow`]: {
        state: 'submitting',
        round: 1,
        answers: {},
        questionAnswers: {},
        heldBy: [],
        dispatch: { mode: 'submit', round: 1, attempts: 2 },
      },
      [`${ORDER_PATH}/ai_drafts/current`]: { ...readyDraft(), round: 1, questions: [question] },
      [`user_cv_profiles/${userId}`]: { applicationQuestionAnswers: { [key]: 'Permit G' } },
    });

    const result = await applyAutomationEvent({
      db: store.db,
      orderId: ORDER,
      event: { type: 'submit_needs_candidate', questions: [{ id: question.id }], questionDetails: [question] },
      runEffect,
      nowMs: T0,
    });

    expect(result).toMatchObject({ ok: true, flow: {
      state: 'needs_candidate_action',
      heldBy: ['question:work_permit'],
      questionAnswers: {},
    } });
    expect(effects).toEqual([{ type: 'email', kind: 'candidate_action_needed' }]);
  });

  it('skips a candidate-action email when its flow hold has no visible requirement', async () => {
    const sendNotification = vi.fn(async () => ({ ok: true }));
    const result = await runAutomationEffect({
      db: store.db,
      orderId: ORDER,
      effect: { type: 'email', kind: 'candidate_action_needed' },
      flow: { round: 1, heldBy: ['question:unpersisted_portal_question'] },
      nowMs: T0,
    }, { sendNotification });

    expect(result).toEqual({ ok: true, skipped: 'no_candidate_requirements' });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('sends a candidate-action email when required portal consent is still unconfirmed', async () => {
    const question = {
      id: 'privacy_ack',
      question: 'Confermi di aver letto l’informativa?',
      type: 'text',
      required: true,
      requiresAffirmativeConsent: true,
    };
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set({
      ...readyDraft(),
      questions: [question],
    });
    const sendNotification = vi.fn(async (args: any) => ({ ok: true, message: args.build(paidOrder()) }));
    const result: any = await runAutomationEffect({
      db: store.db,
      orderId: ORDER,
      effect: { type: 'email', kind: 'candidate_action_needed' },
      flow: { round: 1, heldBy: ['question:privacy_ack'], answers: { privacy_ack: 'No' } },
      nowMs: T0,
    }, { sendNotification, getSecret: async () => 's'.repeat(40) });

    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, message: expect.any(Object) });
  });

  it('computes no due time for terminal flows', () => {
    expect(computeDueAt({ state: 'submitted', deadlineAt: 5 })).toBeNull();
    expect(computeDueAt({ state: 'candidate_review', deadlineAt: 10, reminderAt: 7 })).toBe(7);
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: T0 + 1_000 })).toBe(T0 + 1_000);
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: T0 + 1_000 })).toBeNull();
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: Infinity })).toBeNull();
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['portal:captcha'], portalAutoRetryAt: T0 + 1_000 })).toBeNull();
    expect(draftRetryDueAt({ state: 'owner_takeover', heldBy: ['draft_failed'], draftAutoRetryCount: 0, draftAutoRetryAt: T0 + 1_000 })).toBe(T0 + 1_000);
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['draft_failed'], draftAutoRetryCount: 0, draftAutoRetryAt: T0 + 1_000 })).toBe(T0 + 1_000);
    expect(computeDueAt({ state: 'owner_takeover', heldBy: ['draft_failed'], draftAutoRetryCount: 1, draftAutoRetryAt: T0 + 1_000 })).toBeNull();
  });
});

describe('legacy portal retry schedule reconciliation', () => {
  it('does not treat a legacy CAPTCHA retry timestamp as a schedulable deadline', async () => {
    const { loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: T0 + 1000 });
    const flow = (await loadAutomationForAdmin(store.db, ORDER)).flow;
    expect(flow?.portalAutoRetryAt).toBeNull();
    expect(computeDueAt(flow)).toBeNull();
    expect(store.read(`${ORDER_PATH}/automation/flow`)?.portalAutoRetryAt).toBe(T0 + 1000);
  });
  it('previews then repairs only the stale mirror and is idempotent', async () => {
    const flow = { state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: T0 + 1000 };
    await store.db.collection('assisted_applications').doc(ORDER).set({ automationState: 'owner_takeover', automationDueAt: T0 + 1000 }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set(flow);
    const args = { db: store.db, orderId: ORDER };
    expect(await reconcilePortalRetrySchedule(args)).toEqual({ changed: true });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBe(T0 + 1000);
    expect(await reconcilePortalRetrySchedule({ ...args, apply: true })).toEqual({ changed: true });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBeNull();
    expect(store.read(`${ORDER_PATH}/automation/flow`)).toEqual(flow);
    expect(await reconcilePortalRetrySchedule({ ...args, apply: true })).toEqual({ changed: false });
  });

  it.each(['submitted', 'submitting', 'candidate_review'])('does not revive a flow that moved to %s', async state => {
    await store.db.collection('assisted_applications').doc(ORDER).set({ automationState: 'owner_takeover', automationDueAt: null }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state, heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: T0 });
    expect(await reconcilePortalRetrySchedule({ db: store.db, orderId: ORDER, apply: true })).toEqual({ changed: false });
    expect(store.read(ORDER_PATH)?.automationDueAt).toBeNull();
  });
});

describe('effects', () => {
  it('keys one e-mail per kind and round', () => {
    expect(automationEmailKey({ kind: 'owner_review', held: true }, { round: 2 })).toBe('auto_owner_review_r2_held');
    expect(automationEmailKey({ kind: 'candidate_review' }, { round: 1 })).toBe('auto_candidate_review_r1');
    expect(automationEmailKey({ kind: 'owner_takeover', reason: 'max_rounds' }, { round: 3 })).toBe('auto_owner_takeover_max_rounds_r3');
    expect(automationEmailKey({ kind: 'owner_takeover', reason: 'portal:portal_needs_candidate' }, { round: 1, dispatch: { requestedAt: 1234 } }))
      .toBe('auto_owner_takeover_portal_needs_candidate_r1_d1234');
    // A raw runner error names only its step.
    expect(automationEmailKey({ kind: 'owner_takeover', reason: 'Codex auth broker rejected the request: Codex CLI timed out after 600000ms', stage: 'draft' }, { round: 2 }))
      .toBe('auto_owner_takeover_draft_error_r2');
    expect(automationEmailKey({ kind: 'candidate_handoff' }, { round: 2 })).toBe('auto_candidate_handoff');
    // Each reminder of each wait for the candidate's answers is its own e-mail (never deduplicated away).
    expect(automationEmailKey({ kind: 'candidate_questions_reminder', nudge: 1, since: 1000 }, { round: 1 })).toBe('auto_candidate_questions_reminder_1000_n1');
    expect(automationEmailKey({ kind: 'candidate_questions_reminder', nudge: 2, since: 1000 }, { round: 1 })).toBe('auto_candidate_questions_reminder_1000_n2');
    expect(automationEmailKey({ kind: 'candidate_questions_reminder', nudge: 1, since: 9000 }, { round: 1 })).toBe('auto_candidate_questions_reminder_9000_n1');
    expect(automationEmailKey({ kind: 'owner_candidate_silent', since: 1000 }, { round: 1 })).toBe('auto_owner_candidate_silent_1000');
  });

  it('dispatches the current round, marks the order submitted and refunds a closed ad', async () => {
    const dispatch = vi.fn(async () => ({ ok: true }));
    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: { type: 'dispatch', mode: 'submit' }, flow: { round: 2 }, nowMs: T0 }, { dispatch });
    expect(dispatch).toHaveBeenCalledWith({ orderId: ORDER, mode: 'submit', round: 2 });

    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: { type: 'mark_submitted' }, flow: { round: 1, submittedVia: 'email' }, nowMs: T0 });
    expect(store.read(ORDER_PATH)).toMatchObject({ submissionStatus: 'submitted', submissionNotes: 'Candidatura inviata da automazione (email).' });
    // A WhatsApp application: sent once the candidate has the link and the steps (owner decision 2026-10-03).
    await store.db.collection('assisted_applications').doc(ORDER).set({ submissionStatus: 'in_progress' }, { merge: true });
    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: { type: 'mark_submitted' }, flow: { round: 1, submittedVia: 'whatsapp' }, nowMs: T0 });
    expect(store.read(ORDER_PATH)?.submissionNotes).toBe('Candidatura via WhatsApp: link e istruzioni inviati al candidato, che la completa dal proprio telefono.');

    const issueRefund = vi.fn(async () => ({ status: 200 }));
    await runAutomationEffect({ db: store.db, orderId: ORDER, effect: { type: 'refund', reason: 'posting_closed' }, flow: { round: 1 }, nowMs: T0 }, { issueRefund });
    expect(issueRefund).toHaveBeenCalledWith(store.db, expect.objectContaining({ orderId: ORDER }), 'automation');
  });

  it('builds the candidate e-mail with the signed review link', async () => {
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set(readyDraft());
    const sendNotification = vi.fn(async (args: any) => {
      const message = args.build(paidOrder());
      return { ok: true, message, key: args.key, audience: args.audience };
    });
    const result: any = await runAutomationEffect(
      { db: store.db, orderId: ORDER, effect: { type: 'email', kind: 'candidate_review', held: false }, flow: { round: 1, deadlineAt: T0 + CANDIDATE_REVIEW_MS, answers: {} }, nowMs: T0 },
      { sendNotification, getSecret: async () => 's'.repeat(40) },
    );
    expect(result).toMatchObject({ key: 'auto_candidate_review_r1', audience: 'customer' });
    expect(result.message.text).toMatch(/assisted_application_review=ar1\.order_ABC123\.1\./);
    expect(result.message.text).toContain('la candidatura partirà automaticamente così com’è');
  });

  // Close-out of 2026-10-03: the review e-mail words the fit paragraph as the page does.
  it('words the review e-mail\'s fit paragraph from the draft: no list without gaps, no answers without questions', async () => {
    const draftRef = store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current');
    const sendNotification = vi.fn(async (args: any) => ({ ok: true, message: args.build(paidOrder()) }));
    const review = async () => ((await runAutomationEffect(
      { db: store.db, orderId: ORDER, effect: { type: 'email', kind: 'candidate_review', held: false }, flow: { round: 1, deadlineAt: T0 + CANDIDATE_REVIEW_MS, answers: {} }, nowMs: T0 },
      { sendNotification, getSecret: async () => 's'.repeat(40) },
    )) as any).message.text as string;
    // A verdict «poor» with no decisive requirement missing, and no question.
    await draftRef.set({ ...readyDraft(), verdict: 'poor' });
    const far = await review();
    expect(far).toContain('il tuo profilo sembra lontano da quello che chiede l’annuncio');
    expect(far).not.toContain('Nella pagina trovi');
    expect(far).not.toContain('nelle risposte');
    expect(far).toContain('«Chiedi modifiche»');
    // With a question to answer, the same draft points to the answers.
    await draftRef.set({ ...readyDraft(), verdict: 'poor', questions: [{ id: 'work_permit', question: 'Hai un permesso?', type: 'text', required: false }] });
    expect(await review()).toContain('precisalo nelle risposte prima dell’invio');
  });
});

describe('account failure observability', () => {
  it('round-trips a closed diagnostic through the failure record and existing audit', async () => {
    const guard = submissionGuard(store.db, ORDER, 1);
    await guard.claim('portal', T0, { resumable: true });
    await guard.release('account', T0 + 1, { accountFailure: { code: 'no_create_button', stage: 'login' } });
    const record = store.read(`${ORDER_PATH}/automation/submission`)?.r1;
    expect(record).toMatchObject({ state: 'failed', reason: 'account', accountFailure: { code: 'no_create_button', stage: 'login' } });
    expect(getAccountFailure(record)).toEqual({ code: 'no_create_button', stage: 'login' });

    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
      state: 'submitting', round: 1, heldBy: [], dispatch: { mode: 'submit', round: 1, attempts: 1 },
    });
    const eventRef = await store.db.collection('assisted_applications').doc(ORDER).collection('automation_events').add({
      type: 'submit_handoff', round: 1, reason: 'account', accountFailure: { code: 'no_create_button', stage: 'login' },
    });
    const result = await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef, data: store.read(eventRef.path), runEffect, nowMs: T0 + 2 });
    expect(result).toMatchObject({ ok: true });
    const audit = store.list(`${ORDER_PATH}/events/`).map((path) => store.read(path));
    expect(audit).toContainEqual(expect.objectContaining({
      eventType: 'submit_handoff', accountFailure: { code: 'no_create_button', stage: 'login' },
    }));
  });

  it('rejects extra or unknown codes without touching sent or clicked-unknown phases', async () => {
    const valid = { code: 'locator_control_error', stage: 'registration' };
    expect(serializeAccountFailure(valid)).toEqual(valid);
    expect(serializeAccountFailure({ code: 'account_exists', stage: 'registration' })).toEqual({ code: 'account_exists', stage: 'registration' });
    expect(getAccountFailure({ state: 'failed', accountFailure: valid })).toEqual(valid);
    expect(serializeAccountFailure({ ...valid, secret: 'A1B2C3' })).toBeNull();
    expect(getAccountFailure({ accountFailure: { ...valid, secret: 'A1B2C3' } })).toBeNull();
    expect(serializeAccountFailure({ code: 'unknowncode123', stage: 'registration' })).toBeNull();

    const sent = { state: 'sent', sentAt: T0, clickedAt: T0 - 1 };
    const clickedUnknown = { state: 'sending', startedAt: T0, clickedAt: T0 + 1 };
    const sentBefore = structuredClone(sent);
    const clickedBefore = structuredClone(clickedUnknown);
    expect(getAccountFailure(sent)).toBeNull();
    expect(getAccountFailure(clickedUnknown)).toBeNull();
    expect(sent).toEqual(sentBefore);
    expect(clickedUnknown).toEqual(clickedBefore);

    const sentGuard = submissionGuard(store.db, ORDER, 1);
    const sentClaim = await sentGuard.claim('portal', T0, { resumable: true });
    await sentGuard.markClicked(T0, { formBinding: 'a'.repeat(64) });
    await sentGuard.markSent({ channel: 'portal', finalUrl: 'https://ats.example/confirmation', sent: {} }, T0 + 1, {
      kind: 'portal_success_page', attemptId: sentClaim?.attemptId, observedAt: T0 + 1,
      evidence: { finalUrl: 'https://ats.example/confirmation' },
    });
    expect(await sentGuard.read()).toMatchObject({ state: 'sent', channel: 'portal' });
    const clickedGuard = submissionGuard(store.db, ORDER, 2);
    await clickedGuard.claim('portal', T0, { resumable: true });
    await clickedGuard.markClicked(T0 + 1, { formBinding: 'a'.repeat(64) });
    expect(await clickedGuard.read()).toMatchObject({ state: 'sending', clickedAt: T0 + 1 });
  });

  it('keeps a verified send terminal over an earlier or late confirmed failure', async () => {
    const guard = submissionGuard(store.db, ORDER, 3);
    const claim = await guard.claim('portal', T0, { resumable: true });
    await guard.release('portal_validation', T0 + 1);
    expect(await guard.read()).toMatchObject({ state: 'failed', confirmedNotSent: true });

    await guard.markSent({ channel: 'portal', confirmedBy: 'acknowledgement', confirmedAt: T0 + 2, sent: {} }, T0 + 2, {
      kind: 'employer_acknowledgement', attemptId: claim?.attemptId, observedAt: T0 + 2,
      evidence: { receivedAt: T0 + 2 },
    });
    expect(await guard.read()).toMatchObject({
      state: 'sent', channel: 'portal', confirmedBy: 'acknowledgement', confirmedNotSent: false,
    });

    await guard.release('late_failure_event', T0 + 3);
    expect(await guard.read()).toMatchObject({ state: 'sent', confirmedNotSent: false });
    await guard.markSent({ channel: 'portal', confirmedBy: 'late_duplicate_receipt', sent: {} }, T0 + 4, {
      kind: 'employer_acknowledgement', attemptId: claim?.attemptId, observedAt: T0 + 4,
      evidence: { receivedAt: T0 + 4 },
    });
    expect(await guard.read()).toMatchObject({ state: 'sent', confirmedBy: 'acknowledgement' });
  });

  it('requires the exact bound native form before a portal click is recorded', async () => {
    const guard = submissionGuard(store.db, ORDER, 4);
    await guard.claim('portal', T0, { resumable: true });
    await expect(guard.markClicked(T0 + 1)).rejects.toThrow('submission_form_unbound');
    expect(await guard.read()).toMatchObject({ state: 'sending', clickedAt: null });

    const binding = 'd'.repeat(64);
    await guard.markClicked(T0 + 2, { formBinding: binding });
    await guard.markClicked(T0 + 3, { formBinding: binding });
    expect(await guard.read()).toMatchObject({ state: 'sending', clickedAt: T0 + 2, formBinding: binding });
    await expect(guard.markClicked(T0 + 4, { formBinding: 'e'.repeat(64) })).rejects.toThrow('submission_already_clicked');
  });

  it('emits diagnostics from the real account stop and throw branches', async () => {
    const missingCreateLink = {
      url: () => 'https://ats.example/login',
      frames: () => [missingCreateLink],
      mainFrame: () => missingCreateLink,
      getByRole: vi.fn(() => ({
        filter: () => ({ first: () => ({ waitFor: vi.fn().mockRejectedValue(new Error('not-visible')) }) }),
        first: () => ({ waitFor: vi.fn().mockRejectedValue(new Error('not-visible')) }),
      })),
    };
    const stopped = await handleAuth({
      page: missingCreateLink,
      snapshot: { fields: [{ inputType: 'password' }], buttons: [] },
      ctx: { accounts: { load: vi.fn(async () => null) } },
    });
    expect(stopped).toEqual({ handoff: 'account', accountFailure: { code: 'no_create_button', stage: 'login' } });

    const failingLocator = { first: () => ({ click: vi.fn(async () => { throw new Error('locator.detached'); }) }) };
    const frame = {
      url: () => 'https://ats.example/register',
      evaluate: vi.fn(async () => { throw new Error('detached'); }),
      locator: vi.fn(() => failingLocator),
      getByText: vi.fn(() => failingLocator),
    };
    const thrownPage = { url: () => 'https://ats.example/register', frames: () => [frame], mainFrame: () => frame };
    await expect(handleAuth({
      page: thrownPage,
      snapshot: {
        fields: [{ inputType: 'password' }, { inputType: 'password' }],
        buttons: [{ text: 'Sign In', id: 'sign-in', disabled: false, frame: 0 }],
      },
      ctx: { accounts: { load: vi.fn(async () => ({})) } },
    })).rejects.toThrow('locator.detached');

    const timedOut = await verifyAccount({
      page: missingCreateLink,
      host: 'ats.example',
      sinceMs: 0,
      snapshot: { fields: [], buttons: [] },
      ctx: { accounts: { verificationMessageIds: vi.fn(async () => []), waitForVerification: vi.fn(async () => null) } },
    });
    expect(timedOut).toEqual({ handoff: 'account_verification_timeout', accountFailure: { code: 'verification_timeout', stage: 'verification' } });
  });

  it('closes candidate-held flows waiting >30 days (and archives missing-CV orders) in the sweep; a reply before the 30 days resumes', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const staleSince = T0 - 31 * dayMs;
    const recentSince = T0 - 10 * dayMs;
    store = createMemoryFirestore({
      'assisted_applications/stale_flow': paidOrder({ orderId: 'stale_flow', automationState: 'candidate_review', automationDueAt: null }),
      'assisted_applications/stale_flow/automation/flow': {
        state: 'candidate_review', round: 1, heldBy: ['document:referenze'], heldSince: staleSince, deadlineAt: null, reminderAt: null, history: [{ at: staleSince, event: 'draft_ready', state: 'candidate_review' }],
      },
      'assisted_applications/stale_flow/ai_drafts/current': {
        ...readyDraft(1),
        requiredDocuments: [{ id: 'referenze', label: 'Referenze', required: true }],
      },
      'assisted_applications/recent_flow': paidOrder({ orderId: 'recent_flow', automationState: 'candidate_review', automationDueAt: null }),
      'assisted_applications/recent_flow/automation/flow': {
        state: 'candidate_review', round: 1, heldBy: ['document:referenze'], heldSince: recentSince, deadlineAt: null, reminderAt: null, history: [{ at: recentSince, event: 'draft_ready', state: 'candidate_review' }],
      },
      'assisted_applications/recent_flow/ai_drafts/current': readyDraft(1),
      'assisted_applications/stale_cv': {
        orderId: 'stale_cv', paymentStatus: 'paid', submissionStatus: 'awaiting_upload', paidAt: new Date(T0 - 35 * dayMs).toISOString(),
      },
      'assisted_applications/recent_cv': {
        orderId: 'recent_cv', paymentStatus: 'paid', submissionStatus: 'awaiting_upload', paidAt: new Date(T0 - 15 * dayMs).toISOString(),
      },
    });

    const summary = await runAutomationSweep({ db: store.db, runEffect, nowMs: T0 });
    expect(summary.staleArchived).toBe(2);
    // The marker belongs to a wait that goes on: the closed flow (a terminal state) clears it, as any exit from the waiting states does.
    expect(store.read('assisted_applications/stale_flow/automation/flow')).toMatchObject({ state: 'withdrawn', withdrawnReason: 'candidate_requirements_expired' });
    expect(store.read('assisted_applications/stale_flow')).toMatchObject({ submissionStatus: 'withdrawn', withdrawalReason: 'candidate_requirements_expired' });
    expect(effects).toEqual([{ type: 'refund', reason: 'candidate_requirements_expired', notify: 'candidate_requirements_expired_refunded' }]);
    expect(store.read('assisted_applications/recent_flow')?.candidateStaleArchivedAt).toBeUndefined();
    expect(store.read('assisted_applications/stale_cv')?.candidateStaleArchivedAt).toBe(T0);
    expect(store.read('assisted_applications/recent_cv')?.candidateStaleArchivedAt).toBeUndefined();

    // Re-running sweep is idempotent.
    const secondSweep = await sweepStaleCandidateOrders({ db: store.db, runEffect, nowMs: T0 + 1000 });
    expect(secondSweep.total).toBe(0);

    // A reply before the 30 days resumes the flow as ever.
    const answered = await applyAutomationEvent({ db: store.db, orderId: 'recent_flow', event: { type: 'candidate_answers' }, actor: 'candidate', runEffect, nowMs: T0 + 2000 });
    expect(answered.ok).toBe(true);
    expect(store.read('assisted_applications/recent_flow/automation/flow')?.state).not.toBe('withdrawn');
    expect(CANDIDATE_STALE_ARCHIVE_AFTER_MS).toBe(30 * dayMs);
  });
});

describe('Cloudflare routing propagation', () => {
  it.each(['draft', 'submit'])('queues %s once and resumes at the original deadline', async (mode) => {
    const { aliasPropagationWait } = await import('../scripts/assisted-application/lib/alias-readiness.mjs');
    const readyAt = T0 + 15 * 60_000;
    const flowPath = `${ORDER_PATH}/automation/flow`;
    const flow = { state: mode === 'draft' ? 'drafting' : 'submitting', round: 1,
      dispatch: { mode, attempts: 1, requestedAt: T0 } };
    const order = paidOrder({ candidateAlias: { active: true, ruleCreatedAt: T0 } });
    store = createMemoryFirestore({ [ORDER_PATH]: order, [flowPath]: flow });
    const wait = aliasPropagationWait(order, flow, mode, { nowMs: T0 + 10_000, minutes: '' });
    expect(wait).toMatchObject({ type: 'alias_propagating', readyAt });
    if (!wait) throw new Error('expected propagation wait');
    for (const [index, nowMs] of [T0 + 10_000, T0 + 12_000].entries()) {
      const eventRef = store.db.collection('assisted_applications').doc(ORDER).collection('automation_events').doc(`wait-${index}`);
      const result = await handleRunnerEvent({ db: store.db, orderId: ORDER, eventRef,
        data: { ...wait, round: 1 }, runEffect, nowMs });
      expect(result.ok).toBe(index === 0);
    }
    expect(store.read(ORDER_PATH).automationDueAt).toBe(readyAt);
    await runAutomationSweep({ db: store.db, runEffect, nowMs: readyAt - 1 });
    expect(effects).toEqual([]);
    expect(aliasPropagationWait(order, flow, mode, { nowMs: readyAt, minutes: '' })).toBeNull();
    await runAutomationSweep({ db: store.db, runEffect, nowMs: readyAt });
    await runAutomationSweep({ db: store.db, runEffect, nowMs: readyAt + 1 });
    expect(effects).toEqual([{ type: 'dispatch', mode, reason: 'alias_ready', attempts: 1 }]);
    expect(store.read(flowPath)).toMatchObject({ aliasReadyAt: null, dispatch: { attempts: 1 } });
  });

  it('uses the configured window and passes pre-existing aliases immediately', async () => {
    const { aliasPropagationWait } = await import('../scripts/assisted-application/lib/alias-readiness.mjs');
    expect(aliasPropagationWait({ candidateAlias: { active: true } }, {}, 'submit', { nowMs: T0 })).toBeNull();
    expect(aliasPropagationWait({ candidateAlias: { active: true, ruleCreatedAt: T0 } }, {}, 'submit',
      { nowMs: T0 + 1000, minutes: '5' })).toMatchObject({ readyAt: T0 + 5 * 60_000 });
  });
});

describe('paper-only admin and recovery', () => {
  it('keeps implicit upload delivery and its stored file when saving the owner checklist', async () => {
    const { handleAutomationAdminAction, loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');
    const flowPath = `${ORDER_PATH}/automation/flow`;
    const draftPath = `${ORDER_PATH}/ai_drafts/current`;
    const requiredDocument = { id: 'reports', label: 'Certificati di studio', required: true };
    const documents = { reports: { files: [{ key: `assisted-application-uploads/${ORDER}/doc-reports-0-abcd1234.pdf`, detectedType: 'pdf' }] } };
    const submissionMethod = { method: 'postal', quote: 'La candidatura deve pervenire in busta chiusa.' };
    const postalSubmissionProposal = { recipient: 'Ufficio di prova', address: 'Via immaginaria 4', deadline: 'Entro venerdì', envelopeMarking: 'Concorso', instructions: '', photoRequested: false };
    store = createMemoryFirestore({
      [ORDER_PATH]: paidOrder(),
      [flowPath]: { state: 'owner_review', round: 1, documents },
      [draftPath]: { ...readyDraft(), requiredDocuments: [requiredDocument], submissionMethod, postalSubmissionProposal },
    });
    const bucket = { file: vi.fn(() => ({ delete: vi.fn(async () => {}) })) };
    const result = await handleAutomationAdminAction(store.db, {
      action: 'automationSetRequiredDocuments', orderId: ORDER, documents: [{ ...requiredDocument, delivery: 'upload' }],
    }, 'owner@example.test', { runEffect, bucket, nowMs: T0 });
    expect(result).toMatchObject({ ok: true, count: 1 });
    expect(bucket.file).not.toHaveBeenCalled();
    expect(store.read(flowPath)?.documents).toEqual(documents);
    expect((await loadAutomationForAdmin(store.db, ORDER))?.draft).toMatchObject({
      submissionMethod, postalSubmissionProposal, uploadedDocumentIds: ['reports'],
    });
  });

  it('does not claim a watchdog redispatch for a paper-only application', async () => {
    const flowPath = `${ORDER_PATH}/automation/flow`;
    const dispatch = { mode: 'submit', round: 1, requestedAt: T0, attempts: 1 };
    store = createMemoryFirestore({
      [ORDER_PATH]: paidOrder(),
      [flowPath]: { state: 'submitting', round: 1, dispatch },
      [`${ORDER_PATH}/ai_drafts/current`]: { ...readyDraft(), submissionMethod: { method: 'postal' } },
    });
    const args = { db: store.db, orderId: ORDER, nowMs: T0 + RUN_WATCHDOG_MS };
    expect(await claimWatchdogDispatch(args)).toBeNull();
    expect(store.read(flowPath)?.dispatch).toEqual(dispatch);
    await store.db.collection('assisted_applications').doc(ORDER).collection('ai_drafts').doc('current').set({ acknowledgedFlags: { paper_only: T0 } }, { merge: true });
    expect((await claimWatchdogDispatch(args))?.dispatch).toMatchObject({ attempts: 2 });
  });
});
