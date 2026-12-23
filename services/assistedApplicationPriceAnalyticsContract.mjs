/**
 * GA4 event-name contract for the assisted-application price presentation test.
 * The amount of «pay now» is the same in every arm; only the truthful price framing varies, and only on that
 * option. v2 (17-12-2026): the offer can also show «pay only once the application is sent», and the
 * events carry `payment_option` (`now` | `on_submission`). v3 (23-12-2026): «pay now» went from €2.99 to €3.99 and «pay once sent» from
 * €5.99 to €7.99; the crossed-out reference is that second price, so it shows only where both are offered.
 * The id changes with the offer, so that two offers never mix in a report.
 */
export const ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID = 'assisted-application-price-v3';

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
  // GA4 event names stop at 40 characters: `aa_price_<prefix>_discount_reference` leaves 12 for the prefix.
  assisted_application_payment_options_shown: 'optshown',
  assisted_application_payment_option_selected: 'optpicked',
  assisted_application_order_confirmed: 'confirmed',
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
