/**
 * «mestiere + città» typed in one job-alert keyword ("infermiere lugano").
 *
 * The town is a preference, not a word the listing text must contain: the rest
 * of the keyword is searched as before, inside the town's canton. Read at send
 * time, so saved alerts are never rewritten.
 */
import municipalityData from '../data/canton-municipalities.json' with { type: 'json' };
import { matchProfession } from '../scripts/lib/profession-taxonomy.mjs';
import { locationTokenVariants, normalizeLocToken } from './locToken.mjs';

/**
 * Municipality names that are also something else: a keyword containing one is
 * left as typed. Evidence: public job ads of 2026-12-23.
 */
export const AMBIGUOUS_TOWN_NAMES = new Set([
  // Mostly written in lowercase inside ads, so ordinary words ("sales", "alle
  // vendite", "au", "rue").
  'alle', 'au', 'concise', 'court', 'fully', 'ins', 'lachen', 'laufen', 'messen',
  'plan', 'port', 'premier', 'root', 'rue', 'sales', 'wahlen',
  // German nouns (capital letter by grammar, often after an article) and the
  // "EMS" care home: "Buch", "Dorf", "Rolle", "Wald".
  'buch', 'dorf', 'ems', 'rolle', 'wald',
  // Ordinary words of one of the four languages, too rare as towns to matter.
  'arch', 'berg', 'bosco', 'egg', 'gams', 'grub', 'horn', 'lax', 'lens', 'marin', 'mies', 'pura', 'rain', 'thal',
  // Employer names: every "Roche" ad is the company, none is in the village.
  'buhler', 'roche',
]);

const MAX_TOWN_WORDS = 5;
/** Shorter leftovers ("it", "hr", "kv") would match inside almost any text. */
const MIN_ROLE_LENGTH = 3;
const CANTON_WORDS = new Set(['canton', 'cantone', 'kanton']);
const WORDS_BEFORE_TOWN = new Set([
  'a', 'ad', 'at', 'bei', 'de', 'di', 'en', 'in', 'nel', 'presso', 'vicino', 'near',
  'zona', 'area', 'region', 'regione', 'raum', 'zu', 'e',
]);
const WORDS_AFTER_TOWN = new Set([
  'dintorni', 'area', 'region', 'umgebung', 'ticino', 'tessin', 'svizzera', 'schweiz', 'suisse', 'switzerland',
]);

let townIndex = null;
/** normalized name -> { label, cantons } from the official municipality list. */
function towns() {
  if (townIndex) return townIndex;
  townIndex = new Map();
  for (const [code, entry] of Object.entries(municipalityData.cantons)) {
    for (const raw of [...entry.municipalities, ...(entry.aliases || [])]) {
      const label = raw.replace(/\s*\([A-Z]{2}\)\s*$/, '');
      for (const part of new Set([label, ...label.split('/')])) {
        const key = normalizeLocToken(part);
        if (!key || AMBIGUOUS_TOWN_NAMES.has(key)) continue;
        const town = townIndex.get(key) || { label: part.trim(), cantons: new Set() };
        town.cantons.add(code.toLowerCase());
        townIndex.set(key, town);
      }
    }
  }
  return townIndex;
}

/** Town named by `name` in any of the four site languages, or null. */
function townNamed(name) {
  const key = normalizeLocToken(name);
  if (!key || AMBIGUOUS_TOWN_NAMES.has(key)) return null;
  const variants = locationTokenVariants(key);
  // "lugano mendrisio" and "lugano ticino" are two names, not one town.
  if (!variants.includes(key)) return null;
  const index = towns();
  const cantons = new Set();
  for (const variant of variants) {
    for (const code of index.get(variant)?.cantons || []) cantons.add(code);
  }
  return cantons.size > 0 ? { key, label: index.get(key)?.label ?? null, cantons: [...cantons] } : null;
}

const titleCase = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
const SEPARATORS_AT_EDGES = /^[\s,;:/|()\-–—]+|[\s,;:/|()\-–—]+$/g;

/** Longest town name made of the words that end at `end`. */
function townEndingAt(words, normalized, end) {
  for (let size = Math.min(MAX_TOWN_WORDS, end); size > 0; size--) {
    const start = end - size;
    const town = townNamed(normalized.slice(start, end).join(' '));
    if (!town) continue;
    const label = town.label ?? words.slice(start, end).map((word) => titleCase(word[0])).join(' ');
    return { start, town: { name: town.key, label, cantons: town.cantons } };
  }
  return null;
}

/**
 * Split one keyword into the role and the towns it names. The town closes the
 * keyword ("Personalberater Bern"); one that opens it counts only before a
 * known profession, so "Zurich Insurance" stays a name. A keyword that is only
 * a town is left as typed and reports it in `place`.
 *
 * @typedef {{name: string, label: string, cantons: string[]}} Town
 * @param {string} keyword
 * @returns {{role: string, towns: Town[], cantonOnly: boolean, place?: {towns: Town[], cantonOnly: boolean}}}
 */
export function splitAlertKeyword(keyword) {
  const text = String(keyword || '');
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const normalized = words.map((word) => normalizeLocToken(word[0]));
  const unchanged = { role: text, towns: [], cantonOnly: false };

  for (let end = words.length; end > 0; end--) {
    let found = townEndingAt(words, normalized, end);
    if (!found) continue;
    let stop = end;
    // "Wil SG": a canton code that agrees with the town belongs to it.
    if (found.town.cantons.includes(normalized[stop])) {
      found.town.cantons = [normalized[stop]];
      stop++;
    }
    while (WORDS_AFTER_TOWN.has(normalized[stop])
      || (['e', 'und'].includes(normalized[stop]) && WORDS_AFTER_TOWN.has(normalized[stop + 1]))) stop++;

    const towns = [];
    let start = end;
    let cantonOnly = false;
    // Walk left over connecting words and further towns ("lugano e mendrisio").
    while (found) {
      towns.unshift(found.town);
      start = found.start;
      if (CANTON_WORDS.has(normalized[start - 1])) {
        cantonOnly = true;
        start--;
      }
      while (start > 0 && WORDS_BEFORE_TOWN.has(normalized[start - 1])) start--;
      found = townEndingAt(words, normalized, start);
    }

    const after = text.slice(words[stop - 1].index + words[stop - 1][0].length);
    // «lugano 100%», «lugano (m/w)»: a tail like that is no part of the role.
    const closes = normalized.slice(stop).every((word) => /^(\d+|[a-z])$/.test(word));
    const role = `${text.slice(0, words[start].index)} ${closes && start > 0 ? '' : after}`
      .replace(/\s+/g, ' ')
      .replace(SEPARATORS_AT_EDGES, '')
      .toLowerCase();
    if (!role) return { ...unchanged, place: { towns, cantonOnly } };
    if (role.length < MIN_ROLE_LENGTH) return unchanged;
    if (!closes && !(start === 0 && matchProfession(role))) return unchanged;
    return { role, towns, cantonOnly };
  }
  return unchanged;
}

/** The cantons and town names of several keywords' places, together. */
function mergePlaces(places) {
  const named = places.flatMap((place) => place.towns);
  return {
    cantons: [...new Set(named.flatMap((town) => town.cantons))],
    towns: places.some((place) => place.cantonOnly)
      ? []
      : [...new Map(named.map(({ name, label }) => [name, { name, label }])).values()],
  };
}

/**
 * Read the towns of an alert's keywords.
 *
 * Geography is one per alert. A keyword that is only a town gives it to the
 * others ("infermiere", "lugano"); without one, EVERY keyword must name a town,
 * so next to "cuoco", "infermiere lugano" does not move the cooks to Ticino.
 * Towns alone stay words searched in the text. An explicit canton that
 * contradicts a town also leaves the keywords as typed.
 *
 * @param {string[]} keywords Lowercased alert keywords.
 * @param {string[]} [explicitCantons] Lowercase canton codes chosen on the alert.
 * @returns {null | {roles: string[], cantons: string[], towns: {name: string, label: string}[]}}
 *   `towns` is empty when the words asked for a whole canton ("canton berna").
 */
export function readKeywordPlaces(keywords, explicitCantons = []) {
  const parts = keywords.map(splitAlertKeyword);
  const roles = parts.filter((part) => !part.place);
  if (roles.length === 0) return null;
  if (roles.length === parts.length && !parts.every((part) => part.towns.length > 0)) return null;
  const places = parts.map((part) => part.place || part);
  const compatible = (town) => explicitCantons.length === 0
    || town.cantons.some((code) => explicitCantons.includes(code));
  if (!places.every((place) => place.towns.every(compatible))) return null;
  return { roles: [...new Set(roles.map((part) => part.role))], ...mergePlaces(places) };
}

/**
 * The towns chosen in the alert's town field, or null when a value is not a
 * town ("ticino").
 *
 * @param {string[]} locations Lowercased location values.
 * @returns {null | {cantons: string[], towns: {name: string, label: string}[]}}
 */
export function readLocationTowns(locations) {
  const places = locations.map((value) => splitAlertKeyword(value).place);
  if (places.length === 0 || !places.every((place) => place && !place.cantonOnly)) return null;
  return mergePlaces(places);
}

/**
 * Whether a job sits in one of `towns`. Only the locality fields are read: the
 * region ("Zürich", "Bern") names a canton.
 *
 * @param {{name: string}[]} towns
 * @returns {(job: object) => boolean}
 */
export function createTownMatcher(towns) {
  const needles = towns.flatMap((town) => locationTokenVariants(town.name).map((variant) => ` ${variant} `));
  return (job) => {
    const haystack = ` ${normalizeLocToken(`${job?.location || ''} ${job?.addressLocality || ''}`)} `;
    return needles.some((needle) => haystack.includes(needle));
  };
}
