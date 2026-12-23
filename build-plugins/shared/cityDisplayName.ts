/**
 * Name of a town as the readers of each language write it. The municipality
 * list behind the city hubs is ASCII-folded, so their pages said «Geneve» and
 * «Zurich» in every language, while people search «lavoro a Ginevra» and
 * «Stellen Zürich».
 */
import type { CantonDisplayLocale } from './cantonDisplay';
import { officialPlaceName } from './swissPlaces';

/** Only where the everyday name differs from the official one. Key: hub slug. */
export const CITY_EXONYMS: Record<string, Partial<Record<CantonDisplayLocale, string>>> = {
  zurich: { it: 'Zurigo', en: 'Zurich', fr: 'Zurich' },
  geneve: { it: 'Ginevra', en: 'Geneva', de: 'Genf' },
  basel: { it: 'Basilea', fr: 'Bâle' },
  bern: { it: 'Berna', fr: 'Berne' },
  luzern: { it: 'Lucerna', en: 'Lucerne', fr: 'Lucerne' },
  lausanne: { it: 'Losanna' },
  'st-gallen': { it: 'San Gallo', fr: 'Saint-Gall' },
  fribourg: { it: 'Friburgo', de: 'Freiburg' },
  neuchatel: { de: 'Neuenburg' },
  solothurn: { it: 'Soletta', fr: 'Soleure' },
  schaffhausen: { it: 'Sciaffusa', fr: 'Schaffhouse' },
  zug: { it: 'Zugo', fr: 'Zoug' },
  chur: { it: 'Coira', fr: 'Coire' },
  glarus: { it: 'Glarona', fr: 'Glaris' },
  schwyz: { it: 'Svitto', fr: 'Schwytz' },
  appenzell: { it: 'Appenzello' },
  sion: { de: 'Sitten' },
  sierre: { de: 'Siders' },
  thun: { fr: 'Thoune' },
  winterthur: { fr: 'Winterthour' },
  'biel-bienne': { it: 'Bienne', en: 'Biel', de: 'Biel', fr: 'Bienne' },
};

/** «Zurigo», «Zurich», «Zürich», «Zurich» for the hub `/…/zurich/`; `fallback` when the town is unknown. */
export function localizedCityName(
  citySlug: string,
  canton: string,
  locale: CantonDisplayLocale,
  fallback: string,
): string {
  return CITY_EXONYMS[citySlug]?.[locale] ?? officialPlaceName(citySlug, canton) ?? fallback;
}
