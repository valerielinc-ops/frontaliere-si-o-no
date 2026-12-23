import {
  CHECK_ASSISTED_APPLICATION_FIT_URL,
  CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL,
  CREATE_ASSISTED_APPLICATION_CHECKOUT_URL,
} from './functionsBase';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/functions/src/assistedApplicationConstants.js';
import { fetchWithAttemptTimeout, PAYMENT_ATTEMPT_TIMEOUT_MS, retryTransientPaymentCall } from './assistedApplicationTransientRetry';
import { isLikelyBot } from './botPatterns';
import { isCrawlerVisitorAgent } from '@/functions/src/lib/returnVisit.js';
import { withAssistedPaymentResponseShape } from './assistedApplicationResponseShape';
import type {
  AssistedApplicationCopyVariant,
  AssistedApplicationLayoutVariant,
  AssistedApplicationPriceVariant,
} from './assistedApplicationExperiment';

export interface AssistedApplicationCheckoutInput {
  proposalId?: string;
  jobId: string;
  companyId: string;
  jobUrl: string;
  companyName: string;
  jobTitle: string;
  /** Presentation metadata persisted on the order for the concierge email. */
  companyLogo?: string | null;
  companyKey?: string | null;
  location?: string | null;
  canton?: string | null;
  contract?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salarySource?: 'reported' | 'existing' | 'estimated' | null;
  salaryCurrency?: string | null;
  baseSalary?: {
    value?: {
      minValue?: number;
      maxValue?: number;
      unitText?: string;
      currency?: string;
    };
    currency?: string;
  } | null;
  postedDate?: string | null;
  firstSeenAt?: string | null;
  sector?: string | null;
  category?: string | null;
  /** Candidatura spontanea: the channel's id is the jobId; the server reads employer, address and title from the published channel. */
  applicationKind?: 'spontaneous';
  desiredRole?: string;
  desiredArea?: string;
  trigger?: 'offerwall_first_unified';
  /** `offerwall_fallback`: paid offer opened because the rewarded Offerwall could not load. */
  experimentVariant: 'control' | 'assisted_application' | 'offerwall_fallback';
  /** Copy arm shown in the paid offer; persisted for post-payment attribution. */
  copyVariant?: AssistedApplicationCopyVariant;
  /** Layout arm shown in the paid offer; persisted for post-payment attribution. */
  layoutVariant?: AssistedApplicationLayoutVariant;
  /** Price-message arm shown in the paid offer; persisted for conversion attribution. */
  priceVariant?: AssistedApplicationPriceVariant;
  successUrl: string;
  cancelUrl: string;
  requestKey?: string;
  /**
   * `auto`: the offer opened the order by itself; `explicit`: the candidate asked to pay. Not part of the
   * checkout identity: a later `explicit` request with the same key promotes the same order.
   */
  checkoutInitiation?: AssistedCheckoutInitiation;
}

export type AssistedCheckoutInitiation = 'auto' | 'explicit';

export interface AssistedApplicationCheckoutStripeResult {
  ok: true;
  paymentProvider?: 'stripe';
  url: string;
  orderId: string;
  /** What this order asks, which may be less than today's price; absent from older functions. */
  amountCents?: number;
  /** Existing paid orders return to the application flow instead of checkout. */
  resumePaidOrder?: true;
}

export interface AssistedApplicationCheckoutSumUpResult {
  ok: true;
  paymentProvider: 'sumup';
  checkoutId: string;
  orderId: string;
  /** What this order asks, which may be less than today's price; absent from older functions. */
  amountCents?: number;
  /** Present only for backwards-compatible responses from older functions. */
  url?: string;
}

export type AssistedApplicationCheckoutResult =
  | AssistedApplicationCheckoutStripeResult
  | AssistedApplicationCheckoutSumUpResult;

export interface AssistedApplicationFitGap {
  requirement?: string;
  quote?: string;
  status?: string;
}

export interface AssistedApplicationCheckoutDetails {
  gaps?: AssistedApplicationFitGap[];
  serviceId?: string;
  proposalId?: string;
  childApplicationId?: string;
}

export interface AssistedApplicationCheckoutError extends Error {
  code?: string;
  status?: number;
  details?: AssistedApplicationCheckoutDetails;
}

const SAFE_ERROR_CODE_RE = /^[a-z][a-z0-9_.:/-]{0,63}$/;

function safeErrorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  return SAFE_ERROR_CODE_RE.test(code) ? code : null;
}

function httpErrorCode(value: unknown): string | null {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? `http_${status}` : null;
}

/** Return only bounded provider/function codes or a coarse HTTP/network code. */
export function getAssistedApplicationCheckoutErrorCode(error: unknown): string {
  const candidate = safeErrorCode((error as AssistedApplicationCheckoutError | null)?.code);
  if (candidate) return candidate;
  return httpErrorCode((error as AssistedApplicationCheckoutError | null)?.status) || 'unknown';
}

function checkoutError(code: string, status?: number, details?: AssistedApplicationCheckoutDetails): AssistedApplicationCheckoutError {
  const error = new Error(code) as AssistedApplicationCheckoutError;
  error.code = code;
  if (Number.isInteger(status) && status !== undefined && status >= 100 && status <= 599) error.status = status;
  if (details && Object.keys(details).length > 0) error.details = details;
  return error;
}

function boundedCheckoutDetail(value: unknown, max: number): string | undefined {
  const text = typeof value === 'string' ? value.trim().slice(0, max) : '';
  return text || undefined;
}

function checkoutDetails(value: unknown): AssistedApplicationCheckoutDetails {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps.slice(0, 3).map((gap) => {
      const item = gap && typeof gap === 'object' ? gap as Record<string, unknown> : {};
      return {
        requirement: boundedCheckoutDetail(item.requirement, 200),
        quote: boundedCheckoutDetail(item.quote, 300),
        status: boundedCheckoutDetail(item.status, 20),
      };
    }).filter((gap) => gap.requirement || gap.quote)
    : [];
  const validId = (candidate: unknown) => {
    const value = boundedCheckoutDetail(candidate, 200);
    return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : undefined;
  };
  return {
    ...(gaps.length ? { gaps } : {}),
    ...(validId(raw.serviceId) ? { serviceId: validId(raw.serviceId) } : {}),
    ...(validId(raw.proposalId) ? { proposalId: validId(raw.proposalId) } : {}),
    ...(validId(raw.childApplicationId) ? { childApplicationId: validId(raw.childApplicationId) } : {}),
  };
}

const REQUEST_KEY_STORAGE_PREFIX = 'frontaliere_assisted_application_checkout_v2';
const LEGACY_REQUEST_KEY_STORAGE_PREFIX = 'frontaliere_assisted_application_checkout_v1';
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;
const requestKeyMemory = new Map<string, string>();

function newRequestKey(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return `assisted-${globalThis.crypto.randomUUID()}`;
  } catch {
    // Fall through for older browsers or restricted storage contexts.
  }
  return `assisted-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

function canonicalRequestIdentity(input: AssistedApplicationCheckoutInput): string {
  // Job title and redirect URLs are presentation details: locale changes and
  // returning through a different route must not fork an already-paid order.
  // The copy arm is attribution metadata for the same service, so it must not
  // fork legacy request keys when Remote Config changes or a visitor returns.
  // Keep the same immutable identity as the server-side checkout ledger.
  return JSON.stringify({
    jobId: input.jobId,
    companyId: input.companyId,
    jobUrl: input.jobUrl,
    companyName: input.companyName,
    experimentVariant: input.experimentVariant,
    // A spontaneous application is a different purchase for each desired role; an ordinary job keeps its identity.
    ...(input.applicationKind === 'spontaneous'
      ? { applicationKind: input.applicationKind, desiredRole: input.desiredRole, desiredArea: input.desiredArea || '' }
      : {}),
  });
}

function requestKeyStorageKey(input: AssistedApplicationCheckoutInput, user: { uid?: string }): string {
  const uid = encodeURIComponent(user.uid || 'anonymous');
  const identity = encodeURIComponent(canonicalRequestIdentity(input));
  return `${REQUEST_KEY_STORAGE_PREFIX}:${uid}:${identity}`;
}

function legacyRequestKeyStorageKey(input: AssistedApplicationCheckoutInput, user: { uid?: string }): string {
  const uid = encodeURIComponent(user.uid || 'anonymous');
  const jobId = encodeURIComponent(input.jobId);
  return `${LEGACY_REQUEST_KEY_STORAGE_PREFIX}:${uid}:${jobId}`;
}

function persistentRequestKey(
  input: AssistedApplicationCheckoutInput,
  user: { uid?: string },
): string {
  const storageKey = requestKeyStorageKey(input, user);
  const supplied = typeof input.requestKey === 'string' ? input.requestKey.trim() : '';
  if (REQUEST_KEY_RE.test(supplied)) {
    requestKeyMemory.set(storageKey, supplied);
    try {
      window.localStorage.setItem(storageKey, supplied);
    } catch {
      // The in-memory copy still deduplicates retries in this page.
    }
    return supplied;
  }

  const inMemory = requestKeyMemory.get(storageKey);
  if (inMemory && REQUEST_KEY_RE.test(inMemory)) return inMemory;
  try {
    const stored = window.localStorage.getItem(storageKey) || '';
    if (REQUEST_KEY_RE.test(stored)) {
      requestKeyMemory.set(storageKey, stored);
      return stored;
    }
    const legacyStored = window.localStorage.getItem(legacyRequestKeyStorageKey(input, user)) || '';
    if (REQUEST_KEY_RE.test(legacyStored)) {
      requestKeyMemory.set(storageKey, legacyStored);
      window.localStorage.setItem(storageKey, legacyStored);
      return legacyStored;
    }
  } catch {
    // Generate a key below when localStorage is unavailable.
  }

  const generated = newRequestKey();
  requestKeyMemory.set(storageKey, generated);
  try {
    window.localStorage.setItem(storageKey, generated);
  } catch {
    // The in-memory copy still deduplicates retries in this page.
  }
  return generated;
}

async function loadAssistedApplicationAuth() {
  const [{ getApp }, authModule] = await Promise.all([
    import('@/services/firebase'),
    import('firebase/auth'),
  ]);
  const auth = authModule.getAuth(await getApp());
  return { auth };
}

/**
 * The session this browser already holds, or null. It never creates one: anonymous sign-in is off in
 * Identity Platform, and a visitor without an account signs in from the offer's own button.
 */
export async function restoreAssistedApplicationSession(): Promise<any | null> {
  if (typeof window === 'undefined') return null;

  const { auth } = await loadAssistedApplicationAuth();
  if (!auth.currentUser) await auth.authStateReady?.();
  const user = auth.currentUser;
  return user && user.isAnonymous !== true ? user : null;
}

/** Restore the existing session in idle, ahead of the checkout. */
export async function preloadAssistedApplicationAuth(): Promise<void> {
  await restoreAssistedApplicationSession();
}

/**
 * Codes worth one more attempt only after an earlier attempt of this same call failed without an answer: the
 * first request may still be finishing on the server, which then answers the repeat with a conflict.
 */
const CHECKOUT_IN_FLIGHT_CODES: ReadonlySet<string> = new Set(['assisted_application_request_conflict']);

/**
 * The concierge-proposal checkout waits for the fit analysis (up to 120 s by design): it has no client
 * timeout, so it is never cut off and repeated while the first request is still working.
 */
function checkoutAttemptTimeoutMs(input: AssistedApplicationCheckoutInput): number {
  return input.proposalId ? 0 : PAYMENT_ATTEMPT_TIMEOUT_MS;
}

export async function createAssistedApplicationCheckout(
  input: AssistedApplicationCheckoutInput,
  user: { uid?: string; getIdToken: () => Promise<string> },
): Promise<AssistedApplicationCheckoutResult> {
  const token = await user.getIdToken();
  if (!token) throw checkoutError('assisted_application_auth_required');

  // One key per user and job, persisted: every attempt below is the same request for the server, which
  // answers a repeat with the same order, never with a second order or a second checkout.
  const requestKey = persistentRequestKey(input, user);
  // The price this page shows: the server charges no more than this.
  const body = JSON.stringify({ ...input, quotedPriceEurCents: ASSISTED_APPLICATION_PRICE_EUR_CENTS, requestKey });
  const timeoutMs = checkoutAttemptTimeoutMs(input);

  const attemptOnce = async (): Promise<AssistedApplicationCheckoutResult> => {
    let response: Response;
    try {
      response = await fetchWithAttemptTimeout(CREATE_ASSISTED_APPLICATION_CHECKOUT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body,
      }, timeoutMs);
    } catch (error) {
      throw checkoutError((error as { code?: string } | null)?.code === 'request_timeout' ? 'request_timeout' : 'network_error');
    }
    const data = await response.json().catch(() => ({}));
    const isSumUpWidgetResponse = data?.paymentProvider === 'sumup'
      && typeof data?.checkoutId === 'string'
      && data.checkoutId.length > 0;
    const isRedirectResponse = data?.paymentProvider !== 'sumup'
      && typeof data?.url === 'string'
      && data.url.length > 0;
    if (!response.ok || !data?.ok || !data?.orderId || (!isSumUpWidgetResponse && !isRedirectResponse)) {
      const code = safeErrorCode(data?.error) || (httpErrorCode(response.status) || 'invalid_response');
      throw withAssistedPaymentResponseShape(checkoutError(code, response.status, checkoutDetails(data)), response.status, data);
    }
    return data as AssistedApplicationCheckoutResult;
  };

  return retryTransientPaymentCall(attemptOnce, { retryAfterTransient: CHECKOUT_IN_FLIGHT_CODES });
}

export interface AssistedApplicationFitVerdict {
  status: 'compatible' | 'incompatible' | 'unverified';
  gaps: AssistedApplicationFitGap[];
}

export type AssistedApplicationFitInput = Pick<AssistedApplicationCheckoutInput, 'jobId' | 'jobUrl' | 'jobTitle' | 'companyName'> & {
  /** An existing order of the caller: the server takes the posting from it. */
  orderId?: string;
};

/**
 * The fit of the candidate's CV to the posting, asked while the paid offer is open so that the
 * checkout does not wait for it. Never throws: a failure, a rate limit or a doubt is `unverified`.
 */
export async function checkAssistedApplicationFit(
  input: AssistedApplicationFitInput,
  user: { getIdToken: () => Promise<string> },
): Promise<AssistedApplicationFitVerdict> {
  const unverified: AssistedApplicationFitVerdict = { status: 'unverified', gaps: [] };
  try {
    const token = await user.getIdToken();
    if (!token) return unverified;
    const response = await fetch(CHECK_ASSISTED_APPLICATION_FIT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.ok) return unverified;
    if (data.status !== 'compatible' && data.status !== 'incompatible') return unverified;
    return { status: data.status, gaps: checkoutDetails(data).gaps || [] };
  } catch {
    return unverified;
  }
}

/**
 * An `incompatible` verdict takes the payment form away only while no payment has started: once the
 * candidate has sent the card, the existing review after payment is the only authority.
 */
export function shouldReplacePaymentWithFitVerdict(status: AssistedApplicationFitVerdict['status'], paymentStarted: boolean): boolean {
  return status === 'incompatible' && !paymentStarted;
}

/** SumUp widget responses that show the candidate has submitted the payment (not `invalid`/`fail`/`error`). */
export function isAssistedPaymentStartedResponse(type: string): boolean {
  return type === 'sent' || type === 'auth-screen' || type === 'success';
}

export const ASSISTED_CHECKOUT_WARM_INTERVAL_MS = 10 * 60 * 1000;
const WARM_STORAGE_KEY = 'frontaliere_assisted_checkout_warm_v1';
let lastWarmAtMemory = 0;

/**
 * Wake the checkout function (a non-POST request answers 405 but starts the instance) before the
 * candidate presses "Candidati". At most once per 10 minutes per session, never for bots, and the
 * caller only calls it where the paid offer is available.
 */
export function warmAssistedApplicationCheckout(nowMs: number = Date.now()): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (isCrawlerVisitorAgent(navigator.userAgent || '') || isLikelyBot()) return false;
  let last = lastWarmAtMemory;
  try {
    last = Math.max(last, Number(window.sessionStorage.getItem(WARM_STORAGE_KEY)) || 0);
  } catch {
    // The in-memory copy still limits this page.
  }
  if (last && nowMs - last < ASSISTED_CHECKOUT_WARM_INTERVAL_MS && nowMs >= last) return false;
  lastWarmAtMemory = nowMs;
  try {
    window.sessionStorage.setItem(WARM_STORAGE_KEY, String(nowMs));
  } catch {
    // Storage may be unavailable.
  }
  // The card registration function sits behind the second option: it is woken together with the checkout,
  // else the first request to it (preflight included) pays a cold start of ~2-3 s right when the option opens.
  for (const url of [CREATE_ASSISTED_APPLICATION_CHECKOUT_URL, CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL]) {
    void fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      credentials: 'omit',
      cache: 'no-store',
      keepalive: true,
    }).catch(() => undefined);
  }
  return true;
}
