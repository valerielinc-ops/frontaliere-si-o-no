import { describe, expect, it } from 'vitest';
import {
  ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID,
  ASSISTED_APPLICATION_PRICE_TRACKED_EVENT_NAMES,
  assistedApplicationPriceEventName,
  parseAssistedApplicationPriceEventName,
} from '../services/assistedApplicationPriceAnalyticsContract.mjs';
import { ASSISTED_APPLICATION_EVENT_NAMES } from '../services/assistedApplicationExperiment';

describe('price experiment v2 (two ways to pay)', () => {
  it('uses a new experiment id, so the reports of two different offers never mix', () => {
    expect(ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID).toBe('assisted-application-price-v3');
  });

  it('counts the choice shown, the option picked and the order confirmed per arm', () => {
    expect(assistedApplicationPriceEventName('assisted_application_payment_options_shown', 'discount_percent'))
      .toBe('aa_price_optshown_discount_percent');
    expect(assistedApplicationPriceEventName('assisted_application_payment_option_selected', 'control'))
      .toBe('aa_price_optpicked_control');
    expect(assistedApplicationPriceEventName('assisted_application_order_confirmed', 'discount_savings'))
      .toBe('aa_price_confirmed_discount_savings');
    expect(parseAssistedApplicationPriceEventName('aa_price_optpicked_discount_reference'))
      .toEqual({ eventName: 'assisted_application_payment_option_selected', variant: 'discount_reference' });
  });

  it('keeps every per-arm event name inside the 40 characters GA4 allows', () => {
    for (const name of ASSISTED_APPLICATION_PRICE_TRACKED_EVENT_NAMES) {
      expect(name.length).toBeLessThanOrEqual(40);
    }
  });

  it('knows the base events the offer emits', () => {
    for (const eventName of [
      'assisted_application_payment_options_shown',
      'assisted_application_payment_option_selected',
      'assisted_application_order_confirmed',
    ]) {
      expect(ASSISTED_APPLICATION_EVENT_NAMES).toContain(eventName);
    }
  });
});
