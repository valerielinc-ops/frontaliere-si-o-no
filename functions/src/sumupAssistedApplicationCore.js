/**
 * SumUp Checkout for assisted applications and the application concierge.
 *
 * SumUp is deliberately isolated from the existing Stripe integrations. The
 * assisted-application endpoint selects it only when the owner explicitly
 * sets ASSISTED_APPLICATION_PAYMENT_PROVIDER=sumup in Remote Config; an absent
 * or invalid switch keeps the current Stripe path as the safe default, while
 * incomplete SumUp credentials fail closed before a payment checkout is created.
 */

import { sumUpCheckoutReference } from './sumupCheckoutReference.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from './assistedApplicationConstants.js';
import { APPLICATION_CONCIERGE_PRICE_EUR_CENTS } from './applicationConciergeConstants.js';

// Nonsecret routing hint: also allowlisted so the client can preload only the
// active provider's payment widget after an explicit paid intent.
export const ASSISTED_APPLICATION_PAYMENT_PROVIDER_RC_KEY = 'ASSISTED_APPLICATION_PAYMENT_PROVIDER';
export const SUMUP_API_KEY_RC_KEY = 'SUMUP_API_KEY';
export const SUMUP_MERCHANT_CODE_RC_KEY = 'SUMUP_MERCHANT_CODE';
export const SUMUP_WEBHOOK_URL_RC_KEY = 'SUMUP_ASSISTED_APPLICATION_WEBHOOK_URL';
export const SUMUP_SANDBOX_API_KEY_RC_KEY = 'SUMUP_SANDBOX_API_KEY';
export const SUMUP_SANDBOX_MERCHANT_CODE_RC_KEY = 'SUMUP_SANDBOX_MERCHANT_CODE';
export const SUMUP_SANDBOX_WEBHOOK_URL_RC_KEY = 'SUMUP_SANDBOX_PAYMENT_TEST_WEBHOOK_URL';
export const SUMUP_PAYMENT_PROVIDER = 'sumup';
/** `purpose` of the 0 € checkout that registers a card for later charges (SumUp recurring payments). */
export const SUMUP_SETUP_PURPOSE = 'SETUP_RECURRING_PAYMENT';
export const SUMUP_ENVIRONMENTS = Object.freeze({
  PRODUCTION: 'production',
  SANDBOX: 'sandbox',
});
export const SUMUP_REMOTE_CONFIG_KEYS = Object.freeze({
  provider: ASSISTED_APPLICATION_PAYMENT_PROVIDER_RC_KEY,
  apiKey: SUMUP_API_KEY_RC_KEY,
  merchantCode: SUMUP_MERCHANT_CODE_RC_KEY,
  webhookUrl: SUMUP_WEBHOOK_URL_RC_KEY,
  sandboxApiKey: SUMUP_SANDBOX_API_KEY_RC_KEY,
  sandboxMerchantCode: SUMUP_SANDBOX_MERCHANT_CODE_RC_KEY,
  sandboxWebhookUrl: SUMUP_SANDBOX_WEBHOOK_URL_RC_KEY,
});
export const SUMUP_CONFIG_LIMITS = Object.freeze({
  apiKey: 500,
  merchantCode: 100,
  webhookUrl: 1000,
});

const SUMUP_API_BASE_URL = 'https://api.sumup.com';
export const SUMUP_API_REQUEST_TIMEOUT_MS = 30_000;

function boundedString(value, max) {
  const result = String(value ?? '').trim();
  return result && result.length <= max ? result : '';
}

export function isValidSumUpWebhookUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isCompleteSumUpConfig({ apiKey, merchantCode, webhookUrl } = {}) {
  return Boolean(
    boundedString(apiKey, SUMUP_CONFIG_LIMITS.apiKey)
      && boundedString(merchantCode, SUMUP_CONFIG_LIMITS.merchantCode)
      && boundedString(webhookUrl, SUMUP_CONFIG_LIMITS.webhookUrl)
      && isValidSumUpWebhookUrl(boundedString(webhookUrl, SUMUP_CONFIG_LIMITS.webhookUrl)),
  );
}

function timestampMillis(value) {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * SumUp returns the transaction list in provider order, not a contractually
 * stable chronological order. Pick by the transaction timestamp so a later
 * successful retry is not represented by an older failed attempt.
 */
export function latestSumUpTransaction(checkout) {
  const transactions = Array.isArray(checkout?.transactions)
    ? checkout.transactions.filter((transaction) => transaction && typeof transaction === 'object')
    : [];
  return transactions.reduce((latest, transaction) => {
    if (!latest) return transaction;
    const latestAt = timestampMillis(latest.timestamp);
    const transactionAt = timestampMillis(transaction.timestamp);
    if (transactionAt !== null && (latestAt === null || transactionAt > latestAt)) {
      return transaction;
    }
    return latest;
  }, null);
}

export class SumUpApiError extends Error {
  constructor(status, message = 'sumup_api_request_failed') {
    super(message);
    this.name = 'SumUpApiError';
    this.status = status;
  }
}

async function sumUpCredentials(
  read = getRemoteConfigValue,
  environment = SUMUP_ENVIRONMENTS.PRODUCTION,
) {
  const sandbox = environment === SUMUP_ENVIRONMENTS.SANDBOX;
  const [rawApiKey, rawMerchantCode] = await Promise.all([
    read(sandbox ? SUMUP_SANDBOX_API_KEY_RC_KEY : SUMUP_API_KEY_RC_KEY),
    read(sandbox ? SUMUP_SANDBOX_MERCHANT_CODE_RC_KEY : SUMUP_MERCHANT_CODE_RC_KEY),
  ]);
  const apiKey = boundedString(rawApiKey, SUMUP_CONFIG_LIMITS.apiKey);
  const merchantCode = boundedString(rawMerchantCode, SUMUP_CONFIG_LIMITS.merchantCode);
  if (!apiKey || !merchantCode) throw new Error('sumup_credentials_missing');
  return { apiKey, merchantCode };
}

async function sumUpConfig(read = getRemoteConfigValue, environment = SUMUP_ENVIRONMENTS.PRODUCTION) {
  const [{ apiKey, merchantCode }, webhookUrl] = await Promise.all([
    sumUpCredentials(read, environment),
    read(environment === SUMUP_ENVIRONMENTS.SANDBOX
      ? SUMUP_SANDBOX_WEBHOOK_URL_RC_KEY
      : SUMUP_WEBHOOK_URL_RC_KEY),
  ]);
  const normalizedWebhookUrl = boundedString(webhookUrl, SUMUP_CONFIG_LIMITS.webhookUrl);
  if (!isCompleteSumUpConfig({ apiKey, merchantCode, webhookUrl: normalizedWebhookUrl })) {
    throw new Error('sumup_webhook_url_missing');
  }
  return { apiKey, merchantCode, webhookUrl: normalizedWebhookUrl };
}

/**
 * The provider switch is configuration, not an experiment. Stripe remains
 * the default until the owner explicitly activates the SumUp setup.
 */
export async function getAssistedApplicationPaymentProvider(read = getRemoteConfigValue) {
  const configured = String(await read(ASSISTED_APPLICATION_PAYMENT_PROVIDER_RC_KEY) || '')
    .trim()
    .toLowerCase();
  return configured === SUMUP_PAYMENT_PROVIDER ? SUMUP_PAYMENT_PROVIDER : 'stripe';
}

async function sumUpRequest(path, { apiKey, method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${SUMUP_API_BASE_URL}${path}`, {
    ...init,
    signal: AbortSignal.timeout(SUMUP_API_REQUEST_TIMEOUT_MS),
  });
  if (response.status === 204) return { status: 204 };
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new SumUpApiError(response.status);
  }
  return payload || {};
}

async function findSumUpCheckoutByReference(
  checkoutReference,
  apiKey,
  { amountCents = ASSISTED_APPLICATION_PRICE_EUR_CENTS, currency = 'EUR' } = {},
) {
  const result = await sumUpRequest(
    `/v0.1/checkouts?checkout_reference=${encodeURIComponent(checkoutReference)}`,
    { apiKey },
  );
  const checkouts = Array.isArray(result)
    ? result
    : Array.isArray(result?.data) ? result.data : [];
  const candidate = checkouts.find((checkout) => (
    boundedString(checkout?.checkout_reference, 64) === checkoutReference
    && Math.round(Number(checkout?.amount) * 100) === amountCents
    && String(checkout?.currency || '').toUpperCase() === String(currency).toUpperCase()
    && boundedString(checkout?.id, 200)
    && ['PENDING', 'FAILED', 'PAID'].includes(String(checkout?.status || '').toUpperCase())
  ));
  if (!candidate) return null;
  const checkout = await sumUpRequest(`/v0.1/checkouts/${encodeURIComponent(candidate.id)}`, { apiKey });
  if (checkout.id !== candidate.id
    || checkout.checkout_reference !== checkoutReference
    || Math.round(Number(checkout.amount) * 100) !== amountCents
    || String(checkout.currency || '').toUpperCase() !== String(currency).toUpperCase()
    || !['PENDING', 'FAILED', 'PAID'].includes(String(checkout.status || '').toUpperCase())) return null;
  return checkout;
}

async function createSumUpCheckout(
  {
    checkoutReference,
    redirectUrl,
    amountCents = ASSISTED_APPLICATION_PRICE_EUR_CENTS,
    description = 'Candidatura assistita',
    hostedCheckout = false,
    validUntil = null,
    environment = SUMUP_ENVIRONMENTS.PRODUCTION,
    // «Paga dopo»: a saved-card checkout belongs to a SumUp customer; the 0 € registration says why it exists.
    customerId = null,
    purpose = null,
  },
  read = getRemoteConfigValue,
) {
  const { apiKey, merchantCode, webhookUrl } = await sumUpConfig(read, environment);
  const reference = boundedString(checkoutReference, 64);
  if (!reference) throw new Error('sumup_checkout_reference_invalid');
  const normalizedAmount = Number(amountCents);
  // Only a card registration is free; every other checkout needs a positive amount.
  const registration = purpose === SUMUP_SETUP_PURPOSE;
  if (!Number.isSafeInteger(normalizedAmount) || normalizedAmount < 0 || (normalizedAmount === 0 && !registration)) {
    throw new Error('sumup_checkout_amount_invalid');
  }
  let result;
  try {
    result = await sumUpRequest('/v0.1/checkouts', {
      apiKey,
      method: 'POST',
      body: {
        amount: normalizedAmount / 100,
        checkout_reference: reference,
        currency: 'EUR',
        description: boundedString(description, 200) || 'Candidatura assistita',
        merchant_code: merchantCode,
        ...(validUntil ? { valid_until: new Date(validUntil).toISOString() } : {}),
        ...(redirectUrl ? { redirect_url: redirectUrl } : {}),
        return_url: webhookUrl,
        ...(hostedCheckout ? { hosted_checkout: { enabled: true } } : {}),
        ...(customerId ? { customer_id: customerId } : {}),
        ...(purpose ? { purpose } : {}),
      },
    });
  } catch (error) {
    // SumUp rejects a second checkout with the same reference. Recover the
    // already-created checkout so a retry cannot strand the customer.
    if (!(error instanceof SumUpApiError) || error.status !== 409) throw error;
    result = await findSumUpCheckoutByReference(reference, apiKey, { amountCents: normalizedAmount });
    if (!result) throw error;
  }
  const id = boundedString(result.id, 200);
  const url = boundedString(result.hosted_checkout_url, 1000);
  if (!id || (hostedCheckout && !url)) throw new Error('sumup_checkout_response_invalid');
  return { id, ...(url ? { url } : {}) };
}

export async function createSumUpHostedCheckout(
  options,
  read = getRemoteConfigValue,
) {
  return createSumUpCheckout({ ...options, hostedCheckout: true }, read);
}

export async function createSumUpApplicationConciergeCheckout(
  { serviceId, redirectUrl, checkoutAttempt = 1, amountCents = APPLICATION_CONCIERGE_PRICE_EUR_CENTS, validUntil = null },
  read = getRemoteConfigValue,
) {
  return createSumUpCheckout({
    checkoutReference: sumUpCheckoutReference(serviceId, checkoutAttempt),
    redirectUrl,
    amountCents,
    description: 'Servizio candidature assistite',
    hostedCheckout: false,
    validUntil,
  }, read);
}

export async function createSumUpAssistedApplicationCheckout(
  { orderId, redirectUrl, checkoutAttempt = 1, amountCents = ASSISTED_APPLICATION_PRICE_EUR_CENTS,
    environment = SUMUP_ENVIRONMENTS.PRODUCTION },
  read = getRemoteConfigValue,
) {
  return createSumUpCheckout({
    checkoutReference: sumUpCheckoutReference(orderId, checkoutAttempt),
    redirectUrl,
    amountCents,
    description: 'Candidatura assistita',
    // The assisted flow renders SumUp's Payment Widget on our page. Keeping
    // this false is what prevents the hosted page's manual “Return to
    // merchant” button from being shown.
    hostedCheckout: false,
    environment,
  }, read);
}

export async function createSumUpPaymentTestCheckout(
  { testId, redirectUrl },
  read = getRemoteConfigValue,
) {
  const id = boundedString(testId, 80);
  if (!id) throw new Error('sumup_payment_test_id_missing');
  return createSumUpCheckout({
    checkoutReference: `google-pay-test-${id}`,
    redirectUrl,
    amountCents: ASSISTED_APPLICATION_PRICE_EUR_CENTS,
    description: 'Google Pay sandbox test',
    hostedCheckout: false,
    environment: SUMUP_ENVIRONMENTS.SANDBOX,
  }, read);
}

export async function retrieveSumUpCheckout(
  checkoutId,
  read = getRemoteConfigValue,
  { environment = SUMUP_ENVIRONMENTS.PRODUCTION } = {},
) {
  const { apiKey } = await sumUpCredentials(read, environment);
  const id = boundedString(checkoutId, 200);
  if (!id) throw new Error('sumup_checkout_id_missing');
  return sumUpRequest(`/v0.1/checkouts/${encodeURIComponent(id)}`, { apiKey });
}

export async function deactivateSumUpCheckout(checkoutId, read = getRemoteConfigValue) {
  const { apiKey } = await sumUpCredentials(read, SUMUP_ENVIRONMENTS.PRODUCTION);
  const id = boundedString(checkoutId, 200);
  if (!id) throw new Error('sumup_checkout_id_missing');
  return sumUpRequest(`/v0.1/checkouts/${encodeURIComponent(id)}`, { apiKey, method: 'DELETE' });
}

export async function refundSumUpTransaction(
  transactionId,
  read = getRemoteConfigValue,
  { environment = SUMUP_ENVIRONMENTS.PRODUCTION } = {},
) {
  const { apiKey } = await sumUpCredentials(read, environment);
  const id = boundedString(transactionId, 200);
  if (!id) throw new Error('sumup_transaction_id_missing');
  return sumUpRequest(
    `/v0.1/me/refund/${encodeURIComponent(id)}`,
    { apiKey, method: 'POST' },
  );
}


/**
 * «Paga dopo» (assistedApplicationCardSetup.js / assistedApplicationSubmissionCharge.js). SumUp customers, saved
 * cards and the charge on a saved card. The ids of the customer, the card token and the charge checkouts never go
 * in a log or an error: these functions throw only SumUpApiError(status) or a fixed code.
 */

/**
 * Create the SumUp customer; one that already exists (409) is the same customer, not an error. Only the
 * `customer_id` (derived from the uid, never the uid itself) goes to SumUp: no e-mail, no name.
 */
export async function createSumUpCustomer({ customerId }, read = getRemoteConfigValue) {
  const { apiKey } = await sumUpCredentials(read);
  const id = boundedString(customerId, 100);
  if (!id) throw new Error('sumup_customer_id_missing');
  try {
    await sumUpRequest('/v0.1/customers', {
      apiKey,
      method: 'POST',
      body: { customer_id: id },
    });
    return { created: true };
  } catch (error) {
    if (error instanceof SumUpApiError && error.status === 409) return { created: false };
    throw error;
  }
}

/** The 0 € checkout that registers a card (3DS in the widget); the reference is per attempt and deterministic. */
export async function createSumUpCardSetupCheckout(
  { checkoutReference, customerId, redirectUrl },
  read = getRemoteConfigValue,
) {
  return createSumUpCheckout({
    checkoutReference,
    redirectUrl,
    amountCents: 0,
    description: 'Candidatura assistita: registrazione carta',
    hostedCheckout: false,
    customerId,
    purpose: SUMUP_SETUP_PURPOSE,
  }, read);
}

/** The checkout of one charge on the saved card; the reference is per attempt, so a retry is a new checkout. */
export async function createSumUpSavedCardChargeCheckout(
  { checkoutReference, customerId, amountCents },
  read = getRemoteConfigValue,
) {
  return createSumUpCheckout({
    checkoutReference,
    amountCents,
    description: 'Candidatura assistita',
    hostedCheckout: false,
    customerId,
  }, read);
}

/**
 * The charge: PUT the saved card on a checkout. `status: PAID` comes back at once; a declined card is HTTP 200
 * with `status: FAILED`, and repeating the PUT on that checkout starts ANOTHER attempt, so the caller must read
 * the checkout first and never repeat it (assistedApplicationSubmissionCharge.js).
 */
export async function chargeSumUpCheckoutWithSavedCard(
  { checkoutId, token, customerId },
  read = getRemoteConfigValue,
) {
  const { apiKey } = await sumUpCredentials(read);
  const id = boundedString(checkoutId, 200);
  if (!id || !token || !customerId) throw new Error('sumup_saved_card_charge_invalid');
  return sumUpRequest(`/v0.1/checkouts/${encodeURIComponent(id)}`, {
    apiKey,
    method: 'PUT',
    body: {
      payment_type: 'card',
      token,
      customer_id: customerId,
      credentials_on_file: { initiator: 'merchant', usage: 'recurring' },
    },
  });
}

/** Turn the saved card off at SumUp. */
export async function deactivateSumUpPaymentInstrument({ customerId, token }, read = getRemoteConfigValue) {
  const { apiKey } = await sumUpCredentials(read);
  if (!customerId || !token) throw new Error('sumup_payment_instrument_missing');
  return sumUpRequest(
    `/v0.1/customers/${encodeURIComponent(customerId)}/payment-instruments/${encodeURIComponent(token)}`,
    { apiKey, method: 'DELETE' },
  );
}
