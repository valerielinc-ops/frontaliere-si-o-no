/**
 * Town names in the four languages, on their own: the app reads them through
 * cantonCities.ts and must not load the locality directory with them.
 */
import type { CantonDisplayLocale } from './cantonDisplay';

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
  'brig-glis': { it: 'Briga-Glis', fr: 'Brigue-Glis' },
  thun: { fr: 'Thoune' },
  winterthur: { fr: 'Winterthour' },
  'biel-bienne': { it: 'Bienne', en: 'Biel', de: 'Biel', fr: 'Bienne' },
};
