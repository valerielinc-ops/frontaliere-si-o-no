/**
 * jobLocationDisplay — one place that turns `(job.location, job.canton)` into
 * the "City (XX)" string every job surface prints.
 *
 * WHY IT EXISTS. Six surfaces independently wrote the same template —
 * `` `${job.location} (${job.canton})` `` — and none of them asked whether the
 * location ALREADY said which canton it was in. When it did, the reader got the
 * canton twice:
 *
 *   location "Lengnau (BE)"      + canton BE  ->  "Lengnau (BE) (BE)"
 *   location "Stein AG"          + canton AG  ->  "Stein AG (AG)"
 *   location "Möhlin, Aargau"    + canton AG  ->  "Möhlin, Aargau (AG)"
 *   location "Emmenbrücke (CH)"  + canton LU  ->  "Emmenbrücke (CH) (LU)"
 *
 * Measured on `data/jobs/by-crawler/*.json` @ origin/main 2026-08-19:
 * 1,804 of 27,590 jobs (6.5%) carry such a marker — 1,447 a full canton name
 * (coop-ticino 1,011, fust 168, emmi 99), 266 a bare code (clienia-ag 89,
 * migros-ticino 29), 27 a parenthesised code, 64 a country marker
 * (c-and-a-schweiz 58). The live page that started this
 * (`/cerca-lavoro-berna/masterdata-specialista-60-rado-watch-co-ltd-lengnau-be/`)
 * printed "Rado Watch Co. Ltd. · Lengnau (BE) (BE)".
 *
 * IT IS NOT A COSMETIC FIX ONLY. The same string feeds `<h1>`, `<title>`,
 * meta descriptions and JobPosting copy, so the duplication is indexed.
 *
 * NO IMPORTS, ON PURPOSE. `services/cantonList.ts` would be the natural place
 * for the name table, but it imports `data/canton-url-slugs.json`, and a module
 * that reaches into `data/` cannot be imported by a test running in a sparse
 * worktree (where `data/` is not materialised) — see CLAUDE.md, "ogni test che
 * importa un plugin e' rosso in worktree sparse e verde in CI". This file is
 * self-contained so `tests/job-location-display.test.ts` runs everywhere.
 *
 * `.mjs`, not `.ts`, ON PURPOSE too: the crawler parsers under `scripts/lib/`
 * that build `Arbeitsort: <city> (<canton>)` lines into job DESCRIPTIONS are
 * plain Node ESM and cannot import TypeScript, while `build-plugins/**.ts` and
 * `components/**.tsx` both already import `scripts/lib/*.mjs` (37 call sites).
 * One module reachable from all three is the only shape in which this logic
 * cannot be copy-pasted back apart.
 *
 * DISPLAY ONLY. NEVER BACKFILL THE STORED FIELD WITH THIS.
 * The obvious "completion" of this fix — rewrite `job.location` in the slices
 * so the marker is gone at rest — is measurably WRONG, and the measurement is
 * pinned in tests/job-location-display.test.ts so nobody has to rediscover it.
 * Run over the 2,348 marker-carrying locations on origin/main 2026-08-19,
 * against `isKnownSwissMunicipality()`:
 *
 *   BFS could not resolve it -> can after stripping :  1,980
 *   BFS could resolve it     -> CANNOT after        :     50
 *
 * Those 50 are the municipalities whose OFFICIAL name carries the canton
 * precisely because the bare name is ambiguous — Stein AG (vs Stein AR),
 * Kirchberg BE, Muri (AG), Oberwil BL, Rüti ZH, Hauterive (FR). `Stein AG`
 * resolves; `Stein` does not. Stripping at rest destroys their identity and
 * every downstream consumer that looks the city up — `sanitizeLocalityForRegion()`
 * in build-plugins/shared/jobPostingSchema.ts among them, which falls back to
 * the canton capital when the lookup fails. Consumers therefore keep reading
 * the RAW `job.location`; only the rendered string goes through here.
 *
 * KNOWN COLLISION, measured rather than assumed. `bare-code` strips a trailing
 * two-letter uppercase token, and `AG` is also the German company suffix
 * (Aktiengesellschaft). Across all 74 distinct bare-code shapes in the corpus,
 * 73 are the official disambiguating forms above and exactly one is the
 * collision: `XpertCenter AG` (3 jobs) — a company name sitting in the location
 * field, i.e. already-broken data, where the output `XpertCenter (AG)` is no
 * worse than the input `XpertCenter AG (AG)`. It is pinned in the tests so the
 * behaviour is visible rather than surprising, and `audit-job-locations.mjs`
 * reports the underlying junk location through `unknownCity`.
 *
 * THE CONFLICT CASE IS DELIBERATE. When the location's own marker disagrees
 * with `job.canton` — `Reinach (AG)` stamped `BL`, a real pair in the dataset —
 * this does NOT print both and does NOT overwrite one with the other. It prints
 * the location verbatim and reports `conflict`, because which of the two is
 * right is a DATA question no formatter can answer: dedicated crawlers stamp
 * the employer's home canton on every posting they emit (see the header of
 * `scripts/audit-job-locations.mjs`), so the field is often the wrong half.
 * `scripts/audit-job-locations.mjs` reports those; the formatter only refuses
 * to print a contradiction.
 */

import { foreignWorkSite, foreignWorkSiteLabel } from './foreign-work-sites.mjs';

/** Canonical ISO code → every spelling of the canton name we have seen in crawled locations. */
const CANTON_NAMES = Object.freeze(/** @type {Readonly<Record<string, readonly string[]>>} */ ({
  AG: ['Aargau', 'Argovie', 'Argovia'],
  AI: ['Appenzell Innerrhoden', 'Appenzell Rhodes-Intérieures', 'Appenzello Interno'],
  AR: ['Appenzell Ausserrhoden', 'Appenzell Rhodes-Extérieures', 'Appenzello Esterno'],
  BE: ['Bern', 'Berne', 'Berna'],
  BL: ['Basel-Landschaft', 'Basel-Land', 'Baselland', 'Bâle-Campagne', 'Basilea Campagna'],
  BS: ['Basel-Stadt', 'Bâle-Ville', 'Basilea Città', 'Basel City'],
  FR: ['Fribourg', 'Freiburg', 'Friburgo'],
  GE: ['Genève', 'Geneve', 'Genf', 'Ginevra', 'Geneva'],
  GL: ['Glarus', 'Glaris', 'Glarona'],
  GR: ['Graubünden', 'Graubunden', 'Grisons', 'Grigioni'],
  JU: ['Jura', 'Giura'],
  LU: ['Luzern', 'Lucerne', 'Lucerna'],
  NE: ['Neuchâtel', 'Neuchatel', 'Neuenburg'],
  NW: ['Nidwalden', 'Nidwald', 'Nidvaldo'],
  OW: ['Obwalden', 'Obwald', 'Obvaldo'],
  SG: ['St. Gallen', 'St.Gallen', 'Sankt Gallen', 'Saint-Gall', 'San Gallo'],
  SH: ['Schaffhausen', 'Schaffhouse', 'Sciaffusa'],
  SO: ['Solothurn', 'Soleure', 'Soletta'],
  SZ: ['Schwyz', 'Svitto'],
  TG: ['Thurgau', 'Thurgovie', 'Turgovia'],
  TI: ['Ticino', 'Tessin'],
  UR: ['Uri'],
  VD: ['Vaud', 'Waadt'],
  VS: ['Valais', 'Wallis', 'Vallese'],
  ZG: ['Zug', 'Zoug', 'Zugo'],
  ZH: ['Zürich', 'Zurich', 'Zurigo', 'Zuerich'],
}));

const CANTON_CODES = new Set(Object.keys(CANTON_NAMES));
const CANTON_NAME_TAILS = Object.entries(CANTON_NAMES)
  .flatMap(([, values]) => values)
  .sort((a, b) => b.length - a.length);

/** Country markers that say "Switzerland" and therefore never add information to a canton line. */
const COUNTRY_NAMES = [
  'Switzerland', 'Schweiz', 'Suisse', 'Svizzera', 'Svizra', 'Helvetia',
];
const COUNTRY_CODES = new Set(['CH', 'CHE', 'SUI']);

/** Name (folded) → canton code. Built once. */
const NAME_TO_CODE = (() => {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const [code, names] of Object.entries(CANTON_NAMES)) {
    for (const name of names) map.set(fold(name), code);
  }
  return map;
})();

/**
 * Case- and diacritic-insensitive key. `Zürich`, `Zurich` and `ZÜRICH` are the
 * same token to a crawler that scraped three different pages.
 */
/**
 * @param {string} s
 * @returns {string}
 */
function fold(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Official locality names observed with the bare `AG` suffix in generated
 * locations. Keep this allowlist narrow: `AG` is also the company suffix
 * Aktiengesellschaft, so an arbitrary head such as `XpertCenter AG` is not
 * evidence that the location is in Aargau.
 */
const VERIFIED_BARE_AG_LOCALITIES = new Set([
  'Buchs', 'Brugg', 'Bremgarten', 'Dättwil', 'Lengnau', 'Muri',
  'Reinach', 'Staufen', 'Stein', 'Veltheim', 'Wohlen',
].map(fold));

/**
 * What kind of redundant marker the location carried.
 *   · `paren-code`  — `Lengnau (BE)`, a parenthesised canton code
 *   · `bare-code`   — `Stein AG`, a bare trailing canton code
 *   · `canton-name` — `Möhlin, Aargau`, the canton spelled out
 *   · `country`     — `Emmenbrücke (CH)`, `Geneva, Switzerland`
 * @typedef {'paren-code' | 'bare-code' | 'canton-name' | 'country'} LocationRedundancy
 */

/**
 * @typedef {object} JobLocationParts
 * @property {string} city The location with every redundant marker removed. Never empty when the input was not.
 * @property {string | null} canton The canton code to show in parentheses, or `null` when nothing should be
 *   appended — either there is no canton, or the location contradicts it.
 * @property {LocationRedundancy[]} stripped Markers found and stripped, outermost first. Empty when already clean.
 * @property {boolean} conflict True when the location named a canton that is NOT `job.canton`. The city is
 *   returned verbatim and `canton` is `null`: two contradicting codes on one line help nobody, and picking a
 *   winner is a data decision, not a display one.
 */

/** Trailing `(XXX)` group, e.g. `Lengnau (BE)` → `BE`. */
const PAREN_TAIL = /^(.*?)[\s,]*\(\s*([^()]{1,40}?)\s*\)\s*$/;
/** Trailing token after a comma / slash / dash / space, e.g. `Möhlin, Aargau` → `Aargau`. */
const SEP_TAIL = /^(.*?)\s*[,/–—-]\s*([^,/–—-]{1,30})\s*$/;
/** Trailing bare uppercase code, e.g. `Stein AG` → `AG`. Uppercase only: `Stein Am` must not match. */
const BARE_CODE_TAIL = /^(.*\S)\s+([A-Z]{2,3})\s*$/;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The generic separator regex deliberately treats `-` as a separator. That
 * means it cannot peel a named canton containing a hyphen, such as
 * `Basel-Landschaft`. Keep this narrow fallback tied to known canton names,
 * so arbitrary hyphenated location text is not mistaken for a marker.
 */
function cantonNameTail(city) {
  for (const name of CANTON_NAME_TAILS) {
    const match = new RegExp(
      `^(.*?)(?:[,/\\s–—-])\\s*(${escapeRegExp(name)})\\s*$`,
      'i',
    ).exec(city);
    if (match?.[1]?.trim()) return { head: match[1], tail: match[2] };
  }
  return null;
}

/** Classify a candidate tail token. `null` when it carries information we must keep. */
/**
 * @param {string} token
 * @returns {{ kind: LocationRedundancy, code: string | null } | null}
 */
function classifyTail(token) {
  const raw = token.trim();
  if (!raw) return null;
  const folded = fold(raw);
  const upper = raw.toUpperCase();

  if (COUNTRY_CODES.has(upper) || COUNTRY_NAMES.some((n) => fold(n) === folded)) {
    return { kind: 'country', code: null };
  }
  if (raw.length <= 3 && CANTON_CODES.has(upper)) {
    return { kind: 'paren-code', code: upper };
  }
  const named = NAME_TO_CODE.get(folded);
  if (named) return { kind: 'canton-name', code: named };
  return null;
}

/**
 * A source-backed location list such as `Biel / Solothurn / Mittelland` is a
 * multi-site region, not a single city. Treat only a spaced-slash list as
 * such: bilingual aliases like `Biel/Bienne` remain usable city labels, and
 * markup/URL fragments remain audit findings instead of being hidden here.
 *
 * @param {unknown} location
 * @returns {boolean}
 */
export function isSlashSeparatedMultiLocation(location) {
  const value = String(location || '').trim();
  if (!value || /https?:\/\//i.test(value) || /[<>{}|]/.test(value)) return false;
  const parts = value.split(/\s+\/\s+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every((part) => {
    const words = part.split(/\s+/).filter(Boolean);
    return words.length <= 3 && /\p{L}/u.test(part);
  });
}

/**
 * A comma/slash-separated source label that names multiple cantons is an
 * aggregate region, not a single canton marker. For example,
 * `Graubünden, Thurgau, Zürich` is a valid multi-site label whose stored
 * canton identifies the crawler's primary region; peeling only the final
 * `Zürich` would manufacture a false conflict.
 *
 * @param {unknown} location
 * @returns {boolean}
 */
function hasMultipleExplicitCantonSegments(location) {
  const codes = new Set();
  // Keep this separator family aligned with SEP_TAIL: an en/em dash is also
  // a valid source-list separator and must not be peeled as one canton tail.
  for (const segment of String(location || '').split(/[,;/|–—-]/)) {
    const token = fold(segment);
    if (CANTON_CODES.has(token.toUpperCase())) codes.add(token.toUpperCase());
    const named = NAME_TO_CODE.get(token);
    if (named) codes.add(named);
  }
  return codes.size > 1;
}

/**
 * Split a job location into the parts a UI should print.
 *
 * Pure, allocation-light and safe on anything: an empty location yields an
 * empty city, and a location that is nothing BUT a marker is returned unchanged
 * (`Ticino` stays `Ticino`; stripping it would leave the reader with no place).
 */
/**
 * @param {string | null | undefined} location
 * @param {string | null | undefined} canton
 * @returns {JobLocationParts}
 */
export function splitJobLocation(location, canton) {
  const cantonCode = String(canton || '').trim().toUpperCase();
  const validCanton = CANTON_CODES.has(cantonCode) ? cantonCode : null;
  let city = String(location || '').trim();
  /** @type {LocationRedundancy[]} */
  const stripped = [];
  let conflict = false;

  // A source-backed multi-site label must stay intact. It is not safe to
  // interpret its final canton token as the one canton for the whole posting.
  if (hasMultipleExplicitCantonSegments(city)) {
    return { city, canton: validCanton, stripped, conflict: false };
  }

  // Peel markers off the tail, outermost first. Bounded: a location cannot
  // carry more markers than it has separators, and 4 is far past anything
  // observed ("Geneva, GENEVA, Switzerland" peels twice).
  for (let pass = 0; pass < 4; pass += 1) {
    /** @type {string | null} */
    let head = null;
    /** @type {string | null} */
    let tail = null;
    /** @type {LocationRedundancy | null} */
    let kindHint = null;

    const paren = PAREN_TAIL.exec(city);
    if (paren) {
      [, head, tail] = paren;
    } else {
      const sep = SEP_TAIL.exec(city);
      if (sep) {
        [, head, tail] = sep;
      } else {
        const bare = BARE_CODE_TAIL.exec(city);
        if (bare) {
          [, head, tail] = bare;
          kindHint = 'bare-code';
        }
      }
    }
    if (head === null || tail === null) break;
    // A marker is only redundant when something is left to name the place.
    if (!head.trim()) break;

    const classified = classifyTail(tail);
    if (!classified) break;

    if (classified.code && validCanton && classified.code !== validCanton) {
      // The location names a different canton than the field. Stop here and
      // report it; do not strip, do not append. Crawlers that must not emit
      // this pair call preferLocationEncodedCanton — picking a winner here
      // would hide the data bug on every surface that only prints the line.
      conflict = true;
      break;
    }
    if (classified.code && !validCanton) {
      // No usable canton field, but the location carries one — keep it as the
      // canton and drop it from the city so the caller prints it once.
      stripped.push(kindHint ?? classified.kind);
      city = head.trim();
      return { city, canton: classified.code, stripped, conflict: false };
    }

    stripped.push(kindHint ?? classified.kind);
    city = head.trim();
  }

  return { city, canton: conflict ? null : validCanton, stripped, conflict };
}

/**
 * Swiss canton the location string itself names — `Reinach (AG)`, `Stein AG`,
 * `Büren an der Aare, Bern`. `null` when it names none, or two different ones
 * (`Obwalden/Nidwalden`). Independent of `job.canton`.
 *
 * @param {string | null | undefined} location
 * @returns {string | null}
 */
function cantonLocationEvidence(location) {
  let city = String(location || '').trim();
  if (!city) return { code: null, ambiguous: false };

  const namedCantons = new Set();
  let ambiguousBareAg = false;

  for (let pass = 0; pass < 4; pass += 1) {
    /** @type {string | null} */
    let head = null;
    /** @type {string | null} */
    let tail = null;
    /** @type {LocationRedundancy | null} */
    let kindHint = null;

    const paren = PAREN_TAIL.exec(city);
    if (paren) {
      [, head, tail] = paren;
    } else {
      const sep = SEP_TAIL.exec(city);
      if (sep) {
        [, head, tail] = sep;
      } else {
        const bare = BARE_CODE_TAIL.exec(city);
        if (bare) {
          [, head, tail] = bare;
          kindHint = 'bare-code';
        }
      }
    }
    if (head === null || tail === null) {
      const named = cantonNameTail(city);
      if (named) {
        ({ head, tail } = named);
        kindHint = 'canton-name';
      }
    }
    if (head === null || tail === null) break;
    if (!head.trim()) break;

    let classified = classifyTail(tail);
    if (!classified) {
      const named = cantonNameTail(city);
      if (named) {
        ({ head, tail } = named);
        kindHint = 'canton-name';
        classified = classifyTail(tail);
      }
    }
    if (!classified) break;

    if (classified.code) {
      // `AG` is both Aargau and the German company suffix Aktiengesellschaft.
      // This helper has no source/company evidence, so a bare `XpertCenter AG`
      // must not be allowed to overwrite a crawler canton. Explicit markers
      // such as `(AG)` remain trustworthy for display and reconciliation.
      const isBareAg = (kindHint ?? classified.kind) === 'bare-code' && classified.code === 'AG';
      // Coop's regional labels use the same official locality followed by the
      // canton code, e.g. "Region Muri AG". The prefix is source metadata,
      // not part of the locality, so keep the narrow AG allowlist while
      // accepting that one measured wrapper instead of treating the code as
      // the company suffix "Aktiengesellschaft".
      const bareAgLocality = head.replace(/^region\s+/i, '').trim();
      const isVerifiedBareAg = isBareAg && VERIFIED_BARE_AG_LOCALITIES.has(fold(bareAgLocality));
      if (isBareAg && !isVerifiedBareAg) {
        ambiguousBareAg = true;
      } else {
        namedCantons.add(classified.code);
      }

      // A separator can put a second explicit canton in the peeled head,
      // e.g. `Obwalden/Nidwalden`. Record it before peeling further so a
      // location with distinct canton markers is never reduced to the tail.
      const headClassified = classifyTail(head.trim());
      if (headClassified?.code) namedCantons.add(headClassified.code);
    }

    city = head.trim();
  }

  const ambiguous = ambiguousBareAg || namedCantons.size > 1;
  return {
    code: ambiguous || namedCantons.size !== 1 ? null : [...namedCantons][0],
    ambiguous,
  };
}

export function cantonNamedByLocation(location) {
  return cantonLocationEvidence(location).code;
}

/**
 * Canton a crawler should stamp. A location that already names a real Swiss
 * canton wins over a conflicting `job.canton` — the `"Reinach (AG)"` stamped
 * `BL` class. Display still reports `conflict` without picking a winner.
 *
 * @param {string | null | undefined} location
 * @param {string | null | undefined} stampedCanton
 * @returns {string} a 2-letter code, or `''` when no safe winner exists
 */
export function preferLocationEncodedCanton(location, stampedCanton) {
  const evidence = cantonLocationEvidence(location);
  if (evidence.ambiguous) return '';
  if (evidence.code) return evidence.code;
  const stamped = String(stampedCanton || '').trim().toUpperCase();
  return CANTON_CODES.has(stamped) ? stamped : '';
}

/**
 * The display string: `"Lengnau (BE)"`, never `"Lengnau (BE) (BE)"`.
 *
 * Falls back gracefully: no canton → just the city; no city → just the canton
 * in parentheses is meaningless, so the empty string.
 */
/**
 * @param {string | null | undefined} location
 * @param {string | null | undefined} canton
 * @param {string} [locale] used only for a work site abroad, to name the country
 * @returns {string}
 */
export function formatJobLocation(location, canton, locale) {
  // A town abroad has no canton, whatever the record files it under.
  const abroad = foreignWorkSite(location);
  if (abroad) return foreignWorkSiteLabel(abroad, locale);
  const { city, canton: code } = splitJobLocation(location, canton);
  if (!city) return code ? code : '';
  return code ? `${city} (${code})` : city;
}

/**
 * Audit hook: what (if anything) is wrong with this pair, without formatting it.
 * `null` when the location is already clean.
 */
/**
 * @param {string | null | undefined} location
 * @param {string | null | undefined} canton
 * @returns {{ redundancy: LocationRedundancy[], conflict: boolean } | null}
 */
export function jobLocationRedundancy(location, canton) {
  const parts = splitJobLocation(location, canton);
  if (!parts.stripped.length && !parts.conflict) return null;
  return { redundancy: parts.stripped, conflict: parts.conflict };
}

/** The 26 codes this module recognises. Exported so audits cannot drift onto a different list. */
export const KNOWN_CANTON_CODES = CANTON_CODES;
