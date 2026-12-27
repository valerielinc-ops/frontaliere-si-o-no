import cantonSlugFile from '../../data/canton-url-slugs.json';
import municipalitiesFile from '../../data/canton-municipalities.json';
import localitiesFile from '../../data/swiss-locality-postal-codes.json';
import postalCodeFile from '../../data/swiss-postal-code-index.json';
import {
  cantonNamedByLocation, isSlashSeparatedMultiLocation, splitJobLocation,
} from '../../scripts/lib/job-location-display.mjs';
import { swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { cantonOfDoubleNamedLocality } from '../../scripts/lib/swiss-locality-directory.mjs';
import { normalizeCityKey, normalizeCitySlug } from './cantonResolvers.mjs';

/**
 * Canton of an archived row that records only its place, for the site build.
 *
 * Route claims and page emission accept only an explicit `canton` (#22589),
 * and most archive rows carry just `location`: those pages lost the posting's
 * text. `withInferredCanton` returns an in-memory copy with the canton its place
 * proves. ExpiredArchiveOwnerIndex gives that copy only the slugs no explicit
 * row claims, so what the explicit evidence publishes never changes. Crawler
 * guards and data writers never go through here.
 *
 * `resolveKnownJobCanton()` is not usable for this: it takes the first known
 * token, so "Wil SG" and "Buchs SG" become ZH. A page under the wrong canton is
 * worse than a placeholder, so anything short of one single canton is `null`.
 */
type ArchivedPlace = {
  canton?: unknown;
  location?: unknown;
  addressLocality?: unknown;
  postalCode?: unknown;
  streetAddress?: unknown;
  country?: unknown;
  countryCode?: unknown;
  addressCountry?: unknown;
  salaryCurrency?: unknown;
};
type ArchivedSlugs = ArchivedPlace & {
  previousSlugs?: unknown;
  previousSlugsByLocale?: unknown;
  previousSlugCantonByLocale?: unknown;
};

const SWISS_COUNTRY = /^(?:ch|che|schweiz|suisse|svizzera|svizra|switzerland)$/i;
const SWISS_POSTAL_CODE = /^(?:CH[- ]?)?(\d{4})$/i;

// "Muri bei Bern", "Hausen am Albis", "Villars-sur-Glâne": people and job
// boards write the first part alone.
const QUALIFIED_NAME = /^(.+?)[\s-](?:bei|b|am|an|im|in|ob|auf|unter|zu|sur|sous|près|de|du|des|d|en|sopra|sotto|di|del)[\s'.-].+$/i;

type PlaceIndex = {
  /** Short form of a compound official name -> cantons that have it. */
  shortForms: Map<string, Set<string>>;
  /** Either half of a double official name («Biel/Bienne») -> the double names that have it. */
  doubleNames: Map<string, Set<string>>;
  /** Official locality -> canton -> postal code. */
  postalCodes: Map<string, Map<string, string>>;
  /** Postal code -> cantons it serves. */
  cantonsByPostalCode: Map<string, Set<string>>;
};
let placeIndex: PlaceIndex | undefined;

function places(): PlaceIndex {
  if (placeIndex) return placeIndex;
  const shortForms: PlaceIndex['shortForms'] = new Map();
  const doubleNames: PlaceIndex['doubleNames'] = new Map();
  const postalCodes: PlaceIndex['postalCodes'] = new Map();
  const cantonsByPostalCode: PlaceIndex['cantonsByPostalCode'] = new Map();
  const addName = (name: string, canton: string): void => {
    const bare = name.replace(/\s*\([A-Z]{2}\)$/, '');
    const forms = bare.includes('/') ? bare.split('/') : [];
    for (const half of forms) {
      const key = normalizeCityKey(half);
      doubleNames.set(key, (doubleNames.get(key) ?? new Set<string>()).add(normalizeCityKey(bare)));
    }
    const qualified = QUALIFIED_NAME.exec(bare);
    if (qualified) forms.push(qualified[1]);
    for (const form of forms) {
      const key = normalizeCityKey(form);
      shortForms.set(key, (shortForms.get(key) ?? new Set<string>()).add(canton));
    }
  };
  for (const [canton, info] of Object.entries(municipalitiesFile.cantons)) {
    for (const name of info.municipalities) addName(name, canton);
  }
  for (const [canton, localities] of Object.entries(localitiesFile.cantons)) {
    for (const [name, rawPostalCode] of Object.entries(localities)) {
      addName(name, canton);
      const postalCode = String(rawPostalCode);
      const key = normalizeCityKey(name.replace(/\s*\([A-Z]{2}\)$/, ''));
      postalCodes.set(key, (postalCodes.get(key) ?? new Map<string, string>()).set(canton, postalCode));
      cantonsByPostalCode.set(postalCode, (cantonsByPostalCode.get(postalCode) ?? new Set<string>()).add(canton));
    }
  }
  // The locality list has one code per place: 8048 Zürich is only in this one.
  for (const [postalCode, [canton]] of Object.entries(postalCodeFile.postalCodes as Record<string, unknown[]>)) {
    const cantons = cantonsByPostalCode.get(postalCode) ?? new Set<string>();
    cantonsByPostalCode.set(postalCode, cantons.add(String(canton)));
  }
  placeIndex = { shortForms, doubleNames, postalCodes, cantonsByPostalCode };
  return placeIndex;
}

/** Every canton the bare name can mean. */
export function cantonsOfName(city: string): Set<string> {
  const key = normalizeCityKey(city);
  let owners = swissMunicipalityCantons(city, { includeOfficialLocalities: true });
  const municipalities = swissMunicipalityCantons(city);
  const postalCodes = places().postalCodes.get(key);
  // Dietikon (ZH) has a few addresses in AG under its own postal code: that is
  // one town across a border, not a homonym.
  if (owners.length > 1 && municipalities.length === 1 && postalCodes
    && owners.every((canton) => postalCodes.has(canton)) && new Set(postalCodes.values()).size === 1) {
    owners = municipalities;
  }
  // "Biel" alone is an official locality of VS only, yet it means Biel/Bienne.
  return new Set([...owners, ...(places().shortForms.get(key) ?? [])]);
}

const NO_NAMES: ReadonlySet<string> = new Set();

/** The double official names one half of which is `name`: «Biel» and «Bienne» -> «biel/bienne». */
export function doubleNamesWith(name: string): ReadonlySet<string> {
  return places().doubleNames.get(normalizeCityKey(name)) ?? NO_NAMES;
}

/** `written`: the location itself carries the canton or a Swiss postal code. */
type ProvenPlace = { city: string; canton: string; nameIsUnique: boolean; written: boolean };

// Border towns with a namesake abroad: the bare name alone proves nothing.
const FOREIGN_TWINS = new Set(['koblenz', 'rheinfelden', 'laufenburg', 'lindau', 'neuhausen', 'carona',
  'ponte tresa', 'freiburg'].map((name) => normalizeCityKey(name)));

function readPlace(raw: string): ProvenPlace | null {
  if (!raw || isSlashSeparatedMultiLocation(raw)) return null;
  const leadingPostalCode = /^(?:CH[- ]?)?(\d{4})\s+/i.exec(raw);
  const text = leadingPostalCode ? raw.slice(leadingPostalCode[0].length) : raw;
  const named = splitJobLocation(text, undefined).canton;
  const { city, conflict } = splitJobLocation(text, named);
  // Whatever is still attached to the name is not a Swiss canton or country:
  // "Rheinfelden (DE)", "Lugano (IT)", "Laufenburg (Baden)".
  if (conflict || !city || /[(),;|]/.test(city)) return null;
  const owners = cantonsOfName(city);
  // «2501 Biel»: the code in front says which of the two towns it is, also when
  // the locality list does not carry that very code.
  const byCode = leadingPostalCode ? cantonOfDoubleNamedLocality(city, leadingPostalCode[1]) : '';
  let canton: string;
  if (named) {
    // The written canton settles a homonym, but the place must exist there:
    // "Zürich, Bern" lists two cities, "Hybrid - SO" and "Remote, be" none.
    // `cantonNamedByLocation` rejects a company "AG" and two named cantons.
    if (cantonNamedByLocation(text) !== named || !owners.has(named)) return null;
    canton = named;
  } else if (byCode && owners.has(byCode)) {
    canton = byCode;
  } else {
    if (owners.size !== 1) return null;
    [canton] = owners;
  }
  if (leadingPostalCode && byCode !== canton
    && !places().cantonsByPostalCode.get(leadingPostalCode[1])?.has(canton)) return null;
  return { city, canton, nameIsUnique: owners.size === 1, written: Boolean(named || leadingPostalCode) };
}

// The archive repeats a few thousand distinct places over its rows.
const placeByText = new Map<string, ProvenPlace | null>();

function provenPlace(job: ArchivedPlace): ProvenPlace | null {
  const raw = String(job.location || job.addressLocality || '').trim();
  let place = placeByText.get(raw);
  if (place === undefined) {
    place = readPlace(raw);
    placeByText.set(raw, place);
  }
  if (!place) return null;
  // A foreign mark on any field outweighs a name Switzerland also has.
  for (const country of [job.country, job.countryCode, job.addressCountry]) {
    if (country && !(typeof country === 'string' && SWISS_COUNTRY.test(country.trim()))) return null;
  }
  if (job.salaryCurrency && job.salaryCurrency !== 'CHF') return null;
  if (/\((?!CH\))[A-Z]{2,3}\)\s*$/i.test(String(job.addressLocality ?? ''))
    && readPlace(String(job.addressLocality).trim())?.canton !== place.canton) return null;
  const postalCode = String(job.postalCode ?? '').trim();
  if (postalCode) {
    const swiss = SWISS_POSTAL_CODE.exec(postalCode);
    if (!swiss || (!places().cantonsByPostalCode.get(swiss[1])?.has(place.canton)
      && cantonOfDoubleNamedLocality(place.city, swiss[1]) !== place.canton)) return null;
  }
  // Any foreign mark already returned above: what is left in a country field or a currency is Swiss.
  const swissProof = place.written || Boolean(postalCode || job.salaryCurrency
    || job.country || job.countryCode || job.addressCountry);
  if (!swissProof && FOREIGN_TWINS.has(normalizeCityKey(place.city))) return null;
  return place;
}

/** The single canton the recorded place proves, or `null` when it is unknown, ambiguous or foreign. */
export function unambiguousArchivedCanton(job: ArchivedPlace): string | null {
  return provenPlace(job)?.canton ?? null;
}

/**
 * Verify the postcode written in the location line for page content. Older
 * archive rows may carry a constructed address from a different canton.
 * Route ownership still uses the original archive row.
 */
export function archivedPostalLocationCorrection(job: ArchivedPlace) {
  const writtenPostalCode = /^(?:CH[- ]?)?(\d{4})\s+/i.exec(String(job.location ?? '').trim())?.[1];
  const recordedCanton = String(job.canton ?? '').trim().toUpperCase();
  if (!writtenPostalCode || !recordedCanton || job.streetAddress) return null;

  const place = provenPlace({ ...job, postalCode: writtenPostalCode });
  if (!place || place.canton === recordedCanton) return null;
  return { canton: place.canton, postalCode: writtenPostalCode, locality: place.city };
}

const CANTON_SLUGS = cantonSlugFile.cantons as Record<string, Record<string, string> | undefined>;
// "wangen-bei-olten", "laufen-b-basel": the city only qualifies another place.
const QUALIFIER_BEFORE_CITY = /-(?:bei|b|am|an|im|ob|sur|sous|pres|de|di)$/;

/** Does the slug itself end in the row's place, in the row's canton? */
function slugNamesPlace(slug: string, place: ProvenPlace): boolean {
  const city = normalizeCitySlug(place.city);
  const localized = CANTON_SLUGS[place.canton] ?? {};
  const cantonNames = new Set([place.canton.toLowerCase(),
    ...['it', 'en', 'de', 'fr'].map((locale) => normalizeCitySlug(localized[locale] ?? ''))]);
  cantonNames.delete('');
  const endings = [...cantonNames].map((name) => `${city}-${name}`);
  if (place.nameIsUnique) endings.push(city);
  // Published leaves may end in a collision suffix: "-3e787204", "-uiy39n", "-2".
  const suffix = /-(?:[0-9a-f]{6,12}|(?=[a-z]*\d)[0-9a-z]{6}|\d{1,5})$/i;
  let leaf = slug.toLowerCase();
  for (let pass = 0; pass < 3; pass++) {
    for (const ending of endings) {
      if (leaf.endsWith(`-${ending}`) && !QUALIFIER_BEFORE_CITY.test(leaf.slice(0, -(ending.length + 1)))) return true;
    }
    if (!suffix.test(leaf)) return false;
    leaf = leaf.replace(suffix, '');
  }
  return false;
}

/** A recorded `canton`, valid or not, is evidence of its own. */
export function hasRecordedCanton(job: ArchivedPlace): boolean {
  return Boolean(String(job.canton ?? '').trim());
}

/**
 * A copy of the row with the canton its place proves, or `null` when the row
 * records a canton or proves none. Today's canton says nothing about where an
 * old alias was served, so the copy keeps only the aliases whose own slug names
 * the same place, or whose canton the archive recorded for that locale.
 */
export function withInferredCanton<T extends object>(job: T): T | null {
  const row = job as T & ArchivedSlugs;
  if (hasRecordedCanton(row)) return null;
  const place = provenPlace(row);
  if (!place) return null;
  const copy: T & ArchivedSlugs = { ...row, canton: place.canton };
  const named = new Map<unknown, boolean>();
  const namesPlace = (slug: unknown): boolean => {
    let result = named.get(slug);
    if (result === undefined) {
      result = typeof slug === 'string' && slugNamesPlace(slug, place);
      named.set(slug, result);
    }
    return result;
  };
  const byLocale = row.previousSlugsByLocale;
  if (byLocale && typeof byLocale === 'object') {
    const recorded = row.previousSlugCantonByLocale as Record<string, Record<string, unknown> | undefined> | undefined;
    copy.previousSlugsByLocale = Object.fromEntries(Object.entries(byLocale).map(([locale, slugs]) => [
      locale,
      Array.isArray(slugs)
        ? slugs.filter((slug) => namesPlace(slug) || Boolean(recorded?.[locale] && Object.hasOwn(recorded[locale], String(slug))))
        : slugs,
    ]));
  }
  // The flat list claims every locale: only the slug itself can prove that.
  if (Array.isArray(row.previousSlugs)) copy.previousSlugs = row.previousSlugs.filter(namesPlace);
  return copy;
}
