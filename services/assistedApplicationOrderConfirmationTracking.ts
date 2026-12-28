import {
  shouldSuppressAssistedApplicationEvent,
  trackAssistedApplicationEvent,
  type AssistedApplicationEventContext,
} from './assistedApplicationExperiment';

const STORAGE_PREFIX = 'frontaliere_assisted_order_confirmed_v1:';
const MARKER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const trackedInThisPage = new Set<string>();

export interface AssistedApplicationOrderConfirmationState {
  paymentStatus?: unknown;
  paymentOption?: unknown;
  cardSetup?: { status?: unknown } | null;
}

/** A paid order, or a pay-later order whose card registration reached the backend. */
export function isBackendConfirmedAssistedApplicationOrder(
  order: AssistedApplicationOrderConfirmationState | null | undefined,
): boolean {
  if (order?.paymentStatus === 'paid') return true;
  return order?.paymentOption === 'on_submission'
    && order.paymentStatus === 'authorized'
    && order.cardSetup?.status === 'authorized';
}

/**
 * Emit the confirmed-order funnel signal once for a backend-confirmed order.
 * The browser marker is local, expires after 30 days, and is never sent to analytics.
 */
export function trackAssistedApplicationOrderConfirmedOnce(
  orderId: string,
  order: AssistedApplicationOrderConfirmationState | null | undefined,
  context: AssistedApplicationEventContext,
): boolean {
  const normalizedOrderId = String(orderId || '').trim();
  if (!normalizedOrderId || typeof window === 'undefined'
    || !isBackendConfirmedAssistedApplicationOrder(order)
    || shouldSuppressAssistedApplicationEvent()
    || trackedInThisPage.has(normalizedOrderId)) return false;

  const storageKey = `${STORAGE_PREFIX}${normalizedOrderId}`;
  const now = Date.now();
  try {
    const expiresAt = Number(window.localStorage.getItem(storageKey));
    if (expiresAt > now) {
      trackedInThisPage.add(normalizedOrderId);
      return false;
    }
    if (expiresAt) window.localStorage.removeItem(storageKey);
    // Persist before emission to keep a remount/retry from sending a second signal.
    window.localStorage.setItem(storageKey, String(now + MARKER_TTL_MS));
  } catch {
    // Without durable deduplication, skip this measurement. The order page remains usable.
    return false;
  }

  trackedInThisPage.add(normalizedOrderId);
  const safeContext: AssistedApplicationEventContext = {
    variant: context.variant,
    jobId: String(context.jobId),
    companyId: String(context.companyId),
    ...(typeof context.source === 'string' ? { source: context.source } : {}),
    ...(context.copy_variant ? { copy_variant: context.copy_variant } : {}),
    ...(context.layout_variant ? { layout_variant: context.layout_variant } : {}),
    ...(context.price_variant ? { price_variant: context.price_variant } : {}),
  };
  try {
    trackAssistedApplicationEvent('assisted_application_order_confirmed', safeContext);
  } catch {
    // Analytics must not affect the already-confirmed order or its UI.
  }
  return true;
}
