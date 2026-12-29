import cantonSlugFile from '../../data/canton-url-slugs.json' with { type: 'json' };
import municipalitiesFile from '../../data/canton-municipalities.json' with { type: 'json' };
import {
  createCantonResolvers,
  AGGREGATE_KEY as CORE_AGGREGATE_KEY,
  SECTION_LEGACY_TI as CORE_SECTION_LEGACY_TI,
  SECTION_LEGACY_TI_PATH as CORE_SECTION_LEGACY_TI_PATH,
  SECTION_LEGACY_TI_ROOT as CORE_SECTION_LEGACY_TI_ROOT,
  TI_LEGACY_CITY_HUB_SLUGS as CORE_TI_LEGACY_CITY_HUB_SLUGS,
} from './cantonResolvers.mjs';

export type CantonLocale = 'it' | 'en' | 'de' | 'fr';
export const AGGREGATE_KEY = CORE_AGGREGATE_KEY;

/**
 * The canonical TI legacy section table (issue #7491), typed and re-exported so
 * the SPA and the build plugins can IMPORT it instead of hand-copying
 * `{ it: 'cerca-lavoro-ticino', en: 'find-jobs-ticino', … }` — which is what 53 cathedral-allow: docblock che descrive la tabella canonica, non una ri-dichiarazione
 * source files were doing when the issue was measured. The values live once, in
 * `cantonResolvers.mjs`; raw-`node` scripts import them straight from there.
 */
export const SECTION_LEGACY_TI: Record<CantonLocale, string> = CORE_SECTION_LEGACY_TI;
export const TI_LEGACY_CITY_HUB_SLUGS: readonly string[] = CORE_TI_LEGACY_CITY_HUB_SLUGS;

/** `/cerca-lavoro-ticino`, `/en/find-jobs-ticino`, … — the same table with the SPA locale prefix, no trailing slash. */
export const SECTION_LEGACY_TI_ROOT: Record<CantonLocale, string> = Object.fromEntries(
  Object.entries(CORE_SECTION_LEGACY_TI_ROOT),
) as Record<CantonLocale, string>;

/** The same roots with the trailing slash the emitters build hrefs from. */
export const SECTION_LEGACY_TI_PATH: Record<CantonLocale, string> = Object.fromEntries(
  Object.entries(CORE_SECTION_LEGACY_TI_PATH),
) as Record<CantonLocale, string>;

/**
 * Static legacy aliases owned by the TI job-board section. Keep these beside
 * the canonical path table so the build plugin and the generated Edge table
 * cannot drift when the section slug changes.
 */
export const LEGACY_TI_STATIC_REDIRECTS: Record<string, string> = {
  [`${SECTION_LEGACY_TI_PATH.it}ricerca-ambiente-bern/`]: SECTION_LEGACY_TI_PATH.it,
  [`${SECTION_LEGACY_TI_PATH.it}ricerca-ambiente-luzern/`]: SECTION_LEGACY_TI_PATH.it,
  [`${SECTION_LEGACY_TI_PATH.it}apprendistato-come-impiegata-o-di-commercio-afc-banca-la-posta-svizzera-lugano/`]: `${SECTION_LEGACY_TI_PATH.it}apprendistato-come-impiegata-o-di-commercio-afc-banca-post/`,
};

// The resolver logic itself lives in the runtime-agnostic single source of
// truth `cantonResolvers.mjs`, so the raw-`node` migration script
// `scripts/migrate-all-known-job-slugs-canton-aware.mjs` shares the EXACT same
// canton-section logic without a hand-mirrored copy that could drift (#1890).
// This file is the typed Vite/build-plugin shim: it feeds the statically
// imported JSON into the resolvers and re-exports them with precise signatures.
// Same pattern as `viteAssetHashRx.ts`.
const resolvers = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

export function resolveCantonGroup(cantonCode: string): string {
  return resolvers.resolveCantonGroup(cantonCode);
}

export function resolveCantonSection(locale: CantonLocale, cantonCode: string): string {
  return resolvers.resolveCantonSection(locale, cantonCode);
}

export function resolveCantonFromSection(locale: CantonLocale, section: string): string | null {
  return resolvers.resolveCantonFromSection(locale, section);
}

export function isKnownCityHubSlug(citySlug: string, cantonCode?: string): boolean {
  return resolvers.isKnownCityHubSlug(citySlug, cantonCode);
}

/**
 * Build the absolute SPA-prefixed root path for the legacy TI job-board hub
 * in a given locale. Returns e.g. `/cerca-lavoro-ticino` (IT) or
 * `/en/find-jobs-ticino` (EN). Use this when a caller would otherwise
 * inline the ternary
 * `locale === 'en' ? 'find-jobs-ticino' : locale === 'de' ? 'jobs-im-tessin' : ...` cathedral-allow: docblock che mostra il ternario da NON scrivere, non una ri-dichiarazione
 * — the literal slugs stay encapsulated here, so other build-plugin files
 * never carry the TI hardcodes (and never trip
 * `tests/seo/cathedral-no-ti-hardcodes.test.ts`).
 *
 * For canton-aware paths (everything except TI), use `resolveCantonSection`.
 */
export function legacyTiSectionRoot(locale: CantonLocale): string {
  const prefix = locale === 'it' ? '' : `/${locale}`;
  return `${prefix}/${SECTION_LEGACY_TI[locale]}`;
}

/** Resolve only explicit or municipality-backed geography; keep unknown unknown. */
export function resolveKnownJobCanton(job: { canton?: string; location?: string }): string | null {
  return resolvers.resolveKnownJobCanton(job);
}

export function resolveJobCanton(job: { canton?: string; location?: string }): string {
  return resolvers.resolveJobCanton(job);
}

export const ALL_CANTON_CODES: readonly string[] = resolvers.ALL_CANTON_CODES;

// `/{section}/azienda-{slug}/` (and per-locale equivalents) is the RESERVED
// company-hub namespace. tests/seo/cathedral-sector-hubs.test.ts requires every
// entry under the TI legacy section to self-canonicalize to TI (or the
// Switzerland aggregator) — never a foreign-canton canonical. Any plugin that
// mirrors a job/orphan slug into that namespace must skip slugs that merely
// *start with* this prefix (e.g. a Vaud job once titled "Azienda di
// consulenza…") or it reintroduces issue #2976 (recurred as a 5th, unguarded
// call site in jobOrphanBridgePlugin.ts — PR validate-dist-structural-reliability
// follow-up). Single source of truth so every emitter shares one definition.
export const COMPANY_ROUTE_PREFIX: Record<CantonLocale, string> = {
  it: 'azienda',
  en: 'company',
  de: 'unternehmen',
  fr: 'entreprise',
};

export function isCompanyHubNamespaceSlug(slug: string, locale: CantonLocale): boolean {
  return slug.startsWith(`${COMPANY_ROUTE_PREFIX[locale]}-`);
}
