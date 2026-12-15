import { preloadSumUpPaymentWidgetResources } from '@/services/sumUpPaymentWidgetResources';

/** Start loading SumUp as soon as the user chooses the paid application. */
export function preloadSumUpPaymentWidget() {
  preloadSumUpPaymentWidgetResources();
  void import('@/components/community/SumUpPaymentWidget').catch(() => undefined);
}
