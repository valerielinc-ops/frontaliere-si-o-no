/**
 * Name of a town as the readers of each language write it. The municipality
 * list behind the city hubs is ASCII-folded, so their pages said «Geneve» and
 * «Zurich» in every language, while people search «lavoro a Ginevra» and
 * «Stellen Zürich».
 */
import type { CantonDisplayLocale } from './cantonDisplay';
import { CITY_EXONYMS } from './cityExonyms';
import { officialPlaceName } from './swissPlaces';

/** «Zurigo», «Zurich», «Zürich», «Zurich» for the hub `/…/zurich/`; `fallback` when the town is unknown. */
export function localizedCityName(
  citySlug: string,
  canton: string,
  locale: CantonDisplayLocale,
  fallback: string,
): string {
  return CITY_EXONYMS[citySlug]?.[locale] ?? officialPlaceName(citySlug, canton) ?? fallback;
}
