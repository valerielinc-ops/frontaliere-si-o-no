import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';
import {
  CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL,
  VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL,
} from './functionsBase';
import { withAssistedPaymentResponseShape } from './assistedApplicationResponseShape';
import { fetchWithAttemptTimeout, retryTransientPaymentCall } from './assistedApplicationTransientRetry';
import type { Locale } from './i18n';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
  isKnownCardSetupErrorCode,
  type AssistedApplicationCardSetupError,
  type AssistedApplicationCardSetupResult,
} from './assistedApplicationPaymentOptions';

/** Same switch as the server (`on` enables, anything else is off). */
export const ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY = 'ASSISTED_APPLICATION_PAY_ON_SUBMISSION';

function cardSetupError(code: string, status?: number): AssistedApplicationCardSetupError {
  const error = new Error(code) as AssistedApplicationCardSetupError;
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

/**
 * Open (or resume) the 0 € card registration of an order created by `createAssistedApplicationCheckout`.
 * The same `orderId` serves both ways to pay; repeating the call returns the open checkout.
 */
export async function createAssistedApplicationCardSetup(
  input: { orderId: string; locale: Locale; retryTerminalCheckout?: boolean; expectedCheckoutId?: string },
  user: { getIdToken: () => Promise<string> },
): Promise<AssistedApplicationCardSetupResult> {
  const expectedCheckoutId = String(input.expectedCheckoutId || '').trim();
  if (input.retryTerminalCheckout && (!expectedCheckoutId || expectedCheckoutId.length > 200)) {
    throw cardSetupError('payment_processing');
  }
  const token = await user.getIdToken();
  if (!token) throw cardSetupError('assisted_application_auth_required');
  const body = JSON.stringify({
    orderId: input.orderId,
    acceptedTextVersion: ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
    locale: input.locale,
    // The price next to the button: the card is charged no more than this.
    quotedPriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
    ...(input.retryTerminalCheckout ? { retryTerminalCheckout: true, expectedCheckoutId } : {}),
  });

  // Idempotent on the server (the open registration of the order is returned again): a transient failure is
  // repeated a bounded number of times with a growing wait, a refusal of the server never.
  const attemptOnce = async (): Promise<AssistedApplicationCardSetupResult> => {
    let response: Response;
    try {
      response = await fetchWithAttemptTimeout(CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
      });
    } catch (error) {
      throw cardSetupError((error as { code?: string } | null)?.code === 'request_timeout' ? 'request_timeout' : 'network_error');
    }
    const data = await response.json().catch(() => ({}));
    const authorized = data?.status === 'authorized' && data?.orderId === input.orderId;
    const pending = data?.status === 'pending' && data?.orderId === input.orderId
      && typeof data?.checkoutId === 'string' && data.checkoutId.length > 0
      && (!input.retryTerminalCheckout || (data?.recoveryState === 'retryable' && data.checkoutId !== expectedCheckoutId));
    const terminal = input.retryTerminalCheckout && data?.status === 'terminal'
      && data?.orderId === input.orderId && data?.checkoutId === expectedCheckoutId
      && data?.recoveryState === 'terminal'
      && (data?.terminalStatus === 'FAILED' || data?.terminalStatus === 'EXPIRED');
    if (!response.ok || !data?.ok || (!authorized && !pending && !terminal)) {
      const code = isKnownCardSetupErrorCode(data?.error)
        ? data.error
        : !response.ok ? `http_${response.status}` : 'payment_processing';
      throw withAssistedPaymentResponseShape(cardSetupError(code, response.status), response.status, data);
    }
    return {
      orderId: String(data.orderId),
      checkoutId: pending ? String(data.checkoutId) : terminal ? expectedCheckoutId : null,
      status: authorized ? 'authorized' : terminal ? 'terminal' : 'pending',
      ...(data?.recoveryState === 'pending' || data?.recoveryState === 'retryable' || data?.recoveryState === 'terminal'
        ? { recoveryState: data.recoveryState as 'pending' | 'retryable' | 'terminal' } : {}),
      ...(data?.terminalStatus === 'FAILED' || data?.terminalStatus === 'EXPIRED'
        ? { terminalStatus: data.terminalStatus as 'FAILED' | 'EXPIRED' } : {}),
      ...(Number.isSafeInteger(data.amountCents) ? { amountCents: data.amountCents as number } : {}),
    };
  };

  return retryTransientPaymentCall(attemptOnce);
}

/** Check the exact card-registration checkout after an ambiguous widget response. Never retries the request. */
export async function verifyAssistedApplicationCardSetup(
  input: { orderId: string; locale: Locale; checkoutId: string },
  user: { getIdToken: () => Promise<string> },
): Promise<AssistedApplicationCardSetupResult> {
  const token = await user.getIdToken();
  if (!token) throw cardSetupError('assisted_application_auth_required');
  const expectedCheckoutId = String(input.checkoutId || '').trim();
  if (!expectedCheckoutId || expectedCheckoutId.length > 200) throw cardSetupError('payment_processing');

  let response: Response;
  try {
    response = await fetchWithAttemptTimeout(VERIFY_ASSISTED_APPLICATION_CARD_SETUP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        orderId: input.orderId,
        acceptedTextVersion: ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
        locale: input.locale,
        quotedPriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
        verifyPaymentStatus: true,
        expectedCheckoutId,
      }),
    });
  } catch (error) {
    throw cardSetupError((error as { code?: string } | null)?.code === 'request_timeout' ? 'request_timeout' : 'network_error');
  }

  const data = await response.json().catch(() => ({}));
  if (response.ok && data?.ok && data?.orderId === input.orderId && data?.status === 'authorized') {
    return {
      orderId: input.orderId,
      checkoutId: null,
      status: 'authorized',
      ...(Number.isSafeInteger(data.amountCents) ? { amountCents: data.amountCents as number } : {}),
    };
  }
  const retryable = data?.status === 'pending' && data?.recoveryState === 'retryable'
    && data?.checkoutId === expectedCheckoutId;
  const pending = data?.status === 'pending' && data?.recoveryState === 'pending'
    && data?.checkoutId === expectedCheckoutId;
  const terminal = data?.status === 'terminal' && data?.recoveryState === 'terminal'
    && data?.checkoutId === expectedCheckoutId
    && (data?.terminalStatus === 'FAILED' || data?.terminalStatus === 'EXPIRED');
  if (response.ok && data?.ok && data?.orderId === input.orderId && terminal) {
    return {
      orderId: input.orderId,
      checkoutId: expectedCheckoutId,
      status: 'terminal',
      recoveryState: 'terminal',
      terminalStatus: data.terminalStatus,
    };
  }
  if (response.ok && data?.ok && data?.orderId === input.orderId
    && typeof data?.checkoutId === 'string' && data.checkoutId.length > 0 && (retryable || pending)) {
    return {
      orderId: input.orderId,
      checkoutId: data.checkoutId,
      status: 'pending',
      recoveryState: retryable ? 'retryable' : 'pending',
      ...(Number.isSafeInteger(data.amountCents) ? { amountCents: data.amountCents as number } : {}),
    };
  }
  // Older backends return `pending` without proving that the exact setup checkout is safe to submit again.
  throw cardSetupError('payment_processing', response.status);
}


/** Fail closed: the choice appears only once public Remote Config says `on`. */
export function useAssistedApplicationPayOnSubmission(enabled = true): { enabled: boolean; ready: boolean } {
  // The answer remembers which question it answers: `ready` is false again while a newly enabled read is pending.
  const [answer, setAnswer] = useState<{ asked: boolean; on: boolean } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setAnswer({ asked: false, on: false });
      return undefined;
    }
    let cancelled = false;
    getPublicConfigValue(ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY)
      .then((value) => {
        if (cancelled) return;
        setAnswer({ asked: true, on: String(value ?? '').trim().toLowerCase() === 'on' });
      })
      .catch(() => {
        if (cancelled) return;
        setAnswer({ asked: true, on: false });
      });
    return () => { cancelled = true; };
  }, [enabled]);

  const ready = answer?.asked === enabled;
  return { enabled: ready && answer.on, ready };
}
