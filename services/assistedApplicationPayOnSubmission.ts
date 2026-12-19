import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';
import { CREATE_ASSISTED_APPLICATION_CARD_SETUP_URL } from './functionsBase';
import { withAssistedPaymentResponseShape } from './assistedApplicationResponseShape';
import { fetchWithAttemptTimeout, retryTransientPaymentCall } from './assistedApplicationTransientRetry';
import type { Locale } from './i18n';
import {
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
    };
  };

  return retryTransientPaymentCall(attemptOnce);
}

/** Fail closed: the choice appears only once public Remote Config says `on`. */
export function useAssistedApplicationPayOnSubmission(enabled = true): { enabled: boolean; ready: boolean } {
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setOn(false);
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    getPublicConfigValue(ASSISTED_APPLICATION_PAY_ON_SUBMISSION_RC_KEY)
      .then((value) => {
        if (cancelled) return;
        setOn(String(value ?? '').trim().toLowerCase() === 'on');
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setOn(false);
        setReady(true);
      });
    return () => { cancelled = true; };
  }, [enabled]);

  return { enabled: on, ready };
}
