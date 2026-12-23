import { frenchCantonOfPhrase } from '../../services/cantonList';
import { CANTON_DISPLAY, getCantonDisplayName, type CantonDisplayLocale } from './cantonDisplay';
import { AGGREGATE_KEY, resolveCantonGroup } from './cantonSection';

/**
 * Cantons whose everyday phrase is not «in the canton of X»: the region name
 * stands alone, or the URL group joins two half-cantons that are not one canton
 * (Basilea, Appenzello).
 */
const PHRASES: Record<string, Record<CantonDisplayLocale, string>> = {
  [AGGREGATE_KEY]: { it: 'in Svizzera', en: 'in Switzerland', de: 'in der Schweiz', fr: 'en Suisse' },
  TI: { it: 'in Ticino', en: 'in Ticino', de: 'im Tessin', fr: 'au Tessin' },
  GR: { it: 'nei Grigioni', en: 'in Graubünden', de: 'in Graubünden', fr: 'aux Grisons' },
  VS: { it: 'in Vallese', en: 'in Valais', de: 'im Wallis', fr: 'en Valais' },
  BASILEA: { it: 'a Basilea', en: 'in Basel', de: 'in Basel', fr: 'à Bâle' },
  APPENZELLO: { it: 'in Appenzello', en: 'in Appenzell', de: 'im Appenzellerland', fr: "dans le canton d'Appenzell" },
};

/** «nel Canton Zurigo», «im Kanton Zürich», «dans le canton de Zurich», «in Ticino». */
export function cantonLocative(locale: CantonDisplayLocale, cantonCode: string): string {
  const code = cantonCode === AGGREGATE_KEY ? AGGREGATE_KEY : resolveCantonGroup(cantonCode);
  const phrase = PHRASES[code];
  if (phrase) return phrase[locale];
  if (!CANTON_DISPLAY[code]) return PHRASES[AGGREGATE_KEY][locale];
  const name = getCantonDisplayName(code, locale);
  if (locale === 'it') return `nel Canton ${name}`;
  if (locale === 'en') return `in the canton of ${name}`;
  if (locale === 'de') return `im Kanton ${name}`;
  return frenchCantonOfPhrase(name);
}
