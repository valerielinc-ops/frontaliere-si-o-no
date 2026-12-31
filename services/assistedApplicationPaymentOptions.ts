/**
 * «Paga dopo»: the constants and types of the second way to pay, free of any network or Firebase import so the
 * offer, the card panel and the order page can use them without loading the SDK.
 */
import { ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS } from '../functions/src/assistedApplicationConstants.js';

export { ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS };
/**
 * Version of the text next to the «Ordina con obbligo di pagare» button, kept by the server with the order.
 * Change it whenever the wording of that authorization (amount, when it is charged, what happens if the
 * application does not go out) changes in a way that matters.
 */
export const ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION = 'assisted-application-pay-on-submission-v2';

export type AssistedApplicationPaymentOption = 'now' | 'on_submission';

/** Why the second option cannot be taken now; `limit` is shown to the candidate, `unavailable` hides the choice. */
export type PayOnSubmissionBlock = 'limit' | 'unavailable';

export interface AssistedApplicationCardSetupResult {
  orderId: string;
  /** Absent when the card is already registered. */
  checkoutId: string | null;
  status: 'pending' | 'authorized' | 'failed' | 'expired' | 'terminal';
  /** Present only when the read-only endpoint proves the exact checkout's recovery state. */
  recoveryState?: 'pending' | 'retryable' | 'terminal';
  terminalStatus?: 'FAILED' | 'EXPIRED';
  /** What the card will be charged; absent from older functions. */
  amountCents?: number;
}

export interface AssistedApplicationCardSetupError extends Error {
  code: string;
  status?: number;
}

const KNOWN_ERROR_CODES = new Set([
  'pay_on_submission_unavailable',
  'pay_on_submission_limit',
  'card_setup_unavailable',
  'job_unavailable',
]);

export function isKnownCardSetupErrorCode(code: unknown): code is string {
  return typeof code === 'string' && KNOWN_ERROR_CODES.has(code);
}

/** The block a server refusal means for the choice: `null` when the refusal says nothing about availability. */
export function payOnSubmissionBlockFor(code: string): PayOnSubmissionBlock | null {
  if (code === 'pay_on_submission_limit') return 'limit';
  if (code === 'pay_on_submission_unavailable') return 'unavailable';
  return null;
}

export function getAssistedApplicationCardSetupErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (isKnownCardSetupErrorCode(code)) return code;
  const status = Number((error as { status?: unknown } | null)?.status);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? `http_${status}` : 'unknown';
}

