/** Phrases around the name of a town. Kept apart from the place directories: the app loads this module. */
import type { CantonDisplayLocale } from './cantonDisplay';
import { normalizeCitySlug } from './cantonResolvers.mjs';

/** «a Lugano» («ad Airolo»), «in Lugano», «à Lugano» («au Locle»). */
export function cityAtPhrase(city: string, locale: CantonDisplayLocale): string {
  if (locale === 'it') return `${/^a/i.test(city) ? 'ad' : 'a'} ${city}`;
  if (locale !== 'fr') return `in ${city}`;
  if (/^Les? /.test(city)) return city.replace(/^Le /, 'au ').replace(/^Les /, 'aux ');
  return `à ${city}`;
}

/** True when the town and its canton share the name shown: Zurigo in «Zurigo», Genève in «Ginevra». */
export function cityNamesItsCanton(city: string, cantonDisplay: string): boolean {
  return normalizeCitySlug(city) === normalizeCitySlug(cantonDisplay);
}

/** «a Zurigo città», «in der Stadt Zürich»: the town, where the bare name also means its canton. */
export function townAtPhrase(city: string, locale: CantonDisplayLocale): string {
  switch (locale) {
    case 'it': return `${cityAtPhrase(city, 'it')} città`;
    case 'en': return `in ${city} city`;
    case 'de': return `in der Stadt ${city}`;
    case 'fr':
    default: return `à ${city} ville`;
  }
}
