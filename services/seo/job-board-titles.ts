/**
 * SEO title templates for job-board listing pages (F3a — Job Page CTR
 * Optimization).
 *
 * Returns short, CTR-optimized title tags in the 50-60 visible-character
 * range recommended by Google for SERP rendering. Patterns:
 *
 *   - Listing hub (home):    "Offerte di lavoro Ticino 2026 — {N} posti aggiornati oggi"
 *   - Per-city:              "Offerte di lavoro a {City} ({Canton}) 2026 — {N} annunci"
 *   - Per-role:              "{Role} Ticino 2026 — {N} offerte | Candidati oggi"
 *   - Employer hub:          "Lavorare da {Company} in Svizzera 2026 — {N} posizioni aperte"
 *                            (issue #4306: job-intent framing, never a canton
 *                            name — the old "{Company} Offerte Lavoro Ticino"
 *                            copy hardcoded "Ticino"/"Tessin" even on
 *                            non-TI per-canton/per-city employer hubs, e.g.
 *                            a Basel-scoped JYSK page titled "... Ticino
 *                            2026". "in Svizzera"/"in Switzerland" is
 *                            canton-agnostic by construction so every
 *                            caller — TI-only, per-canton, per-canton-city
 *                            (build-plugins/jobsSeoPagesPlugin.ts) — is
 *                            correct. Scoped callers pass the real canton
 *                            or city through `location`, which the builder
 *                            preserves before applying its length cap.
 *                            The Ticino-only hub passes `region` («in
 *                            Ticino», «au Tessin») from the canton data.
 *   - Recency (last N days): "Offerte Lavoro Ticino Ultimi {N} Giorni — {M} Nuove 2026"
 *
 * Each function takes a numeric live-job count read from `data/jobs.json`
 * at build time and returns a title string. No emoji: it spent budget on the
 * keyword, and Google drops decorative symbols from SERP titles anyway.
 *
 * All outputs are validated at 50-60 code-points (see
 * {@link isValidTitleLength}). If a particular input combination falls
 * below 50, the helper augments the suffix with an extra qualifier so the
 * visible length stays within range. If a combination exceeds 60, the
 * helper switches to a shorter suffix variant.
 *
 * Visible length is measured via `[...s].length` (code points) because
 * Google counts visible characters, not UTF-16 code units.
 */

import { cantonAtPhrase, cantonPlacePhrase } from '../cantonList';
import { peelDanglingClauseTail } from '../../build-plugins/shared/clauseTail.mjs';
import { cityAtPhrase, cityNamesItsCanton, townAtPhrase } from '../../build-plugins/shared/cityPhrases';
import { buildTitleWithBrand, stableTitleToken } from '../../build-plugins/shared/titleSuffix';
import { jobNoun } from './singleJobCopy';

export type JobPageLocale = 'it' | 'en' | 'de' | 'fr';

export const JOB_PAGE_LOCALES: readonly JobPageLocale[] = ['it', 'en', 'de', 'fr'] as const;

/** Minimum visible title length (Google SERP truncation floor). */
export const TITLE_MIN_CHARS = 50;
/**
 * Maximum visible title length. Aligned with the universal title rule in
 * build-plugins/shared/titleSuffix.ts (60 target + 10 % tolerance = 66 chars
 * including the " | Frontaliere Ticino" brand suffix when it fits).
 */
export const TITLE_MAX_CHARS = 66;
/** Town titles stay under the 60 characters Google shows on most screens when they can. */
const CITY_TITLE_TARGET_CHARS = 60;

/**
 * Count visible characters (code points), which is what Google displays
 * in SERP. Using plain `.length` over-counts astral emojis.
 */
export function visibleLength(s: string): number {
  return [...s].length;
}

/**
 * Returns true when the string's visible length lies in the SERP-safe
 * 50-60 range.
 */
export function isValidTitleLength(s: string): boolean {
  const n = visibleLength(s);
  return n >= TITLE_MIN_CHARS && n <= TITLE_MAX_CHARS;
}

function safeCount(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Add `padWord` at the end of a `title` under `TITLE_MIN_CHARS`, but never
 * exceed `TITLE_MAX_CHARS`. Used as a safety net when a short city name /
 * small count would otherwise yield a title under 50 chars. Once only: a title
 * that is still short beats «in Switzerland in Switzerland».
 */
function padToMin(title: string, padWord: string): string {
  if (visibleLength(title) >= TITLE_MIN_CHARS) return title;
  const candidate = `${title} ${padWord}`;
  return visibleLength(candidate) > TITLE_MAX_CHARS ? title : candidate;
}

/**
 * Trim the title to fit under TITLE_MAX_CHARS if needed, preserving word
 * boundaries.
 */
function trimToMax(title: string): string {
  if (visibleLength(title) <= TITLE_MAX_CHARS) return title;
  // Word-trim
  const chars = [...title];
  chars.length = TITLE_MAX_CHARS;
  let trimmed = chars.join('');
  const lastSpace = trimmed.lastIndexOf(' ');
  if (lastSpace > TITLE_MIN_CHARS) trimmed = trimmed.slice(0, lastSpace);
  // A word-boundary cut can still stop mid-clause ("Offerte di lavoro a"),
  // which reads as broken in the SERP. Shared peel — see clauseTail.mjs.
  return peelDanglingClauseTail(trimmed);
}

interface CantonLandingArgs {
  locale: JobPageLocale;
  /** Already-localized canton (or country) display name, e.g. "Zurigo". */
  cantonDisplay: string;
  count: number;
  year: number;
}

export function germanCantonTitlePlace(display: string): string {
  return cantonPlacePhrase(display, 'de');
}

export function frenchCantonTitlePlace(display: string): string {
  return cantonPlacePhrase(display, 'fr');
}

/**
 * Build a live, SERP-focused title for a per-canton job-board landing.
 *
 * The non-Ticino canton pages previously used a static place-only title while
 * their meta description already carried the live listing count. That made
 * `/cerca-lavoro-zurigo/` and every sibling canton look stale in the result
 * page. Keep the count/year/freshness signal in the shared title generator so
 * all four locale variants receive the same fix; compact fallbacks preserve a
 * complete place name when a long canton label would exceed the title cap.
 */
export function buildCantonLandingTitle({
  locale,
  cantonDisplay,
  count,
  year,
}: CantonLandingArgs): string {
  const n = safeCount(count);
  const place = String(cantonDisplay || '').trim();
  const location = locale === 'de'
    ? germanCantonTitlePlace(place)
    : locale === 'fr'
      ? frenchCantonTitlePlace(place)
      : place;

  let dynamic: string;
  let fresh: string;
  let compact: string;
  let fallback: string;
  let country: string;
  switch (locale) {
    case 'it': {
      // «a Ginevra», «nei Grigioni»: the preposition belongs to the canton.
      const inPlace = cantonPlacePhrase(location, 'it');
      dynamic = n > 0
        ? `Offerte di lavoro ${inPlace} ${year} — ${n} posti oggi`
        : `Offerte di lavoro ${inPlace} ${year} — Aggiornate ogni giorno`;
      fresh = `Offerte di lavoro ${inPlace} ${year} — Aggiornate ogni giorno`;
      compact = `Offerte di lavoro ${inPlace} ${year}`;
      fallback = `Offerte di lavoro ${inPlace}`;
      country = 'Svizzera';
      break;
    }
    case 'en':
      dynamic = n > 0
        ? `Jobs in ${location} ${year} — ${n} openings today`
        : `Jobs in ${location} ${year} — Updated daily`;
      fresh = `Jobs in ${location} ${year} — Updated daily`;
      compact = `Jobs in ${location} ${year}`;
      fallback = `Jobs in ${location}`;
      country = 'Switzerland';
      break;
    case 'de':
      dynamic = n > 0
        ? `Grenzgänger-Jobs ${location} ${year} — ${n} Stellen heute`
        : `Grenzgänger-Jobs ${location} ${year} — Täglich aktualisiert`;
      fresh = `Grenzgänger-Jobs ${location} ${year} — Täglich aktualisiert`;
      compact = `Grenzgänger-Jobs ${location} ${year}`;
      fallback = `Grenzgänger-Jobs ${location}`;
      country = 'Schweiz';
      break;
    case 'fr':
    default:
      dynamic = n > 0
        ? `Emploi ${location} ${year} — ${n} postes aujourd'hui`
        : `Emploi ${location} ${year} — Mises à jour quotidiennes`;
      fresh = `Emploi ${location} ${year} — Mises à jour quotidiennes`;
      compact = `Emploi ${location} ${year}`;
      fallback = `Emploi ${location}`;
      country = 'Suisse';
      break;
  }

  const candidates = n > 0
    ? [dynamic, fresh, compact, fallback]
    : [dynamic, fresh, compact, fallback];
  const selected = candidates.find((candidate) => visibleLength(candidate) <= TITLE_MAX_CHARS)
    ?? fallback;
  // A short title has room for the country, next to the place it belongs to and
  // only when the place is not the country itself: never «… openings today
  // Switzerland Switzerland».
  const withCountry = selected.replace(` ${year}`, `, ${country} ${year}`);
  const title = visibleLength(selected) < TITLE_MIN_CHARS && !selected.includes(country)
    && visibleLength(withCountry) <= TITLE_MAX_CHARS
    ? withCountry
    : selected;
  return buildTitleWithBrand(title, undefined, TITLE_MAX_CHARS, visibleLength);
}

// ────────────────────────────────────────────────────────────────
// Listing hub (home)
// ────────────────────────────────────────────────────────────────

interface ListingHubArgs {
  locale: JobPageLocale;
  count: number;
  year: number;
}

/**
 * Build the SEO title for the main job-board landing (the listing hub
 * that lives at `/cerca-lavoro-ticino/` and its 3 locale variants).
 *
 * This is the highest-impression page in the domain (1928 imp/mo for
 * "offerte di lavoro ticino") so the title is optimized for 50-60
 * visible chars with primary keyword + year + live count.
 */
export function buildListingHubTitle({ locale, count, year }: ListingHubArgs): string {
  const n = safeCount(count);
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Offerte di lavoro Ticino ${year} — ${n} offerte aggiornate`
        : `Offerte di lavoro Ticino ${year} — Aggiornate ogni giorno`;
      break;
    case 'en':
      base = n > 0
        ? `Jobs in Ticino Switzerland ${year} — ${n} positions today`
        : `Jobs in Ticino Switzerland ${year} — Updated Daily`;
      break;
    case 'de':
      base = n > 0
        // "offene Stellen" keeps the live-count variant above the 50-char
        // floor, so padToMin no longer appends a stray "kostenlos".
        ? `Jobs im Tessin Schweiz ${year} — ${n} offene Stellen heute`
        : `Jobs im Tessin Schweiz ${year} — Täglich aktualisiert`;
      break;
    case 'fr':
      base = n > 0
        ? `Emploi Tessin Suisse ${year} — ${n} postes aujourd'hui`
        : `Emploi Tessin Suisse ${year} — Mises à jour quotidiennes`;
      break;
  }
  base = trimToMax(base);
  if (visibleLength(base) < TITLE_MIN_CHARS) {
    base = padToMin(base, locale === 'it' ? 'in Svizzera' : locale === 'en' ? 'free' : locale === 'de' ? 'kostenlos' : 'gratuit');
  }
  return base;
}

// ────────────────────────────────────────────────────────────────
// Listing / canton hub H1
// ────────────────────────────────────────────────────────────────

/** Swiss thousands grouping, same as the hub stat tiles (`8'205`). */
function formatHubCount(n: number): string {
  return n.toLocaleString('de-CH');
}

/**
 * On-page H1 for the Ticino listing hub (`/cerca-lavoro-ticino/` + locale
 * twins). It states the head query in natural word order ("offerte di lavoro
 * in Ticino", "Jobs in Ticino", "Stellenangebote im Tessin", "Offres
 * d'emploi au Tessin") plus the live active count, instead of the old
 * SERP-style "943 Offerte di Lavoro Ticino 2026 — Aggiornate Oggi" derived
 * from the Open Graph title. It differs from `buildListingHubTitle` by
 * construction (no year, different wording).
 */
export function buildListingHubH1({ locale, count }: { locale: JobPageLocale; count: number }): string {
  const n = safeCount(count);
  const c = formatHubCount(n);
  switch (locale) {
    case 'it':
      return n > 0 ? `Offerte di lavoro in Ticino: ${c} annunci attivi` : 'Offerte di lavoro in Ticino';
    case 'en':
      return n > 0 ? `Jobs in Ticino: ${c} open vacancies` : 'Jobs in Ticino';
    case 'de':
      return n > 0 ? `Stellenangebote im Tessin: ${c} offene Stellen` : 'Stellenangebote im Tessin';
    case 'fr':
    default:
      return n > 0 ? `Offres d’emploi au Tessin : ${c} annonces actives` : 'Offres d’emploi au Tessin';
  }
}

/**
 * On-page H1 for a per-canton job hub (`/cerca-lavoro-zurigo/`, the
 * aggregate `/cerca-lavoro-svizzera/`, and their locale twins). The H1 used
 * to be the bare canton name ("Zurigo"); it now leads with the query shape
 * people search ("lavoro zurigo", "jobs in Zurich", "emploi Genève") and the
 * live count, mirroring {@link buildListingHubH1}.
 */
export function buildCantonHubH1({
  locale,
  cantonDisplay,
  count,
}: {
  locale: JobPageLocale;
  cantonDisplay: string;
  count: number;
}): string {
  const n = safeCount(count);
  const c = formatHubCount(n);
  const place = String(cantonDisplay || '').trim();
  switch (locale) {
    case 'it': {
      const head = place === 'Svizzera' ? 'Lavoro in Svizzera' : `Lavoro ${place}`;
      return n > 0 ? `${head}: ${c} offerte di lavoro attive` : `${head}: offerte di lavoro`;
    }
    case 'en':
      return n > 0 ? `Jobs in ${place}: ${c} open vacancies` : `Jobs in ${place}`;
    case 'de':
      return n > 0 ? `Jobs ${germanCantonTitlePlace(place)}: ${c} offene Stellen` : `Jobs ${germanCantonTitlePlace(place)}`;
    case 'fr':
    default:
      return n > 0 ? `Emploi ${frenchCantonTitlePlace(place)} : ${c} offres actives` : `Emploi ${frenchCantonTitlePlace(place)}`;
  }
}

// ────────────────────────────────────────────────────────────────
// Per-city hub
// ────────────────────────────────────────────────────────────────

interface CityHubArgs {
  locale: JobPageLocale;
  cityDisplay: string;
  count: number;
  year: number;
  /** Localized canton name («Zurigo»). Omitted by the Ticino hubs. */
  cantonDisplay?: string;
}

/**
 * «Offerte di lavoro a Lugano (Ticino) 2026 — 296 annunci». The canton keeps
 * namesakes apart (Eschenbach LU and SG). A town that carries the name of its
 * canton says it is the town instead («a Zurigo città»): the bare name is the
 * title of the canton hub.
 */
export function buildCityHubTitle({
  locale,
  cityDisplay,
  count,
  year,
  cantonDisplay,
}: CityHubArgs): string {
  const n = safeCount(count);
  const region = cantonDisplay ?? (locale === 'it' || locale === 'en' ? 'Ticino' : 'Tessin');
  const place = cityNamesItsCanton(cityDisplay, region)
    ? townAtPhrase(cityDisplay, locale)
    : `${cityAtPhrase(cityDisplay, locale)} (${region})`;
  let candidates: string[];
  switch (locale) {
    case 'it': {
      const listings = `${n} ${n === 1 ? 'annuncio' : 'annunci'}`;
      candidates = n > 0
        ? [
            `Offerte di lavoro ${place} ${year} — ${listings} ${n === 1 ? 'attivo' : 'attivi'}`,
            `Offerte di lavoro ${place} ${year} — ${listings}`,
            `Lavoro ${place} ${year} — ${listings}`,
          ]
        : [`Offerte di lavoro ${place}, aggiornate nel ${year}`, `Lavoro ${place}, aggiornato nel ${year}`];
      candidates.push(`Lavoro ${place} ${year}`);
      break;
    }
    case 'en':
      candidates = n > 0
        ? [
            `Jobs ${place} ${year} — ${n} open ${n === 1 ? 'position' : 'positions'} today`,
            `Jobs ${place} ${year} — ${n} open ${n === 1 ? 'position' : 'positions'}`,
            `Jobs ${place} ${year} — ${n} open`,
          ]
        : [`Jobs ${place} ${year} — New listings every day`, `Jobs ${place} ${year} — Updated daily`];
      candidates.push(`Jobs ${place} ${year}`);
      break;
    case 'de':
      candidates = n > 0
        ? [
            `Jobs ${place} ${year} — ${n} offene ${n === 1 ? 'Stelle' : 'Stellen'} heute`,
            `Jobs ${place} ${year} — ${n} offene ${n === 1 ? 'Stelle' : 'Stellen'}`,
            `Jobs ${place} ${year} — ${n} ${n === 1 ? 'Stelle' : 'Stellen'}`,
          ]
        : [`Jobs ${place} ${year} — Täglich neue Stellen`];
      candidates.push(`Jobs ${place} ${year}`);
      break;
    case 'fr':
    default:
      candidates = n > 0
        ? [
            `Emploi ${place} ${year} — ${n} ${n === 1 ? 'offre' : 'offres'} d'emploi`,
            `Emploi ${place} ${year} — ${n} ${n === 1 ? "poste aujourd'hui" : "postes aujourd'hui"}`,
            `Emploi ${place} ${year} — ${n} ${n === 1 ? 'offre' : 'offres'}`,
          ]
        : [`Emploi ${place} ${year} — Nouvelles offres chaque jour`, `Emploi ${place} ${year} — Offres chaque jour`];
      candidates.push(`Emploi ${place} ${year}`);
      break;
  }
  const within = (min: number, max: number) => candidates.find((title) => {
    const length = visibleLength(title);
    return length >= min && length <= max;
  });
  const title = within(TITLE_MIN_CHARS, CITY_TITLE_TARGET_CHARS)
    ?? within(TITLE_MIN_CHARS, TITLE_MAX_CHARS)
    ?? within(0, TITLE_MAX_CHARS)
    ?? trimToMax(candidates[candidates.length - 1]);
  const country = { it: 'in Svizzera', en: 'Switzerland', de: 'Schweiz', fr: 'Suisse' }[locale];
  return visibleLength(title) < TITLE_MIN_CHARS ? padToMin(title, country) : title;
}

/** On-page H1 of a town hub, same shape as {@link buildListingHubH1}. */
export function buildCityHubH1({ locale, cityDisplay, count, cantonDisplay }: Omit<CityHubArgs, 'year'>): string {
  const n = safeCount(count);
  const c = formatHubCount(n);
  const place = cantonDisplay && cityNamesItsCanton(cityDisplay, cantonDisplay)
    ? townAtPhrase(cityDisplay, locale)
    : cityAtPhrase(cityDisplay, locale);
  switch (locale) {
    case 'it': {
      const head = `Offerte di lavoro ${place}`;
      return n > 0 ? `${head}: ${c} ${n === 1 ? 'annuncio attivo' : 'annunci attivi'}` : head;
    }
    case 'en':
      return n > 0 ? `Jobs ${place}: ${c} open ${n === 1 ? 'vacancy' : 'vacancies'}` : `Jobs ${place}`;
    case 'de':
      return n > 0 ? `Stellenangebote ${place}: ${c} offene ${n === 1 ? 'Stelle' : 'Stellen'}` : `Stellenangebote ${place}`;
    case 'fr':
    default:
      return n > 0
        ? `Offres d’emploi ${place} : ${c} ${n === 1 ? 'annonce active' : 'annonces actives'}`
        : `Offres d’emploi ${place}`;
  }
}

// ────────────────────────────────────────────────────────────────
// Per-role hub (sector / role landing)
// ────────────────────────────────────────────────────────────────

interface RoleHubArgs {
  locale: JobPageLocale;
  roleDisplay: string;
  count: number;
  year: number;
}

export function buildRoleHubTitle({ locale, roleDisplay, count, year }: RoleHubArgs): string {
  const n = safeCount(count);
  const role = roleDisplay;
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `${role} Ticino ${year} — ${n} offerte | Candidati oggi`
        : `${role} in Ticino ${year} — Offerte aggiornate ogni giorno`;
      break;
    case 'en':
      base = n > 0
        ? `${role} Jobs Ticino Switzerland ${year} — ${n} open today`
        : `${role} Jobs in Ticino Switzerland ${year} — Updated Daily`;
      break;
    case 'de':
      base = n > 0
        ? `${role} Jobs Tessin Schweiz ${year} — ${n} offen heute`
        : `${role} Stellen im Tessin Schweiz ${year} — Täglich aktuell`;
      break;
    case 'fr':
      base = n > 0
        ? `Emploi ${role} Tessin Suisse ${year} — ${n} postes ouverts`
        : `Emploi ${role} Tessin Suisse ${year} — Mises à jour quotidiennes`;
      break;
  }
  base = trimToMax(base);
  if (visibleLength(base) < TITLE_MIN_CHARS) {
    const padWord = locale === 'it'
      ? 'gratis'
      : locale === 'en'
        ? 'apply free'
        : locale === 'de'
          ? 'kostenlos'
          : 'gratuit';
    base = padToMin(base, padWord);
  }
  return base;
}

// ────────────────────────────────────────────────────────────────
// Employer hub
// ────────────────────────────────────────────────────────────────

interface EmployerHubArgs {
  locale: JobPageLocale;
  companyDisplay: string;
  count: number;
  year: number;
  /**
   * Optional real scope of a per-canton or per-city hub.  The scope belongs
   * in the title even when the company name is long enough to consume the
   * whole budget: otherwise two URLs for the same employer collapse to the
   * same SERP title after `trimToMax`.
   */
  location?: string;
  /** `location` is a canton, so it takes the canton's preposition, not the town's. */
  locationIsCanton?: boolean;
  /**
   * «in <canton>» phrase of a hub that lists one canton only, from
   * `cantonPlacePhrase`. Without it the unscoped title says Switzerland.
   */
  region?: string;
}

/**
 * Keep the shortest stable company identity when a crawler supplied a legal
 * name with an editorial suffix (for example `KSML — Kantonaler Stellenmarkt
 * für Lehrerinnen und Lehrer (Kanton Bern)`).  The complete name remains in
 * the H1 and body; this compact form only protects the title's location
 * discriminant from being cut off at the 66-character boundary.
 */
function compactEmployerName(companyDisplay: string): string {
  const raw = String(companyDisplay || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const beforeQualifier = raw.split(/\s+[—–-]\s+/, 1)[0]?.trim() || raw;
  if (visibleLength(beforeQualifier) <= 32) return beforeQualifier;
  const chars = [...beforeQualifier];
  const head = chars.slice(0, 14).join('');
  const tail = chars.slice(-7).join('');
  // Keep the familiar prefix and tail, plus a stable identity token. Two
  // long legal names can share both visible slices while differing in the
  // middle; the token preserves that distinction without adding a keyword.
  return `${head}…${tail}·${stableTitleToken(raw)}`;
}

export function buildEmployerHubTitle({
  locale,
  companyDisplay,
  count,
  year,
  location,
  region,
  locationIsCanton,
}: EmployerHubArgs): string {
  const n = safeCount(count);
  const co = companyDisplay;
  const place = String(location || '').replace(/\s+/g, ' ').trim();

  // Per-canton and per-city hubs share an employer name by design.  Put the
  // actual place in a candidate that is checked BEFORE trimming; using
  // `${co} (${place})` as one long companyDisplay looked correct in the H1 but
  // was cut after the same company prefix in `<title>`, producing duplicate
  // titles for e.g. the Bern and Zurich KSML routes.
  if (place) {
    const shortCo = compactEmployerName(co);
    // «a Lugano» but «in Ticino», «à Lugano» but «au Tessin».
    const atPlace = locationIsCanton
      ? cantonAtPhrase(place, locale)
      : `${locale === 'it' ? 'a' : locale === 'fr' ? 'à' : 'in'} ${place}`;
    const scopedCandidates = (() => {
      switch (locale) {
        case 'it':
          return [
            n > 0
              ? `${co}: offerte di lavoro ${atPlace} — ${n} ${jobNoun('posizioni aperte', n, 'it')}`
              : `${co}: offerte di lavoro ${atPlace} — Candidature aperte`,
            n > 0
              ? `${shortCo}: offerte di lavoro ${atPlace} — ${n} ${jobNoun('posizioni aperte', n, 'it')}`
              : `${shortCo}: offerte di lavoro ${atPlace} — Candidature aperte`,
            n > 0
              ? `Offerte ${atPlace}: ${shortCo} — ${n} ${jobNoun('posti', n, 'it')}`
              : `Offerte di lavoro ${atPlace}: ${shortCo} — Candidati oggi`,
          ];
        case 'en':
          return [
            n > 0
              ? `${co}: jobs ${atPlace} — ${n} ${jobNoun('open roles', n, 'en')}`
              : `${co}: jobs ${atPlace} — Open roles updated`,
            n > 0
              ? `${shortCo}: jobs ${atPlace} — ${n} ${jobNoun('open roles', n, 'en')}`
              : `${shortCo}: jobs ${atPlace} — Open roles updated`,
            n > 0
              ? `Jobs ${place}: ${shortCo} — ${n} ${jobNoun('roles', n, 'en')}`
              : `Jobs ${atPlace}: ${shortCo} — Apply today`,
          ];
        case 'de':
          return [
            n > 0
              ? `${co}: offene Stellen ${atPlace} — ${n} ${jobNoun('Jobs', n, 'de')}`
              : `${co}: offene Stellen ${atPlace} — Bewerben`,
            n > 0
              ? `${shortCo}: offene Stellen ${atPlace} — ${n} ${jobNoun('Jobs', n, 'de')}`
              : `${shortCo}: offene Stellen ${atPlace} — Bewerben`,
            n > 0
              ? `Jobs ${place}: ${shortCo} — ${n} ${jobNoun('Stellen', n, 'de')}`
              : `Jobs ${atPlace}: ${shortCo} — Jetzt bewerben`,
          ];
        case 'fr':
          return [
            n > 0
              ? `${co} : offres d’emploi ${atPlace} — ${n} ${jobNoun('postes', n, 'fr')}`
              : `${co} : offres d’emploi ${atPlace} — Postuler`,
            n > 0
              ? `${shortCo} : offres d’emploi ${atPlace} — ${n} ${jobNoun('postes', n, 'fr')}`
              : `${shortCo} : offres d’emploi ${atPlace} — Postuler`,
            n > 0
              ? `Emplois ${place} : ${shortCo} — ${n} ${jobNoun('postes', n, 'fr')}`
              : `Emplois ${atPlace} : ${shortCo} — Postulez`,
          ];
      }
    })();
    const scoped = scopedCandidates.find((candidate) => visibleLength(candidate) <= TITLE_MAX_CHARS)
      ?? scopedCandidates[scopedCandidates.length - 1];
    let scopedTitle = trimToMax(scoped);
    if (visibleLength(scopedTitle) < TITLE_MIN_CHARS) {
      const padWord = locale === 'it'
        ? 'in Svizzera'
        : locale === 'en'
          ? 'in Switzerland'
          : locale === 'de'
            ? 'in der Schweiz'
            : 'en Suisse';
      scopedTitle = padToMin(scopedTitle, padWord);
    }
    return scopedTitle;
  }

  const where = region
    || (locale === 'it' ? 'in Svizzera' : locale === 'en' ? 'in Switzerland' : locale === 'de' ? 'in der Schweiz' : 'en Suisse');
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Lavorare da ${co} ${where} ${year} — ${n} ${jobNoun('posizioni aperte', n, 'it')}`
        : `Lavorare da ${co} ${where} ${year} — Candidature Aperte`;
      break;
    case 'en':
      base = n > 0
        ? `Work at ${co} ${where} ${year} — ${n} ${jobNoun('open roles', n, 'en')}`
        : `Work at ${co} ${where} ${year} — Open Roles Updated`;
      break;
    case 'de':
      base = n > 0
        ? `Arbeiten bei ${co} ${where} ${year} — ${n} ${jobNoun('offene Stellen', n, 'de')}`
        : `Arbeiten bei ${co} ${where} ${year} — Offene Stellen`;
      break;
    case 'fr':
      base = n > 0
        ? `Travailler chez ${co} ${where} ${year} — ${n} ${jobNoun('postes ouverts', n, 'fr')}`
        : `Travailler chez ${co} ${where} ${year} — Postes Ouverts`;
      break;
  }
  base = trimToMax(base);
  if (visibleLength(base) < TITLE_MIN_CHARS) {
    const padWord = locale === 'it'
      ? 'candidati'
      : locale === 'en'
        ? 'apply today'
        : locale === 'de'
          ? 'bewerben'
          : 'postuler';
    base = padToMin(base, padWord);
  }
  return base;
}

// ────────────────────────────────────────────────────────────────
// Recency hub (last 3 days / since yesterday)
// ────────────────────────────────────────────────────────────────

interface RecencyHubArgs {
  locale: JobPageLocale;
  /** Window in days; e.g. 1 for "since yesterday", 3 for "last 3 days". */
  days: number;
  count: number;
  year: number;
}

/**
 * Build the SEO title for a recency-filtered hub (last-3-days / since-yesterday).
 *
 * Recency pages carry an intrinsic "urgency" signal (freshness is their
 * selling point).
 */
export function buildRecencyHubTitle({ locale, days, count, year }: RecencyHubArgs): string {
  const n = safeCount(count);
  const d = Math.max(1, Math.floor(days));
  // For days=1 use "since yesterday" idioms per locale; for days>=2 use
  // "last N days" idioms. GSC queries cluster around these exact phrases.
  const windowLabel: Record<JobPageLocale, string> = d === 1
    ? { it: 'da ieri', en: 'since yesterday', de: 'seit gestern', fr: 'depuis hier' }
    : {
        it: `ultimi ${d} giorni`,
        en: `last ${d} days`,
        de: `letzte ${d} Tage`,
        fr: `${d} derniers jours`,
      };
  const w = windowLabel[locale];
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Offerte Lavoro Ticino ${w} — ${n} nuove ${year}`
        : `Offerte Lavoro Ticino ${w} — Nuove ogni giorno ${year}`;
      break;
    case 'en':
      base = n > 0
        ? `Ticino Jobs ${w} ${year} — ${n} new openings today`
        : `Ticino Jobs ${w} ${year} — New openings every day`;
      break;
    case 'de':
      base = n > 0
        ? `Tessin Jobs ${w} ${year} — ${n} neue Stellen heute`
        : `Tessin Jobs ${w} ${year} — Neue Stellen jeden Tag`;
      break;
    case 'fr':
      base = n > 0
        ? `Emploi Tessin ${w} ${year} — ${n} nouveaux postes`
        : `Emploi Tessin ${w} ${year} — Nouveaux chaque jour`;
      break;
  }
  base = trimToMax(base);
  if (visibleLength(base) < TITLE_MIN_CHARS) {
    const padWord = locale === 'it'
      ? 'gratis'
      : locale === 'en'
        ? 'apply'
        : locale === 'de'
          ? 'bewerben'
          : 'postuler';
    base = padToMin(base, padWord);
  }
  return base;
}

// Note: legacy helpers (`buildJobBoardSeo`, `countActiveJobsByLocale`,
// `getActiveJobCountsByLocale`, `isJobActiveForLocale`, `isJobBoardLandingPath`,
// `JOB_BOARD_LANDING_PATHS`) live in `build-plugins/jobBoardSeo.ts`. They are
// not re-exported here to avoid a circular import — `jobBoardSeo.ts` delegates
// its listing-hub title/description to the functions in this module.
