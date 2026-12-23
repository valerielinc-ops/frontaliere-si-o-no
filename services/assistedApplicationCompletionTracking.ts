import { Analytics } from './analytics';
import {
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
  shouldSuppressAssistedApplicationEvent,
  trackAssistedApplicationEvent,
  type AssistedApplicationEventContext,
} from './assistedApplicationExperiment';
import { ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS } from './assistedApplicationPaymentOptions';

const STORAGE_PREFIX = 'frontaliere_assisted_completion_v1:';
const completedInThisPage = new Set<string>();
/** Every public price an order can carry: an order opened before a price change keeps its own. */
const PUBLIC_PRICES_EUR_CENTS: readonly unknown[] = [199, 299, 399, 599, ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS];

/**
 * GA4 ecommerce `purchase`. `value` is the public price of the way the order was paid, not a revenue
 * figure; the order id is a random document id and names nobody.
 */
function trackPurchaseOnce(orderId: string, context: AssistedApplicationEventContext): void {
  const cents = PUBLIC_PRICES_EUR_CENTS.includes(context.price_eur_cents)
    ? context.price_eur_cents as number
    : ASSISTED_APPLICATION_PRICE_EUR_CENTS;
  const value = cents / 100;
  Analytics.trackExperimentEvent('purchase', {
    transaction_id: orderId,
    value,
    currency: 'EUR',
    items: [{ item_id: 'assisted_application', item_name: 'Assisted application', price: value, quantity: 1 }],
  });
}

/**
 * Best-effort browser deduplication of the paid-order funnel signal. This is
 * not an authoritative purchase ledger: another browser has its own storage.
 */
export function trackAssistedApplicationCompletionOnce(
  orderId: string,
  context: AssistedApplicationEventContext,
): boolean {
  const normalizedOrderId = String(orderId || '').trim();
  if (!normalizedOrderId || typeof window === 'undefined' || shouldSuppressAssistedApplicationEvent()) return false;
  if (completedInThisPage.has(normalizedOrderId)) return false;
  const storageKey = `${STORAGE_PREFIX}${normalizedOrderId}`;
  try {
    if (window.localStorage.getItem(storageKey) === '1') {
      completedInThisPage.add(normalizedOrderId);
      return false;
    }
  } catch {
    // Disabled/full storage still leaves the page-local deduplication intact.
  }

  trackAssistedApplicationEvent('checkout_completed', context);
  trackPurchaseOnce(normalizedOrderId, context);
  completedInThisPage.add(normalizedOrderId);
  try {
    window.localStorage.setItem(storageKey, '1');
  } catch {
    // Analytics must never prevent access to an already-paid order.
  }
  return true;
}
