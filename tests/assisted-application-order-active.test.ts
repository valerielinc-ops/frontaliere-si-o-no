import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES,
  ASSISTED_APPLICATION_PAYMENT_OPTIONS,
  canStartAssistedApplicationWork,
  isAssistedApplicationOrderActive,
} from '../functions/src/assistedApplicationConstants.js';
import { automationEligibility } from '../functions/src/assistedApplicationAutomation.js';
import { canWithdrawApplication } from '../functions/src/assistedApplicationWithdrawal.js';
import { importableApplicationCv } from '../functions/src/candidateProfileApplicationImport.js';
import { localDispatchStaleReason } from '../functions/src/assistedApplicationSwissRunner.js';
import { isPaid } from '../functions/src/assistedApplicationNotifications.js';
import { portalRecoveryDefinitelyUnsent } from '../functions/src/assistedApplicationPortalRecoveryPolicy.js';
import { needsRecovery } from '../scripts/recover-assisted-application-orders.mjs';
import { includesOrder } from '../scripts/assisted-application/sla-report.mjs';
import { postingWithdrawalBlocker } from '../scripts/assisted-application/reconcile-posting-withdrawals.mjs';
import { directRules, matchBlock } from './helpers/firestoreRulesBlock';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { NOW, ON_SUBMISSION } = ASSISTED_APPLICATION_PAYMENT_OPTIONS;
const ORDER_ID = 'order_TEST01';

// Invented order: nothing here comes from a real candidate.
const order = (overrides: Record<string, unknown> = {}) => ({
  userId: 'user_test_1',
  paymentStatus: 'paid',
  submissionStatus: 'awaiting_upload',
  consentVersion: 'assisted-application-v3',
  consentedAt: 1_700_000_000_000,
  cvStorageKey: `assisted-application-uploads/${ORDER_ID}/cv-test.pdf`,
  cvFileCheck: { key: `assisted-application-uploads/${ORDER_ID}/cv-test.pdf`, verdict: 'ok', detectedType: 'pdf' },
  ...overrides,
});
const cardRegistered = (overrides: Record<string, unknown> = {}) => order({
  paymentStatus: 'authorized', paymentOption: ON_SUBMISSION, ...overrides,
});

describe('isAssistedApplicationOrderActive', () => {
  it('keeps today\'s orders exactly as they were: paid works, nothing else does', () => {
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'paid' })).toBe(true);
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'paid', paymentOption: NOW })).toBe(true);
    for (const paymentStatus of ['pending', 'failed', 'refunded', 'authorized', 'charge_failed', '', undefined, null]) {
      expect(isAssistedApplicationOrderActive({ paymentStatus })).toBe(false);
    }
    expect(isAssistedApplicationOrderActive({})).toBe(false);
    expect(isAssistedApplicationOrderActive(null)).toBe(false);
    expect(isAssistedApplicationOrderActive(undefined)).toBe(false);
  });

  it('works an on_submission order from the moment the card is registered', () => {
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'authorized', paymentOption: ON_SUBMISSION })).toBe(true);
    // The charge goes through at sending: the order becomes `paid` and stays active.
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'paid', paymentOption: ON_SUBMISSION })).toBe(true);
  });

  it('never trusts `authorized` or `charge_failed` without the on_submission option', () => {
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'authorized', paymentOption: NOW })).toBe(false);
    expect(isAssistedApplicationOrderActive({
      paymentStatus: 'charge_failed', paymentOption: NOW, submissionStatus: 'submitted',
    })).toBe(false);
  });

  it('keeps a failed charge active only once the application was sent', () => {
    const failed = { paymentStatus: 'charge_failed', paymentOption: ON_SUBMISSION };
    expect(isAssistedApplicationOrderActive(failed)).toBe(false);
    expect(isAssistedApplicationOrderActive({ ...failed, submissionStatus: 'in_progress' })).toBe(false);
    expect(isAssistedApplicationOrderActive({ ...failed, submissionStatus: 'submitted' })).toBe(true);
    expect(isAssistedApplicationOrderActive({ ...failed, submittedAt: 1_700_000_000_000 })).toBe(true);
  });

  it('refunded, failed and pending on_submission orders are never worked', () => {
    for (const paymentStatus of ['refunded', 'failed', 'pending']) {
      expect(isAssistedApplicationOrderActive({ paymentStatus, paymentOption: ON_SUBMISSION, submissionStatus: 'submitted' })).toBe(false);
    }
  });

  it('lists exactly the states a Firestore `in` query needs', () => {
    expect([...ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES]).toEqual(['paid', 'authorized', 'charge_failed']);
    expect(Object.isFrozen(ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES)).toBe(true);
    expect(ASSISTED_APPLICATION_PAYMENT_OPTIONS).toEqual({ NOW: 'now', ON_SUBMISSION: 'on_submission' });
  });
});

describe('canStartAssistedApplicationWork', () => {
  it('only paid and card-registered orders may start or resume work', () => {
    expect(canStartAssistedApplicationWork({ paymentStatus: 'paid' })).toBe(true);
    expect(canStartAssistedApplicationWork({ paymentStatus: 'paid', paymentOption: ON_SUBMISSION })).toBe(true);
    expect(canStartAssistedApplicationWork({ paymentStatus: 'authorized', paymentOption: ON_SUBMISSION })).toBe(true);
    for (const order of [
      { paymentStatus: 'authorized' },
      { paymentStatus: 'pending' }, { paymentStatus: 'failed' }, { paymentStatus: 'refunded' }, {}, null, undefined,
    ]) expect(canStartAssistedApplicationWork(order)).toBe(false);
  });

  it('a failed charge stays handled (active) but never starts or resumes work', () => {
    for (const extra of [{ submissionStatus: 'submitted' }, { submittedAt: 1 }, { submissionStatus: 'withdrawn', submittedAt: 1 }]) {
      const failed = { paymentStatus: 'charge_failed', paymentOption: ON_SUBMISSION, ...extra };
      expect(canStartAssistedApplicationWork(failed)).toBe(false);
    }
    expect(isAssistedApplicationOrderActive({ paymentStatus: 'charge_failed', paymentOption: ON_SUBMISSION, submissionStatus: 'submitted' })).toBe(true);
  });

  it('a card-registered order whose charge was cancelled (not_due) is still handled but never started or resumed', () => {
    const cancelled = { paymentStatus: 'authorized', paymentOption: ON_SUBMISSION, submissionStatus: 'withdrawn', submissionCharge: { status: 'not_due', reason: 'withdrawn' } };
    expect(isAssistedApplicationOrderActive(cancelled)).toBe(true);
    expect(canStartAssistedApplicationWork(cancelled)).toBe(false);
    const open = { ...cancelled, submissionStatus: 'awaiting_upload', submissionCharge: { status: 'scheduled' } };
    expect(canStartAssistedApplicationWork(open)).toBe(true);
    // A paid order is never affected by the marker of an earlier charge story.
    expect(canStartAssistedApplicationWork({ paymentStatus: 'paid', submissionCharge: { status: 'not_due' } })).toBe(true);
  });
});

describe('a failed charge after sending: followed, never restarted', () => {
  const failedCharge = (overrides: Record<string, unknown> = {}) => order({
    paymentStatus: 'charge_failed', paymentOption: ON_SUBMISSION, submissionStatus: 'in_progress', submittedAt: 1, ...overrides,
  });

  it('does not start the automation, nor resume a portal recovery or a Swiss runner request', () => {
    expect(automationEligibility(failedCharge(), ORDER_ID).eligible).toBe(false);
    expect(automationEligibility(failedCharge(), ORDER_ID).reason).toBe('not_paid');
    const item = { mode: 'submit', round: 1, requestedAt: 5 };
    const flow = { state: 'submitting', round: 1, dispatch: { requestedAt: 5 } };
    expect(localDispatchStaleReason(item, flow, failedCharge())).toBe('order_not_paid');
    const held = { round: 1, state: 'needs_candidate_action', heldBy: [], portalCodeVersion: 'old' };
    expect(portalRecoveryDefinitelyUnsent({ order: failedCharge(), flow: held, draft: {}, version: 'new' })).toBe(false);
  });

  it('still lets the candidate and the notifications follow it', () => {
    expect(isPaid(failedCharge({ submissionStatus: 'submitted' }))).toBe(true);
    expect(canWithdrawApplication({ order: failedCharge({ submissionStatus: 'submitted' }), flow: { state: 'candidate_review' } })).toBe(false);
  });
});

describe('main paths with an on_submission / authorized order', () => {
  it('starts the automation once the CV is verified', () => {
    expect(automationEligibility(cardRegistered(), ORDER_ID)).toEqual({ eligible: true, reason: null });
    expect(automationEligibility(order(), ORDER_ID)).toEqual({ eligible: true, reason: null });
    expect(automationEligibility(order({ paymentStatus: 'pending' }), ORDER_ID)).toEqual({ eligible: false, reason: 'not_paid' });
    // A failed charge before sending is not a reason to start anything.
    expect(automationEligibility(cardRegistered({ paymentStatus: 'charge_failed' }), ORDER_ID).eligible).toBe(false);
  });

  it('lets the candidate withdraw a card-registered application not yet sent', () => {
    const flow = { state: 'candidate_review' };
    expect(canWithdrawApplication({ order: cardRegistered(), flow })).toBe(true);
    expect(canWithdrawApplication({ order: order({ paymentStatus: 'refunded' }), flow })).toBe(false);
    expect(canWithdrawApplication({ order: cardRegistered({ submissionStatus: 'submitted' }), flow })).toBe(false);
  });

  it('imports the CV of a card-registered order into the profile', () => {
    expect(importableApplicationCv(cardRegistered(), 'user_test_1', ORDER_ID)).toBe(`assisted-application-uploads/${ORDER_ID}/cv-test.pdf`);
    expect(importableApplicationCv(cardRegistered({ paymentStatus: 'failed' }), 'user_test_1', ORDER_ID)).toBeNull();
  });

  it('keeps the Swiss runner request alive for a card-registered order', () => {
    const item = { mode: 'submit', round: 1, requestedAt: 5 };
    const flow = { state: 'submitting', round: 1, dispatch: { requestedAt: 5 } };
    expect(localDispatchStaleReason(item, flow, cardRegistered())).not.toBe('order_not_paid');
    expect(localDispatchStaleReason(item, flow, order({ paymentStatus: 'refunded' }))).toBe('order_not_paid');
  });

  it('sends the notifications of a card-registered order, once (the later charge does not repeat them)', () => {
    expect(isPaid(cardRegistered())).toBe(true);
    expect(isPaid(cardRegistered({ paymentStatus: 'paid' }))).toBe(true);
    expect(isPaid(order({ paymentStatus: 'pending' }))).toBe(false);
  });

  it('recovers undelivered intros of card-registered orders and reports them in the SLA', () => {
    expect(needsRecovery(cardRegistered())).toBe(true);
    expect(needsRecovery(order({ paymentStatus: 'failed' }))).toBe(false);
    expect(includesOrder(cardRegistered())).toBe(true);
    expect(includesOrder(order({ paymentStatus: 'refunded' }))).toBe(false);
    // A sent application leaves the SLA report whatever its charge did.
    expect(includesOrder(cardRegistered({ paymentStatus: 'charge_failed', submittedAt: 1 }))).toBe(false);
  });

  it('reconciles posting withdrawals and portal code recovery for card-registered orders', () => {
    expect(postingWithdrawalBlocker({ order: cardRegistered() })).not.toBe('not_paid');
    expect(postingWithdrawalBlocker({ order: order({ paymentStatus: 'pending' }) })).toBe('not_paid');
    const flow = { round: 1, state: 'needs_candidate_action', heldBy: [], portalCodeVersion: 'old' };
    expect(portalRecoveryDefinitelyUnsent({ order: cardRegistered({ paymentStatus: 'failed' }), flow, draft: {}, version: 'new' })).toBe(false);
  });
});

describe('rules carry the same rule as the helper', () => {
  const firestoreRules = readFileSync(resolve(repoRoot, 'firestore.rules'), 'utf8');
  const storageRules = readFileSync(resolve(repoRoot, 'storage.rules'), 'utf8');

  it('firestore.rules lets the owner update an active order, not only a paid one', () => {
    const block = directRules(matchBlock(firestoreRules, 'match /assisted_applications/{orderId}'));
    expect(block).toContain('isAssistedApplicationOrderActive(resource.data)');
    expect(block).not.toContain("resource.data.paymentStatus == 'paid'");
    expect(block).toContain('request.resource.data.paymentStatus == resource.data.paymentStatus');
  });

  it('storage.rules lets the owner of an active order upload the CV', () => {
    const block = directRules(matchBlock(storageRules, 'match /assisted-application-uploads/{orderId}/{file}'));
    expect(block).toContain('assistedApplicationOrderActive(orderId)');
    expect(block).not.toContain("paymentStatus == 'paid'");
  });

  it.each([
    ['firestore.rules', firestoreRules, /function isAssistedApplicationOrderActive\(order\) \{[\s\S]*?\n    \}\n/],
    ['storage.rules', storageRules, /function assistedApplicationOrderActive\(orderId\) \{[\s\S]*?\n    \}\n/],
  ])('%s states the same states and option as the helper', (_name, source, pattern) => {
    const fn = source.match(pattern)?.[0] ?? '';
    expect(fn).not.toBe('');
    for (const token of ["'paid'", "'authorized'", "'charge_failed'", "'on_submission'", "'submitted'", 'submittedAt']) {
      expect(fn).toContain(token);
    }
    expect(fn).not.toContain("'refunded'");
    expect(fn).not.toContain("'pending'");
  });
});

// Closed list of the places where a payment status is still compared with 'paid'. They all concern the
// collection of the money (checkout, webhooks, recovery, refunds, revenue, Ads/Analytics conversions) or the
// 30-day concierge service, a different collection with its own payment. Whether an assisted order may be
// worked on is decided by isAssistedApplicationOrderActive() and nowhere else: a new comparison fails this
// test until it is either moved to the helper or added here with its reason.
const PAYMENT_ONLY = 'incasso: checkout, webhook, recupero pagamenti';
const CONCIERGE = 'servizio concierge (application_concierge_services), altra collezione';
const REVENUE = 'ricavi / conversioni / riconciliazione dei pagamenti';
const PAID_COMPARISONS: Record<string, { count: number; why: string }> = {
  'components/community/ApplicationConciergePortal.tsx': { count: 2, why: CONCIERGE },
  'components/community/AssistedApplicationUpload.tsx': { count: 1, why: `${REVENUE} (l'acquisto si conta all'incasso: una carta registrata non è un ricavo)` },
  'components/pages/UserProfile.tsx': { count: 1, why: `${CONCIERGE} (scorciatoia dal profilo)` },
  'firestore.rules': { count: 1, why: 'la regola condivisa: isAssistedApplicationOrderActive (stessa del helper JS)' },
  'services/assistedApplicationOrderConfirmationTracking.ts': { count: 1, why: `${REVENUE} (l'evento «ordine confermato» si conta una volta, dopo la conferma del server; una carta registrata vale solo con «paga dopo»)` },
  'services/assistedApplicationPaymentView.ts': { count: 2, why: `${PAYMENT_ONLY} (pannello: «Pagato» e «Addebito riuscito» solo a pagamento avvenuto; non decide se un ordine è lavorabile)` },
  'storage.rules': { count: 2, why: 'la regola condivisa assistedApplicationOrderActive + caricamento CV del concierge' },
  'functions/index.js': { count: 6, why: `${CONCIERGE}: trigger di notifica, conversioni e incasso del servizio` },
  'functions/src/applicationConciergeAutoAccept.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeCheckout.js': { count: 10, why: `${CONCIERGE} (checkout)` },
  'functions/src/applicationConciergeConstants.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeCore.js': { count: 3, why: CONCIERGE },
  'functions/src/applicationConciergeLifecycle.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeLifecyclePolicy.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeMatching.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeMaterialCopy.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationConciergeNotifications.js': { count: 4, why: CONCIERGE },
  'functions/src/applicationConciergePaymentReminders.js': { count: 1, why: CONCIERGE },
  'functions/src/applicationContactsStore.js': { count: 1, why: 'contatti in azienda dopo un invio manuale (#22899): si cercano solo per una candidatura inviata e già saldata, non per un ordine ancora da incassare' },
  'functions/src/assistedApplicationAdminCore.js': { count: 2, why: 'rimborso del proprietario: si rimborsa solo ciò che è stato addebitato (payment_not_refundable)' },
  'functions/src/assistedApplicationCheckout.js': { count: 18, why: `${PAYMENT_ONLY} (creazione e ripresa del checkout, anche il rifiuto di un ordine non pagato più caro del prezzo letto; conferma dell’incasso dopo il ritiro)` },
  'functions/src/assistedApplicationConstants.js': { count: 1, why: 'il helper stesso' },
  'functions/src/assistedApplicationNotifications.js': { count: 5, why: `${PAYMENT_ONLY} (e-mail «paga dopo»: la ricevuta parte solo se l'addebito è riuscito, mai per un ordine ancora autorizzato. Il recupero di un recapito errato esclude gli ordini già pagati)` },
  'functions/src/assistedApplicationPaymentRecovery.js': { count: 8, why: `${PAYMENT_ONLY} (anche l'esito di una ricevuta SumUp ricontrollata: importo giusto o errore; e, dopo una carta rifiutata, un ordine nel frattempo saldato non torna a chiedere la carta)` },
  'functions/src/assistedApplicationSubmissionCharge.js': { count: 3, why: `${PAYMENT_ONLY} (addebito «paga dopo»: un ordine già saldato passa alla chiusura dell’addebito e allo spegnimento della carta anche se il ritiro è in coda)` },
  'functions/src/assistedApplicationUnpaidWithdrawal.js': { count: 1, why: `${PAYMENT_ONLY} (ritiro: un incasso confermato annulla il ritiro ancora dovuto o viene segnalato al proprietario quando il ritiro è registrato)` },
  'functions/src/assistedApplicationSumupWebhook.js': { count: 2, why: `${PAYMENT_ONLY} (webhook SumUp)` },
  'functions/src/metaConversionsApi.js': { count: 1, why: `${REVENUE} (conversione Meta del concierge)` },
  'functions/src/sumupPaymentTest.js': { count: 1, why: `${PAYMENT_ONLY} (prova pagamento SumUp)` },
  'scripts/analytics/house-ad-readout.mjs': { count: 1, why: `${REVENUE} (acquisti del concierge)` },
  'scripts/lib/payments-health-data.mjs': { count: 2, why: REVENUE },
};

// Where a failed charge after sending must still be followed (status, answers, notifications, withdrawal, checks
// after sending, document rechecks, the panel).
const HANDLED_FILES = [
  'components/community/AssistedApplicationUpload.tsx',
  'components/pages/AssistedApplicationAutomationPanel.tsx',
  'functions/src/assistedApplicationAdminCore.js',
  'functions/src/assistedApplicationAutomation.js',
  'functions/src/assistedApplicationCandidateStatus.js',
  'functions/src/assistedApplicationCvUrl.js',
  'functions/src/assistedApplicationDocumentRecheck.js',
  'functions/src/assistedApplicationExternalPreview.js',
  'functions/src/assistedApplicationNotifications.js',
  'functions/src/assistedApplicationSpontaneous.js',
  'functions/src/assistedApplicationWithdrawal.js',
  'functions/src/candidateApplicationProposals.js',
  'functions/src/candidateProfileApplicationImport.js',
  'scripts/assisted-application/lib/final-review-ambiguous-reconciliation.mjs',
  'scripts/assisted-application/reconcile-operational-answers.mjs',
  'scripts/assisted-application/reconcile-posting-withdrawals.mjs',
  'scripts/assisted-application/report-runner-failure.mjs',
  'scripts/assisted-application/sla-report.mjs',
  'scripts/assisted-application/verify-portal.mjs',
  'scripts/recover-assisted-application-orders.mjs',
];
// Where work starts or resumes (automation, draft, runner, recovery, CV upload, reopening).
const START_FILES = [
  'functions/src/assistedApplicationAdminCore.js',
  'functions/src/assistedApplicationAutomation.js',
  'functions/src/assistedApplicationEmailCv.js',
  'functions/src/assistedApplicationPortalRecoveryPolicy.js',
  'functions/src/assistedApplicationSwissRunner.js',
  'functions/src/candidateCvProfile.js',
  'scripts/assisted-application/lib/portal/merge-live-requirements.mjs',
  'scripts/assisted-application/lib/portal/question-contract-reconciliation.mjs',
  'scripts/assisted-application/reconcile-cv-answers.mjs',
  'scripts/assisted-application/reconcile-draft-failures.mjs',
  'scripts/assisted-application/reconcile-operational-answers.mjs',
  'scripts/assisted-application/reconcile-review-questions.mjs',
  'scripts/reconcile-assisted-application-transport-holds.mjs',
];

const COMPARISONS = [
  /paymentStatus\s*(?:===|!==|==|!=)\s*'paid'/g,
  /'paid'\s*(?:===|!==|==|!=)\s*[\w.?]*paymentStatus/g,
  /where\(\s*'paymentStatus'\s*,\s*'(?:==|in)'\s*,\s*(?:'paid'|\[[^\]]*'paid')/g,
  /\[[^\]]*'paid'[^\]]*\]\.includes\([^)]*paymentStatus\)/g,
];
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'tests', 'public', 'data', 'dist', '.claude']);
const SCANNED_DIRECTORIES = ['components', 'functions', 'scripts', 'services', 'hooks', 'utils', 'server', 'extension', 'lib', 'packages'];

function sources(directory: string, found: string[]) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sources(path, found);
    else if (entry.isFile() && /\.(?:js|mjs|cjs|ts|tsx|rules)$/.test(entry.name)) found.push(path);
  }
}

describe('inventory of the remaining payment === paid comparisons', () => {
  it('lists every place that still compares a payment status with paid, and why', () => {
    const files: string[] = [];
    for (const directory of SCANNED_DIRECTORIES) sources(join(repoRoot, directory), files);
    files.push(join(repoRoot, 'firestore.rules'), join(repoRoot, 'storage.rules'));
    const found: Record<string, number> = {};
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const count = COMPARISONS.reduce((sum, pattern) => sum + (text.match(pattern) || []).length, 0);
      if (count) found[relative(repoRoot, file)] = count;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(PAID_COMPARISONS).map(([file, { count }]) => [file, count])));
    // The two controls: «still handled» (isAssistedApplicationOrderActive) and «may start or resume work»
    // (canStartAssistedApplicationWork). A file may use either one; new files must be added to the right list.
    const controls: Record<string, string[]> = { handled: [], start: [] };
    for (const file of files) {
      if (file.endsWith('assistedApplicationConstants.js') || file.endsWith('.rules')) continue; // the rules have their own parity test
      const text = readFileSync(file, 'utf8').replace(/^import[\s\S]*?from '[^']+';$/gm, '');
      if (/\bisAssistedApplicationOrderActive\(/.test(text)) controls.handled.push(relative(repoRoot, file));
      if (/\bcanStartAssistedApplicationWork\(/.test(text)) controls.start.push(relative(repoRoot, file));
    }
    expect({ handled: controls.handled.sort(), start: controls.start.sort() }).toEqual({ handled: HANDLED_FILES, start: START_FILES });
    for (const { why } of Object.values(PAID_COMPARISONS)) expect(why.length).toBeGreaterThan(10);
  });
});
