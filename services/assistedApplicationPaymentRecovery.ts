import { CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL, RESUME_ASSISTED_APPLICATION_PAYMENT_URL } from './functionsBase';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  ASSISTED_APPLICATION_QUOTED_PRICES_EUR_CENTS,
} from '@/functions/src/assistedApplicationConstants.js';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
  type AssistedApplicationPaymentOption,
} from './assistedApplicationPaymentOptions';
import { withAssistedPaymentResponseShape } from './assistedApplicationResponseShape';
import { readBestEffortLocalStorage, writeBestEffortLocalStorage } from './storageAvailability';

export interface AssistedApplicationPaymentRecoveryStripeResult {
  ok: true;
  status: 'open' | 'paid';
  paymentProvider?: 'stripe';
  orderId: string;
  url?: string;
  /** What this order asks (`open` only). */
  amountCents?: number;
}

export interface AssistedApplicationPaymentRecoverySumUpPendingResult {
  ok: true;
  status: 'pending';
  paymentProvider: 'sumup';
  orderId: string;
  recoveryState: 'pending';
}

export interface AssistedApplicationPaymentRecoverySumUpResult {
  ok: true;
  status: 'open' | 'paid' | 'terminal';
  paymentProvider?: 'sumup';
  orderId: string;
  checkoutId?: string;
  url?: string;
  /** What this order asks (`open` only). */
  amountCents?: number;
  /** Present only for a read-only verification of the exact checkout. */
  recoveryState?: 'retryable' | 'terminal';
  terminalStatus?: 'FAILED' | 'EXPIRED';
}

export type AssistedApplicationPaymentRecoveryResult =
  | AssistedApplicationPaymentRecoveryStripeResult
  | AssistedApplicationPaymentRecoverySumUpResult
  | AssistedApplicationPaymentRecoverySumUpPendingResult;

export interface AssistedApplicationPaymentRecoveryError extends Error {
  code?: string;
  status?: number;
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

function recoveryError(code: string, status?: number): AssistedApplicationPaymentRecoveryError {
  const error = new Error(code) as AssistedApplicationPaymentRecoveryError;
  error.code = code;
  if (Number.isInteger(status) && status !== undefined && status >= 100 && status <= 599) error.status = status;
  return error;
}

/** Return only a bounded server code or a coarse HTTP/network code. */
export function getAssistedApplicationPaymentRecoveryErrorCode(error: unknown): string {
  const candidate = safeErrorCode((error as AssistedApplicationPaymentRecoveryError | null)?.code);
  if (candidate) return candidate;
  return httpErrorCode((error as AssistedApplicationPaymentRecoveryError | null)?.status) || 'unknown';
}

/**
 * The resume endpoint validates the browser's pay-now quote, then uses the stored order amount for any checkout.
 * Keep a supported stored pay-now amount; an order without one uses today's quote for the legacy request shape.
 */
export function getAssistedApplicationPaymentRecoveryQuotedPriceEurCents(expectedAmountCents: unknown): number {
  const amount = Number(expectedAmountCents);
  return Number.isSafeInteger(amount) && ASSISTED_APPLICATION_QUOTED_PRICES_EUR_CENTS.includes(amount)
    ? amount
    : ASSISTED_APPLICATION_PRICE_EUR_CENTS;
}

export async function resumeAssistedApplicationPayment(
  orderId: string,
  user: { getIdToken: () => Promise<string> },
  options: {
    verifyPaymentStatus?: boolean;
    retryTerminalCheckout?: boolean;
    expectedCheckoutId?: string;
    quotedPriceEurCents?: number;
  } = {},
): Promise<AssistedApplicationPaymentRecoveryResult> {
  const normalizedOrderId = String(orderId || '').trim();
  if (!normalizedOrderId) throw recoveryError('order_id_missing');
  const expectedCheckoutId = String(options.expectedCheckoutId || '').trim();
  if (options.verifyPaymentStatus && (!expectedCheckoutId || expectedCheckoutId.length > 200)) {
    throw recoveryError('payment_processing');
  }
  if (options.retryTerminalCheckout && !options.verifyPaymentStatus) throw recoveryError('payment_processing');
  const token = await user?.getIdToken?.();
  if (!token) throw recoveryError('assisted_application_auth_required');

  let response: Response;
  try {
    response = await fetch(RESUME_ASSISTED_APPLICATION_PAYMENT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        orderId: normalizedOrderId,
        quotedPriceEurCents: getAssistedApplicationPaymentRecoveryQuotedPriceEurCents(options.quotedPriceEurCents),
        ...(options.verifyPaymentStatus ? { verifyPaymentStatus: true, expectedCheckoutId } : {}),
        ...(options.retryTerminalCheckout ? { retryTerminalCheckout: true } : {}),
      }),
    });
  } catch {
    throw recoveryError('network_error');
  }

  const data = await response.json().catch(() => ({}));
  const isPaid = data?.status === 'paid' && data?.ok && data?.orderId === normalizedOrderId;
  const isStripeOpen = !options.verifyPaymentStatus
    && data?.status === 'open'
    && data?.paymentProvider !== 'sumup'
    && typeof data?.url === 'string'
    && data.url.length > 0
    && data?.orderId === normalizedOrderId;
  const isSumUpOpen = data?.status === 'open'
    && data?.paymentProvider === 'sumup'
    && typeof data?.checkoutId === 'string'
    && data.checkoutId.length > 0
    && data?.orderId === normalizedOrderId
    && (!options.verifyPaymentStatus || (data?.recoveryState === 'retryable'
      && (options.retryTerminalCheckout ? data.checkoutId !== expectedCheckoutId : data.checkoutId === expectedCheckoutId)));
  const isSumUpPending = options.verifyPaymentStatus
    && data?.status === 'pending'
    && data?.paymentProvider === 'sumup'
    && data?.orderId === normalizedOrderId
    && data?.recoveryState === 'pending';
  const isSumUpTerminal = options.verifyPaymentStatus
    && data?.status === 'terminal'
    && data?.paymentProvider === 'sumup'
    && data?.orderId === normalizedOrderId
    && data?.checkoutId === expectedCheckoutId
    && data?.recoveryState === 'terminal'
    && (data?.terminalStatus === 'FAILED' || data?.terminalStatus === 'EXPIRED');
  if (!response.ok || !data?.ok || !data?.orderId
    || (!isStripeOpen && !isSumUpOpen && !isPaid && !isSumUpPending && !isSumUpTerminal)) {
    const code = safeErrorCode(data?.error) || (!response.ok ? httpErrorCode(response.status) : null) || 'invalid_response';
    throw withAssistedPaymentResponseShape(recoveryError(code, response.status), response.status, data);
  }
  return data as AssistedApplicationPaymentRecoveryResult;
}

/**
 * Record that this browser is about to submit the exact SumUp checkout. Submit is allowed only after the
 * transactionally persisted server marker is confirmed; an older or mismatched response stays locked. If the
 * server commits the marker but its acknowledgement is lost, do not submit and keep recovery pending: there is
 * no safe client-side proof that SumUp received a payment request.
 */
export async function markAssistedApplicationPaymentAttempt(
  orderId: string,
  checkoutId: string,
  option: AssistedApplicationPaymentOption,
  locale: string,
  user: { getIdToken: () => Promise<string> },
): Promise<boolean> {
  const normalizedOrderId = String(orderId || '').trim();
  const expectedCheckoutId = String(checkoutId || '').trim();
  if (!normalizedOrderId || !expectedCheckoutId) throw recoveryError('payment_processing');
  const token = await user?.getIdToken?.();
  if (!token) throw recoveryError('assisted_application_auth_required');
  const setup = option === 'on_submission';
  const url = setup ? CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL : RESUME_ASSISTED_APPLICATION_PAYMENT_URL;
  const body = {
    orderId: normalizedOrderId,
    ...(setup ? {
      acceptedTextVersion: ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
      locale,
      quotedPriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
      markPaymentAttemptStarted: true,
      expectedCheckoutId,
    } : {
      quotedPriceEurCents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
      markPaymentAttemptStarted: true,
      expectedCheckoutId,
    }),
  };
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw recoveryError('network_error');
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok && data?.ok && data?.attemptRecorded === true
    && data?.orderId === normalizedOrderId && data?.checkoutId === expectedCheckoutId) {
    markLocalAssistedApplicationPaymentAttempt(normalizedOrderId, expectedCheckoutId, option);
    return true;
  }
  throw withAssistedPaymentResponseShape(
    recoveryError(safeErrorCode(data?.error) || (!response.ok ? httpErrorCode(response.status) : null) || 'payment_processing', response.status),
    response.status,
    data,
  );
}

const LOCAL_ATTEMPT_PREFIX = 'frontaliere_assisted_payment_attempt_v1';

function localAttemptKey(orderId: string, option: AssistedApplicationPaymentOption): string {
  return `${LOCAL_ATTEMPT_PREFIX}:${option}:${encodeURIComponent(orderId)}`;
}

export function markLocalAssistedApplicationPaymentAttempt(
  orderId: string,
  checkoutId: string,
  option: AssistedApplicationPaymentOption,
): void {
  const normalizedOrderId = String(orderId || '').trim();
  const normalizedCheckoutId = String(checkoutId || '').trim();
  if (!normalizedOrderId || !normalizedCheckoutId) return;
  writeBestEffortLocalStorage(localAttemptKey(normalizedOrderId, option), normalizedCheckoutId);
}

export function hasLocalAssistedApplicationPaymentAttempt(
  orderId: string,
  checkoutId: string,
  option: AssistedApplicationPaymentOption,
): boolean {
  const normalizedOrderId = String(orderId || '').trim();
  const normalizedCheckoutId = String(checkoutId || '').trim();
  if (!normalizedOrderId || !normalizedCheckoutId) return false;
  return readBestEffortLocalStorage(localAttemptKey(normalizedOrderId, option)) === normalizedCheckoutId;
}

export function clearLocalAssistedApplicationPaymentAttempt(
  orderId: string,
  option: AssistedApplicationPaymentOption,
): void {
  const normalizedOrderId = String(orderId || '').trim();
  if (!normalizedOrderId) return;
  writeBestEffortLocalStorage(localAttemptKey(normalizedOrderId, option), '');
}
