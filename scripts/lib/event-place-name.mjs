/**
 * The town a source names outside the address: MySwitzerland writes it as the
 * place of the event ("Muri AG"), Guidle in the path of the page
 * (`/concerti/wil-sg/<title>`). It becomes `placeName`, never `comune`: the
 * address of the event page depends on `comune` and must not change.
 */

import { loadCantonComuni } from './events-utils.mjs';

/** Italian and French names the sources use for towns the official list writes in the local language. */
const TOWN_EXONYMS = Object.freeze({
  basilea: 'basel', berna: 'bern', coira: 'chur', friborgo: 'fribourg', ginevra: 'geneve', losanna: 'lausanne',
  lucerna: 'luzern', 'san-gallo': 'st-gallen', sciaffusa: 'schaffhausen', soletta: 'solothurn', svitto: 'schwyz',
  zugo: 'zug', zurigo: 'zuerich',
});

/** "Wil (SG)" → "wil", "Zürich" → "zuerich": the form Guidle writes in its paths. */
export function placeSlug(value) {
  return String(value ?? '').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const townsByCanton = new WeakMap();

/** Municipalities and postal towns of one canton, by slug. */
function cantonTowns(canton, postalCodes) {
  if (!townsByCanton.has(postalCodes)) townsByCanton.set(postalCodes, new Map());
  const cache = townsByCanton.get(postalCodes);
  if (!cache.has(canton)) {
    const towns = new Map();
    for (const [code, name] of Object.values(postalCodes)) if (code === canton) towns.set(placeSlug(name), name);
    for (const name of loadCantonComuni(canton)) towns.set(placeSlug(name), name.replace(/\s*\([^)]*\)\s*$/u, ''));
    cache.set(canton, towns);
  }
  return cache.get(canton);
}

/** Slugs of the places the source names, most specific first. A title is never one of them. */
function sourcePlaceSlugs(event) {
  if (event.sourceKey === 'myswitzerland') return [placeSlug(event.venue)];
  if (event.sourceKey !== 'guidle') return [];
  try {
    // /<language>/<section>/…/<title>: only what stands between section and title is a place.
    return new URL(event.url).pathname.toLowerCase().split('/').filter(Boolean).slice(2, -1).reverse();
  } catch {
    return [];
  }
}

/**
 * Town of the event's own canton that the source names, or undefined. Without a
 * canton there is no answer: a name alone also fits towns abroad.
 */
export function townNamedBySource(event, postalCodes) {
  const canton = String(event?.canton || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(canton)) return undefined;
  const towns = cantonTowns(canton, postalCodes);
  const suffix = `-${canton.toLowerCase()}`;
  for (const slug of sourcePlaceSlugs(event)) {
    const plain = slug.endsWith(suffix) ? slug.slice(0, -suffix.length) : slug;
    const name = towns.get(slug) || towns.get(plain) || towns.get(TOWN_EXONYMS[plain])
      || towns.get(plain.replace(/^st-/u, 'saint-'));
    if (name) return name;
  }
  return undefined;
}
