import { preloadSumUpPaymentWidgetResources } from '@/services/sumUpPaymentWidgetResources';

const PAYMENT_PROVIDER_RC_KEY = 'ASSISTED_APPLICATION_PAYMENT_PROVIDER';

function warmSumUp(): Promise<void> {
  preloadSumUpPaymentWidgetResources();
  return import('@/components/community/SumUpPaymentWidget')
    .then(() => undefined)
    .catch(() => undefined);
}

/** Start loading SumUp as soon as the user chooses the paid application. */
export function preloadSumUpPaymentWidget(knownProvider?: 'sumup'): Promise<void> {
  if (knownProvider === 'sumup') return warmSumUp();
  return import('@/services/firebase')
    .then(({ getConfigValue }) => getConfigValue(PAYMENT_PROVIDER_RC_KEY))
    .then((provider) => provider.trim().toLowerCase() === 'sumup' ? warmSumUp() : undefined)
    .then(() => undefined)
    .catch(() => undefined);
}
