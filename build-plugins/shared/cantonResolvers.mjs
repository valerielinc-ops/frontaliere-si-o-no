// build-plugins/shared/cantonResolvers.mjs
//
// Single source of truth for the canton URL-section + job→canton resolver
// logic. Pure and data-injected (no `fs`, no JSON import) so it loads unchanged
// in BOTH runtimes that need it:
//   • the Vite-bundled build-plugin context, via the typed shim
//     `cantonSection.ts` (which feeds the JSON it imports statically), and
//   • raw-`node` CI scripts, via
//     `scripts/migrate-all-known-job-slugs-canton-aware.mjs` (which reads the
//     JSON with `fs` and passes it in).
//
// Before this module the resolver logic existed as TWO literal copies — the
// migration script "mirrored" `cantonSection.ts` by hand. That left a silent
// drift risk (#1890): if the copies diverged on a future refactor, the slug
// registry migration and the active page-emit would resolve DIFFERENT canton
// sections → a non-TI job whose soft-landing is no longer skipped via
// `activeJobDirs` → wrong (TI) canonical. Keeping ONE implementation here makes
// that drift impossible by construction.
//
// Same shim pattern as `viteAssetHashRx.mjs` (+ its `.ts` re-export).

export const AGGREGATE_KEY = '_AGGREGATE_';

export const SECTION_LEGACY_TI = {
  it: 'cerca-lavoro-ticino', // cathedral-allow: canonical TI legacy section table (single source of truth)
  en: 'find-jobs-ticino', // cathedral-allow: canonical TI legacy section table (single source of truth)
  de: 'jobs-im-tessin', // cathedral-allow: canonical TI legacy section table (single source of truth)
  fr: 'trouver-emploi-tessin', // cathedral-allow: canonical TI legacy section table (single source of truth)
};

/** Canonical SPA-prefixed roots for raw-Node and typed build-plugin consumers. */
export const SECTION_LEGACY_TI_ROOT = Object.freeze(Object.fromEntries(
  Object.entries(SECTION_LEGACY_TI).map(([loc, segment]) => [loc, `${loc === 'it' ? '' : `/${loc}`}/${segment}`]),
));

/** Canonical TI roots with the trailing slash used by href/path consumers. */
export const SECTION_LEGACY_TI_PATH = Object.freeze(Object.fromEntries(
  Object.entries(SECTION_LEGACY_TI_ROOT).map(([loc, root]) => [loc, `${root}/`]),
));

/** Clean city hubs still owned by the legacy Ticino route branch. */
export const TI_LEGACY_CITY_HUB_SLUGS = Object.freeze([
  'lugano',
  'mendrisio',
  'bellinzona',
  'locarno',
  'chiasso',
]);

const SECTION_PREFIX_BY_LOCALE = {
  it: 'cerca-lavoro', en: 'find-jobs', de: 'jobs-in', fr: 'trouver-emploi',
};

// Normalize for city → canton lookup. NFD-decompose, strip combining diacritics
// (U+0300–U+036F), lowercase, trim. Matches input "Zurich" against stored
// "Zürich" so jobs whose `location` comes from a non-German source still
// resolve to ZH.
export function normalizeCityKey(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Normalize a municipality to the slug emitted by the city-hub router. */
export function normalizeCitySlug(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\([a-z]+\)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Bind the resolver logic to a set of reference data. Callers supply the parsed
 * `canton-url-slugs.json` and `canton-municipalities.json` (however their
 * runtime loads them) and receive the resolver functions.
 *
 * @param {{ cantonSlugFile: any, municipalitiesFile: any }} data
 */
export function createCantonResolvers({ cantonSlugFile, municipalitiesFile }) {
  const cantons = cantonSlugFile.cantons;
  const cantonGroups = cantonSlugFile.cantonGroups ?? {};
  const aggregateSlugs = cantonSlugFile.aggregate;

  const memberToGroup = {};
  for (const [group, info] of Object.entries(cantonGroups)) {
    for (const member of info.members) memberToGroup[member] = group;
  }

  // The router's city-vs-job decision is data-driven for new canton sections.
  // Keep the same municipality-only population here; aliases are used for job
  // location resolution but are not emitted as city-hub routes by the router.
  const citySlugsByCanton = new Map();
  const citySlugOwners = new Map();
  for (const [canton, info] of Object.entries(municipalitiesFile.cantons ?? {})) {
    const citySlugs = new Set(
      (info.municipalities ?? []).map(normalizeCitySlug).filter(Boolean),
    );
    citySlugsByCanton.set(canton, citySlugs);
    for (const slug of citySlugs) {
      const owners = citySlugOwners.get(slug) ?? new Set();
      owners.add(canton);
      citySlugOwners.set(slug, owners);
    }
  }

  const citySlugsByScope = new Map([[AGGREGATE_KEY, new Set(citySlugOwners.keys())]]);
  for (const code of new Set([
    ...Object.keys(cantons),
    ...Object.keys(cantonGroups),
    ...Object.keys(memberToGroup),
  ])) {
    const scope = memberToGroup[code] ?? code;
    const group = cantonGroups[scope];
    citySlugsByScope.set(
      code,
      group?.members?.length
        ? new Set(group.members.flatMap((member) => [...(citySlugsByCanton.get(member) ?? [])]))
        : citySlugsByCanton.get(code) ?? new Set(),
    );
  }

  function citySlugsForCanton(cantonCode) {
    const code = String(cantonCode || '').toUpperCase().trim();
    return citySlugsByScope.get(code) ?? new Set();
  }

  /** Mirror cityJobsHub.isKnownCityHub without importing the SPA into Node. */
  function isKnownCityHubSlug(citySlug, cantonCode) {
    const normalized = normalizeCitySlug(citySlug);
    if (!normalized) return false;
    if (cantonCode) return citySlugsForCanton(cantonCode).has(normalized);
    return citySlugOwners.get(normalized)?.size === 1;
  }

  function resolveCantonGroup(cantonCode) {
    const code = String(cantonCode || '').toUpperCase().trim();
    if (!code) return 'TI';
    return memberToGroup[code] ?? code;
  }

  function getCantonUrlSlug(code, locale) {
    if (code === AGGREGATE_KEY) return aggregateSlugs[locale] ?? aggregateSlugs.it;
    const entry = cantons[code];
    return entry?.[locale] ?? aggregateSlugs[locale] ?? aggregateSlugs.it;
  }

  function resolveCantonSection(locale, cantonCode) {
    const raw = String(cantonCode || '').toUpperCase();
    if (!raw || raw === 'TI') return SECTION_LEGACY_TI[locale];
    if (raw === AGGREGATE_KEY) {
      return `${SECTION_PREFIX_BY_LOCALE[locale]}-${getCantonUrlSlug(AGGREGATE_KEY, locale)}`;
    }
    const code = resolveCantonGroup(raw);
    if (locale === 'de') {
      const entry = cantons[code];
      if (entry?.dePrefix) return `${entry.dePrefix}${entry.de}`;
    }
    return `${SECTION_PREFIX_BY_LOCALE[locale]}-${getCantonUrlSlug(code, locale)}`;
  }

  function resolveCantonFromSection(locale, section) {
    // URL demand paths can reach this resolver with an arbitrary first segment.
    if (!Object.hasOwn(SECTION_LEGACY_TI, locale)) return null;
    const target = String(section || '').toLowerCase().trim();
    if (!target) return null;
    const candidates = new Set([AGGREGATE_KEY, ...Object.keys(cantons)]);
    for (const code of candidates) {
      if (resolveCantonSection(locale, code).toLowerCase() === target) return code;
    }
    return null;
  }

  const CITY_TO_CANTON = (() => {
    const out = {};
    const cantonsData = municipalitiesFile.cantons;
    for (const [canton, info] of Object.entries(cantonsData)) {
      const places = [
        ...(info.municipalities || []),
        ...(info.aliases || []),
      ];
      for (const city of places) {
        const normalized = normalizeCityKey(city);
        if (!normalized) continue;
        // Keep both the exact disambiguated form ("Rotkreuz (ZG)") and its
        // bare form. Manual aliases carry the same locality knowledge as BFS
        // municipalities; omitting them made exonyms such as Bienne/Geneva
        // fall back to TI whenever the job arrived without a structured
        // canton.
        out[normalized] = canton;
        out[normalized.split(' (')[0].trim()] = canton;
      }
    }
    return out;
  })();

  function resolveJobLocationCanton(job) {
    // German long form "Sankt X" → canonical "St. X" so it hits the same
    // municipality keys ("st. gallen", "st. margrethen") indexed below.
    // Cheap normalisation done once before splitting on commas/parens.
    const locRaw = normalizeCityKey(String(job.location || ''));
    const loc = locRaw.replace(/\bsankt\s+/g, 'st. ');
    // 1) Try the full city up to the first comma/paren (handles "Lugano, TI" → "lugano").
    const fullCity = loc.split(/[,(]/)[0].trim();
    if (fullCity && CITY_TO_CANTON[fullCity]) return resolveCantonGroup(CITY_TO_CANTON[fullCity]);
    // 2) Tokenize the remainder for compound locations like "Davos Klosters",
    //    "Aesch ZH", "Biel Bienne", etc. Walk tokens and first match wins.
    const tokens = loc.replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      if (CITY_TO_CANTON[token]) return resolveCantonGroup(CITY_TO_CANTON[token]);
      // Bare two-letter canton code embedded in the location string
      // (e.g. "Aesch ZH"). Cheap last-mile fallback before TI.
      const up = token.toUpperCase();
      if (cantons[up] || memberToGroup[up]) return resolveCantonGroup(up);
    }
    return null;
  }

  // A canton NAME cut short by a source field width ("Walli", "Lucer") names
  // its canton when exactly one canton has a localized name starting with it.
  // A prefix shared by two cantons ("Basel", "Appen") stays unresolved, and
  // anything shorter than TRUNCATED_NAME_MIN_LENGTH is too weak to be a name.
  const TRUNCATED_NAME_MIN_LENGTH = 5;
  const cantonCodesByNamePrefix = (() => {
    const names = [];
    for (const [code, entry] of Object.entries(cantons)) {
      for (const [key, value] of Object.entries(entry)) {
        if (key === 'dePrefix' || typeof value !== 'string') continue;
        names.push([normalizeCityKey(value), code]);
      }
    }
    return names;
  })();

  function resolveTruncatedCantonName(raw) {
    const prefix = normalizeCityKey(raw);
    if (prefix.length < TRUNCATED_NAME_MIN_LENGTH || !/^[a-z]+$/.test(prefix)) return null;
    const owners = new Set(
      cantonCodesByNamePrefix
        .filter(([name]) => name.startsWith(prefix))
        .map(([, code]) => resolveCantonGroup(code)),
    );
    return owners.size === 1 ? [...owners][0] : null;
  }

  /** A known canton code, or the unique canton a truncated name points to. */
  function resolveExplicitCanton(rawCanton) {
    const explicit = String(rawCanton || '').toUpperCase().trim();
    if (!explicit) return null;
    if (cantons[explicit] || memberToGroup[explicit]) return resolveCantonGroup(explicit);
    return resolveTruncatedCantonName(explicit);
  }

  function resolveKnownJobCanton(job) {
    if (String(job.canton || '').trim()) {
      // An invalid explicit value is evidence of an unresolved/conflicting
      // record. Do not replace it with a location-based guess.
      return resolveExplicitCanton(job.canton);
    }
    return resolveJobLocationCanton(job);
  }

  function resolveJobCanton(job) {
    return resolveExplicitCanton(job.canton)
      || resolveJobLocationCanton(job)
      || 'TI';
  }

  const ALL_CANTON_CODES = Object.freeze(Object.keys(cantons).sort());

  return {
    resolveCantonGroup,
    getCantonUrlSlug,
    resolveCantonSection,
    resolveCantonFromSection,
    isKnownCityHubSlug,
    resolveKnownJobCanton,
    resolveJobCanton,
    ALL_CANTON_CODES,
  };
}
