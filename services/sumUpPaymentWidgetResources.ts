const SUMUP_SDK_SRC = 'https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js';
const SUMUP_GATEWAY_ORIGIN = 'https://gateway.sumup.com';
const SUMUP_GOOGLE_PAY_MERCHANT_ID_RC_KEY = 'SUMUP_GOOGLE_PAY_MERCHANT_ID';
const SUMUP_GOOGLE_PAY_MERCHANT_NAME = 'Frontaliere Ticino';
const SUMUP_GOOGLE_PAY_CONFIG_TIMEOUT_MS = 1500;

export interface SumUpGooglePayOptions {
  merchantId: string;
  merchantName: string;
}

let sdkPromise: Promise<void> | null = null;
let googlePayMerchantIdPromise: Promise<string> | null = null;

function ensureSumUpPreconnect() {
  if (typeof document === 'undefined'
    || document.querySelector('link[data-sumup-preconnect="true"]')) return;

  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = SUMUP_GATEWAY_ORIGIN;
  link.dataset.sumupPreconnect = 'true';
  document.head.appendChild(link);
}

function loadSumUpSdk(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('sumup_browser_unavailable'));
  if (Reflect.get(window, 'SumUpCard')) return Promise.resolve();
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="' + SUMUP_SDK_SRC + '"]');
    const script = existing || document.createElement('script');
    const onError = () => {
      script.remove();
      reject(new Error('sumup_sdk_load_failed'));
    };

    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existing) {
      script.src = SUMUP_SDK_SRC;
      script.async = true;
      script.fetchPriority = 'high';
      document.head.appendChild(script);
    }
  }).catch((error: unknown) => {
    sdkPromise = null;
    throw error;
  });

  return sdkPromise;
}

function loadGooglePayMerchantId(): Promise<string> {
  if (googlePayMerchantIdPromise) return googlePayMerchantIdPromise;
  let request: Promise<string>;
  request = import('@/services/firebase')
    .then(({ getConfigValue }) => getConfigValue(SUMUP_GOOGLE_PAY_MERCHANT_ID_RC_KEY))
    .then((merchantId) => {
      if (googlePayMerchantIdPromise === request) googlePayMerchantIdPromise = null;
      return merchantId;
    }, (error: unknown) => {
      if (googlePayMerchantIdPromise === request) googlePayMerchantIdPromise = null;
      throw error;
    });
  googlePayMerchantIdPromise = request;
  return request;
}

async function loadSumUpGooglePayOptions(): Promise<SumUpGooglePayOptions | undefined> {
  if (typeof window === 'undefined') return undefined;
  let timeoutId: number | undefined;
  try {
    const merchantId = await Promise.race([
      loadGooglePayMerchantId(),
      new Promise<string>((resolve) => {
        timeoutId = window.setTimeout(() => resolve(''), SUMUP_GOOGLE_PAY_CONFIG_TIMEOUT_MS);
      }),
    ]);
    const normalizedMerchantId = merchantId.trim();
    if (!normalizedMerchantId) return undefined;
    return {
      merchantId: normalizedMerchantId,
      merchantName: SUMUP_GOOGLE_PAY_MERCHANT_NAME,
    };
  } catch {
    // Missing or unavailable Remote Config must never disable the card form.
    return undefined;
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

export async function loadSumUpPaymentWidgetResources(): Promise<{
  googlePay?: SumUpGooglePayOptions;
}> {
  ensureSumUpPreconnect();
  const [, googlePay] = await Promise.all([
    loadSumUpSdk(),
    loadSumUpGooglePayOptions(),
  ]);
  return { googlePay };
}

export function preloadSumUpPaymentWidgetResources() {
  if (typeof window === 'undefined') return;
  ensureSumUpPreconnect();
  void loadSumUpPaymentWidgetResources().catch(() => undefined);
}
