import MUNICIPALITY_DATA from '../../data/canton-municipalities.json' with { type: 'json' };
import SWISS_LOCALITY_POSTAL_CODES from '../../data/swiss-locality-postal-codes.json' with { type: 'json' };
import { ALL_CANTON_CODES, TARGET_CANTONS, SWISS_CANTONS, isTargetCanton } from './crawler-location-config.mjs';

// ─── Text normalization ────────────────────────────────────────────────────

function normalizeSpace(value = '') {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeToken(value = '') {
  return normalizeSpace(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// One location is compared with the 26 cantons in a row.
let lastLocationText = '';
let lastLocationNormalized = '';

export function normalizeSwissTargetLocationText(text = '') {
  if (typeof text !== 'string') return normalizeToken(text);
  if (text !== lastLocationText) {
    lastLocationNormalized = normalizeToken(text);
    lastLocationText = text;
  }
  return lastLocationNormalized;
}

// MUNICIPALITY_DATA is a static JSON import (see top of file) — this makes
// the module bundleable for BOTH Node execution (standalone `scripts/*.mjs`
// crawlers) AND the browser client build. `jobPostingSchema.ts` (which
// re-exports through here) is shared with `services/seoService.ts` for
// runtime SPA JSON-LD injection, so this file is reachable from Rollup's
// CLIENT bundle graph, not just Node-side build plugins. The previous
// `fs.readFileSync(dirname(fileURLToPath(...)))` approach needed Node's
// `fs`/`path`/`url` builtins, which Rollup cannot provide when bundling for
// the browser target — surfaced as a closeBundle-time Rollup failure
// 2026-07-26 ("'dirname' is not exported by '__vite-browser-external'"),
// masked for ~2 days by an unrelated build-race bug that failed earlier in
// the pipeline (see docs/AGENTS-HISTORY.md#spa-bundle-resolver-static-filenames).
// Same JSON-import convention already used by build-plugins/fiscalMunicipalityData.ts,
// build-plugins/healthFacilitiesData.ts, and scripts/lib/events-utils.mjs.

// ─── Ambiguous municipality tokens ─────────────────────────────────────────
// A few real Swiss municipalities have single-word names that, after accent
// stripping + lower-casing, collide with common words that routinely appear in
// ordinary job-posting prose (especially worldwide retail listings). Matching
// such a bare word as a standalone Swiss location token produces false
// positives — e.g. "Retail Sales" → Sâles (FR), "concise job description" →
// Concise (VD), "tennis court" / "in short, …" → Court (BE) — letting foreign
// jobs leak into the Switzerland-only board (Swatch Group US "Keyholder" leak,
// 2026-06-17: 50+ US/AU/UK jobs stamped canton=TI because "sales" matched
// Sâles).
//
// These tokens are excluded from the city-token sets below, so the bare word
// alone no longer classifies a job as Swiss. A genuine job in one of these
// villages is still recognised via OTHER signals (canton name "Fribourg" /
// "Vaud" / "Bern", "Switzerland", a 4-digit postal code, the "(FR)" canton
// code, or a multi-word locality). The villages are tiny and well outside the
// Ticino-frontaliere target, so the trade-off is safe.
//
// Criterion: single-word BFS token that is also a common EN/FR/DE/IT word
// frequently present in job descriptions. Regenerate candidates by
// cross-checking the BFS tokens against a dictionary; confirm each by hand
// before adding (do NOT add distinctive town names like Locarno/Sion/Bern, and
// note `Fully` (VS) is asserted by tests/target-swiss-locations.test.ts).
export const AMBIGUOUS_LOCATION_WORD_TOKENS = new Set([
  'sales',   // Sâles (FR)
  'concise', // Concise (VD)
  'court',   // Court (BE)
  'plan',    // Plan-les-Ouates (GE) — common job-prose word
]);

// BFS disambiguates same-name municipalities across cantons with a trailing
// "(XX)" canton-code suffix (e.g. "Villeneuve (VD)" — a homonym exists
// elsewhere). normalizeToken() strips the parens but keeps the letters, so
// only the two-word disambiguated form ("villeneuve vd") is ever registered —
// a location string carrying just the bare city name ("Villeneuve", no canton
// suffix) silently fails findSwissCityInText/isKnownSwissCity. ~150 BFS
// entries share this "(XX)"-suffix pattern; most (Roche, Berg, Stein, Au, Mex,
// Muri, Wil, Grub, ...) collide with common EN/FR/DE/IT words or well-known
// Swiss company names (Roche) and would reopen the exact false-positive class
// AMBIGUOUS_LOCATION_WORD_TOKENS was built to close (Swatch Group "Sâles"
// leak) — so they are NOT blanket-registered. Only hand-vetted, low-collision
// bare forms go here, one at a time, same discipline as
// AMBIGUOUS_LOCATION_WORD_TOKENS above.
const DISAMBIGUATED_BARE_CITY_ALIASES = new Set([
  'villeneuve', // Villeneuve (VD) — distinctive proper noun, negligible collision risk
]);

// The BFS municipality snapshot intentionally contains communes only. The
// Swiss Post/swisstopo directory additionally contains official localities and
// former-commune names used by employers (Emmenbrücke, Niederurnen, Turgi,
// Heerbrugg, Ilanz, …). Keep that second registry canton-scoped: a name such
// as Nussbaumen or Wohlen is not safe without the record's canton.
const _officialLocalityTokensByCanton = new Map();
const _officialLocalityCantonsByToken = new Map();
const _officialLocalityNameByToken = new Map();
const _officialDisambiguatedBareTokens = new Set();
for (const [code, entries] of Object.entries(SWISS_LOCALITY_POSTAL_CODES.cantons || {})) {
  const all = new Set();
  for (const name of Object.keys(entries || {})) {
    const token = normalizeToken(name);
    if (!token) continue;
    all.add(token);
    const disambiguated = name.match(/^(.+?)\s*\(([a-z]{2})\)$/i);
    if (disambiguated) {
      const bare = normalizeToken(disambiguated[1]);
      if (bare) {
        all.add(bare);
        _officialDisambiguatedBareTokens.add(bare);
      }
    }
    if (!_officialLocalityCantonsByToken.has(token)) _officialLocalityCantonsByToken.set(token, new Set());
    _officialLocalityCantonsByToken.get(token).add(code);
    if (!_officialLocalityNameByToken.has(token)) _officialLocalityNameByToken.set(token, name);
    if (disambiguated) {
      const bare = normalizeToken(disambiguated[1]);
      if (bare) {
        if (!_officialLocalityCantonsByToken.has(bare)) _officialLocalityCantonsByToken.set(bare, new Set());
        _officialLocalityCantonsByToken.get(bare).add(code);
        if (!_officialLocalityNameByToken.has(bare)) _officialLocalityNameByToken.set(bare, disambiguated[1].trim());
      }
    }
  }
  _officialLocalityTokensByCanton.set(code, all);
}

function getOfficialLocalityTokens(cantonCode, { includeAmbiguous = false } = {}) {
  const all = _officialLocalityTokensByCanton.get(cantonCode) || new Set();
  if (includeAmbiguous) return all;
  return new Set([...all].filter((token) =>
    !AMBIGUOUS_LOCATION_WORD_TOKENS.has(token)
    && !_officialDisambiguatedBareTokens.has(token)));
}

const _uniqueOfficialLocalityTokens = new Set(
  [..._officialLocalityCantonsByToken.entries()]
    .filter(([token, cantons]) =>
      cantons.size === 1
      && !_officialDisambiguatedBareTokens.has(token)
      && !AMBIGUOUS_LOCATION_WORD_TOKENS.has(token))
    .map(([token]) => token),
);

/**
 * Get all city tokens (municipalities + aliases) for a canton.
 * Cached per canton code for performance.
 */
const _cantonCityTokensCache = new Map();

function getCantonCityTokens(cantonCode) {
  if (_cantonCityTokensCache.has(cantonCode)) return _cantonCityTokensCache.get(cantonCode);

  const entry = MUNICIPALITY_DATA.cantons?.[cantonCode];
  const municipalities = entry?.municipalities || [];
  const aliases = entry?.aliases || [];
  const all = [...new Set([...municipalities, ...aliases])];
  const tokens = new Set();
  for (const city of all) {
    const token = normalizeToken(city);
    if (!token || AMBIGUOUS_LOCATION_WORD_TOKENS.has(token)) continue;
    tokens.add(token);

    const disambiguated = city.match(/^(.+?)\s*\([a-z]{2}\)$/i);
    if (disambiguated) {
      const bareToken = normalizeToken(disambiguated[1]);
      if (bareToken && DISAMBIGUATED_BARE_CITY_ALIASES.has(bareToken)) tokens.add(bareToken);
    }
  }

  const result = [...tokens];
  _cantonCityTokensCache.set(cantonCode, result);
  return result;
}

// Normalized form of every raw BFS municipality/alias that belongs to canton
// `cantonCode`; a "<City> (XX)" suffix is stripped when present. These tokens
// are keyed by that canton alone — NOT folded into the global sets above.
// Registering "küsnacht" globally would
// reopen the cross-canton collision class DISAMBIGUATED_BARE_CITY_ALIASES
// exists to avoid (Roche/Berg/Stein/Au/... colliding across cantons or with
// common words in free text). But once a caller already knows the job's
// canton (`job.canton`/`region`, e.g. `sanitizeLocalityForRegion`), there is
// no ambiguity left to resolve: "Küsnacht" inside canton ZH can only mean
// Küsnacht (ZH). Used by the `cantonHint` param of isKnownSwissCity/
// isKnownSwissMunicipality below — see #6147.
const _cantonScopedBareTokensCache = new Map();

function getCantonScopedBareTokens(cantonCode) {
  if (_cantonScopedBareTokensCache.has(cantonCode)) return _cantonScopedBareTokensCache.get(cantonCode);

  const entry = MUNICIPALITY_DATA.cantons?.[cantonCode];
  const municipalities = entry?.municipalities || [];
  const aliases = entry?.aliases || [];
  // Track which distinct BFS entries produce each bare token before
  // committing anything to the returned Set. Two DIFFERENT municipalities
  // in the SAME canton could in principle share a bare name (BFS
  // disambiguates "<City> (XX)" against homonyms elsewhere in the country,
  // not against siblings in the same canton) — a plain `tokens.add()` would
  // silently collapse that onto "exists" with no way to tell which comune a
  // caller meant. No such collision exists in the current BFS snapshot
  // (verified one-shot across all 26 cantons, #6621), but if one is ever
  // introduced by a future data refresh, exclude the ambiguous token rather
  // than let it resolve to an arbitrary one of the two — same discipline as
  // AMBIGUOUS_LOCATION_WORD_TOKENS above. Regression-guarded by
  // tests/swiss-municipality-whitelist.test.ts.
  const sourcesByToken = new Map();
  const canonicalTokens = new Set();
  const addSource = (city) => {
    const disambiguated = city.match(/^(.+?)\s*\([a-z]{2}\)$/i);
    const bareToken = normalizeToken(disambiguated?.[1] || city);
    // A raw municipality that is ambiguous in prose is authoritative here:
    // the caller already supplied the canton and therefore disambiguated it.
    if (!bareToken) return '';
    if (!sourcesByToken.has(bareToken)) sourcesByToken.set(bareToken, new Set());
    sourcesByToken.get(bareToken).add(city);
    return bareToken;
  };
  for (const city of municipalities) {
    const bareToken = addSource(city);
    if (bareToken) canonicalTokens.add(bareToken);
  }
  for (const alias of aliases) {
    const bareToken = normalizeToken(alias.match(/^(.+?)\s*\([a-z]{2}\)$/i)?.[1] || alias);
    // A translated/spelling alias such as `Zurich` for the canonical
    // municipality `Zürich` is the same municipality after normalization. It
    // must not manufacture an intra-canton collision and make the source
    // unusable for callers that require exactly one canton. Distinct
    // municipalities still remain separate sources and stay fail-closed.
    if (canonicalTokens.has(bareToken)) continue;
    addSource(alias);
  }

  const tokens = new Set();
  for (const [bareToken, sources] of sourcesByToken) {
    if (sources.size > 1) continue; // ambiguous within this canton — no safe single match
    tokens.add(bareToken);
  }

  _cantonScopedBareTokensCache.set(cantonCode, tokens);
  return tokens;
}

// ─── Backward-compatible exports (used by existing tests) ──────────────────

export const TICINO_MUNICIPALITIES = MUNICIPALITY_DATA.cantons?.TI?.municipalities || [];
export const GRIGIONI_MUNICIPALITIES = MUNICIPALITY_DATA.cantons?.GR?.municipalities || [];
export const TICINO_CITIES = [...new Set([...TICINO_MUNICIPALITIES, ...(MUNICIPALITY_DATA.cantons?.TI?.aliases || [])])];
export const GRIGIONI_CITIES = [...new Set([...GRIGIONI_MUNICIPALITIES, ...(MUNICIPALITY_DATA.cantons?.GR?.aliases || [])])];

// ─── Static tokens per canton (regions, sub-regions, demonyms) ─────────────
// These are NOT city names — they're geographic/cultural terms that identify a
// canton. City names come from the BFS JSON. Canton official names come from
// SWISS_CANTONS in crawler-location-config.mjs.

const CANTON_STATIC_TOKENS = {
  TI: [
    'cantone ticino', 'canton ticino', 'canton tessin',
    'mendrisiotto', 'sopraceneri', 'sottoceneri',
    'leventina', 'vallemaggia', 'gambarogno', 'verzasca',
    'svizzera italiana',
  ],
  GR: [
    'engadina', 'engadin', 'mesolcina', 'calanca',
    'grigioni italiano', 'valposchiavo', 'bassa mesolcina',
  ],
  VS: [
    'haut-valais', 'bas-valais', 'oberwallis',
    'chablais valaisan', 'val d herens', 'val d anniviers',
    'saastal', 'lotschental', 'simplon', 'val de bagnes',
  ],
};

export const TICINO_STATIC_TOKENS = [
  ...(SWISS_CANTONS.TI?.names || []),
  ...(CANTON_STATIC_TOKENS.TI || []),
];

export const GRIGIONI_STATIC_TOKENS = [
  ...(SWISS_CANTONS.GR?.names || []),
  ...(CANTON_STATIC_TOKENS.GR || []),
];

// ─── Border proximity keywords (Italian border towns near TI) ──────────────

export const BORDER_PROXIMITY_KEYWORDS = [
  'como',
  'varese',
  'lecco',
  'novara',
  'domodossola',
  'saronno',
  'gallarate',
  'busto arsizio',
  'provincia di como',
  'provincia di varese',
];

// Border proximity keywords per canton (French border for VS)
const BORDER_PROXIMITY_BY_CANTON = {
  TI: BORDER_PROXIMITY_KEYWORDS,
  VS: [
    'haute-savoie', 'evian', 'thonon', 'saint-julien',
    'pays du leman', 'chablais francais',
  ],
};

// ─── Token matching ────────────────────────────────────────────────────────

// Every text here is normalized: words of [a-z0-9] with one space between them.
// A one-word name is therefore in the text exactly when it is one of its words,
// and the thousands of municipalities need no RegExp each.
let lastWordsText = '';
let lastWords = new Set();
function wordsOf(lower) {
  if (lower !== lastWordsText) {
    lastWords = new Set(lower.split(' '));
    lastWordsText = lower;
  }
  return lastWords;
}

const PLAIN_WORD = /^[a-z0-9]+$/;
const tokenGroups = new WeakMap();
/** The tokens of a list by how they are searched. Lists are never edited. */
function groupTokens(tokens) {
  let groups = tokenGroups.get(tokens);
  if (!groups) {
    groups = { words: new Set(), phrases: [], patterns: [] };
    for (const token of tokens) {
      // Multi-word tokens (e.g. "canton ticino", "svizzera italiana") — substring match
      // is safe because the multi-word phrase is already specific enough.
      if (token.includes(' ')) groups.phrases.push(token);
      else if (PLAIN_WORD.test(token)) groups.words.add(token);
      // Single-word tokens — ALWAYS use word boundary to prevent false positives
      // like "wallis" matching inside "wallisellen" or "bern" inside "bernina".
      else groups.patterns.push(new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
    }
    tokenGroups.set(tokens, groups);
  }
  return groups;
}

/** @param {readonly string[] | ReadonlySet<string>} tokens a list that lives as long as the module */
function hasToken(tokens, lower = '') {
  const { words, phrases, patterns } = groupTokens(tokens);
  for (const word of wordsOf(lower)) if (words.has(word)) return true;
  return phrases.some((phrase) => lower.includes(phrase))
    || patterns.some((pattern) => pattern.test(lower));
}

const NO_TOKENS = Object.freeze([]);

const codePatterns = new Map();
/** "(TI)", "CH TI", "6900 TI" */
function cantonCodePatterns(codeLower) {
  let patterns = codePatterns.get(codeLower);
  if (!patterns) {
    patterns = {
      parenthesized: new RegExp(`\\(${codeLower}\\)`, 'i'),
      afterCountry: new RegExp(`\\bch ${codeLower}\\b`, 'i'),
      afterPostalCode: new RegExp(`\\d{4}\\s+${codeLower}\\b`, 'i'),
    };
    codePatterns.set(codeLower, patterns);
  }
  return patterns;
}

// ─── Canton code patterns for text matching ────────────────────────────────
// 2-letter canton codes that are safe to match as word boundaries.
// Some codes are too common as words (e.g., "BE" = English word) — only
// match those in specific contexts like "(BE)" or "3000 BE".
const SAFE_WORD_BOUNDARY_CODES = new Set(['TI', 'GR', 'VS', 'GE', 'AG', 'SG', 'TG', 'SH', 'GL', 'AI', 'AR', 'JU', 'NW', 'OW', 'UR', 'SZ', 'ZG']);

// ─── Generic canton relevance check ────────────────────────────────────────

/**
 * Check if text is relevant to a specific canton. Works for ANY of the 26
 * Swiss cantons. Uses: SWISS_CANTONS names, BFS municipalities, manual
 * aliases, static tokens, canton code patterns, and border proximity.
 */
export function isCantonRelevant(text = '', cantonCode = '', {
  includeBorderProximity = true,
  includeOfficialLocality = false,
} = {}) {
  const lower = normalizeSwissTargetLocationText(text);
  if (!lower) return false;

  const code = cantonCode.toUpperCase();

  // 1. Static tokens (canton names from SWISS_CANTONS + sub-region tokens)
  const cantonNames = SWISS_CANTONS[code]?.names || NO_TOKENS;
  const staticTokens = CANTON_STATIC_TOKENS[code] || NO_TOKENS;
  if (hasToken(cantonNames, lower) || hasToken(staticTokens, lower)) return true;

  // 2. Municipality + alias tokens from BFS JSON
  const cityTokens = getCantonCityTokens(code);
  if (cityTokens.length > 0 && hasToken(cityTokens, lower)) return true;

  // 2b. Official Swiss Post/swisstopo localities that are not BFS communes.
  // They are opt-in because this function is also used for free-text canton
  // inference; accepting every postal locality there changes conservative
  // parser behaviour. Structured location-field callers can opt in, and may
  // safely include canton-scoped ambiguous names because their postal pair
  // has already supplied the disambiguating source evidence.
  if (includeOfficialLocality) {
    const officialLocalityTokens = getOfficialLocalityTokens(code, { includeAmbiguous: true });
    if (officialLocalityTokens.size > 0 && hasToken(officialLocalityTokens, lower)) return true;
  }

  // 3. Canton code patterns: "(TI)", "CH TI", "6900 TI"
  const codeLower = code.toLowerCase();
  const patterns = cantonCodePatterns(codeLower);
  if (patterns.parenthesized.test(lower)) return true;
  if (patterns.afterCountry.test(lower)) return true;
  if (patterns.afterPostalCode.test(lower)) return true;

  // 4. Bare word-boundary code match (only for unambiguous codes)
  if (SAFE_WORD_BOUNDARY_CODES.has(code) && wordsOf(lower).has(codeLower)) return true;

  // 5. Border proximity keywords (only for cantons that have them).
  // These are FOREIGN towns near the border (Como, Varese, Evian, …) — useful
  // to surface cross-border-relevant jobs, but they must NOT count as "this text
  // names a Swiss location". Callers gating foreign-job rejection pass
  // includeBorderProximity:false so that e.g. "Como, Italy" is not read as Swiss.
  if (includeBorderProximity) {
    // Whole words, like every other token here (#9846): a substring scan read
    // the Italian "comodo" ("convenient") as Como.
    const borderKeywords = BORDER_PROXIMITY_BY_CANTON[code];
    if (borderKeywords && hasToken(borderKeywords, lower)) return true;
  }

  return false;
}

// ─── Backward-compatible wrapper functions ─────────────────────────────────

export function isTicinoRelevant(text = '') {
  return isCantonRelevant(text, 'TI');
}

export function isGrigioniRelevant(text = '') {
  return isCantonRelevant(text, 'GR');
}

// ─── Canton inference ──────────────────────────────────────────────────────

// An explicit trailing "<City> XX" canton-code suffix (the standard Swiss
// address convention, e.g. "Bern BE", "Brügg BE") is the single most
// unambiguous signal a location string can carry — the author literally
// wrote the canton abbreviation. It must outrank EVERY other signal,
// including another canton's curated `names` alias list: SWISS_CANTONS.AG's
// names includes the town "brugg" (a real, notable AG town), which — after
// accent-stripping — collides with "Brügg", a distinct BE town. Without a
// dedicated first pass, "Brügg BE" checked AG (array order precedes BE) via
// its names list before ever reaching BE's own suffix signal, silently
// mis-routing a Bern job to Aargau. This only affects multi-canton
// inference; single-canton isCantonRelevant() callers are unchanged.
function hasExplicitCantonSuffix(text = '', code = '') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  const lastToken = trimmed.split(/\s+/).pop();
  return lastToken === code.toUpperCase();
}

/**
 * Explicit canton markers must be checked on the raw text: normalization
 * removes parentheses, so `Buchs (AG)` becomes `buchs ag` before the generic
 * signal pass and can otherwise be claimed by the SG homonym.
 */
function hasExplicitCantonMarker(text = '', code = '') {
  const upperCode = String(code || '').toUpperCase();
  return hasExplicitCantonSuffix(text, upperCode)
    || new RegExp(`\\(\\s*${upperCode}\\s*\\)`, 'i').test(String(text || ''));
}

// Official canton names are kept separate from the representative city
// aliases in SWISS_CANTONS.names. A free-text location often contains both
// (e.g. "Reinach, Aargau"): the explicit canton name must win even when a
// city alias from another canton is longer. Keep this small map beside the
// inference policy rather than inferring it from names[] — that array also
// intentionally contains city aliases for backward-compatible matching.
const CANTON_EXPLICIT_NAMES = {
  AG: ['aargau', 'argovie', 'argovia'],
  AI: ['appenzell innerrhoden', 'appenzell rhodes-intérieures', 'appenzello interno'],
  AR: ['appenzell ausserrhoden', 'appenzell rhodes-extérieures', 'appenzello esterno'],
  BE: ['bern', 'berne', 'berna'],
  BL: ['basel-landschaft', 'bâle-campagne', 'basilea campagna'],
  BS: ['basel-stadt', 'bâle-ville', 'basilea città'],
  FR: ['fribourg', 'freiburg', 'friborgo', 'friburgo'],
  GE: ['genève', 'geneva', 'genf', 'ginevra'],
  GL: ['glarus', 'glaris', 'glarona'],
  GR: ['graubünden', 'graubunden', 'grisons', 'grigioni', 'grischun'],
  JU: ['jura', 'giura'],
  LU: ['luzern', 'lucerne', 'lucerna'],
  NE: ['neuchâtel', 'neuchatel', 'neuenburg'],
  NW: ['nidwalden', 'nidwald', 'nidvaldo'],
  OW: ['obwalden', 'obwald', 'obvaldo'],
  SG: ['st. gallen', 'st gallen', 'saint-gall', 'san gallo', 'sankt gallen', 'st-gallen'],
  SH: ['schaffhausen', 'schaffhouse', 'sciaffusa'],
  SO: ['solothurn', 'soleure', 'soletta'],
  SZ: ['schwyz', 'svitto'],
  TG: ['thurgau', 'thurgovie', 'turgovia'],
  TI: ['ticino', 'tessin'],
  UR: ['uri'],
  VD: ['vaud', 'waadt'],
  VS: ['valais', 'wallis', 'vallese'],
  ZG: ['zug', 'zoug', 'zugo'],
  ZH: ['zürich', 'zurich', 'zuerich', 'zurigo'],
};

// Regions of several towns that sources write where a town would go. Only
// regions with a settled border: «Mittelland» or «Nordschweiz» mean something
// else to every employer and bound nothing.
const REGION_CANTONS = new Map(Object.entries({
  ostschweiz: ['AI', 'AR', 'GL', 'GR', 'SG', 'SH', 'TG'],
  'suisse romande': ['FR', 'GE', 'JU', 'NE', 'VD', 'VS'],
  romandie: ['FR', 'GE', 'JU', 'NE', 'VD', 'VS'],
  zentralschweiz: ['LU', 'NW', 'OW', 'SZ', 'UR', 'ZG'],
  'berner oberland': ['BE'],
  // Two districts of Solothurn, not the village of Thal (SG).
  'thal gau': ['SO'],
  viamala: ['GR'],
}));

const AREA_WORD_RE = /^(?:grossraum|raum|region|r[eé]gion|regione)\s+/iu;
const CANTON_WORD_RE = /^(?:kanton|kt\.?|cantone?)\s+(?:(?:of|de|des|du|di|del|della|dei)\s+|d['’])?/iu;
const LABEL_PART_RE = /[,;/|&()]|\s[-–]\s|\s(?:und|and|et|e|oder|or|ou|o)\s/iu;

/**
 * Cantons a location label bounds the workplace to when it names an area
 * instead of a town: «Kanton Aargau», «NE-Neuenburg», «Neuenburg, Schweiz»,
 * «Ostschweiz». Null when it names none, i.e. when it bounds nothing. «Zürich»
 * is in the result as the canton it also is; whether the label names the town
 * is for the caller, which has the town lookup.
 *
 * @param {string} value
 * @returns {Set<string> | null}
 */
export function cantonsNamedByLocationLabel(value = '') {
  const cantons = new Set();
  for (const rawPart of String(value || '').split(LABEL_PART_RE)) {
    const part = rawPart.trim().replace(AREA_WORD_RE, '');
    const region = REGION_CANTONS.get(normalizeToken(part));
    if (region) {
      for (const code of region) cantons.add(code);
      continue;
    }
    const coded = part.match(/^([A-Z]{2})-(.+)$/u);
    const name = normalizeToken((coded ? coded[2] : part).replace(CANTON_WORD_RE, ''));
    for (const [code, names] of Object.entries(CANTON_EXPLICIT_NAMES)) {
      if ((!coded || coded[1] === code) && names.some((known) => normalizeToken(known) === name)) cantons.add(code);
    }
  }
  return cantons.size > 0 ? cantons : null;
}

/**
 * Whether the label is an area and nothing else, so that a town name inside it
 * is not the workplace: «Kanton Zürich» is not the city, «Thal-Gäu» is not Thal.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isAreaLocationLabel(value = '') {
  const label = String(value || '').trim().replace(AREA_WORD_RE, '');
  return REGION_CANTONS.has(normalizeToken(label))
    || (CANTON_WORD_RE.test(label) && cantonsNamedByLocationLabel(label) !== null);
}

const normalizedCantonTokens = new Map();
/** Only the curated names of this module come here, so the map stays small. */
function normalizedCantonToken(token) {
  let normalized = normalizedCantonTokens.get(token);
  if (normalized === undefined) {
    normalized = normalizeSwissTargetLocationText(token);
    normalizedCantonTokens.set(token, normalized);
  }
  return normalized;
}

// A canton NAME/CODE match (isCantonRelevant steps 1/3/4) is a curated,
// author-relevant signal — but (see hasExplicitCantonSuffix above) it can
// itself collide with another canton’s trailing-code suffix, so it ranks
// below that suffix check, not above it. The BFS municipality/alias TOKEN
// match (isCantonRelevant step 2) is the fuzziest tier and stays last.
function tokenMatchSpecificity(tokens = [], lower = '') {
  let best = 0;
  for (const token of tokens) {
    const normalized = normalizedCantonToken(token);
    if (!normalized) continue;
    if (normalized.includes(' ')) {
      if (lower.includes(normalized)) best = Math.max(best, normalized.length);
      continue;
    }
    if (wordsOf(lower).has(normalized)) {
      best = Math.max(best, normalized.length);
    }
  }
  return best;
}

/**
 * Return a comparable strength for the curated canton signals. Full names
 * outrank shorter aliases (`appenzell ausserrhoden` > `appenzell`), while
 * contextual code forms remain stronger than any prose token.
 */
function strongCantonSignalScore(text = '', code = '') {
  const lower = normalizeSwissTargetLocationText(text);
  if (!lower) return 0;
  const upperCode = code.toUpperCase();
  const cantonNames = SWISS_CANTONS[upperCode]?.names || [];
  const staticTokens = CANTON_STATIC_TOKENS[upperCode] || [];
  const codeLower = upperCode.toLowerCase();
  const patterns = cantonCodePatterns(codeLower);
  if (patterns.afterCountry.test(lower) || patterns.afterPostalCode.test(lower)) return 1_000;
  const explicitNameScore = tokenMatchSpecificity([
    ...(CANTON_EXPLICIT_NAMES[upperCode] || []),
    ...staticTokens,
  ], lower);
  if (explicitNameScore > 0) return 500 + explicitNameScore;
  return tokenMatchSpecificity(cantonNames, lower);
}

function strongestCantonSignal(text = '', codes = []) {
  let best = { code: '', score: 0 };
  for (const code of codes) {
    const score = strongCantonSignalScore(text, code);
    if (score > best.score) best = { code, score };
  }
  return best.code;
}

/**
 * Infer canton from text, checking only TARGET_CANTONS.
 * Returns 2-letter code or ''.
 */
export function inferSwissTargetCanton(text = '') {
  // Pass 0: explicit trailing canton-code suffix — the strongest possible
  // signal, including the parenthesized Swiss address form, checked across all
  // target cantons before any name/city match.
  for (const code of TARGET_CANTONS) {
    if (hasExplicitCantonMarker(text, code)) return code;
  }
  // Pass 1: curated name/code signal, across all target cantons — wins
  // regardless of TARGET_CANTONS array order. Longer, more specific canton
  // names win over shorter aliases from another canton.
  const strong = strongestCantonSignal(text, TARGET_CANTONS);
  if (strong) return strong;
  // Pass 2: fall back to fuzzy city-name matching.
  for (const code of TARGET_CANTONS) {
    if (isCantonRelevant(text, code)) return code;
  }
  return '';
}

/**
 * Drop from prose the everyday uses of the words TEXT_RESCUE_AMBIGUOUS_TOKENS
 * lists, so a canton is not inferred from one of them: "alle" is in almost
 * every German ad and shipped a JYSK posting for Spreitenbach (AG) as Jura.
 * Several of those words are real municipalities ("Arbeitsort: Meilen",
 * "Standort Laufen"), so only these go:
 *   - a word written in lower case ("alle", the verb "laufen");
 *   - «Alle Filialen», «Fully remote», where the capital is the sentence's;
 *   - the German noun in «in dieser Rolle», «eine leitende Rolle»;
 *   - a company that carries a village's name.
 * Any other capitalised word still counts. E-mail addresses and URLs are
 * left alone. For title and description text; a location field keeps
 * inferSwissTargetCanton as is.
 *
 * @param {string} text
 * @returns {string}
 */
export function withoutProseAmbiguousPlaceWords(text = '') {
  return String(text || '')
    // No lookbehind: this module reaches the browser (older WebKit).
    .replace(/(^|[^\p{L}])(?:Hoffmann[\s-]+La[\s-]+Roche|Bühler[\s-]+(?:Group|AG)|[Ll]e[\s-]+lieu|[Ll]a[\s-]+roche)(?![\p{L}])/gu, '$1 · ')
    .replace(/\S+/g, (chunk, at, whole) => (IDENTIFIER_RE.test(chunk)
      ? chunk
      : chunk.replace(/[\p{L}\p{M}]+/gu, (word, offset) => {
        const token = foldFreeTextWord(word);
        if (!TEXT_RESCUE_AMBIGUOUS_TOKENS.has(token)) return word;
        if (/^\p{Ll}/u.test(word)) return '·';
        if (token === 'rolle' && ROLE_NOUN_LEAD_RE.test(whole.slice(0, at + offset))) return '·';
        const opensSentence = SENTENCE_OPENER_TOKENS.has(token)
          && /^[ \t]+\p{L}/u.test(whole.slice(at + offset + word.length));
        return opensSentence ? '·' : word;
      })));
}

// Determiner and adverb: capitalised before another word they are no place.
const SENTENCE_OPENER_TOKENS = new Set(['alle', 'fully']);
// An article, possessive or participle right before «Rolle»: the role.
const ROLE_NOUN_LEAD_RE = /(?:^|[^\p{L}])(?:der|die|eine[rn]?|deine[rn]?|ihre[rn]?|diese[rn]?|neue[rn]?|\p{L}+ende[rn]?)[ \t]+$/iu;

export function inferSwissTargetCantonFromProse(text = '') {
  return inferSwissTargetCanton(withoutProseAmbiguousPlaceWords(text));
}

export function inferAnyCantonFromProse(text = '') {
  return inferAnyCanton(withoutProseAmbiguousPlaceWords(text));
}

/**
 * Infer canton from text, checking ALL 26 Swiss cantons (not just target).
 * Checks target cantons first (most common in dataset), then all others.
 */
export function inferAnyCanton(text = '') {
  // Pass 0: explicit trailing canton-code suffix, across ALL 26 cantons —
  // including the parenthesized Swiss address form, wins regardless of which
  // canton's name/city list would otherwise match.
  for (const code of Object.keys(SWISS_CANTONS)) {
    if (hasExplicitCantonMarker(text, code)) return code;
  }

  // Pass 1: curated name/code signal, across ALL 26 cantons.
  const strong = strongestCantonSignal(text, Object.keys(SWISS_CANTONS));
  if (strong) return strong;

  // Pass 2: fuzzy city-name matching, target cantons first (fast path for
  // common cases), then all others.
  const target = inferSwissTargetCanton(text);
  if (target) return target;

  for (const code of Object.keys(SWISS_CANTONS)) {
    if (TARGET_CANTONS.includes(code)) continue; // already checked
    if (isCantonRelevant(text, code)) return code;
  }
  return '';
}

export function normalizeCantonCode(raw = '') {
  const lower = normalizeSwissTargetLocationText(raw);
  if (!lower) return '';
  const upper = lower.toUpperCase();
  if (SWISS_CANTONS[upper]) return upper;
  for (const [code, canton] of Object.entries(SWISS_CANTONS)) {
    if (canton.names.some((name) => name === lower || lower === name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
      return code;
    }
  }
  return '';
}

/**
 * Compare a locality label to a canonical city without accepting name prefixes
 * or nearby-place substrings. A trailing canton code/name is stripped only
 * when it independently resolves to the canonical locality's canton.
 */
export function sameSwissLocalityLabel(city, locality, region = '') {
  const cityText = String(city ?? '').trim();
  if (!cityText) return true;
  const localityText = String(locality ?? '').trim();
  if (!localityText) return false;

  const cityKey = normalizeSwissTargetLocationText(cityText);
  const localityKey = normalizeSwissTargetLocationText(localityText);
  if (!cityKey || !localityKey) return false;
  if (cityKey === localityKey) return true;

  const regionCode = normalizeSwissCantonCode(String(region ?? ''));
  if (!regionCode) return false;
  const cityWithoutCanton = (candidate, suffix) => (
    normalizeSwissTargetLocationText(candidate) === localityKey
    && normalizeSwissCantonCode(suffix) === regionCode
  );

  const parenthetical = cityText.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (parenthetical && cityWithoutCanton(parenthetical[1], parenthetical[2])) return true;

  const commaParts = cityText.split(',');
  if (commaParts.length === 2 && cityWithoutCanton(commaParts[0], commaParts[1])) return true;

  const words = cityText.split(/\s+/).filter(Boolean);
  for (let split = words.length - 1; split > 0; split--) {
    if (cityWithoutCanton(words.slice(0, split).join(' '), words.slice(split).join(' '))) return true;
  }
  return false;
}

/**
 * Normalize a structured Swiss canton field without treating a municipality
 * or a representative city alias as a canton. Some schema.org producers put
 * the country code next to the canton (`ZH,CH`, `CH-ZH`); that pair is still
 * Swiss subdivision evidence even when `addressCountry` is absent.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSwissCantonCode(raw = '') {
  const normalized = normalizeSwissTargetLocationText(raw);
  if (!normalized) return '';
  const upper = normalized.toUpperCase();
  if (Object.hasOwn(SWISS_CANTONS, upper)) return upper;
  const paired = /^(?:CH\s+([A-Z]{2})|([A-Z]{2})\s+CH)$/.exec(upper);
  const pairedCode = paired?.[1] || paired?.[2] || '';
  if (pairedCode && Object.hasOwn(SWISS_CANTONS, pairedCode)) return pairedCode;
  for (const [code, names] of Object.entries(CANTON_EXPLICIT_NAMES)) {
    if (names.some((name) => normalizeSwissTargetLocationText(name) === normalized)) return code;
  }
  return '';
}

// ─── Target location check ────────────────────────────────────────────────

export function isTargetSwissLocation(text = '', {
  includeGrigioni = true,
  includeBorderProximity = true,
  includeAllCantons = false,
} = {}) {
  // The default preserves the legacy target scope. CH-wide crawlers must opt
  // into the complete canton registry explicitly, while foreign locations are
  // still rejected by isCantonRelevant.
  const cantonCodes = includeAllCantons ? ALL_CANTON_CODES : TARGET_CANTONS;
  for (const code of cantonCodes) {
    if (code === 'GR' && !includeGrigioni) continue;
    if (isCantonRelevant(text, code, { includeBorderProximity })) return true;
  }
  return false;
}

// Country-level word tokens that identify Switzerland without a city/canton.
const SWISS_COUNTRY_RE = /\b(switzerland|schweiz|suisse|svizzera|swiss)\b/i;

// "Deutschschweiz", "Ostschweiz", "Zentralschweiz": the country word as the
// head of a regional compound.
const SWISS_REGION_COMPOUND_RE = /schweiz\b/i;

/**
 * Strict Swiss signal of a LOCATION FIELD: the country word (also as the head
 * of "Deutschschweiz"), a canton name or code, or a BFS municipality — also a
 * bare name BFS only lists with a canton suffix ("Bremgarten") — but not a
 * border town (Como, Evian), which is foreign. False means the field names no
 * Swiss place at all, i.e. unknown geography for callers that keep it
 * fail-closed (#9846).
 *
 * A municipality glued by a hyphen to a non-Swiss word is no signal either,
 * unless it lies in `cantonHint`, the canton the record itself carries:
 * "Rheinfelden-Karsau" on a Basel record is the German Rheinfelden, while
 * "Baden-Dättwil" on an Aargau record is the Aargau Baden and its quarter.
 *
 * @param {string} text
 * @param {string} [cantonHint]
 * @returns {boolean}
 */
export function locationFieldHasSwissSignal(text = '', cantonHint = '', { includeOfficialLocality = false } = {}) {
  const s = maskForeignCompounds(String(text || ''), normalizeCantonCode(cantonHint));
  if (!s.trim()) return false;
  return SWISS_COUNTRY_RE.test(s)
    || SWISS_REGION_COMPOUND_RE.test(s)
    || swissMunicipalityCantons(s).length > 0
    || (includeOfficialLocality && Boolean(swissCityFromLocationField(s, cantonHint)))
    || isTargetSwissLocation(s, { includeBorderProximity: false, includeAllCantons: true });
}

const SWISS_COUNTRY_WORD_RE = /^(?:switzerland|schweiz|suisse|svizzera|swiss)$/;

/**
 * Blank out every hyphenated compound in which a Swiss name is glued to a word
 * that is not Swiss ("Baden-Württemberg", "Rheinfelden-Karsau"), unless one of
 * its Swiss parts lies in `canton`. A compound that is itself a Swiss name
 * ("Basel-Stadt"), made of Swiss parts only ("Biel-Bienne") or headed by the
 * country word ("Nordwest-Schweiz") stays.
 */
function maskForeignCompounds(text, canton) {
  const words = tokenizeFreeText(text);
  let masked = text;
  for (let first = 0; first < words.length; first++) {
    if (!words[first].joinsNext || (first > 0 && words[first - 1].joinsNext)) continue;
    let last = first;
    while (last < words.length - 1 && words[last].joinsNext) last++;
    const chain = words.slice(first, last + 1);
    const swissParts = chain.filter((word) => _allSwissCityTokens.has(word.folded));
    const foreignCompound = !_allSwissCityTokens.has(chain.map((word) => word.folded).join(' '))
      && !chain.some((word) => SWISS_COUNTRY_WORD_RE.test(word.folded))
      && swissParts.length > 0
      && swissParts.length < chain.length;
    const inRecordCanton = Boolean(canton) && swissParts.some((word) => (
      isKnownSwissMunicipalityInCanton(word.folded, canton) || normalizeCantonCode(word.folded) === canton
    ));
    if (foreignCompound && !inRecordCanton) {
      const { start } = chain[0];
      const { end } = chain[chain.length - 1];
      masked = masked.slice(0, start) + ' '.repeat(end - start) + masked.slice(end);
    }
  }
  return masked;
}

// Authoritative "is this free-text location in Switzerland?" check, used by the
// nationwide Workday crawlers (fnz, bracco) instead of hand-rolled per-crawler
// city allowlists (which drift and miss cantons). True when the text mentions
// the country, a BFS-known Swiss municipality/alias (all 26 cantons), or any
// inferable canton.
export function isSwissLocationText(text = '') {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (SWISS_COUNTRY_RE.test(s)) return true;
  if (findSwissCityInText(s)) return true;
  return Boolean(inferAnyCanton(s));
}

// ─── Swiss municipality existence check ──────────────────────────────────
// Fast offline check: is a city name present in any of the 2,110 BFS
// municipalities or their aliases, across all 26 cantons?

const _allSwissCityTokens = (() => {
  const tokens = new Set();
  for (const code of Object.keys(SWISS_CANTONS)) {
    for (const t of getCantonCityTokens(code)) tokens.add(t);
  }
  // Also add canton names themselves (e.g. "Ticino", "Graubünden")
  for (const canton of Object.values(SWISS_CANTONS)) {
    for (const name of canton.names || []) tokens.add(normalizeToken(name));
  }
  return tokens;
})();

// Strict municipality set: only city tokens, no canton names. Used by
// crawler validators that need to reject jobs whose `addressLocality` is
// just a canton label (e.g. "Ticino") with the actual city buried in
// the description body — see Swatch Group "Forte dei Marmi" leak.
const _strictSwissCityTokens = (() => {
  const tokens = new Set();
  for (const code of Object.keys(SWISS_CANTONS)) {
    for (const t of getCantonCityTokens(code)) tokens.add(t);
  }
  return tokens;
})();

// The generated municipality snapshot also carries a small set of English
// exonyms used by structured source fields (Geneva, Lucerne, Berne, Basle).
// They are valid source evidence when the field itself establishes a
// Swiss/work-mode context. In free text, a sole exonym is also usable rescue
// evidence, but a competing foreign/multi-site signal must still block it:
// selecting Geneva from "Paris, Geneva, London" would overwrite the real
// description rescue. `Zurich` is intentionally not listed: normalizeToken()
// folds it to the same token as canonical `Zürich`, so excluding it would also
// discard the canonical form.
const STRUCTURED_ONLY_ENGLISH_EXONYM_CANONICAL_NAMES = new Map([
  ['geneva', 'Genève'],
  ['lucerne', 'Luzern'],
  ['berne', 'Bern'],
  ['basle', 'Basel'],
]);
/**
 * The town an English exonym stands for («Geneva» is Genève), or the name given.
 *
 * @param {string} name
 * @returns {string}
 */
export function structuredExonymTown(name = '') {
  return STRUCTURED_ONLY_ENGLISH_EXONYM_CANONICAL_NAMES.get(normalizeToken(name)) || name;
}
const STRUCTURED_ONLY_ENGLISH_EXONYM_TOKENS = new Set(
  STRUCTURED_ONLY_ENGLISH_EXONYM_CANONICAL_NAMES.keys(),
);

// Token set of canton-only labels (names + 2-letter codes). Used to detect
// when a `location` field is canton-level rather than city-level.
const _cantonOnlyTokens = (() => {
  const tokens = new Set();
  for (const [code, canton] of Object.entries(SWISS_CANTONS)) {
    tokens.add(normalizeToken(code));
    for (const name of canton.names || []) tokens.add(normalizeToken(name));
  }
  return tokens;
})();

/**
 * Check if a city name matches any known Swiss municipality (BFS data)
 * or canton name. Returns true only for exact city-level matches,
 * not substring matching — to avoid false positives.
 *
 * `cantonHint` (optional 2-letter code or canton name, e.g. `job.canton`):
 * 161 BFS municipalities exist ONLY in the disambiguated "<City> (XX)" form
 * (homonyms across cantons, e.g. "Küsnacht (ZH)"), so their bare name fails
 * this check by default even though it names a real municipality. When the
 * caller already knows the canton, retry against that canton's own bare
 * tokens — no cross-canton ambiguity left to resolve. Without a hint (or
 * with an unresolvable one), behaviour is unchanged. See #6147.
 */
export function isKnownSwissMunicipality(cityName = '', cantonHint = '', { allowOfficialLocality = false } = {}) {
  const token = normalizeToken(cityName);
  if (!token || token.length < 2) return false;
  const canton = normalizeCantonCode(cantonHint);
  if (_allSwissCityTokens.has(token)) {
    return true;
  }
  if (allowOfficialLocality && _officialLocalityCantonsByToken.has(token)) return true;
  return canton
    ? getCantonScopedBareTokens(canton).has(token)
    : false;
}

/**
 * Strict canton-scoped municipality lookup. Unlike `isKnownSwissMunicipality`,
 * a city known in another canton does not pass: this is the disambiguator for
 * source values such as `Buchs AG` (also Buchs SG) and must not turn
 * `Baden DE` into a Swiss canton marker merely because Baden exists in AG.
 */
export function isKnownSwissMunicipalityInCanton(
  cityName = '',
  cantonHint = '',
  { allowOfficialLocality = false } = {},
) {
  const token = normalizeToken(cityName);
  const canton = normalizeCantonCode(cantonHint);
  if (!token || token.length < 2 || !canton) return false;
  return getCantonCityTokens(canton).includes(token)
    || getCantonScopedBareTokens(canton).has(token)
    || (allowOfficialLocality && getOfficialLocalityTokens(canton, { includeAmbiguous: true }).has(token));
}

/**
 * Canton memberships for an exact BFS municipality/alias. This deliberately
 * uses the raw canton-scoped snapshot, including disambiguated and otherwise
 * prose-ambiguous names, because callers use the cardinality to reject a bare
 * homonym (`Buchs`, `Reinach`) until the source supplies a canton.
 */
export function swissMunicipalityCantons(cityName = '', { includeOfficialLocalities = false } = {}) {
  const token = normalizeToken(String(cityName || '').replace(/\s*\([a-z]{2}\)\s*$/i, ''));
  if (!token) return [];
  return Object.keys(SWISS_CANTONS).filter((code) =>
    getCantonScopedBareTokens(code).has(token)
      || (includeOfficialLocalities
        && getOfficialLocalityTokens(code, { includeAmbiguous: true }).has(token)));
}

/**
 * Strict variant: matches only known Swiss CITIES (BFS municipalities +
 * aliases). Canton names ("Ticino", "Graubünden", "Tessin") return false.
 *
 * Use this when validating crawler output: a job whose addressLocality
 * is just a canton name has no real city and likely indicates a misclassified
 * record (the actual location is buried in the description body).
 *
 * `cantonHint`: see isKnownSwissMunicipality above.
 */
export function isKnownSwissCity(cityName = '', cantonHint = '', { allowOfficialLocality = false } = {}) {
  const token = normalizeToken(cityName);
  if (!token || token.length < 2) return false;
  const canton = normalizeCantonCode(cantonHint);
  if (_strictSwissCityTokens.has(token)) {
    return true;
  }
  if (allowOfficialLocality && _officialLocalityCantonsByToken.has(token)) return true;
  return canton
    ? getCantonScopedBareTokens(canton).has(token)
    : false;
}

/**
 * True iff the input is just a canton name/code (e.g. "Ticino", "TI",
 * "Graubünden", "GR"). False for cities and anything else.
 */
export function isCantonOnlyLabel(text = '') {
  const token = normalizeToken(text);
  if (!token) return false;
  // A canton’s `names` alias list (used for keyword-relevance matching, see
  // strongCantonSignalScore) folds in representative CITY names for cantons
  // whose own name is rarely written out (e.g. BL: "Allschwil", "Reinach",
  // "Muttenz"...) to strengthen fuzzy canton detection in free text.
  // Reusing that same list for _cantonOnlyTokens would wrongly classify a
  // real, precise municipality match as a bare canton-only label — a real
  // city carries FULL location precision, the opposite of what this
  // function is meant to detect. A known city always wins.
  if (isKnownSwissCity(text)) return false;
  return _cantonOnlyTokens.has(token);
}

// Manual aliases are intentionally stored as a flat list in the BFS snapshot.
// These two entries are different: Davos Platz and Davos Glaris are
// sub-localities of the municipality Davos, not municipalities in their own
// right. Keep the relationship here until the snapshot schema can carry an
// explicit parent field; canonical consumers must compare the parent commune.
const MUNICIPALITY_ALIAS_PARENT_BY_TOKEN = new Map([
  ['davos platz', 'davos'],
  ['davos glaris', 'davos'],
]);

// Reverse map: normalized city token → canonical BFS municipality display name
// (preserves hyphens and casing, e.g. "la chaux de fonds" → "La Chaux-de-Fonds").
// `findSwissCityInText`/`normalizeToken` deliberately return the space-normalized
// token (hyphens dropped, lower-cased) — fine for presence/whitelist checks, but
// a consumer that surfaces that token as a structured-data `addressLocality`
// would emit a malformed locality for composite municipalities (e.g.
// "La Chaux De Fonds"), a Google-Jobs de-index risk. Built from municipalities
// first (authoritative display form); aliases only fill gaps.
const _canonicalCityNameByToken = (() => {
  const map = new Map();
  for (const code of Object.keys(SWISS_CANTONS)) {
    const entry = MUNICIPALITY_DATA.cantons?.[code];
    if (!entry) continue;
    for (const name of entry.municipalities || []) {
      const token = normalizeToken(name);
      if (token && !map.has(token)) map.set(token, name);
    }
    for (const name of entry.aliases || []) {
      const token = normalizeToken(name);
      if (!token || map.has(token)) continue;
      const parentToken = MUNICIPALITY_ALIAS_PARENT_BY_TOKEN.get(token);
      map.set(token, parentToken ? (map.get(parentToken) || name) : name);
    }
  }
  for (const token of _uniqueOfficialLocalityTokens) {
    if (map.has(token)) continue;
    const owners = _officialLocalityCantonsByToken.get(token) || new Set();
    const parentTokens = [...owners]
      .flatMap((code) => getCantonCityTokens(code))
      .filter((candidate) => candidate !== token && token.startsWith(`${candidate} `))
      .sort((a, b) => b.length - a.length);
    const parentToken = parentTokens[0];
    if (parentToken && map.has(parentToken)) {
      map.set(token, map.get(parentToken));
    } else if (_officialLocalityNameByToken.has(token)) {
      map.set(token, _officialLocalityNameByToken.get(token));
    }
  }
  return map;
})();

let accentedHomographs = null;
// Places whose names differ only by an accent and lie in different cantons:
// Brügg (BE) and Brugg (AG), Thürnen (BL) and Thurnen (BE). Every lookup here
// works on folded names, where the two are one.
function accentedHomographIndex() {
  if (accentedHomographs) return accentedHomographs;
  const byToken = new Map();
  const add = (name, code) => {
    const bare = name.replace(/\s*\([A-Z]{2}\)$/, '').trim().normalize('NFC');
    const token = normalizeToken(bare);
    if (!token) return;
    const spellings = byToken.get(token) || new Map();
    const entry = spellings.get(bare.toLowerCase()) || { name: bare, cantons: new Set() };
    entry.cantons.add(code);
    byToken.set(token, spellings.set(bare.toLowerCase(), entry));
  };
  for (const code of Object.keys(SWISS_CANTONS)) {
    for (const name of MUNICIPALITY_DATA.cantons?.[code]?.municipalities || []) add(name, code);
    for (const name of Object.keys(SWISS_LOCALITY_POSTAL_CODES.cantons?.[code] || {})) add(name, code);
  }
  accentedHomographs = new Map();
  for (const spellings of byToken.values()) {
    for (const [key, { name, cantons }] of spellings) {
      const others = [...spellings].filter(([other]) => other !== key).flatMap(([, entry]) => [...entry.cantons]);
      if (cantons.size === 1 && others.length > 0 && !others.includes([...cantons][0])) {
        accentedHomographs.set(key, { name, canton: [...cantons][0] });
      }
    }
  }
  return accentedHomographs;
}

/**
 * The place an accented name can only be, or null: «Brügg» is in Bern. The name
 * without the accent proves nothing, because sources drop accents: «Brugg» may
 * be either, and is left to the other evidence.
 *
 * @param {string} name
 * @returns {{ name: string, canton: string } | null}
 */
export function accentedHomograph(name = '') {
  const key = String(name || '').trim().normalize('NFC').toLowerCase();
  // eslint-disable-next-line no-control-regex
  if (!/[^\x00-\x7f]/.test(key)) return null;
  return accentedHomographIndex().get(key) || null;
}

/**
 * Map a Swiss city token (as returned by `findSwissCityInText`, or any free
 * city string) to its canonical BFS municipality display name, preserving
 * hyphens and casing (e.g. "la chaux de fonds" → "La Chaux-de-Fonds"). Use this
 * before surfacing a matched city as an `addressLocality`/`location`. Unknown
 * tokens fall back to a hyphen-agnostic title-case of the input (best-effort —
 * dropped hyphens can't be recovered). Empty input → ''.
 */
export function canonicalSwissCityName(value = '') {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const homograph = accentedHomograph(raw);
  if (homograph) return homograph.name;
  const token = normalizeToken(raw);
  if (token && _canonicalCityNameByToken.has(token)) {
    return _canonicalCityNameByToken.get(token);
  }
  return raw
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
    .trim();
}

/**
 * Find any known Swiss city mentioned in free-form text. Returns the first
 * matched city token (normalized) or empty string. Used as a "rescue" path
 * when addressLocality is canton-only — we look at the description body
 * for a real city before deciding to drop the record.
 *
 * @param {string} text
 * @param {{ skipTokens?: Set<string>, cantonHint?: string, allowOfficialLocality?: boolean, includeEnglishExonyms?: boolean }} [options] - tokens to ignore. A
 *   skipped token does NOT abort the scan: the search continues so that a
 *   description reading "alle Mitarbeitenden in Winterthur" still resolves to
 *   Winterthur instead of the village of Alle (JU). Callers scanning free-form
 *   description text should pass TEXT_RESCUE_AMBIGUOUS_TOKENS — or, better,
 *   just call rescueSwissCityFromText(), which does it for them. English
 *   exonyms are excluded here unless a structured source-field caller opts in;
 *   rescueSwissCityFromText() accepts a sole exonym and rejects it only when
 *   the text supplies a competing foreign/multi-site signal.
 */
export function isKnownSwissLocationFieldToken(candidate, cantonHint = '') {
  if (isKnownSwissCity(candidate, cantonHint)) return true;
  // A field is authoritative even for a prose-ambiguous municipality alias
  // such as `Plan` (GE). The ambiguity guard belongs to free-text scanning;
  // an explicit locality value must still be usable without a canton field.
  const bfsCantons = swissMunicipalityCantons(candidate);
  if (bfsCantons.length === 1) return true;
  const token = normalizeToken(candidate);
  if (!token) return false;
  // The explicit location field may contain a real Swiss locality whose
  // canton is missing or stale (Nussbaumen, Wohlen, Le Crêt-du-Locle). The
  // field is authoritative, while description prose keeps the stricter
  // global/canton-scoped whitelist below.
  const owners = _officialLocalityCantonsByToken.get(token);
  if (!owners || owners.size === 0) return false;
  // A bare BFS homonym such as Buchs or Gossau remains ambiguous unless the
  // source supplies the owning canton. Official postal localities that are
  // not BFS homonyms (Nussbaumen, Feldmeilen, ...) remain valid field values
  // even when their source canton is stale or absent.
  if (bfsCantons.length > 1) {
    const canton = normalizeCantonCode(cantonHint);
    return Boolean(canton && bfsCantons.includes(canton));
  }
  return true;
}

export function findSwissCityInText(text = '', {
  skipTokens,
  cantonHint = '',
  allowOfficialLocality = false,
  includeEnglishExonyms = false,
} = {}) {
  if (!text || typeof text !== 'string') return '';
  const norm = normalizeToken(text);
  if (!norm) return '';
  const hasSwissFieldContext = /\b(?:switzerland|schweiz|suisse|svizzera|swiss)\b/i.test(text);
  // Tokenise on whitespace; bigrams + trigrams catch multi-word cities
  // like "La Chaux-de-Fonds", "Saint-Gall".
  const words = norm.split(' ').filter((w) => w.length >= 2);
  for (let n = 4; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const candidate = words.slice(i, i + n).join(' ');
      if (skipTokens?.has(candidate)) continue;
      if (!includeEnglishExonyms && !hasSwissFieldContext && STRUCTURED_ONLY_ENGLISH_EXONYM_TOKENS.has(candidate)) continue;
      if (allowOfficialLocality
        ? isKnownSwissLocationFieldToken(candidate, cantonHint)
        : isKnownSwissCity(candidate, cantonHint)) return candidate;
    }
  }
  return '';
}

// Municipality tokens that are ALSO everyday words in the languages job ads
// are written in (de/fr/it/en) or well-known company/brand names. Scanning a
// free-text description for a city name matches these constantly — "alle"
// ("all" in German) appears in almost every German ad — so a text rescue that
// accepts them manufactures a Swiss location out of thin air.
//
// Scope is deliberately narrow: this set applies ONLY to
// rescueSwissCityFromText() (free-text description scanning). It is NOT part
// of AMBIGUOUS_LOCATION_WORD_TOKENS, because an explicit `addressLocality` of
// "Rolle" or "Fully" IS a real location the author typed on purpose, and must
// keep resolving via isKnownSwissCity()/isCantonRelevant(). The bug class is
// text rescue, so the guard belongs on text rescue only.
//
// Evidence: run 31001482058 of location-quality-audit. Cross-joining the
// per-job report against data/jobs/by-crawler/ showed 1592 published jobs whose
// city had been overwritten by the description rescue; these tokens accounted
// for 1391 of them (87%). Worked example: Roche postings in Jakarta, Kyiv,
// Michigan, Mississauga and Petaling Jaya all shipped as "Alle" (JU) because
// their German description contains the word "alle". Bühler Group postings in
// Wuxi, Curitiba and Alzenau shipped as "Bühler" (AR) — the company's own name.
//
// Criterion for adding a token: a single- or multi-word BFS token that is a
// common de/fr/it/en word or a company name, CONFIRMED against audit data.
// Do not add distinctive town names (Locarno, Sion, Winterthur, ...) — those
// appearing in a description really do signal the job's location.
// Counts below are the observed bogus rewrites from that run.
export const TEXT_RESCUE_AMBIGUOUS_TOKENS = new Set([
  'alle',     // DE "all"                      — 705 bogus rewrites → Alle (JU)
  'rolle',    // DE/FR "role" / "rôle"         — 247 → Rolle (VD)
  'buhler',   // Bühler Group (company name)   —  97 → Bühler (AR)
  'premier',  // EN/FR "first"                 —  86 → Premier (VD)
  'le lieu',  // FR "the place/venue"          —  84 → Le Lieu (VD)
  'root',     // EN "root"                     —  56 → Root (LU)
  'fully',    // EN "fully"                    —  48 → Fully (VS)
  'taverne',  // DE/FR/IT "tavern"             —  30 → Taverne (TI)
  'messen',   // DE "trade fairs" / "to measure" — 20 → Messen (SO)
  'laufen',   // DE "to run"                   —  18 → Laufen (BL)
  'dorf',     // DE "village"                  —   3 → Dorf (ZH)
  'bullet',   // EN "bullet"                   —   2 → Bullet (VD)
  'lachen',   // DE "to laugh"                 —   2 → Lachen (SZ)
  'bulle',    // FR "bubble" — named as a known hazard in this file since the
              //   ≥4-char guard was added, but 5 chars, so never caught by it
  'port',     // EN/FR/DE "port"               —   1 → Port (BE)
  'lens',     // EN "lens"                     —   1 → Lens (VS)
  'wahlen',   // DE "elections"                —   1 → Wahlen (BL)
  'speicher', // DE "storage" / "memory"       —   1 → Speicher (AR)
  'riviera',  // generic geographic term       —   1 → Riviera (TI)
  // Found by re-running the audit join against the patched rescue: these were
  // the everyday words still anchoring foreign postings after the first pass.
  'meilen',   // DE "miles" — pulled Michigan/Tampa/Boston postings into Meilen (ZH)
  'gland',    // EN "gland" — pharma descriptions (Penzberg, Mannheim) → Gland (VD)
  'rossa',    // IT "red"   — Prada's Taichung postings → Rossa (GR)
  // #9846 (assembler replay on the slices of 2026-09-25): the company name in
  // "F. Hoffmann-La Roche" and in "la Roche Diagnostics", "de la Roche" —
  // 14 Roche postings abroad (Mississauga, Penzberg, Tucson, Tunis, …)
  // shipped as La Roche (FR).
  'la roche',
]);

// ─── Free-text scan with Unicode word boundaries (#9846) ───────────────────
// Description text is prose, so the scan works on WORDS as the text wrote them
// rather than on the ASCII-folded string findSwissCityInText() uses for
// location fields. Folding throws away three things that decide whether a
// municipality name in prose is really a place:
//
//   - the word boundary itself: folding turns every non-ASCII letter into a
//     separator, so "Großdietwil" (Grossdietwil, LU) became the words "gro"
//     + "dietwil", i.e. Dietwil (AG). A word here is a maximal run of Unicode
//     letters, marks and digits, folded only by stripping the accents. Always
//     applied;
//   - the hyphen: "Baden-Württemberg" is one foreign toponym, not the Aargau
//     town Baden followed by a second word, and "Hoffmann-La Roche" is a
//     company name, not the Fribourg village La Roche;
//   - the case: "tenero" (IT "tender") and "leuk" (NL "nice") are adjectives,
//     "la Roche" is the article before a company name; the villages are written
//     Tenero, Leuk, La Roche.
//
// The last two decide only in the foreign context of rescueSwissCityFromText():
// a job with a Swiss locality or postcode may well be in "Baden-Dättwil" or
// "Estavayer-le-Lac", and there the compound is Swiss.
const FREE_TEXT_WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
// A compound is two words joined by a hyphen with no space around it; a spaced
// dash ("Basel - Zürich") separates two places instead.
const COMPOUND_JOIN_RE = /^[-\u2010\u2011]$/u;
// An e-mail address or URL is an identifier, written in lower case whatever it
// names: "fisiocare.lugano@gmail.com" names Lugano as much as "Lugano" does.
const IDENTIFIER_RE = /@|:\/\/|^www\./iu;

function foldFreeTextWord(word) {
  return word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

// An elided article or preposition: the "L" of "L'Abbaye", the "d" of
// "Val-d'Illiez".
const ELISION_AFTER_RE = /^['’ʼ]/u;

function tokenizeFreeText(text) {
  const words = [];
  for (const match of text.matchAll(FREE_TEXT_WORD_RE)) {
    words.push({ raw: match[0], folded: foldFreeTextWord(match[0]), start: match.index, end: match.index + match[0].length });
  }
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1];
    words[i].joinsNext = Boolean(next) && COMPOUND_JOIN_RE.test(text.slice(words[i].end, next.start));
  }
  // Same length floor as findSwissCityInText() — a stray letter never takes
  // part in a candidate — except an elided "l'"/"d'", which is part of
  // official names such as L'Abbaye (VD) and Val-d'Illiez (VS).
  return words.filter((word) => word.folded.length >= 2 || ELISION_AFTER_RE.test(text.slice(word.end)));
}

/**
 * True when the candidate words[i..j] sit inside a longer hyphenated compound
 * that is not itself Swiss: "Baden-Württemberg", "Hoffmann-La Roche". The whole
 * compound being a Swiss name ("Basel-Stadt") or every other part being a Swiss
 * place ("Zürich-Oerlikon") keeps the match.
 */
function isInsideForeignCompound(words, i, j) {
  let first = i;
  while (first > 0 && words[first - 1].joinsNext) first--;
  let last = j;
  while (last < words.length - 1 && words[last].joinsNext) last++;
  if (first === i && last === j) return false;
  const compound = words.slice(first, last + 1).map((word) => word.folded).join(' ');
  if (_allSwissCityTokens.has(compound)) return false;
  const rest = [...words.slice(first, i), ...words.slice(j + 1, last + 1)];
  return !rest.every((word) => _allSwissCityTokens.has(word.folded));
}

/**
 * True when the text writes the candidate as the proper noun it would be if it
 * named the municipality: every word the BFS name capitalises starts with a
 * capital here too. "la Roche", "tenero", "leuk" fail; "Zurich" for Zürich,
 * "ZÜRICH" and "La Chaux-de-Fonds" pass, and so does a name inside an e-mail
 * address or URL.
 */
function isWrittenAsProperNoun(text, words, i, j, canonicalName) {
  let from = words[i].start;
  while (from > 0 && !/\s/u.test(text[from - 1])) from--;
  let to = words[j].end;
  while (to < text.length && !/\s/u.test(text[to])) to++;
  if (IDENTIFIER_RE.test(text.slice(from, to))) return true;
  const canonicalWords = canonicalName.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const aligned = canonicalWords.length === j - i + 1;
  for (let k = i; k <= j; k++) {
    const mustBeCapital = aligned ? /^\p{Lu}/u.test(canonicalWords[k - i]) : k === i;
    if (mustBeCapital && !/^\p{Lu}/u.test(words[k].raw)) return false;
  }
  return true;
}

// The employer's headquarters, not the job's workplace. The owner's rule for
// unknown geography is "no HQ fallback" (#9846): "mit Hauptsitz in Winterthur,
// Schweiz" in a Schkopau posting says where Sulzer is registered, and so does
// its Italian version "con sede a Winterthur" ("sede di lavoro", the
// workplace, is not a cue).
const HQ_CUE_BEFORE_RE = /(?:hauptsitz|hauptquartier|firmensitz|konzernsitz|stammsitz|headquarter(?:s|ed)?|head\s+office|\bhq|si[eè]ge(?:\s+social)?|quartier\s+g[eé]n[eé]ral|sede\s+(?:centrale|principale|legale|sociale)|con\s+sede|casa\s+madre)\b[^.;:!?\n]{0,30}$/iu;
// A clause is cut at sentence punctuation and brackets: "(u. a. Penzberg,
// Basel, Oceanside, Vacaville und South San Francisco)".
const CLAUSE_BREAK_RE = /[.;:!?()[\]\n•|]/u;
const LIST_ITEM_SPLIT_RE = /\s*(?:,|\/|&|\s(?:und|and|et|e|y|or|oder|ou|o)\s)\s*/iu;

/**
 * True when the candidate is one entry of a list of sites that also names a
 * place abroad: "offices across Geneva, Zurich, Barcelona, London",
 * "Penzberg, Basel, Oceanside, … South San Francisco". Such a list is the
 * employer's international footprint, not where this job is. A list of Swiss
 * sites only ("Luzern, Sursee und Wolhusen") still places the job in
 * Switzerland and keeps its match.
 */
function isInForeignSiteList(text, start, end, isForeignPlace) {
  if (typeof isForeignPlace !== 'function') return false;
  let from = start;
  while (from > 0 && !CLAUSE_BREAK_RE.test(text[from - 1])) from--;
  let to = end;
  while (to < text.length && !CLAUSE_BREAK_RE.test(text[to])) to++;
  const before = text.slice(from, start);
  const after = text.slice(end, to);
  // A candidate with no list separator right next to it is prose, not a list
  // entry.
  if (!LIST_ITEM_SPLIT_RE.test(before.slice(-8)) && !LIST_ITEM_SPLIT_RE.test(after.slice(0, 8))) return false;
  return [...before.split(LIST_ITEM_SPLIT_RE), ...after.split(LIST_ITEM_SPLIT_RE)]
    // A list entry is a place name of at most four words. The first and last
    // entries run into the prose around the list ("Avec des bureaux à
    // Genève"), so a longer item is read by its first and last four words.
    .flatMap((item) => {
      const itemWords = item.trim().split(/\s+/u).filter(Boolean);
      if (itemWords.length <= 4) return [itemWords.join(' ')];
      const edges = [];
      for (let k = 1; k <= 4; k++) edges.push(itemWords.slice(0, k).join(' '), itemWords.slice(-k).join(' '));
      return edges;
    })
    // Two-letter entries are department labels far more often than country
    // codes ("Sales, IT, Finance").
    .filter((phrase) => phrase.length >= 3)
    .some((phrase) => isForeignPlace(phrase));
}

/**
 * Guarded description-text rescue: returns the canonical name of the Swiss
 * municipality the text names, or '' when it names none that can be trusted.
 * Same scan order as findSwissCityInText() (three-word names first, then two,
 * then one), on Unicode words (see above), with these guards:
 *
 * - not an everyday word or company name (TEXT_RESCUE_AMBIGUOUS_TOKENS);
 * - the first name found must be ≥4 characters, otherwise there is no rescue:
 *   "Zug" (DE "train") never qualifies. The ≥4-char rule alone let through
 *   "Alle", "Root", "Rolle", "Fully" and "Bulle", ~1.4k mislocated jobs, hence
 *   the blocklist. A short name still ends the scan, as before #9846: the A/B
 *   of that PR measured that scanning past it re-admits German postings in
 *   "Neuenburg am Rhein" as Neuchâtel and moves the city of ~40 Swiss rows;
 * - with `foreignContext`, set by a caller whose own locality names no Swiss
 *   place (unknown geography, fail-closed per the owner's rule, #9846), four
 *   more: the name is not part of a foreign hyphenated compound
 *   (Baden-Württemberg), it is written as a proper noun (articles and common
 *   words fail), it is not the employer's headquarters, and it is not one
 *   entry of a list of sites that names a place abroad. `isForeignPlace`
 *   recognises those places; without it the list guard is off.
 *
 * A blocklisted or guarded name does not stop the scan. Single source of truth
 * for every DESCRIPTION-text rescue call site — never inline the raw
 * canonicalSwissCityName(findSwissCityInText(...)) expression instead. To pull
 * a city out of a location FIELD, use swissCityFromLocationField() below.
 *
 * @param {string} text
 * @param {{ foreignContext?: boolean, isForeignPlace?: (item: string) => boolean, skipTokens?: Set<string> }} [options]
 * @returns {string}
 */
export function rescueSwissCityFromText(text = '', { foreignContext = false, isForeignPlace, skipTokens } = {}) {
  if (!text || typeof text !== 'string') return '';
  const words = tokenizeFreeText(text);
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const j = i + n - 1;
      const candidate = words.slice(i, j + 1).map((word) => word.folded).join(' ');
      const englishExonymHasCompetingSignal = STRUCTURED_ONLY_ENGLISH_EXONYM_TOKENS.has(candidate)
        && (isInsideForeignCompound(words, i, j)
          || isInForeignSiteList(
            text,
            words[i].start,
            words[j].end,
            isForeignPlace,
          ));
      if (TEXT_RESCUE_AMBIGUOUS_TOKENS.has(candidate)
        || englishExonymHasCompetingSignal
        || skipTokens?.has(candidate)
        || !_strictSwissCityTokens.has(candidate)) continue;
      if (candidate.length < 4) return '';
      const canonicalName = STRUCTURED_ONLY_ENGLISH_EXONYM_CANONICAL_NAMES.get(candidate)
        || canonicalSwissCityName(candidate);
      if (foreignContext) {
        const start = words[i].start;
        const end = words[j].end;
        if (isInsideForeignCompound(words, i, j)) continue;
        if (!isWrittenAsProperNoun(text, words, i, j, canonicalName)) continue;
        if (HQ_CUE_BEFORE_RE.test(text.slice(Math.max(0, start - 60), start))) continue;
        if (isInForeignSiteList(text, start, end, isForeignPlace)) continue;
      }
      return canonicalName;
    }
  }
  return '';
}

const TITLE_PART_RE = /\s[-–—]\s|[,;:|()/&]|\s(?:und|et|and|oder|ou|or)\s/iu;

/**
 * Where in an area the ad's title places the job: a town or a canton written as
 * a part of its own («… Affluent - Bulle (80-100%)», «… post-maturité - JU -
 * Mars»), or a town named in it. For a location that is only an area, whose
 * record canton is one of several. Null when the title names no place there, a
 * name that two of the cantons share, or places of two cantons («Lausanne /
 * Genève»): the first one is no better than the second.
 *
 * @param {string} title
 * @param {Set<string>} area
 * @returns {{ town: string, canton: string } | null}
 */
export function placeInTitle(title, area) {
  const cantonsWith = (name) => [...area]
    .filter((code) => isKnownSwissMunicipalityInCanton(name, code, { allowOfficialLocality: true }));
  const towns = new Map();
  const cantons = new Set();
  const parts = String(title || '').split(TITLE_PART_RE).map((part) => part.trim()).filter(Boolean);
  for (const part of parts) {
    const owners = cantonsWith(part);
    if (owners.length === 1) towns.set(canonicalSwissCityName(part), owners[0]);
    if (owners.length > 0) continue;
    const named = area.has(part) ? [part] : [...cantonsNamedByLocationLabel(part) || []].filter((code) => area.has(code));
    if (named.length === 1) cantons.add(named[0]);
  }
  const skipTokens = new Set();
  for (let town = rescueSwissCityFromText(title); town; town = rescueSwissCityFromText(title, { skipTokens })) {
    const token = normalizeToken(town);
    if (skipTokens.has(token)) break;
    skipTokens.add(token);
    const owners = cantonsWith(town);
    if (owners.length === 1) towns.set(town, owners[0]);
  }
  for (const canton of towns.values()) cantons.add(canton);
  if (cantons.size !== 1) return null;
  return { town: towns.size === 1 ? [...towns.keys()][0] : '', canton: [...cantons][0] };
}

/**
 * Extract the Swiss city named inside a LOCATION FIELD — `addressLocality`,
 * `location`, a crawler's raw location string. Companion to
 * rescueSwissCityFromText, and the reason the two are separate functions:
 *
 *   - a description is prose the author never intended as an address, so a
 *     municipality name appearing in it is usually an everyday word →
 *     TEXT_RESCUE_AMBIGUOUS_TOKENS applies, and "Ihre Rolle im Team" must not
 *     resolve to Rolle (VD);
 *   - a location field is a place the author typed on purpose, so "Rolle" there
 *     IS Rolle (VD) → no blocklist, and no ≥4-char rule either.
 *
 * Handles the decoration crawlers wrap around a city name: "Baden, Aargau",
 * "Luzern / hybrid", "2540 Grenchen Phone", "Visp-Eyholz", and the umlauts a
 * source cannot write ("BUELACH", "KOENIZ"). A canton hint
 * also makes a bare homonym inside a decorated field safe ("Gossau, SG",
 * "Bremgarten, Aargau"). Returns '' when the field names no known Swiss
 * municipality.
 *
 * Exists so neither behaviour is expressed by inlining
 * canonicalSwissCityName(findSwissCityInText(...)) at a call site, where the
 * choice of blocklist-or-not becomes invisible and drifts.
 *
 * @param {string} value
 * @param {{ allowUnqualifiedEnglishExonyms?: boolean }} [options]
 */
const SWISS_CANTON_CODE_MARKER_SOURCE = `(?:${ALL_CANTON_CODES.join('|')})`;
const SWISS_CANTON_CODE_MARKER_RE = new RegExp(
  `\\b${SWISS_CANTON_CODE_MARKER_SOURCE}\\b`,
  'gi',
);
const SWISS_LOCATION_FIELD_MARKER_RE = new RegExp(
  `\\b(?:${SWISS_CANTON_CODE_MARKER_SOURCE}|CH|CHE|756)\\b`,
  'i',
);

function locationCantonMarkers(raw = '') {
  return [...String(raw || '').matchAll(SWISS_CANTON_CODE_MARKER_RE)]
    .map(([marker]) => marker.toUpperCase());
}

function stripLocationCantonMarker(city = '') {
  return String(city || '')
    .replace(new RegExp(`\\s*\\(?${SWISS_CANTON_CODE_MARKER_SOURCE}\\)?$`, 'i'), '')
    .trim();
}

function hasMatchingCantonMarker(raw, city, { includeOfficialLocalities = false } = {}) {
  const markers = locationCantonMarkers(raw);
  if (!markers.length) return true;
  const cityCantons = swissMunicipalityCantons(stripLocationCantonMarker(city), { includeOfficialLocalities });
  return markers.every((marker) => cityCantons.includes(marker));
}

function findSwissCityInCantonText(text = '', canton = '') {
  const normalized = normalizeToken(text);
  if (!normalized || !canton) return '';
  const words = normalized.split(' ').filter((word) => word.length >= 2);
  for (let n = 3; n >= 1; n -= 1) {
    for (let i = 0; i + n <= words.length; i += 1) {
      const candidate = words.slice(i, i + n).join(' ');
      if (isKnownSwissMunicipalityInCanton(candidate, canton, { allowOfficialLocality: true })) return candidate;
    }
  }
  return '';
}

/**
 * A recognised town as the source spells it. The lookups work on folded words,
 * and a name the directories list only with its canton («Pfäffikon ZH») has no
 * canonical form to go back to: «pfaffikon» would be published as Pfaffikon.
 */
function townAsSpelledInField(city, raw, cantonHint = '') {
  const token = normalizeToken(city);
  if (!token) return '';
  const spelled = normalizeToken(raw) === token ? raw : wordsOfField(raw, token);
  const known = accentedHomograph(spelled)?.name || _canonicalCityNameByToken.get(token);
  if (known) return known;
  if (/\p{Ll}/u.test(spelled) && /^\p{Lu}/u.test(spelled)) return spelled;
  return _canonicalCityNameByToken.get(normalizeToken(`${city} ${cantonHint}`)) || canonicalSwissCityName(city);
}

/** The run of words of `raw` that folds to `token`, or ''. */
function wordsOfField(raw, token) {
  const words = [...raw.matchAll(FREE_TEXT_WORD_RE)];
  for (let i = 0; i < words.length; i += 1) {
    for (let j = i; j < words.length; j += 1) {
      const run = raw.slice(words[i].index, words[j].index + words[j][0].length);
      const folded = normalizeToken(run);
      if (folded === token) return run;
      if (folded.length > token.length) break;
    }
  }
  return '';
}

function canonicalLocationFieldCity(city, markers, raw, cantonHint, { includeOfficialLocalities = false } = {}) {
  const canonical = townAsSpelledInField(city, raw, cantonHint);
  if (markers.length !== 1 || /\\([A-Z]{2}\\)$/i.test(canonical)) return canonical;
  const bareCity = stripLocationCantonMarker(city);
  if (swissMunicipalityCantons(bareCity, { includeOfficialLocalities }).length <= 1) return canonical;
  const qualified = `${bareCity} ${markers[0]}`;
  return _canonicalCityNameByToken.has(normalizeToken(qualified))
    ? canonicalSwissCityName(qualified)
    : `${townAsSpelledInField(bareCity, raw)} ${markers[0]}`;
}

function englishExonymFromLocationField(value = '', allowUnqualifiedEnglishExonyms = false) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const candidate = findSwissCityInText(raw, { includeEnglishExonyms: true });
  if (!candidate || !STRUCTURED_ONLY_ENGLISH_EXONYM_TOKENS.has(candidate)) return '';

  // An exact field, an explicit Swiss marker, or a work-mode decoration is a
  // source-backed location shape. A bare English token embedded in an
  // unqualified multi-site list is not: `Paris, Geneva, London` must not win
  // over an independently rescued city from the vacancy text.
  const withoutWorkMode = raw.replace(WORK_MODE_TOKEN_RE, '$1 ');
  const hasWorkMode = withoutWorkMode !== raw;
  const hasSwissMarker = SWISS_COUNTRY_RE.test(raw) || SWISS_LOCATION_FIELD_MARKER_RE.test(raw);
  if (hasSwissMarker && !hasMatchingCantonMarker(raw, candidate, { includeOfficialLocalities: true })) return '';
  return allowUnqualifiedEnglishExonyms
    || normalizeSwissTargetLocationText(raw) === candidate
    || hasWorkMode
    || hasSwissMarker
    ? candidate
    : '';
}

export function swissCityFromLocationField(value = '', cantonHintOrOptions = '') {
  const raw = String(value || '').trim();
  const options = cantonHintOrOptions && typeof cantonHintOrOptions === 'object'
    ? cantonHintOrOptions
    : {};
  const cantonHint = typeof cantonHintOrOptions === 'string' ? cantonHintOrOptions : '';
  const allowUnqualifiedEnglishExonyms = options.allowUnqualifiedEnglishExonyms === true;
  if (!raw) return '';
  const markers = locationCantonMarkers(raw);
  const directFieldCity = [raw, raw.replace(/([aou])e/gi, '$1')]
    .find((name) => isKnownSwissLocationFieldToken(name, cantonHint)) || '';
  const scopedCity = markers.length === 1
    ? findSwissCityInCantonText(raw, markers[0])
    : '';
  const hintedCity = cantonHint
    ? findSwissCityInText(raw, {
      cantonHint,
      allowOfficialLocality: true,
    })
    : '';
  const city = directFieldCity
    || scopedCity
    || hintedCity
    || findSwissCityInText(raw, {
      allowOfficialLocality: true,
    })
    || englishExonymFromLocationField(value, allowUnqualifiedEnglishExonyms);
  if (!city || !hasMatchingCantonMarker(raw, city, { includeOfficialLocalities: true })) return '';
  return canonicalLocationFieldCity(city, markers, raw, cantonHint, { includeOfficialLocalities: true });
}

/**
 * The town of `canton` a location field names, or ''. For a field that lists
 * several places («Basel oder Aarau» on an Aargau record).
 *
 * @param {string} value
 * @param {string} canton
 * @returns {string}
 */
export function swissCityOfCantonInLocationField(value = '', canton = '') {
  const raw = String(value || '').trim();
  const city = findSwissCityInCantonText(raw, normalizeCantonCode(canton));
  return city ? townAsSpelledInField(city, raw) : '';
}

// A work mode written where a city would go: EN/DE/FR/IT forms seen on
// Workday, Greenhouse and Personio boards (`Remote`, `Homeoffice`,
// `Télétravail`, `Telelavoro`, `Hybrid`), alone or decorated with a country or
// region (`Remote, Switzerland`, `Switzerland - Remote`, `Hybrid (CH)`).
// Letter-bounded, so it never matches inside a longer word. The leading
// boundary is captured (group 1) and put back by the replacement instead of
// being a lookbehind: this module reaches client bundles, and a regex
// lookbehind crashes older Safari/WebKit at parse time (#1996).
const WORK_MODE_TOKEN_RE = /(^|[^\p{L}\p{N}])(?:remote|remoto|home[\s-]*office|work[\s-]+from[\s-]+home|hybrid|hybride|ibrido|t[eé]l[eé]travail|telelavoro|telearbeit|smart[\s-]*working)(?![\p{L}\p{N}])/giu;

/**
 * True when a location label names a work mode — "Remote", "Home Office",
 * "Homeoffice", "Hybrid", "Télétravail", "Telelavoro", alone or with a
 * country or region ("Remote, Switzerland", "Home Office - Switzerland",
 * "Hybrid (CH)", "Telelavoro - Ticino") — and NO Swiss municipality. Such a
 * label names no place, so a crawler must skip the job instead of stamping it
 * with its HQ city or canton: unknown geography stays fail-closed (issue 9839).
 *
 * A label that also names a municipality is a place qualified by a work mode
 * and returns false: "Remote - Zurich" and "Zürich Hybrid" name Zürich. A
 * canton is not a municipality: "Hybrid (ZH)" names no place.
 */
export function isWorkModeLocationLabel(value = '') {
  const text = String(value || '').trim();
  if (!text) return false;
  const withoutWorkMode = text.replace(WORK_MODE_TOKEN_RE, '$1 ');
  if (withoutWorkMode === text) return false;
  return !swissCityFromLocationField(withoutWorkMode);
}

// ─── Liechtenstein postal-code helper ──────────────────────────────────────
// Liechtenstein (FL) shares CH-style 4-digit postcodes in the 9485-9498 range.
// Crawlers must reject these because FL is not part of CH and is out of scope
// for the canton inference / SEO landings. Used by `canton-quorum-gate.mjs`.

/**
 * True if the given postal code is in the Liechtenstein range (9485-9498).
 * Accepts string or number; returns false for anything malformed.
 *
 * @param {string|number} code
 * @returns {boolean}
 */
export function isLiechtensteinPostalCode(code) {
  if (code === null || code === undefined) return false;
  const digits = String(code).trim().match(/^\d{4}$/);
  if (!digits) return false;
  const n = Number(digits[0]);
  return n >= 9485 && n <= 9498;
}

// Re-export for convenience
export { TARGET_CANTONS, isTargetCanton } from './crawler-location-config.mjs';
