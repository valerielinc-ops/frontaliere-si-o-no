/**
 * Email concierge for the one-off assisted-application service.
 *
 * The product is email-first: the moment Stripe confirms the payment, the
 * customer receives a personal email FROM valerie@frontaliereticino.ch that
 * lists everything needed to apply on their behalf, and Valerie receives an
 * internal notification with the order and a one-click reply to the customer.
 * The customer can simply answer that email with the CV attached (replies to
 * valerie@ are always forwarded to the human inbox by
 * infra/cloudflare-email-worker/stop-reply-handler.js); the upload page stays
 * available as the second path.
 *
 * Every message is keyed (`notifications.<key>` on the order) and claimed in a
 * transaction before the provider is called, so the at-least-once Firestore
 * trigger, the hourly backstop and the owner's recovery script can all run
 * against the same order without sending twice. A provider failure releases
 * the claim (`failed`, retryable); a provider-accepted send without a durable
 * id is `ambiguous` and never retried automatically.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash } from 'node:crypto';
import {
  bridgeEmailCascadeCredentialsToEnv,
  getAutologinPolicyConfig,
  getNewsletterSecrets,
  getRemoteConfigValue,
} from './remoteConfigSecrets.js';
import { contactsMode } from './applicationContactsCore.js';
import { sendEmailCascade, PROVIDERS, isProviderConfigured } from './emailCascade.js';
import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_PAYMENT_OPTIONS,
  ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION,
  ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES,
  assistedApplicationOrderAmountCents,
  hasNoRefundAfterStartConsent,
  hasUnpaidSubmissionDecline,
  DAILY_DUNNING_SCHEDULE,
  DAILY_DUNNING_DAY_MS,
  DAILY_DUNNING_OFFSETS_MS,
  DAILY_DUNNING_NOTICE_KEYS,
  isAssistedApplicationOrderActive,
} from './assistedApplicationConstants.js';
import { checkAssistedApplicationCv } from './assistedApplicationCvCheck.js';
import { PAY_LATER_COPY } from './assistedApplicationPaymentCopy.js';
import { authorizedAmountCents } from './assistedApplicationSubmissionCharge.js';
import { assistedEmailTracking, conciergeEmailTracking, hasTerminalDeliveryEvidence } from './assistedApplicationEmailEvents.js';
import { makeMailerooRefOnSent } from './lib/mailerooRef.js';
import { mintAutologinCode, resolveAutologinPolicy } from './lib/autologinCode.js';
import { autologinDestination, isOwnRewritableHref, makeAuthenticatedUrl } from './lib/newsletterUrls.js';
import { enrichAssistedApplicationOrders } from './assistedApplicationJobCard.js';
import {
  APPLICATION_CONCIERGE_CURRENCY,
  APPLICATION_CONCIERGE_DURATION_DAYS,
  APPLICATION_CONCIERGE_MAX_POSITIONS,
  APPLICATION_CONCIERGE_PATHS,
  APPLICATION_CONCIERGE_PRICE_EUR_CENTS,
} from './applicationConciergeConstants.js';
import {
  applicationConciergeOfferAvailable,
  assistedApplicationAfterSendIsEnabled,
} from './assistedApplicationAfterSend.js';
import { flowRefFor, isAutomationEnabledFor } from './assistedApplicationAutomation.js';
import { REVIEW_TOKEN_TTL_MS, getReviewTokenSecret, mintReviewToken } from './assistedApplicationReviewToken.js';
import { retentionPurgeDueAt, talentPoolConsentActive } from './assistedApplicationRetention.js';
import {
  brandButton,
  brandCallout,
  brandChecklist,
  brandFinePrint,
  brandInfoCard,
  brandJobCard,
  brandLink,
  brandFormatSalary,
  brandNormalizeContract,
  brandParagraph,
  brandSectionLabel,
  brandSignature,
  renderBrandedEmail,
} from './assistedApplicationEmailLayout.js';

export const ASSISTED_APPLICATION_SENDER = 'Valerie · Frontaliere Ticino <valerie@frontaliereticino.ch>';
export const ASSISTED_APPLICATION_OWNER_EMAIL = 'valerie@frontaliereticino.ch';
const INTERNAL_SENDER = 'Candidatura assistita <confirmation@frontaliereticino.ch>';
const SITE_ORIGIN = 'https://frontaliereticino.ch';
const TRUSTED_HOSTS = new Set(['frontaliereticino.ch', 'www.frontaliereticino.ch']);
const LOCALES = ['it', 'en', 'de', 'fr'];

/** Section roots that mount the JobBoard (see scripts/lib/jobBoardSections.mjs). */
const JOB_BOARD_ROOT_BY_LOCALE = {
  it: '/cerca-lavoro-ticino/', // cathedral-allow: transactional email must keep the canonical Italian job-board root
  en: '/en/find-jobs-ticino/', // cathedral-allow: transactional email must keep the canonical English job-board root
  de: '/de/jobs-im-tessin/', // cathedral-allow: transactional email must keep the canonical German job-board root
  fr: '/fr/trouver-emploi-tessin/', // cathedral-allow: transactional email must keep the canonical French job-board root
};

/** Admin panel slug (services/routeSlugs.data.ts `admin`), owner-only. */
export const ADMIN_QUEUE_URL = `${SITE_ORIGIN}/gestione-contenuti-xk9mp2q/`;

/** Claims older than this are considered abandoned by a crashed process. */
const CLAIM_TTL_MS = 10 * 60 * 1000;
/** Automatic sends only look this far back: older orders need the recovery script. */
export const INTRO_BACKSTOP_WINDOW_MS = 72 * 60 * 60 * 1000;
export const MATERIALS_REMINDER_DELAY_MS = 48 * 60 * 60 * 1000;
export const MATERIALS_REMINDER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Message keys. Each one is sent at most once per order.
 * `audience` decides the recipient; `customer_intro` and `customer_recovery`
 * share the same content slot, so the recovery email counts as the intro.
 */
export const NOTIFICATION_KEYS = Object.freeze({
  customerIntro: 'customer_intro',
  ownerNewOrder: 'owner_new_order',
  customerPaymentRecovery: 'customer_payment_recovery',
  customerReminder: 'customer_materials_reminder',
  customerMaterialsReceived: 'customer_materials_received',
  // The CV is saved but nothing can be read in it: once for each CV given, three at most.
  customerCvUnreadable1: 'customer_cv_unreadable',
  customerCvUnreadable2: 'customer_cv_unreadable_2',
  customerCvUnreadable3: 'customer_cv_unreadable_3',
  ownerMaterialsUploaded: 'owner_materials_uploaded',
  customerSubmitted: 'customer_submitted',
  customerWithdrawn: 'customer_withdrawn',
  // «Paga dopo»: messages about the single charge, each sent once (their own keys, their own state).
  customerCharged: 'customer_charged',
  customerChargeDeclined1: 'customer_charge_declined_1',
  customerChargeDeclined2: 'customer_charge_declined_2',
  customerChargeFinalNotice: 'customer_charge_final_notice',
  customerChargeFailed: 'customer_charge_failed',
  customerApplicationWithdrawnUnpaid: 'customer_application_withdrawn_unpaid',
  customerNotCharged: 'customer_not_charged',
});

const CUSTOMER_KEYS = new Set(Object.values(NOTIFICATION_KEYS).filter((key) => key.startsWith('customer_')));

function wasSentToOwner(order, key, audience) {
  const entry = order.notifications?.[key];
  const customer = customerEmailFor(order);
  return isCustomerAudience(key, audience) && entry?.status === 'sent' && !entry.misdelivered
    && entry.to === ASSISTED_APPLICATION_OWNER_EMAIL && customer && customer !== entry.to
    && order.paymentStatus !== 'paid' && order.submissionStatus !== 'withdrawn';
}

const MAX_CORRECTION_ATTEMPTS = 3;
const CORRECTION_RETRY_DELAY_MS = 60 * 60 * 1000;

function correctionNeedsRetry(entry, nowMs) {
  return entry.status === 'failed' && entry.providerStatus === 'failed'
    && !entry.misdelivered.resentAt && (entry.misdelivered.attempts ?? 1) < MAX_CORRECTION_ATTEMPTS
    && nowMs - timestampMillis(entry.failedAt) >= CORRECTION_RETRY_DELAY_MS;
}

function isCustomerAudience(key, audience) {
  if (audience === 'customer') return true;
  if (audience === 'owner') return false;
  return CUSTOMER_KEYS.has(key);
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function clean(value, max = 300) {
  const result = String(value ?? '').replace(/\s+/g, ' ').trim();
  return result.length > max ? `${result.slice(0, max - 1)}…` : result;
}

function timestampMillis(value) {
  if (!value) return null;
  if (typeof value.toMillis === 'function') {
    const millis = value.toMillis();
    return Number.isFinite(millis) ? millis : null;
  }
  if (typeof value.toDate === 'function') {
    const millis = value.toDate().getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const millis = Date.parse(value);
    return Number.isFinite(millis) ? millis : null;
  }
  return null;
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

/** Locale of an order: explicit field, else the prefix of its return path. */
export function resolveOrderLocale(order) {
  if (LOCALES.includes(order?.locale)) return order.locale;
  try {
    const path = new URL(String(order?.orderPageUrl || '')).pathname;
    const prefix = path.split('/')[1];
    if (LOCALES.includes(prefix)) return prefix;
  } catch {
    // fall through
  }
  return 'it';
}

/**
 * Locale implied by a site return URL (`/en/…`, `/de/…`, `/fr/…`, else it).
 * Only frontaliereticino.ch URLs count; anything else yields null.
 */
export function localeFromSiteUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || !TRUSTED_HOSTS.has(url.hostname)) return null;
    const prefix = url.pathname.split('/')[1];
    return LOCALES.includes(prefix) ? prefix : 'it';
  } catch {
    return null;
  }
}

/**
 * The page where the customer resumes the order. Only a same-site return URL
 * is trusted (a client could otherwise plant any link in an email we sign as
 * Valerie); everything else falls back to the locale's job-board root, which
 * mounts the same upload page for `?assisted_application_order_id=`.
 */
export function buildOrderPageUrl(order, orderId, locale = resolveOrderLocale(order)) {
  let base = `${SITE_ORIGIN}${JOB_BOARD_ROOT_BY_LOCALE[locale] || JOB_BOARD_ROOT_BY_LOCALE.it}`;
  try {
    const stored = new URL(String(order?.orderPageUrl || ''));
    if (stored.protocol === 'https:' && TRUSTED_HOSTS.has(stored.hostname)) {
      base = `${SITE_ORIGIN}${stored.pathname}`;
    }
  } catch {
    // keep the locale root
  }
  const url = new URL(base);
  url.searchParams.set('assisted_application_order_id', String(orderId));
  return url.toString();
}

/**
 * Add the same recipient session signal used by job-alert links to an order
 * page. The page is intentionally opted into the session-gated perimeter: it
 * contains the candidate's payment/order data and cannot be treated as a
 * public job-board destination.
 */
export function buildAuthenticatedOrderPageUrl(order, orderId, locale, autologin = null) {
  const pageUrl = buildOrderPageUrl(order, orderId, locale);
  if (!autologin?.email || !autologin?.autologinCode) return pageUrl;
  return makeAuthenticatedUrl(pageUrl, autologin.email, {
    autologinCode: autologin.autologinCode,
    sessionGated: 'assisted application order page requires the recipient session',
    utmSource: 'assisted_application',
    utmMedium: 'email',
    utmCampaign: 'customer_payment_recovery',
  });
}

/**
 * The order's ad, signed for its candidate. `jobUrl` was sent by the browser, so
 * only our own job pages are signed (the boards by destination, publisher ad
 * pages by declaration): an external ad, or any other path of ours that could
 * redirect elsewhere, stays unsigned.
 */
export function buildAuthenticatedJobUrl(jobUrl, autologin = null) {
  if (!autologin?.email || !autologin?.autologinCode) return jobUrl;
  let url;
  try { url = new URL(jobUrl); } catch { return jobUrl; }
  if (url.protocol !== 'https:' || !isOwnRewritableHref(url.href)) return jobUrl;
  const publisherAd = /^\/(?:(?:en|de|fr)\/)?lavoro\/[^/]+\/?$/.test(url.pathname);
  if (!publisherAd && autologinDestination(url)?.id !== 'job-board') return jobUrl;
  return makeAuthenticatedUrl(url.href, autologin.email, {
    autologinCode: autologin.autologinCode,
    ...(publisherAd ? { sessionGated: 'publisher ad page: its apply button opens the job detail, gated by sign-in' } : {}),
    utmSource: 'assisted_application',
    utmMedium: 'email',
    preserveExistingUtmMedium: true,
  });
}

function buildAuthenticatedConciergeLandingUrl(locale, autologin = null) {
  const safeLocale = Object.hasOwn(APPLICATION_CONCIERGE_PATHS, locale) ? locale : 'it';
  const url = new URL(`${APPLICATION_CONCIERGE_PATHS[safeLocale]}/`, 'https://frontaliereticino.ch').toString();
  if (!autologin?.email || !autologin?.autologinCode) return url;
  return makeAuthenticatedUrl(url, autologin.email, {
    autologinCode: autologin.autologinCode,
    sessionGated: 'concierge service requires the recipient owner session',
    utmSource: 'assisted_application',
    utmMedium: 'email',
    utmCampaign: 'after_send',
  });
}

function applicationConciergePrice(locale) {
  try {
    return new Intl.NumberFormat(INTL_LOCALE[locale] || 'it-IT', {
      style: 'currency', currency: APPLICATION_CONCIERGE_CURRENCY.toUpperCase(),
    }).format(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100);
  } catch {
    return `${(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100).toFixed(2)} ${APPLICATION_CONCIERGE_CURRENCY.toUpperCase()}`;
  }
}

/** Mint one recipient-scoped code for all internal links in one email. */
export async function resolveCustomerAutologin(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) return null;
  // Keep older test/runtime doubles and staged rollbacks on the historical
  // unsigned-link behavior until both Remote Config helpers are deployed.
  try {
    if (typeof getNewsletterSecrets !== 'function' || typeof getAutologinPolicyConfig !== 'function') return null;
    const [{ newsletterSecret }, policyConfig] = await Promise.all([
      getNewsletterSecrets(),
      getAutologinPolicyConfig(),
    ]);
    if (!newsletterSecret) return null;
    const policy = resolveAutologinPolicy(policyConfig);
    const autologinCode = mintAutologinCode(normalizedEmail, {
      secret: newsletterSecret,
      scheme: policy.mintScheme,
    });
    return autologinCode ? { email: normalizedEmail, autologinCode } : null;
  } catch (error) {
    // Autologin is an enhancement of the transactional mail, not a reason to
    // suppress a due payment reminder. The unsigned URL remains the safe
    // fallback and the error is deliberately redacted.
    console.warn(
      '[assistedApplicationNotifications] autologin unavailable:',
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

/**
 * Review page of the automated flow: same trusted base as the order page,
 * with the signed review token (assistedApplicationReviewToken.js) instead of
 * the order id.
 */
export function buildReviewPageUrl(order, token, locale = resolveOrderLocale(order)) {
  const url = new URL(buildOrderPageUrl(order, 'x', locale));
  url.searchParams.delete('assisted_application_order_id');
  url.searchParams.set('assisted_application_review', String(token));
  return url.toString();
}

/**
 * The review page of an automated order whose application left (owner decision 2026-10-03): the
 * documents prepared and sent stay there for the candidate. Minted as the automated e-mails mint it
 * (assistedApplicationAutomationEffects.js: the flow's round), and valid until the retention purge
 * deletes those documents (owner decision 2026-10-03, «Fino alla cancellazione»). An order kept for the
 * talent pool, which the purge never reaches, gets a link that lasts as long as the consent (owner decision
 * 2026-10-05, «Fino a fine consenso»): the review endpoint refuses it once the consent is withdrawn or the
 * documents are gone. '' for any other order and whenever the link cannot be made: the «inviata» e-mail
 * always leaves.
 */
export async function submittedReviewUrl({ db, orderId, order, nowMs = Date.now(), getSecret = getReviewTokenSecret }) {
  // The flow mirrors its state on the order in the transaction that commits it, before mark_submitted runs.
  if (order?.automationState !== 'submitted') return '';
  try {
    const snapshot = await flowRefFor(db, orderId).get();
    const flow = snapshot.exists ? snapshot.data() || {} : null;
    if (flow?.state !== 'submitted') return '';
    // The purge already ran: the documents are gone.
    if (order.retentionPurgedAt != null) return '';
    const round = Number(flow.round) || 1;
    if (talentPoolConsentActive(order)) {
      return buildReviewPageUrl(order, mintReviewToken({ secret: await getSecret(), orderId, round, nowMs, untilConsentEnds: true }));
    }
    // An order without a date for the purge keeps the usual lifetime; one already due for it gets no link.
    const purgeAt = retentionPurgeDueAt(order);
    const ttlMs = purgeAt === null ? REVIEW_TOKEN_TTL_MS : purgeAt - nowMs;
    if (ttlMs <= 0) return '';
    return buildReviewPageUrl(order, mintReviewToken({ secret: await getSecret(), orderId, round, nowMs, ttlMs }));
  } catch (error) {
    console.warn('[assistedApplicationNotifications] «inviata» e-mail without the review link:', error instanceof Error ? error.message : String(error));
    return '';
  }
}

/** Where the customer is reachable: the address typed in the form wins over Stripe's. */
export function customerEmailFor(order) {
  const candidates = [order?.applicantEmail, order?.customerEmail];
  for (const candidate of candidates) {
    const value = String(candidate || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320) return value;
  }
  return '';
}

/**
 * Autologin for a mail to the candidate of this order. Pay-later orders carry an
 * address typed in a form: only the address of the account that owns the order
 * gets a code. Whoever switched autologin off is refused by the exchange endpoint.
 */
export async function resolveOrderAutologin(order, to) {
  if (isPayLater(order) && (await orderAccountEmail(order)) !== to) return null;
  return resolveCustomerAutologin(to);
}

async function orderAccountEmail(order) {
  if (!order.userId) return '';
  try {
    const account = await getAuth().getUser(order.userId);
    return account.disabled ? '' : customerEmailFor({ customerEmail: account.email });
  } catch {
    return '';
  }
}

/** The price is in EUR: format it the euro-area way ("3,99 €"), not the Swiss one. */
const INTL_LOCALE = { it: 'it-IT', fr: 'fr-FR', de: 'de-DE', en: 'en-IE' };

function formatPrice(order, locale) {
  const cents = assistedApplicationOrderAmountCents(order);
  const currency = String(order?.currency || 'eur').toUpperCase();
  try {
    return new Intl.NumberFormat(INTL_LOCALE[locale] || 'it-IT', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

/** A «paga dopo» order: the card is registered and the fee is charged once, after the application is sent. */
export function isPayLater(order) {
  return order?.paymentOption === ASSISTED_APPLICATION_PAYMENT_OPTIONS.ON_SUBMISSION;
}

/**
 * What the candidate accepted, never a fixed figure and never the price of a payment made at checkout:
 * `paymentAuthorization.amountCents`. Without a usable authorization the sentence names «the amount you authorised».
 */
function payLaterPrice(order, locale) {
  const cents = authorizedAmountCents(order);
  if (cents === null) return (PAY_LATER_COPY[locale] || PAY_LATER_COPY.it).amountFallback;
  try {
    return new Intl.NumberFormat(INTL_LOCALE[locale] || 'it-IT', { style: 'currency', currency: 'EUR' }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} EUR`;
  }
}

function formatDate(millis, locale) {
  try {
    return new Intl.DateTimeFormat(INTL_LOCALE[locale] || 'it-IT', { dateStyle: 'long', timeZone: 'Europe/Zurich' })
      .format(new Date(millis));
  } catch {
    return new Date(millis).toISOString().slice(0, 10);
  }
}

// ── Customer copy ─────────────────────────────────────────────────────────
// Written in Valerie's first person: the email is the start of a real
// conversation, not a receipt. Placeholders: {job}, {company}, {price}, {date}.

const COPY = {
  it: {
    greeting: (name) => (name ? `Ciao ${name},` : 'Ciao,'),
    introSubject: 'La tua candidatura per {job}: cosa mi serve per inviarla',
    recoverySubject: 'La tua candidatura per {job}: riprendiamo da qui',
    introLead: 'sono Valerie di Frontaliere Ticino. Ho ricevuto il tuo pagamento di {price} per la candidatura assistita a questo annuncio:',
    recoveryLead: 'sono Valerie di Frontaliere Ticino. Ti scrivo con qualche giorno di ritardo e me ne scuso: dopo il tuo pagamento di {price} un problema tecnico del nostro sito ha impedito il caricamento del CV, quindi non ho ancora ricevuto i tuoi documenti. Il problema è stato risolto e la tua candidatura è ancora in carico a me:',
    jobLink: "Vedi l'annuncio",
    needTitle: 'Per preparare e inviare la candidatura al posto tuo mi servono:',
    needs: [
      'il tuo CV (PDF, Word o anche una foto leggibile);',
      "nome e cognome, telefono ed email da indicare all'azienda;",
      'il tuo permesso di lavoro in Svizzera (per esempio G o B) oppure la tua nazionalità;',
      'da quando sei disponibile e se cerchi un tempo pieno o parziale;',
      'le lingue che parli e il livello;',
      "facoltativi: pretesa salariale, lettera di motivazione, diplomi o certificati di lavoro richiesti dall'annuncio. Se non hai una lettera, la preparo io.",
    ],
    replyTitle: 'Il modo più semplice: rispondi a questa email',
    replyBody: 'allegando il CV e scrivendo le informazioni qui sopra.',
    uploadAlt: "In alternativa puoi caricare il CV dalla pagina del tuo ordine, accedendo con lo stesso account usato per il pagamento:",
    uploadCta: 'Apri il tuo ordine',
    nextTitle: 'Cosa succede dopo',
    nextBody: "Entro 2 giorni lavorativi dalla ricezione dei documenti preparo la candidatura e la invio all'azienda attraverso il canale indicato nell'annuncio (portale o email). Ti scrivo appena è inviata.",
    nextBodyAuto: "Appena ricevo il CV preparo la candidatura. Entro poche ore ti mando una seconda email con la bozza (la lettera e i testi che invieremo a tuo nome): potrai approvarla o chiedermi modifiche. Solo da quel momento hai 12 ore per rispondere; se non rispondi, la candidatura parte così com'è. Se il portale dell'azienda richiede un tuo passaggio finale, ti mando tutto pronto per completarlo in 2 minuti.",
    // The Terms before 2026-11-11 (a mandate v1/v2, or none yet): the refund of a closed ad and its exception.
    legacyRefundPromise: "Se l'annuncio è chiuso o l'invio non è possibile, ti rimborso i {price}.",
    legacyRefundPromiseAuto: "Se l'annuncio viene chiuso prima che riusciamo a inviare la candidatura, ti rimborsiamo i {price}.",
    legacyRefundException: "Fa eccezione il caso in cui l'annuncio venga chiuso o ritirato mentre aspettiamo documenti o risposte che ti abbiamo chiesto: in quel caso l'importo non è rimborsato (Termini, punto 6.5).",
    refundException: "Una volta avviata la preparazione della candidatura, l'importo non è rimborsabile, nemmeno se l'annuncio viene chiuso o ritirato dal datore di lavoro (Termini, punto 6.5); prima dell'avvio puoi chiedere il rimborso rispondendo a questa email.",
    recoveryOut: "Se l'annuncio non ti interessa più, rispondimi con «rimborso» e ti restituisco i {price}; se preferisci, posso usare il pagamento per un annuncio simile che mi indichi tu.",
    noGuarantee: "Non posso garantire una risposta, un colloquio o l'assunzione: Frontaliere Ticino non è affiliato all'azienda.",
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · candidatura assistita',
    badge: 'Candidatura assistita',
    needLabel: 'Cosa mi serve',
    hero: {
      intro: 'La tua candidatura è in buone mani',
      recovery: 'Riprendiamo la tua candidatura',
      reminder: 'Mi mancano ancora i tuoi documenti',
      received: 'CV ricevuto',
      submitted: 'Candidatura inviata',
      withdrawn: 'Invio annullato',
      whatsapp: "L'ultimo passo è su WhatsApp",
    },
    preheader: {
      intro: 'Rispondi con il CV e ci penso io: ecco cosa mi serve.',
      recovery: 'Il problema è risolto: ecco come inviarmi il CV.',
      reminder: 'Basta rispondere a questa email con il CV allegato.',
      received: 'Preparo la candidatura e ti scrivo appena è inviata.',
      submitted: "La tua candidatura è stata inviata all'azienda.",
      withdrawn: "L'invio della candidatura è stato annullato.",
      whatsapp: 'Ecco il link per candidarti via WhatsApp e come funziona.',
    },
    orderRef: 'Riferimento ordine',
    privacy: "I tuoi dati servono solo per questa candidatura e vengono cancellati entro 90 giorni dall'invio o dal rimborso. Per accesso, rettifica o cancellazione rispondi a questa email.",
    reminderSubject: 'Promemoria: mi servono i documenti per la tua candidatura a {job}',
    reminderLead: "ti ricordo che per inviare la tua candidatura a {job} presso {company} mi mancano ancora il CV e qualche informazione. Basta rispondere a questa email con il CV allegato: ci penso io al resto.",
    reminderOut: "Se nel frattempo hai cambiato idea, rispondi con «rimborso» e ti restituisco i {price}.",
    cvUnreadable: {
      subject: "Il tuo CV è salvato, ma mi serve un'altra versione",
      hero: "Mi serve un'altra versione del CV",
      preheader: "Il file è arrivato, ma non riesco a leggerne il testo.",
      lead: "il tuo CV per {job} presso {company} è arrivato ed è salvato. Però non riesco a leggerne il testo, quindi non posso ancora preparare la candidatura.",
      how: "Come fare",
      steps: [
        "apri il CV nel programma con cui l'hai scritto e salvalo in PDF;",
        "se il file è protetto, togli prima la password;",
        "se è una foto o una scansione, rifalla con buona luce e tutta la pagina dentro l'immagine.",
      ],
      cta: "Carica un'altra versione",
      out: "Appena la ricevo riparto da sola: non devi fare altro. Se preferisci, rispondi a questa email allegando il CV.",
    },
    receivedSubject: 'Ho ricevuto il tuo CV per {job}',
    receivedLead: "ho ricevuto il tuo CV e il mandato per la candidatura a {job} presso {company}. Preparo la candidatura e ti scrivo appena la invio, entro 2 giorni lavorativi. Se vuoi aggiungere qualcosa (lettera, certificati, disponibilità), rispondi pure a questa email.",
    receivedLeadAuto: "ho ricevuto il tuo CV e il mandato per la candidatura a {job} presso {company}. Per ora non devi fare nulla: sto preparando la candidatura. Entro poche ore ti mando una seconda email con la bozza (la lettera e i testi che invieremo a tuo nome) da approvare o correggere. Solo da quel momento hai 12 ore per rispondere; se non rispondi, la candidatura parte così com'è.",
    submittedSubject: 'Ho inviato la tua candidatura a {company}',
    submittedLead: "ti confermo che il {date} ho inviato la tua candidatura per {job} presso {company}, attraverso il canale indicato nell'annuncio.",
    submittedNext: "Se l'azienda ti contatta, rispondi direttamente a loro. Se ricevi una risposta o hai bisogno di altro, scrivimi pure rispondendo a questa email. In bocca al lupo!",
    withdrawnSubject: "Conferma: ho annullato l'invio della tua candidatura per {job}",
    withdrawnLead: "come richiesto, ho annullato l'invio della tua candidatura per {job} presso {company}. La candidatura non verrà inviata e l'importo del servizio non sarà rimborsato, come previsto dai Termini (punto 6.5).",
    withdrawnReasonLabel: 'Motivo indicato',
    withdrawnNext: 'Grazie per avermelo fatto sapere: il tuo motivo mi aiuta a migliorare il servizio. Se vuoi aggiungere qualcosa, rispondi pure a questa email.',
    submittedContactPhone: "L'azienda può chiamarti al numero di telefono che mi hai dato oppure scriverti per email.",
    submittedContactAlias: "Nella candidatura ho indicato un indirizzo email creato apposta per questa candidatura: ogni messaggio dell'azienda arriva lì e te lo inoltro subito in questa casella. Per rispondere all'azienda basta rispondere all'email inoltrata: la risposta arriva direttamente a loro.",
    submittedNextAlias: 'Se qualcosa non funziona, scrivimi rispondendo a questa email. In bocca al lupo!',
    whatsappSubject: "La tua candidatura a {company}: l'ultimo passo è su WhatsApp",
    whatsappLead: "la candidatura per {job} presso {company} si fa solo via WhatsApp: un assistente automatico dell'azienda ti fa alcune domande in chat. Nessuno può farlo al posto tuo, perché la chat parte dal tuo numero ed è lì che l'azienda ti ricontatterà.",
    whatsappHow: 'Come fare',
    whatsappSteps: [
      'apri il link qui sotto dal telefono (dal computer compare un QR code: inquadralo con il telefono);',
      "WhatsApp si apre con un messaggio già scritto che contiene il codice dell'annuncio: invialo così com'è (con l'invio accetti l'informativa privacy dell'azienda);",
      "rispondi alle domande dell'assistente: a scelta, a testo o con un breve messaggio vocale; se ti chiede il CV, invia lo stesso che hai dato a me;",
      "alla fine l'assistente ti saluta in chat con la conferma.",
    ],
    whatsappCta: 'Apri la candidatura su WhatsApp',
    whatsappNext: "Il mio lavoro sulla tua candidatura si conclude qui: l'invio su WhatsApp è l'ultimo passo, ed è tuo. Se l'azienda ti contatta, rispondi direttamente a loro. Se qualcosa non funziona, scrivimi rispondendo a questa email. In bocca al lupo!",
    // The third step when the e-mail links the page (owner decision 2026-10-03: the candidate chooses the CV).
    whatsappCvStep: "rispondi alle domande dell'assistente: a scelta, a testo o con un breve messaggio vocale; se ti chiede il CV, invia quello che scegli tra i tuoi documenti nella pagina della tua candidatura;",
    documentsCta: 'I tuoi documenti',
    submittedDocuments: 'Nella pagina della tua candidatura trovi i documenti preparati e inviati: puoi scaricarli e conservarli.',
    submittedContacts: "Nella stessa pagina, se li troviamo su fonti pubbliche, ti indichiamo anche le persone da contattare in azienda, con un messaggio pronto da copiare. Non scriviamo nulla a nome tuo a queste persone.",
    afterSendOfferTitle: 'Per altre candidature',
    afterSendOffer: 'Possiamo cercare e candidarci per te: fino a {servicePositions} candidature in {serviceDays} giorni, per {servicePrice}.',
    afterSendOfferCta: 'Scopri il servizio',
    whatsappDocuments: 'La lettera e il CV per questa candidatura sono nella pagina della tua candidatura, tra i tuoi documenti.',
  },
  fr: {
    greeting: (name) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    introSubject: "Votre candidature pour {job} : ce dont j'ai besoin pour l'envoyer",
    recoverySubject: 'Votre candidature pour {job} : reprenons ici',
    introLead: "je suis Valerie de Frontaliere Ticino. J'ai bien reçu votre paiement de {price} pour la candidature assistée à cette annonce :",
    recoveryLead: "je suis Valerie de Frontaliere Ticino. Je vous écris avec quelques jours de retard, et je vous prie de m'en excuser : après votre paiement de {price}, un problème technique de notre site a empêché l'envoi du CV, je n'ai donc pas encore reçu vos documents. Le problème est corrigé et je m'occupe toujours de votre candidature :",
    jobLink: "Voir l'annonce",
    needTitle: "Pour préparer et envoyer la candidature à votre place, j'ai besoin de :",
    needs: [
      'votre CV (PDF, Word ou même une photo lisible) ;',
      "vos nom et prénom, téléphone et e-mail à communiquer à l'entreprise ;",
      'votre permis de travail en Suisse (par exemple G ou B) ou votre nationalité ;',
      'votre date de disponibilité et si vous cherchez un temps plein ou partiel ;',
      'les langues que vous parlez et votre niveau ;',
      "facultatif : prétentions salariales, lettre de motivation, diplômes ou certificats de travail demandés par l'annonce. Si vous n'avez pas de lettre, je la prépare.",
    ],
    replyTitle: 'Le plus simple : répondez à cet e-mail',
    replyBody: 'en joignant votre CV et en indiquant les informations ci-dessus.',
    uploadAlt: 'Vous pouvez aussi déposer votre CV depuis la page de votre commande, avec le même compte que pour le paiement :',
    uploadCta: 'Ouvrir ma commande',
    nextTitle: 'La suite',
    nextBody: "Dans les 2 jours ouvrables suivant la réception de vos documents, je prépare la candidature et je l'envoie à l'entreprise par le canal indiqué dans l'annonce (portail ou e-mail). Je vous écris dès qu'elle est envoyée.",
    nextBodyAuto: "Dès réception de votre CV, je prépare la candidature. Dans quelques heures, je vous envoie un second e-mail avec le brouillon (la lettre et les textes que nous enverrons en votre nom) : vous pourrez l'approuver ou me demander des modifications. C'est seulement à partir de ce moment que vous avez 12 heures pour répondre ; sans réponse, la candidature part telle quelle. Si le portail de l'entreprise demande une dernière étape de votre part, je vous envoie tout le nécessaire pour la terminer en 2 minutes.",
    legacyRefundPromise: "Si l'annonce est fermée ou si l'envoi est impossible, je vous rembourse les {price}.",
    legacyRefundPromiseAuto: "Si l'annonce est fermée avant que nous puissions envoyer la candidature, nous vous remboursons les {price}.",
    legacyRefundException: "Exception : si l'annonce est fermée ou retirée pendant que nous attendons des documents ou des réponses que nous vous avons demandés, le montant n'est pas remboursé (Conditions, point 6.5).",
    refundException: "Une fois la préparation de la candidature commencée, le montant n'est pas remboursable, même si l'employeur ferme ou retire l'annonce (Conditions, point 6.5) ; avant, vous pouvez demander le remboursement en répondant à cet e-mail.",
    recoveryOut: "Si l'annonce ne vous intéresse plus, répondez « remboursement » et je vous rends les {price} ; si vous préférez, je peux utiliser ce paiement pour une annonce similaire que vous m'indiquez.",
    noGuarantee: "Je ne peux garantir ni réponse, ni entretien, ni embauche : Frontaliere Ticino n'est pas affilié à l'entreprise.",
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · candidature assistée',
    badge: 'Candidature assistée',
    needLabel: "Ce dont j'ai besoin",
    hero: {
      intro: 'Votre candidature est entre de bonnes mains',
      recovery: 'Reprenons votre candidature',
      reminder: 'Il me manque encore vos documents',
      received: 'CV bien reçu',
      submitted: 'Candidature envoyée',
      withdrawn: 'Envoi annulé',
      whatsapp: 'La dernière étape se fait sur WhatsApp',
    },
    preheader: {
      intro: "Répondez avec votre CV, je m'occupe du reste.",
      recovery: "Le problème est corrigé : voici comment m'envoyer votre CV.",
      reminder: 'Il suffit de répondre à cet e-mail avec votre CV en pièce jointe.',
      received: "Je prépare la candidature et je vous écris dès qu'elle est envoyée.",
      submitted: "Votre candidature a été envoyée à l'entreprise.",
      withdrawn: "L'envoi de la candidature a été annulé.",
      whatsapp: 'Voici le lien pour postuler par WhatsApp et comment faire.',
    },
    orderRef: 'Référence de commande',
    privacy: "Vos données servent uniquement à cette candidature et sont supprimées dans les 90 jours suivant l'envoi ou le remboursement. Pour y accéder, les corriger ou les supprimer, répondez à cet e-mail.",
    reminderSubject: "Rappel : j'ai besoin de vos documents pour la candidature à {job}",
    reminderLead: "petit rappel : pour envoyer votre candidature à {job} chez {company}, il me manque encore votre CV et quelques informations. Il suffit de répondre à cet e-mail avec le CV en pièce jointe, je m'occupe du reste.",
    reminderOut: 'Si vous avez changé d’avis entre-temps, répondez « remboursement » et je vous rends les {price}.',
    cvUnreadable: {
      subject: "Votre CV est enregistré, mais il me faut une autre version",
      hero: "Il me faut une autre version de votre CV",
      preheader: "Le fichier est arrivé, mais je n'arrive pas à en lire le texte.",
      lead: "votre CV pour {job} chez {company} est arrivé et il est enregistré. Mais je n'arrive pas à en lire le texte et je ne peux donc pas encore préparer la candidature.",
      how: "Comment faire",
      steps: [
        "ouvrez le CV dans le programme avec lequel vous l'avez écrit et enregistrez-le en PDF ;",
        "si le fichier est protégé, retirez d'abord le mot de passe ;",
        "si c'est une photo ou un scan, refaites-le avec une bonne lumière et toute la page dans l'image.",
      ],
      cta: "Téléverser une autre version",
      out: "Dès que je la reçois, je continue : vous n'avez rien d'autre à faire. Si vous préférez, répondez à cet e-mail avec le CV en pièce jointe.",
    },
    receivedSubject: "J'ai bien reçu votre CV pour {job}",
    receivedLead: "j'ai bien reçu votre CV et votre mandat pour la candidature à {job} chez {company}. Je prépare la candidature et je vous écris dès qu'elle est envoyée, dans les 2 jours ouvrables. Pour ajouter quelque chose (lettre, certificats, disponibilités), répondez simplement à cet e-mail.",
    receivedLeadAuto: "j'ai bien reçu votre CV et votre mandat pour la candidature à {job} chez {company}. Pour l'instant, vous n'avez rien à faire : je prépare la candidature. Dans quelques heures, je vous envoie un second e-mail avec le brouillon (la lettre et les textes que nous enverrons en votre nom) à approuver ou à corriger. C'est seulement à partir de ce moment que vous avez 12 heures pour répondre ; sans réponse, la candidature part telle quelle.",
    submittedSubject: "J'ai envoyé votre candidature à {company}",
    submittedLead: "je vous confirme que le {date} j'ai envoyé votre candidature pour {job} chez {company}, par le canal indiqué dans l'annonce.",
    submittedNext: "Si l'entreprise vous contacte, répondez-lui directement. Si vous recevez une réponse ou avez besoin d'autre chose, écrivez-moi en répondant à cet e-mail. Bonne chance !",
    withdrawnSubject: "Confirmation : l'envoi de votre candidature pour {job} a été annulé",
    withdrawnLead: "comme demandé, j'ai annulé l'envoi de votre candidature pour {job} chez {company}. La candidature ne sera pas envoyée et le montant du service ne sera pas remboursé, conformément aux Conditions (point 6.5).",
    withdrawnReasonLabel: 'Motif indiqué',
    withdrawnNext: "Merci de me l'avoir indiqué : votre motif m'aide à améliorer le service. Si vous souhaitez ajouter quelque chose, répondez simplement à cet e-mail.",
    submittedContactPhone: "L'entreprise peut vous appeler au numéro de téléphone que vous m'avez donné ou vous écrire par e-mail.",
    submittedContactAlias: "Dans la candidature, j'ai indiqué une adresse e-mail créée spécialement pour cette candidature : chaque message de l'entreprise y arrive et je vous le transfère aussitôt dans cette boîte. Pour répondre à l'entreprise, il suffit de répondre à l'e-mail transféré : la réponse lui parvient directement.",
    submittedNextAlias: 'Si quelque chose ne fonctionne pas, écrivez-moi en répondant à cet e-mail. Bonne chance !',
    whatsappSubject: 'Votre candidature chez {company} : la dernière étape se fait sur WhatsApp',
    whatsappLead: "la candidature pour {job} chez {company} se fait uniquement par WhatsApp : un assistant automatique de l'entreprise vous pose quelques questions dans le chat. Personne ne peut le faire à votre place, car la conversation part de votre numéro et c'est par là que l'entreprise vous recontactera.",
    whatsappHow: 'Comment faire',
    whatsappSteps: [
      "ouvrez le lien ci-dessous depuis votre téléphone (sur un ordinateur, un QR code s'affiche : scannez-le avec votre téléphone) ;",
      "WhatsApp s'ouvre avec un message déjà rédigé qui contient le code de l'annonce : envoyez-le tel quel (vous acceptez ainsi la politique de confidentialité de l'entreprise) ;",
      "répondez aux questions de l'assistant : à choix, en texte ou par un court message vocal ; s'il demande votre CV, envoyez celui que vous m'avez transmis ;",
      "à la fin, l'assistant vous salue dans le chat avec la confirmation.",
    ],
    whatsappCta: 'Ouvrir la candidature sur WhatsApp',
    whatsappNext: "Mon travail sur votre candidature s'arrête ici : l'envoi sur WhatsApp est la dernière étape, et elle vous revient. Si l'entreprise vous contacte, répondez-lui directement. Si quelque chose ne fonctionne pas, écrivez-moi en répondant à cet e-mail. Bonne chance !",
    whatsappCvStep: "répondez aux questions de l'assistant : à choix, en texte ou par un court message vocal ; s'il demande votre CV, envoyez celui que vous choisissez parmi vos documents sur la page de votre candidature ;",
    documentsCta: 'Vos documents',
    submittedDocuments: 'Sur la page de votre candidature, vous retrouvez les documents préparés et envoyés : vous pouvez les télécharger et les conserver.',
    submittedContacts: "Sur la même page, si nous les trouvons sur des sources publiques, nous vous indiquons aussi les personnes à contacter dans l’entreprise, avec un message prêt à copier. Nous n’écrivons rien en votre nom à ces personnes.",
    afterSendOfferTitle: 'Pour d’autres candidatures',
    afterSendOffer: 'Nous pouvons chercher et postuler pour vous : jusqu’à {servicePositions} candidatures en {serviceDays} jours pour {servicePrice}.',
    afterSendOfferCta: 'Découvrir le service',
    whatsappDocuments: 'La lettre et le CV pour cette candidature se trouvent sur la page de votre candidature, parmi vos documents.',
  },
  de: {
    // Informal «du», like the German site copy (services/locales/de-core.ts).
    greeting: (name) => (name ? `Hallo ${name},` : 'Hallo,'),
    introSubject: 'Deine Bewerbung für {job}: was ich für den Versand brauche',
    recoverySubject: 'Deine Bewerbung für {job}: so geht es weiter',
    introLead: 'ich bin Valerie von Frontaliere Ticino. Ich habe deine Zahlung von {price} für die begleitete Bewerbung auf diese Stelle erhalten:',
    recoveryLead: 'ich bin Valerie von Frontaliere Ticino. Ich melde mich mit einigen Tagen Verspätung und entschuldige mich dafür: Nach deiner Zahlung von {price} hat ein technisches Problem unserer Website das Hochladen des Lebenslaufs verhindert, deshalb habe ich deine Unterlagen noch nicht erhalten. Das Problem ist behoben und ich kümmere mich weiterhin um deine Bewerbung:',
    jobLink: 'Zur Stellenanzeige',
    needTitle: 'Um die Bewerbung für dich vorzubereiten und zu versenden, brauche ich:',
    needs: [
      'deinen Lebenslauf (PDF, Word oder auch ein gut lesbares Foto);',
      'Vor- und Nachname, Telefon und E-Mail für das Unternehmen;',
      'deine Arbeitsbewilligung in der Schweiz (zum Beispiel G oder B) oder deine Staatsangehörigkeit;',
      'ab wann du verfügbar bist und ob du Voll- oder Teilzeit suchst;',
      'deine Sprachen und das jeweilige Niveau;',
      'optional: Lohnvorstellung, Motivationsschreiben, Diplome oder Arbeitszeugnisse, falls die Anzeige sie verlangt. Wenn du kein Motivationsschreiben hast, schreibe ich es.',
    ],
    replyTitle: 'Am einfachsten: Antworte auf diese E-Mail',
    replyBody: 'mit deinem Lebenslauf im Anhang und den Angaben oben.',
    uploadAlt: 'Alternativ kannst du den Lebenslauf auf der Seite deiner Bestellung hochladen, mit demselben Konto wie bei der Zahlung:',
    uploadCta: 'Bestellung öffnen',
    nextTitle: 'Wie es weitergeht',
    nextBody: 'Innerhalb von 2 Arbeitstagen nach Erhalt deiner Unterlagen bereite ich die Bewerbung vor und sende sie über den in der Anzeige genannten Kanal (Portal oder E-Mail) an das Unternehmen. Ich schreibe dir, sobald sie versendet ist.',
    nextBodyAuto: "Sobald dein Lebenslauf da ist, bereite ich die Bewerbung vor. Innerhalb weniger Stunden schicke ich dir eine zweite E-Mail mit dem Entwurf (Motivationsschreiben und die Texte, die wir in deinem Namen senden): Du kannst ihn freigeben oder Änderungen verlangen. Erst ab dann hast du 12 Stunden Zeit; antwortest du nicht, wird die Bewerbung so versendet. Verlangt das Portal des Unternehmens einen letzten Schritt von dir, schicke ich dir alles vorbereitet, damit du ihn in 2 Minuten erledigst.",
    legacyRefundPromise: 'Ist die Stelle geschlossen oder der Versand nicht möglich, erstatte ich dir die {price}.',
    legacyRefundPromiseAuto: 'Wird die Stelle geschlossen, bevor wir die Bewerbung senden können, erstatten wir dir die {price}.',
    legacyRefundException: 'Ausnahme: Wird die Stelle geschlossen oder zurückgezogen, während wir auf Unterlagen oder Antworten warten, die wir von dir angefordert haben, wird der Betrag nicht erstattet (Nutzungsbedingungen, Ziffer 6.5).',
    refundException: 'Sobald die Vorbereitung der Bewerbung begonnen hat, ist der Betrag nicht erstattungsfähig, auch wenn das Unternehmen die Stelle schliesst oder zurückzieht (Nutzungsbedingungen, Ziffer 6.5); vorher kannst du die Rückerstattung verlangen, indem du auf diese E-Mail antwortest.',
    recoveryOut: 'Falls dich die Stelle nicht mehr interessiert, antworte mit «Rückerstattung» und du bekommst die {price} zurück; wenn du willst, nutze ich die Zahlung auch für eine ähnliche Stelle, die du mir nennst.',
    noGuarantee: 'Ich kann keine Antwort, kein Vorstellungsgespräch und keine Anstellung garantieren: Frontaliere Ticino ist nicht mit dem Unternehmen verbunden.',
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · begleitete Bewerbung',
    badge: 'Begleitete Bewerbung',
    needLabel: 'Was ich brauche',
    hero: {
      intro: 'Deine Bewerbung ist in guten Händen',
      recovery: 'Wir machen mit deiner Bewerbung weiter',
      reminder: 'Mir fehlen noch deine Unterlagen',
      received: 'Lebenslauf erhalten',
      submitted: 'Bewerbung versendet',
      withdrawn: 'Versand annulliert',
      whatsapp: 'Der letzte Schritt läuft über WhatsApp',
    },
    preheader: {
      intro: 'Antworte mit deinem Lebenslauf, den Rest erledige ich.',
      recovery: 'Das Problem ist behoben: So schickst du mir deinen Lebenslauf.',
      reminder: 'Antworte einfach mit deinem Lebenslauf im Anhang.',
      received: 'Ich bereite die Bewerbung vor und melde mich, sobald sie verschickt ist.',
      submitted: 'Deine Bewerbung wurde an das Unternehmen gesendet.',
      withdrawn: 'Der Versand deiner Bewerbung wurde annulliert.',
      whatsapp: 'Hier ist der Link für die Bewerbung per WhatsApp und so funktioniert es.',
    },
    orderRef: 'Bestellreferenz',
    privacy: 'Deine Daten werden nur für diese Bewerbung verwendet und spätestens 90 Tage nach Versand oder Rückerstattung gelöscht. Für Auskunft, Berichtigung oder Löschung antworte auf diese E-Mail.',
    reminderSubject: 'Erinnerung: Ich brauche deine Unterlagen für die Bewerbung auf {job}',
    reminderLead: 'eine kurze Erinnerung: Für deine Bewerbung auf {job} bei {company} fehlen mir noch dein Lebenslauf und einige Angaben. Antworte einfach auf diese E-Mail mit dem Lebenslauf im Anhang, um den Rest kümmere ich mich.',
    reminderOut: 'Falls du es dir anders überlegt hast, antworte mit «Rückerstattung» und du bekommst die {price} zurück.',
    cvUnreadable: {
      subject: "Dein Lebenslauf ist gespeichert, aber ich brauche eine andere Version",
      hero: "Ich brauche eine andere Version deines Lebenslaufs",
      preheader: "Die Datei ist angekommen, aber ich kann den Text nicht lesen.",
      lead: "dein Lebenslauf für {job} bei {company} ist angekommen und gespeichert. Ich kann den Text aber nicht lesen und die Bewerbung deshalb noch nicht vorbereiten.",
      how: "So geht es",
      steps: [
        "öffne den Lebenslauf in dem Programm, mit dem du ihn geschrieben hast, und speichere ihn als PDF;",
        "ist die Datei geschützt, entferne zuerst das Passwort;",
        "ist es ein Foto oder ein Scan, nimm ihn bei gutem Licht neu auf, mit der ganzen Seite im Bild.",
      ],
      cta: "Andere Version hochladen",
      out: "Sobald ich sie habe, mache ich weiter: Du musst sonst nichts tun. Wenn du möchtest, antworte einfach auf diese E-Mail mit dem Lebenslauf im Anhang.",
    },
    receivedSubject: 'Ich habe deinen Lebenslauf für {job} erhalten',
    receivedLead: 'ich habe deinen Lebenslauf und den Auftrag für die Bewerbung auf {job} bei {company} erhalten. Ich bereite die Bewerbung vor und melde mich, sobald sie versendet ist, innerhalb von 2 Arbeitstagen. Wenn du etwas ergänzen möchtest (Motivationsschreiben, Zeugnisse, Verfügbarkeit), antworte einfach auf diese E-Mail.',
    receivedLeadAuto: "ich habe deinen Lebenslauf und den Auftrag für die Bewerbung auf {job} bei {company} erhalten. Im Moment musst du nichts tun: Ich bereite die Bewerbung vor. In wenigen Stunden schicke ich dir eine zweite E-Mail mit dem Entwurf (Motivationsschreiben und die Texte, die wir in deinem Namen senden) zur Freigabe oder Korrektur. Erst ab dann hast du 12 Stunden Zeit; antwortest du nicht, wird die Bewerbung so versendet.",
    submittedSubject: 'Ich habe deine Bewerbung an {company} gesendet',
    submittedLead: 'hiermit bestätige ich, dass ich deine Bewerbung für {job} bei {company} am {date} über den in der Anzeige genannten Kanal versendet habe.',
    submittedNext: 'Wenn sich das Unternehmen meldet, antworte bitte direkt. Wenn du eine Antwort erhältst oder noch etwas brauchst, schreib mir einfach auf diese E-Mail. Viel Erfolg!',
    withdrawnSubject: 'Bestätigung: Der Versand deiner Bewerbung für {job} wurde annulliert',
    withdrawnLead: 'wie gewünscht habe ich den Versand deiner Bewerbung für {job} bei {company} annulliert. Die Bewerbung wird nicht versendet und der Betrag für den Service wird nicht zurückerstattet, wie in den Nutzungsbedingungen (Ziffer 6.5) vorgesehen.',
    withdrawnReasonLabel: 'Angegebener Grund',
    withdrawnNext: 'Danke für deine Rückmeldung: Dein Grund hilft mir, den Service zu verbessern. Wenn du noch etwas ergänzen möchtest, antworte einfach auf diese E-Mail.',
    submittedContactPhone: 'Das Unternehmen kann dich unter der Telefonnummer anrufen, die du mir gegeben hast, oder dir per E-Mail schreiben.',
    submittedContactAlias: 'In der Bewerbung habe ich eine E-Mail-Adresse angegeben, die eigens für diese Bewerbung eingerichtet wurde: Jede Nachricht des Unternehmens kommt dort an, und ich leite sie dir sofort in dieses Postfach weiter. Um dem Unternehmen zu antworten, antworte einfach auf die weitergeleitete E-Mail: Deine Antwort geht direkt an das Unternehmen.',
    submittedNextAlias: 'Wenn etwas nicht klappt, schreib mir einfach auf diese E-Mail. Viel Erfolg!',
    whatsappSubject: 'Deine Bewerbung bei {company}: Der letzte Schritt läuft über WhatsApp',
    whatsappLead: 'die Bewerbung für {job} bei {company} läuft nur über WhatsApp: Ein automatischer Assistent des Unternehmens stellt dir im Chat ein paar Fragen. Das kann niemand an deiner Stelle tun, denn der Chat startet von deiner Nummer, und darüber meldet sich das Unternehmen später bei dir.',
    whatsappHow: 'So geht es',
    whatsappSteps: [
      'öffne den Link unten auf dem Handy (am Computer erscheint ein QR-Code: scanne ihn mit dem Handy);',
      'WhatsApp öffnet sich mit einer vorbereiteten Nachricht, die den Code der Stelle enthält: sende sie unverändert ab (damit akzeptierst du die Datenschutzerklärung des Unternehmens);',
      'beantworte die Fragen des Assistenten: zur Auswahl, als Text oder als kurze Sprachnachricht; fragt er nach dem Lebenslauf, schick denselben, den du mir gegeben hast;',
      'am Ende verabschiedet sich der Assistent im Chat mit der Bestätigung.',
    ],
    whatsappCta: 'Bewerbung auf WhatsApp öffnen',
    whatsappNext: 'Meine Arbeit an deiner Bewerbung ist damit abgeschlossen: Der Versand über WhatsApp ist der letzte Schritt, und den machst du. Wenn sich das Unternehmen meldet, antworte bitte direkt. Wenn etwas nicht klappt, schreib mir einfach auf diese E-Mail. Viel Erfolg!',
    whatsappCvStep: 'beantworte die Fragen des Assistenten: zur Auswahl, als Text oder als kurze Sprachnachricht; fragt er nach dem Lebenslauf, schick den, den du unter deinen Unterlagen auf der Seite deiner Bewerbung auswählst;',
    documentsCta: 'Deine Unterlagen',
    submittedDocuments: 'Auf der Seite deiner Bewerbung findest du die vorbereiteten und versendeten Unterlagen: Du kannst sie herunterladen und aufbewahren.',
    submittedContacts: 'Auf derselben Seite nennen wir dir, wenn wir sie auf öffentlichen Quellen finden, auch Personen im Unternehmen, die du kontaktieren kannst, mit einer Nachricht zum Kopieren. Wir schreiben diesen Personen nichts in deinem Namen.',
    afterSendOfferTitle: 'Für weitere Bewerbungen',
    afterSendOffer: 'Wir suchen und bewerben uns für dich: bis zu {servicePositions} Bewerbungen in {serviceDays} Tagen für {servicePrice}.',
    afterSendOfferCta: 'Service ansehen',
    whatsappDocuments: 'Das Motivationsschreiben und der Lebenslauf für diese Bewerbung sind auf der Seite deiner Bewerbung, unter deinen Unterlagen.',
  },
  en: {
    greeting: (name) => (name ? `Hi ${name},` : 'Hi,'),
    introSubject: 'Your application for {job}: what I need to send it',
    recoverySubject: 'Your application for {job}: picking up from here',
    introLead: "I'm Valerie from Frontaliere Ticino. I received your payment of {price} for the assisted application to this job:",
    recoveryLead: "I'm Valerie from Frontaliere Ticino. I'm writing a few days late, and I apologise: after your payment of {price}, a technical problem on our site blocked the CV upload, so I haven't received your documents yet. The problem is fixed and I'm still handling your application:",
    jobLink: 'See the job ad',
    needTitle: 'To prepare and send the application on your behalf I need:',
    needs: [
      'your CV (PDF, Word or even a readable photo);',
      'your full name, phone number and email to give the company;',
      'your Swiss work permit (for example G or B) or your nationality;',
      'when you can start and whether you want full-time or part-time work;',
      'the languages you speak and your level;',
      "optional: salary expectation, cover letter, diplomas or work certificates the ad asks for. If you don't have a cover letter, I'll write it.",
    ],
    replyTitle: 'The easiest way: reply to this email',
    replyBody: 'with your CV attached and the information above.',
    uploadAlt: 'Alternatively you can upload your CV from your order page, signing in with the same account you used to pay:',
    uploadCta: 'Open my order',
    nextTitle: 'What happens next',
    nextBody: "Within 2 working days of receiving your documents I prepare the application and send it to the company through the channel the ad asks for (portal or email). I'll write to you as soon as it's sent.",
    nextBodyAuto: "As soon as I have your CV I prepare the application. Within a few hours I'll send you a second email with the draft (the cover letter and the texts we will send in your name): you can approve it or ask me for changes. Only from that moment do you have 12 hours to reply; if you don't, the application goes out as it is. If the company's portal needs a final step from you, I'll send you everything ready to finish it in 2 minutes.",
    legacyRefundPromise: "If the ad is closed or the application can't be sent, I'll refund your {price}.",
    legacyRefundPromiseAuto: 'If the ad is closed before we manage to send the application, we refund your {price}.',
    legacyRefundException: 'The exception: if the ad is closed or withdrawn while we are waiting for documents or answers we asked you for, the amount is not refunded (Terms, section 6.5).',
    refundException: 'Once the preparation of the application has started, the amount is non-refundable, even if the employer closes or withdraws the ad (Terms, section 6.5); before it starts, you can ask for a refund by replying to this email.',
    recoveryOut: "If you're no longer interested in this job, reply «refund» and I'll give you back the {price}; if you prefer, I can use the payment for a similar job you point me to.",
    noGuarantee: "I can't guarantee a reply, an interview or a job: Frontaliere Ticino is not affiliated with the company.",
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · assisted application',
    badge: 'Assisted application',
    needLabel: 'What I need',
    hero: {
      intro: 'Your application is in good hands',
      recovery: 'Picking up your application',
      reminder: 'I still need your documents',
      received: 'CV received',
      submitted: 'Application sent',
      withdrawn: 'Sending cancelled',
      whatsapp: 'The last step is on WhatsApp',
    },
    preheader: {
      intro: "Reply with your CV and I'll take care of the rest.",
      recovery: 'The issue is fixed: here is how to send me your CV.',
      reminder: 'Just reply to this email with your CV attached.',
      received: "I'm preparing your application and will write as soon as it's sent.",
      submitted: 'Your application has been sent to the company.',
      withdrawn: 'The application sending was cancelled.',
      whatsapp: 'Here is the link to apply on WhatsApp and how it works.',
    },
    orderRef: 'Order reference',
    privacy: 'Your data is used only for this application and deleted within 90 days of sending or refund. For access, correction or deletion, reply to this email.',
    reminderSubject: 'Reminder: I need your documents for the {job} application',
    reminderLead: "a quick reminder: to send your application for {job} at {company} I still need your CV and a few details. Just reply to this email with your CV attached and I'll take care of the rest.",
    reminderOut: "If you've changed your mind, reply «refund» and I'll give you back the {price}.",
    cvUnreadable: {
      subject: "Your CV is saved, but I need another version",
      hero: "I need another version of your CV",
      preheader: "The file arrived, but I cannot read its text.",
      lead: "your CV for {job} at {company} has arrived and is saved. However, I cannot read its text, so I cannot prepare the application yet.",
      how: "What to do",
      steps: [
        "open the CV in the program you wrote it with and save it as a PDF;",
        "if the file is protected, remove the password first;",
        "if it is a photo or a scan, take it again in good light with the whole page in the picture.",
      ],
      cta: "Upload another version",
      out: "As soon as I receive it I carry on: there is nothing else to do. If you prefer, reply to this email with the CV attached.",
    },
    receivedSubject: 'I received your CV for {job}',
    receivedLead: "I received your CV and your mandate for the application to {job} at {company}. I'm preparing the application and will write as soon as it's sent, within 2 working days. If you want to add anything (cover letter, certificates, availability), just reply to this email.",
    receivedLeadAuto: "I received your CV and your mandate for the application to {job} at {company}. For now you don't need to do anything: I'm preparing the application. Within a few hours I'll send you a second email with the draft (the cover letter and the texts we will send in your name) to approve or correct. Only from that moment do you have 12 hours to reply; if you don't, the application goes out as it is.",
    submittedSubject: 'I sent your application to {company}',
    submittedLead: 'I can confirm that on {date} I sent your application for {job} at {company}, through the channel the ad asks for.',
    submittedNext: "If the company contacts you, reply to them directly. If you hear back or need anything else, just reply to this email. Good luck!",
    withdrawnSubject: 'Confirmation: your application for {job} was cancelled',
    withdrawnLead: 'as requested, I cancelled the sending of your application for {job} at {company}. The application will not be sent and the service amount will not be refunded, as provided by the Terms (section 6.5).',
    withdrawnReasonLabel: 'Reason provided',
    withdrawnNext: 'Thank you for letting me know: your reason helps me improve the service. If you would like to add anything, just reply to this email.',
    submittedContactPhone: 'The company may call you on the phone number you gave me or write to you by email.',
    submittedContactAlias: 'In the application I gave an email address created just for this application: every message from the company arrives there and I forward it to this inbox right away. To answer the company, just reply to the forwarded email: your reply goes straight to them.',
    submittedNextAlias: 'If something does not work, just reply to this email. Good luck!',
    whatsappSubject: 'Your application to {company}: the last step is on WhatsApp',
    whatsappLead: "the application for {job} at {company} is done only on WhatsApp: the company's automated assistant asks you a few questions in the chat. Nobody can do it for you, because the chat starts from your number and that is where the company will get back to you.",
    whatsappHow: 'How it works',
    whatsappSteps: [
      'open the link below on your phone (on a computer a QR code appears: scan it with your phone);',
      'WhatsApp opens with a prepared message that contains the job code: send it as it is (this accepts the company’s privacy notice);',
      'answer the assistant’s questions: choices, text or a short voice message; if it asks for your CV, send the one you gave me;',
      'at the end the assistant says goodbye in the chat with the confirmation.',
    ],
    whatsappCta: 'Open the application on WhatsApp',
    whatsappNext: 'My work on your application ends here: sending it on WhatsApp is the last step, and it is yours. If the company contacts you, reply to them directly. If something does not work, just reply to this email. Good luck!',
    whatsappCvStep: 'answer the assistant’s questions: choices, text or a short voice message; if it asks for your CV, send the one you choose from your documents on your application page;',
    documentsCta: 'Your documents',
    submittedDocuments: "On your application page you'll find the documents prepared and sent: you can download and keep them.",
    submittedContacts: "On the same page, if we find them on public sources, we also name people you could contact at the company, with a ready-to-copy message. We write nothing to these people on your behalf.",
    afterSendOfferTitle: 'For more applications',
    afterSendOffer: 'We can search and apply for you: up to {servicePositions} applications in {serviceDays} days for {servicePrice}.',
    afterSendOfferCta: 'Explore the service',
    whatsappDocuments: 'The cover letter and the CV for this application are on your application page, under your documents.',
  },
};

// Copy for the operational payment-recovery digest. It is intentionally
// separate from the post-payment concierge copy above: this message is about
// an unfinished checkout, never about newsletter engagement or a completed
// service. Placeholders: {job}, {count}, {price}.
const PAY_LATER_CUSTOMER_FR = {
  introSubject: "Ta candidature pour {job} : ce dont j'ai besoin pour l'envoyer",
  recoverySubject: 'Ta candidature pour {job} : reprenons ici',
  needTitle: "Pour préparer et envoyer la candidature à ta place, j'ai besoin de :",
  needs: [
    'ton CV (PDF, Word ou même une photo lisible) ;',
    "tes nom et prénom, téléphone et e-mail à communiquer à l'entreprise ;",
    'ton permis de travail en Suisse (par exemple G ou B) ou ta nationalité ;',
    'ta date de disponibilité et si tu cherches un temps plein ou partiel ;',
    'les langues que tu parles et ton niveau ;',
    "facultatif : prétentions salariales, lettre de motivation, diplômes ou certificats de travail demandés par l'annonce. Si tu n’as pas de lettre, je la prépare.",
  ],
  replyTitle: 'Le plus simple : réponds à cet e-mail',
  replyBody: 'en joignant ton CV et en indiquant les informations ci-dessus.',
  uploadAlt: 'Tu peux aussi déposer ton CV depuis la page de ta commande, avec le même compte que pour le paiement :',
  nextBody: "Dans les 2 jours ouvrables suivant la réception de tes documents, je prépare la candidature et je l'envoie à l'entreprise par le canal indiqué dans l'annonce (portail ou e-mail). Je t’écris dès qu'elle est envoyée.",
  nextBodyAuto: "Dès réception de ton CV, je prépare la candidature. Dans quelques heures, je t’envoie un second e-mail avec le brouillon (la lettre et les textes que nous enverrons en ton nom) : tu pourras l'approuver ou me demander des modifications. C'est seulement à partir de ce moment que tu as 12 heures pour répondre ; sans réponse, la candidature part telle quelle. Si le portail de l'entreprise demande une dernière étape de ta part, je t’envoie tout le nécessaire pour la terminer en 2 minutes.",
  hero: {
    intro: 'Ta candidature est entre de bonnes mains',
    recovery: 'Reprenons ta candidature',
    reminder: 'Il me manque encore tes documents',
    received: 'CV bien reçu',
    submitted: 'Candidature envoyée',
    withdrawn: 'Envoi annulé',
    whatsapp: 'La dernière étape se fait sur WhatsApp',
  },
  preheader: {
    intro: "Réponds avec ton CV, je m'occupe du reste.",
    recovery: "Le problème est corrigé : voici comment m'envoyer ton CV.",
    reminder: 'Il suffit de répondre à cet e-mail avec ton CV en pièce jointe.',
    received: "Je prépare la candidature et je t’écris dès qu'elle est envoyée.",
    submitted: "Ta candidature a été envoyée à l'entreprise.",
    withdrawn: "L'envoi de la candidature a été annulé.",
    whatsapp: 'Voici le lien pour postuler par WhatsApp et comment faire.',
  },
  reminderSubject: "Rappel : j'ai besoin de tes documents pour la candidature à {job}",
  reminderLead: "petit rappel : pour envoyer ta candidature à {job} chez {company}, il me manque encore ton CV et quelques informations. Il suffit de répondre à cet e-mail avec le CV en pièce jointe, je m'occupe du reste.",
  cvUnreadable: {
    subject: "Ton CV est enregistré, mais il me faut une autre version",
    hero: "Il me faut une autre version de ton CV",
    preheader: "Le fichier est arrivé, mais je n'arrive pas à en lire le texte.",
    lead: "ton CV pour {job} chez {company} est arrivé et il est enregistré. Mais je n'arrive pas à en lire le texte et je ne peux donc pas encore préparer la candidature.",
    how: "Comment faire",
    steps: [
      "ouvre le CV dans le programme avec lequel tu l'as écrit et enregistre-le en PDF ;",
      "si le fichier est protégé, retire d'abord le mot de passe ;",
      "si c'est une photo ou un scan, refais-le avec une bonne lumière et toute la page dans l'image.",
    ],
    cta: "Téléverser une autre version",
    out: "Dès que je la reçois, je continue : tu n'as rien d'autre à faire. Si tu préfères, réponds à cet e-mail avec le CV en pièce jointe.",
  },
  receivedSubject: "J'ai bien reçu ton CV pour {job}",
  receivedLead: "j'ai bien reçu ton CV et ton mandat pour la candidature à {job} chez {company}. Je prépare la candidature et je t’écris dès qu'elle est envoyée, dans les 2 jours ouvrables. Pour ajouter quelque chose (lettre, certificats, disponibilités), réponds simplement à cet e-mail.",
  receivedLeadAuto: "j'ai bien reçu ton CV et ton mandat pour la candidature à {job} chez {company}. Pour l'instant, tu n’as rien à faire : je prépare la candidature. Dans quelques heures, je t’envoie un second e-mail avec le brouillon (la lettre et les textes que nous enverrons en ton nom) à approuver ou à corriger. C'est seulement à partir de ce moment que tu as 12 heures pour répondre ; sans réponse, la candidature part telle quelle.",
  submittedSubject: "J'ai envoyé ta candidature à {company}",
  submittedLead: "je te confirme que le {date} j'ai envoyé ta candidature pour {job} chez {company}, par le canal indiqué dans l'annonce.",
  submittedNext: "Si l'entreprise te contacte, réponds-lui directement. Si tu reçois une réponse ou as besoin d'autre chose, écris-moi en répondant à cet e-mail. Bonne chance !",
  withdrawnSubject: "Confirmation : l'envoi de ta candidature pour {job} a été annulé",
  withdrawnNext: "Merci de me l'avoir indiqué : ton motif m'aide à améliorer le service. Si tu souhaites ajouter quelque chose, réponds simplement à cet e-mail.",
  submittedContactPhone: "L'entreprise peut t’appeler au numéro de téléphone que tu m’as donné ou t’écrire par e-mail.",
  submittedContactAlias: "Dans la candidature, j'ai indiqué une adresse e-mail créée spécialement pour cette candidature : chaque message de l'entreprise y arrive et je te le transfère aussitôt dans cette boîte. Pour répondre à l'entreprise, il suffit de répondre à l'e-mail transféré : la réponse lui parvient directement.",
  submittedNextAlias: 'Si quelque chose ne fonctionne pas, écris-moi en répondant à cet e-mail. Bonne chance !',
  whatsappSubject: 'Ta candidature chez {company} : la dernière étape se fait sur WhatsApp',
  whatsappLead: "la candidature pour {job} chez {company} se fait uniquement par WhatsApp : un assistant automatique de l'entreprise te pose quelques questions dans le chat. Personne ne peut le faire à ta place, car la conversation part de ton numéro et c'est par là que l'entreprise te recontactera.",
  whatsappSteps: [
    "ouvre le lien ci-dessous depuis ton téléphone (sur un ordinateur, un QR code s'affiche : scanne-le avec ton téléphone) ;",
    "WhatsApp s'ouvre avec un message déjà rédigé qui contient le code de l'annonce : envoie-le tel quel (tu acceptes ainsi la politique de confidentialité de l'entreprise) ;",
    "réponds aux questions de l'assistant : à choix, en texte ou par un court message vocal ; s'il demande ton CV, envoie celui que tu m’as transmis ;",
    "à la fin, l'assistant te salue dans le chat avec la confirmation.",
  ],
  whatsappNext: "Mon travail sur ta candidature s'arrête ici : l'envoi sur WhatsApp est la dernière étape, et elle te revient. Si l'entreprise te contacte, réponds-lui directement. Si quelque chose ne fonctionne pas, écris-moi en répondant à cet e-mail. Bonne chance !",
  whatsappCvStep: "réponds aux questions de l'assistant : à choix, en texte ou par un court message vocal ; s'il demande ton CV, envoie celui que tu choisis parmi tes documents sur la page de ta candidature ;",
  documentsCta: 'Tes documents',
  submittedDocuments: 'Sur la page de ta candidature, tu retrouves les documents préparés et envoyés : tu peux les télécharger et les conserver.',
  submittedContacts: "Sur la même page, si nous les trouvons sur des sources publiques, nous t’indiquons aussi les personnes à contacter dans l’entreprise, avec un message prêt à copier. Nous n’écrivons rien en ton nom à ces personnes.",
  afterSendOfferTitle: 'Pour d’autres candidatures',
  afterSendOffer: 'Nous pouvons chercher et postuler pour toi : jusqu’à {servicePositions} candidatures en {serviceDays} jours pour {servicePrice}.',
  afterSendOfferCta: 'Découvrir le service',
  whatsappDocuments: 'La lettre et le CV pour cette candidature se trouvent sur la page de ta candidature, parmi tes documents.',
};

const PAYMENT_RECOVERY_COPY = {
  it: {
    singleSubject: 'Completa il pagamento per la tua candidatura a {job}',
    multipleSubject: 'Hai candidature assistite da completare',
    leadSingle: 'hai iniziato una candidatura assistita per {job}, ma il pagamento di {price} è ancora in sospeso. Se vuoi completarla, riprendi da qui: bastano pochi secondi.',
    leadMultiple: 'hai {count} candidature assistite che aspettano solo il pagamento. Le ho raccolte in questa email, così puoi completare soltanto quelle che ti interessano.',
    followupSingle: 'ti lascio un ultimo promemoria per la candidatura a {job}: il pagamento di {price} non risulta ancora completato.',
    followupMultiple: 'ti lascio un ultimo promemoria: {count} candidature assistite risultano ancora in attesa del pagamento.',
    heroSingle: 'Completiamo l’ultimo passaggio',
    heroMultiple: 'Le tue candidature aspettano il pagamento',
    followupHeroSingle: 'Resta solo il pagamento',
    followupHeroMultiple: 'Resta solo un passaggio',
    preheaderSingle: 'Il pagamento è ancora in sospeso: puoi riprendere da qui.',
    preheaderMultiple: 'Una sola email per ritrovare tutte le candidature in sospeso.',
    orderLabel: 'Candidatura assistita',
    orderLabelPlural: 'Candidature assistite',
    paymentLabel: 'Pagamento da completare: {price}',
    sessionRefreshed: 'La sessione precedente era scaduta: ne ho preparata una nuova.',
    cta: 'Completa il pagamento',
    alreadyPaid: 'Se hai già pagato, non pagare una seconda volta: apri la pagina dell’ordine e attendi che si aggiorni, oppure rispondi a questa email.',
    noLonger: 'Se hai cambiato idea, puoi semplicemente ignorare questa email o rispondere per chiedere aiuto.',
  },
  en: {
    singleSubject: 'Complete payment for your {job} application',
    multipleSubject: 'You have assisted applications to complete',
    leadSingle: 'you started an assisted application for {job}, but the {price} payment is still pending. If you would like to complete it, you can pick it up here in a few seconds.',
    leadMultiple: 'you have {count} assisted applications waiting for payment. I have collected them in this email, so you can complete only the ones you still want.',
    followupSingle: 'one last reminder for your application to {job}: the {price} payment still does not appear to be complete.',
    followupMultiple: 'one last reminder: {count} assisted applications are still waiting for payment.',
    heroSingle: 'Let’s complete the last step',
    heroMultiple: 'Your applications are waiting for payment',
    followupHeroSingle: 'Only payment is left',
    followupHeroMultiple: 'Only one step is left',
    preheaderSingle: 'Your payment is still pending: pick up where you left off.',
    preheaderMultiple: 'One email to find all your pending applications.',
    orderLabel: 'Assisted application',
    orderLabelPlural: 'Assisted applications',
    paymentLabel: 'Payment to complete: {price}',
    sessionRefreshed: 'The previous session expired, so I prepared a new one.',
    cta: 'Complete payment',
    alreadyPaid: 'If you have already paid, do not pay again: open your order page and wait for it to update, or reply to this email.',
    noLonger: 'If you have changed your mind, you can ignore this email or reply if you need help.',
  },
  fr: {
    singleSubject: 'Complétez le paiement pour votre candidature à {job}',
    multipleSubject: 'Vous avez des candidatures assistées à compléter',
    leadSingle: 'vous avez commencé une candidature assistée pour {job}, mais le paiement de {price} est encore en attente. Si vous souhaitez la terminer, reprenez ici : quelques secondes suffisent.',
    leadMultiple: 'vous avez {count} candidatures assistées en attente de paiement. Je les ai regroupées dans cet e-mail pour que vous puissiez terminer uniquement celles qui vous intéressent encore.',
    followupSingle: 'un dernier rappel pour votre candidature à {job} : le paiement de {price} ne semble toujours pas terminé.',
    followupMultiple: 'un dernier rappel : {count} candidatures assistées sont toujours en attente de paiement.',
    heroSingle: 'Terminons la dernière étape',
    heroMultiple: 'Vos candidatures attendent le paiement',
    followupHeroSingle: 'Il ne reste que le paiement',
    followupHeroMultiple: 'Il ne reste qu’une étape',
    preheaderSingle: 'Votre paiement est encore en attente : reprenez ici.',
    preheaderMultiple: 'Un seul e-mail pour retrouver toutes vos candidatures en attente.',
    orderLabel: 'Candidature assistée',
    orderLabelPlural: 'Candidatures assistées',
    paymentLabel: 'Paiement à compléter : {price}',
    sessionRefreshed: 'La session précédente a expiré : j’en ai préparé une nouvelle.',
    cta: 'Compléter le paiement',
    alreadyPaid: 'Si vous avez déjà payé, ne payez pas une deuxième fois : ouvrez la page de la commande et attendez sa mise à jour, ou répondez à cet e-mail.',
    noLonger: 'Si vous avez changé d’avis, vous pouvez ignorer cet e-mail ou répondre si vous avez besoin d’aide.',
  },
  de: {
    singleSubject: 'Schliesse die Zahlung für deine Bewerbung auf {job} ab',
    multipleSubject: 'Du hast begleitete Bewerbungen abzuschliessen',
    leadSingle: 'du hast eine begleitete Bewerbung für {job} begonnen, aber die Zahlung von {price} ist noch offen. Wenn du sie abschliessen möchtest, kannst du hier in wenigen Sekunden weitermachen.',
    leadMultiple: 'du hast {count} begleitete Bewerbungen, die noch auf die Zahlung warten. Ich habe sie in dieser E-Mail gesammelt, damit du nur die abschliesst, die dich noch interessieren.',
    followupSingle: 'eine letzte Erinnerung an deine Bewerbung auf {job}: Die Zahlung von {price} scheint noch nicht abgeschlossen zu sein.',
    followupMultiple: 'eine letzte Erinnerung: {count} begleitete Bewerbungen warten noch auf die Zahlung.',
    heroSingle: 'Schliessen wir den letzten Schritt ab',
    heroMultiple: 'Deine Bewerbungen warten auf die Zahlung',
    followupHeroSingle: 'Nur die Zahlung fehlt noch',
    followupHeroMultiple: 'Nur ein Schritt fehlt noch',
    preheaderSingle: 'Deine Zahlung ist noch offen: Hier kannst du weitermachen.',
    preheaderMultiple: 'Eine E-Mail für alle deine offenen Bewerbungen.',
    orderLabel: 'Begleitete Bewerbung',
    orderLabelPlural: 'Begleitete Bewerbungen',
    paymentLabel: 'Zahlung abzuschliessen: {price}',
    sessionRefreshed: 'Die vorherige Sitzung ist abgelaufen: Ich habe eine neue vorbereitet.',
    cta: 'Zahlung abschliessen',
    alreadyPaid: 'Wenn du bereits bezahlt hast, zahle nicht noch einmal: Öffne deine Bestellseite und warte auf die Aktualisierung oder antworte auf diese E-Mail.',
    noLonger: 'Wenn du es dir anders überlegt hast, kannst du diese E-Mail ignorieren oder bei Fragen antworten.',
  },
};

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (_, key) => (vars[key] ?? ''));
}

function fillHtml(template, vars) {
  return esc(String(template)).replace(/\{(\w+)\}/g, (_, key) => (
    key === 'job' || key === 'company' ? `<strong>${esc(vars[key] ?? '')}</strong>` : esc(vars[key] ?? '')
  ));
}

function paragraph(html) {
  return brandParagraph(html);
}

function orderVars(order, orderId, locale, nowMs) {
  const salary = brandFormatSalary(order, locale) || '';
  const contract = order?.contract ? brandNormalizeContract(order.contract, locale) : '';
  return {
    job: clean(order?.jobTitle, 200) || '—',
    company: clean(order?.companyName, 200) || '—',
    location: clean(order?.location || order?.addressLocality || order?.canton, 160),
    logoUrl: safeHttpsUrl(order?.companyLogo || order?.companyLogoUrl || order?.logoUrl),
    salary,
    contract,
    price: isPayLater(order) ? payLaterPrice(order, locale) : formatPrice(order, locale),
    date: formatDate(timestampMillis(order?.submittedAt) || nowMs, locale),
    orderId: String(orderId),
    // «Paga dopo»: when the candidate accepted, which text, and the charge itself (date and code of the transaction).
    accepted: formatDate(timestampMillis(order?.paymentAuthorization?.acceptedAt) || timestampMillis(order?.authorizedAt) || nowMs, locale),
    version: clean(order?.paymentAuthorization?.textVersion, 80),
    nextDate: formatDate(timestampMillis(order?.submissionCharge?.dueAt) || nowMs, locale),
    deadline: formatDate(timestampMillis(order?.submissionCharge?.dunning?.deadlineAt) || nowMs, locale),
    chargedDate: formatDate(timestampMillis(order?.submissionCharge?.chargedAt) || timestampMillis(order?.paidAt) || nowMs, locale),
    code: clean(order?.sumupTransactionCode || order?.sumupTransactionId, 80),
  };
}

function jobBlock(order, copy, vars, autologin = null) {
  const jobUrl = buildAuthenticatedJobUrl(safeHttpsUrl(order?.jobUrl), autologin);
  const html = brandJobCard({
    title: vars.job,
    company: vars.company,
    location: vars.location,
    logoUrl: vars.logoUrl,
    contract: order?.contract || '',
    salaryMin: order?.salaryMin,
    salaryMax: order?.salaryMax,
    salaryCurrency: order?.salaryCurrency,
    baseSalary: order?.baseSalary,
    firstSeenAt: order?.firstSeenAt || order?.postedDate,
    locale: resolveOrderLocale(order),
    url: jobUrl,
    linkLabel: copy.jobLink,
  });
  const text = `${vars.job}\n${vars.company}${vars.location ? `\n${vars.location}` : ''}${vars.salary ? `\n${vars.salary}` : ''}${vars.contract ? `\n${vars.contract}` : ''}${jobUrl ? `\n${copy.jobLink}: ${jobUrl}` : ''}`;
  return { html, text };
}

function footer(copy, vars) {
  const html = brandSignature(copy.signature, copy.signatureRole);
  const footerLines = [`${copy.orderRef}: ${vars.orderId}`, copy.privacy];
  const text = `${copy.signature}\n\n--\nFrontaliere Ticino · ${SITE_ORIGIN}/\n${copy.orderRef}: ${vars.orderId}\n${copy.privacy}`;
  return { html, text, footerLines };
}

// The WhatsApp step that says which CV to send in the chat (whatsappSteps[2]).
const WHATSAPP_CV_STEP = 2;

/**
 * What a «paga dopo» candidate reads about the charge in the «inviata» e-mail: the receipt when it already went
 * through, a promise while it is due, a plain word when the owner decides, nothing otherwise. `chargeShown` is true
 * only when the receipt is in the message: the separate receipt e-mail is then not sent (customer_charged).
 */
function payLaterSubmittedBlock(order, vars, pl, { chargeHeld = false } = {}) {
  const charge = order?.submissionCharge || {};
  if (order?.paymentStatus === 'paid' && charge.status === 'succeeded' && !charge.duplicate) {
    const line = fill(vars.code ? pl.submitted.charged : pl.submitted.chargedNoCode, { ...vars, date: vars.chargedDate });
    return { html: brandInfoCard(pl.submitted.chargedLabel, esc(line)), text: `${pl.submitted.chargedLabel}: ${line}`, chargeShown: true };
  }
  if (order?.paymentStatus !== 'authorized') return { html: '', text: '', chargeShown: false };
  // WhatsApp and post: the candidate sends them, nothing proves they left, the owner decides (assistedApplicationSubmissionCharge.js).
  const held = chargeHeld || order?.submissionChannel === 'whatsapp' || charge.status === 'held';
  const line = fill(held ? pl.submitted.held : pl.submitted.pending, vars);
  return { html: paragraph(esc(line)), text: line, chargeShown: false };
}

/** Whether the «inviata» e-mail of this order carries the receipt (recorded next to the send, read by the receipt e-mail). */
export function submittedEmailShowsCharge(order) {
  return isPayLater(order) && order?.paymentStatus === 'paid' && order?.submissionCharge?.status === 'succeeded' && !order.submissionCharge.duplicate;
}

/**
 * Build a customer-facing message.
 * @param {'intro'|'recovery'|'reminder'|'received'|'submitted'|'withdrawn'|'charged'|'charge_declined_1'|'charge_declined_2'|'charge_failed'|'charge_final_notice'|'not_charged'} kind
 *   `charged`, `charge_failed` and `not_charged` exist only for a «paga dopo» order (isPayLater)
 * @param {{nowMs?:number, automation?:boolean, reviewUrl?:string, autologin?:object, chargeHeld?:boolean}} [options] reviewUrl: the review page of an
 *   automated order («inviata» only, submittedReviewUrl), where the candidate keeps the documents; chargeHeld: the
 *   charge of a sent order is held for the owner (WhatsApp, post), so the «inviata» e-mail does not promise it
 * @returns {{subject:string, html:string, text:string, locale:string}}
 */
export function buildCustomerEmail(kind, order, orderId, {
  nowMs = Date.now(),
  automation = false,
  reviewUrl = '',
  autologin = null,
  contacts = false,
  chargeHeld = false,
  afterSendOffer = false,
} = {}) {
  const locale = resolveOrderLocale(order);
  const payLater = isPayLater(order);
  const copy = payLater && locale === 'fr' ? { ...COPY.fr, ...PAY_LATER_CUSTOMER_FR } : COPY[locale] || COPY.it;
  const pl = payLater ? (PAY_LATER_COPY[locale] || PAY_LATER_COPY.it) : null;
  if ((['charged', 'not_charged'].includes(kind) || DUNNING_COPY_KEYS[kind]) && !payLater) throw new Error(`pay_later_email_for_other_order:${kind}`);
  const vars = orderVars(order, orderId, locale, nowMs);
  const greeting = copy.greeting(clean(order?.applicantName, 80).split(' ')[0] || '');
  const pageUrl = buildAuthenticatedOrderPageUrl(order, orderId, locale, autologin);
  const job = jobBlock(order, copy, vars, autologin);
  // The data is kept «from the sending or the refund» for a payment at checkout; a registered card has no refund.
  const foot = footer(payLater ? { ...copy, privacy: pl.privacy } : copy, vars);
  const htmlParts = [paragraph(esc(greeting))];
  const textParts = [greeting];
  const uploadHtml = (alt = copy.uploadAlt) => paragraph(esc(alt)) + brandButton(pageUrl, copy.uploadCta);
  // A WhatsApp application (PastaHR): the «inviata» message is its link and
  // its steps (owner decision 2026-10-03), the candidate sends it from the phone.
  const whatsappUrl = kind === 'submitted' && order?.submissionChannel === 'whatsapp' ? safeHttpsUrl(order?.whatsappApplyUrl) : '';
  // Section of the «paga dopo» copy that gives the subject, hero and preheader of the three charge messages.
  let section = kind === 'cv_unreadable' ? copy.cvUnreadable : null;
  let chargeShown = false;
  const payLaterBlock = () => {
    const block = payLaterSubmittedBlock(order, vars, pl, { chargeHeld });
    chargeShown = block.chargeShown;
    if (block.html) { htmlParts.push(block.html); textParts.push(block.text); }
  };

  if (kind === 'intro' || kind === 'recovery') {
    const lead = payLater ? pl.intro.lead : kind === 'recovery' ? copy.recoveryLead : copy.introLead;
    htmlParts.push(paragraph(fillHtml(lead, vars)), job.html);
    textParts.push(fill(lead, vars), job.text);
    // What was accepted, by whom, under which text: the candidate keeps it in writing.
    if (payLater) {
      const auth = `${pl.intro.auth}${vars.version ? ` ${pl.intro.authVersion}` : ''}`;
      htmlParts.push(brandInfoCard(pl.intro.authLabel, fillHtml(auth, vars)));
      textParts.push(`${pl.intro.authLabel}\n${fill(auth, vars)}`);
    }
    htmlParts.push(brandSectionLabel(copy.needLabel), paragraph(esc(copy.needTitle)), brandChecklist(copy.needs));
    textParts.push(copy.needTitle, copy.needs.map((item, index) => `${index + 1}. ${item}`).join('\n'));
    htmlParts.push(brandCallout(`<strong>${esc(copy.replyTitle)}</strong> ${esc(copy.replyBody)}`));
    textParts.push(`${copy.replyTitle} ${copy.replyBody}`);
    const uploadAlt = payLater ? pl.intro.uploadAlt : copy.uploadAlt;
    htmlParts.push(uploadHtml(uploadAlt));
    textParts.push(`${uploadAlt}\n${pageUrl}`);
    // With the automated flow on, the promise changes: a draft to approve, 12 h auto-approval.
    // Terms 6.5 of 2026-11-11 apply only when the candidate accepted mandate v3. Concierge children carry the
    // parent service's consent version; the automatic refund guard remains separate in the automation flow.
    // A «paga dopo» order has nothing to refund: if the application does not go out, nothing is charged.
    const refundWording = payLater
      ? pl.intro.notSent
      : hasNoRefundAfterStartConsent(order)
        ? copy.refundException
        : `${automation ? copy.legacyRefundPromiseAuto : copy.legacyRefundPromise} ${copy.legacyRefundException}`;
    const nextBody = `${automation ? copy.nextBodyAuto : copy.nextBody} ${refundWording}`;
    htmlParts.push(brandInfoCard(copy.nextTitle, fillHtml(nextBody, vars)));
    textParts.push(`${copy.nextTitle}\n${fill(nextBody, vars)}`);
    if (kind === 'recovery' && !payLater) {
      htmlParts.push(paragraph(fillHtml(copy.recoveryOut, vars)));
      textParts.push(fill(copy.recoveryOut, vars));
    }
    htmlParts.push(brandFinePrint(esc(copy.noGuarantee)));
    textParts.push(copy.noGuarantee);
  } else if (kind === 'reminder') {
    const reminderOut = payLater ? pl.reminderOut : copy.reminderOut;
    htmlParts.push(paragraph(fillHtml(copy.reminderLead, vars)), job.html);
    textParts.push(fill(copy.reminderLead, vars), job.text);
    htmlParts.push(uploadHtml());
    textParts.push(`${copy.uploadAlt}\n${pageUrl}`);
    htmlParts.push(paragraph(fillHtml(reminderOut, vars)));
    textParts.push(fill(reminderOut, vars));
  } else if (kind === 'received') {
    const receivedLead = automation ? copy.receivedLeadAuto : copy.receivedLead;
    htmlParts.push(paragraph(fillHtml(receivedLead, vars)));
    textParts.push(fill(receivedLead, vars));
  } else if (kind === 'cv_unreadable') {
    // First that the file is there: a candidate who reads only «cannot be read» thinks the upload failed.
    htmlParts.push(paragraph(fillHtml(section.lead, vars)), job.html, brandSectionLabel(section.how), brandChecklist(section.steps),
      brandButton(pageUrl, section.cta), paragraph(esc(section.out)));
    textParts.push(fill(section.lead, vars), job.text, `${section.how}:\n${section.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
      `${section.cta}: ${pageUrl}`, section.out);
  } else if (kind === 'withdrawn') {
    const withdrawnReason = clean(order?.withdrawalReason, 1000);
    const withdrawnLead = payLater ? pl.withdrawn.lead : copy.withdrawnLead;
    htmlParts.push(paragraph(fillHtml(withdrawnLead, vars)), job.html);
    textParts.push(fill(withdrawnLead, vars), job.text);
    if (withdrawnReason) {
      htmlParts.push(brandInfoCard(copy.withdrawnReasonLabel, esc(withdrawnReason)));
      textParts.push(`${copy.withdrawnReasonLabel}:\n${withdrawnReason}`);
    }
    htmlParts.push(paragraph(esc(copy.withdrawnNext)));
    textParts.push(copy.withdrawnNext);
  } else if (kind === 'application_withdrawn_unpaid') {
    section = pl.applicationWithdrawnUnpaid;
    const withdrawalVars = { ...vars, date: formatDate(timestampMillis(order.unpaidWithdrawal?.sentAt) || nowMs, locale) };
    htmlParts.push(paragraph(fillHtml(section.lead, withdrawalVars)));
    textParts.push(fill(section.lead, withdrawalVars));
  } else if (kind === 'charged') {
    section = pl.charged;
    const rows = [[section.amountLabel, vars.price], [section.dateLabel, vars.chargedDate], ...(vars.code ? [[section.codeLabel, vars.code]] : [])]
      .map(([label, value]) => [fill(label, vars), value]);
    htmlParts.push(paragraph(fillHtml(section.lead, vars)), job.html);
    htmlParts.push(brandInfoCard(fill(section.amountLabel, vars), rows.map(([label, value]) => `${esc(label)}: <strong>${esc(value)}</strong>`).join('<br>')));
    htmlParts.push(paragraph(fillHtml(section.closing, vars)));
    textParts.push(fill(section.lead, vars), job.text, rows.map(([label, value]) => `${label}: ${value}`).join('\n'), fill(section.closing, vars));
  } else if (DUNNING_COPY_KEYS[kind]) {
    const notice = DAILY_DUNNING_NOTICE_KEYS.indexOf(PAY_LATER_EMAILS[kind].key);
    const dailyCopy = order.submissionCharge?.dunning?.schedule === DAILY_DUNNING_SCHEDULE && pl.dailyDunning[notice];
    const legacy = pl[DUNNING_COPY_KEYS[kind]];
    section = dailyCopy
      ? { ...legacy, ...dailyCopy }
      : pl[kind === 'charge_declined_1' && order.submissionCharge?.nextAttempt === 3 ? 'chargeDeclined2' : DUNNING_COPY_KEYS[kind]];
    if (dailyCopy && kind === 'charge_final_notice'
      && zurichDay.format(nowMs) === zurichDay.format(order.submissionCharge.dunning.deadlineAt)) {
      section.closing = legacy.closing;
    }
    htmlParts.push(paragraph(fillHtml(section.lead, vars)), job.html, paragraph(fillHtml(section.detail, vars)),
      paragraph(fillHtml(section.pay, vars)), brandButton(pageUrl, fill(section.cta, vars)), paragraph(fillHtml(section.closing, vars)));
    textParts.push(fill(section.lead, vars), job.text, fill(section.detail, vars), fill(section.pay, vars),
      `${fill(section.cta, vars)}: ${pageUrl}`, fill(section.closing, vars));
  } else if (kind === 'not_charged') {
    // Why the order closed without going out: the order says (the owner's refund of a closed ad, the 30-day wait).
    section = order?.notChargedReason === 'posting_closed' ? pl.notCharged.postingClosed
      : order?.notChargedReason === 'candidate_requirements_expired' ? pl.notCharged.expired
        : pl.notCharged;
    htmlParts.push(paragraph(fillHtml(section.lead, vars)), job.html);
    textParts.push(fill(section.lead, vars), job.text);
  } else if (kind === 'submitted' && whatsappUrl) {
    // With the page linked, the candidate sends the CV they choose among their documents there (owner
    // decision 2026-10-03); without it, the step names the CV they gave.
    const steps = reviewUrl ? copy.whatsappSteps.map((step, index) => (index === WHATSAPP_CV_STEP ? copy.whatsappCvStep : step)) : copy.whatsappSteps;
    htmlParts.push(paragraph(fillHtml(copy.whatsappLead, vars)), job.html);
    textParts.push(fill(copy.whatsappLead, vars), job.text);
    htmlParts.push(brandSectionLabel(copy.whatsappHow), brandChecklist(steps), brandButton(whatsappUrl, copy.whatsappCta));
    textParts.push(`${copy.whatsappHow}:\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`, `${copy.whatsappCta}: ${whatsappUrl}`);
    if (reviewUrl) {
      htmlParts.push(paragraph(esc(copy.whatsappDocuments)), brandButton(reviewUrl, copy.documentsCta));
      textParts.push(`${copy.whatsappDocuments}\n${copy.documentsCta}: ${reviewUrl}`);
    }
    if (payLater) payLaterBlock();
    htmlParts.push(paragraph(esc(copy.whatsappNext)), brandFinePrint(esc(copy.noGuarantee)));
    textParts.push(copy.whatsappNext, copy.noGuarantee);
  } else if (kind === 'submitted') {
    htmlParts.push(paragraph(fillHtml(copy.submittedLead, vars)), job.html);
    textParts.push(fill(copy.submittedLead, vars), job.text);
    if (payLater) payLaterBlock();
    // The page where the documents prepared and sent stay (automated orders).
    if (reviewUrl) {
      htmlParts.push(paragraph(esc(copy.submittedDocuments)), brandButton(reviewUrl, copy.documentsCta));
      textParts.push(`${copy.submittedDocuments}\n${copy.documentsCta}: ${reviewUrl}`);
      // The people to contact are searched after this e-mail leaves: it only says where they will appear.
      if (contacts) {
        htmlParts.push(paragraph(esc(copy.submittedContacts)));
        textParts.push(copy.submittedContacts);
      }
    }
    if (afterSendOffer && order?.submissionStatus === 'submitted' && order?.submissionChannel !== 'whatsapp') {
      const serviceUrl = buildAuthenticatedConciergeLandingUrl(locale, autologin);
      const line = fill(copy.afterSendOffer, {
        ...vars,
        servicePrice: applicationConciergePrice(locale),
        serviceDays: APPLICATION_CONCIERGE_DURATION_DAYS,
        servicePositions: APPLICATION_CONCIERGE_MAX_POSITIONS,
      });
      htmlParts.push(brandInfoCard(copy.afterSendOfferTitle, `${paragraph(esc(line))}${brandButton(serviceUrl, copy.afterSendOfferCta)}`));
      textParts.push(`${line}\n${copy.afterSendOfferCta}: ${serviceUrl}`);
    }
    // With an active alias the employer writes to it and the inbound handler
    // forwards each message (assistedApplicationInbound.js): say so, so the
    // candidate does not ask Valerie how the answer will reach them. The phone
    // is named only when the order holds it (it may come from the CV instead).
    const next = order?.candidateAlias?.active && order?.candidateAlias?.address
      ? [...(clean(order?.applicantPhone, 80) ? [copy.submittedContactPhone] : []), copy.submittedContactAlias, copy.submittedNextAlias]
      : [copy.submittedNext];
    htmlParts.push(...next.map((line) => paragraph(esc(line))), brandFinePrint(esc(copy.noGuarantee)));
    textParts.push(...next, copy.noGuarantee);
  } else {
    throw new Error(`unknown_assisted_application_email:${kind}`);
  }

  if (payLater && !['intro', 'recovery', 'reminder', 'cv_unreadable'].includes(kind) && !DUNNING_COPY_KEYS[kind]) {
    htmlParts.push(brandButton(pageUrl, copy.uploadCta));
    textParts.push(`${copy.uploadCta}: ${pageUrl}`);
  }

  const subjectTemplate = section ? section.subject : {
    intro: copy.introSubject,
    recovery: copy.recoverySubject,
    reminder: copy.reminderSubject,
    received: copy.receivedSubject,
    submitted: whatsappUrl ? copy.whatsappSubject : copy.submittedSubject,
    withdrawn: copy.withdrawnSubject,
  }[kind];
  const heroTitle = section ? section.hero
    : payLater && (kind === 'intro' || kind === 'recovery') ? pl.intro.hero
      : whatsappUrl ? copy.hero.whatsapp : copy.hero[kind];
  const preheader = section ? section.preheader
    : payLater && (kind === 'intro' || kind === 'recovery') ? pl.intro.preheader
      : payLater && kind === 'withdrawn' ? pl.withdrawn.preheader
        : whatsappUrl ? copy.preheader.whatsapp : copy.preheader[kind];

  htmlParts.push(foot.html);
  textParts.push(foot.text);
  return {
    subject: clean(fill(subjectTemplate, vars), 180),
    html: renderBrandedEmail({
      locale,
      preheader: fill(preheader, vars),
      badge: copy.badge,
      heroTitle: fill(heroTitle, vars),
      heroSubtitle: `${vars.job} — ${vars.company}`,
      bodyHtml: htmlParts.join(''),
      footerLines: foot.footerLines,
    }),
    text: textParts.join('\n\n'),
    locale,
    ...(kind === 'submitted' ? { chargeShown } : {}),
  };
}

/**
 * Build one operational email for every pending assisted application of one
 * user. The links return to the order page, where the server can re-check the
 * provider before opening a checkout; the email never embeds a provider URL.
 * @param {Array<object>} orders
 * @param {{nowMs?:number, reminderStage?:1|2, orderPageUrlFor?:(order:object, orderId:string, locale:string)=>string}} [options]
 */
export function buildPendingPaymentDigestEmail(orders, {
  nowMs = Date.now(),
  reminderStage = 1,
  orderPageUrlFor = buildOrderPageUrl,
  autologin = null,
} = {}) {
  const list = (Array.isArray(orders) ? orders : [])
    .filter((order) => order && (order.orderId || order.id))
    .map((order) => ({ ...order, orderId: String(order.orderId || order.id) }));
  if (list.length === 0) throw new Error('pending_payment_digest_without_orders');

  const primary = [...list].sort((left, right) => (
    (timestampMillis(right.createdAt) || 0) - (timestampMillis(left.createdAt) || 0)
  ))[0];
  const locale = resolveOrderLocale(primary);
  const copy = PAYMENT_RECOVERY_COPY[locale] || PAYMENT_RECOVERY_COPY.it;
  const baseCopy = COPY[locale] || COPY.it;
  const multiple = list.length > 1;
  const primaryVars = orderVars(primary, primary.orderId, locale, nowMs);
  const firstName = clean(primary?.applicantName, 80).split(' ')[0] || '';
  const greeting = baseCopy.greeting(firstName);
  const leadTemplate = reminderStage >= 2
    ? (multiple ? copy.followupMultiple : copy.followupSingle)
    : (multiple ? copy.leadMultiple : copy.leadSingle);
  const lead = fill(leadTemplate, { ...primaryVars, count: String(list.length) });
  const htmlParts = [paragraph(esc(greeting)), paragraph(fillHtml(leadTemplate, { ...primaryVars, count: String(list.length) }))];
  const textParts = [greeting, lead];

  for (const order of list) {
    const vars = orderVars(order, order.orderId, locale, nowMs);
    const job = jobBlock(order, baseCopy, vars, autologin);
    const pageUrl = orderPageUrlFor(order, order.orderId, locale);
    const paymentLabel = fill(copy.paymentLabel, vars);
    htmlParts.push(
      brandSectionLabel(copy.orderLabel),
      job.html,
      paragraph(`<strong>${esc(paymentLabel)}</strong>`),
      ...(order.paymentRecoverySessionRefreshed ? [brandFinePrint(esc(copy.sessionRefreshed))] : []),
      brandButton(pageUrl, copy.cta),
    );
    textParts.push(
      `${copy.orderLabel}: ${vars.job}\n${vars.company}`,
      paymentLabel,
      ...(order.paymentRecoverySessionRefreshed ? [copy.sessionRefreshed] : []),
      `${copy.cta}: ${pageUrl}`,
    );
  }

  htmlParts.push(
    brandCallout(esc(copy.alreadyPaid)),
    paragraph(esc(copy.noLonger)),
    brandSignature(baseCopy.signature, baseCopy.signatureRole),
  );
  textParts.push(copy.alreadyPaid, copy.noLonger, baseCopy.signature);

  const orderReferences = list.map((order) => order.orderId).join(', ');
  const footerLines = [
    `${baseCopy.orderRef}: ${orderReferences}`,
    baseCopy.privacy,
  ];
  textParts.push(`--\nFrontaliere Ticino · ${SITE_ORIGIN}/\n${footerLines.join('\n')}`);

  const heroTitle = reminderStage >= 2
    ? (multiple ? copy.followupHeroMultiple : copy.followupHeroSingle)
    : (multiple ? copy.heroMultiple : copy.heroSingle);
  const subject = multiple
    ? copy.multipleSubject
    : fill(copy.singleSubject, primaryVars);
  return {
    subject: clean(subject, 180),
    html: renderBrandedEmail({
      locale,
      preheader: multiple ? copy.preheaderMultiple : copy.preheaderSingle,
      badge: baseCopy.badge,
      heroTitle,
      heroSubtitle: multiple ? `${list.length} ${copy.orderLabelPlural}` : `${primaryVars.job} — ${primaryVars.company}`,
      bodyHtml: htmlParts.join(''),
      footerLines,
    }),
    text: textParts.join('\n\n'),
    locale,
  };
}

// ── Owner copy (Italian, operational) ─────────────────────────────────────

/**
 * @param {'new_order'|'materials_uploaded'} kind
 */
export function buildOwnerEmail(kind, order, orderId, { nowMs = Date.now(), customerKey = null } = {}) {
  const locale = resolveOrderLocale(order);
  const vars = orderVars(order, orderId, locale, nowMs);
  const customerEmail = customerEmailFor(order);
  const customerSubject = customerKey === 'recovery'
    ? fill(COPY[locale].recoverySubject, vars)
    : fill(COPY[locale].introSubject, vars);
  const mailto = customerEmail
    ? `mailto:${encodeURIComponent(customerEmail)}?subject=${encodeURIComponent(`Re: ${customerSubject}`)}`
    : '';
  const jobUrl = safeHttpsUrl(order?.jobUrl);
  const paidAt = timestampMillis(order?.paidAt);
  // «Paga dopo»: nothing was paid, the owner must not read «pagata» (the amount is the one the candidate accepted).
  const payLater = isPayLater(order);
  const rows = [
    ['Annuncio', `${vars.job} — ${vars.company}`],
    ['Link annuncio', jobUrl || '—'],
    ['Cliente', customerEmail || 'email non disponibile'],
    ['Nome', clean(order?.applicantName, 120) || '—'],
    ['Telefono', clean(order?.applicantPhone, 60) || '—'],
    ['Lingua cliente', locale],
    payLater
      ? ['Pagamento', `Carta registrata: ${vars.price} una sola volta, dopo l’invio. Non è stato addebitato nulla.`]
      : ['Pagato', `${vars.price}${paidAt ? ` il ${new Date(paidAt).toISOString().replace('T', ' ').slice(0, 16)} UTC` : ''}`],
    ['CV caricato sul sito', order?.cvStorageKey ? 'sì (scaricalo dalla coda admin)' : 'no'],
    ['Ordine', String(orderId)],
  ];
  const subject = kind === 'materials_uploaded'
    ? `CV caricato — ${vars.job} (${vars.company})`
    : payLater
      ? `Nuova candidatura assistita, carta registrata — ${vars.job} (${vars.company})`
      : `Nuova candidatura assistita pagata — ${vars.job} (${vars.company})`;
  const lead = kind === 'materials_uploaded'
    ? 'Il cliente ha caricato CV e dati dalla pagina dell’ordine. La candidatura è in coda come «Pronta per invio».'
    : payLater
      ? 'Carta registrata, nessun addebito: la candidatura si paga una volta sola, dopo l’invio. Al cliente è partita (o sta partendo) l’email da valerie@ con la checklist dei documenti: le sue risposte arrivano nella tua inbox.'
      : 'Pagamento confermato da Stripe. Al cliente è partita (o sta partendo) l’email da valerie@ con la checklist dei documenti: le sue risposte arrivano nella tua inbox.';
  const todo = kind === 'materials_uploaded'
    ? 'Da fare: scarica il CV dalla coda admin, invia la candidatura e segna «Inviata» (parte in automatico l’email di conferma al cliente).'
    : 'Da fare: quando ricevi i documenti via email, segna «Materiali ricevuti» nella coda admin (ferma il promemoria automatico a 48 h); dopo l’invio segna «Inviata» (parte l’email di conferma al cliente).';

  const htmlRows = rows.map(([label, value]) => (
    `<tr><td style="padding:7px 14px 7px 0;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:13px;vertical-align:top;white-space:nowrap">${esc(label)}</td>`
    + `<td style="padding:7px 0;border-bottom:1px solid #e2e8f0;font-size:14px;color:#1e293b">${label === 'Link annuncio' && jobUrl ? brandLink(jobUrl, jobUrl) : esc(value)}</td></tr>`
  )).join('');
  const html = renderBrandedEmail({
    locale: 'it',
    preheader: lead,
    badge: 'Candidatura assistita · interno',
    heroTitle: kind === 'materials_uploaded' ? 'CV caricato dal cliente' : payLater ? 'Nuova candidatura, carta registrata' : 'Nuova candidatura pagata',
    heroSubtitle: `${vars.job} — ${vars.company}`,
    bodyHtml: paragraph(esc(lead))
      + `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;margin:0 0 20px">${htmlRows}</table>`
      + (mailto ? brandButton(mailto, 'Rispondi al cliente') : '')
      + paragraph(brandLink(ADMIN_QUEUE_URL, 'Apri la coda «Candidature» nel pannello admin'))
      + brandCallout(esc(todo)),
    footerLines: ['Email interna per valerie@frontaliereticino.ch'],
  });
  const text = [
    lead,
    rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
    mailto ? `Rispondi al cliente: ${customerEmail}` : '',
    `Coda admin: ${ADMIN_QUEUE_URL} (sezione «Candidature»)`,
    todo,
  ].filter(Boolean).join('\n\n');
  return { subject: clean(subject, 180), html, text };
}

// ── Sending with an idempotent claim ──────────────────────────────────────

function orderRefFor(db, orderId) {
  return db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
}

async function claimNotification(db, orderRef, key, nowMs, { force = false, eligible = null, ambiguousStaleSend = false, audience = null } = {}) {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) return { ok: false, reason: 'order_not_found' };
    const order = snapshot.data() || {};
    if (eligible && !(await eligible(order, transaction))) return { ok: false, reason: 'ineligible' };
    const current = order.notifications?.[key] || null;
    // A correction can only be reclaimed after a definitive failure.
    const previousCorrection = current?.misdelivered;
    if (previousCorrection && (!eligible || !correctionNeedsRetry(current, nowMs)
      || order.paymentStatus === 'paid' || order.submissionStatus === 'withdrawn')) {
      return { ok: false, reason: 'correction_already_claimed', order };
    }
    const misdelivered = previousCorrection
      ? { ...previousCorrection, attempts: (previousCorrection.attempts ?? 1) + 1 }
      : eligible && wasSentToOwner(order, key, audience)
        ? { to: 'owner', at: current.sentAt ?? current.providerAcceptedAt ?? null, resentAt: null, attempts: 1 }
        : null;
    if (!misdelivered && hasTerminalDeliveryEvidence(current?.deliveryStatus)) {
      if (current.status !== 'sent' || current.providerStatus !== 'accepted') {
        transaction.set(orderRef, {
          notifications: {
            [key]: { status: 'sent', providerStatus: 'accepted' },
          },
        }, { merge: true });
      }
      return { ok: false, reason: `already_${current.deliveryStatus}`, order };
    }
    if (!misdelivered && (current?.status === 'sent' || current?.status === 'ambiguous')) {
      return { ok: false, reason: `already_${current.status}`, order };
    }
    const claimedAt = timestampMillis(current?.claimedAt);
    const staleSendingClaim = current?.status === 'sending'
      && (!claimedAt || nowMs - claimedAt >= CLAIM_TTL_MS);
    if (ambiguousStaleSend && staleSendingClaim) {
      transaction.set(orderRef, {
        notifications: {
          [key]: {
            status: 'ambiguous',
            providerStatus: current.providerStatus === 'accepted' ? 'accepted' : 'unknown',
            deliveryStatus: current.deliveryStatus || 'unknown',
            ambiguousAt: new Date(nowMs),
          },
        },
      }, { merge: true });
      return { ok: false, reason: 'stale_send_outcome_unknown', order };
    }
    if (!force && current?.status === 'sending' && claimedAt && nowMs - claimedAt < CLAIM_TTL_MS) {
      return { ok: false, reason: 'in_flight', order };
    }
    transaction.set(orderRef, {
      notifications: {
        [key]: {
          status: 'sending',
          claimedAt: new Date(nowMs),
          attempts: Number(current?.attempts || 0) + 1,
          ...(misdelivered ? {
            misdelivered,
            deliveryStatus: 'unknown',
            providerStatus: 'unknown',
            providerAcceptedAt: null,
            provider: null,
            messageId: null,
            sentAt: null,
          } : {}),
        },
      },
    }, { merge: true });
    return { ok: true, order, misdelivered };
  });
}

async function markNotification(db, orderRef, key, fields) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(orderRef);
    if (!snapshot.exists) return;
    const current = snapshot.data()?.notifications?.[key] || {};
    const terminalDelivery = hasTerminalDeliveryEvidence(current.deliveryStatus);
    transaction.set(orderRef, {
      notifications: {
        [key]: {
          ...fields,
          ...(terminalDelivery ? {
            status: 'sent',
            providerStatus: 'accepted',
            deliveryStatus: current.deliveryStatus,
          } : {}),
        },
      },
    }, { merge: true });
  });
}

async function ensureEmailProviders() {
  await bridgeEmailCascadeCredentialsToEnv();
  return PROVIDERS.some((provider) => isProviderConfigured(provider.id));
}

/**
 * Send one keyed message for one order, at most once.
 *
 * @param {object} args
 * @param {FirebaseFirestore.Firestore} args.db
 * @param {string} args.orderId
 * @param {string} args.key  one of NOTIFICATION_KEYS
 * @param {(order: object, options?: {autologin?: object|null}) => {subject:string, html:string, text:string}|Promise<{subject:string, html:string, text:string}>} args.build
 * @param {string} [args.recipientOverride] send to this address instead (test mode:
 *   nothing is recorded on the order, so the real send stays possible)
 * @param {object|((order: object, message: object) => object)} [args.meta] extra fields recorded next to the send
 *   (e.g. variant); a function reads the order and the message it just built (the «inviata» e-mail records whether it carried the receipt)
 * @param {'customer'|'owner'|null} [args.audience] explicit recipient for keys
 *   outside NOTIFICATION_KEYS (the automated flow's per-round messages)
 * @param {number} [args.nowMs]
 * @param {FirebaseFirestore.DocumentReference} [args.recordRef] parent-service ledger; disables order-specific tracking
 * @param {{kind:'application-concierge', id:string}} [args.trackingTarget] alternate event ledger for a parent service
 * @param {(order:object, transaction:object)=>Promise<boolean>|boolean} [args.eligible] rechecks lifecycle eligibility inside the claim transaction
 */
export async function sendOrderNotification({ db, orderId, key, build, recipientOverride = '', meta = {}, audience = null, nowMs = Date.now(), recordRef = null, trackingTarget = null, eligible = null, ambiguousStaleSend = Boolean(recordRef) }) {
  const orderRef = recordRef || orderRefFor(db, orderId);
  const testMode = Boolean(recipientOverride);

  let order;
  let misdelivered;
  if (testMode) {
    const snapshot = await orderRef.get();
    if (!snapshot.exists) return { ok: false, key, reason: 'order_not_found' };
    order = snapshot.data() || {};
  } else {
    const claim = await claimNotification(db, orderRef, key, nowMs, {
      eligible,
      audience,
      ambiguousStaleSend,
    });
    if (!claim.ok) return { ok: false, key, skipped: true, reason: claim.reason };
    ({ order, misdelivered } = claim);
  }

  const isCustomer = isCustomerAudience(key, audience);
  const payLaterCustomer = isCustomer && !testMode && !recordRef && isPayLater(order);
  // D3: send the payment link to the account whose UID owns the order.
  const accountEmail = payLaterCustomer ? await orderAccountEmail(order) : '';
  const customerEmail = customerEmailFor(order);
  const to = testMode
    ? recipientOverride
    : (isCustomer ? accountEmail || customerEmail : ASSISTED_APPLICATION_OWNER_EMAIL);
  if (!to) {
    if (!testMode) {
      await markNotification(db, orderRef, key, {
        status: 'failed', providerStatus: 'failed', deliveryStatus: 'unknown',
        lastError: 'no_recipient', failedAt: new Date(nowMs),
      });
    }
    return { ok: false, key, reason: 'no_recipient' };
  }

  if (!(await ensureEmailProviders())) {
    if (!testMode) {
      await markNotification(db, orderRef, key, {
        status: 'failed', providerStatus: 'failed', deliveryStatus: 'unknown',
        lastError: 'no_email_provider_configured', failedAt: new Date(nowMs),
      });
    }
    return { ok: false, key, reason: 'no_email_provider_configured' };
  }

  const autologin = isCustomer && !testMode && (!payLaterCustomer || accountEmail)
    ? await resolveCustomerAutologin(to) : null;
  const autologinAudit = payLaterCustomer
    ? { autologinEvent: autologin ? null : 'autologin_unavailable' }
    : {};
  const message = await build(order, { autologin });
  const payload = {
    from: isCustomer ? ASSISTED_APPLICATION_SENDER : INTERNAL_SENDER,
    to: [to],
    subject: testMode ? `[TEST] ${message.subject}` : message.subject,
    html: message.html,
    text: message.text,
    ...(message.headers ? { headers: message.headers } : {}),
    // Candidate e-mails and parent-service receipts report provider events to
    // their own ledger (assistedApplicationEmailEvents.js); test copies do not.
    ...(trackingTarget?.kind === 'application-concierge' && !testMode
      ? conciergeEmailTracking(trackingTarget.id, key)
      : isCustomer && !testMode && !recordRef ? assistedEmailTracking(orderId, key) : { tracking: false }),
    // Never in test mode: a "Reply" on a [TEST] copy would reach the real
    // customer as soon as the cascade falls back to Resend (the provider
    // that honours replyTo).
    ...(isCustomer || testMode || !customerEmail ? {} : { replyTo: customerEmail }),
  };

  const { failed, ambiguous, sent } = await sendEmailCascade(
    [{ payload, recipient: { email: to }, meta: { orderId: String(orderId), key } }],
    // Maileroo reports opens and clicks only through this reference record.
    { delayMs: 0, onSent: makeMailerooRefOnSent(async () => db, { isJobAlert: false }) },
  );

  if (testMode) {
    return failed.length > 0
      ? { ok: false, key, reason: `send_failed:${failed[0].error || 'unknown'}` }
      : { ok: true, key, test: true, to, provider: sent[0]?.provider || null };
  }

  if (failed.length > 0) {
    const status = failed[0].ambiguousDelivery ? 'ambiguous' : 'failed';
    await markNotification(db, orderRef, key, {
      status,
      providerStatus: failed[0].ambiguousDelivery ? 'unknown' : 'failed',
      deliveryStatus: 'unknown',
      lastError: String(failed[0].error || 'unknown').slice(0, 300),
      failedAt: new Date(nowMs),
      ...autologinAudit,
    });
    return { ok: false, key, reason: `send_${status}:${failed[0].error || 'unknown'}` };
  }

  const outcome = sent[0] || {};
  await markNotification(db, orderRef, key, {
    status: ambiguous.length > 0 ? 'ambiguous' : 'sent',
    // A successful provider response proves acceptance by that provider, not
    // delivery to the recipient. Delivery remains unknown until a webhook.
    providerStatus: 'accepted',
    providerAcceptedAt: new Date(nowMs),
    deliveryStatus: 'unknown',
    sentAt: FieldValue.serverTimestamp(),
    provider: outcome.provider || null,
    messageId: outcome.messageId || null,
    to,
    ...autologinAudit,
    ...(misdelivered && ambiguous.length === 0 ? { misdelivered: { ...misdelivered, resentAt: new Date(nowMs) } } : {}),
    ...(typeof meta === 'function' ? meta(order, message) : meta),
  });
  return { ok: true, key, to, provider: outcome.provider || null, providerStatus: 'accepted', deliveryStatus: 'unknown' };
}

/** Stable campaign id for one user's order-set and reminder stage. */
export function paymentRecoveryDigestId(userId, orderIds, reminderStage) {
  const fingerprint = [...new Set((Array.isArray(orderIds) ? orderIds : []).map(String))].sort().join('|');
  const hash = createHash('sha256')
    .update(`${String(userId || '')}|${fingerprint}|${Number(reminderStage) || 1}`)
    .digest('hex')
    // Keep `aa--{orderId}--{key}` within the 64-character provider-tag
    // contract even with the longer recovery notification key.
    .slice(0, 24);
  return `digest-${hash}`;
}

/** Send the already-claimed grouped payment-recovery message. */
export async function sendPendingPaymentDigest({
  db,
  orders,
  to,
  userId,
  digestId,
  reminderStage = 1,
  nowMs = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const recipient = String(to || '').trim().toLowerCase();
  if (!recipient) return { ok: false, reason: 'no_recipient' };
  if (!(await ensureEmailProviders())) return { ok: false, reason: 'no_email_provider_configured' };
  const orderIds = (Array.isArray(orders) ? orders : []).map((order) => String(order?.orderId || '')).filter(Boolean);
  if (!digestId || orderIds.length === 0) return { ok: false, reason: 'invalid_digest' };

  const key = NOTIFICATION_KEYS.customerPaymentRecovery;
  const autologin = await resolveCustomerAutologin(recipient);
  const enrichedOrders = await enrichAssistedApplicationOrders(orders, { fetchImpl });
  const message = buildPendingPaymentDigestEmail(enrichedOrders, {
    nowMs,
    reminderStage,
    orderPageUrlFor: (order, orderId, locale) => buildAuthenticatedOrderPageUrl(order, orderId, locale, autologin),
    autologin,
  });
  const digestRef = db.collection(ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION).doc(String(digestId));
  await digestRef.set({
    kind: 'payment_recovery_digest',
    userId: String(userId || ''),
    email: recipient,
    orderIds,
    reminderStage,
    updatedAt: new Date(nowMs),
  }, { merge: true });

  const payload = {
    from: ASSISTED_APPLICATION_SENDER,
    to: [recipient],
    subject: message.subject,
    html: message.html,
    text: message.text,
    ...assistedEmailTracking(digestId, key),
  };
  const { failed, ambiguous, sent } = await sendEmailCascade(
    [{ payload, recipient: { email: recipient }, meta: { orderId: digestId, key } }],
    { delayMs: 0, onSent: makeMailerooRefOnSent(async () => db, { isJobAlert: false }) },
  );
  if (failed.length > 0) {
    return {
      ok: false,
      ambiguous: Boolean(failed[0].ambiguousDelivery),
      reason: `send_failed:${failed[0].error || 'unknown'}`,
    };
  }
  return {
    ok: true,
    ambiguous: ambiguous.length > 0,
    provider: sent[0]?.provider || null,
    messageId: sent[0]?.messageId || null,
    to: recipient,
  };
}

// ── Lifecycle wiring ─────────────────────────────────────────────────────

/** Never delivered, failed, or claimed by a process that died mid-send. */
export function notificationNeedsRetry(entry, nowMs = Date.now()) {
  if (hasTerminalDeliveryEvidence(entry?.deliveryStatus)) return false;
  if (entry?.misdelivered) return correctionNeedsRetry(entry, nowMs);
  if (!entry || entry.status === 'failed') return true;
  return entry.status === 'sending' && nowMs - (timestampMillis(entry.claimedAt) || 0) >= CLAIM_TTL_MS;
}

/** «Paid» here means the order can be worked on: charged, or card registered for an `on_submission` order. */
export function isPaid(order) {
  return isAssistedApplicationOrderActive(order);
}

// ── «Paga dopo»: messages about the single charge ────────────────────────────────────────────
//
// Each one is due for a STATE of the order (below), sent once under its own key by the order trigger (a transition
// into that state) and by the hourly sweep (the same state, for a send that failed or never ran). The state is
// checked again inside the claim, so a message never goes to someone for whom it is not true any more: «hai
// pagato» only after the charge went through, a refused charge only while it is refused, «nessun addebito» only
// for an order that closed without going out.

const DUNNING_COPY_KEYS = Object.freeze({
  charge_declined_1: 'chargeDeclined1',
  charge_declined_2: 'chargeDeclined2',
  charge_failed: 'chargeFailed',
  charge_final_notice: 'chargeFinalNotice',
});
const DUNNING_FINAL_NOTICE_MS = 2 * DAILY_DUNNING_DAY_MS;
// The hourly sweep has a full hour to pick up a still-unresolved attempt.
const DAILY_DUNNING_WAIT_MS = 60 * 60 * 1000;
const zurichDay = new Intl.DateTimeFormat('it-CH', { timeZone: 'Europe/Zurich', dateStyle: 'short' });

function dunningDue(order, key, nowMs) {
  const deadline = timestampMillis(order.submissionCharge?.dunning?.deadlineAt);
  return hasUnpaidSubmissionDecline(order) && order.submissionStatus === 'submitted'
    && deadline > nowMs && (order.notifications?.[key]?.status !== 'sent' || wasSentToOwner(order, key));
}

function dailyNoticeDue(order, key, nowMs) {
  if (order.unpaidWithdrawal || !dunningDue(order, key, nowMs)) return false;
  const charge = order.submissionCharge;
  const notice = DAILY_DUNNING_NOTICE_KEYS.indexOf(key);
  const startedAt = timestampMillis(charge.dunning.startedAt);
  const plannedAt = startedAt + DAILY_DUNNING_OFFSETS_MS[notice];
  if (!startedAt || nowMs < plannedAt || nowMs >= plannedAt + DAILY_DUNNING_DAY_MS) return false;

  const day = zurichDay.format(nowMs);
  if (DAILY_DUNNING_NOTICE_KEYS.slice(0, notice).some(otherKey => {
    const entry = order.notifications?.[otherKey];
    const claimedAt = timestampMillis(entry?.claimedAt);
    if (entry?.status === 'sending' && claimedAt && nowMs - claimedAt < CLAIM_TTL_MS) return true;
    const sentAt = timestampMillis(entry?.sentAt) ?? claimedAt;
    return ['sending', 'sent', 'ambiguous'].includes(entry?.status) && sentAt && zurichDay.format(sentAt) === day;
  })) return false;

  const declined = charge.status === 'failed' || (charge.status === 'retry_wait'
    && charge.attempt >= notice + 1 && charge.nextAttempt === charge.attempt + 1);
  return notice === 0 || declined || nowMs >= plannedAt + DAILY_DUNNING_WAIT_MS;
}

function dailyOrLegacy(spec) {
  return {
    ...spec,
    due: (order, nowMs) => order.submissionCharge?.dunning?.schedule === DAILY_DUNNING_SCHEDULE
      ? dailyNoticeDue(order, spec.key, nowMs)
      : spec.due(order, nowMs),
  };
}

function declinedEmail(attempt, key) {
  return {
    key,
    due: (order, nowMs) => dunningDue(order, key, nowMs) && order.paymentStatus === 'authorized'
      && order.submissionCharge?.status === 'retry_wait'
      && order.submissionCharge?.nextAttempt === order.submissionCharge?.attempt + 1
      && (order.submissionCharge?.dunning?.legacyAttempt === order.submissionCharge?.attempt
        ? attempt === 1 : order.submissionCharge?.attempt === attempt),
    at: (order) => timestampMillis(order.submissionCharge?.dunning?.startedAt),
  };
}

const PAY_LATER_EMAILS = Object.freeze({
  application_withdrawn_unpaid: {
    key: NOTIFICATION_KEYS.customerApplicationWithdrawnUnpaid,
    due: (order) => isPayLater(order) && order.unpaidWithdrawal?.status === 'sent',
    at: (order) => timestampMillis(order.unpaidWithdrawal?.sentAt),
  },
  charged: {
    key: NOTIFICATION_KEYS.customerCharged,
    due: (order) => isPayLater(order) && order.paymentStatus === 'paid'
      && order.submissionCharge?.status === 'succeeded' && !order.submissionCharge?.duplicate && order.unpaidWithdrawal?.status !== 'sent',
    at: (order) => timestampMillis(order.submissionCharge?.chargedAt),
  },
  charge_declined_1: dailyOrLegacy(declinedEmail(1, NOTIFICATION_KEYS.customerChargeDeclined1)),
  charge_declined_2: dailyOrLegacy(declinedEmail(2, NOTIFICATION_KEYS.customerChargeDeclined2)),
  charge_failed: {
    key: NOTIFICATION_KEYS.customerChargeFailed,
    due: (order, nowMs) => order.submissionCharge?.dunning?.schedule !== DAILY_DUNNING_SCHEDULE
      && !order.unpaidWithdrawal && dunningDue(order, NOTIFICATION_KEYS.customerChargeFailed, nowMs)
      && order.paymentStatus === 'charge_failed' && order.submissionCharge?.status === 'failed',
    at: (order) => timestampMillis(order.submissionCharge?.failedAt),
  },
  charge_final_notice: dailyOrLegacy({
    key: NOTIFICATION_KEYS.customerChargeFinalNotice,
    due: (order, nowMs) => !order.unpaidWithdrawal && dunningDue(order, NOTIFICATION_KEYS.customerChargeFinalNotice, nowMs)
      && order.paymentStatus === 'charge_failed' && order.submissionCharge?.status === 'failed'
      && timestampMillis(order.submissionCharge?.dunning?.deadlineAt) - nowMs <= DUNNING_FINAL_NOTICE_MS,
    at: (order) => timestampMillis(order.submissionCharge?.dunning?.startedAt),
  }),
  not_charged: {
    key: NOTIFICATION_KEYS.customerNotCharged,
    due: (order) => isPayLater(order) && order.paymentStatus === 'authorized' && order.submissionStatus === 'refunded',
    at: (order) => timestampMillis(order.refundedAt),
  },
});
/** The sweep looks only at charges settled this recently: an older order is the owner's, not an automatic send. */
export const PAY_LATER_EMAIL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/** The «paga dopo» kinds an order entered between `before` and `after`. */
export function payLaterEmailTransitions(before, after, nowMs = Date.now()) {
  return Object.keys(PAY_LATER_EMAILS).filter((kind) => PAY_LATER_EMAILS[kind].due(after || {}, nowMs) && !PAY_LATER_EMAILS[kind].due(before || {}, nowMs));
}

/**
 * The receipt is not sent as its own e-mail when the «inviata» e-mail already carried it, or is being sent right now
 * (then the sweep decides later, from what was recorded).
 */
function receiptAlreadyInSubmittedEmail(order, nowMs) {
  const entry = order?.notifications?.[NOTIFICATION_KEYS.customerSubmitted];
  if (entry?.chargeIncluded === true) return true;
  return entry?.status === 'sending' && nowMs - (timestampMillis(entry.claimedAt) || 0) < CLAIM_TTL_MS;
}

async function sendPayLaterEmail({ db, orderId, order, kind, nowMs }) {
  const spec = PAY_LATER_EMAILS[kind];
  return sendOrderNotification({
    db,
    orderId,
    key: spec.key,
    ambiguousStaleSend: order.submissionCharge?.dunning?.schedule === DAILY_DUNNING_SCHEDULE
      && DAILY_DUNNING_NOTICE_KEYS.includes(spec.key),
    eligible: (order) => spec.due(order, nowMs) && (kind !== 'charged' || !receiptAlreadyInSubmittedEmail(order, nowMs)),
    build: (order, { autologin } = {}) => buildCustomerEmail(kind, order, orderId, { nowMs, autologin }),
    nowMs,
  });
}

/** Whether the sending went through a channel the candidate runs (WhatsApp, post): its charge is held for the owner. */
async function chargeIsHeldBySubmittedVia(db, orderId) {
  try {
    const snapshot = await flowRefFor(db, orderId).get();
    const via = snapshot.exists ? snapshot.data()?.submittedVia : null;
    return via === 'whatsapp' || via === 'postal';
  } catch {
    return false;
  }
}

/** Send the payment-time pair: customer intro (or recovery copy) + owner notice. */
export async function sendPaidOrderNotifications(
  db,
  orderId,
  { variant = 'intro', recipientOverride = '', orderPatch = null, nowMs = Date.now(), automation } = {},
) {
  // Callers that do not say (the hourly backstop, the owner recovery script)
  // get the copy that matches the automation flag, like the trigger does.
  const automationOn = typeof automation === 'boolean' ? automation : await isAutomationEnabledFor(orderId);
  // `orderPatch` only changes what the email shows (e.g. the locale recovered
  // from Stripe for a test send); it is never written by this function.
  const view = (order) => (orderPatch ? { ...order, ...orderPatch } : order);
  const results = [];
  results.push(await sendOrderNotification({
    db,
    orderId,
    key: NOTIFICATION_KEYS.customerIntro,
    build: (order, { autologin } = {}) => buildCustomerEmail(variant, view(order), orderId, { nowMs, automation: automationOn, autologin }),
    recipientOverride,
    meta: { variant },
    nowMs,
  }));
  results.push(await sendOrderNotification({
    db,
    orderId,
    key: NOTIFICATION_KEYS.ownerNewOrder,
    build: (order) => buildOwnerEmail('new_order', view(order), orderId, { nowMs, customerKey: variant }),
    recipientOverride,
    meta: { variant },
    nowMs,
  }));
  return results;
}

/** The e-mail names «Chi contattare in azienda» only when the page will show it (switch `on`); a failed read says no. */
async function contactsPageIsOn() {
  try {
    return (await contactsMode({ env: {}, read: getRemoteConfigValue })) === 'on';
  } catch {
    return false;
  }
}

/**
 * Firestore onDocumentWritten handler for assisted_applications/{orderId}.
 * Only reacts to lifecycle transitions, so its own `notifications.*` writes
 * never re-trigger a send.
 */
export async function handleAssistedApplicationOrderWritten(
  before,
  after,
  orderId,
  { db, nowMs = Date.now(), checkCv = checkAssistedApplicationCv, contactsOn = contactsPageIsOn, automationEnabled = isAutomationEnabledFor,
    reviewSecret = getReviewTokenSecret, enrichJobCards = enrichAssistedApplicationOrders,
    afterSendFlagOn = assistedApplicationAfterSendIsEnabled, isConciergeOfferAvailable = applicationConciergeOfferAvailable } = {},
) {
  if (!after) return { ok: true, skipped: 'deleted' };
  const results = [];
  const conciergeChild = after.billingMode === 'application_concierge';

  // A new CV reference: verify the stored bytes before anyone opens the file.
  if (after.cvStorageKey && after.cvStorageKey !== before?.cvStorageKey) {
    try {
      const check = await checkCv({ orderId, key: after.cvStorageKey, db });
      results.push({ ok: true, key: 'cv_file_check', verdict: check?.verdict || null });
    } catch (error) {
      results.push({ ok: false, key: 'cv_file_check', reason: error instanceof Error ? error.message : String(error) });
    }
  }

  // Concierge children inherit payment and candidate data from the parent
  // service. They must not receive the legacy €1.99 payment/materials emails,
  // but they still need the same confirmation when their application is sent.
  if (!conciergeChild && after.unpaidWithdrawal?.status !== 'sent' && isPaid(after) && !isPaid(before)) {
    results.push(...await sendPaidOrderNotifications(db, orderId, { nowMs, automation: await automationEnabled(orderId) }));
  }

  // The automation stopped on a CV it cannot read: the file stays, the candidate is asked for another version
  // (a concierge CV is read before its applications start: applicationConciergeEligibility.js).
  if (!conciergeChild && after.automationNeedsCv === true && before?.automationNeedsCv !== true) {
    const key = [NOTIFICATION_KEYS.customerCvUnreadable1, NOTIFICATION_KEYS.customerCvUnreadable2, NOTIFICATION_KEYS.customerCvUnreadable3]
      .find((candidate) => !after.notifications?.[candidate]);
    if (key) {
      results.push(await sendOrderNotification({
        db,
        orderId,
        key,
        eligible: (order) => order.automationNeedsCv === true,
        build: (order, { autologin } = {}) => buildCustomerEmail('cv_unreadable', order, orderId, { nowMs, autologin }),
        nowMs,
      }));
    }
  }

  const fromStatus = before?.submissionStatus || null;
  const toStatus = after.submissionStatus || null;
  if (isPaid(after) && fromStatus !== toStatus) {
    if (!conciergeChild && toStatus === 'ready_for_manual_submission' && fromStatus === 'awaiting_upload') {
      const receivedAutomation = await automationEnabled(orderId);
      results.push(await sendOrderNotification({
        db,
        orderId,
        key: NOTIFICATION_KEYS.customerMaterialsReceived,
        build: (order, { autologin } = {}) => buildCustomerEmail('received', order, orderId, { nowMs, automation: receivedAutomation, autologin }),
        nowMs,
      }));
      results.push(await sendOrderNotification({
        db,
        orderId,
        key: NOTIFICATION_KEYS.ownerMaterialsUploaded,
        build: (order) => buildOwnerEmail('materials_uploaded', order, orderId, { nowMs }),
        nowMs,
      }));
    }
    if (toStatus === 'submitted') {
      // The page with the documents prepared and sent; no button when it cannot be minted.
      const reviewUrl = await submittedReviewUrl({ db, orderId, order: after, nowMs, getSecret: reviewSecret });
      const withContacts = await contactsOn();
      const chargeHeld = isPayLater(after) ? await chargeIsHeldBySubmittedVia(db, orderId) : false;
      const offerFlagOn = await afterSendFlagOn();
      const afterSendOffer = Boolean(offerFlagOn && after.submissionChannel !== 'whatsapp'
        && await isConciergeOfferAvailable({ db, order: after, nowMs }));
      results.push(await sendOrderNotification({
        db,
        orderId,
        key: NOTIFICATION_KEYS.customerSubmitted,
        build: async (order, { autologin } = {}) => {
          const [cardOrder] = await enrichJobCards([order]);
          return buildCustomerEmail('submitted', cardOrder, orderId, {
            nowMs, reviewUrl, autologin, chargeHeld, contacts: withContacts, afterSendOffer,
          });
        },
        // Recorded with the send: the receipt e-mail (customer_charged) is not sent when this one carried it.
        meta: (order, message) => (message?.chargeShown ? { chargeIncluded: true } : {}),
        nowMs,
      }));
    }
    // Automated closures send their own cause-specific emails.
    const requestedAt = after.candidateWithdrawalRequestedAt;
    if (toStatus === 'withdrawn' && requestedAt > 0 && requestedAt === after.withdrawnAt) {
      results.push(await sendOrderNotification({
        db,
        orderId,
        key: NOTIFICATION_KEYS.customerWithdrawn,
        eligible: (order) => isPaid(order) && order.submissionStatus === 'withdrawn'
          && order.candidateWithdrawalRequestedAt === requestedAt && order.withdrawnAt === requestedAt,
        build: (order, { autologin } = {}) => buildCustomerEmail('withdrawn', order, orderId, { nowMs, autologin }),
        nowMs,
      }));
    }
  }

  // «Paga dopo»: the charge went through, was refused, or the order closed without going out.
  for (const kind of payLaterEmailTransitions(before, after, nowMs)) {
    if (!conciergeChild || kind === 'application_withdrawn_unpaid') {
      results.push(await sendPayLaterEmail({ db, orderId, order: after, kind, nowMs }));
    }
  }

  if (results.length === 0) return { ok: true, skipped: 'no_transition' };
  const errors = results.filter((result) => !result.ok && !result.skipped);
  return errors.length > 0
    ? { ok: false, error: errors.map((result) => `${result.key}:${result.reason}`).join(',') , results }
    : { ok: true, results };
}

/**
 * Hourly backstop: re-send a payment intro that the trigger missed (provider
 * outage, cold-start crash) and send the single 48 h materials reminder.
 * Both are bounded in time, so orders that predate this concierge (paid
 * before it shipped) are never contacted automatically — they go through the
 * owner-run recovery script instead.
 */
export async function runAssistedApplicationNotificationSweep({ db, nowMs = Date.now() } = {}) {
  const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION)
    .where('paymentStatus', 'in', [...ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES])
    .get();
  const summary = { intros: 0, reminders: 0, failed: 0, skipped: 0 };

  for (const doc of snapshot.docs || []) {
    const order = doc.data() || {};
    if (!isAssistedApplicationOrderActive(order)) continue;
    if (order.billingMode === 'application_concierge') {
      summary.skipped += 1;
      continue;
    }
    const notifications = order.notifications || {};
    // «Paga dopo»: the charge e-mails the trigger missed (a failed send, a crash), for a charge settled recently.
    for (const kind of Object.keys(PAY_LATER_EMAILS)) {
      const spec = PAY_LATER_EMAILS[kind];
      if (!spec.due(order, nowMs)) continue;
      // An order without the time of the event is not guessed at (nor an old one): the owner looks at it.
      const settledAt = spec.at(order);
      if (!settledAt || nowMs - settledAt > PAY_LATER_EMAIL_WINDOW_MS) continue;
      if (!notificationNeedsRetry(notifications[spec.key], nowMs) && !wasSentToOwner(order, spec.key)) continue;
      const result = await sendPayLaterEmail({ db, orderId: doc.id, order, kind, nowMs });
      if (result.ok) summary.payLater = (summary.payLater || 0) + 1;
      else if (!result.skipped) summary.failed += 1;
    }
    // A card-registered order has no `paidAt` yet: its clock starts when the card was registered.
    const paidAtMs = timestampMillis(order.paidAt) || timestampMillis(order.authorizedAt);
    const intro = notifications[NOTIFICATION_KEYS.customerIntro];

    const introMissing = notificationNeedsRetry(intro, nowMs);
    // Valerie's notice is retried on its own: a delivered customer intro must
    // not leave the owner without the order (sendPaidOrderNotifications skips
    // whichever of the two is already sent).
    const ownerMissing = notificationNeedsRetry(notifications[NOTIFICATION_KEYS.ownerNewOrder], nowMs);
    let acted = false;
    if ((introMissing || ownerMissing) && paidAtMs && nowMs - paidAtMs <= INTRO_BACKSTOP_WINDOW_MS) {
      const results = await sendPaidOrderNotifications(db, doc.id, { nowMs });
      if (results.some((result) => !result.ok && !result.skipped)) summary.failed += 1;
      else summary.intros += 1;
      acted = true;
      // An intro sent just now is not 48 h old: no reminder in this pass.
      if (introMissing) continue;
    }

    const introSentMs = intro?.status === 'sent' ? timestampMillis(intro.sentAt) : null;
    const reminder = notifications[NOTIFICATION_KEYS.customerReminder];
    const waitingForMaterials = order.submissionStatus === 'awaiting_upload' && !order.cvStorageKey;
    if (
      waitingForMaterials
      && introSentMs
      && nowMs - introSentMs >= MATERIALS_REMINDER_DELAY_MS
      && nowMs - introSentMs <= MATERIALS_REMINDER_WINDOW_MS
      && (!reminder || reminder.status === 'failed')
    ) {
      const result = await sendOrderNotification({
        db,
        orderId: doc.id,
        key: NOTIFICATION_KEYS.customerReminder,
        build: (current, { autologin } = {}) => buildCustomerEmail('reminder', current, doc.id, { nowMs, autologin }),
        nowMs,
      });
      if (result.ok) summary.reminders += 1;
      else if (result.skipped) summary.skipped += 1;
      else summary.failed += 1;
      continue;
    }
    if (!acted) summary.skipped += 1;
  }
  return summary;
}
