/**
 * Canton list helper — exposes the 26 Swiss canton ISO codes plus per-locale
 * display labels.
 *
 * URL slugs are sourced from `data/canton-url-slugs.json` (single source of
 * truth used by the URL router + every SEO build plugin); display names come
 * from `CANTON_DISPLAY_NAMES`, the table of the static pages, because a slug
 * has lost its diacritics. The slug file collapses
 * AI/AR onto "APPENZELLO" and BL/BS onto "BASILEA" so the URL/shard emission
 * layer can group half-cantons, but the UI still surfaces the 26 individual
 * codes — when the user picks AI we expand it to a full "Appenzello Interno"
 * label here.
 *
 * Cathedral CH-wide expansion (PRs #54-60) — used by the Job Alert form's
 * canton geo-filter selector.
 */

import CANTON_URL_SLUGS_RAW from '../data/canton-url-slugs.json' with { type: 'json' };
import { CANTON_DISPLAY_NAMES } from '../packages/articles/engine/shared/cantonDisplayNames.mjs';

export type CantonLocale = 'it' | 'en' | 'de' | 'fr';

interface CantonUrlSlugsShape {
  cantons: Record<string, Record<CantonLocale, string>>;
  cantonGroups?: Record<string, { members: readonly string[] }>;
}

const RAW = CANTON_URL_SLUGS_RAW as unknown as CantonUrlSlugsShape;

// Member → group lookup (e.g. AI → APPENZELLO). Built once at module load.
const MEMBER_TO_GROUP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const groups = RAW.cantonGroups ?? {};
  for (const [groupKey, def] of Object.entries(groups)) {
    for (const member of def?.members ?? []) {
      map.set(String(member).toUpperCase(), groupKey);
    }
  }
  return map;
})();

// Localized full names for the half-cantons (AI/AR/BL/BS). The group slug only
// stores the shared "Appenzello"/"Basilea" prefix — these tables provide the
// disambiguator that users expect in a 26-canton picker.
const HALF_CANTON_LABELS: Record<string, Record<CantonLocale, string>> = {
  AI: {
    it: 'Appenzello Interno',
    de: 'Appenzell Innerrhoden',
    fr: 'Appenzell Rhodes-Intérieures',
    en: 'Appenzell Innerrhoden',
  },
  AR: {
    it: 'Appenzello Esterno',
    de: 'Appenzell Ausserrhoden',
    fr: 'Appenzell Rhodes-Extérieures',
    en: 'Appenzell Ausserrhoden',
  },
  BL: {
    it: 'Basilea Campagna',
    de: 'Basel-Landschaft',
    fr: 'Bâle-Campagne',
    en: 'Basel-Landschaft',
  },
  BS: {
    it: 'Basilea Città',
    de: 'Basel-Stadt',
    fr: 'Bâle-Ville',
    en: 'Basel-Stadt',
  },
};

/**
 * Expand a URL canton code to its member BFS codes. For real cantons the
 * input is returned as a single-element array unchanged. For group codes
 * (`BASILEA` → `['BL','BS']`, `APPENZELLO` → `['AI','AR']`) the members
 * are returned.
 *
 * Used wherever a downstream filter compares against `job.canton` (the
 * BFS code on the data side) but the URL-driven canton may be a group
 * code. Without this expansion, `scopeJobsToCanton(jobs, 'BASILEA')`
 * silently yields zero rows because no job has `canton === 'BASILEA'`.
 */
export function expandCantonGroup(code: string): string[] {
  const upper = String(code || '').toUpperCase().trim();
  if (!upper) return [];
  const groupDef = RAW.cantonGroups?.[upper];
  if (groupDef?.members && groupDef.members.length > 0) {
    return groupDef.members.map((m) => String(m).toUpperCase());
  }
  return [upper];
}

/**
 * Resolve a real BFS canton code to its URL/shard group key: AI/AR collapse
 * onto `APPENZELLO`, BL/BS onto `BASILEA`; every other code (and the
 * `_AGGREGATE_` sentinel) round-trips unchanged.
 *
 * The inverse of {@link expandCantonGroup}, and the ONE home for that
 * inversion on the services side — `services/router.ts` (URL emission) and
 * `services/jobCantonShards.ts` (shard addressing) both delegate here rather
 * than rebuilding their own member→group map from `cantonGroups`.
 *
 * That matters concretely: re-deriving this normalisation instead of sharing
 * it is what produced the half-canton shard 404s (a bridge asked for `BS-it.json`,
 * a file the URL layer never emits because BL+BS are merged). With one
 * implementation a change to the `cantonGroups` shape cannot land in one
 * consumer and silently miss the other.
 *
 * Shares MEMBER_TO_GROUP with getCantonLabel, so labels and grouping cannot
 * disagree either.
 *
 * NB: this uppercases its input. Callers that must preserve the corpus's exact
 * casing (e.g. bucketing jobs by `job.canton`, where `scopeJobsToCanton`
 * compares case-sensitively) should bucket through `expandCantonGroup` instead.
 */
export function resolveCantonGroup(code: string): string {
  const upper = String(code || '').toUpperCase().trim();
  if (!upper) return upper;
  return MEMBER_TO_GROUP.get(upper) ?? upper;
}

/**
 * 2-letter ISO canton codes (uppercase) — sorted alphabetically for stable
 * UI ordering. Frozen at module load. Always 26 entries (expands AI/AR/BL/BS
 * even though the URL slugs collapse them onto APPENZELLO/BASILEA).
 */
export const CANTON_CODES: ReadonlyArray<string> = Object.freeze(
  (() => {
    const set = new Set<string>();
    for (const key of Object.keys(RAW.cantons)) {
      const members = RAW.cantonGroups?.[key]?.members;
      if (members && members.length > 0) {
        for (const m of members) set.add(String(m).toUpperCase());
      } else {
        set.add(key);
      }
    }
    return [...set].sort();
  })(),
);

function slugToLabel(slug: string): string {
  return slug
    .split('-')
    .map((part) => (part.length === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

/** URL group key of a code (`ZH` → `ZH`, `BL` → `BASILEA`), or undefined. */
function cantonEntryKey(upper: string): string | undefined {
  return RAW.cantons[upper] ? upper : MEMBER_TO_GROUP.get(upper);
}

/**
 * Localised display label for a canton (e.g. `TI` + `it` → "Ticino", `ZH` +
 * `de` → "Zürich"). Falls back to the canton code if no localized label is
 * available. Display only: search matching goes through `cantonSearchTokens`.
 */
export function getCantonLabel(code: string, locale: CantonLocale): string {
  const upper = String(code || '').toUpperCase();
  const halfCanton = HALF_CANTON_LABELS[upper];
  if (halfCanton) return halfCanton[locale] || halfCanton.it || upper;

  const key = cantonEntryKey(upper);
  const names = key
    ? (CANTON_DISPLAY_NAMES as Readonly<Record<string, Record<CantonLocale, string>>>)[key]
    : undefined;
  return names?.[locale] || names?.it || upper;
}

/**
 * Search spelling of a canton: the URL-slug words, not the display name. The
 * cluster haystacks do not strip punctuation, so "St. Gallen" or "Saint-Gall"
 * would stop matching the tokens "st" and "gall".
 */
function cantonSearchName(upper: string, locale: CantonLocale): string {
  const halfCanton = HALF_CANTON_LABELS[upper];
  if (halfCanton) return halfCanton[locale] || halfCanton.it;
  const key = cantonEntryKey(upper);
  const slug = key ? RAW.cantons[key][locale] || RAW.cantons[key].it : '';
  return slug ? slugToLabel(slug) : upper;
}

/**
 * French "in the canton of X" phrase: elision before a vowel, "du Jura", "des Grisons". The one
 * home of the rule, shared by the SPA (`services/i18n.ts`) and the static job
 * pages; their idiomatic forms ("au Tessin", "en Valais"…) stay with them.
 */
export function frenchCantonOfPhrase(name: string): string {
  if (['Jura', 'Tessin', 'Valais'].includes(name)) return `dans le canton du ${name}`;
  if (name === 'Grisons') return 'dans le canton des Grisons';
  return `dans le canton ${/^[aeiou]/i.test(name) ? "d'" : 'de '}${name}`;
}

/** The French rule without «dans le», for «le …» and «du …»: «canton d'Argovie». */
export function frenchCantonNoun(name: string): string {
  return frenchCantonOfPhrase(name).replace(/^dans le /, '');
}

/** The canton as a French subject or object: «le canton de Vaud», «la Suisse». */
export function frenchTheCanton(name: string): string {
  return name === 'Suisse' ? 'la Suisse' : `le ${frenchCantonNoun(name)}`;
}

/** For a phrase that opens a sentence: «le canton…» → «Le canton…». */
export function capitalizeFirst(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** Cantons that French names like their main town: «à Genève» is right for them. */
const FRENCH_TOWN_CANTONS = new Set([
  'Genève', 'Zurich', 'Berne', 'Lucerne', 'Fribourg', 'Neuchâtel', 'Zoug',
  'Schaffhouse', 'Soleure', 'Saint-Gall', 'Bâle', 'Schwytz', 'Glaris',
]);

/**
 * The short form, for copy that reads «à <name>» in French: it keeps «à» for
 * the town cantons and falls back to {@link cantonPlacePhrase} for the others
 * («à Argovie» and «en Schaffhouse» are wrong). Other languages are unchanged.
 */
export function cantonAtPhrase(name: string, locale: CantonLocale): string {
  if (locale === 'fr' && FRENCH_TOWN_CANTONS.has(name)) return `à ${name}`;
  return cantonPlacePhrase(name, locale);
}

/** Cantons named after their main town take «a» in Italian («a Ginevra»). */
const ITALIAN_TOWN_CANTONS = new Set([
  'Ginevra', 'Zurigo', 'Berna', 'Lucerna', 'Basilea', 'Basilea Città', 'Friburgo', 'Neuchâtel',
  'Zugo', 'Sciaffusa', 'Soletta', 'San Gallo', 'Svitto', 'Glarona',
]);
const ITALIAN_CANTON_PHRASES: Readonly<Record<string, string>> = {
  Grigioni: 'nei Grigioni',
  Giura: 'nel Giura',
  Vaud: 'nel Canton Vaud',
  Uri: 'nel Canton Uri',
  Obvaldo: 'nel Canton Obvaldo',
  Nidvaldo: 'nel Canton Nidvaldo',
  'Basilea Campagna': 'nel Canton Basilea Campagna',
};

/**
 * «In <canton>» in the language of the page, from the canton's display name in
 * that language. The one home of the prepositions used by titles, descriptions
 * and hub copy: «a Ginevra», «im Tessin», «in der Schweiz», «au Tessin»,
 * «dans le canton d'Uri».
 */
export function cantonPlacePhrase(name: string, locale: CantonLocale): string {
  switch (locale) {
    case 'it':
      return ITALIAN_CANTON_PHRASES[name] ?? `${ITALIAN_TOWN_CANTONS.has(name) ? 'a' : 'in'} ${name}`;
    case 'de':
      if (['Tessin', 'Wallis', 'Jura', 'Aargau', 'Thurgau'].includes(name)) return `im ${name}`;
      if (name === 'Waadt') return `in der ${name}`;
      return name === 'Schweiz' ? 'in der Schweiz' : `in ${name}`;
    case 'fr':
      if (name === 'Suisse') return 'en Suisse';
      if (name === 'Tessin' || name === 'Jura') return `au ${name}`;
      if (name === 'Grisons') return `aux ${name}`;
      if (name === 'Valais') return `en ${name}`;
      return frenchCantonOfPhrase(name);
    case 'en':
    default:
      return `in ${name}`;
  }
}

const SEARCH_TOKEN_LOCALES: ReadonlyArray<CantonLocale> = ['it', 'en', 'de', 'fr'];

/**
 * Locale-agnostic search tokens for a canton/group code: every distinct
 * localized canton name (e.g. `TI` → "ticino tessin", `BL` → "basilea
 * campagna basilea citta basel-landschaft bale-campagne"), lowercased and
 * space-joined. Returns `''` for empty/unknown codes.
 *
 * Why: a job stores only its CITY in `location` (e.g. "Bellinzona") and the
 * 2-letter `canton` code ("TI") — never the canton NAME. So a search whose
 * query carries the canton ("fust bellinzona ticino", a real related-search
 * cluster slug) could never satisfy the strict AND-match and was forced into
 * the fuzzy "Nessun risultato esatto" fallback even though the source job is a
 * Fust vacancy in Bellinzona/Ticino (issue #2967). Enriching the search
 * haystack with these tokens makes the canton name a first-class match term.
 *
 * Locale-agnostic on purpose: the SAME string is appended in every locale's
 * haystack so the SPA, the static cluster build plugin, and the off-thread
 * postings worker stay byte-identical (the lockstep contract), and a query in
 * any locale ("ticino"/"tessin") matches.
 */
export function cantonSearchTokens(code: string): string {
  const upper = String(code || '').toUpperCase();
  if (!upper) return '';
  const names = new Set<string>();
  for (const loc of SEARCH_TOKEN_LOCALES) {
    const label = cantonSearchName(upper, loc);
    // cantonSearchName echoes the code back when no localized name exists; skip
    // that so an unknown code contributes no junk token.
    if (label && label.toUpperCase() !== upper) names.add(label.toLowerCase());
  }
  return Array.from(names).join(' ');
}

export interface CantonOption {
  code: string;
  label: string;
}

/**
 * Locale-aware ordered list of canton options for UI rendering. Sorted by
 * the localised label so users see a familiar alphabetical order regardless
 * of the underlying ISO code order.
 */
export function listCantonOptions(locale: CantonLocale): CantonOption[] {
  return CANTON_CODES.map((code) => ({
    code,
    label: getCantonLabel(code, locale),
  })).sort((a, b) => a.label.localeCompare(b.label, locale));
}
