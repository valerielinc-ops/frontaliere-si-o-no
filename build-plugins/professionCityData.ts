/**
 * professionCityData.ts — BUILD registry of the profession × city landings
 * (e.g. IT `/lavoro-lugano-infermiere/`, EN `/en/jobs-lugano-nurse/`,
 * DE `/de/arbeit-lugano-pflegefachperson/`, FR `/fr/travail-lugano-infirmier/`).
 *
 * The family covers every Swiss municipality (data/swiss-municipality-map.json)
 * × the professions of the canton family and the city-only ones
 * (professionCityRoles.ts). Never import this module from code
 * that reaches the browser: the router recognises the addresses by their shape
 * (scripts/lib/professionCityShape.mjs), and only the build knows the cities.
 *
 * City slug: the plain municipality name when no other municipality shares it,
 * `{name}-{canton}` otherwise (`wil-sg`, `wil-zh`). It depends on the list of
 * municipalities alone, so it never moves when the job inventory does.
 *
 * Which pairs get a file is decided by professionCityLandings.ts.
 */
import municipalityFile from '../data/swiss-municipality-map.json';
import {
  ALL_CANTON_PROFESSION_IDS,
  PROFESSION_LOCALE_PREFIX,
  type AnyProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';
import { ALL_PROFESSION_CITY_IDS, professionCityRoleSlug, type ProfessionCityId } from './professionCityRoles';
import { normalizeCitySlug, resolveCantonCityHub } from './shared/cantonCities';
import { resolveCantonGroup, TI_LEGACY_CITY_HUB_SLUGS } from './shared/cantonSection';
import { matchProfessionCityShape } from '../scripts/lib/professionCityShape.mjs';

/** Professions a city page exists for: the canton family's and the city-only ones. */
export const PROFESSION_CITY_IDS: readonly ProfessionCityId[] = ALL_PROFESSION_CITY_IDS;

export interface ProfessionCityDef {
  /** URL city segment and aggregation key (locale-independent), e.g. 'zurich', 'wil-sg'. */
  readonly key: string;
  /** Visible native name; shared names carry the canton, e.g. 'Wil (SG)'. */
  readonly display: string;
  /** Native name without the canton, as listings write it. */
  readonly plainName: string;
  /** URL/group canton key for section slug + canton display, e.g. 'TI', 'ZH', 'BASILEA'. */
  readonly cantonUrlKey: string;
  /** BFS canton code for the grossregion salary median, e.g. 'TI', 'ZH', 'BS'. */
  readonly cantonBfs: string;
  /** City hub segment under the canton job-board section. */
  readonly hubSlug: string;
  /** One of the 5 Ticino hubs whose breadcrumb stays as first published (#4301). */
  readonly isLegacyTi: boolean;
  readonly lat: number;
  readonly lng: number;
}

/**
 * The 11 cities the family started with. All their URLs exist already (page or
 * bridge), so they keep a file even when a pair has no reason of its own.
 */
export const PROFESSION_CITY_BASELINE_KEYS: readonly string[] = [
  ...TI_LEGACY_CITY_HUB_SLUGS,
  'zurich', 'basel', 'bern', 'luzern', 'geneve', 'lausanne',
];
/** The professions those 11 cities started with: the 24 of the Ticino landings. */
export const PROFESSION_CITY_BASELINE_IDS: readonly AnyProfessionId[] = ALL_CANTON_PROFESSION_IDS.slice(0, 24);

interface Municipality {
  readonly name: string;
  readonly cantonCode: string;
  readonly lat: number;
  readonly lng: number;
}

/** 'Wil (SG)' → 'Wil'; a district qualifier ('Campo (Vallemaggia)') is part of the name. */
export function municipalityPlainName(name: string): string {
  return name.replace(/\s*\([A-Z]{2}\)\s*$/, '');
}

function buildDefs(): ProfessionCityDef[] {
  const rows = (municipalityFile as { municipalities: Municipality[] }).municipalities;
  const nameCount = new Map<string, number>();
  for (const row of rows) {
    const slug = normalizeCitySlug(municipalityPlainName(row.name));
    nameCount.set(slug, (nameCount.get(slug) ?? 0) + 1);
  }
  const legacyTi = new Set<string>(TI_LEGACY_CITY_HUB_SLUGS);
  return rows.map((row) => {
    const plainName = municipalityPlainName(row.name);
    const slug = normalizeCitySlug(plainName);
    const shared = (nameCount.get(slug) ?? 0) > 1;
    const cantonUrlKey = resolveCantonGroup(row.cantonCode);
    const hub = resolveCantonCityHub(cantonUrlKey, plainName);
    if (!hub) throw new Error(`[profession-city-data] no city hub for ${row.name} (${row.cantonCode})`);
    return {
      key: shared ? `${slug}-${row.cantonCode.toLowerCase()}` : slug,
      display: shared ? `${plainName} (${row.cantonCode})` : plainName,
      plainName,
      cantonUrlKey,
      cantonBfs: row.cantonCode,
      hubSlug: hub.slug,
      isLegacyTi: legacyTi.has(slug),
      lat: row.lat,
      lng: row.lng,
    };
  });
}

const DEF_BY_KEY: ReadonlyMap<string, ProfessionCityDef> = new Map(buildDefs().map((d) => [d.key, d]));

/** Every municipality, the 11 baseline cities first, then by key. */
export const PROFESSION_CITY_DEFS: readonly ProfessionCityDef[] = [
  ...PROFESSION_CITY_BASELINE_KEYS.map((key) => {
    const def = DEF_BY_KEY.get(key);
    if (!def) throw new Error(`[profession-city-data] baseline city without a municipality: ${key}`);
    return def;
  }),
  ...[...DEF_BY_KEY.values()]
    .filter((d) => !PROFESSION_CITY_BASELINE_KEYS.includes(d.key))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
];

export const PROFESSION_CITY_KEYS: readonly string[] = PROFESSION_CITY_DEFS.map((d) => d.key);

export function getProfessionCityDef(key: string): ProfessionCityDef | undefined {
  return DEF_BY_KEY.get(key);
}

/** Locale-natural "area" word that fronts every profession-city slug (same convention as professionCantonData.ts). */
export const PROFESSION_CITY_AREA_WORD: Record<ProfessionLocale, string> = {
  it: 'lavoro',
  en: 'jobs',
  de: 'arbeit',
  fr: 'travail',
};

/** Build the canonical path for a profession × city landing. */
export function buildProfessionCityPath(
  locale: ProfessionLocale,
  cityKey: string,
  id: ProfessionCityId,
): string {
  const role = professionCityRoleSlug(locale, id);
  return `${PROFESSION_LOCALE_PREFIX[locale]}/${PROFESSION_CITY_AREA_WORD[locale]}-${cityKey}-${role}/`
    .replace(/\/{2,}/g, '/');
}

export interface ProfessionCityPath {
  locale: ProfessionLocale;
  cityKey: string;
  id: ProfessionCityId;
  path: string;
}

/** `null` unless the city and the role are both known. */
export function parseProfessionCityPath(urlPath: string): ProfessionCityPath | null {
  const match = matchProfessionCityShape(urlPath);
  if (!match || !DEF_BY_KEY.has(match.citySlug)) return null;
  const id = PROFESSION_CITY_IDS.find((other) => professionCityRoleSlug(match.locale, other) === match.role);
  if (!id) return null;
  return { locale: match.locale, cityKey: match.citySlug, id, path: buildProfessionCityPath(match.locale, match.citySlug, id) };
}

// ── Addresses that really have a file ────────────────────────────────────────

/** The URLs of the 11 baseline cities: every build writes a page or a bridge. */
let baselinePaths: ReadonlySet<string> | null = null;
let writtenPaths: ReadonlySet<string> = new Set();

export interface ProfessionCityPageRef {
  readonly cityKey: string;
  readonly id: ProfessionCityId;
  /** Openings the page lists. */
  readonly count: number;
}

let builtPages: readonly ProfessionCityPageRef[] = [];

/** The full pages of this build, for the links plugin. */
export function recordProfessionCityPages(pages: readonly ProfessionCityPageRef[]): void {
  builtPages = pages;
}

export function getProfessionCityPages(): readonly ProfessionCityPageRef[] {
  return builtPages;
}

/** The emitter records here the files (pages and bridges) of this build. */
export function recordProfessionCityWrittenPaths(paths: Iterable<string>): void {
  writtenPaths = new Set(paths);
}

/**
 * True only for an address that has a file. The shape is NOT enough here: it
 * would call alive any invented city.
 */
export function isWrittenProfessionCityPath(urlPath: string): boolean {
  const raw = String(urlPath || '').split('?')[0].split('#')[0];
  const path = raw.endsWith('/') ? raw : `${raw}/`;
  baselinePaths ??= new Set(
    PROFESSION_CITY_BASELINE_KEYS.flatMap((city) =>
      (['it', 'en', 'de', 'fr'] as const).flatMap((locale) =>
        PROFESSION_CITY_BASELINE_IDS.map((id) => buildProfessionCityPath(locale, city, id)))),
  );
  return baselinePaths.has(path) || writtenPaths.has(path);
}
