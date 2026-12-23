import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '../functions/src/assistedApplicationConstants.js';

const PRICE_LOCALES: Record<string, string> = { it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' };

/** The one-off price as texts name it: pass `cents` when an order, not today's price, sets the amount. */
export function formatAssistedApplicationPrice(locale: string, cents: number = ASSISTED_APPLICATION_PRICE_EUR_CENTS): string {
  return new Intl.NumberFormat(PRICE_LOCALES[locale] || locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);
}
