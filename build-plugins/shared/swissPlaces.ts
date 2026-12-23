/**
 * Every Swiss locality and municipality of the official directories, by slug,
 * with the canton groups that have a place of that name.
 */
import localitiesFile from '../../data/swiss-locality-postal-codes.json';
import { KNOWN_CANTON_CODES } from '../../scripts/lib/job-location-display.mjs';
import { getCantonCities, normalizeCitySlug } from './cantonCities';
import { resolveCantonGroup } from './cantonSection';

export interface SwissPlace {
  /** Official name. */
  display: string;
  /** Canton group -> slug of the municipality's city hub, null when the place is no municipality. */
  cantons: ReadonlyMap<string, string | null>;
}

let placeIndex: Map<string, { display: string; cantons: Map<string, string | null> }> | undefined;

export function swissPlaces(): ReadonlyMap<string, SwissPlace> {
  if (placeIndex) return placeIndex;
  const index: NonNullable<typeof placeIndex> = new Map();
  const add = (name: string, canton: string, isMunicipality: boolean): void => {
    const official = name.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const hubSlug = isMunicipality ? normalizeCitySlug(name) : null;
    const group = resolveCantonGroup(canton);
    // "Biel/Bienne" is linked as "Biel" and as "Bienne" too.
    for (const form of new Set([official, ...official.split('/')])) {
      const slug = normalizeCitySlug(form);
      if (!slug) continue;
      const place = index.get(slug) ?? { display: form.trim(), cantons: new Map<string, string | null>() };
      if (!place.cantons.get(group) || hubSlug === slug) place.cantons.set(group, hubSlug);
      index.set(slug, place);
    }
  };
  // Localities first: they keep the official spelling ("Zürich"), while
  // getCantonCities() is ASCII-folded.
  for (const [canton, localities] of Object.entries(localitiesFile.cantons)) {
    for (const name of Object.keys(localities)) add(name, canton, false);
  }
  for (const canton of KNOWN_CANTON_CODES) {
    for (const name of getCantonCities(canton)) add(name, canton, true);
  }
  placeIndex = index;
  return index;
}

/** «Genève» for the city hub `geneve` of GE, or null when the directories do not have it there. */
export function officialPlaceName(citySlug: string, canton: string): string | null {
  // Hub slugs keep the disambiguator of the municipality list: «aesch-bl».
  const group = resolveCantonGroup(canton);
  for (const slug of [citySlug, citySlug.replace(/-[a-z]{2}$/, '')]) {
    const place = swissPlaces().get(slug);
    if (place?.cantons.has(group)) return place.display;
  }
  return null;
}

/** The one canton group with a place of this name («Emmenbrücke» → LU), or null when none or several have it. */
export function cantonOfPlaceName(name: string): string | null {
  const cantons = swissPlaces().get(normalizeCitySlug(name))?.cantons;
  return cantons?.size === 1 ? [...cantons.keys()][0] : null;
}
