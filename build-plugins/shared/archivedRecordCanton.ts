import municipalitiesFile from '../../data/canton-municipalities.json';
import localitiesFile from '../../data/swiss-locality-postal-codes.json';
import {
  cantonNamedByLocation, isSlashSeparatedMultiLocation, splitJobLocation,
} from '../../scripts/lib/job-location-display.mjs';
import { resolveSwissPostalCodeCanton } from '../../scripts/lib/swiss-locality-directory.mjs';
import { swissMunicipalityCantons } from '../../scripts/lib/target-swiss-locations.mjs';
import { normalizeCityKey } from './cantonResolvers.mjs';

/**
 * Canton of an archived row, in memory, for the site build only.
 *
 * Route claims and page emission accept only an explicit `canton` (#22589),
 * and most archive rows carry just `location`: those pages lost the posting's
 * text. Filling the field once, where the build reads the archive, lets claims,
 * ownership index, disk overflow and emission see the same evidence without an
 * option threaded through each of them. Crawler guards and data writers never
 * go through here: for them a missing `canton` stays missing.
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
};

// The archive repeats a few thousand distinct places over its rows.
const cantonByPlace = new Map<string, string | null>();

// "Muri bei Bern", "Hausen am Albis", "Villars-sur-Glâne": people and job
// boards write the first part alone.
const QUALIFIED_NAME = /^(.+?)[\s-](?:bei|b|am|an|im|in|ob|auf|unter|zu|sur|sous|près|de|du|des|d|en|sopra|sotto|di|del)[\s'.-].+$/i;

type PlaceIndex = {
  /** Short form of a compound official name -> cantons that have it. */
  shortForms: Map<string, Set<string>>;
  /** Official locality -> canton -> postal code. */
  postalCodes: Map<string, Map<string, string>>;
};
let placeIndex: PlaceIndex | undefined;

function places(): PlaceIndex {
  if (placeIndex) return placeIndex;
  const shortForms: PlaceIndex['shortForms'] = new Map();
  const postalCodes: PlaceIndex['postalCodes'] = new Map();
  const addName = (name: string, canton: string): void => {
    const bare = name.replace(/\s*\([A-Z]{2}\)$/, '');
    const forms = bare.includes('/') ? bare.split('/') : [];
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
    for (const [name, postalCode] of Object.entries(localities)) {
      addName(name, canton);
      const key = normalizeCityKey(name.replace(/\s*\([A-Z]{2}\)$/, ''));
      postalCodes.set(key, (postalCodes.get(key) ?? new Map<string, string>()).set(canton, String(postalCode)));
    }
  }
  placeIndex = { shortForms, postalCodes };
  return placeIndex;
}

/** Every canton the bare name can mean. */
function cantonsOfName(city: string): Set<string> {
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

function cantonOfPlace(raw: string): string | null {
  if (isSlashSeparatedMultiLocation(raw)) return null;
  const { city, canton: tail } = splitJobLocation(raw, undefined);
  const owners = cantonsOfName(city.replace(/^\d{4}\s+/, ''));
  if (tail) {
    // The named canton wins over homonyms, unless the place exists only in
    // another one: "Zürich, Bern" lists two cities. `cantonNamedByLocation`
    // rejects a company "AG" and two different named cantons.
    if (cantonNamedByLocation(raw) !== tail) return null;
    return owners.size === 0 || owners.has(tail) ? tail : null;
  }
  return owners.size === 1 ? [...owners][0] : null;
}

/** The single canton the recorded place proves, or `null` when it is unknown or ambiguous. */
export function unambiguousArchivedCanton(job: ArchivedPlace): string | null {
  const raw = String(job.location || job.addressLocality || '').trim();
  if (!raw) return null;
  const postalCode = String(job.postalCode ?? '').trim();
  const key = `${raw}\u0000${postalCode}`;
  let canton = cantonByPlace.get(key);
  if (canton === undefined) {
    canton = cantonOfPlace(raw);
    const postalCanton = canton ? resolveSwissPostalCodeCanton(postalCode) : '';
    if (postalCanton && postalCanton !== canton) canton = null;
    cantonByPlace.set(key, canton);
  }
  return canton;
}

/**
 * The row itself, or a copy with the proven canton. A `canton` already recorded,
 * valid or not, is evidence of its own and is never replaced.
 */
export function withArchivedCanton<T extends object>(job: T): T {
  if (!job || typeof job !== 'object') return job;
  const row = job as T & ArchivedPlace;
  if (row.canton !== undefined && row.canton !== null && String(row.canton).trim()) return job;
  const canton = unambiguousArchivedCanton(row);
  return canton ? { ...job, canton } : job;
}
