#!/usr/bin/env node
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { currentPortalCodeVersion } from './lib/portal-code-version.mjs';
/**
 * Assisted-application agent — entry point of
 * .github/workflows/assisted-application-agent.yml.
 *
 *   node scripts/assisted-application/agent.mjs --order <id> --mode draft|submit --round <n>
 *
 * The run is dispatched by the Cloud Functions (assistedApplicationAutomation.js)
 * with the order id only. It reads everything else from Firestore/Storage,
 * masks every personal value before use, and reports back by adding one
 * document to `assisted_applications/{id}/automation_events`, which a
 * Firestore trigger applies to the flow. Stdout and the step summary carry
 * states and codes only: this repository is public.
 */

import { appendFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ASSISTED_APPLICATION_STORAGE_BUCKET } from '../../functions/src/assistedApplicationCvCheck.js';
import { ASSISTED_APPLICATION_ORDER_ID_RE } from '../../functions/src/assistedApplicationConstants.js';
import { aliasLocalPart } from '../../functions/src/assistedApplicationAlias.js';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { buildDraft, DraftAbort } from './lib/draft.mjs';
import { saveCachedJobQuestions } from './lib/preharvest.mjs';
import { maskValues, personalValuesOf, runKeyFrom } from './lib/secure-run.mjs';
import { portalAccountStore } from './lib/portal/account.mjs';
import { portalKnowledgeStore } from './lib/portal/knowledge.mjs';
import { createPlanReuse, planReuseEnabled, planReuseStore } from '../../functions/src/assistedApplicationPlanReuse.js';
import { CODEX_FALLBACK_MODEL } from '../lib/codex-fallback-contract.mjs';
import {
  canPersistPortalStopRecovery,
  candidateValues,
  persistPortalStopRecovery,
  portalPassRecord,
  portalStopRecoveryKey,
  redactStopReport,
} from './lib/portal/stop-report.mjs';
import { dedupePortalQuestions, portalQuestionKey, portalReaderErrorClass, readPortalRequirements } from './lib/portal/portal.mjs';
import { persistLivePortalRequirementsDetailed } from './lib/portal/merge-live-requirements.mjs';
import { scheduleFollowups } from '../../functions/src/assistedApplicationFollowup.js';
import { portalNeedsPlanner, submitApplication } from './lib/submit.mjs';
import { submissionGuard, submissionRefFor } from '../../functions/src/assistedApplicationSubmissionGuard.js';
import { persistPreparedPhoto as persistPreparedPhotoForSubmission } from './lib/persist-prepared-photo.mjs';
import { supersededPhotoPdf } from '../../functions/src/assistedApplicationTailoredCvPdf.js';
import { withRegisteredCandidateEmail } from '../../functions/src/assistedApplicationDocumentIdentity.js';
import { automationEligibility } from '../../functions/src/assistedApplicationAutomation.js';
import { loadRunnerAnswerContext } from '../../functions/src/assistedApplicationAnswerEvidence.js';
import { createAnswerSourceGuard } from '../../functions/src/assistedApplicationAnswerSourceGuard.js';
import { factCheckTokens } from '../../functions/src/assistedApplicationFlow.js';
import { boundRunnerEvent, questionDetailsForEvent } from './lib/question-details.mjs';
import { compactApplicationContract, mergeApplicationContracts } from './lib/portal/application-contract.mjs';
import { aliasPropagationWait } from './lib/alias-readiness.mjs';
import { shouldDownloadOriginalCv } from './lib/cv-download-policy.mjs';
import { readableCv } from './lib/sendable-files.mjs';

const BUCKET = ASSISTED_APPLICATION_STORAGE_BUCKET;
// dry_run: the submission without the final click, for the owner's tests.
const MODES = new Set(['draft', 'submit', 'dry_run']);
const DRAFT_STATES = new Set(['drafting', 'regenerating']);

function summary(line) {
  console.log(`[assisted-application] ${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

/**
 * A submit the fact gate stopped carries the gate's result of today
 * (lib/submit.mjs). It is taken out of the event, whose tokens quote the
 * candidate's texts, and returned as the draft keeps it: with the basis of the
 * draft's own check. Stored, the owner's panel lists the tokens and the flow
 * holds on them (evaluateRedFlags) until the owner confirms them.
 * @returns {object|null} the patch for ai_drafts/current
 */
export function takeFactCheck(event, draft) {
  if (!event.factCheck) return null;
  const patch = { factCheck: { ...event.factCheck, basis: draft?.factCheck?.basis || null } };
  // An older confirmation, stored without its warnings, covered the result the draft held: those warnings
  // are kept, so the new result's are not taken as confirmed (factCheckAcknowledged).
  if ((draft?.factCheckAcknowledgedAt || draft?.acknowledgedFlags?.fact_check) && !Array.isArray(draft?.factCheckAcknowledgedTokens)) {
    patch.factCheckAcknowledgedTokens = factCheckTokens(draft?.factCheck);
  }
  delete event.factCheck;
  return patch;
}

/** Error text safe for a public log: no addresses, no long free text. */
export function safeErrorCode(error) {
  const raw = error instanceof Error ? (error.code || error.message) : String(error);
  return String(raw)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\+?\d[\d\s/.-]{6,}\d/g, '<number>')
    .replace(/[^A-Za-z0-9_:.<> -]/g, '_')
    .slice(0, 120);
}

export function applicationRunErrorCode(error) {
  return portalReaderErrorClass(error) === 'download' ? 'apply_url_is_document' : safeErrorCode(error);
}

/** Add the same stable key to answers kept on the draft for later retries. */
function portalAnswersForDraft(portalAnswers) {
  if (!portalAnswers || !Array.isArray(portalAnswers.answers)) return portalAnswers;
  return {
    ...portalAnswers,
    answers: portalAnswers.answers.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const semanticKey = String(item.semanticKey || '').trim() || (String(item.question || '').trim() ? portalQuestionKey(item) : '');
      return semanticKey ? { ...item, semanticKey: semanticKey.slice(0, 500) } : item;
    }),
  };
}

/**
 * What left with the application (lib/submit.mjs `sent`: how it was packaged and why, the files with
 * their names and keys), on the draft for the owner's panel and the candidate's page, before the event
 * moves the flow to `submitted`; the record of the attempt (`sentAttempt`) gives way to it. Never in the
 * automation event or the log: the file names carry the candidate's name. A dry run keeps nothing. A
 * write that fails never turns a sent application into a failure: the submission guard and the
 * encrypted evidence hold the same record.
 */
export async function keepSentRecord(event, { draftRef, dryRun }) {
  if (!event?.sent) return;
  const { sent } = event;
  delete event.sent;
  if (dryRun) return;
  try {
    await draftRef.set({ sent, sentAttempt: null }, { merge: true });
  } catch (error) {
    summary(`sent record not kept on the draft: ${safeErrorCode(error)}`);
  }
}

/**
 * The run's draft, written whole in place of the previous one. The previous
 * tailored CV, when it carried the candidate's photo, is then named by no
 * document and is deleted at once (best effort: the purge of the order's
 * folder is the backstop), so a photo taken back in a later round is in no
 * PDF left behind.
 */
export async function writeDraft({ orderRef, bucket, draft, previousDraft }) {
  await orderRef.collection('ai_drafts').doc('current').set(draft);
  const superseded = supersededPhotoPdf(previousDraft);
  if (!superseded || superseded === draft.tailoredCv?.pdfKey) return;
  try {
    await bucket.file(superseded).delete({ ignoreNotFound: true });
  } catch (error) {
    summary(`superseded tailored cv not deleted: ${safeErrorCode(error)}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: { order: { type: 'string' }, mode: { type: 'string' }, round: { type: 'string' } },
  });
  const orderId = String(values.order || '');
  const mode = String(values.mode || '');
  const round = Number(values.round || '1');
  const runStartedAt = Date.now();
  if (!ASSISTED_APPLICATION_ORDER_ID_RE.test(orderId) || !MODES.has(mode) || !Number.isInteger(round) || round < 1 || round > 20) {
    throw new Error('invalid_arguments');
  }

  const db = await getFirestoreDb();
  const { getStorage } = await import('firebase-admin/storage');
  const bucket = getStorage().bucket(BUCKET);
  const orderRef = db.collection('assisted_applications').doc(orderId);
  const submissionRef = submissionRefFor(db, orderId);
  const [orderSnapshot, flowSnapshot, draftSnapshot, intakeSnapshot, submissionSnapshot] = await Promise.all([
    orderRef.get(),
    orderRef.collection('automation').doc('flow').get(),
    orderRef.collection('ai_drafts').doc('current').get(),
    orderRef.collection('automation').doc('intake').get(),
    submissionRef.get(),
  ]);
  if (!orderSnapshot.exists || !flowSnapshot.exists) {
    summary(`mode=${mode} skipped: no order or no flow`);
    return;
  }
  const order = orderSnapshot.data() || {};
  const flow = flowSnapshot.data() || {};
  const previousDraft = draftSnapshot.exists ? draftSnapshot.data() || null : null;
  // With what the candidate typed on the review page (a new phone, a new name...).
  maskValues([personalValuesOf(order, previousDraft?.profile || {}), Object.values(flow.formOverrides || {})]);

  // A run that no longer matches the flow (superseded round, state moved on)
  // must not write anything.
  if (Number(flow.round || 1) !== round
    || (mode === 'draft' && !DRAFT_STATES.has(flow.state))
    || (mode === 'submit' && flow.state !== 'submitting')) {
    summary(`mode=${mode} round=${round} skipped: flow is ${flow.state} round ${flow.round}`);
    return;
  }

  if (Number(flow.factRepairAttempts) > 0 && !automationEligibility(order, orderId).eligible) {
    summary(`mode=${mode} round=${round} skipped: fact recovery order is no longer eligible`);
    return;
  }

  if (mode !== 'dry_run' && flow.aliasReadyAt) {
    summary(`mode=${mode} round=${round} queued: alias_propagating`);
    return;
  }
  const aliasWait = aliasPropagationWait(order, flow, mode);
  if (aliasWait) {
    if (mode !== 'dry_run') {
      await orderRef.collection('automation_events').add({
        ...aliasWait, round, createdAt: Date.now(), runId: process.env.GITHUB_RUN_ID || null,
      });
    }
    summary(`mode=${mode} round=${round} event=alias_propagating`);
    return;
  }

  // Cross-posting answers are re-read from their attested sources for this
  // execution only. Never persist them into the target order's flow, where
  // they could outlive the source's consent or retention window.
  // When drafting a regenerated round (candidate_reject / owner_regenerate),
  // previousDraft.round still trails flow.round until writeDraft commits.
  const draftForAnswerContext = mode === 'draft' && previousDraft && Number(flow?.round) > (Number(previousDraft.round) || 0)
    ? { ...previousDraft, round: Number(flow.round) || 1 }
    : previousDraft;
  let answerContext = await loadRunnerAnswerContext({
    db, orderId, order, flow, draft: draftForAnswerContext, nowMs: Date.now(),
  });
  let executionFlow = answerContext.flow;
  maskValues([Object.values(executionFlow.answers || {}), Object.values(executionFlow.questionAnswers || {})]);

  const runKey = runKeyFrom();
  const events = orderRef.collection('automation_events');
  const dryRun = mode === 'dry_run';
  const report = async (event) => {
    // A dry run writes no event: whatever it finds (a closed ad, a question
    // for the candidate) must not move the flow, and the watchdog never sees it.
    // How long the phase took (the Codex broker reports no tokens): the server keeps it on the flow (assistedApplicationRunStats.js).
    const runStats = { phase: mode, ms: Date.now() - runStartedAt, ...(mode === 'draft' ? { provider: 'codex' } : {}) };
    if (!dryRun) await events.add(boundRunnerEvent({ ...event, runStats, round, mode, createdAt: Date.now(), runId: process.env.GITHUB_RUN_ID || null }));
    summary(`mode=${mode} round=${round} event=${event.type}${event.error ? ` error=${event.error}` : ''}${event.channel ? ` channel=${event.channel}` : ''}`);
  };

  let cvBuffer;
  let cvType;
  let cvConvertedFrom = null;
  // A photo, an ODT or an RTF is read and sent as the PDF made of it. What no converter opens stays on the order
  // and the person is asked for another version (`cv_unreadable`, assistedApplicationFlow.js).
  const loadOriginalCv = async () => {
    const failed = mode === 'draft' ? 'draft_failed' : 'submit_failed';
    try {
      const [stored] = await bucket.file(order.cvStorageKey).download();
      const cv = await readableCv(stored, order.cvStorageKey);
      if (!cv.type) {
        await report({ type: failed, error: `cv_unreadable:${cv.sourceType}` });
        return false;
      }
      ({ buffer: cvBuffer, type: cvType, convertedFrom: cvConvertedFrom } = cv);
      return true;
    } catch (error) {
      await report({ type: failed, error: `cv_unavailable:${safeErrorCode(error)}` });
      return false;
    }
  };

  if (mode === 'draft') {
    if (!await loadOriginalCv()) return;
    const { requestCodexBrokerJson } = await import('../lib/ai-models.mjs');
    const started = Date.now();
    let draftAccounts = null;
    try {
      const documentOrder = await withRegisteredCandidateEmail(order);
      if (documentOrder.documentAccountEmail) maskValues([documentOrder.documentAccountEmail]);
      const aliasActive = order.candidateAlias?.active === true && Boolean(aliasLocalPart(order.candidateAlias?.address));
      draftAccounts = aliasActive ? portalAccountStore({ db, orderId, key: runKey, mask: (value) => maskValues([value]) }) : null;
      const draft = await buildDraft({
        db, order: documentOrder, orderId, flow: executionFlow, previousDraft, cvBuffer, cvType, bucket, runKey,
        intake: intakeSnapshot.exists ? intakeSnapshot.data() : null,
        codex: (request) => requestCodexBrokerJson(request),
        // A portal form read ahead: its questions and required file fields reach the first review.
        // Only pass portal account credentials when the order's routing alias is active so any
        // ATS account verification/reminder e-mails land on our alias and never on the user.
        accounts: draftAccounts,
        knowledge: aliasActive ? portalKnowledgeStore({ db }) : null,
        readPortalRequirements,
      });
      await writeDraft({ orderRef, bucket, draft, previousDraft });
      const discoveredPortalQuestions = (draft.questions || []).filter((question) => question?.source === 'portal');
      if (discoveredPortalQuestions.length) {
        await saveCachedJobQuestions(db, order.jobUrl, discoveredPortalQuestions, { source: 'portal_preread' }).catch(() => {});
      }
      summary(`draft ready in ${Math.round((Date.now() - started) / 1000)}s: verdict=${draft.verdict} channel=${draft.channel?.type} questions=${draft.questions.length} factWarnings=${draft.factCheck.unsupported.length}`);
      await report({ type: 'draft_ready' });
    } catch (error) {
      if (error instanceof DraftAbort) {
        if (error.portalContract && !dryRun) {
          await orderRef.collection('ai_drafts').doc('current').set({ portalContract: error.portalContract }, { merge: true }).catch(() => {});
        }
        await report({ type: error.eventType, error: safeErrorCode(error) });
      } else await report({ type: 'draft_failed', error: applicationRunErrorCode(error) });
    } finally {
      // The candidate's lease on a portal account goes back with the run (accountDeposit.mjs).
      await draftAccounts?.release?.().catch(() => {});
    }
    return;
  }

  if (!previousDraft || previousDraft.status !== 'ready' || Number(previousDraft.round) !== round) {
    await report({ type: 'submit_failed', error: 'draft_missing_for_round' });
    return;
  }
  // The planner's broker did not start in this run (2026-10-07: the sandbox set-up of its CLI failed after
  // 94 s): the portal would be skipped and the order handed to the owner as if the robot had not got through
  // it. Another run instead: a «broker» error is transient for the flow (assistedApplicationFlow.js).
  if (!process.env.CODEX_AUTH_BROKER_SOCKET && portalNeedsPlanner(previousDraft)) {
    await report({ type: 'submit_failed', error: 'codex_broker_unavailable' });
    return;
  }
  // A portal may have asked the same semantic question twice after changing
  // its wording («Qual è la tua via e il numero civico?» / «Qual è la via e
  // il numero civico?»). Clean the review list before building the candidate
  // context, so an old duplicate is not shown or answered again on retry.
  const normalizedQuestions = dedupePortalQuestions(previousDraft.questions || []);
  const submitDraft = normalizedQuestions.length === (previousDraft.questions || []).length
    ? previousDraft
    : { ...previousDraft, questions: normalizedQuestions };
  if (!dryRun && submitDraft !== previousDraft) {
    await orderRef.collection('ai_drafts').doc('current').set({ questions: normalizedQuestions }, { merge: true });
  }
  if (submitDraft !== previousDraft) {
    answerContext = await loadRunnerAnswerContext({ db, orderId, order, flow, draft: submitDraft, nowMs: Date.now() });
    executionFlow = answerContext.flow;
    maskValues([Object.values(executionFlow.answers || {}), Object.values(executionFlow.questionAnswers || {})]);
  }
  const answerSourceGuard = dryRun ? null : createAnswerSourceGuard({ orderId, order, flow, draft: submitDraft,
    answerEvidence: answerContext.answerEvidence, nowMs: Date.now() });
  if (shouldDownloadOriginalCv({ mode, draft: submitDraft, flow: executionFlow, order })
    && !await loadOriginalCv()) return;
  const submitAccounts = portalAccountStore({ db, orderId, key: runKey, mask: (value) => maskValues([value]) });
  try {
    const { sendEmailCascade } = await import('../../functions/src/emailCascade.js');
    const { requestCodexBrokerJson } = await import('../lib/ai-models.mjs');
    // A form this order already planned skips the model call (off unless the switch says "on").
    const planReuse = planReuseEnabled() ? createPlanReuse({
      store: planReuseStore({ db, orderId, key: runKey }), secret: runKey, model: CODEX_FALLBACK_MODEL,
      log: (line) => console.log(`[assisted-application] ${line}`),
    }) : null;
    const event = await submitApplication({
      order, orderId, flow: executionFlow, draft: submitDraft, cvBuffer, cvType, cvConvertedFrom, bucket, runKey, sendCascade: sendEmailCascade,
      portalStopRecovery: submissionSnapshot.data()?.portalStopRecovery,
      planReuse,
      dryRun,
      submissionGuard: dryRun ? null : submissionGuard(db, orderId, round, { answerSourceGuard }),
      codex: process.env.CODEX_AUTH_BROKER_SOCKET ? (request) => requestCodexBrokerJson(request) : null,
      // Portal accounts on the order's alias: passwords masked in the log, encrypted in Firestore.
      accounts: submitAccounts,
      // What each portal taught earlier confirmed submissions (self-correction, level 2).
      knowledge: portalKnowledgeStore({ db }),
      decisionDb: db,
      // The record of a send whose outcome may stay unknown, on the draft before the send (null: it failed
      // for certain). A dry run sends nothing.
      keepSentAttempt: dryRun ? null : (sentAttempt) => orderRef.collection('ai_drafts').doc('current').set({ sentAttempt }, { merge: true }),
      persistPreparedPhoto: dryRun ? null : (preparedPhoto) => persistPreparedPhotoForSubmission({
        db, orderRef, draft: submitDraft, flow: executionFlow, ...preparedPhoto,
      }),
    });
    if (planReuse) {
      const { reused, callsAvoided, modelCalls, discarded, bypassed } = planReuse.stats();
      summary(`mode=${mode} round=${round} plan reuse: reused=${reused} calls_avoided=${callsAvoided} model_calls=${modelCalls} discarded=${discarded} bypassed=${bypassed}`);
    }
    // Refresh an existing question's live type/catalogue before the backend
    // consumes this event. A superseded run cannot replace the current draft.
    if (!dryRun && event.type === 'submit_needs_candidate'
      && (Array.isArray(event.questions) || Array.isArray(event.documents))) {
      const persisted = await persistLivePortalRequirementsDetailed({ db, orderRef, expected: { order, flow: flowSnapshot.data() || {}, draft: submitDraft }, round, event });
      if (!persisted.ok) {
        summary(`mode=${mode} round=${round} skipped: requirement context changed (${persisted.reason})`);
        await report({ type: 'submit_failed', error: `requirement_context_changed:${persisted.reason}` });
        return;
      }
      const details = questionDetailsForEvent(event.questionDetails, portalQuestionKey);
      if (details.length) {
        event.questionDetails = details;
        await saveCachedJobQuestions(db, order.jobUrl, details, { source: 'portal_discovery' });
      } else delete event.questionDetails;
    }
    // What left (lib/submit.mjs), on the draft first: before the event marks the order sent (whatever it
    // sets off, the candidate's «inviata» e-mail and the review page, finds it there), and before every
    // other after-send write, so one of them failing never loses the record of a send that happened.
    if (event.type === 'submit_handoff') {
      try { event.portalCodeVersion = currentPortalCodeVersion(); } catch { /* A missing source marker cannot lose the real outcome. */ }
    }
    await keepSentRecord(event, { draftRef: orderRef.collection('ai_drafts').doc('current'), dryRun });
    // An application sent by e-mail gets its follow-ups (day 7 and 14); the
    // recipient and subject stay in Firestore, not in the automation event.
    if (event.followup && !dryRun) {
      await scheduleFollowups(db, orderId, event.followup);
      delete event.followup;
    }
    // A WhatsApp application: its link goes on the order, for the candidate's
    // «inviata» e-mail with the steps (assistedApplicationNotifications.js).
    if (event.whatsappUrl) {
      if (!dryRun) await orderRef.set({ submissionChannel: 'whatsapp', whatsappApplyUrl: String(event.whatsappUrl).slice(0, 1000) }, { merge: true });
      delete event.whatsappUrl;
    }
    // What the portal received (career-ops application-answers), next to the
    // draft for the interview prep and Valerie's panel; never in the event or the log.
    if (event.portalAnswers) {
      event.portalAnswers = portalAnswersForDraft(event.portalAnswers);
      if (!dryRun && Array.isArray(event.portalAnswers?.answers) && event.portalAnswers.answers.length) {
        await orderRef.collection('ai_drafts').doc('current').set({ portalAnswers: event.portalAnswers }, { merge: true });
      }
      delete event.portalAnswers;
    }
    // Where the runner stopped (self-correction, level 3): stripped of every
    // value of the candidate, for the workflow's fix-issue step; never in the event.
    const stopReport = event.stopReport;
    if (stopReport) {
      const file = process.env.ASSISTED_APPLICATION_STOP_REPORT;
      if (file) {
        const values = candidateValues([
          personalValuesOf(order, previousDraft?.profile || {}),
          Object.values(flow.answers || {}),
          Object.values(flow.formOverrides || {}),
          order.candidateAlias?.address || '',
        ]);
        const cleanStopReport = redactStopReport(event.stopReport, values);
        const recoveryKey = portalStopRecoveryKey({
          host: cleanStopReport.host,
          path: cleanStopReport.path,
          reason: cleanStopReport.reason,
        });
        let recoveryReady = false;
        if (canPersistPortalStopRecovery({ mode, key: recoveryKey, round, submissionRef })) {
          try {
            recoveryReady = await persistPortalStopRecovery({ db, submissionRef, key: recoveryKey, round });
            if (!recoveryReady) {
              summary('portal stop recovery key not persisted');
            }
          } catch {
            // The issue marker is still useful; recovery remains fail-closed without its durable order key.
            summary('portal stop recovery key not persisted');
          }
        } else {
          summary('portal stop recovery context unavailable');
        }
        writeFileSync(file, JSON.stringify({ ...cleanStopReport, recoveryReady }));
      }
      delete event.stopReport;
    }
    const portalPass = event.portalPass;
    if (portalPass && !stopReport) {
      const file = process.env.ASSISTED_APPLICATION_PORTAL_PASS;
      if (file) writeFileSync(file, JSON.stringify(portalPassRecord(portalPass, mode)));
    }
    delete event.portalPass;
    const applicationContract = compactApplicationContract(event.applicationContract);
    if (applicationContract && !dryRun) {
      const mergedContract = mergeApplicationContracts(previousDraft?.portalContract || null, applicationContract);
      if (mergedContract) await orderRef.collection('ai_drafts').doc('current').set({ portalContract: mergedContract }, { merge: true });
    }
    delete event.applicationContract;
    // The fact gate's result of a stopped submit, next to the draft before the
    // event moves the flow; never in the event or the log.
    const factCheckPatch = takeFactCheck(event, previousDraft);
    if (factCheckPatch && !dryRun) await orderRef.collection('ai_drafts').doc('current').set(factCheckPatch, { merge: true });
    await report(event);
    // «Chi contattare in azienda»: once the send is reported, best effort and after it (never a failure of the run).
    if (!dryRun && event.type === 'submit_succeeded') {
      try {
        const { findContactsAfterSend } = await import('./lib/contacts.mjs');
        const contacts = await findContactsAfterSend({ db, orderRef, orderId, draft: submitDraft });
        if (contacts.status !== 'off') summary(`contacts search: ${contacts.status}`);
      } catch (error) {
        summary(`contacts search: ${safeErrorCode(error)}`);
      }
    }
  } catch (error) {
    await report({ type: 'submit_failed', error: applicationRunErrorCode(error) });
  } finally {
    await submitAccounts.release?.().catch(() => {});
  }
}

const invokedDirectly = isInvokedDirectly(import.meta.url);
if (invokedDirectly) main().catch((error) => {
  console.error('[assisted-application] fatal', safeErrorCode(error));
  process.exitCode = 1;
});
