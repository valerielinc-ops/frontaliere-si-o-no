/**
 * Shared Cloud Functions base URL + endpoints used from more than one
 * client module. Extracted (AGENTS.md #6, anti-drift by construction)
 * when the sendCalculatorReport endpoint gained a second caller
 * (CalculatorPaywall + LamalSsnBreakeven).
 */
export const FUNCTIONS_BASE = 'https://europe-west6-frontaliere-ticino.cloudfunctions.net';

/** PDF report delivery endpoint (calculator paywall + LAMal/SSN breakeven tool). */
export const SEND_CALCULATOR_REPORT_URL = `${FUNCTIONS_BASE}/sendCalculatorReport`;

/** Stripe Checkout Session creation for /consulenza/ one-time session payments. */
export const CREATE_CONSULTING_CHECKOUT_URL = `${FUNCTIONS_BASE}/createConsultingCheckout`;

/** Stripe Checkout Session creation for the one-off assisted-application flow. */
export const CREATE_ASSISTED_APPLICATION_CHECKOUT_URL = `${FUNCTIONS_BASE}/createAssistedApplicationCheckout`;

/** «Paga dopo»: registers a card (0 € checkout) on an existing order; the fee is charged once the application is sent. */
export const CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL = `${FUNCTIONS_BASE}/createAssistedApplicationCardSetup`;

/** Read-only status check for the exact «Paga dopo» card-registration checkout. */
export const VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL = `${FUNCTIONS_BASE}/verifyAssistedApplicationCardSetup`;

/** «Incolla link»: reads the posting of another site a candidate pasted, before the immediate-payment checkout. */
export const PREVIEW_EXTERNAL_POSTING_URL = `${FUNCTIONS_BASE}/previewExternalPosting`;

/** CV-vs-posting fit analysis of an open paid offer; the checkout only reads its cached verdict. */
export const CHECK_ASSISTED_APPLICATION_FIT_URL = `${FUNCTIONS_BASE}/checkAssistedApplicationFit`;

/** Authenticated endpoint that re-checks and resumes an unpaid assisted application. */
export const RESUME_ASSISTED_APPLICATION_PAYMENT_URL = `${FUNCTIONS_BASE}/resumeAssistedApplicationPayment`;

/** Authenticated, candidate-safe list of paid assisted applications and their current status. */
export const MY_ASSISTED_APPLICATIONS_URL = `${FUNCTIONS_BASE}/myAssistedApplications`;

/** Stripe/SumUp Checkout for the €39.99, 30-day application concierge. */
export const CREATE_APPLICATION_CONCIERGE_CHECKOUT_URL = `${FUNCTIONS_BASE}/createApplicationConciergeCheckout`;

/** Authenticated synchronization of the user's current Meta advertising-consent decision. */
export const SYNC_APPLICATION_CONCIERGE_META_CONSENT_URL = `${FUNCTIONS_BASE}/syncApplicationConciergeMetaConsent`;

/** Candidate portal API for the application concierge parent service. */
export const APPLICATION_CONCIERGE_URL = `${FUNCTIONS_BASE}/applicationConcierge`;

/** Owner proposal queue API for the application concierge. */
export const MANAGE_APPLICATION_CONCIERGE_URL = `${FUNCTIONS_BASE}/manageApplicationConcierge`;

/** Candidate review page of the automated assisted application (signed link, no login). */
export const ASSISTED_APPLICATION_REVIEW_URL = `${FUNCTIONS_BASE}/assistedApplicationReview`;

/** Owner-authenticated endpoint for a temporary CV preview link. */
export const GET_ASSISTED_APPLICATION_CV_URL = `${FUNCTIONS_BASE}/getAssistedApplicationCvUrl`;

/** Authenticated download of the owner's own CV in the Swiss bilingual template. */
export const DOWNLOAD_BILINGUAL_CV_URL = `${FUNCTIONS_BASE}/downloadBilingualCv`;

/** Server-side, idempotent record of the explicit job-application intent click. */
export const RECORD_APPLICATION_INTENT_URL = `${FUNCTIONS_BASE}/recordApplicationIntent`;
