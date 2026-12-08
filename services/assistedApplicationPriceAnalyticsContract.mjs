/**
 * GA4 event-name contract for the assisted-application price presentation test.
 * The amount is €2.99 in every arm; only the truthful price framing varies.
 */
export const ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID = 'assisted-application-price-v1';

export const ASSISTED_APPLICATION_PRICE_VARIANTS = Object.freeze([
  'control',
  'discount_reference',
  'discount_percent',
  'discount_savings',
]);

export const ASSISTED_APPLICATION_PRICE_PRIMARY_EVENTS = Object.freeze({
  exposure: 'assisted_application_offer_viewed',
  conversion: 'checkout_completed',
});

const EVENT_PREFIXES = Object.freeze({
  experiment_assigned: 'assigned',
  [ASSISTED_APPLICATION_PRICE_PRIMARY_EVENTS.exposure]: 'exposure',
  [ASSISTED_APPLICATION_PRICE_PRIMARY_EVENTS.conversion]: 'completed',
  assisted_application_choose_paid: 'paid',
  assisted_application_choose_external: 'external',
  checkout_started: 'started',
  checkout_failed: 'failed',
  consent_confirmed: 'consent',
  cv_upload_completed: 'upload',
  manual_submission_queued: 'queued',
  manual_submission_completed: 'submitted',
});

export const ASSISTED_APPLICATION_PRICE_TRACKED_BASE_EVENTS = Object.freeze(Object.keys(EVENT_PREFIXES));

export function assistedApplicationPriceEventName(eventName, variant) {
  const prefix = EVENT_PREFIXES[eventName];
  if (!prefix || !ASSISTED_APPLICATION_PRICE_VARIANTS.includes(variant)) return null;
  return `aa_price_${prefix}_${variant}`;
}

export function parseAssistedApplicationPriceEventName(value) {
  for (const variant of ASSISTED_APPLICATION_PRICE_VARIANTS) {
    for (const [eventName, prefix] of Object.entries(EVENT_PREFIXES)) {
      if (value === `aa_price_${prefix}_${variant}`) return { eventName, variant };
    }
  }
  return null;
}

export const ASSISTED_APPLICATION_PRICE_TRACKED_EVENT_NAMES = Object.freeze(
  Object.entries(EVENT_PREFIXES).flatMap(([eventName]) => ASSISTED_APPLICATION_PRICE_VARIANTS
    .map((variant) => assistedApplicationPriceEventName(eventName, variant))),
);
