import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';
import { CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL } from './functionsBase';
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
  input: { orderId: string; locale: Locale },
  user: { getIdToken: () => Promise<string> },
): Promise<AssistedApplicationCardSetupResult> {
  const token = await user.getIdToken();
  if (!token) throw cardSetupError('assisted_application_auth_required');
  const body = JSON.stringify({
    orderId: input.orderId,
    acceptedTextVersion: ASSISTED_APPLICATION_PAY_ON_SUBMISSION_TEXT_VERSION,
    locale: input.locale,
    // The price next to the button: the card is charged no more than this.
    quotedPriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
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
    const authorized = data?.status === 'authorized';
    const pending = data?.status === 'pending' && typeof data?.checkoutId === 'string' && data.checkoutId.length > 0;
    if (!response.ok || !data?.ok || !data?.orderId || (!authorized && !pending)) {
      const code = isKnownCardSetupErrorCode(data?.error)
        ? data.error
        : `http_${response.status}`;
      throw withAssistedPaymentResponseShape(cardSetupError(code, response.status), response.status, data);
    }
    return {
      orderId: String(data.orderId),
      checkoutId: pending ? String(data.checkoutId) : null,
      status: authorized ? 'authorized' : 'pending',
      ...(Number.isSafeInteger(data.amountCents) ? { amountCents: data.amountCents as number } : {}),
    };
  };

  return retryTransientPaymentCall(attemptOnce);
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
