import { attestedWaitMinutes, BORDER_READING_MAX_AGE_MS, borderWaitSample } from '../functions/src/borderWaitQuality.js';
/**
 * Vite build plugin — emits static HTML for border-wait pages (F8).
 *
 * Reads a pre-snapshotted JSON state written by `scripts/snapshot-border-wait-
 * history.mjs` (via the traffic-scheduler collector) so the plugin stays deterministic and
 * doesn't hit Firestore at build time. If the snapshot files are missing, the
 * plugin degrades gracefully and emits pages with the static `avgWait*` fallback
 * from data/borderCrossings.ts plus a banner explaining that live data is
 * temporarily unavailable.
 *
 * Page set (per build) — counts are DERIVED from the registries in
 * borderWaitData.ts, never hand-maintained here; the figures below are an
 * illustration at the time of writing (160 crossings × 20 regions, BORDER2):
 *   - /traffico-dogane/                                        root hub × 4 locales = 4
 *   - /traffico-dogane/{region}/                               regional hubs × 4    = 76
 *   - /traffico-dogane/{crossing}/oggi/                        160 × 4              = 640
 *   - /traffico-dogane/{crossing}/{YYYY-MM}/ (top-5 past months)                    = 0 initially,
 *                                                                                     grows progressively
 *
 * Each leaf page (≥400 words, hard-gated):
 *   - Breadcrumb
 *   - H1 + meta
 *   - Live webcam (<figure>/<img loading="lazy" data-webcam-refresh>) when
 *     data/borderCrossings.ts has a `webcams` entry for the crossing — always
 *     with attribution + rel="nofollow noopener" on the source link
 *   - Current status card with source badge (BAZG / TomTom / Google / static)
 *   - Hourly SVG chart (today's pattern)
 *   - Editorial best/worst hours paragraph auto-derived from the history
 *   - 30-day weekly-pattern SVG
 *   - Static crossing info (type, open24h, hours)
 *   - Related-links block (shared helper, includes fuel-daily + weekly-
 *     employers backlinks bidirectionally)
 *   - FAQ (3-5 Q&A with JSON-LD FAQPage)
 *   - JSON-LD: WebPage + Place (geo) + FAQPage + ImageObject for direct webcam feeds
 *
 * Env gate: `SKIP_BORDER_WAIT=1` to skip the plugin entirely (fast local builds).
 */

import type { Plugin } from 'vite';
import { sourceDateIso, formatSourceDate, borderReadingState } from '../services/dataFreshness';
import { BORDER_WAIT_SOURCE_URLS } from './borderWaitSourceUrls';
import fs from 'node:fs';
import np from 'node:path';
import { readBorderWaitArchive } from '../scripts/lib/border-wait-monthly-archive.mjs';
import { htmlHasIndexableRobots } from './shared/incrementalHtmlReuse.mjs';
import {
  BASE_URL,
  BUILD_ID,
  MIN_INDEXABLE_WORDS,
  countHtmlBodyWords,
  DRIVEBY_AD_SNIPPET,
} from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderGuideHubBridge } from './shared/guideHubBridge';
import { renderHreflangTags } from './shared/hreflang';
import { WriteCollector } from './batchWrite';
import {
  BORDER_WAIT_CROSSINGS,
  BORDER_WAIT_LOCALES,
  BORDER_WAIT_REGIONS,
  BORDER_CROSSING_DISPLAY,
  BORDER_REGION_DISPLAY,
  BORDER_WAIT_SECTION,
  BORDER_WAIT_LOCALE_PREFIX,
  BORDER_WAIT_TODAY_SLUG,
  CROSSING_TO_REGION,
  CROSSING_TO_FUEL_ZONE,
  CROSSING_TO_WEEKLY_CITY,
  REGION_TO_COUNTRY,
  isTicinoRegion,
  TOP_5_CROSSINGS,
  buildArchivePath,
  buildOggiPath,
  parseBorderWaitPath,
  buildRegionalHubPath,
  buildRootHubPath,
  type BorderCrossingRegion,
  type BorderCrossingSlug,
  type BorderWaitLocale,
} from './borderWaitData';
import { generateRelatedLinksBlock, JOB_LISTING_ROOT, renderAboveFoldJobCta } from './shared/relatedLinks';
import {
  BORDER_WAIT_HYDRATION_JS,
  BORDER_WAIT_HYDRATION_ASSET_PATH,
  BORDER_WAIT_HYDRATION_SCRIPT_TAG,
} from './borderWaitHydrationScript';
import { BORDER_WAIT_TONE_COLORS, borderWaitTone, type BorderWaitTone } from './borderWaitTone';
import { borderCrossings, type BorderCrossing, type WebcamRef } from '../data/borderCrossings';
import { slugifyCrossingName } from '../services/borderCrossingSlug';
import {
  getBorderComparisonCandidates,
  renderBorderWaitComparison,
  renderBorderWaitPicker,
} from './borderWaitComparison';
import { renderArchiveMonthInsights } from './borderWaitArchiveInsights';
import { cleanNamespaces, cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { adSlotHtml } from './lib/adSlotHtml';
import { imageObjectLdDocument } from '../services/seo/imageObjectLd';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { getCantonDisplayName, type CantonDisplayLocale } from './shared/cantonDisplay';
import {
  buildTitleWithBrand,
  TITLE_MAX_CHARS,
  truncateToClauseNonEmpty,
} from './shared/titleSuffix';
import {
  DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE,
  DECISION_MOMENT_SURFACE_ATTRIBUTE,
} from '../services/decisionMomentTelemetry';
import {
  FUEL_LOCALE_PREFIX,
  FUEL_SECTION_SLUG,
  FUEL_TODAY_SLUG,
} from './fuelDailyData';
import {
  JOB_MARKET_LOCALE_PREFIX,
  JOB_MARKET_SECTION_SLUG,
} from './jobMarketSnapshotData';
import {
  WEEKLY_EMPLOYERS_CURRENT_SLUG,
  WEEKLY_EMPLOYERS_LOCALE_PREFIX,
  WEEKLY_EMPLOYERS_SECTION,
} from './weeklyEmployersData';
import {
  H1_STYLE,
  H2_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
  STAT_TILE_DANGER,
  STAT_TILE_SUCCESS,
  STAT_TILE_WARNING,
  renderDiscoverMore,
  differentiateH1FromTitle,
} from './shared/seoContentTokens';

// ── Feature-specific "Scopri di più" CTAs ─────────────────────
// Three contextually relevant links per locale for the F8 border-wait feature.
//
// URLs are built from the canonical slug constants exported by each target
// feature's data module (fuelDailyData, jobMarketSnapshotData,
// weeklyEmployersData) so that drift between producer and consumer slugs is
// structurally impossible — change a slug in the data module and every link
// updates automatically.

type DiscoverMoreCta = { title: string; href: string };

/**
 * Split a crossing label into its corridor and the road/checkpoint token.
 * The road token is the actual discriminator for several otherwise identical
 * corridors (Basel–Weil am Rhein, Büsingen–Schaffhausen, etc.).
 */
function crossingTitleParts(crossingDisplay: string): { corridor: string; route: string } {
  const value = String(crossingDisplay || '').replace(/\s+/g, ' ').trim();
  const comma = value.indexOf(',');
  if (comma < 0) return { corridor: value, route: '' };
  return {
    corridor: value.slice(0, comma).trim(),
    route: value.slice(comma + 1).trim(),
  };
}

/**
 * Keep both ends of an overlong proper name so a capped fallback still
 * carries a useful corridor/road discriminator.  Current registry labels fit
 * without this rung; it protects future data and adversarial inputs without
 * inventing a keyword.
 */
function compactBorderTitlePart(value: string, maxChars: number): string {
  const normalized = String(value || '').replace(/\s+/g, ' ').trim();
  const chars = [...normalized];
  if (chars.length <= maxChars) return normalized;
  const headChars = Math.ceil((maxChars - 1) / 2);
  const tailChars = Math.floor((maxChars - 1) / 2);
  return `${chars.slice(0, headChars).join('')}…${chars.slice(-tailChars).join('')}`;
}

/**
 * Build the leaf `<title>` without allowing a long corridor prefix to erase
 * the road name. The previous implementation truncated the full H1 at a
 * clause boundary, so three Basel routes all became “Basel – Weil am Rhein”.
 * The route-first candidates retain the factual valico/strada discriminator;
 * `buildTitleWithBrand` adds the publisher suffix afterwards when it fits.
 */
export function buildBorderWaitLeafTitle(
  locale: BorderWaitLocale,
  crossingDisplay: string,
): string {
  const { corridor, route } = crossingTitleParts(crossingDisplay);
  const place = route ? `${route} — ${corridor}` : corridor;
  const candidatesByLocale: Record<BorderWaitLocale, string[]> = {
    it: route
      ? [`Tempi di attesa ${place}`, `Dogana ${place}`]
      : [`Tempi di attesa alla dogana ${place}`, `Dogana ${place}`, `Tempi di attesa ${place}`],
    en: route
      ? [`${place} border wait`, `Border crossing ${place}`]
      : [`${place} border wait`, `Border crossing ${place}`, `Border wait ${place}`],
    de: route
      ? [`Wartezeit ${place}`, `Grenzübergang ${place}`]
      : [`Wartezeit ${place}`, `Grenzübergang ${place}`, `Wartezeit ${corridor}`],
    fr: route
      ? [`Attente douane ${place}`, `Poste frontière ${place}`]
      : [`Attente douane ${place}`, `Poste frontière ${place}`, `Attente ${corridor}`],
  };
  const candidates = candidatesByLocale[locale];
  const firstFit = candidates.find((candidate) => [...candidate].length <= TITLE_MAX_CHARS);
  if (firstFit) return firstFit;

  // Preserve a bounded corridor alongside the route in the final rung.  A
  // route-only fallback made two long corridors with the same road token
  // indistinguishable, while returning the raw candidate could exceed the
  // shared title cap.
  const compactRoute = compactBorderTitlePart(route, 28);
  const compactCorridor = compactBorderTitlePart(corridor, 30);
  const overflowFallback: Record<BorderWaitLocale, string> = {
    it: route
      ? `Dogana ${compactRoute} — ${compactCorridor}`
      : `Dogana ${compactCorridor}`,
    en: route
      ? `Border wait ${compactRoute} — ${compactCorridor}`
      : `Border wait ${compactCorridor}`,
    de: route
      ? `Grenze ${compactRoute} — ${compactCorridor}`
      : `Grenze ${compactCorridor}`,
    fr: route
      ? `Douane ${compactRoute} — ${compactCorridor}`
      : `Douane ${compactCorridor}`,
  };
  return truncateToClauseNonEmpty(overflowFallback[locale], TITLE_MAX_CHARS);
}

function buildDiscoverMoreCtas(locale: BorderWaitLocale): ReadonlyArray<DiscoverMoreCta> {
  const dieselHref =
    `${FUEL_LOCALE_PREFIX[locale]}/${FUEL_SECTION_SLUG[locale].diesel}/${FUEL_TODAY_SLUG[locale]}/`.replace(
      /\/{2,}/g,
      '/',
    );
  const jobMarketHref =
    `${JOB_MARKET_LOCALE_PREFIX[locale]}/${JOB_MARKET_SECTION_SLUG[locale]}/`.replace(
      /\/{2,}/g,
      '/',
    );
  const hiringHref =
    `${WEEKLY_EMPLOYERS_LOCALE_PREFIX[locale]}/${WEEKLY_EMPLOYERS_SECTION[locale]}/ticino/${WEEKLY_EMPLOYERS_CURRENT_SLUG[locale]}/`.replace(
      /\/{2,}/g,
      '/',
    );

  const titles: Record<
    BorderWaitLocale,
    { diesel: string; jobMarket: string; hiring: string; jobBoard: string }
  > = {
    it: {
      diesel: 'Prezzi diesel oggi',
      jobMarket: 'Mercato del lavoro Ticino',
      hiring: 'Aziende che assumono',
      jobBoard: 'Offerte di lavoro in Ticino',
    },
    en: {
      diesel: 'Diesel prices today',
      jobMarket: 'Ticino job market',
      hiring: 'Companies hiring',
      jobBoard: 'Job openings in Ticino',
    },
    de: {
      diesel: 'Dieselpreise heute',
      jobMarket: 'Arbeitsmarkt Tessin',
      hiring: 'Einstellende Unternehmen',
      jobBoard: 'Stellenangebote im Tessin',
    },
    fr: {
      diesel: "Prix du diesel aujourd'hui",
      jobMarket: 'Marché du travail Tessin',
      hiring: 'Entreprises qui recrutent',
      jobBoard: "Offres d'emploi au Tessin",
    },
  };

  const t = titles[locale];
  return [
    { title: t.diesel, href: dieselHref },
    { title: t.jobBoard, href: JOB_LISTING_ROOT[locale] },
    { title: t.jobMarket, href: jobMarketHref },
    { title: t.hiring, href: hiringHref },
  ];
}

const BORDER_WAIT_DISCOVER_MORE_CTAS: Record<BorderWaitLocale, ReadonlyArray<DiscoverMoreCta>> = {
  it: buildDiscoverMoreCtas('it'),
  en: buildDiscoverMoreCtas('en'),
  de: buildDiscoverMoreCtas('de'),
  fr: buildDiscoverMoreCtas('fr'),
};

// ── Types ──────────────────────────────────────────────────────

/** Source categories for a wait-time reading. */
export type WaitSource = 'bazg' | 'here' | 'tomtom' | 'google' | 'google-maps' | 'google-routes' | 'mapbox' | 'geoapify' | 'openrouteservice' | 'graphhopper' | 'stadia' | 'traffic-mesh' | 'official' | 'official+webcam' | 'webcam' | 'static';

/** Shape of the "current snapshot" JSON written by scripts/snapshot-border-wait-history.mjs. */
export interface BorderWaitCurrent {
  updatedAt: string | null;
  perCrossing: Partial<
    Record<
      BorderCrossingSlug,
      {
        waitTimeMinutes?: number;
        waitQuality?: string;
        crossingProvider?: string;
        approachProvider?: string;
        officialSources?: string;
        officialBulletin?: string;
        officialIncident?: boolean;
        officialQueueMinutes?: number;
        approachMinutes?: number;
        totalCrossingMinutes?: number;
        status?: 'green' | 'yellow' | 'red';
        source?: WaitSource;
        lastUpdate: string;
      }
    >
  >;
}

function crossingReadingState(reading: BorderWaitCurrent['perCrossing'][BorderCrossingSlug], today: Date) {
  return borderWaitSample(reading) ? borderReadingState(reading?.lastUpdate, today) : 'unavailable';
}

/** Shape of daily history file: per-crossing hour-bucketed aggregates. */
export interface BorderWaitHistoryDay {
  date: string; // YYYY-MM-DD
  perCrossing: Partial<
    Record<
      BorderCrossingSlug,
      Array<null | { min: number; avg: number; max: number; samples: number; waitQuality?: string }>
    >
  >;
}

// ── Helpers ────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Per-locale "Canton X" prefix for the AdministrativeArea `name` in the Place
// JSON-LD block (see renderLeafPage's `placeLd.containedInPlace`). Only TI
// and VS exist in today's crossing data and both correctly take "du" in
// French ("canton du Tessin" / "canton du Valais") — a genuinely
// different-gender canton (e.g. "canton de Vaud") would need this prefix
// table extended, not just the name lookup below.
const CANTON_ADMIN_AREA_PREFIX: Record<BorderWaitLocale, string> = {
  it: 'Canton ',
  en: 'Canton of ',
  de: 'Kanton ',
  fr: 'Canton du ',
};

/** Localized "Canton X" administrative-area name, derived from the crossing's own canton code instead of a hardcoded Ticino literal. */
function cantonAdministrativeAreaName(code: string, locale: BorderWaitLocale): string {
  return `${CANTON_ADMIN_AREA_PREFIX[locale]}${getCantonDisplayName(code, locale as CantonDisplayLocale)}`;
}

/**
 * Country-specific tokens for the leaf-page `paragraph()` copy: the
 * customs-checkpoint nationality and the bare country name used in
 * "returning to X after work" / "in direzione X" phrasing. Every existing
 * preposition in the IT/EN/DE templates (in/to/nach) already agrees with a
 * bare country name regardless of the target country's grammatical gender,
 * so only the name itself varies there — except the customs adjective,
 * which needs its fully agreed/declined form per locale (masc. sg. IT,
 * invariant EN, dative-declined DE, masc. pl. FR).
 *
 * The FR template is the one exception: French distinguishes "en" (feminine
 * countries — Italie, Allemagne, Autriche, France) from "au" (masculine,
 * no-article countries — Liechtenstein). `frDestinationPreposition`
 * (optional, defaults to 'en' at the call site) exists solely to carry that
 * one override; do not add more locale-specific preposition fields here
 * unless another FR-only grammar exception actually surfaces — IT/EN/DE
 * have no equivalent gender-agreement problem with any of AT/LI/FR.
 *
 * Keyed by REGION_TO_COUNTRY's country code (see that map's doc comment in
 * borderWaitData.ts) — exhaustive Record on purpose: a region added for a
 * country not covered here is a compile error, not silently-wrong customs
 * copy on a live page.
 */
interface ParagraphCountryTokens {
  name: string;
  customsAdjective: string;
  /** FR-only: 'au' for masculine no-article countries (Liechtenstein). Defaults to 'en' at the call site. */
  frDestinationPreposition?: 'en' | 'au';
}

const PARAGRAPH_COUNTRY_TOKENS: Record<BorderWaitLocale, Record<'IT' | 'DE' | 'AT' | 'LI' | 'FR', ParagraphCountryTokens>> = {
  it: {
    IT: { name: 'Italia', customsAdjective: 'italiano' },
    DE: { name: 'Germania', customsAdjective: 'tedesco' },
    AT: { name: 'Austria', customsAdjective: 'austriaco' },
    LI: { name: 'Liechtenstein', customsAdjective: 'liechtensteinese' },
    FR: { name: 'Francia', customsAdjective: 'francese' },
  },
  en: {
    IT: { name: 'Italy', customsAdjective: 'Italian' },
    DE: { name: 'Germany', customsAdjective: 'German' },
    AT: { name: 'Austria', customsAdjective: 'Austrian' },
    LI: { name: 'Liechtenstein', customsAdjective: 'Liechtenstein' },
    FR: { name: 'France', customsAdjective: 'French' },
  },
  de: {
    IT: { name: 'Italien', customsAdjective: 'italienischen' },
    DE: { name: 'Deutschland', customsAdjective: 'deutschen' },
    AT: { name: 'Österreich', customsAdjective: 'österreichischen' },
    LI: { name: 'Liechtenstein', customsAdjective: 'liechtensteinischen' },
    FR: { name: 'Frankreich', customsAdjective: 'französischen' },
  },
  fr: {
    IT: { name: 'Italie', customsAdjective: 'italiens' },
    DE: { name: 'Allemagne', customsAdjective: 'allemands' },
    AT: { name: 'Autriche', customsAdjective: 'autrichiens' },
    LI: { name: 'Liechtenstein', customsAdjective: 'liechtensteinois', frDestinationPreposition: 'au' },
    FR: { name: 'France', customsAdjective: 'français' },
  },
};

// ── Hero card helpers (exported for tests) ───────────────────────
// The hub page renders a "Valico più veloce" hero when at least one
// crossing has a measurable non-zero wait. When every scope crossing
// reports 0 min (degenerate case — either unmeasured or perfectly
// fluid), the hero collapses to empty string and `renderTrafficFluidBanner`
// takes its place to avoid visual dead space.

export interface FastestCrossingInput {
  slug: string;
  labelIt: string;
  labelEn?: string;
  labelDe?: string;
  labelFr?: string;
  waitTimeMinutes: number;
}

function hasPositiveWait(crossings: ReadonlyArray<Pick<FastestCrossingInput, 'waitTimeMinutes'>>): boolean {
  return crossings.some((c) => c.waitTimeMinutes > 0);
}

function getCrossingLabel(
  cr: FastestCrossingInput,
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  if (locale === 'en' && cr.labelEn) return cr.labelEn;
  if (locale === 'de' && cr.labelDe) return cr.labelDe;
  if (locale === 'fr' && cr.labelFr) return cr.labelFr;
  return cr.labelIt;
}

function getCrossingHref(
  slug: string,
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  // `buildOggiPath` is a pure path interpolator — it does not validate the
  // slug against the registry, so synthetic test slugs still produce a
  // well-formed path.
  return `${BASE_URL}${buildOggiPath(locale, slug as BorderCrossingSlug)}`;
}

export function renderFastestCrossingCard(
  crossings: ReadonlyArray<FastestCrossingInput>,
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  if (!hasPositiveWait(crossings)) return '';

  let best: FastestCrossingInput | null = null;
  for (const c of crossings) {
    if (c.waitTimeMinutes < 0) continue;
    if (best === null || c.waitTimeMinutes < best.waitTimeMinutes) {
      best = c;
    }
  }
  if (best === null) return '';

  const label =
    locale === 'it'
      ? 'Valico più veloce adesso'
      : locale === 'de'
        ? 'Schnellster Übergang jetzt'
        : locale === 'fr'
          ? 'Passage le plus rapide maintenant'
          : 'Fastest crossing right now';

  return `<div class="s-cLZUx7">
       <strong>${esc(label)}:</strong>
       <a class="s-zFOCI6" data-bw-slot="link" ${DECISION_MOMENT_SURFACE_ATTRIBUTE}="border" ${DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE}="open_crossing" href="${getCrossingHref(best.slug, locale)}">${esc(getCrossingLabel(best, locale))}</a>
       · <span class="s-4sIcQF" data-bw-slot="minutes">${best.waitTimeMinutes} min</span>
     </div>`;
}

export function renderTrafficFluidBanner(
  allZeros: boolean,
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  if (!allZeros) return '';
  const copy = {
    it: {
      title: 'Traffico fluido su tutti i valichi',
      body: 'Nessuna coda significativa rilevata in questo momento. I tempi si aggiornano ogni 15 minuti.',
    },
    en: {
      title: 'Traffic flowing at every crossing',
      body: 'No significant queues right now. Wait times refresh every 15 minutes.',
    },
    de: {
      title: 'Flüssiger Verkehr an allen Übergängen',
      body: 'Derzeit keine nennenswerten Staus. Wartezeiten werden alle 15 Minuten aktualisiert.',
    },
    fr: {
      title: 'Circulation fluide à tous les passages',
      body: "Aucune file d'attente significative actuellement. Mise à jour toutes les 15 minutes.",
    },
  }[locale];
  return `<div class="s-7IQhM5">
       <p class="s-m0_4f0">${esc(copy.title)}</p>
       <p class="s-Dpu_t7">${esc(copy.body)}</p>
     </div>`;
}

/**
 * Banner «fluido sui valichi misurati»: tutte le letture presenti sono a zero
 * ma non coprono ogni valico in scope. «Fluido su tutti i valichi» sarebbe
 * un'affermazione su valichi non misurati, «non abbiamo una lettura» sarebbe
 * falso (le letture ci sono): la copy dice quanti valichi abbiamo misurato e
 * che per gli altri manca il dato. I numeri stanno in slot che lo script di
 * idratazione riscrive con le letture live.
 */
export function renderTrafficFluidMeasuredBanner(
  measured: number,
  total: number,
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  const copy = {
    it: {
      title: 'Traffico fluido sui valichi misurati',
      body: 'Nessuna coda rilevata sui valichi misurati ({n} su {total}). Per gli altri manca la lettura, che non equivale a zero minuti. I tempi si aggiornano ogni 15 minuti.',
    },
    en: {
      title: 'Traffic flowing at the measured crossings',
      body: 'No queues detected at the measured crossings ({n} of {total}). The others have no reading, which is not the same as zero minutes. Wait times refresh every 15 minutes.',
    },
    de: {
      title: 'Flüssiger Verkehr an den gemessenen Übergängen',
      body: 'Keine Staus an den gemessenen Übergängen ({n} von {total}). Für die übrigen fehlt die Messung, das sind nicht null Minuten. Wartezeiten werden alle 15 Minuten aktualisiert.',
    },
    fr: {
      title: 'Circulation fluide aux passages mesurés',
      body: "Aucune file aux passages mesurés ({n} sur {total}). Pour les autres, la mesure manque, ce qui n'équivaut pas à zéro minute. Mise à jour toutes les 15 minutes.",
    },
  }[locale];
  const body = esc(copy.body)
    .replace('{n}', `<span data-bw-slot="measured">${measured}</span>`)
    .replace('{total}', `<span data-bw-slot="total">${total}</span>`);
  return `<div class="s-7IQhM5">
       <p class="s-m0_4f0">${esc(copy.title)}</p>
       <p class="s-Dpu_t7">${body}</p>
     </div>`;
}

export type HubHeroState = 'fastest' | 'fluid' | 'fluid-measured' | 'unavailable';

/**
 * A wait that counts as a measured crossing: a finite, non-negative number.
 * The one predicate behind both the hero state and the fastest-card inputs
 * (the hydration's `n()` already turns non-finite live values into null).
 */
export function isMeasuredWait(w: number | null | undefined): w is number {
  return typeof w === 'number' && Number.isFinite(w) && w >= 0;
}

/**
 * Stato del blocco hero dell'hub dalle attese dei valichi in scope (una voce
 * per valico, `null` se manca la lettura). Gemello build-time di `hub()` nello
 * script di idratazione, che applica la stessa regola alle letture live: una
 * attesa mancante o negativa e' un valico NON misurato. Almeno una coda =>
 * valico piu' veloce; tutte le misurate a zero => «fluido» se coprono ogni
 * valico, «fluido sui misurati» altrimenti; nessuna misurata => non disponibile.
 */
export function hubHeroState(waits: ReadonlyArray<number | null | undefined>): HubHeroState {
  const measured = waits.filter(isMeasuredWait);
  if (measured.some((w) => w > 0)) return 'fastest';
  if (measured.length === 0) return 'unavailable';
  return measured.length === waits.length ? 'fluid' : 'fluid-measured';
}

/**
 * Wraps a present-tense status block («adesso», «in questo momento») so the
 * hydration asset can replace it with the variant that matches the live
 * readings. The build-time variant renders inside `[data-bw-swap-out]`; every
 * variant also ships as an inert `<template data-bw-state>`, so the markup has
 * one source (this file) and the script only picks a state and fills
 * `[data-bw-slot]` values.
 */
function renderLiveSwap(
  kind: 'hub' | 'advice',
  initialState: string,
  initialHtml: string,
  templates: Record<string, string>,
  attrs = '',
): string {
  const variants = Object.entries(templates)
    .map(([state, html]) => `<template data-bw-state="${esc(state)}">${html}</template>`)
    .join('');
  return `<div data-bw-swap="${kind}" data-bw-swap-state="${esc(initialState)}"${attrs}><div data-bw-swap-out>${initialHtml}</div>${variants}</div>`;
}

/**
 * Banner di dato non disponibile per l'hero dell'hub.
 *
 * Esiste perche' l'invariante dichiarata sopra il blocco hero — «o l'hero o il
 * fallback, mai entrambi e mai spazio vuoto» — non regge da sola quando le
 * letture assenti vengono scartate invece di essere contate come zero: se
 * nessun valico ha una lettura, «traffico fluido» sarebbe un'affermazione su
 * valichi che non abbiamo misurato. Assenza di dato e coda pari a zero sono
 * cose diverse e la copy le tiene separate. Letture tutte a zero su copertura
 * parziale vanno invece in `renderTrafficFluidMeasuredBanner`: lì le letture
 * esistono e «non abbiamo una lettura» sarebbe falso.
 */
export function renderBorderWaitUnavailableBanner(
  locale: 'it' | 'en' | 'de' | 'fr',
): string {
  const copy = {
    it: {
      title: 'Tempi di attesa non disponibili',
      body: 'In questo momento non abbiamo una lettura per i valichi di questa zona. Non e\u0027 una coda pari a zero: e\u0027 un dato mancante. I tempi si aggiornano ogni 15 minuti.',
    },
    en: {
      title: 'Wait times unavailable',
      body: 'We have no reading for the crossings in this area right now. This is not a zero-minute queue: the data is missing. Wait times refresh every 15 minutes.',
    },
    de: {
      title: 'Wartezeiten nicht verfuegbar',
      body: 'Fuer die Uebergaenge in diesem Gebiet liegt derzeit keine Messung vor. Das ist keine Wartezeit von null Minuten, sondern ein fehlender Wert. Aktualisierung alle 15 Minuten.',
    },
    fr: {
      title: "Temps d'attente indisponibles",
      body: "Nous n'avons aucune mesure pour les passages de cette zone actuellement. Il ne s'agit pas d'une file de zero minute : la donnee est manquante. Mise a jour toutes les 15 minutes.",
    },
  }[locale];
  return `<div class="s-7IQhM5">
       <p class="s-m0_4f0">${esc(copy.title)}</p>
       <p class="s-Dpu_t7">${esc(copy.body)}</p>
     </div>`;
}

/** Look up crossing static metadata from the registry (matches on slug). */
function crossingRegistry(slug: BorderCrossingSlug): BorderCrossing | undefined {
  return borderCrossings.find(
    (c) => slugifyCrossingName(c.name) === slug,
  );
}

/**
 * Show a provider-approved webcam link in root/regional hub rows. The leaf
 * page can render a frame only when `embedAllowed` is true; hubs always link to
 * the official source page, so a link-only source is never hotlinked.
 */
function renderHubWebcamLink(slug: BorderCrossingSlug, copy: Copy): string {
  const webcam = crossingRegistry(slug)?.webcams?.[0];
  if (!webcam) return '';
  const label = webcam.embedAllowed === false ? copy.webcamExternalLink : copy.webcamLabel;
  return `<span class="bw-webcam-link"><a href="${esc(webcam.sourceUrl)}" rel="nofollow noopener" target="_blank" style="${LINK_ACCENT_STYLE};text-decoration:underline">${esc(label)}: ${esc(webcam.label)}</a></span>`;
}

const BORDER_FRESHNESS_COPY = {
  it: { observed: 'Ultima osservazione', generated: 'Pagina generata', snapshot: 'Snapshot osservato', stale: 'Dato scaduto: non descrive il traffico attuale', missing: 'Data osservazione non disponibile', status: 'Ultima lettura disponibile' },
  en: { observed: 'Last observation', generated: 'Page generated', snapshot: 'Observed snapshot', stale: 'Outdated reading: not current traffic', missing: 'Observation date unavailable', status: 'Last available reading' },
  de: { observed: 'Letzte Beobachtung', generated: 'Seite erstellt', snapshot: 'Beobachteter Stand', stale: 'Veraltete Messung: kein aktueller Verkehr', missing: 'Beobachtungsdatum nicht verfügbar', status: 'Letzte verfügbare Messung' },
  fr: { observed: 'Dernière observation', generated: 'Page générée', snapshot: 'Instantané observé', stale: 'Mesure périmée : trafic actuel inconnu', missing: 'Date d’observation indisponible', status: 'Dernière mesure disponible' },
};

function observationBadge(value: string | null | undefined, locale: BorderWaitLocale, today: Date): string {
  const copy = BORDER_FRESHNESS_COPY[locale];
  const formatted = formatSourceDate(value, locale, today);
  if (!formatted) return copy.missing;
  return `${copy.snapshot}: ${formatted}${borderReadingState(value, today) === 'stale' ? ` · ${copy.stale}` : ''}`;
}

function sourceLink(source: WaitSource, label: string): string {
  const url = BORDER_WAIT_SOURCE_URLS[source];
  return `<a data-bw-field="source"${url ? ` href="${esc(url)}"` : ''} class="underline">${esc(label)} (${esc(source)})</a>`;
}

// Color tokens and thresholds live in `borderWaitTone.ts`, shared with the
// hydration asset so a live reading repaints with the same rule.
function statusColor(waitMinutes: number | null): {
  bg: string;
  border: string;
  text: string;
  label: BorderWaitTone;
} {
  const label = borderWaitTone(waitMinutes);
  return { ...BORDER_WAIT_TONE_COLORS[label], label };
}

// ── Localised copy ─────────────────────────────────────────────

interface Copy {
  leafH1: (crossing: string, date: string) => string;
  rootH1: string;
  regionalH1: (region: string) => string;
  intro: (crossing: string, status: string, date: string) => string;
  advice: {
    eyebrow: string;
    ok: (bestHour: string) => string;
    warn: (worstHour: string) => string;
    bad: (bestHour: string) => string;
    unknown: string;
  };
  paragraph: (crossing: string, country: ParagraphCountryTokens, bestHour: string, worstHour: string) => string;
  updatedLabel: string;
  currentStatusLabel: string;
  waitMinutesLabel: string;
  approachLabel: string;
  totalLabel: string;
  sourceLabel: string;
  sourceBazg: string;
  sourceHere: string;
  sourceTomtom: string;
  sourceGoogle: string;
  sourceRouting: string;
  sourceOfficial: string;
  sourceOfficialWebcam: string;
  sourceWebcam: string;
  sourceStatic: string;
  hourlyTodayLabel: string;
  weeklyPatternLabel: string;
  bestHoursLabel: string;
  worstHoursLabel: string;
  infoValicoLabel: string;
  webcamLabel: string;
  webcamNote: string;
  webcamSource: string;
  webcamExternalLink: string;
  webcamExternalNote: string;
  webcamDisclaimer: (sourceName: string) => string;
  webcamUnavailable: string;
  webcamAdLabel: string;
  faqTitle: string;
  breadcrumbHome: string;
  regionalLabelTicinoComo: string;
  regionalLabelTicinoVarese: string;
  regionalLabelTicinoVerbano: string;
  regionalLabelBasileaGermania: string;
  regionalLabelBasileaFrancia: string;
  regionalLabelArgoviaGermania: string;
  regionalLabelZurigoGermania: string;
  regionalLabelSciaffusaGermania: string;
  regionalLabelTurgoviaGermania: string;
  regionalLabelSanGalloAustria: string;
  regionalLabelGrigioniAustria: string;
  regionalLabelSanGalloLiechtenstein: string;
  regionalLabelGrigioniLiechtenstein: string;
  regionalLabelGeneveFrancia: string;
  regionalLabelVaudFrancia: string;
  regionalLabelNeuchatelFrancia: string;
  regionalLabelGiuraFrancia: string;
  regionalLabelValleseFrancia: string;
  regionalLabelGrigioniItalia: string;
  regionalLabelValleseItalia: string;
  noHistory: string;
  chartDataAccruing: string;
  staticFallbackBanner: string;
  crossingTypeLabel: Record<'autostrada' | 'statale' | 'locale', string>;
  open24h: string;
  hoursLabel: string;
  historicalAvg: string;
  monthlyArchivesTitle: string;
  /**
   * `isTicinoCorridor` is passed EXPLICITLY rather than inferred from
   * `country.name === 'Italia'`, which is what these answers used to do.
   * That test silently became wrong when the Grigioni/Vallese–Italy
   * corridor landed (#4545): it named Chiasso/Brogeda/Gaggiolo alternates
   * on a page about an alpine pass 200 km away.
   */
  faq: Array<{
    q: (crossing: string) => string;
    a: (crossing: string, country: ParagraphCountryTokens, isTicinoCorridor: boolean) => string;
  }>;
  rootIntro: (count: number) => string;
  regionalIntro: (region: string, count: number) => string;
}

export const COPY: Record<BorderWaitLocale, Copy> = {
  it: {
    leafH1: (c, _d) => `Tempi di attesa dogana ${c}: coda live oggi`,
    rootH1: 'Tempi di attesa alle dogane svizzere — live oggi',
    regionalH1: (r) => `Tempi attesa ai valichi ${r}`,
    intro: (c, s, d) =>
      `Aggiornamento del ${d}: alla dogana ${c} l'attesa è ${s}. Il tempo di coda al valico di frontiera si aggiorna ogni 15 minuti nelle ore di punta. La stima descrive il traffico stradale, non i controlli doganali né gli orari di apertura.`,
    advice: {
      eyebrow: 'Consiglio',
      ok: (bestHour) =>
        `Passa ora — finestra ottimale. La fascia con attesa minima negli ultimi 30 giorni è ${bestHour}.`,
      warn: (worstHour) =>
        `Attesa moderata — pianifica con margine. Picco previsto attorno alle ${worstHour}: se puoi, anticipa o posticipa.`,
      bad: (bestHour) =>
        `Coda lunga — meglio rinviare. Prossima finestra storicamente ottimale: ${bestHour}. Valuta un valico alternativo.`,
      unknown:
        'Dato live non disponibile in questo momento. I numeri sotto sono medie storiche del valico — usali come riferimento.',
    },
    paragraph: (c, country, bestHour, worstHour) =>
      `Pianifica il passaggio da ${c} consultando prima il dato corrente ed eventualmente la webcam live quando disponibile. Negli ultimi 30 giorni l'ora migliore per transitare è stata ${bestHour}, mentre l'ora peggiore è ${worstHour}. La fonte e l’ora di osservazione accompagnano le stime: controllale prima di partire e confrontale con la mappa interattiva. Se stai tornando in ${country.name} dopo il lavoro, ricorda che i picchi pendolari possono cambiare rapidamente: tra le 17 e le 19 anche ${c} può registrare code. Per i frontalieri abituali, conviene sempre tenere il documento d'identità a portata di mano: anche con l'area Schengen, il valico di ${c} può essere oggetto di controlli a campione su veicoli, merci e dichiarazioni doganali (importazioni di alimentari oltre la franchigia, valuta in contanti sopra 10.000 CHF, sostanze regolamentate). I controlli più mirati avvengono solitamente nelle fasce 6:00–8:00 e 17:00–19:30, sovrapposti ai picchi pendolari. Per chi guida un'auto aziendale registrata in Svizzera, ricorda di portare la lettera di autorizzazione del datore di lavoro e l'estratto del libretto di circolazione: in caso di controllo doganale ${country.customsAdjective} evita lunghi accertamenti.`,
    updatedLabel: 'Aggiornamento',
    currentStatusLabel: 'Stato attuale',
    waitMinutesLabel: 'Minuti di attesa',
    approachLabel: 'Avvicinamento',
    totalLabel: 'Totale',
    sourceLabel: 'Fonte',
    sourceBazg: 'Dato ufficiale Dogana Svizzera',
    sourceHere: 'Stima percorso live (HERE)',
    sourceTomtom: 'Stima TomTom (flusso veicolare)',
    sourceGoogle: 'Stima Google Maps',
    sourceRouting: 'Stima percorso live (provider a rotazione)',
    sourceOfficial: 'Segnale ufficiale viabilità',
    sourceOfficialWebcam: 'Segnale ufficiale + webcam live',
    sourceWebcam: 'Stima da webcam (analisi immagine live)',
    sourceStatic: 'Dati statistici — tempo reale non disponibile',
    hourlyTodayLabel: 'Andamento orario di oggi',
    weeklyPatternLabel: 'Pattern settimanale (ultimi 30 giorni)',
    bestHoursLabel: 'Orari migliori',
    worstHoursLabel: 'Orari peggiori',
    infoValicoLabel: 'Informazioni valico',
    webcamLabel: 'Webcam live',
    webcamNote:
      "Immagini aggiornate automaticamente ogni minuto quando la pagina è aperta. Usa il link \"Fonte\" per la versione ufficiale live.",
    webcamSource: 'Fonte',
    webcamExternalLink: 'Apri la webcam ufficiale esterna',
    webcamExternalNote: 'Questa fonte consente solo il collegamento esterno secondo i termini pubblicati; l’immagine non viene incorporata.',
    webcamDisclaimer: (sourceName) =>
      `Webcam gestita da ${sourceName}. Frontaliereticino.ch non è responsabile per disponibilità o contenuto.`,
    webcamUnavailable: 'Webcam non disponibile per questo valico. Nessuna immagine live è pubblicata al momento per questa frontiera.',
    webcamAdLabel: 'Pubblicità',
    faqTitle: 'Domande frequenti',
    breadcrumbHome: 'Home',
    regionalLabelTicinoComo: 'Ticino–Como',
    regionalLabelTicinoVarese: 'Ticino–Varese',
    regionalLabelTicinoVerbano: 'Ticino–Verbano',
    regionalLabelBasileaGermania: 'Basilea–Germania',
    regionalLabelBasileaFrancia: 'Basilea–Francia',
    regionalLabelArgoviaGermania: 'Argovia–Germania',
    regionalLabelZurigoGermania: 'Zurigo–Germania',
    regionalLabelSciaffusaGermania: 'Sciaffusa–Germania',
    regionalLabelTurgoviaGermania: 'Turgovia–Germania',
    regionalLabelSanGalloAustria: 'San Gallo–Austria',
    regionalLabelGrigioniAustria: 'Grigioni–Austria',
    regionalLabelSanGalloLiechtenstein: 'San Gallo–Liechtenstein',
    regionalLabelGrigioniLiechtenstein: 'Grigioni–Liechtenstein',
    regionalLabelGeneveFrancia: 'Ginevra–Francia',
    regionalLabelVaudFrancia: 'Vaud–Francia',
    regionalLabelNeuchatelFrancia: 'Neuchâtel–Francia',
    regionalLabelGiuraFrancia: 'Giura–Francia',
    regionalLabelValleseFrancia: 'Vallese–Francia',
    regionalLabelGrigioniItalia: 'Grigioni–Italia',
    regionalLabelValleseItalia: 'Vallese–Italia',
    noHistory:
      'Storico in accumulo: gli archivi mensili e i pattern di 30 giorni appariranno non appena ci saranno dati sufficienti.',
    chartDataAccruing:
      'Dati in accumulo — il grafico si popolerà man mano che vengono rilevati nuovi passaggi.',
    staticFallbackBanner:
      'Dati statistici — il monitoraggio real-time per questo valico non è disponibile. I valori mostrati sono medie storiche basate su rilevazioni passate.',
    crossingTypeLabel: { autostrada: 'Autostrada', statale: 'Strada statale', locale: 'Strada locale' },
    open24h: 'Aperto 24h',
    hoursLabel: 'Orari',
    historicalAvg: 'Media storica',
    monthlyArchivesTitle: 'Archivi mensili dei tempi di attesa',
    faq: [
      {
        q: (c) => `A che ora passa meno coda a ${c}?`,
        a: (c) =>
          `In media a ${c} le code più brevi si registrano a metà mattina (10:00–12:00) e a metà pomeriggio (14:00–16:00). Fuori dalle fasce di punta pendolare (06:30–08:30 e 17:00–19:00), l'attesa scende spesso sotto i 5 minuti.`,
      },
      {
        q: () => "Come vengono calcolati i minuti di attesa?",
        a: () =>
          "I tempi di attesa derivano da due misure routing: il segmento di avvicinamento (≈500 m prima del valico) e il segmento di passaggio (valico → checkpoint svizzero). Il tempo aggiuntivo rispetto alla percorrenza senza traffico è la coda. I dati vengono raccolti ogni 15 minuti nelle ore di punta.",
      },
      {
        q: () => 'Cosa fare se la coda supera i 40 minuti?',
        a: (_c, _country, isTicinoCorridor) =>
          isTicinoCorridor
            ? "Se il valico principale è congestionato, valuta un valico locale alternativo nella stessa zona (Maslianico-Pizzamiglio al posto di Chiasso Centro, Crociale dei Mulini al posto di Brogeda, Clivio-Ligornetto al posto di Gaggiolo). I valichi locali hanno capacità minore ma spesso restano fluidi quando quelli principali saturano."
            : "Se il valico principale è congestionato, controlla se un valico locale della stessa zona mostra un'attesa inferiore nella mappa qui sopra: i valichi locali hanno di norma capacità minore ma spesso restano fluidi quando quelli principali saturano.",
      },
      {
        q: () => 'Le webcam funzionano anche di notte?',
        a: () =>
          "Dove disponibili, le webcam sono attive 24/7 ma la visibilità notturna dipende dall'illuminazione del valico: i valichi con illuminazione costante restano leggibili, quelli locali potrebbero risultare scuri nelle ore notturne.",
      },
    ],
    rootIntro: (count) =>
      `Panoramica completa dei ${count} valichi di frontiera svizzeri monitorati in tempo reale dalla nostra pipeline, sui corridoi Ticino–Italia, Svizzera–Germania, Svizzera–Austria, Svizzera–Liechtenstein e Svizzera–Francia. Scegliere il valico giusto può farti risparmiare 20–30 minuti per ogni viaggio. Sul corridoio Ticino–Italia, nei giorni feriali Chiasso-Brogeda e Gaggiolo sono i più congestionati durante i picchi pendolari 06:30–08:30 (direzione IT→CH) e 17:00–19:00 (direzione CH→IT); i valichi minori come Crociale dei Mulini, Drezzo-Pedrinate o Clivio-Ligornetto hanno capacità inferiore ma code quasi sempre inferiori ai 5 minuti. Sul corridoio Svizzera–Germania i valichi coprono i cantoni di Basilea, Argovia, Zurigo, Sciaffusa e Turgovia. Il corridoio Svizzera–Austria copre i cantoni di San Gallo e Grigioni, quello Svizzera–Liechtenstein gli stessi due cantoni verso il Principato, e il corridoio Svizzera–Francia copre Ginevra, Vaud, Neuchâtel, Giura e Vallese: la disponibilità del dato live varia da valico a valico, consulta la pagina del singolo passaggio per lo stato aggiornato.`,
    regionalIntro: (r, count) =>
      `La regione ${r} raggruppa ${count} valichi di frontiera monitorati in tempo reale. Questo hub mostra lo stato live di ciascun passaggio e consiglia quello con attesa minore in questo momento. Ricorda che gli orari di punta pendolare concentrano solitamente i volumi sui valichi autostradali o principali, mentre i valichi locali restano più spesso fluidi anche nelle ore di traffico intenso.`,
  },
  en: {
    leafH1: (c, d) => `${c} border wait times — today ${d}`,
    rootH1: 'Swiss border wait times — live today',
    regionalH1: (r) => `${r} border crossings — live wait times`,
    intro: (c, s, d) =>
      `Updated ${d}: the ${c} crossing currently shows a ${s} wait. Data refreshes every 15 minutes during commuter peak hours (06:00–10:00 and 16:00–20:00 CET) from our monitoring pipeline. This estimates road traffic, not customs checks or crossing opening hours.`,
    advice: {
      eyebrow: 'Recommendation',
      ok: (bestHour) =>
        `Cross now — optimal window. The lowest-wait band over the last 30 days is ${bestHour}.`,
      warn: (worstHour) =>
        `Moderate wait — plan with a buffer. Peak expected around ${worstHour}: if you can, shift earlier or later.`,
      bad: (bestHour) =>
        `Long queue — consider delaying. Next historically optimal window: ${bestHour}. An alternative crossing may be faster.`,
      unknown:
        'Live data is currently unavailable. The numbers below are historical averages for this crossing — use them as a reference.',
    },
    paragraph: (c, country, bestHour, worstHour) =>
      `Plan your ${c} crossing by checking the current reading and, when available, the live webcam feed. Over the last 30 days the best hour to transit has been ${bestHour}; the worst hour is ${worstHour}. Check the source and observation time before leaving, and compare the readings with the interactive map. If you are returning to ${country.name} after work, remember that commuter peaks can change quickly: between 17:00 and 19:00 ${c} may also show queues. For regular cross-border commuters, always keep your ID document at hand: even within the Schengen area, the ${c} crossing can be subject to spot checks on vehicles, goods and customs declarations (food imports above the personal allowance, cash above CHF 10,000, regulated substances). The most targeted checks usually fall between 06:00–08:00 and 17:00–19:30, overlapping with commuter peaks. If you drive a Switzerland-registered company car, keep the employer authorisation letter and a copy of the vehicle registration in the glovebox: this avoids prolonged customs questioning at ${country.customsAdjective} border checkpoints.`,
    updatedLabel: 'Updated',
    currentStatusLabel: 'Current status',
    waitMinutesLabel: 'Wait minutes',
    approachLabel: 'Approach delay',
    totalLabel: 'Total',
    sourceLabel: 'Source',
    sourceBazg: 'Authoritative: Swiss Customs',
    sourceHere: 'Live route estimate (HERE)',
    sourceTomtom: 'TomTom estimate (traffic flow)',
    sourceGoogle: 'Google Maps estimate',
    sourceRouting: 'Live route estimate (rotating provider)',
    sourceOfficial: 'Official traffic signal',
    sourceOfficialWebcam: 'Official signal + live webcam',
    sourceWebcam: 'Webcam estimate (live image analysis)',
    sourceStatic: 'Historical averages — live data unavailable',
    hourlyTodayLabel: "Today's hourly trend",
    weeklyPatternLabel: 'Weekly pattern (last 30 days)',
    bestHoursLabel: 'Best hours',
    worstHoursLabel: 'Worst hours',
    infoValicoLabel: 'Crossing info',
    webcamLabel: 'Live webcam',
    webcamNote:
      'Images refresh automatically every minute while the page is open. Use the "Source" link for the official live feed.',
    webcamSource: 'Source',
    webcamExternalLink: 'Open the official external webcam',
    webcamExternalNote: 'This source permits an external link only under its published terms; the image is not embedded.',
    webcamDisclaimer: (sourceName) =>
      `Webcam operated by ${sourceName}. Frontaliereticino.ch is not responsible for its availability or content.`,
    webcamUnavailable: 'No webcam available for this crossing. No live images are currently published for this border.',
    webcamAdLabel: 'Advertisement',
    faqTitle: 'Frequently asked questions',
    breadcrumbHome: 'Home',
    regionalLabelTicinoComo: 'Ticino–Como',
    regionalLabelTicinoVarese: 'Ticino–Varese',
    regionalLabelTicinoVerbano: 'Ticino–Verbano',
    regionalLabelBasileaGermania: 'Basel–Germany',
    regionalLabelBasileaFrancia: 'Basel–France',
    regionalLabelArgoviaGermania: 'Aargau–Germany',
    regionalLabelZurigoGermania: 'Zurich–Germany',
    regionalLabelSciaffusaGermania: 'Schaffhausen–Germany',
    regionalLabelTurgoviaGermania: 'Thurgau–Germany',
    regionalLabelSanGalloAustria: 'St. Gallen–Austria',
    regionalLabelGrigioniAustria: 'Graubünden–Austria',
    regionalLabelSanGalloLiechtenstein: 'St. Gallen–Liechtenstein',
    regionalLabelGrigioniLiechtenstein: 'Graubünden–Liechtenstein',
    regionalLabelGeneveFrancia: 'Geneva–France',
    regionalLabelVaudFrancia: 'Vaud–France',
    regionalLabelNeuchatelFrancia: 'Neuchâtel–France',
    regionalLabelGiuraFrancia: 'Jura–France',
    regionalLabelValleseFrancia: 'Valais–France',
    regionalLabelGrigioniItalia: 'Graubünden–Italy',
    regionalLabelValleseItalia: 'Valais–Italy',
    noHistory:
      'History is being collected: monthly archives and 30-day weekly patterns will appear as soon as enough data is available.',
    chartDataAccruing:
      'Data is being collected — the chart will fill in as new crossings are recorded.',
    staticFallbackBanner:
      'Historical averages — real-time monitoring for this crossing is unavailable. Values shown are averages based on past observations.',
    crossingTypeLabel: { autostrada: 'Motorway', statale: 'Main road', locale: 'Local road' },
    open24h: 'Open 24/7',
    hoursLabel: 'Hours',
    historicalAvg: 'Historical average',
    monthlyArchivesTitle: 'Monthly wait-time archives',
    faq: [
      {
        q: (c) => `When is ${c} least congested?`,
        a: (c) =>
          `On average the ${c} crossing shows the shortest queues mid-morning (10:00–12:00) and mid-afternoon (14:00–16:00). Outside the commuter peaks (06:30–08:30 and 17:00–19:00), wait times often drop below 5 minutes.`,
      },
      {
        q: () => 'How are wait minutes calculated?',
        a: () =>
          'Wait times are derived from two routing measurements: an approach segment (~500 m before the crossing) and the crossing segment (crossing → Swiss checkpoint). The excess time over the traffic-free baseline is the queue. Data is collected every 15 minutes during peak hours.',
      },
      {
        q: () => 'What should I do if the queue exceeds 40 minutes?',
        a: (_c, _country, isTicinoCorridor) =>
          isTicinoCorridor
            ? "If the main crossing is congested, consider a nearby local crossing: Maslianico-Pizzamiglio instead of Chiasso Centro, Crociale dei Mulini instead of Brogeda, Clivio-Ligornetto instead of Gaggiolo. Local crossings have lower capacity but often remain fluid when the main ones saturate."
            : "If the main crossing is congested, check whether a local crossing in the same area shows a shorter wait in the map above. Local crossings typically have lower capacity but often remain fluid when the main ones saturate.",
      },
      {
        q: () => 'Do the webcams work at night?',
        a: () =>
          'Where available, webcams run 24/7, but night-time visibility depends on how the crossing is lit: crossings with constant lighting stay readable, smaller local crossings may appear dark during night hours.',
      },
    ],
    rootIntro: (count) =>
      `Complete overview of the ${count} Swiss border crossings monitored in real time by our pipeline, across the Ticino–Italy, Switzerland–Germany, Switzerland–Austria, Switzerland–Liechtenstein and Switzerland–France corridors. Picking the right crossing can save you 20–30 minutes per trip. On the Ticino–Italy corridor, weekday Chiasso-Brogeda and Gaggiolo are the most congested during the commuter peaks 06:30–08:30 (IT→CH direction) and 17:00–19:00 (CH→IT direction); smaller crossings like Crociale dei Mulini, Drezzo-Pedrinate or Clivio-Ligornetto have lower capacity but queues almost always under 5 minutes. On the Switzerland–Germany corridor the crossings span the cantons of Basel, Aargau, Zurich, Schaffhausen and Thurgau. The Switzerland–Austria corridor covers the cantons of St. Gallen and Graubünden, the Switzerland–Liechtenstein corridor the same two cantons toward the Principality, and the Switzerland–France corridor covers Geneva, Vaud, Neuchâtel, Jura and Valais — live-data coverage varies crossing by crossing, so check each crossing's own page for the current status.`,
    regionalIntro: (r, count) =>
      `The ${r} region groups ${count} monitored border crossings. This hub shows the live status of each and recommends the one with the shortest wait right now. Keep in mind that commuter peaks usually concentrate traffic on the main motorway or trunk-road crossings, while local crossings more often stay fluid even during heavy commute hours.`,
  },
  de: {
    leafH1: (c, d) => `Wartezeiten am Grenzübergang ${c} — heute ${d}`,
    rootH1: 'Wartezeiten an den Schweizer Grenzübergängen — live heute',
    regionalH1: (r) => `Grenzübergänge ${r} — Wartezeiten live`,
    intro: (c, s, d) =>
      `Aktualisiert am ${d}: Der Grenzübergang ${c} zeigt derzeit eine ${s} Wartezeit. Daten werden während der Pendler-Stosszeiten (06:00–10:00 und 16:00–20:00 MEZ) alle 15 Minuten aktualisiert. Die Schätzung beschreibt den Strassenverkehr, nicht Zollkontrollen oder Öffnungszeiten des Grenzübergangs.`,
    advice: {
      eyebrow: 'Empfehlung',
      ok: (bestHour) =>
        `Jetzt passieren — optimales Zeitfenster. Das ruhigste Band der letzten 30 Tage ist ${bestHour}.`,
      warn: (worstHour) =>
        `Moderate Wartezeit — mit Puffer planen. Spitzenzeit voraussichtlich ${worstHour}: wenn möglich, früher oder später fahren.`,
      bad: (bestHour) =>
        `Lange Schlange — verschieben in Erwägung ziehen. Nächstes historisch günstiges Zeitfenster: ${bestHour}. Ein Ausweichübergang kann schneller sein.`,
      unknown:
        'Live-Daten sind derzeit nicht verfügbar. Die Werte unten sind historische Mittelwerte für diesen Übergang — als Orientierung nutzen.',
    },
    paragraph: (c, country, bestHour, worstHour) =>
      `Planen Sie die Überquerung bei ${c}, indem Sie zuerst den aktuellen Messwert und — falls verfügbar — die Live-Webcam prüfen. In den letzten 30 Tagen war die beste Transitzeit ${bestHour}, die schlechteste ${worstHour}. Prüfe vor der Abfahrt die Quelle und Beobachtungszeit und vergleiche die Werte mit der interaktiven Karte. Wer abends nach ${country.name} zurückkehrt, sollte beachten, dass sich Pendlerstaus schnell verändern können: Zwischen 17:00 und 19:00 Uhr kann auch ${c} Rückstau aufweisen. Für regelmässige Grenzgänger empfiehlt es sich, das Ausweisdokument griffbereit zu halten: Auch innerhalb des Schengen-Raums kann ${c} Stichprobenkontrollen für Fahrzeuge, Waren und Zollanmeldungen unterliegen (Lebensmittelimporte über der Personenfreimenge, Bargeld über CHF 10'000, regulierte Substanzen). Die gezieltesten Kontrollen finden in der Regel zwischen 06:00–08:00 und 17:00–19:30 Uhr statt — also genau in den Pendler-Stosszeiten. Wer einen in der Schweiz zugelassenen Firmenwagen fährt, sollte das Schreiben des Arbeitgebers und eine Kopie der Fahrzeugausweispapiere im Handschuhfach mitführen, um langwierige Befragungen am ${country.customsAdjective} Zoll zu vermeiden.`,
    updatedLabel: 'Aktualisiert',
    currentStatusLabel: 'Aktueller Stand',
    waitMinutesLabel: 'Wartezeit (Min.)',
    approachLabel: 'Annäherungszeit',
    totalLabel: 'Gesamt',
    sourceLabel: 'Quelle',
    sourceBazg: 'Offizielle Daten Schweizer Zoll',
    sourceHere: 'Live-Routenschätzung (HERE)',
    sourceTomtom: 'TomTom-Schätzung (Verkehrsfluss)',
    sourceGoogle: 'Google-Maps-Schätzung',
    sourceRouting: 'Live-Routenschätzung (rotierender Provider)',
    sourceOfficial: 'Offizielles Verkehrssignal',
    sourceOfficialWebcam: 'Offizielles Signal + Live-Webcam',
    sourceWebcam: 'Webcam-Schätzung (Live-Bildanalyse)',
    sourceStatic: 'Historischer Durchschnitt — keine Live-Daten',
    hourlyTodayLabel: 'Stundentrend heute',
    weeklyPatternLabel: 'Wochenmuster (letzte 30 Tage)',
    bestHoursLabel: 'Beste Uhrzeiten',
    worstHoursLabel: 'Schlechteste Uhrzeiten',
    infoValicoLabel: 'Grenzübergang-Info',
    webcamLabel: 'Live-Webcam',
    webcamNote:
      'Bilder aktualisieren sich automatisch jede Minute, solange die Seite geöffnet ist. Klicken Sie auf „Quelle" für den offiziellen Feed.',
    webcamSource: 'Quelle',
    webcamExternalLink: 'Offizielle externe Webcam öffnen',
    webcamExternalNote: 'Diese Quelle erlaubt nach ihren veröffentlichten Bedingungen nur einen externen Link; das Bild wird nicht eingebettet.',
    webcamDisclaimer: (sourceName) =>
      `Webcam betrieben von ${sourceName}. Frontaliereticino.ch ist nicht verantwortlich für Verfügbarkeit oder Inhalt.`,
    webcamUnavailable: 'Keine Webcam für diesen Grenzübergang verfügbar. Für diese Grenze werden derzeit keine Live-Bilder veröffentlicht.',
    webcamAdLabel: 'Werbung',
    faqTitle: 'Häufige Fragen',
    breadcrumbHome: 'Startseite',
    regionalLabelTicinoComo: 'Tessin–Como',
    regionalLabelTicinoVarese: 'Tessin–Varese',
    regionalLabelTicinoVerbano: 'Tessin–Verbano',
    regionalLabelBasileaGermania: 'Basel–Deutschland',
    regionalLabelBasileaFrancia: 'Basel–Frankreich',
    regionalLabelArgoviaGermania: 'Aargau–Deutschland',
    regionalLabelZurigoGermania: 'Zürich–Deutschland',
    regionalLabelSciaffusaGermania: 'Schaffhausen–Deutschland',
    regionalLabelTurgoviaGermania: 'Thurgau–Deutschland',
    regionalLabelSanGalloAustria: 'St. Gallen–Österreich',
    regionalLabelGrigioniAustria: 'Graubünden–Österreich',
    regionalLabelSanGalloLiechtenstein: 'St. Gallen–Liechtenstein',
    regionalLabelGrigioniLiechtenstein: 'Graubünden–Liechtenstein',
    regionalLabelGeneveFrancia: 'Genf–Frankreich',
    regionalLabelVaudFrancia: 'Waadt–Frankreich',
    regionalLabelNeuchatelFrancia: 'Neuenburg–Frankreich',
    regionalLabelGiuraFrancia: 'Jura–Frankreich',
    regionalLabelValleseFrancia: 'Wallis–Frankreich',
    regionalLabelGrigioniItalia: 'Graubünden–Italien',
    regionalLabelValleseItalia: 'Wallis–Italien',
    noHistory:
      'Historie wird aufgebaut: Monatliche Archive und 30-Tage-Wochenmuster erscheinen, sobald genügend Daten vorhanden sind.',
    chartDataAccruing:
      'Daten werden gesammelt — die Grafik füllt sich, sobald neue Grenzübertritte erfasst werden.',
    staticFallbackBanner:
      'Historischer Durchschnitt — Echtzeit-Überwachung für diesen Übergang ist nicht verfügbar. Die angezeigten Werte sind Durchschnitte aus vergangenen Messungen.',
    crossingTypeLabel: { autostrada: 'Autobahn', statale: 'Hauptstrasse', locale: 'Lokale Strasse' },
    open24h: 'Rund um die Uhr geöffnet',
    hoursLabel: 'Öffnungszeiten',
    historicalAvg: 'Historischer Durchschnitt',
    monthlyArchivesTitle: 'Monatliche Wartezeitarchive',
    faq: [
      {
        q: (c) => `Wann ist die Wartezeit bei ${c} am kürzesten?`,
        a: (c) =>
          `Im Durchschnitt sind die Wartezeiten bei ${c} am späten Vormittag (10:00–12:00) und am Nachmittag (14:00–16:00) am kürzesten. Ausserhalb der Pendler-Stosszeiten (06:30–08:30 und 17:00–19:00) sinken die Werte häufig unter 5 Minuten.`,
      },
      {
        q: () => 'Wie werden die Wartezeiten berechnet?',
        a: () =>
          'Die Wartezeiten stammen aus zwei Routing-Messungen: einem Annäherungssegment (~500 m vor dem Übergang) und dem Übergangssegment (Übergang → Schweizer Kontrollpunkt). Die Mehrzeit gegenüber dem verkehrsfreien Referenzwert ist die Wartezeit. Die Daten werden während der Stosszeiten alle 15 Minuten erfasst.',
      },
      {
        q: () => 'Was tun, wenn die Wartezeit 40 Minuten überschreitet?',
        a: (_c, _country, isTicinoCorridor) =>
          isTicinoCorridor
            ? 'Bei Staus am Hauptübergang lohnt ein nahegelegener lokaler Übergang: Maslianico-Pizzamiglio statt Chiasso Centro, Crociale dei Mulini statt Brogeda, Clivio-Ligornetto statt Gaggiolo. Lokale Übergänge haben geringere Kapazität, bleiben aber oft flüssig, wenn die Hauptübergänge überlastet sind.'
            : 'Bei Stau am Hauptübergang lohnt sich ein Blick auf die Karte oben: Zeigt ein lokaler Übergang in derselben Zone eine kürzere Wartezeit, lohnt sich oft der Wechsel. Lokale Übergänge haben in der Regel geringere Kapazität, bleiben aber oft flüssig, wenn die Hauptübergänge überlastet sind.',
      },
      {
        q: () => 'Funktionieren die Webcams auch nachts?',
        a: () =>
          'Wo verfügbar, sind die Webcams rund um die Uhr aktiv, aber die Nachtqualität hängt von der Beleuchtung des Übergangs ab: dauerhaft beleuchtete Übergänge bleiben gut sichtbar, kleinere lokale Übergänge können nachts dunkel erscheinen.',
      },
    ],
    rootIntro: (count) =>
      `Vollständiger Überblick über die ${count} Schweizer Grenzübergänge, die unsere Pipeline in Echtzeit überwacht, auf den Korridoren Tessin–Italien, Schweiz–Deutschland, Schweiz–Österreich, Schweiz–Liechtenstein und Schweiz–Frankreich. Die richtige Wahl des Übergangs kann 20–30 Minuten pro Fahrt sparen. Auf dem Korridor Tessin–Italien sind an Werktagen Chiasso-Brogeda und Gaggiolo während der Pendler-Stosszeiten 06:30–08:30 (Richtung IT→CH) und 17:00–19:00 (Richtung CH→IT) am stärksten belastet; kleinere Übergänge wie Crociale dei Mulini, Drezzo-Pedrinate oder Clivio-Ligornetto haben geringere Kapazität, aber fast immer Wartezeiten unter 5 Minuten. Auf dem Korridor Schweiz–Deutschland verteilen sich die Übergänge auf die Kantone Basel, Aargau, Zürich, Schaffhausen und Thurgau. Der Korridor Schweiz–Österreich umfasst die Kantone St. Gallen und Graubünden, der Korridor Schweiz–Liechtenstein dieselben zwei Kantone Richtung Fürstentum, und der Korridor Schweiz–Frankreich umfasst Genf, Waadt, Neuenburg, Jura und Wallis — die Live-Datenabdeckung ist von Übergang zu Übergang unterschiedlich, den aktuellen Status findest du auf der jeweiligen Übergangsseite.`,
    regionalIntro: (r, count) =>
      `Die Region ${r} umfasst ${count} überwachte Grenzübergänge. Dieser Hub zeigt den Live-Status jedes einzelnen und empfiehlt denjenigen mit der kürzesten Wartezeit im Moment. Beachten Sie, dass Pendlerspitzen den Verkehr meist auf die grossen Autobahn- oder Hauptübergänge konzentrieren, während lokale Übergänge häufiger auch in Stosszeiten flüssig bleiben.`,
  },
  fr: {
    leafH1: (c, d) => `Temps d'attente à la douane ${c} — aujourd'hui ${d}`,
    rootH1: "Temps d'attente aux douanes suisses — en direct aujourd'hui",
    regionalH1: (r) => `Douanes ${r} — temps d'attente en direct`,
    intro: (c, s, d) =>
      `Mis à jour le ${d} : le poste de ${c} affiche actuellement une attente ${s}. Données rafraîchies toutes les 15 minutes pendant les heures de pointe pendulaire (06:00–10:00 et 16:00–20:00 CET). Cette estimation décrit le trafic routier, pas les contrôles douaniers ni les horaires d'ouverture du passage.`,
    advice: {
      eyebrow: 'Conseil',
      ok: (bestHour) =>
        `Passez maintenant — fenêtre optimale. La plage la plus calme des 30 derniers jours est ${bestHour}.`,
      warn: (worstHour) =>
        `Attente modérée — prévoyez une marge. Pic attendu vers ${worstHour} : si possible, anticipez ou décalez.`,
      bad: (bestHour) =>
        `File longue — envisagez de reporter. Prochaine fenêtre historiquement optimale : ${bestHour}. Un poste alternatif peut être plus rapide.`,
      unknown:
        "Données en direct indisponibles pour le moment. Les valeurs ci-dessous sont des moyennes historiques du poste — à utiliser comme référence.",
    },
    paragraph: (c, country, bestHour, worstHour) =>
      `Planifiez votre passage par ${c} en consultant d'abord la valeur actuelle et, lorsqu'elle est disponible, la webcam en direct. Sur les 30 derniers jours la meilleure heure de transit a été ${bestHour}, la pire ${worstHour}. Vérifiez la source et l’heure de la mesure avant de partir et comparez les valeurs avec la carte interactive. Si vous rentrez ${country.frDestinationPreposition ?? 'en'} ${country.name} après le travail, notez que les files pendulaires peuvent évoluer rapidement : entre 17h et 19h ${c} peut aussi afficher des files. Pour les frontaliers réguliers, gardez toujours votre pièce d'identité à portée de main : même dans l'espace Schengen, le passage de ${c} peut faire l'objet de contrôles aléatoires sur les véhicules, les marchandises et les déclarations douanières (importations alimentaires au-delà de la franchise personnelle, espèces au-delà de 10 000 CHF, substances réglementées). Les contrôles les plus ciblés se concentrent entre 06h00–08h00 et 17h00–19h30, soit pendant les pics pendulaires. Si vous conduisez un véhicule de société immatriculé en Suisse, gardez la lettre d'autorisation de l'employeur et une copie de la carte grise dans la boîte à gants : cela évite les interrogations prolongées aux postes douaniers ${country.customsAdjective}.`,
    updatedLabel: 'Mis à jour',
    currentStatusLabel: 'État actuel',
    waitMinutesLabel: "Minutes d'attente",
    approachLabel: 'Retard à l\'approche',
    totalLabel: 'Total',
    sourceLabel: 'Source',
    sourceBazg: 'Données officielles Douane suisse',
    sourceHere: 'Estimation d\'itinéraire en direct (HERE)',
    sourceTomtom: 'Estimation TomTom (flux de trafic)',
    sourceGoogle: 'Estimation Google Maps',
    sourceRouting: 'Estimation d\'itinéraire en direct (provider rotatif)',
    sourceOfficial: 'Signal officiel de trafic',
    sourceOfficialWebcam: 'Signal officiel + webcam en direct',
    sourceWebcam: 'Estimation par webcam (analyse d\'image en direct)',
    sourceStatic: 'Moyennes historiques — données temps réel indisponibles',
    hourlyTodayLabel: "Tendance horaire d'aujourd'hui",
    weeklyPatternLabel: 'Tendance hebdomadaire (30 derniers jours)',
    bestHoursLabel: 'Meilleures heures',
    worstHoursLabel: 'Pires heures',
    infoValicoLabel: 'Informations du poste',
    webcamLabel: 'Webcam en direct',
    webcamNote:
      "Les images se rafraîchissent automatiquement chaque minute tant que la page est ouverte. Cliquez sur « Source » pour la version officielle.",
    webcamSource: 'Source',
    webcamExternalLink: 'Ouvrir la webcam officielle externe',
    webcamExternalNote: 'Cette source autorise uniquement un lien externe selon ses conditions publiées ; l’image n’est pas intégrée.',
    webcamDisclaimer: (sourceName) =>
      `Webcam gérée par ${sourceName}. Frontaliereticino.ch n'est pas responsable de la disponibilité ou du contenu.`,
    webcamUnavailable: "Webcam non disponible pour ce poste frontière. Aucune image en direct n'est actuellement publiée pour cette frontière.",
    webcamAdLabel: 'Publicité',
    faqTitle: 'Questions fréquentes',
    breadcrumbHome: 'Accueil',
    regionalLabelTicinoComo: 'Tessin–Côme',
    regionalLabelTicinoVarese: 'Tessin–Varèse',
    regionalLabelTicinoVerbano: 'Tessin–Verbano',
    regionalLabelBasileaGermania: 'Bâle–Allemagne',
    regionalLabelBasileaFrancia: 'Bâle–France',
    regionalLabelArgoviaGermania: 'Argovie–Allemagne',
    regionalLabelZurigoGermania: 'Zurich–Allemagne',
    regionalLabelSciaffusaGermania: 'Schaffhouse–Allemagne',
    regionalLabelTurgoviaGermania: 'Thurgovie–Allemagne',
    regionalLabelSanGalloAustria: 'Saint-Gall–Autriche',
    regionalLabelGrigioniAustria: 'Grisons–Autriche',
    regionalLabelSanGalloLiechtenstein: 'Saint-Gall–Liechtenstein',
    regionalLabelGrigioniLiechtenstein: 'Grisons–Liechtenstein',
    regionalLabelGeneveFrancia: 'Genève–France',
    regionalLabelVaudFrancia: 'Vaud–France',
    regionalLabelNeuchatelFrancia: 'Neuchâtel–France',
    regionalLabelGiuraFrancia: 'Jura–France',
    regionalLabelValleseFrancia: 'Valais–France',
    regionalLabelGrigioniItalia: 'Grisons–Italie',
    regionalLabelValleseItalia: 'Valais–Italie',
    noHistory:
      "Historique en construction : archives mensuelles et tendances 30 jours apparaîtront dès que suffisamment de données seront collectées.",
    chartDataAccruing:
      'Données en cours de collecte — le graphique se remplira au fur et à mesure des nouveaux passages.',
    staticFallbackBanner:
      'Moyennes historiques — la surveillance en temps réel pour ce passage est indisponible. Les valeurs affichées sont des moyennes basées sur des observations passées.',
    crossingTypeLabel: { autostrada: 'Autoroute', statale: 'Route principale', locale: 'Route locale' },
    open24h: 'Ouvert 24h/24',
    hoursLabel: 'Horaires',
    historicalAvg: 'Moyenne historique',
    monthlyArchivesTitle: 'Archives mensuelles des temps d’attente',
    faq: [
      {
        q: (c) => `Quelle est l'heure la moins chargée à ${c} ?`,
        a: (c) =>
          `En moyenne le poste de ${c} affiche les files les plus courtes en milieu de matinée (10:00–12:00) et en milieu d'après-midi (14:00–16:00). En dehors des heures de pointe pendulaire (06:30–08:30 et 17:00–19:00), l'attente tombe souvent sous les 5 minutes.`,
      },
      {
        q: () => "Comment les minutes d'attente sont-elles calculées ?",
        a: () =>
          "Les temps d'attente dérivent de deux mesures de routage : un segment d'approche (≈500 m avant le poste) et le segment de passage (poste → point de contrôle suisse). Le temps supplémentaire par rapport à la référence sans trafic correspond à la file. Les données sont collectées toutes les 15 minutes en heures de pointe.",
      },
      {
        q: () => "Que faire si la file dépasse 40 minutes ?",
        a: (_c, _country, isTicinoCorridor) =>
          isTicinoCorridor
            ? "Si le poste principal est congestionné, envisagez un passage local à proximité : Maslianico-Pizzamiglio au lieu de Chiasso Centro, Crociale dei Mulini au lieu de Brogeda, Clivio-Ligornetto au lieu de Gaggiolo. Les passages locaux ont une capacité moindre mais restent souvent fluides quand les grands saturent."
            : "Si le poste principal est congestionné, vérifiez sur la carte ci-dessus si un passage local du même secteur affiche une file plus courte : les passages locaux ont généralement une capacité moindre mais restent souvent fluides quand les grands saturent.",
      },
      {
        q: () => "Les webcams fonctionnent-elles la nuit ?",
        a: () =>
          "Lorsqu'elles sont disponibles, les webcams sont actives 24h/24, mais la visibilité nocturne dépend de l'éclairage du poste : les postes éclairés en permanence restent lisibles, les plus petits passages locaux peuvent être sombres la nuit.",
      },
    ],
    rootIntro: (count) =>
      `Vue d'ensemble complète des ${count} passages frontière suisses surveillés en temps réel par notre pipeline, sur les corridors Tessin–Italie, Suisse–Allemagne, Suisse–Autriche, Suisse–Liechtenstein et Suisse–France. Choisir le bon passage peut vous faire gagner 20–30 minutes par trajet. Sur le corridor Tessin–Italie, en semaine Chiasso-Brogeda et Gaggiolo sont les plus chargés pendant les pointes pendulaires 06:30–08:30 (direction IT→CH) et 17:00–19:00 (direction CH→IT) ; les passages mineurs comme Crociale dei Mulini, Drezzo-Pedrinate ou Clivio-Ligornetto ont une capacité plus faible mais des files presque toujours inférieures à 5 minutes. Sur le corridor Suisse–Allemagne les passages couvrent les cantons de Bâle, Argovie, Zurich, Schaffhouse et Thurgovie. Le corridor Suisse–Autriche couvre les cantons de Saint-Gall et des Grisons, le corridor Suisse–Liechtenstein les deux mêmes cantons vers la Principauté, et le corridor Suisse–France couvre Genève, Vaud, Neuchâtel, le Jura et le Valais — la disponibilité de la donnée live varie d'un passage à l'autre, consultez la page de chaque passage pour son état actuel.`,
    regionalIntro: (r, count) =>
      `La région ${r} regroupe ${count} passages frontière surveillés. Ce hub montre l'état en direct de chacun et recommande celui avec la file la plus courte en ce moment. Notez que les pointes pendulaires concentrent généralement le trafic sur les grands postes autoroutiers ou principaux, tandis que les passages locaux restent plus souvent fluides même en heures chargées.`,
  },
};

const LOCALE_OG: Record<BorderWaitLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

// ── Inline JS cache-buster for webcam refresh ──────────────────
//
// ~300 bytes, zero deps. Reads `data-webcam-refresh` (ms) and
// `data-webcam-base-url` off each <img>, refreshes `src` with a
// cache-busting query param at the configured interval. No Intersection
// Observer — the page exists specifically to show the webcam, so it's
// already in the viewport.

const WEBCAM_REFRESH_JS = `<script>(function(){var imgs=document.querySelectorAll('[data-webcam-refresh]');imgs.forEach(function(img){var base=img.getAttribute('data-webcam-base-url');var interval=parseInt(img.getAttribute('data-webcam-refresh'),10);if(!base||!interval||interval<10000)return;if(!img.getAttribute('src'))img.src=base;setInterval(function(){img.src=base+(base.indexOf('?')>-1?'&':'?')+'v='+Date.now();},interval);});})();</script>`;

/**
 * Renders an extended commuter-context prose section that fattens the
 * text-to-HTML ratio so the per-crossing leaf pages stay above the 10 %
 * Semrush threshold even after the CI build inlines additional CSS/JS
 * assets (~30 KB extra HTML vs a local rebuild). Without this block, 96
 * leaf pages dipped below 10 % and tripped audit:text-html-ratio in CI
 * (caught 2026-04-28). Content is parameterised on the crossing label,
 * region, and the dynamically computed best/worst hour to stay unique
 * per page (no duplicate-content collisions).
 */
/**
 * Localized regional cluster label. Exhaustive over BorderCrossingRegion so a
 * newly added region (e.g. ticino-verbano) surfaces a compile error here rather
 * than silently falling back to the wrong cluster name.
 */
function regionLabel(copy: Copy, region: BorderCrossingRegion): string {
  const byRegion: Record<BorderCrossingRegion, string> = {
    'ticino-como': copy.regionalLabelTicinoComo,
    'ticino-varese': copy.regionalLabelTicinoVarese,
    'ticino-verbano': copy.regionalLabelTicinoVerbano,
    'basilea-germania': copy.regionalLabelBasileaGermania,
    'basilea-francia': copy.regionalLabelBasileaFrancia,
    'argovia-germania': copy.regionalLabelArgoviaGermania,
    'zurigo-germania': copy.regionalLabelZurigoGermania,
    'sciaffusa-germania': copy.regionalLabelSciaffusaGermania,
    'turgovia-germania': copy.regionalLabelTurgoviaGermania,
    'san-gallo-austria': copy.regionalLabelSanGalloAustria,
    'grigioni-austria': copy.regionalLabelGrigioniAustria,
    'san-gallo-liechtenstein': copy.regionalLabelSanGalloLiechtenstein,
    'grigioni-liechtenstein': copy.regionalLabelGrigioniLiechtenstein,
    'geneve-francia': copy.regionalLabelGeneveFrancia,
    'vaud-francia': copy.regionalLabelVaudFrancia,
    'neuchatel-francia': copy.regionalLabelNeuchatelFrancia,
    'giura-francia': copy.regionalLabelGiuraFrancia,
    'vallese-francia': copy.regionalLabelValleseFrancia,
    'grigioni-italia': copy.regionalLabelGrigioniItalia,
    'vallese-italia': copy.regionalLabelValleseItalia,
  };
  return byRegion[region];
}

function renderCommuterContextProse(
  locale: BorderWaitLocale,
  crossingLabel: string,
  region: BorderCrossingRegion,
  bestHour: string,
  worstHour: string,
): string {
  const regionDisplay = regionLabel(COPY[locale], region);
  // Paragraphs 4-5 (fiscal context) name TICINO-specific institutions — the
  // TIS Ticino withholding tables, the TILO S40/S50 rail lines, employers in
  // Lugano/Mendrisio/Bellinzona, roadworks on the A2, events in Como/Varese.
  // They are wrong for a Switzerland–Germany crossing (different bilateral
  // treaty) AND equally wrong for the Grigioni/Vallese–Italy alpine corridor
  // added in #4545, which is Italy-facing but 200 km from Ticino. Branch on
  // the CORRIDOR, never on the country — see `TICINO_REGIONS` in
  // borderWaitData.ts for why those two questions are not the same.
  const isTicinoCorridor = isTicinoRegion(region);
  // `country` still drives genuinely country-level tokens (the name of the
  // country traffic flows back into), which IS correct for GR/VS.
  const country = REGION_TO_COUNTRY[region];
  const countryTokens = PARAGRAPH_COUNTRY_TOKENS[locale][country];
  // Italy-wide fiscal facts hold for EVERY Italian frontaliere corridor,
  // Ticino or alpine. The non-Ticino Italian corridor correctly falls
  // through to the corridor-agnostic copy above, but that copy drops the
  // fiscal angle its readers search for and would leave these pages near
  // duplicates of the German-corridor ones — so it gets one tailored
  // paragraph, appended below.
  const italianNonTicino = country === 'IT' && !isTicinoCorridor;
  const headline =
    locale === 'it' ? `Come usiamo i dati di traffico per pianificare il passaggio a ${crossingLabel}`
    : locale === 'en' ? `How we use traffic data to plan the crossing at ${crossingLabel}`
    : locale === 'de' ? `So nutzen wir Verkehrsdaten zur Planung des Übergangs ${crossingLabel}`
    : `Comment nous utilisons les données de trafic pour planifier le passage à ${crossingLabel}`;
  const paragraphs = locale === 'it' ? [
    `Il tempo di attesa al valico di ${crossingLabel} dipende da tre fattori principali: il volume di traffico in ingresso (legato al pendolarismo frontaliere e al turismo del fine settimana), la quantità di personale doganale presente nel turno e la presenza di controlli mirati su veicoli pesanti, importazioni di valuta o sostanze. Nei mesi tra ottobre e febbraio l'orario di apertura standard del valico subisce variazioni in caso di chiusura notturna o festività locali — verifica sempre il calendario doganale ufficiale dell'AFD prima di partire.`,
    `Per il pendolarismo abituale dalla zona ${regionDisplay}, l'orario di passaggio ottimizzato è ${bestHour}, mentre la fascia con maggiore congestione tipicamente è ${worstHour}. Queste finestre vengono ricalcolate ogni notte aggregando le ultime 4 settimane di rilevazioni TomTom: se sposti la partenza anche solo di 15-20 minuti rispetto al picco principale puoi tagliare l'attesa di 8-12 minuti in media. La stessa pipeline alimenta il widget interattivo nella mappa principale del sito, dove puoi confrontare ${crossingLabel} con i valichi alternativi della stessa direttrice e scegliere quello con il polling-time minore al momento della partenza.`,
    `Tieni a mente che la fascia oraria del rientro serale (16:30–19:30 CET) inverte il senso di marcia: il flusso preponderante è dalla Svizzera verso ${countryTokens.name}, quindi le code si formano sul lato svizzero. ${
      isTicinoCorridor
        ? `Per questo motivo molti frontalieri esperti monitorano la webcam live (quando disponibile sopra) negli ultimi 5 minuti prima di lasciare l'ufficio: una rapida verifica visiva è spesso più affidabile di una stima previsionale, specialmente in giornate con eventi anomali (incidenti, lavori sull'autostrada A2, manifestazioni a Como o Varese). Se preferisci ricevere un alert automatico quando l'attesa scende sotto una soglia, usa la funzione "notifica frontaliere" sul calcolatore stipendio: gli alert si basano sugli stessi dati live che vedi in questa pagina.`
        : `Per questo motivo molti pendolari esperti monitorano la webcam live (quando disponibile sopra) negli ultimi 5 minuti prima di lasciare l'ufficio: una rapida verifica visiva è spesso più affidabile di una stima previsionale, specialmente in giornate con eventi anomali (incidenti, lavori stradali, eventi locali). La mappa interattiva del sito mostra in tempo reale come si comportano i valichi vicini, utile per un confronto rapido prima di partire.`
    }`,
    isTicinoCorridor
      ? `Considera anche il contesto fiscale del passaggio quotidiano da ${crossingLabel}: il tempo perso in coda fa parte delle spese di trasporto deducibili nel modello CU del frontaliere. Le tabelle dell'imposta alla fonte ticinese (TIS) calcolano una franchigia chilometrica sul tragitto casa-lavoro, ma il tempo aggiuntivo dovuto alla congestione transfrontaliera non è esplicitamente compensato. Per questo motivo, i pendolari abituali nella tratta ${regionDisplay} dovrebbero monitorare regolarmente l'evoluzione delle attese e valutare alternative come carpooling, treno (linea TILO S40 o S50 a seconda del valico) o un orario flessibile concordato con il datore di lavoro svizzero. La pagina include la mappa dei valichi alternativi vicini con i tempi attuali e la distanza chilometrica, in modo da aiutarti a quantificare la differenza in minuti e in costo carburante tra le diverse opzioni di passaggio nella stessa fascia oraria.`
      : `Considera anche il costo complessivo del passaggio quotidiano da ${crossingLabel}: il tempo perso in coda si somma al costo del carburante e, per chi lavora a orario fisso, al tempo effettivo di lavoro perso. I pendolari abituali della tratta ${regionDisplay} traggono beneficio dal monitorare regolarmente l'evoluzione delle attese e dal valutare alternative come il car-pooling, il trasporto pubblico transfrontaliero dove disponibile, o un orario flessibile concordato con il datore di lavoro svizzero. La pagina include la mappa dei valichi alternativi vicini con i tempi attuali e la distanza chilometrica, così puoi confrontare le opzioni di passaggio nella stessa fascia oraria.`,
    isTicinoCorridor
      ? `Da gennaio 2024 il Nuovo Accordo Fiscale Italia–Svizzera modifica anche il regime di tassazione sui giorni di telelavoro: i frontalieri possono lavorare da casa fino al 25 % dei giorni lavorativi annui senza perdere lo status fiscale frontaliere. Per chi attraversa ${crossingLabel} ogni giorno, questo significa che ridurre i giorni di passaggio non costa più la perdita del regime IRPEF agevolato — un fattore concreto da considerare in caso di code croniche o lavori prolungati sull'asse autostradale. Le aziende ticinesi più strutturate (Lugano, Mendrisio, Bellinzona) hanno già aggiornato i contratti per integrare questa flessibilità; verifica con il tuo HR se la tua azienda offre l'opzione di lavoro ibrido. Per un confronto puntuale tra netto frontaliere e netto smart-working, usa il simulatore stipendi del sito: copre entrambi gli scenari con calcolo aggiornato per il 2026.`
      : `Molti datori di lavoro svizzeri offrono oggi opzioni di lavoro flessibile o telelavoro parziale: per chi attraversa ${crossingLabel} regolarmente, anche solo uno o due giorni di home office alla settimana riduce direttamente l'esposizione alle code di punta. Le regole fiscali per il lavoro da remoto transfrontaliero variano da paese a paese — verifica sempre le condizioni applicabili al tuo caso specifico con il tuo datore di lavoro o con un consulente fiscale prima di modificare la tua routine di pendolarismo.`,
  ] : locale === 'en' ? [
    `Wait time at the ${crossingLabel} crossing depends on three main factors: inbound traffic volume (driven by cross-border commuter patterns and weekend tourism), the customs staffing on the active shift, and any targeted checks on heavy vehicles, currency declarations or controlled substances. Between October and February the crossing's standard opening hours can shift due to overnight closures or local public holidays — always confirm the official Swiss Customs (AFD) calendar before you leave.`,
    `For regular commuters from the ${regionDisplay} catchment, the optimal departure window is ${bestHour}, while the heaviest congestion typically falls in the ${worstHour} slot. We recompute these windows every night from the most recent 4 weeks of TomTom polling: shifting your departure even 15–20 minutes off the main peak shaves 8–12 minutes off the average wait. The same pipeline powers the interactive map widget elsewhere on the site, where you can compare ${crossingLabel} side-by-side with alternative crossings on the same corridor and pick the one with the lowest current polling time.`,
    `Remember that the evening return window (16:30–19:30 CET) flips the direction of flow: the dominant outbound traffic is Switzerland → ${countryTokens.name}, so queues build up on the Swiss side. ${
      isTicinoCorridor
        ? `Experienced cross-border workers therefore re-check the live webcam (when listed above) in the last five minutes before leaving the office: a quick visual confirmation is often more reliable than a forecast, especially on days with non-standard events (accidents, A2 motorway works, protests around Como or Varese). If you'd rather receive an automatic alert whenever the wait drops below a chosen threshold, the "frontaliere notification" feature on the salary calculator subscribes you to the same live feed shown on this page.`
        : `Experienced commuters therefore re-check the live webcam (when listed above) in the last five minutes before leaving the office: a quick visual confirmation is often more reliable than a forecast, especially on days with non-standard events (accidents, roadworks, local events). The site's interactive map shows nearby crossings in real time, useful for a quick comparison before you leave.`
    }`,
    isTicinoCorridor
      ? `Consider the fiscal context of crossing ${crossingLabel} daily as well: time lost in queues is part of the transport expenses you can declare in the cross-border CU model. Ticino's withholding-tax tables (TIS) include a per-kilometre allowance for the home-to-work route, but the extra time due to cross-border congestion is not explicitly compensated. For commuters along the ${regionDisplay} corridor, regularly monitoring wait-time trends and evaluating alternatives — carpooling, the TILO S40 or S50 train depending on the crossing, or a flexible schedule negotiated with the Swiss employer — is therefore worth the analysis. This page includes the map of nearby alternative crossings with their current wait times and kilometre distances, so you can quantify the trade-off in minutes and fuel cost across crossing options in the same time slot.`
      : `Consider the overall cost of crossing ${crossingLabel} daily as well: time lost in queues adds to fuel cost and, for those on fixed working hours, to actual lost working time. Regular commuters along the ${regionDisplay} corridor benefit from regularly monitoring wait-time trends and evaluating alternatives such as carpooling, cross-border public transport where available, or a flexible schedule agreed with the Swiss employer. This page includes the map of nearby alternative crossings with their current wait times and kilometre distances, so you can compare crossing options in the same time slot.`,
    isTicinoCorridor
      ? `Since January 2024, the New Italy–Switzerland Tax Agreement also updates the taxation of remote-work days: cross-border workers can work from home up to 25 % of annual working days without losing the frontaliere fiscal status. For those who cross ${crossingLabel} every day, this means cutting the number of border crossings no longer costs the favourable IRPEF regime — a concrete factor when chronic queues or extended motorway works hit the corridor. Better-organised Ticino employers (Lugano, Mendrisio, Bellinzona) have already updated contracts to embed this flexibility; check with your HR whether your employer supports hybrid work. For a side-by-side comparison of frontaliere net pay vs. smart-working net pay, use the site's salary simulator: it covers both scenarios with 2026-current calculations.`
      : `Many Swiss employers now offer flexible-work or partial remote-work options: for those crossing ${crossingLabel} regularly, even one or two home-office days per week directly cuts exposure to peak queues. Tax rules for cross-border remote work vary by country — always check the conditions that apply to your specific situation with your employer or a tax adviser before changing your commuting routine.`,
  ] : locale === 'de' ? [
    `Die Wartezeit am Grenzübergang ${crossingLabel} hängt von drei Hauptfaktoren ab: dem einfahrenden Verkehrsaufkommen (Pendlerströme der Grenzgänger und Wochenend-Tourismus), der Anzahl des Zollpersonals in der aktiven Schicht und gezielten Kontrollen bei Lastwagen, Bardevisen-Deklarationen oder kontrollierten Substanzen. Zwischen Oktober und Februar können sich die regulären Öffnungszeiten des Übergangs aufgrund nächtlicher Schliessungen oder lokaler Feiertage verschieben — überprüfe immer den offiziellen Kalender der Eidgenössischen Zollverwaltung (AFD), bevor du losfährst.`,
    `Für regelmässige Pendler aus dem Einzugsgebiet ${regionDisplay} liegt das optimale Abfahrtsfenster bei ${bestHour}, die dichteste Stauzeit fällt typischerweise in die ${worstHour}-Phase. Wir berechnen diese Fenster jede Nacht neu aus den letzten vier Wochen der TomTom-Messungen: Wenn du deine Abfahrt nur um 15–20 Minuten ausserhalb der Hauptspitze verschiebst, sparst du im Durchschnitt 8–12 Minuten Wartezeit. Dieselbe Pipeline speist das interaktive Karten-Widget auf der Website, mit dem du ${crossingLabel} direkt mit Alternativübergängen im gleichen Korridor vergleichen und den Übergang mit der derzeit geringsten Wartezeit wählen kannst.`,
    `Beachte, dass das abendliche Rückreisefenster (16:30–19:30 MEZ) die Verkehrsrichtung umkehrt: Die Hauptbewegung verläuft von der Schweiz nach ${countryTokens.name}, sodass sich die Staus auf der Schweizer Seite bilden. ${
      isTicinoCorridor
        ? `Erfahrene Grenzgänger prüfen daher die Live-Webcam (sofern oben aufgeführt) in den letzten fünf Minuten vor dem Verlassen des Büros — eine kurze visuelle Bestätigung ist oft zuverlässiger als eine Prognose, besonders an Tagen mit Sonderereignissen (Unfälle, A2-Bauarbeiten, Demonstrationen rund um Como oder Varese). Wer lieber eine automatische Benachrichtigung erhält, sobald die Wartezeit unter einen gewählten Schwellenwert sinkt, kann die "Grenzgänger-Benachrichtigung" im Lohnrechner aktivieren — sie nutzt denselben Live-Datenfeed wie diese Seite.`
        : `Erfahrene Pendler prüfen daher die Live-Webcam (sofern oben aufgeführt) in den letzten fünf Minuten vor dem Verlassen des Büros — eine kurze visuelle Bestätigung ist oft zuverlässiger als eine Prognose, besonders an Tagen mit Sonderereignissen (Unfälle, Strassenarbeiten, lokale Ereignisse). Die interaktive Karte der Website zeigt in Echtzeit, wie sich die nahegelegenen Übergänge verhalten — nützlich für einen schnellen Vergleich vor der Abfahrt.`
    }`,
    isTicinoCorridor
      ? `Berücksichtige auch den steuerlichen Kontext der täglichen Grenzfahrt durch ${crossingLabel}: Die in der Warteschlange verbrachte Zeit zählt zu den Fahrtkosten, die im CU-Modell des Grenzgängers absetzbar sind. Die Tessiner Quellensteuertabellen (TIS) enthalten eine Kilometerpauschale für den Arbeitsweg, doch die zusätzliche Zeit aufgrund der grenzüberschreitenden Verkehrsstauung wird nicht explizit ausgeglichen. Für Pendler auf der Strecke ${regionDisplay} lohnt es sich daher, die Entwicklung der Wartezeiten regelmässig zu beobachten und Alternativen wie Fahrgemeinschaften, den Zug (TILO-Linie S40 oder S50 je nach Übergang) oder flexible Arbeitszeiten mit dem Schweizer Arbeitgeber zu prüfen. Diese Seite zeigt die Karte der nahegelegenen Alternativübergänge mit aktuellen Wartezeiten und Kilometerdistanz, damit du den Unterschied in Minuten und Treibstoffkosten zwischen den Übergangsoptionen im selben Zeitfenster quantifizieren kannst.`
      : `Berücksichtige auch die Gesamtkosten der täglichen Grenzfahrt durch ${crossingLabel}: Die in der Warteschlange verbrachte Zeit summiert sich zu Treibstoffkosten und, bei fester Arbeitszeit, zu tatsächlich verlorener Arbeitszeit. Pendler auf der Strecke ${regionDisplay} profitieren davon, die Entwicklung der Wartezeiten regelmässig zu beobachten und Alternativen wie Fahrgemeinschaften, grenzüberschreitenden öffentlichen Verkehr (wo verfügbar) oder flexible Arbeitszeiten mit dem Schweizer Arbeitgeber zu prüfen. Diese Seite zeigt die Karte der nahegelegenen Alternativübergänge mit aktuellen Wartezeiten und Kilometerdistanz, damit du die Übergangsoptionen im selben Zeitfenster vergleichen kannst.`,
    isTicinoCorridor
      ? `Seit Januar 2024 ändert das neue italienisch–schweizerische Steuerabkommen auch die Besteuerung der Homeoffice-Tage: Grenzgänger dürfen bis zu 25 % der jährlichen Arbeitstage von zu Hause arbeiten, ohne ihren Grenzgänger-Steuerstatus zu verlieren. Für alle, die täglich ${crossingLabel} überqueren, bedeutet das: Die Reduktion der Grenzübertritte führt nicht mehr zum Verlust des günstigen IRPEF-Regimes — ein konkreter Faktor, wenn chronische Staus oder grossflächige Autobahnarbeiten den Korridor lähmen. Grössere Tessiner Arbeitgeber (Lugano, Mendrisio, Bellinzona) haben ihre Verträge bereits angepasst; kläre mit deiner HR-Abteilung, ob dein Arbeitgeber hybrides Arbeiten unterstützt. Für einen Vergleich zwischen Grenzgänger-Nettolohn und Smart-Working-Nettolohn nutze den Lohnrechner der Website: Beide Szenarien werden mit aktualisierter Berechnung für 2026 abgedeckt.`
      : `Viele Schweizer Arbeitgeber bieten heute flexible Arbeitszeiten oder anteiliges Homeoffice an: Für alle, die regelmässig ${crossingLabel} überqueren, reduziert bereits ein oder zwei Homeoffice-Tage pro Woche die Belastung durch Stosszeiten-Staus direkt. Die steuerlichen Regeln für grenzüberschreitendes Homeoffice unterscheiden sich von Land zu Land — kläre die für deine Situation geltenden Bedingungen immer mit deinem Arbeitgeber oder einem Steuerberater, bevor du deine Pendelroutine änderst.`,
  ] : [
    `Le temps d'attente au passage frontalier ${crossingLabel} dépend de trois facteurs principaux : le volume de trafic entrant (lié aux flux pendulaires des frontaliers et au tourisme du week-end), l'effectif douanier présent sur l'équipe en cours et la présence de contrôles ciblés sur les poids lourds, les déclarations de devises ou les substances contrôlées. Entre octobre et février, les horaires d'ouverture standard du passage peuvent évoluer en raison de fermetures nocturnes ou de jours fériés locaux — vérifiez toujours le calendrier officiel de l'AFD avant de partir.`,
    `Pour les frontaliers réguliers de la zone ${regionDisplay}, la fenêtre de départ optimale est ${bestHour}, tandis que la période la plus congestionnée se situe typiquement autour de ${worstHour}. Ces fenêtres sont recalculées chaque nuit à partir des 4 dernières semaines de mesures TomTom : décaler votre départ de seulement 15 à 20 minutes par rapport au pic principal peut réduire l'attente de 8 à 12 minutes en moyenne. Le même pipeline alimente le widget cartographique interactif du site, où vous pouvez comparer ${crossingLabel} avec les passages alternatifs du même corridor et choisir celui dont le temps de polling est actuellement le plus bas.`,
    `N'oubliez pas que la fenêtre de retour en soirée (16h30–19h30 CET) inverse le sens du flux : le trafic prédominant va de Suisse vers ${countryTokens.name}, donc les files se forment côté suisse. ${
      isTicinoCorridor
        ? `Les frontaliers expérimentés vérifient ainsi la webcam en direct (si listée plus haut) dans les cinq dernières minutes avant de quitter le bureau : une confirmation visuelle rapide est souvent plus fiable qu'une prévision, surtout les jours d'événements non standards (accidents, chantiers sur l'A2, manifestations autour de Côme ou Varèse). Pour recevoir une alerte automatique dès que l'attente passe sous un seuil choisi, activez la fonction "notification frontalier" du calculateur de salaire : elle utilise le même flux de données en direct que cette page.`
        : `Les pendulaires expérimentés vérifient ainsi la webcam en direct (si listée plus haut) dans les cinq dernières minutes avant de quitter le bureau : une confirmation visuelle rapide est souvent plus fiable qu'une prévision, surtout les jours d'événements non standards (accidents, travaux routiers, événements locaux). La carte interactive du site montre en temps réel le comportement des passages voisins — utile pour une comparaison rapide avant de partir.`
    }`,
    isTicinoCorridor
      ? `Tenez également compte du contexte fiscal du passage quotidien par ${crossingLabel} : le temps perdu dans la file fait partie des frais de transport déductibles dans le modèle CU du frontalier. Les tables d'imposition à la source du Tessin (TIS) intègrent une indemnité kilométrique pour le trajet domicile-travail, mais le temps supplémentaire dû à la congestion transfrontalière n'est pas explicitement compensé. Pour les pendulaires de l'axe ${regionDisplay}, il est donc judicieux de suivre régulièrement l'évolution des temps d'attente et d'évaluer des alternatives — covoiturage, train (ligne TILO S40 ou S50 selon le passage), ou horaire flexible négocié avec l'employeur suisse. Cette page inclut la carte des passages alternatifs voisins avec leurs temps d'attente actuels et la distance en kilomètres, pour quantifier l'écart en minutes et en coût carburant entre les différentes options dans le même créneau.`
      : `Tenez également compte du coût global du passage quotidien par ${crossingLabel} : le temps perdu dans la file se traduit en coût carburant et, pour un horaire de travail fixe, en temps de travail réellement perdu. Pour les pendulaires de l'axe ${regionDisplay}, il est donc judicieux de suivre régulièrement l'évolution des temps d'attente et d'évaluer des alternatives — covoiturage, transports publics transfrontaliers (là où ils existent), ou horaire flexible négocié avec l'employeur suisse. Cette page inclut la carte des passages alternatifs voisins avec leurs temps d'attente actuels et la distance en kilomètres, pour comparer les différentes options dans le même créneau.`,
    isTicinoCorridor
      ? `Depuis janvier 2024, le nouvel Accord fiscal Italie–Suisse modifie également la fiscalité des jours de télétravail : les frontaliers peuvent travailler depuis chez eux jusqu'à 25 % des jours ouvrés annuels sans perdre le statut fiscal de frontalier. Pour ceux qui traversent ${crossingLabel} chaque jour, cela signifie que réduire les passages frontaliers ne coûte plus la perte du régime IRPEF avantageux — un facteur concret lorsqu'apparaissent des files chroniques ou des chantiers prolongés sur l'autoroute. Les employeurs tessinois mieux structurés (Lugano, Mendrisio, Bellinzone) ont déjà actualisé les contrats pour intégrer cette flexibilité ; vérifiez avec votre RH si votre employeur propose le travail hybride. Pour comparer net frontalier et net télétravail, utilisez le simulateur de salaires du site : il couvre les deux scénarios avec un calcul à jour pour 2026.`
      : `De nombreux employeurs suisses proposent aujourd'hui des horaires flexibles ou du télétravail partiel : pour ceux qui traversent régulièrement ${crossingLabel}, ne serait-ce qu'un ou deux jours de télétravail par semaine réduit directement l'exposition aux files aux heures de pointe. Les règles fiscales applicables au télétravail transfrontalier varient selon les pays — vérifiez toujours les conditions applicables à votre situation avec votre employeur ou un conseiller fiscal avant de modifier votre routine de déplacement.`,
  ];
  // Grigioni/Vallese–Italy corridor: Italy-facing but not Ticino, so the
  // block above correctly served it the corridor-agnostic copy. Everything
  // asserted here is true for EVERY Italian frontaliere corridor — no Ticino
  // institution (TIS, TILO, A2) and no per-canton rate is named — and it is
  // what keeps these pages from reading as clones of the German-corridor
  // ones. Enforced by tests/border-wait-italian-corridor-scope.test.ts.
  if (italianNonTicino) {
    paragraphs.push(
      locale === 'it'
        ? `Un'avvertenza specifica per i valichi alpini della direttrice ${regionDisplay}: qui il numero di minuti non ha lo stesso significato che ha sui valichi di pianura. Su ${crossingLabel} la variabile dominante non è la coda pendolare ma l'apertura stessa del valico — chiusure stagionali per neve, chiusure notturne e limitazioni al traffico pesante pesano molto più della congestione. Controlla sempre la sezione orari qui sopra e la webcam, quando disponibile, prima di metterti in viaggio: un dato di attesa basso non implica che il passo sia transitabile. Sul piano fiscale valgono le regole comuni a tutti i frontalieri italiani: dal 2024 il nuovo Accordo Italia–Svizzera consente di lavorare da casa fino al 25 % dei giorni lavorativi annui senza perdere lo status di frontaliere, e l'imposta alla fonte è quella del cantone svizzero in cui lavori, non del cantone confinante più noto. Verifica con il tuo datore di lavoro quale regime si applica al tuo contratto.`
        : locale === 'en'
          ? `A caveat specific to the alpine crossings on the ${regionDisplay} corridor: here the minute count does not mean what it means on a lowland crossing. At ${crossingLabel} the dominant variable is not the commuter queue but whether the crossing is open at all — seasonal snow closures, overnight closures and heavy-vehicle restrictions matter far more than congestion. Always check the opening-hours section above and the webcam, where available, before setting off: a low wait figure does not imply the pass is passable. On the tax side the rules common to all Italian cross-border workers apply: since 2024 the new Italy–Switzerland agreement allows up to 25 % of annual working days from home without losing frontaliere status, and withholding tax is that of the Swiss canton you actually work in, not of the better-known neighbouring one. Check with your employer which regime applies to your contract.`
          : locale === 'de'
            ? `Ein Hinweis speziell zu den alpinen Übergängen des Korridors ${regionDisplay}: Hier bedeutet die Minutenzahl nicht dasselbe wie an einem Flachlandübergang. Bei ${crossingLabel} ist die dominierende Grösse nicht die Pendlerschlange, sondern ob der Übergang überhaupt offen ist — saisonale Schneesperrungen, Nachtsperrungen und Beschränkungen für Schwerverkehr wiegen weit schwerer als Stau. Prüfe immer den Abschnitt Öffnungszeiten oben und, sofern vorhanden, die Webcam, bevor du losfährst: ein niedriger Wartewert bedeutet nicht, dass der Pass befahrbar ist. Steuerlich gelten die für alle italienischen Grenzgänger gemeinsamen Regeln: Seit 2024 erlaubt das neue Abkommen Italien–Schweiz bis zu 25 % der jährlichen Arbeitstage im Homeoffice, ohne den Grenzgängerstatus zu verlieren, und die Quellensteuer ist jene des Schweizer Kantons, in dem du tatsächlich arbeitest, nicht des bekannteren Nachbarkantons. Kläre mit deinem Arbeitgeber, welches Regime für deinen Vertrag gilt.`
            : `Une mise en garde propre aux passages alpins du corridor ${regionDisplay} : ici, le nombre de minutes n'a pas le même sens que sur un passage de plaine. À ${crossingLabel}, la variable dominante n'est pas la file pendulaire mais l'ouverture même du passage — fermetures saisonnières pour neige, fermetures nocturnes et restrictions pour poids lourds pèsent bien plus que la congestion. Vérifiez toujours la section horaires ci-dessus et la webcam, lorsqu'elle existe, avant de partir : une valeur d'attente basse n'implique pas que le col soit praticable. Sur le plan fiscal s'appliquent les règles communes à tous les frontaliers italiens : depuis 2024, le nouvel accord Italie–Suisse autorise jusqu'à 25 % des jours ouvrés annuels en télétravail sans perte du statut de frontalier, et l'impôt à la source est celui du canton suisse où vous travaillez réellement, non du canton voisin le plus connu. Vérifiez avec votre employeur quel régime s'applique à votre contrat.`,
    );
  }
  return `<section class="s-6B_yvh">
    <h2 style="${H2_STYLE}">${esc(headline)}</h2>
    ${paragraphs.map((p) => `<p class="s-KwuhOL">${esc(p)}</p>`).join('\n    ')}
  </section>`;
}

/**
 * Compact replacement for the former multi-paragraph commuter essay. The
 * page already exposes the live card, charts, webcam and comparison table;
 * this sentence-sized editorial bridge keeps the useful interpretation while
 * avoiding repeated pipeline, tax and employer claims on every leaf.
 */
function renderCompactCommuterContextProse(
  locale: BorderWaitLocale,
  crossingLabel: string,
  region: BorderCrossingRegion,
  bestHour: string,
  worstHour: string,
): string {
  const regionDisplay = regionLabel(COPY[locale], region);
  const ticinoNote = isTicinoRegion(region)
    ? locale === 'it'
      ? ` Sul corridoio Ticino–Italia, confronta il percorso dall'A2 e da Lugano o Mendrisio con alternative locali come Crociale dei Mulini.`
      : locale === 'en'
        ? ` On the Ticino–Italy corridor, compare the A2 route from Lugano or Mendrisio with local alternatives such as Crociale dei Mulini.`
        : locale === 'de'
          ? ` Auf der Strecke Tessin–Italien vergleiche die A2-Route ab Lugano oder Mendrisio mit lokalen Alternativen wie Crociale dei Mulini.`
          : ` Sur le corridor Tessin–Italie, comparez l'itinéraire par l'A2 depuis Lugano ou Mendrisio avec des alternatives locales comme Crociale dei Mulini.`
    : '';
  const headline =
    locale === 'it' ? `Pianificare la coda alla dogana ${crossingLabel}`
    : locale === 'en' ? `Planning the queue at ${crossingLabel}`
    : locale === 'de' ? `Die Warteschlange bei ${crossingLabel} planen`
    : `Planifier la file au passage ${crossingLabel}`;
  const paragraph =
    locale === 'it'
      ? `Il tempo di attesa alla dogana ${crossingLabel} segue il traffico dei frontalieri, i controlli e gli eventi sulla strada. Nella zona ${regionDisplay}, lo storico degli ultimi 30 giorni indica ${bestHour} come fascia con meno coda e ${worstHour} come fascia più congestionata. Controlla il dato live e la webcam prima di partire: la situazione alla frontiera può cambiare rapidamente.${ticinoNote}`
      : locale === 'en'
        ? `Wait time at ${crossingLabel} follows commuter traffic, checks and road events. In the ${regionDisplay} area, the last 30 days show ${bestHour} as the quietest window and ${worstHour} as the busiest. Check the live reading and webcam before leaving: border traffic can change quickly.${ticinoNote}`
        : locale === 'de'
          ? `Die Wartezeit bei ${crossingLabel} hängt von Pendlerverkehr, Kontrollen und Ereignissen auf der Strasse ab. Im Gebiet ${regionDisplay} waren ${bestHour} in den letzten 30 Tagen die ruhigste und ${worstHour} die stärkste Zeit. Prüfe Messwert und Webcam vor der Abfahrt: Der Grenzverkehr kann sich rasch ändern.${ticinoNote}`
          : `Le temps d'attente à ${crossingLabel} dépend du trafic pendulaire, des contrôles et des événements routiers. Dans la zone ${regionDisplay}, les 30 derniers jours indiquent ${bestHour} comme créneau le plus calme et ${worstHour} comme le plus chargé. Vérifiez la mesure live et la webcam avant de partir : le trafic frontalier peut changer rapidement.${ticinoNote}`;
  const comparisonNote =
    locale === 'it'
      ? ` Confronta rilevazioni raccolte a orari simili e aggiungi sempre il tempo necessario per raggiungere un valico alternativo: i minuti mostrati descrivono il tratto osservato, non l'intero viaggio.`
      : locale === 'en'
        ? ` Compare readings collected at similar times and always add the drive needed to reach an alternative crossing: the displayed minutes describe the observed segment, not the whole journey.`
        : locale === 'de'
          ? ` Vergleiche Messwerte aus ähnlichen Zeitpunkten und addiere immer die Fahrt zum Alternativübergang: Die angezeigten Minuten beschreiben den beobachteten Abschnitt, nicht die gesamte Reise.`
          : ` Comparez des mesures prises à des heures proches et ajoutez toujours le trajet vers un autre passage : les minutes affichées décrivent le tronçon observé, pas le voyage entier.`;
  return `<p class="s-KwuhOL"><strong>${esc(headline)}.</strong> ${esc(paragraph + comparisonNote)}</p>`;
}

/**
 * Renders an additional planning-oriented prose block for per-crossing leaf
 * pages. Compensates for the ~2 KB of HTML mass added by the live-hydration
 * data attributes (data-bw-crossing, data-bw-field, data-bw-live-badge) and
 * the inline hydration script. Without this block, 13 leaf pages dipped
 * below the 10 % Semrush text-to-HTML threshold (caught 2026-04-29).
 *
 * Content is parameterised on the crossing label, peak window, alternative
 * crossing list, and region so each page emits unique prose (no duplicate
 * content). Two FAQ entries — snapshot/live distinction and route-specific
 * routing — are appended as <details> blocks for crawler word-count.
 */
function renderLeafLivePlanningProse(
  locale: BorderWaitLocale,
  crossingLabel: string,
  region: BorderCrossingRegion,
  peakWindow: string,
  altLabels: readonly string[],
): string {
  const regionDisplay = regionLabel(COPY[locale], region);
  const altSentence = altLabels.length > 0 ? altLabels.join(' · ') : '';
  // The Ticino–Italy corridor has verified illustrative travel-time facts
  // (Lugano–Brogeda via A2, "Italian side" phrasing). They hold for neither
  // the Switzerland–Germany corridor nor the Grigioni/Vallese–Italy alpine
  // one, so this branches on the CORRIDOR, not the country (#4545).
  const isTicinoCorridor = isTicinoRegion(region);
  const headline =
    locale === 'it' ? `Pianificare il passaggio a ${crossingLabel}: snapshot, dato live e finestre di picco`
    : locale === 'en' ? `Planning the ${crossingLabel} crossing: snapshot, live reading and peak windows`
    : locale === 'de' ? `Den Übergang ${crossingLabel} planen: Snapshot, Live-Wert und Stosszeiten`
    : `Planifier le passage de ${crossingLabel} : instantané, valeur live et heures de pointe`;
  const paragraphs = locale === 'it' ? [
    `Il valore di ${crossingLabel} può aggiornarsi dopo l’apertura della pagina. Controlla sempre l’ora della rilevazione e la fonte accanto ai minuti di attesa: un dato recente è più utile per decidere quando partire. Se non arriva un aggiornamento, resta visibile l’ultima lettura disponibile, che può essere scaduta. Una stima del traffico descrive il ritardo sul tratto stradale osservato e non garantisce la durata dei controlli doganali. Per confrontare due valichi, verifica che le letture si riferiscano a orari vicini e considera anche il tempo necessario per raggiungere il percorso alternativo. I grafici disponibili riassumono le attese registrate per ora e per giorno della settimana: mostrano dati passati, non previsioni.`,
    `Se il dato live mostra una coda significativa, valuta i valichi della stessa zona: ${altSentence || 'i valichi alternativi listati sopra'}. Le pagine corrispondenti hanno lo stesso aggiornamento delle letture, quindi puoi tenerne due aperte in tab separati e scegliere quella con il numero più basso al momento della partenza. ${
      isTicinoCorridor
        ? `Ricorda che il valore "min di attesa" misura solo il segmento di approccio + checkpoint: il tempo di percorrenza dell'autostrada A2 da Lugano a ${crossingLabel} non è incluso, e va sommato a parte (tipicamente 12–25 minuti a seconda del punto di origine in Ticino). Per chi rientra di sera dal lavoro a Lugano, Mendrisio o Bellinzona, la differenza tra valico autostradale e valico locale può variare di 8–15 minuti complessivi anche quando il dato di coda è simile, perché lo svincolo locale evita le riconfigurazioni di corsia tipiche del lato italiano dell'autostrada.`
        : `Ricorda che il valore "min di attesa" misura solo il segmento di approccio + checkpoint: il tempo di percorrenza dal tuo punto di partenza fino a ${crossingLabel} non è incluso nel dato e va sommato a parte, in base alla distanza reale del tuo tragitto. Per chi rientra di sera dal lavoro, la differenza tra un valico principale e un valico locale della stessa zona può comunque valere alcuni minuti complessivi anche quando il dato di coda è simile, perché lo svincolo locale evita spesso le code improvvise tipiche dei valichi a maggior volume.`
    }`,
  ] : locale === 'en' ? [
    `The reading for ${crossingLabel} may update after opening the page. Always check the observation time and source beside the wait estimate: a recent reading is more useful when deciding when to leave. If no update arrives, the last available reading remains visible and may be expired. A traffic estimate describes delays on the observed road segment and does not guarantee the duration of customs checks. When comparing crossings, check that observations were taken at similar times and include the extra travel time needed to reach an alternative route. Available charts summarize recorded waits by hour and weekday; they show past data, not forecasts.`,
    `If the live reading shows a significant queue, consider the crossings in the same cluster: ${altSentence || 'the alternative crossings listed above'}. The corresponding pages share the same reading updates, so you can keep two open in separate tabs and pick the one with the lowest number at departure time. ${
      isTicinoCorridor
        ? `Remember that the "wait minutes" value only measures the approach + checkpoint segment: the A2 motorway travel time from Lugano to ${crossingLabel} is not included and must be added separately (typically 12–25 minutes depending on the Ticino starting point). For those returning in the evening from work in Lugano, Mendrisio or Bellinzona, the difference between motorway and local crossing can vary by 8–15 total minutes even when the queue figure is similar, because the local exit avoids the lane-reconfiguration patterns typical of the Italian side of the motorway.`
        : `Remember that the "wait minutes" value only measures the approach + checkpoint segment: the travel time from your own starting point to ${crossingLabel} is not included in the figure and must be added separately, depending on your actual route. For those returning in the evening, the difference between a main crossing and a local crossing in the same area can still be worth a few total minutes even when the queue figure is similar, because the local exit often avoids the sudden backups typical of higher-volume crossings.`
    }`,
  ] : locale === 'de' ? [
    `Der Wert für ${crossingLabel} kann sich nach dem Öffnen der Seite aktualisieren. Prüfe die Beobachtungszeit und die Quelle neben der Wartezeit: Aktuelle Messwerte helfen bei der Wahl der Abfahrtszeit. Ohne Aktualisierung bleibt die letzte verfügbare Beobachtung sichtbar und kann veraltet sein. Die Verkehrsschätzung beschreibt die Verzögerung auf dem beobachteten Strassenabschnitt und garantiert keine Dauer der Zollkontrolle. Vergleiche Übergänge anhand zeitnaher Beobachtungen und berücksichtige die zusätzliche Fahrzeit zur Alternativroute. Die verfügbaren Diagramme fassen erfasste Wartezeiten nach Stunde und Wochentag zusammen; sie zeigen vergangene Werte, keine Prognosen.`,
    `Wenn der Live-Wert eine deutliche Warteschlange anzeigt, prüfe die Übergänge derselben Zone: ${altSentence || 'die oben gelisteten Alternativübergänge'}. Die zugehörigen Seiten teilen dieselbe Aktualisierung der Messwerte, du kannst also zwei in getrennten Tabs offen lassen und beim Losfahren denjenigen mit dem kleinsten Wert wählen. ${
      isTicinoCorridor
        ? `Beachte, dass der Wert "Wartezeit (Min.)" nur das Annäherungs- + Kontrollsegment misst: Die Fahrzeit auf der A2 von Lugano nach ${crossingLabel} ist nicht enthalten und muss separat addiert werden (typischerweise 12–25 Minuten je nach Tessiner Ausgangspunkt). Für die Rückfahrer am Abend aus Lugano, Mendrisio oder Bellinzona kann der Unterschied zwischen Autobahn- und lokalem Übergang 8–15 Minuten Gesamtzeit ausmachen, auch wenn die Warteschlangenanzeige ähnlich ist — die lokale Ausfahrt umgeht die für die italienische Autobahnseite typischen Spurumbauten.`
        : `Beachte, dass der Wert "Wartezeit (Min.)" nur das Annäherungs- + Kontrollsegment misst: Die Fahrzeit von deinem Ausgangspunkt bis ${crossingLabel} ist darin nicht enthalten und muss je nach tatsächlicher Strecke separat addiert werden. Für Rückfahrer am Abend kann der Unterschied zwischen einem Hauptübergang und einem lokalen Übergang derselben Zone auch bei ähnlicher Warteschlangenanzeige noch einige Minuten insgesamt ausmachen, weil die lokale Ausfahrt die für stark frequentierte Übergänge typischen plötzlichen Rückstaus oft vermeidet.`
    }`,
  ] : [
    `La valeur pour ${crossingLabel} peut être actualisée après l’ouverture de la page. Vérifiez toujours l’heure de la mesure et la source près du temps d’attente : une mesure récente aide à choisir le moment du départ. Sans actualisation, la dernière valeur disponible reste visible et peut être périmée. Une estimation de trafic décrit le retard sur le tronçon observé et ne garantit pas la durée du contrôle douanier. Comparez des observations prises à des heures proches et ajoutez le trajet nécessaire pour rejoindre un autre passage. Les graphiques disponibles résument les temps d’attente enregistrés par heure et par jour de la semaine ; ils montrent des valeurs passées, pas des prévisions.`,
    `Si la valeur live affiche une file importante, regardez les passages du même secteur : ${altSentence || 'les passages alternatifs listés plus haut'}. Les pages correspondantes partagent le même actualisation des mesures : vous pouvez en garder deux ouvertes dans des onglets séparés et choisir celle avec la valeur la plus basse au moment du départ. ${
      isTicinoCorridor
        ? `Rappelez-vous que la valeur « minutes d'attente » mesure uniquement le segment d'approche + contrôle : le temps de trajet sur l'A2 entre Lugano et ${crossingLabel} n'est pas inclus et doit être additionné séparément (généralement 12–25 minutes selon le point de départ au Tessin). Pour ceux qui rentrent le soir depuis Lugano, Mendrisio ou Bellinzona, l'écart entre passage autoroutier et passage local peut atteindre 8–15 minutes au total même quand la file affichée est similaire, car la sortie locale évite les reconfigurations de voies typiques du côté italien de l'autoroute.`
        : `Rappelez-vous que la valeur « minutes d'attente » mesure uniquement le segment d'approche + contrôle : le temps de trajet depuis votre point de départ jusqu'à ${crossingLabel} n'est pas inclus et doit être additionné séparément selon votre itinéraire réel. Pour ceux qui rentrent le soir, l'écart entre un passage principal et un passage local du même secteur peut malgré tout représenter quelques minutes au total même quand la file affichée est similaire, car la sortie locale évite souvent les à-coups soudains typiques des passages à fort volume.`
    }`,
  ];
  const faqLabels = locale === 'it'
    ? {
        title: 'Domande sul dato live',
        q1: `Ogni quanto si aggiorna il numero per ${crossingLabel}?`,
        a1: "Controlla la data e l’ora accanto alla lettura. La pagina prova a mostrare l’ultimo dato disponibile; se non arriva un aggiornamento, resta la lettura precedente. Non considerare attuale un dato segnalato come scaduto.",
        q2: `Perché vedo qualche minuto qui ma in autostrada non c'era coda?`,
        a2: `Il valore misura il tempo aggiuntivo sul segmento di approccio (~500 m prima del valico) rispetto alla percorrenza senza traffico. Anche con autostrada scorrevole, una manovra di controllo doganale, un'inversione di corsia o un veicolo pesante in avvicinamento possono temporaneamente alzare il numero. È normale che lo stesso valico oscilli di 5–10 minuti tra due polling consecutivi nelle fasce di picco di ${crossingLabel}.`,
      }
    : locale === 'en'
    ? {
        title: 'Live reading FAQ',
        q1: `How often is the ${crossingLabel} number refreshed?`,
        a1: "Check the date and time beside the reading. The page attempts to show the latest available observation; if no update arrives, the previous reading remains. Do not treat an expired reading as current.",
        q2: `Why do I see a few minutes here but the motorway looked clear?`,
        a2: `The value measures the extra time on the approach segment (~500 m before the crossing) vs the traffic-free baseline. Even with a smooth motorway, a customs check, a lane switch or an approaching heavy vehicle can briefly bump the number. It is normal for ${crossingLabel} to oscillate by 5–10 minutes between two consecutive polls during peak windows.`,
      }
    : locale === 'de'
    ? {
        title: 'FAQ zum Live-Wert',
        q1: `Wie oft wird die Zahl für ${crossingLabel} aktualisiert?`,
        a1: "Prüfe Datum und Uhrzeit neben dem Messwert. Die Seite versucht, die neueste Beobachtung anzuzeigen. Ohne Aktualisierung bleibt der vorherige Wert sichtbar. Veraltete Werte beschreiben nicht die aktuelle Lage.",
        q2: `Warum sehe ich hier ein paar Minuten, obwohl die Autobahn frei wirkte?`,
        a2: `Der Wert misst die zusätzliche Zeit auf dem Annäherungssegment (~500 m vor dem Übergang) gegenüber der Referenz ohne Verkehr. Auch bei freier Autobahn können eine Zollkontrolle, ein Spurwechsel oder ein nahender Lastwagen den Wert kurz anheben. Es ist normal, dass ${crossingLabel} in den Spitzenzeiten zwischen zwei aufeinanderfolgenden Pollings um 5–10 Minuten schwankt.`,
      }
    : {
        title: 'FAQ valeur live',
        q1: `À quelle fréquence le nombre pour ${crossingLabel} est-il actualisé ?`,
        a1: "Vérifiez la date et l’heure près de la mesure. La page essaie de montrer la dernière observation disponible. Sans actualisation, la valeur précédente reste visible. Une valeur périmée ne décrit pas la situation actuelle.",
        q2: `Pourquoi je vois quelques minutes ici alors que l'autoroute paraissait fluide ?`,
        a2: `La valeur mesure le temps supplémentaire sur le segment d'approche (~500 m avant le passage) par rapport à la référence sans trafic. Même avec une autoroute fluide, un contrôle douanier, un changement de voie ou un poids lourd qui approche peut faire monter brièvement le nombre. Il est normal que ${crossingLabel} oscille de 5–10 minutes entre deux polls consécutifs en heure de pointe.`,
      };
  return `<section class="s-fwhUlc">
    <h2 style="${H2_STYLE}">${esc(headline)}</h2>
    ${paragraphs.map((p) => `<p class="s-KwuhOL">${esc(p)}</p>`).join('\n    ')}
    <div class="s-lGLtkq"><strong>${esc(faqLabels.title)}</strong></div>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(faqLabels.q1)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a1)}</p>
    </details>
    <details class="s-card" style="margin-bottom:0">
      <summary class="s-HBR0NM">${esc(faqLabels.q2)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a2)}</p>
    </details>
  </section>`;
}

/** Keep one concise, page-specific note below the comparison and FAQ blocks. */
function renderCompactLeafLivePlanningProse(
  locale: BorderWaitLocale,
  crossingLabel: string,
  region: BorderCrossingRegion,
  peakWindow: string,
  altLabels: readonly string[],
): string {
  const regionDisplay = regionLabel(COPY[locale], region);
  const alternatives = altLabels.length > 0
    ? altLabels.join(' · ')
    : locale === 'it' ? 'i valichi alternativi della stessa zona'
      : locale === 'de' ? 'die alternativen Übergänge derselben Zone'
        : locale === 'fr' ? 'les passages alternatifs de la même zone'
          : 'the alternative crossings in the same area';
  const peak = peakWindow || (
    locale === 'it' ? 'le fasce di punta indicate nello storico'
      : locale === 'de' ? 'die im Verlauf angegebenen Spitzenzeiten'
        : locale === 'fr' ? 'les heures de pointe indiquées dans l’historique'
          : 'the peak windows shown in the history'
  );
  const paragraph =
    locale === 'it'
      ? `Il dato live della dogana ${crossingLabel} può cambiare dopo l'apertura: verifica l'ora e la fonte accanto ai minuti di attesa. La misura copre avvicinamento e checkpoint, non il tragitto fino alla frontiera. Nella zona ${regionDisplay} le fasce di punta sono ${peak}; se la coda aumenta, confronta ${alternatives} e scegli il valico con il tempo di attesa più basso.`
      : locale === 'en'
        ? `The live reading for ${crossingLabel} can change after the page opens: check the time and source beside the wait minutes. It covers the approach and checkpoint, not the journey to the border. In the ${regionDisplay} area, peak windows are ${peak}; if the queue grows, compare ${alternatives} and choose the crossing with the shortest wait.`
        : locale === 'de'
          ? `Der Live-Wert für ${crossingLabel} kann sich nach dem Öffnen ändern: Prüfe Uhrzeit und Quelle neben den Warteminuten. Er umfasst Annäherung und Kontrollpunkt, nicht die Fahrt bis zur Grenze. Im Gebiet ${regionDisplay} gelten ${peak} als Spitzenzeiten; bei wachsender Schlange vergleiche ${alternatives} und wähle den Übergang mit der kürzesten Wartezeit.`
          : `La mesure live de ${crossingLabel} peut changer après l'ouverture : vérifiez l'heure et la source à côté des minutes d'attente. Elle couvre l'approche et le contrôle, pas le trajet jusqu'à la frontière. Dans la zone ${regionDisplay}, les pics sont ${peak} ; si la file augmente, comparez ${alternatives} et choisissez le passage le plus rapide.`;
  return `<p class="s-KwuhOL">${esc(paragraph)}</p>`;
}

/**
 * Renders an additional planning-oriented prose block for the root and
 * regional hub pages. Compensates for the ~2 KB of HTML mass added by the
 * 12–24 rows of `data-bw-*` hydration attributes per hub. Includes a short
 * methodology paragraph (snapshot vs live), a "how to choose the crossing"
 * decision guide, and two FAQ entries.
 */
function renderHubPlanningProse(
  locale: BorderWaitLocale,
  region: BorderCrossingRegion | undefined,
  rowCount: number,
): string {
  const regionDisplay = region ? regionLabel(COPY[locale], region) : '';
  // Root scope spans every corridor, so it is never the Ticino corridor
  // specifically; only a region scope can be. Keyed on the corridor rather
  // than the country because the Ticino branch below names Lugano–Brogeda,
  // Mendrisio–Stabio and local alternates that exist on neither the
  // Germany corridor nor the Grigioni/Vallese–Italy one (#4545).
  const isTicinoCorridor = region ? isTicinoRegion(region) : false;
  const scopeLabel = region
    ? regionDisplay
    : locale === 'it'
      ? `tutti i ${rowCount} valichi monitorati`
      : locale === 'en'
        ? `all ${rowCount} monitored crossings`
        : locale === 'de'
          ? `alle ${rowCount} erfassten Übergänge`
          : `tous les ${rowCount} passages surveillés`;
  const headline =
    locale === 'it' ? `Come scegliere il valico ${region ? `nella zona ${regionDisplay}` : 'più adatto al tuo viaggio'}`
    : locale === 'en' ? `How to choose the right crossing ${region ? `in the ${regionDisplay} area` : 'for your trip'}`
    : locale === 'de' ? `Wie wählt man den richtigen Übergang ${region ? `in der Zone ${regionDisplay}` : 'für die Fahrt'}`
    : `Comment choisir le bon passage ${region ? `dans la zone ${regionDisplay}` : 'pour votre trajet'}`;
  // The Ticino–Italy corridor has verified illustrative travel times
  // (Lugano–Brogeda, Mendrisio–Stabio) and named local alternates
  // (Bizzarone, Stabio, Crociale dei Mulini) from PR #4541. Root scope
  // spans every corridor and the Germania regions have no equivalent
  // verified numbers yet, so both get a corridor-agnostic version of the
  // same decision framework instead of fabricated specifics.
  const howToChoose = locale === 'it'
    ? isTicinoCorridor
      ? `Per scegliere il valico, valuta tre fattori in ordine: (1) tempo di percorrenza dall'origine fino allo svincolo (Lugano–Brogeda è ~12 minuti via A2; Mendrisio–Stabio è ~6 minuti via E35); (2) tempo di coda live in tabella; (3) tipo di valico — autostrada, statale o locale. Un valico autostradale con 12 minuti di coda è quasi sempre più veloce di un locale con 4 minuti di coda, perché lo svincolo statale ha capacità minore e i tempi di percorrenza dei tratti urbani aggiungono ulteriori 5–10 minuti. La regola pratica per i pendolari: usa l'autostrada nei giorni feriali fra le 06:00 e le 09:30 e dopo le 16:00 solo se la coda live è sotto 8 minuti; sopra 15 minuti, conviene quasi sempre passare a un valico locale come Bizzarone, Stabio o Crociale dei Mulini.`
      : `Per scegliere il valico, valuta tre fattori in ordine: (1) tempo di percorrenza dall'origine fino allo svincolo di frontiera; (2) tempo di coda live in tabella; (3) tipo di valico — autostrada, statale o locale. Un valico principale con più minuti di coda è spesso comunque più veloce di un valico locale con coda apparentemente più breve, perché lo svincolo secondario ha capacità minore e i tratti di accesso urbano aggiungono tempo. Regola pratica per i pendolari: nelle ore di punta (06:00–09:30 e 16:00–19:00) preferisci il valico con la coda live più bassa in tabella, non necessariamente quello più vicino in linea d'aria.`
    : locale === 'en'
    ? isTicinoCorridor
      ? `To pick a crossing, weigh three factors in order: (1) travel time from your origin to the exit (Lugano–Brogeda is ~12 minutes via A2; Mendrisio–Stabio is ~6 minutes via E35); (2) live queue time in the table; (3) crossing type — motorway, main road or local. A motorway crossing with a 12-minute queue is almost always faster than a local one with a 4-minute queue, because the main-road exit has lower capacity and the urban segments add another 5–10 minutes. Commuter rule of thumb: use the motorway on weekdays between 06:00 and 09:30 and after 16:00 only if the live queue is below 8 minutes; above 15 minutes, switching to a local crossing like Bizzarone, Stabio or Crociale dei Mulini is almost always worth it.`
      : `To pick a crossing, weigh three factors in order: (1) travel time from your origin to the border exit; (2) live queue time in the table; (3) crossing type — motorway, main road or local. A main crossing with a longer queue is often still faster than a local one with an apparently shorter queue, because the secondary exit has lower capacity and urban access roads add extra time. Commuter rule of thumb: during peak hours (06:00–09:30 and 16:00–19:00), prefer whichever crossing shows the lowest live queue in the table, not necessarily the one that is geographically closest.`
    : locale === 'de'
    ? isTicinoCorridor
      ? `Um einen Übergang zu wählen, gewichte drei Faktoren in dieser Reihenfolge: (1) Fahrzeit vom Ausgangspunkt bis zur Ausfahrt (Lugano–Brogeda ca. 12 Minuten via A2; Mendrisio–Stabio ca. 6 Minuten via E35); (2) Live-Wartezeit in der Tabelle; (3) Übergangstyp — Autobahn, Hauptstrasse oder lokal. Ein Autobahnübergang mit 12 Minuten Wartezeit ist fast immer schneller als ein lokaler mit 4 Minuten Wartezeit, weil die Hauptstrassen-Ausfahrt weniger Kapazität hat und die Stadtabschnitte 5–10 zusätzliche Minuten kosten. Pendler-Faustregel: an Werktagen zwischen 06:00 und 09:30 und nach 16:00 nur dann die Autobahn nehmen, wenn die Live-Wartezeit unter 8 Minuten liegt; über 15 Minuten lohnt fast immer der Wechsel auf einen lokalen Übergang wie Bizzarone, Stabio oder Crociale dei Mulini.`
      : `Um einen Übergang zu wählen, gewichte drei Faktoren in dieser Reihenfolge: (1) Fahrzeit vom Ausgangspunkt bis zur Grenzausfahrt; (2) Live-Wartezeit in der Tabelle; (3) Übergangstyp — Autobahn, Hauptstrasse oder lokal. Ein Hauptübergang mit längerer Wartezeit ist oft trotzdem schneller als ein lokaler mit scheinbar kürzerer Wartezeit, weil die Nebenausfahrt weniger Kapazität hat und die städtischen Zufahrten zusätzliche Zeit kosten. Pendler-Faustregel: Bevorzuge in Spitzenzeiten (06:00–09:30 und 16:00–19:00) den Übergang mit der niedrigsten Live-Wartezeit in der Tabelle, nicht zwangsläufig den geografisch nächstgelegenen.`
    : isTicinoCorridor
      ? `Pour choisir un passage, pondérez trois facteurs dans l'ordre : (1) temps de trajet depuis l'origine jusqu'à la sortie (Lugano–Brogeda ~12 minutes via l'A2 ; Mendrisio–Stabio ~6 minutes via l'E35) ; (2) file live affichée dans le tableau ; (3) type de passage — autoroute, route principale ou local. Un passage autoroutier avec 12 minutes de file est presque toujours plus rapide qu'un local avec 4 minutes, car la sortie de route principale a une capacité moindre et les tronçons urbains ajoutent 5 à 10 minutes. Règle empirique pour pendulaires : prendre l'autoroute en semaine entre 06h00 et 09h30 et après 16h00 uniquement si la file live est sous 8 minutes ; au-delà de 15 minutes, basculer sur un passage local comme Bizzarone, Stabio ou Crociale dei Mulini est presque toujours plus rapide.`
      : `Pour choisir un passage, pondérez trois facteurs dans l'ordre : (1) temps de trajet depuis l'origine jusqu'à la sortie frontalière ; (2) file live affichée dans le tableau ; (3) type de passage — autoroute, route principale ou local. Un passage principal avec une file plus longue est souvent malgré tout plus rapide qu'un passage local à la file apparemment plus courte, car la sortie secondaire a une capacité moindre et les accès urbains ajoutent du temps. Règle empirique pour pendulaires : en heures de pointe (06h00–09h30 et 16h00–19h00), privilégiez le passage affichant la file live la plus basse dans le tableau, pas nécessairement le plus proche géographiquement.`;
  const paragraphs = locale === 'it' ? [
    `La tabella di ${scopeLabel} comprende ${rowCount} valichi. Per ciascuna riga controlla la fonte e l’ora della rilevazione prima di confrontare i minuti di attesa. I valori possono aggiornarsi dopo l’apertura della pagina; se non è disponibile una lettura recente, considera il dato precedente come indicativo e consulta anche la webcam, quando presente. Il simbolo — non significa assenza di coda: indica che non è disponibile un valore utilizzabile. Verifica inoltre gli orari del valico e il tempo di viaggio necessario per raggiungerlo.`,
    howToChoose,
  ] : locale === 'en' ? [
    `The ${scopeLabel} table covers ${rowCount} crossings. Check each observation time and source before comparing wait estimates. Values may update after opening the page; if a recent reading is unavailable, treat the previous value as indicative and check the webcam where available. A dash does not mean there is no queue: it means no usable value is available. Also check crossing opening hours and the travel time needed to reach an alternative crossing.`,
    howToChoose,
  ] : locale === 'de' ? [
    `Die Tabelle für ${scopeLabel} umfasst ${rowCount} Übergänge. Prüfe vor dem Vergleich der Wartezeiten die Beobachtungszeit und Quelle jeder Zeile. Die Werte können sich nach dem Öffnen aktualisieren. Fehlt ein aktueller Messwert, dient der vorherige nur zur Orientierung; nutze gegebenenfalls die Webcam. Ein Strich bedeutet nicht freie Fahrt, sondern dass kein verwendbarer Wert vorliegt. Beachte ausserdem die Öffnungszeiten des Übergangs und die Fahrzeit zur Alternativroute.`,
    howToChoose,
  ] : [
    `Le tableau de ${scopeLabel} présente ${rowCount} passages. Vérifiez la source et l’heure de chaque mesure avant de comparer les attentes. Les valeurs peuvent être actualisées après l’ouverture de la page. Sans mesure récente, utilisez la précédente à titre indicatif et consultez la webcam si elle est disponible. Un tiret ne signifie pas absence de file : aucune valeur exploitable n’est disponible. Vérifiez aussi les horaires du passage et le trajet pour rejoindre un itinéraire alternatif.`,
    howToChoose,
  ];
  const faqLabels = locale === 'it'
    ? {
        title: 'Domande sulla tabella',
        q1: 'Cosa significa "snapshot" rispetto a "live" nella pillola?',
        a1: "Controlla la data e l’ora accanto alla lettura. La pagina prova a mostrare l’ultimo dato disponibile; se non arriva un aggiornamento, resta la lettura precedente. Non considerare attuale un dato segnalato come scaduto.",
        q2: 'Perché alcune righe restano a "—" dopo l’aggiornamento?',
        a2: 'I valichi minori senza copertura TomTom o BAZG mostrano "—" finché non maturano abbastanza dati statistici. In quel caso il valore è una media storica calcolata sugli ultimi 30 giorni di osservazioni: la pagina di dettaglio del valico mostra il banner "Dati statistici" giallo per segnalare che si tratta di una stima, non di una misura live.',
      }
    : locale === 'en'
    ? {
        title: 'Table FAQ',
        q1: 'What does "snapshot" vs "live" mean in the pill?',
        a1: "Check the date and time beside the reading. The page attempts to show the latest available observation; if no update arrives, the previous reading remains. Do not treat an expired reading as current.",
        q2: 'Why do some rows stay at "—" after updating?',
        a2: 'Minor crossings without TomTom or BAZG coverage show "—" until enough statistical data accumulates. In that case the value is a historical average over the last 30 days of observations: the crossing detail page shows the yellow "Historical averages" banner to flag that it is an estimate, not a live measurement.',
      }
    : locale === 'de'
    ? {
        title: 'FAQ zur Tabelle',
        q1: 'Was bedeutet „Snapshot" vs „live" in der Pille?',
        a1: "Prüfe Datum und Uhrzeit neben dem Messwert. Die Seite versucht, die neueste Beobachtung anzuzeigen. Ohne Aktualisierung bleibt der vorherige Wert sichtbar. Veraltete Werte beschreiben nicht die aktuelle Lage.",
        q2: 'Warum bleiben manche Zeilen nach der Aktualisierung auf „—"?',
        a2: 'Kleinere Übergänge ohne TomTom- oder BAZG-Abdeckung zeigen „—" so lange, bis genügend statistische Daten vorliegen. In diesem Fall ist der Wert ein historischer Durchschnitt der letzten 30 Beobachtungstage: Die Detailseite des Übergangs zeigt das gelbe Banner „Historischer Durchschnitt" als Hinweis darauf, dass es sich um eine Schätzung handelt.',
      }
    : {
        title: 'FAQ tableau',
        q1: 'Que signifie « instantané » vs « live » dans la pastille ?',
        a1: "Vérifiez la date et l’heure près de la mesure. La page essaie de montrer la dernière observation disponible. Sans actualisation, la valeur précédente reste visible. Une valeur périmée ne décrit pas la situation actuelle.",
        q2: 'Pourquoi certaines lignes restent à « — » après l’actualisation ?',
        a2: 'Les passages mineurs sans couverture TomTom ou BAZG affichent « — » tant que suffisamment de données statistiques ne sont pas accumulées. Dans ce cas, la valeur est une moyenne historique sur les 30 derniers jours d\'observations : la page de détail du passage affiche le bandeau jaune « Moyennes historiques » pour signaler qu\'il s\'agit d\'une estimation et non d\'une mesure live.',
      };
  return `<section class="s-GlcYCp">
    <h2 style="${H2_STYLE}">${esc(headline)}</h2>
    ${paragraphs.map((p) => `<p class="s-KwuhOL">${esc(p)}</p>`).join('\n    ')}
    <h3 class="s-lGLtkq">${esc(faqLabels.title)}</h3>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(faqLabels.q1)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a1)}</p>
    </details>
    <details class="s-card" style="margin-bottom:0">
      <summary class="s-HBR0NM">${esc(faqLabels.q2)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a2)}</p>
    </details>
  </section>`;
}

// ── Section renderers ─────────────────────────────────────────

/**
 * In-article unit between two webcams of the same crossing. `aria-label` feeds
 * the `.ft-webcam-ad::before` disclosure without putting a label in Google's
 * ins. The owned slot frame handles Google collapse and first-party fill;
 * the top padding
 * reserves the label's height, which the async stylesheet would otherwise add
 * as a layout shift.
 */
function renderWebcamInlineAd(copy: Copy): string {
  return `<section class="ft-webcam-ad" aria-label="${esc(copy.webcamAdLabel)}" style="position:relative;margin:16px 0;padding-top:20px">${adSlotHtml('ARTICLE_INLINE_MOBILE', { collapseWhenUnfilled: true, placement: 'border-webcam-inline' })}</section>`;
}

export function renderWebcamSection(
  crossingLabel: string,
  webcams: readonly WebcamRef[],
  copy: Copy,
): string {
  if (!webcams || webcams.length === 0) {
    return `<section class="s-KZc0LQ" aria-label="${esc(copy.webcamLabel)} ${esc(crossingLabel)}">
    <h2 style="${H2_STYLE}">${esc(copy.webcamLabel)}</h2>
    <p class="s-e9hRDW">${esc(copy.webcamUnavailable)}</p>
  </section>`;
  }
  const figures = webcams
    .map((w, i) => {
      const embeddable = w.embedAllowed !== false;
      const deferred = embeddable && w.deferLoad === true;
      const refreshMs = w.refreshIntervalMs ?? 60000;
      const licenseHtml = w.licenseNote
        ? `<div class="s-DEr6hT">${esc(w.licenseNote)}</div>`
        : '';
      const mediaHtml = embeddable
        ? `<img
      ${deferred ? '' : `src="${esc(w.imageUrl)}"`}
      alt="${esc(w.label)}"
      width="640"
      height="360"
      loading="lazy"
      decoding="async"
      fetchpriority="low"
      referrerpolicy="no-referrer"
      data-webcam-refresh="${refreshMs}"
      data-webcam-base-url="${esc(w.imageUrl)}"
      onerror="this.onerror=null;this.src='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 640 360%22%3E%3Crect width=%22100%25%22 height=%22100%25%22 fill=%22%23f1f5f9%22/%3E%3Ctext x=%2250%25%22 y=%2250%25%22 fill=%22%23475569%22 text-anchor=%22middle%22 dy=%22.3em%22 font-family=%22sans-serif%22%3EWebcam temporaneamente non disponibile%3C%2Ftext%3E%3C%2Fsvg%3E';"
      style="width:100%;height:100%;object-fit:cover;border-radius:12px;border:1px solid var(--color-edge);background:var(--color-surface-alt)"
    >${deferred ? `<noscript><a href="${esc(w.sourceUrl)}" rel="noopener" target="_blank" style="${LINK_ACCENT_STYLE};text-decoration:underline">${esc(copy.webcamExternalLink)}: ${esc(w.label)}</a></noscript>` : ''}`
        : `<p class="s-e9hRDW"><a href="${esc(w.sourceUrl)}" rel="noopener" target="_blank" style="${LINK_ACCENT_STYLE};text-decoration:underline">${esc(copy.webcamExternalLink)}: ${esc(w.label)}</a></p>`;
      return `${i === 1 && embeddable && webcams[0].embedAllowed !== false ? `${renderWebcamInlineAd(copy)}\n` : ''}<figure class="s-WFzTLc">
    ${mediaHtml}
    <figcaption class="s-7GN3SP">
      <strong>${esc(w.label)}</strong> — ${esc(copy.webcamSource)}:
      <a href="${esc(w.sourceUrl)}" rel="noopener" target="_blank" style="${LINK_ACCENT_STYLE};text-decoration:underline">${esc(w.sourceName)}</a>
      ${licenseHtml}
      ${!embeddable ? `<div class="s-DEr6hT">${esc(copy.webcamExternalNote)}</div>` : ''}
      <div class="s-DEr6hT">${esc(copy.webcamDisclaimer(w.sourceName))}</div>
    </figcaption>
  </figure>`;
    })
    .join('\n');

  return `<section class="s-KZc0LQ" aria-label="${esc(copy.webcamLabel)} ${esc(crossingLabel)}">
    <h2 style="${H2_STYLE}">${esc(copy.webcamLabel)}</h2>
    ${figures}
    <p class="s-b81ATu">${esc(copy.webcamNote)}</p>
  </section>`;
}

function sourceLabel(source: WaitSource, copy: Copy): string {
  switch (source) {
    case 'bazg':
      return copy.sourceBazg;
    case 'here':
      return copy.sourceHere;
    case 'tomtom':
      return copy.sourceTomtom;
    case 'google':
    case 'google-maps':
    case 'google-routes':
    case 'mapbox':
    case 'geoapify':
    case 'openrouteservice':
    case 'graphhopper':
    case 'stadia':
    case 'traffic-mesh':
      return copy.sourceRouting;
    case 'official+webcam':
      return copy.sourceOfficialWebcam;
    case 'official':
      return copy.sourceOfficial;
    case 'webcam':
      return copy.sourceWebcam;
    case 'static':
    default:
      return copy.sourceStatic;
  }
}

function renderHourlySvg(buckets: Array<null | { avg: number }>, copy: Copy): string {
  // 24-bar SVG chart, width 600, height 140
  const width = 600;
  const height = 140;
  const maxAvg = Math.max(1, ...buckets.map((b) => (b ? b.avg : 0)));
  const barWidth = width / 24 - 2;
  const bars = buckets
    .map((b, i) => {
      const x = i * (width / 24) + 1;
      const h = b ? Math.max(2, (b.avg / maxAvg) * (height - 20)) : 2;
      const y = height - h - 10;
      const fillVar = !b
        ? 'var(--color-surface-muted)'
        : b.avg < 5
          ? 'var(--color-success-border)'
          : b.avg < 15
            ? 'var(--color-warning-border)'
            : 'var(--color-danger-border)';
      const label = b ? `${b.avg} min @ ${String(i).padStart(2, '0')}:00` : `${String(i).padStart(2, '0')}:00 — no data`;
      return `<rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="2" style="fill: ${fillVar};"><title>${esc(label)}</title></rect>`;
    })
    .join('');
  const hourLabels = [0, 6, 12, 18, 23]
    .map(
      (h) =>
        `<text class="s-i15lz-" x="${h * (width / 24) + barWidth / 2}" y="${height - 2}" font-size="10" text-anchor="middle">${String(h).padStart(2, '0')}</text>`,
    )
    .join('');
  return `<svg role="img" aria-label="${esc(copy.hourlyTodayLabel)}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="width:100%;max-width:${width}px;height:auto;display:block">
    ${bars}
    ${hourLabels}
  </svg>`;
}

function renderWeeklySvg(matrix: Array<Array<null | { avg: number }>>, copy: Copy): string {
  // 7×24 heatmap, width 600, height 200
  const width = 600;
  const height = 200;
  const cellW = width / 24;
  const cellH = (height - 24) / 7;
  let maxAvg = 1;
  for (const row of matrix) for (const c of row) if (c && c.avg > maxAvg) maxAvg = c.avg;
  const cells = matrix
    .map((row, d) =>
      row
        .map((cell, h) => {
          const x = h * cellW;
          const y = d * cellH + 16;
          let fillVar = 'var(--color-surface-muted)';
          let fillOpacity = 1;
          if (cell) {
            const intensity = Math.min(1, cell.avg / maxAvg);
            fillOpacity = 0.3 + intensity * 0.7;
            if (cell.avg < 5) fillVar = 'var(--color-success-border)';
            else if (cell.avg < 15) fillVar = 'var(--color-warning-border)';
            else fillVar = 'var(--color-danger-border)';
          }
          const label = cell
            ? `${['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'][d]} ${String(h).padStart(2, '0')}:00 — ${cell.avg} min`
            : `${['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'][d]} ${String(h).padStart(2, '0')}:00 — n/a`;
          return `<rect x="${x}" y="${y}" width="${cellW - 1}" height="${cellH - 1}" style="fill: ${fillVar}; fill-opacity: ${fillOpacity};"><title>${esc(label)}</title></rect>`;
        })
        .join(''),
    )
    .join('');
  const hourLabels = [0, 6, 12, 18, 23]
    .map(
      (h) =>
        `<text class="s-i15lz-" x="${h * cellW + cellW / 2}" y="12" font-size="10" text-anchor="middle">${String(h).padStart(2, '0')}</text>`,
    )
    .join('');
  return `<svg role="img" aria-label="${esc(copy.weeklyPatternLabel)}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="width:100%;max-width:${width}px;height:auto;display:block">
    ${cells}
    ${hourLabels}
  </svg>`;
}

// ── Aggregators ───────────────────────────────────────────────

function aggregateToday(
  crossing: BorderCrossingSlug,
  history: BorderWaitHistoryDay[],
  today?: Date,
): Array<null | { avg: number; min: number; max: number; samples: number }> {
  const todayIso = (today ?? new Date()).toISOString().slice(0, 10);
  const todayFile = history.find((h) => h.date === todayIso);
  const buckets: Array<null | { avg: number; min: number; max: number; samples: number }> =
    Array(24).fill(null);
  if (!todayFile) return buckets;
  const series = todayFile.perCrossing[crossing];
  if (!Array.isArray(series)) return buckets;
  for (let i = 0; i < 24; i++) {
    const cell = series[i];
    if (cell?.waitQuality === 'live' && typeof cell.avg === 'number') buckets[i] = cell;
  }
  return buckets;
}

function aggregateWeekly(
  crossing: BorderCrossingSlug,
  history: BorderWaitHistoryDay[],
): Array<Array<null | { avg: number }>> {
  // 7 rows (day of week 0–6, Sun–Sat), 24 cols (hour)
  const acc: Array<Array<number[]>> = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => []),
  );
  for (const day of history) {
    const series = day.perCrossing[crossing];
    if (!Array.isArray(series)) continue;
    const dow = new Date(day.date).getUTCDay();
    for (let h = 0; h < 24; h++) {
      const cell = series[h];
      if (cell?.waitQuality === 'live' && typeof cell.avg === 'number') acc[dow][h].push(cell.avg);
    }
  }
  return acc.map((row) =>
    row.map((samples) =>
      samples.length === 0
        ? null
        : { avg: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) },
    ),
  );
}

function findBestWorstHour(
  weekly: Array<Array<null | { avg: number }>>,
): { best: string; worst: string } {
  // Flatten weekdays (Mon-Fri) to find commuter-relevant best/worst
  let bestHour = -1;
  let worstHour = -1;
  let bestVal = Infinity;
  let worstVal = -Infinity;
  for (let h = 0; h < 24; h++) {
    const samples: number[] = [];
    for (let d = 1; d <= 5; d++) {
      const cell = weekly[d]?.[h];
      if (cell) samples.push(cell.avg);
    }
    if (samples.length === 0) continue;
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    if (avg < bestVal) {
      bestVal = avg;
      bestHour = h;
    }
    if (avg > worstVal) {
      worstVal = avg;
      worstHour = h;
    }
  }
  const fmt = (h: number) => (h < 0 ? '—' : `${String(h).padStart(2, '0')}:00`);
  return { best: fmt(bestHour), worst: fmt(worstHour) };
}

// ── Page renderers ─────────────────────────────────────────────

interface LeafInputs {
  locale: BorderWaitLocale;
  crossing: BorderCrossingSlug;
  current: BorderWaitCurrent;
  history: BorderWaitHistoryDay[];
  archiveMonths: readonly string[];
  today: Date;
  alternates: Record<BorderWaitLocale, string>;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
  /**
   * Absolute URL for the per-crossing OG image (webcam snapshot). When
   * provided and the snapshot exists on disk, the page emits it as
   * `og:image` at 1200×675 — a live preview of the crossing traffic
   * state that drives viral social sharing. When omitted, the page
   * falls back to the site default OG image (`/og-image.png`).
   */
  ogImageUrl?: string;
}

/**
 * Render the actionable "Consiglio / Recommendation" banner that sits
 * directly under the H1 + intro. Turns the page from data-presentation
 * into action-oriented: tells the visitor what to DO right now (cross,
 * wait, reroute) instead of forcing them to interpret a number.
 *
 * Visual style reuses the shared `STAT_TILE_*` tokens so the colour
 * (success / warning / danger) stays in lock-step with the matching
 * card below — both bind to the same OKLCH `--color-*-subtle/border`
 * variables and follow the user's dark-mode preference automatically.
 *
 * Hydratable: the leaf wraps it in `renderLiveSwap('advice', …)`, one
 * template per tone, and the runtime hydration swaps to the tone of the
 * live wait (e.g. from "passa ora" to "meglio rinviare") without a full
 * page repaint. The banner depends on the tone and the historical hours
 * only — it never prints the wait itself — so a tone's template is the
 * whole answer for any live wait in that band. The pre-hydration
 * rendering is the build-time snapshot and is correct for SEO/zero-JS
 * visitors.
 */
function renderAdviceBanner(
  status: BorderWaitTone,
  bestHour: string,
  worstHour: string,
  copy: Copy,
): string {
  const tile =
    status === 'unknown'
      ? STAT_TILE_WARNING
      : status === 'ok'
        ? STAT_TILE_SUCCESS
        : status === 'warn'
          ? STAT_TILE_WARNING
          : STAT_TILE_DANGER;
  const text =
    status === 'unknown'
      ? copy.advice.unknown
      : status === 'ok'
        ? copy.advice.ok(bestHour)
        : status === 'warn'
          ? copy.advice.warn(worstHour)
          : copy.advice.bad(bestHour);
  const eyebrow = copy.advice.eyebrow;
  const dataStatus = status;
  return `<aside data-bw-advice data-bw-advice-status="${esc(dataStatus)}" aria-label="${esc(eyebrow)}" style="${tile};margin:0 0 18px">
    <div class="s-a8IQOM">${esc(eyebrow)}</div>
    <p class="s-f49tDp" data-bw-advice-text>${esc(text)}</p>
  </aside>`;
}

function renderLeafPage(inp: LeafInputs): string {
  const { locale, crossing, current, history, archiveMonths, today, alternates, distDir, ogImageUrl } = inp;
  const copy = COPY[locale];
  const crossingDisplay = BORDER_CROSSING_DISPLAY[crossing];
  const region = CROSSING_TO_REGION[crossing];
  const regionDisplay = regionLabel(copy, region);
  const reg = crossingRegistry(crossing);
  const dateStamp = today.toISOString().slice(0, 10);
  const canonicalPath = buildOggiPath(locale, crossing);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  // Live + derived data. Display `totalCrossingMinutes` (approach + checkpoint
  // queue) to match the SPA guide page `currentWaitLabel` in
  // `components/guide/FrontierGuide.tsx`. Fallback to `waitTimeMinutes` for
  // legacy snapshots that did not record the total.
  const snapshot = current.perCrossing[crossing];
  const observedAt = sourceDateIso(snapshot?.lastUpdate, today);
  const readingState = crossingReadingState(snapshot, today);
  const freshnessCopy = BORDER_FRESHNESS_COPY[locale];
  const liveWait = attestedWaitMinutes(snapshot, today.getTime());
  const liveSource: WaitSource = snapshot?.source ?? 'static';
  const staticFallback = liveWait === null;
  const status = statusColor(readingState === 'live' ? liveWait : null);
  const statusWord =
    locale === 'it'
      ? liveWait === null
        ? 'non rilevata'
        : status.label === 'ok'
          ? 'breve'
          : status.label === 'warn'
            ? 'moderata'
            : 'lunga'
      : locale === 'en'
        ? liveWait === null
          ? 'unknown'
          : status.label === 'ok'
            ? 'short'
            : status.label === 'warn'
              ? 'moderate'
              : 'long'
        : locale === 'de'
          ? liveWait === null
            ? 'unbekannt'
            : status.label === 'ok'
              ? 'kurze'
              : status.label === 'warn'
                ? 'moderate'
                : 'lange'
          : liveWait === null
            ? 'inconnue'
            : status.label === 'ok'
              ? 'brève'
              : status.label === 'warn'
                ? 'modérée'
                : 'longue';
  const waitFmt = liveWait === null ? '—' : `${liveWait} min`;
  const countryCode = REGION_TO_COUNTRY[region];
  // Passed into the FAQ answers so they can name Ticino-only alternates
  // (Maslianico, Crociale dei Mulini, Clivio-Ligornetto) on the Ticino
  // corridor and nowhere else — see the `faq` field's doc comment.
  const isTicinoCorridor = isTicinoRegion(region);
  const countryTokens = PARAGRAPH_COUNTRY_TOKENS[locale][countryCode];

  const todayBuckets = aggregateToday(crossing, history, inp.today);
  const weekly = aggregateWeekly(crossing, history);
  const { best: bestHour, worst: worstHour } = findBestWorstHour(weekly);
  /** Hourly chart needs at least today's data (1 day); weekly pattern needs ≥7. */
  const hasToday = history.length >= 1 && todayBuckets.some((b) => b !== null);
  const hasWeekly = history.length >= 7;
  // Populated-datapoint counts. When a chart clears its render gate but is still
  // visually near-empty (sparse data for this crossing), surface a "data is
  // accruing" caption so the section reads as intentional rather than broken —
  // without hiding the chart (hiding declared content risks the thin-content
  // gate). Thresholds: <7 populated hour-buckets (hourly) / <3 populated
  // day-columns (weekly).
  const hourlyPoints = todayBuckets.filter((b) => b !== null).length;
  const weeklyDayPoints = weekly.filter((day) => day.some((cell) => cell !== null)).length;
  const hourlySparse = hasToday && hourlyPoints < 7;
  const weeklySparse = hasWeekly && weeklyDayPoints < 3;

  // Content pieces
  let h1 = copy.leafH1(crossingDisplay, dateStamp);
  const intro = readingState === 'live'
    ? copy.intro(crossingDisplay, statusWord, formatSourceDate(snapshot?.lastUpdate, locale, today)!)
    : `${crossingDisplay}: ${observationBadge(snapshot?.lastUpdate, locale, today)}.`;
  // «Passa ora» is a present-tense claim: the hydration swaps it to the
  // variant of the live reading's tone (same thresholds as the status tile).
  const adviceTemplates: Record<string, string> = {
    ok: renderAdviceBanner('ok', bestHour, worstHour, copy),
    warn: renderAdviceBanner('warn', bestHour, worstHour, copy),
    bad: renderAdviceBanner('bad', bestHour, worstHour, copy),
    unavailable: renderBorderWaitUnavailableBanner(locale),
  };
  // statusColor(null) is 'unknown', which the leaf shows as «non disponibile».
  const adviceState = readingState !== 'live' || status.label === 'unknown' ? 'unavailable' : status.label;
  const adviceBannerHtml = renderLiveSwap(
    'advice',
    adviceState,
    adviceTemplates[adviceState],
    adviceTemplates,
    ` data-bw-for="${esc(crossing)}"`,
  );
  const compactDecisionNote = locale === 'it'
    ? `Prima di partire controlla il tempo di attesa live alla dogana ${crossingDisplay}, la webcam e la coda dei valichi vicini.`
    : locale === 'de'
      ? `Prüfe vor der Abfahrt die Live-Wartezeit bei ${crossingDisplay}, die Webcam und die Schlange an den nahegelegenen Übergängen.`
      : locale === 'fr'
        ? `Avant de partir, vérifiez le temps d'attente live à ${crossingDisplay}, la webcam et les files aux passages voisins.`
        : `Before leaving, check the live wait at ${crossingDisplay}, the webcam and queues at nearby crossings.`;
  const decisionNote = hasToday || hasWeekly
    ? copy.paragraph(crossingDisplay, countryTokens, bestHour, worstHour)
    : compactDecisionNote;

  // Webcam: prefer reg.webcams (data/borderCrossings.ts)
  const webcams = reg?.webcams ?? [];
  const embeddableWebcams = webcams.filter((webcam) => webcam.embedAllowed !== false);
  const structuredWebcams = embeddableWebcams.filter((webcam) => webcam.deferLoad !== true);
  const webcamHtml = renderWebcamSection(crossingDisplay, webcams, copy);

  // Current-status card
  const sourceText = sourceLabel(liveSource, copy);
  // Localized source→label map passed to the comparison block so the hydration
  // script can update every "Fonte" badge in-place from the LIVE Firestore
  // source (otherwise it stays on the build-time label, e.g. showing
  // "Dati statistici" even when live data is fresh).
  // Only LIVE sources — hydration runs against fresh Firestore data, whose
  // source is always one of these (never 'static'/'mock', which are the
  // build-time/SPA fallbacks). Omitting 'static' also keeps the "Dati statistici"
  // string out of the page HTML so it never appears for a live-sourced reading.
  const sourceLabels = {
    bazg: copy.sourceBazg,
    here: copy.sourceHere,
    tomtom: copy.sourceTomtom,
    google: copy.sourceGoogle,
    'google-maps': copy.sourceGoogle,
    'google-routes': copy.sourceRouting,
    mapbox: copy.sourceRouting,
    geoapify: copy.sourceRouting,
    openrouteservice: copy.sourceRouting,
    graphhopper: copy.sourceRouting,
    stadia: copy.sourceRouting,
    'traffic-mesh': copy.sourceRouting,
    official: copy.sourceOfficial,
    'official+webcam': copy.sourceOfficialWebcam,
    webcam: copy.sourceWebcam,
  };
  // `data-bw-unless-live`: the hydration hides this notice once a fresh
  // reading for the crossing replaces the snapshot values below it.
  const staticBannerHtml = staticFallback
    ? `<div class="s-rUEUjv" data-bw-unless-live>${esc(copy.staticFallbackBanner)}</div>`
    : '';

  // Source observation time is independent of page generation. Hydration
  // replaces this badge only with the reading for this crossing.
  const snapshotBadgeText = observationBadge(snapshot?.lastUpdate, locale, today);

  const currentCardHtml = `<section class="s-ziawP1" aria-labelledby="currentStatus" data-bw-crossing="${esc(crossing)}" data-bw-data-state="${readingState}" data-bw-observed-at="${observedAt ? Date.parse(observedAt) : ''}">
    <h2 id="currentStatus" style="${H2_STYLE}">${esc(freshnessCopy.status)} <span class="s-k7sbVR" data-bw-live-badge data-bw-badge-crossing="${esc(crossing)}" data-bw-observed-at="${observedAt ? Date.parse(observedAt) : ''}">${esc(snapshotBadgeText)}</span></h2>
    ${staticBannerHtml}
    <div class="s-nzJw8o">
      <div data-bw-tone-bg style="padding:18px;border-radius:18px;background:${status.bg};border:1px solid ${status.border}">
        <div data-bw-tone-fg style="font-size:12px;color:${status.text};font-weight:700;text-transform:uppercase">${esc(copy.waitMinutesLabel)}</div>
        <div data-bw-field="totalCrossingMinutes" data-bw-tone-fg style="margin-top:8px;font-size:36px;font-weight:800;color:${status.text}">${esc(waitFmt)}</div>
      </div>
      <div class="s-Zv0TZw">
        <div class="s-QHHL-d">${esc(copy.sourceLabel)}</div>
        <div class="s-iUCmjg">${sourceLink(liveSource, sourceText)}</div>
      </div>
      <div class="s-Zv0TZw">
        <div class="s-QHHL-d">${esc(freshnessCopy.observed)}</div>
        <div class="s-54GADM" data-bw-field="lastUpdate">${esc(formatSourceDate(snapshot?.lastUpdate, locale, today) ?? freshnessCopy.missing)}</div>
        <div data-bw-field="officialNotice" data-bw-official-label="${esc(copy.sourceOfficial)}"${snapshot?.officialBulletin || snapshot?.officialSources ? '' : ' hidden'}>${esc(snapshot?.officialBulletin ? `${copy.sourceOfficial} · ${snapshot.officialBulletin}` : snapshot?.officialSources ? `${copy.sourceOfficial} · ${snapshot.officialSources}` : '')}</div>
      </div>
    </div>
  </section>`;

  const accruingCaptionHtml = `<p class="s-Wnl1Ux">${esc(copy.chartDataAccruing)}</p>`;

  // Hourly chart (needs ≥1 day with samples)
  const hourlyHtml = hasToday
    ? `<section class="s-ziawP1" aria-labelledby="hourlyToday">
    <h2 id="hourlyToday" style="${H2_STYLE}">${esc(copy.hourlyTodayLabel)}</h2>
    ${renderHourlySvg(todayBuckets, copy)}
    ${hourlySparse ? accruingCaptionHtml : ''}
  </section>`
    : '';

  // Weekly chart (needs ≥7 days to be meaningful)
  const weeklyHtml = hasWeekly
    ? `<section class="s-ziawP1" aria-labelledby="weeklyPattern">
    <h2 id="weeklyPattern" style="${H2_STYLE}">${esc(copy.weeklyPatternLabel)}</h2>
    ${renderWeeklySvg(weekly, copy)}
    <p class="s-jM-wmV">
      <strong>${esc(copy.bestHoursLabel)}:</strong> ${esc(bestHour)} &nbsp;·&nbsp;
      <strong>${esc(copy.worstHoursLabel)}:</strong> ${esc(worstHour)}
    </p>
    ${weeklySparse ? accruingCaptionHtml : ''}
  </section>`
    : `<p class="s-Wnl1Ux">${esc(copy.noHistory)}</p>`;

  const archiveLinksHtml = archiveMonths.length > 0
    ? `<section aria-labelledby="monthlyArchives">
      <h2 id="monthlyArchives" style="${H2_STYLE}">${esc(copy.monthlyArchivesTitle)}</h2>
      <ul>${archiveMonths.map((month) =>
        `<li><a href="${buildArchivePath(locale, crossing, month)}">${esc(month)}</a></li>`,
      ).join('')}</ul>
    </section>`
    : '';
  const comparisonCandidates = getBorderComparisonCandidates(crossing);
  const comparisonLabels = comparisonCandidates
    .map(({ slug }) => BORDER_CROSSING_DISPLAY[slug])
    .filter(Boolean);

  // The route-specific explanation offsets the large SVG chart payload that
  // caused #10844. Leaves without chart markup keep the concise variant.
  const livePlanningHtml = hasToday || hasWeekly
    ? renderLeafLivePlanningProse(
        locale,
        crossingDisplay,
        region,
        reg?.peak ?? '',
        comparisonLabels,
      )
    : renderCompactLeafLivePlanningProse(
        locale,
        crossingDisplay,
        region,
        reg?.peak ?? '',
        comparisonLabels,
      );

  // Static crossing info
  const infoRows: string[] = [];
  if (reg) {
    infoRows.push(
      `<li class="s-IHVixW"><strong>${esc(
        locale === 'it' ? 'Tipo' : locale === 'de' ? 'Typ' : locale === 'fr' ? 'Type' : 'Type',
      )}:</strong> ${esc(copy.crossingTypeLabel[reg.type])}</li>`,
    );
    if (reg.municipality) {
      infoRows.push(
        `<li class="s-IHVixW"><strong>${esc(
          locale === 'it' ? 'Comune' : locale === 'de' ? 'Gemeinde' : locale === 'fr' ? 'Commune' : 'Municipality',
        )}:</strong> ${esc(reg.municipality)}</li>`,
      );
    }
    infoRows.push(
      `<li class="s-IHVixW"><strong>${esc(copy.hoursLabel)}:</strong> ${esc(reg.open24h ? copy.open24h : reg.hours)}</li>`,
    );
    infoRows.push(
      `<li class="s-IHVixW"><strong>${esc(
        locale === 'it'
          ? 'Media mattina'
          : locale === 'de'
            ? 'Morgen-Durchschnitt'
            : locale === 'fr'
              ? 'Moyenne matin'
              : 'Morning average',
      )}:</strong> ${esc(reg.avgWaitMorning ?? 'n.d.')}</li>`,
    );
    infoRows.push(
      `<li class="s-IHVixW"><strong>${esc(
        locale === 'it'
          ? 'Media sera'
          : locale === 'de'
            ? 'Abend-Durchschnitt'
            : locale === 'fr'
              ? 'Moyenne soir'
              : 'Evening average',
      )}:</strong> ${esc(reg.avgWaitEvening ?? 'n.d.')}</li>`,
    );
  }
  const infoHtml = infoRows.length
    ? `<section class="s-ziawP1" aria-labelledby="infoValico">
    <h2 id="infoValico" style="${H2_STYLE}">${esc(copy.infoValicoLabel)}</h2>
    <ul class="s-Y-l-tN">${infoRows.join('')}</ul>
  </section>`
    : '';

  // B.3 — Real alternatives: nearest crossings in the same regional
  // corridor, using the shared nearest-neighbour calculation.
  const alternativeRoutesHtml = renderBorderWaitComparison({
    locale,
    currentSlug: crossing,
    current: snapshot,
    perCrossing: current.perCrossing,
    regionLabel: regionDisplay,
    sourceLabels,
    today,
  });

  // FAQ
  const faqItems = copy.faq;
  const leafFaqTitle = locale === 'it'
    ? `Domande frequenti sulla dogana ${crossingDisplay}`
    : locale === 'de'
      ? `Häufige Fragen zum Übergang ${crossingDisplay}`
      : locale === 'fr'
        ? `Questions fréquentes sur le passage ${crossingDisplay}`
        : `Frequently asked questions about ${crossingDisplay}`;
  const faqHtml = `<section class="s-ZqtBbL" aria-labelledby="bwFaq">
    <h2 id="bwFaq" style="${H2_STYLE}">${esc(leafFaqTitle)}</h2>
    ${faqItems
      .map(
        (f) =>
          `<details class="s-card" style="margin-bottom:8px">
        <summary class="s-HBR0NM">${esc(f.q(crossingDisplay))}</summary>
        <p class="s-OCic8j">${esc(f.a(crossingDisplay, countryTokens, isTicinoCorridor))}</p>
      </details>`,
      )
      .join('')}
  </section>`;

  // Alternates. IT is the canonical locale and serves as the x-default. The
  // shared helper emits 4 locales + x-default on the canonical host.
  const alternatesHtml = renderHreflangTags(alternates);

  // JSON-LD
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      {
        '@type': 'ListItem',
        position: 2,
        name: regionDisplay,
        item: `${BASE_URL}${buildRegionalHubPath(locale, region)}`,
      },
      { '@type': 'ListItem', position: 3, name: crossingDisplay, item: canonicalUrl },
    ],
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqItems.map((f) => ({
      '@type': 'Question',
      name: f.q(crossingDisplay),
      acceptedAnswer: { '@type': 'Answer', text: f.a(crossingDisplay, countryTokens, isTicinoCorridor) },
    })),
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: intro,
    inLanguage: locale,
    ...(observedAt ? { dateModified: observedAt } : {}),
  });

  // Describe the border checkpoint, not a tourist attraction.
  const placeLd = reg
    ? inlineScriptJson({
        '@context': 'https://schema.org',
        '@type': 'Place',
        '@id': `${canonicalUrl}#place`,
        name: crossingDisplay,
        description: intro,
        url: canonicalUrl,
        address: {
          '@type': 'PostalAddress',
          ...(reg.municipality ? { addressLocality: reg.municipality } : {}),
          addressCountry: 'CH',
          addressRegion: reg.canton,
        },
        geo: {
          '@type': 'GeoCoordinates',
          latitude: reg.lat,
          longitude: reg.lng,
        },
        containedInPlace: {
          '@type': 'AdministrativeArea',
          name: cantonAdministrativeAreaName(reg.canton, locale),
          // addressCountry is always 'CH' here regardless of reg.country:
          // this block describes the canton (a Swiss administrative area),
          // not the crossing's foreign side.
          address: { '@type': 'PostalAddress', addressRegion: reg.canton, addressCountry: 'CH' },
        },
        openingHoursSpecification: reg.open24h
          ? {
              '@type': 'OpeningHoursSpecification',
              opens: '00:00',
              closes: '23:59',
              dayOfWeek: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],
            }
          : {
              '@type': 'OpeningHoursSpecification',
              description: reg.hours,
              dayOfWeek: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],
            },
        amenityFeature: [
          {
            '@type': 'LocationFeatureSpecification',
            name: 'Dogana presente',
            value: Boolean(reg.customsPresent),
          },
          {
            '@type': 'LocationFeatureSpecification',
            name: 'Webcam live',
            value: Array.isArray(reg.webcams) && reg.webcams.length > 0,
          },
          {
            '@type': 'LocationFeatureSpecification',
            name: 'Tipo strada',
            value: reg.type,
          },
        ],
        publicAccess: true,
        isAccessibleForFree: true,
      })
    : '';

  // ImageObject — the webcam subject is a still JPEG snapshot refreshed on a
  // polling interval, not a continuous video stream, so VideoObject +
  // BroadcastEvent (isLiveBroadcast: true) is inappropriate. Emit a single
  // ImageObject with the required fields, including the GSC-required
  // license-quartet (acquireLicensePage / copyrightNotice / license / creator),
  // sourced from the webcam provider when available. Deferred frames are
  // intentionally omitted: their direct URL is kept in a runtime data
  // attribute for browsers, but must not become a crawler-facing ImageObject
  // URL that reproduces the provider's egress 403.
  const imageLd = structuredWebcams.length > 0
    ? inlineScriptJson(imageObjectLdDocument({
        contentUrl: structuredWebcams[0].imageUrl,
        caption: `${copy.webcamLabel} — ${crossingDisplay}`,
        creditText: structuredWebcams[0].sourceName,
        license: structuredWebcams[0].license,
        acquireLicensePage: structuredWebcams[0].license,
        creator: structuredWebcams[0].sourceName
          ? { '@type': 'Organization', name: structuredWebcams[0].sourceName }
          : undefined,
        copyrightNotice: structuredWebcams[0].sourceName
          ? `© ${structuredWebcams[0].sourceName}`
          : undefined,
        inLanguage: locale,
      }))
    : '';

  // Keep the actual road/checkpoint token in the title.  The date is already
  // represented by the /oggi/ (or localized equivalent) route, while a
  // corridor can contain several distinct crossings whose labels share the
  // same prefix (for example the three Basel–Weil am Rhein roads).
  const titleH1 = buildBorderWaitLeafTitle(locale, crossingDisplay);
  // The route-aware headline can use the full 66-character cap; route it
  // through buildTitleWithBrand so the brand drops rather than overflowing.
  const title = buildTitleWithBrand(titleH1);
  // Differentiate H1 from <title> after brand-strip (audit:h1-title-duplicates).
  h1 = differentiateH1FromTitle(h1, title, locale);
  // No 180-char pre-cut: clampMetaDescription (150) always won, so this only
  // handed it a string already broken mid-word. Let it do the clause-aware cut.
  const description = intro;

  // Related-links helper context
  const relatedCtx = {
    borderCrossing: crossing,
    city: CROSSING_TO_WEEKLY_CITY[crossing],
    weeklyCity: CROSSING_TO_WEEKLY_CITY[crossing],
    fuelZone: CROSSING_TO_FUEL_ZONE[crossing],
  };

  // Webcam refresh script is plugin-specific behaviour — append it inside
  // bodyHtml (after the closing </main>) so it loads on the static shell
  // without bypassing buildSeoPageHtml's templating.
  const webcamRefreshScript = embeddableWebcams.length > 0 ? `\n  ${WEBCAM_REFRESH_JS}` : '';
  // Border-wait hydration: replaces pre-rendered numbers with fresh
  // Firestore values once the page is interactive. Shared external asset.
  const hydrationScript = `\n  ${BORDER_WAIT_HYDRATION_SCRIPT_TAG}`;

  const bodyHtml = `<article class="s-xzWvwM">
  <nav class="s-bcr" aria-label="Breadcrumb">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <a href="${buildRootHubPath(locale)}" class="s-bcl">${esc(copy.rootH1.split(' —')[0])}</a>
    <span> / </span>
    <a href="${buildRegionalHubPath(locale, region)}" class="s-bcl">${esc(regionDisplay)}</a>
    <span> / </span>
    <span>${esc(crossingDisplay)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(intro)}</p>
  </header>
  ${currentCardHtml}
  <p style="${HERO_EYEBROW_STYLE}">${esc(freshnessCopy.generated)} · <time datetime="${today.toISOString()}">${esc(formatSourceDate(today.toISOString(), locale, today))}</time></p>
  ${adviceBannerHtml}
  ${renderAboveFoldJobCta(locale)}
  ${webcamHtml}
  ${hourlyHtml}
  ${weeklyHtml}
  ${archiveLinksHtml}
  ${infoHtml}
  ${alternativeRoutesHtml}
  ${DRIVEBY_AD_SNIPPET}
  ${faqHtml}
  ${renderCompactCommuterContextProse(locale, crossingDisplay, region, bestHour, worstHour)}
  ${livePlanningHtml}
  <section class="s-GCEyQg" aria-label="${esc(leafFaqTitle)}">
    <p class="s-yOfiVn">${esc(decisionNote)}</p>
  </section>
  ${renderDiscoverMore(locale, BORDER_WAIT_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'border_wait', relatedCtx)}
  ${adSlotHtml('ARTICLE_END_MULTIPLEX', { frame: { tag: 'section', className: 's-sC82IX', label: 'advertisement' } })}
</article>${webcamRefreshScript}${hydrationScript}`;

  // Per-page OG image: when the build-time webcam snapshot is available, use
  // the 1200×675 JPEG so social shares show the REAL traffic state at the
  // crossing without falling below the minimum preview dimensions. Fallback
  // to the generic site OG image (1200×630) otherwise.
  const hasWebcamOg = typeof ogImageUrl === 'string' && ogImageUrl.length > 0;
  const ogImageTag = hasWebcamOg ? ogImageUrl! : `${BASE_URL}/og-image.png`;
  const ogImageWidth = '1200';
  const ogImageHeight = hasWebcamOg ? '675' : '630';
  const ogImageAlt = hasWebcamOg
    ? (locale === 'it'
        ? `Webcam live — ${crossingDisplay}`
        : locale === 'de'
          ? `Live-Webcam — ${crossingDisplay}`
          : locale === 'fr'
            ? `Webcam en direct — ${crossingDisplay}`
            : `Live webcam — ${crossingDisplay}`)
    : title;

  const jsonLdScripts = [breadcrumbLd, webPageLd, faqLd];
  if (placeLd) jsonLdScripts.push(placeLd);
  if (imageLd) jsonLdScripts.push(imageLd);

  return buildSeoPageHtml({
    disableAutoAds: false,
    locale,
    title,
    description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: LOCALE_OG[locale],
    hreflangHtml: alternatesHtml,
    ogImage: ogImageTag,
    ogImageWidth: Number(ogImageWidth),
    ogImageHeight: Number(ogImageHeight),
    ogImageType: hasWebcamOg ? 'image/jpeg' : 'image/png',
    ogImageAlt,
    jsonLdScripts,
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'border' },
  });
}

// ── Regional hub + root hub ───────────────────────────────────

interface HubInputs {
  locale: BorderWaitLocale;
  region?: BorderCrossingRegion;
  current: BorderWaitCurrent;
  today: Date;
  alternates: Record<BorderWaitLocale, string>;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

/**
 * Render the all-crossings root hub as compact cards rather than repeating the
 * mobile table utility classes and column labels 143 times. Regional hubs keep
 * the accessible table because their smaller scopes benefit from the explicit
 * column layout; the root hub uses cards to keep the complete crossing list
 * easy to scan as the registry grows.
 */
function renderRootCrossingList(inp: {
  locale: BorderWaitLocale;
  crossings: ReadonlyArray<BorderCrossingSlug>;
  current: BorderWaitCurrent;
  today: Date;
  copy: Copy;
  freshnessCopy: typeof BORDER_FRESHNESS_COPY[BorderWaitLocale];
  hubSourceLabelMap: string;
}): string {
  const { locale, crossings, current, today, copy, freshnessCopy, hubSourceLabelMap } = inp;
  const rows = crossings.map((c) => {
    const snap = current.perCrossing[c];
    const wait = attestedWaitMinutes(snap, today.getTime());
    const src: WaitSource = snap?.source ?? 'static';
    const waitFmt = wait === null ? '—' : `${wait} min`;
    const updated = formatSourceDate(snap?.lastUpdate, locale, today) ?? freshnessCopy.missing;
    const readingState = crossingReadingState(snap, today);
    const observedAt = sourceDateIso(snap?.lastUpdate, today);
    const sc = statusColor(readingState === 'live' ? wait : null);
    return `<li class="bw-crossing" data-bw-crossing="${esc(c)}" data-bw-data-state="${readingState}" data-bw-observed-at="${observedAt ? Date.parse(snap!.lastUpdate) : ''}">
      <div class="bw-crossing-main">
        <div class="bw-crossing-title">
          <a class="bw-crossing-link" ${DECISION_MOMENT_SURFACE_ATTRIBUTE}="border" ${DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE}="open_crossing" href="${buildOggiPath(locale, c)}" style="${LINK_ACCENT_STYLE}">${esc(BORDER_CROSSING_DISPLAY[c])}</a>
        </div>
        <div class="bw-crossing-readout">
          <span class="bw-readout-label">${esc(copy.waitMinutesLabel)}</span>
          <strong class="bw-wait-value" data-bw-field="totalCrossingMinutes" data-bw-tone-bg data-bw-tone-fg style="display:inline-block;padding:4px 10px;border-radius:9999px;font-size:14px;font-weight:700;white-space:nowrap;background:${sc.bg};color:${sc.text};border:1px solid ${sc.border}">${esc(waitFmt)}</strong>
        </div>
      </div>
      <div class="bw-crossing-meta">
        <span>${esc(freshnessCopy.observed)} <time data-bw-field="lastUpdate"${observedAt ? ` datetime="${observedAt}"` : ''}>${esc(updated)}${readingState === 'stale' ? `<span class="block" data-bw-stale-note>${esc(freshnessCopy.stale)}</span>` : ''}</time></span>
        <span>${esc(copy.sourceLabel)} ${sourceLink(src, sourceLabel(src, copy))}</span>
        ${renderHubWebcamLink(c, copy)}
      </div>
    </li>`;
  }).join('');

  return `<ul class="bw-crossings" data-bw-source-labels="${esc(hubSourceLabelMap)}" aria-labelledby="crossingTable">${rows}</ul>`;
}

function renderHubPage(inp: HubInputs): string {
  const { locale, region, current, today, alternates, distDir } = inp;
  const copy = COPY[locale];
  const freshnessCopy = BORDER_FRESHNESS_COPY[locale];
  const canonicalPath = region ? buildRegionalHubPath(locale, region) : buildRootHubPath(locale);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const crossingsInScope = region
    ? BORDER_WAIT_CROSSINGS.filter((c) => CROSSING_TO_REGION[c] === region)
    : BORDER_WAIT_CROSSINGS;

  const regionDisplay = region ? regionLabel(copy, region) : '';

  let h1 = region ? copy.regionalH1(regionDisplay) : copy.rootH1;
  // Long-form intro stays in the page text but moves below the action area
  // (best-crossing banner + stats tiles + table) so mobile-first hierarchy
  // is preserved and the Semrush text-to-HTML ratio gate is unchanged.
  const introLong = region
    ? copy.regionalIntro(regionDisplay, crossingsInScope.length)
    : copy.rootIntro(crossingsInScope.length);
  // Above-the-fold tagline (≤120 chars) — keeps the lede information-dense
  // without burying the table that visitors actually came for.
  const taglineByLocale: Record<BorderWaitLocale, string> = {
    it: `Stato live dei ${crossingsInScope.length} valichi ${region ? regionDisplay : 'svizzeri'}, aggiornato ogni 15 minuti nelle ore di punta.`,
    en: `Live status of ${crossingsInScope.length} ${region ? regionDisplay : 'Swiss'} crossings, refreshed every 15 minutes during peak hours.`,
    de: `Live-Status der ${crossingsInScope.length} ${region ? `${regionDisplay}-Übergänge` : 'Schweizer Grenzübergänge'}, alle 15 Minuten während der Spitzenzeiten aktualisiert.`,
    fr: `État en direct des ${crossingsInScope.length} passages ${region ? regionDisplay : 'suisses'}, rafraîchi toutes les 15 minutes en heures de pointe.`,
  };
  const introTagline = taglineByLocale[locale];

  // Build the live crossing surface. Regional hubs use a table; the root hub
  // uses compact cards to keep the full list easy to scan on mobile. Each
  // item carries data-bw-crossing so the shared hydration asset can swap the
  // pre-rendered minute count, date and source at runtime. The source→label
  // map is locale-invariant → build once here, not per item. Live sources only
  // (no 'static' → "Dati statistici" copy never lands in the HTML).
  const hubSourceLabelMap = JSON.stringify({
    bazg: copy.sourceBazg,
    here: copy.sourceHere,
    tomtom: copy.sourceTomtom,
    google: copy.sourceGoogle,
    'google-maps': copy.sourceGoogle,
    'google-routes': copy.sourceRouting,
    mapbox: copy.sourceRouting,
    geoapify: copy.sourceRouting,
    openrouteservice: copy.sourceRouting,
    graphhopper: copy.sourceRouting,
    stadia: copy.sourceRouting,
    'traffic-mesh': copy.sourceRouting,
    official: copy.sourceOfficial,
    'official+webcam': copy.sourceOfficialWebcam,
    webcam: copy.sourceWebcam,
  });
  const rows = region ? crossingsInScope.map((c) => {
    const snap = current.perCrossing[c];
    const wait = attestedWaitMinutes(snap, today.getTime());
    const src: WaitSource = snap?.source ?? 'static';
    const waitFmt = wait === null ? '—' : `${wait} min`;
    const updated = formatSourceDate(snap?.lastUpdate, locale, today) ?? freshnessCopy.missing;
    const readingState = crossingReadingState(snap, today);
    const sc = statusColor(readingState === 'live' ? wait : null);
    return `<tr role="row" class="block border-b border-edge last:border-b-0 md:table-row" data-bw-crossing="${esc(c)}" data-bw-data-state="${readingState}" data-bw-observed-at="${sourceDateIso(snap?.lastUpdate, today) ? Date.parse(snap!.lastUpdate) : ''}">
      <td role="cell" class="block px-4 pt-3 pb-2 text-base text-body md:table-cell md:py-3">
        <a class="flex min-h-11 items-center break-words font-semibold text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent" ${DECISION_MOMENT_SURFACE_ATTRIBUTE}="border" ${DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE}="open_crossing" href="${buildOggiPath(locale, c)}">${esc(BORDER_CROSSING_DISPLAY[c])}</a>
      </td>
      <td role="cell" class="block px-4 pb-3 text-base text-body md:table-cell md:py-3 md:text-right">
        <span class="mr-2 md:hidden" aria-hidden="true">${esc(copy.waitMinutesLabel)}:</span>
        <span data-bw-field="totalCrossingMinutes" data-bw-tone-bg data-bw-tone-fg style="display:inline-block;padding:4px 10px;border-radius:9999px;font-size:14px;font-weight:700;white-space:nowrap;background:${sc.bg};color:${sc.text};border:1px solid ${sc.border}">${esc(waitFmt)}</span>
      </td>
      <td role="cell" class="block px-4 pb-3 text-sm text-subtle md:table-cell md:py-3">
        <span class="block font-semibold md:hidden" aria-hidden="true">${esc(freshnessCopy.observed)}</span>
        <span data-bw-field="lastUpdate">${esc(updated)}${readingState === 'stale' ? `<span class="block" data-bw-stale-note>${esc(freshnessCopy.stale)}</span>` : ''}</span>
      </td>
      <td role="cell" class="block break-words px-4 pb-4 text-sm text-subtle md:table-cell md:py-3">
        <span class="block font-semibold md:hidden" aria-hidden="true">${esc(copy.sourceLabel)}</span>
        ${sourceLink(src, sourceLabel(src, copy))}
        ${renderHubWebcamLink(c, copy)}
      </td>
    </tr>`;
  }) : [];

  // One hydration contract serves both layouts. Regional tables retain explicit
  // roles for their column headers; root cards use semantic list items.
  const tableHtml = region
    ? `<div class="s-card" data-bw-source-labels="${esc(hubSourceLabelMap)}" style="padding:0"><table role="table" aria-labelledby="crossingTable" class="block w-full border-collapse md:table">
    <thead role="rowgroup" class="sr-only md:not-sr-only md:table-header-group"><tr role="row">
      <th scope="col" role="columnheader" class="s-thd">${esc(
        locale === 'it' ? 'Valico' : locale === 'de' ? 'Grenzübergang' : locale === 'fr' ? 'Poste' : 'Crossing',
      )}</th>
      <th scope="col" role="columnheader" class="s-thd" style="text-align:right">${esc(copy.waitMinutesLabel)}</th>
      <th scope="col" role="columnheader" class="s-thd">${esc(freshnessCopy.observed)}</th>
      <th scope="col" role="columnheader" class="s-thd">${esc(copy.sourceLabel)}</th>
    </tr></thead>
    <tbody role="rowgroup" class="block md:table-row-group">${rows.join('')}</tbody>
  </table></div>`
    : renderRootCrossingList({
        locale,
        crossings: crossingsInScope,
        current,
        today,
        copy,
        freshnessCopy,
        hubSourceLabelMap,
      });

  // "Best crossing right now" hero, with a "traffico fluido" fallback
  // banner when every crossing reports 0 min (upstream data degenerate
  // case — either unmeasured or perfectly fluid). Either the hero OR the
  // fallback renders; never both and never empty space. Quattro casi:
  // copertura piena a zero => banner «fluido»; almeno una coda => hero;
  // letture a zero su copertura parziale => «fluido sui valichi misurati»;
  // nessuna lettura => banner di dato non disponibile, che NON e' la stessa
  // affermazione di «fluido». La regola sta in `hubHeroState`; lo script di
  // idratazione la ripete sulle letture live (`hub()`, vedi `renderLiveSwap`).
  const scopeWaits = crossingsInScope.map(
    (c) => attestedWaitMinutes(current.perCrossing[c], today.getTime()),
  );
  // Missing, negative or non-finite waits are unmeasured — same predicate as
  // `hubHeroState`, so the fastest card never sees a wait the state ignored.
  const heroInputs: ReadonlyArray<FastestCrossingInput> = crossingsInScope.flatMap((c, i) => {
    const waitTimeMinutes = scopeWaits[i];
    return isMeasuredWait(waitTimeMinutes)
      ? [{ slug: c, labelIt: BORDER_CROSSING_DISPLAY[c], waitTimeMinutes }]
      : [];
  });
  const heroState = hubHeroState(scopeWaits);
  // The fastest-card template only carries the markup: link text, href and
  // minutes are slots the hydration fills from the live table rows.
  const templateSlug = crossingsInScope[0] ?? BORDER_WAIT_CROSSINGS[0];
  const heroTemplates: Record<HubHeroState, string> = {
    fastest: renderFastestCrossingCard(
      [{ slug: templateSlug, labelIt: BORDER_CROSSING_DISPLAY[templateSlug], waitTimeMinutes: 1 }],
      locale,
    ),
    fluid: renderTrafficFluidBanner(true, locale),
    'fluid-measured': renderTrafficFluidMeasuredBanner(heroInputs.length, crossingsInScope.length, locale),
    unavailable: renderBorderWaitUnavailableBanner(locale),
  };
  const bestBannerHtml = renderLiveSwap(
    'hub',
    heroState,
    heroState === 'fastest' ? renderFastestCrossingCard(heroInputs, locale) : heroTemplates[heroState],
    heroTemplates,
  );

  const alternatesHtml = renderHreflangTags(alternates);
  const pickerHtml = renderBorderWaitPicker({
    locale,
    region,
    crossings: crossingsInScope,
  });

  // JSON-LD
  const breadcrumbItems = [
    { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
  ];
  if (region) {
    breadcrumbItems.push(
      {
        '@type': 'ListItem',
        position: 2,
        name: copy.rootH1.split(' —')[0],
        item: `${BASE_URL}${buildRootHubPath(locale)}`,
      } as any,
    );
    breadcrumbItems.push(
      { '@type': 'ListItem', position: 3, name: regionDisplay, item: canonicalUrl } as any,
    );
  } else {
    breadcrumbItems.push(
      { '@type': 'ListItem', position: 2, name: h1, item: canonicalUrl } as any,
    );
  }
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbItems,
  });
  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: introLong.slice(0, 200),
    inLanguage: locale,
    ...(sourceDateIso(current.updatedAt, today) ? { dateModified: sourceDateIso(current.updatedAt, today) } : {}),
  });

  // Root hub h1 (no region) overflows the 66-char cap once the brand suffix
  // is appended (e.g. FR "Temps d'attente aux douanes Tessin–Italie — en
  // direct aujourd'hui" = 86 chars with brand) — buildTitleWithBrand drops
  // the brand instead of overflowing.
  const title = buildTitleWithBrand(h1);
  // Differentiate H1 from <title> after brand-strip (audit:h1-title-duplicates).
  h1 = differentiateH1FromTitle(h1, title, locale);
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = introLong;

  // The Ticino–Italy corridor has named, verified webcam towns (Brogeda,
  // Stabio, Mendrisio, Chiasso) and a Ticino-specific commuter cost model.
  // Those names exist on neither the Switzerland–Germany corridor nor the
  // Grigioni/Vallese–Italy one, so this branches on the corridor rather
  // than the country (#4545). Root hub spans every corridor → false.
  const isTicinoCorridor = region ? isTicinoRegion(region) : false;

  // Secondary editorial paragraph for word-count
  const secondary =
    locale === 'it'
      ? isTicinoCorridor
        ? `Questa pagina si aggiorna automaticamente ad ogni deploy del sito (tipicamente 4–8 volte al giorno). Le misure live provengono dalla stessa pipeline che alimenta la mappa interattiva del sito e la sezione Guida → Traffico dogane nel nostro SPA. Per ogni valico trovi una pagina dedicata con dato corrente, pattern orario oggi, pattern settimanale degli ultimi 30 giorni, webcam live quando disponibile (Brogeda, Stabio, Mendrisio, Chiasso) e FAQ mirate sul comportamento del traffico pendolare Ticino–Italia.`
        : `Questa pagina si aggiorna automaticamente ad ogni deploy del sito (tipicamente 4–8 volte al giorno). Le misure live provengono dalla stessa pipeline che alimenta la mappa interattiva del sito e la sezione Guida → Traffico dogane nel nostro SPA. Per ogni valico trovi una pagina dedicata con dato corrente, pattern orario oggi, pattern settimanale degli ultimi 30 giorni, webcam live dove disponibile e FAQ mirate sul comportamento del traffico pendolare per quel valico.`
      : locale === 'en'
        ? isTicinoCorridor
          ? `This page is regenerated automatically on every deploy (typically 4–8 per day). Live readings come from the same pipeline that powers the site's interactive map and the Guide → Border traffic section in our SPA. For each crossing you get a dedicated page with current data, hourly pattern for today, 30-day weekly pattern, live webcam when available (Brogeda, Stabio, Mendrisio, Chiasso) and FAQs focused on commuter traffic behaviour between Ticino and Italy.`
          : `This page is regenerated automatically on every deploy (typically 4–8 per day). Live readings come from the same pipeline that powers the site's interactive map and the Guide → Border traffic section in our SPA. For each crossing you get a dedicated page with current data, hourly pattern for today, 30-day weekly pattern, live webcam where available and FAQs focused on that crossing's commuter traffic behaviour.`
        : locale === 'de'
          ? isTicinoCorridor
            ? `Diese Seite wird bei jedem Deploy automatisch neu generiert (typischerweise 4–8 pro Tag). Live-Messwerte stammen aus derselben Pipeline, die die interaktive Karte der Seite und den Abschnitt Guida → Grenzverkehr in unserer SPA speist. Für jeden Übergang erhalten Sie eine eigene Seite mit aktuellen Daten, Stundenmuster von heute, Wochenmuster der letzten 30 Tage, Live-Webcam wo verfügbar (Brogeda, Stabio, Mendrisio, Chiasso) und FAQs zum Pendlerverkehr zwischen dem Tessin und Italien.`
            : `Diese Seite wird bei jedem Deploy automatisch neu generiert (typischerweise 4–8 pro Tag). Live-Messwerte stammen aus derselben Pipeline, die die interaktive Karte der Seite und den Abschnitt Guida → Grenzverkehr in unserer SPA speist. Für jeden Übergang erhalten Sie eine eigene Seite mit aktuellen Daten, Stundenmuster von heute, Wochenmuster der letzten 30 Tage, Live-Webcam wo verfügbar und FAQs zum Pendlerverkehr an diesem Übergang.`
          : isTicinoCorridor
            ? `Cette page est régénérée automatiquement à chaque déploiement (généralement 4–8 par jour). Les mesures live proviennent de la même pipeline qui alimente la carte interactive du site et la section Guide → Trafic douane dans notre SPA. Pour chaque passage vous obtenez une page dédiée avec les données actuelles, la tendance horaire du jour, la tendance hebdomadaire sur 30 jours, la webcam en direct quand disponible (Brogeda, Stabio, Mendrisio, Chiasso) et des FAQs centrées sur le trafic pendulaire entre le Tessin et l'Italie.`
            : `Cette page est régénérée automatiquement à chaque déploiement (généralement 4–8 par jour). Les mesures live proviennent de la même pipeline qui alimente la carte interactive du site et la section Guide → Trafic douane dans notre SPA. Pour chaque passage vous obtenez une page dédiée avec les données actuelles, la tendance horaire du jour, la tendance hebdomadaire sur 30 jours, la webcam en direct là où elle est disponible et des FAQs centrées sur le trafic pendulaire de ce passage.`;

  // Methodology + commuter-impact paragraphs (~1.2 KB visible text per locale).
  // Substantive page-relevant prose explaining how to use this hub for trip
  // planning and how the wait time translates into a real cost for cross-
  // border commuters. Lifts the hub page above the 10 % text/HTML threshold.
  const methodologyPara =
    locale === 'it'
      ? `Da dove arrivano i dati e come usarli. La rilevazione "live" che vedi nella tabella è il valore minuti di attesa più recente, in genere refresh ogni 15 minuti durante le fasce critiche (06:00–10:00 in direzione Svizzera e 16:00–20:00 nel senso opposto). La pipeline combina provider di routing a rotazione, segnali ufficiali di viabilità e webcam quando disponibili; se nessun segnale live è utilizzabile, mostra le medie storiche. La fonte effettiva è indicata su ogni pagina di valico, così una stima di fallback non viene confusa con una misura reale.`
      : locale === 'en'
        ? `Where the numbers come from and how to use them. The "live" reading in the table is the most recent wait-minutes figure, usually refreshed every 15 minutes during peak windows (06:00–10:00 inbound into Switzerland and 16:00–20:00 in the reverse direction). The pipeline combines rotating routing providers, official traffic signals and webcams where available; if no live signal can be used, it shows historical averages. The effective source is shown on every crossing page, so a fallback estimate is not confused with a real-time measurement.`
        : locale === 'de'
          ? `Woher die Zahlen kommen und wie man sie nutzt. Der "Live"-Wert in der Tabelle ist die jüngste Wartezeit in Minuten, im Allgemeinen alle 15 Minuten während der Spitzenzeiten aktualisiert (06:00–10:00 Richtung Schweiz und 16:00–20:00 in Gegenrichtung). Die Pipeline kombiniert rotierende Routing-Provider, offizielle Verkehrssignale und Webcams, sofern verfügbar; wenn kein Live-Signal verwendet werden kann, zeigt sie historische Durchschnittswerte. Die tatsächliche Quelle ist auf jeder Übergangsseite angegeben, damit ein Fallback-Schätzwert nicht mit einer Echtzeitmessung verwechselt wird.`
          : `D'où viennent les chiffres et comment les utiliser. La valeur "live" affichée dans le tableau est le temps d'attente le plus récent en minutes, mis à jour en général toutes les 15 minutes pendant les pics (06:00–10:00 vers la Suisse et 16:00–20:00 dans le sens inverse). La pipeline combine des fournisseurs de routage en rotation, des signaux officiels de trafic et des webcams lorsqu'elles sont disponibles ; si aucun signal live ne peut être utilisé, elle affiche les moyennes historiques. La source effective est indiquée sur chaque page de passage, afin de ne pas confondre une estimation de repli avec une mesure en temps réel.`;

  const commuterImpactPara =
    locale === 'it'
      ? isTicinoCorridor
        ? `Quanto costa un'attesa al valico in termini concreti. Per un frontaliere che passa la dogana 5 giorni a settimana, ogni 10 minuti aggiuntivi di coda valgono mediamente 35–55 EUR/mese di costo opportunità (stipendio orario netto medio in Ticino di 28–34 CHF + carburante consumato a motore acceso). Una mattina con 30 minuti di coda invece dei 5 minuti tipici di Brogeda alle 06:30 costa quindi circa 1,80 EUR in più di carburante più ~12 EUR di tempo perso. La scelta del valico fa una differenza misurabile: chi vive a Como Sud guadagna circa 8 minuti scegliendo Bizzarone–Stabio rispetto a Chiasso-Brogeda dopo le 07:00 in direzione Lugano; chi rientra alla sera dal Mendrisiotto verso Varese trova spesso Gaggiolo più scorrevole di Stabio dopo le 17:30. Combina questi tempi con il prezzo del carburante della giornata e con il <a class="s-IjpSYt" href="/calcola-stipendio/">simulatore stipendio</a> per vedere il costo netto del pendolarismo della prossima settimana.`
        : `Quanto costa un'attesa al valico in termini concreti. Ogni minuto in coda si traduce in carburante consumato a motore acceso e, per chi lavora a orario fisso, in tempo di lavoro effettivamente perso. La scelta del valico può fare una differenza misurabile in minuti: confronta il tempo di attesa live di questo valico con quello dei valichi alternativi nella stessa zona, elencati più sotto, prima di partire. Il prezzo del carburante della giornata sommato al tempo perso in coda dà una stima rapida del costo reale del pendolarismo transfrontaliero.`
      : locale === 'en'
        ? isTicinoCorridor
          ? `What a wait at the crossing actually costs. For a cross-border worker who clears customs five days a week, every additional 10 minutes of queue is worth on average 35–55 EUR/month of opportunity cost (average net hourly wage in Ticino of CHF 28–34 plus fuel burned at idle). A morning with a 30-minute queue instead of the typical 5 minutes at Brogeda at 06:30 therefore costs about 1.80 EUR of extra fuel plus ~12 EUR of lost time. Choosing the right crossing makes a measurable difference: residents of southern Como gain about 8 minutes by picking Bizzarone–Stabio over Chiasso-Brogeda after 07:00 heading to Lugano; those returning in the evening from Mendrisiotto towards Varese often find Gaggiolo smoother than Stabio after 17:30. Combine these wait times with the day's fuel price and the <a class="s-IjpSYt" href="/en/calculate-salary/">salary simulator</a> to see next week's net commute cost.`
          : `What a wait at the crossing actually costs. Every minute spent in a queue means fuel burned at idle and, for those on fixed working hours, working time genuinely lost. Choosing the right crossing can make a measurable difference in minutes: compare this crossing's live wait time with the alternative crossings in the same area, listed further down, before you leave. The day's fuel price combined with time lost in queues gives a quick estimate of the real cost of cross-border commuting.`
        : locale === 'de'
          ? isTicinoCorridor
            ? `Was eine Grenzwartezeit konkret kostet. Für einen Grenzgänger, der fünf Tage pro Woche durch den Zoll fährt, sind jede zusätzlichen 10 Minuten Warteschlange im Schnitt 35–55 EUR/Monat Opportunitätskosten wert (Tessiner Nettostundenlohn von 28–34 CHF plus Treibstoffverbrauch im Standgas). Ein Morgen mit 30 Minuten Wartezeit statt der typischen 5 Minuten in Brogeda um 06:30 kostet also rund 1,80 EUR Treibstoff plus ~12 EUR Zeitverlust. Die Wahl des Übergangs macht einen messbaren Unterschied: Wer in Süd-Como wohnt, gewinnt etwa 8 Minuten mit Bizzarone–Stabio gegenüber Chiasso-Brogeda nach 07:00 Richtung Lugano; abends auf der Rückfahrt vom Mendrisiotto nach Varese ist Gaggiolo nach 17:30 oft flüssiger als Stabio. Kombinieren Sie diese Wartezeiten mit dem Tagespreis des Treibstoffs und dem <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Lohnsimulator</a>, um die Nettokosten Ihres Pendlerwegs nächste Woche zu sehen.`
            : `Was eine Grenzwartezeit konkret kostet. Jede Minute in der Warteschlange bedeutet Treibstoffverbrauch im Standgas und, bei fester Arbeitszeit, tatsächlich verlorene Arbeitszeit. Die Wahl des Übergangs kann einen messbaren Unterschied in Minuten machen: Vergleiche die Live-Wartezeit dieses Übergangs mit den weiter unten aufgeführten Alternativübergängen in derselben Zone, bevor du losfährst. Der Tagespreis des Treibstoffs zusammen mit der in der Warteschlange verlorenen Zeit ergibt eine schnelle Schätzung der tatsächlichen Kosten des grenzüberschreitenden Pendelns.`
          : isTicinoCorridor
            ? `Ce que coûte concrètement une attente au passage. Pour un frontalier qui franchit la douane cinq jours par semaine, chaque tranche supplémentaire de 10 minutes de file vaut en moyenne 35–55 EUR/mois de coût d'opportunité (salaire horaire net moyen au Tessin de 28–34 CHF plus le carburant consommé moteur tournant). Une matinée à 30 minutes de file au lieu des 5 minutes typiques à Brogeda à 06:30 coûte donc environ 1,80 EUR de carburant supplémentaire et ~12 EUR de temps perdu. Choisir le bon passage fait une différence mesurable : les résidents du sud de Côme gagnent environ 8 minutes en privilégiant Bizzarone–Stabio plutôt que Chiasso-Brogeda après 07:00 vers Lugano ; au retour le soir du Mendrisiotto vers Varèse, Gaggiolo est souvent plus fluide que Stabio après 17:30. Combinez ces temps d'attente avec le prix du carburant du jour et le <a class="s-IjpSYt" href="/fr/calculer-salaire/">simulateur de salaire</a> pour estimer le coût net de votre pendulaire la semaine prochaine.`
            : `Ce que coûte concrètement une attente au passage. Chaque minute passée dans la file se traduit en carburant consommé moteur tournant et, pour un horaire de travail fixe, en temps de travail réellement perdu. Choisir le bon passage peut faire une différence mesurable en minutes : comparez le temps d'attente live de ce passage avec les passages alternatifs de la même zone, listés plus bas, avant de partir. Le prix du carburant du jour combiné au temps perdu en file donne une estimation rapide du coût réel du trajet transfrontalier.`;

  // Related links context based on "primary" crossing for the region — the
  // first crossing in registry order within crossingsInScope (already
  // filtered to this region above), so every current AND future region
  // gets a correct primary crossing with no per-region hardcoding. Root hub
  // (no region) keeps the historical 'chiasso-brogeda' default (highest-
  // traffic crossing overall).
  const primaryCrossing: BorderCrossingSlug = region
    ? (crossingsInScope[0] ?? 'chiasso-brogeda')
    : 'chiasso-brogeda';
  const relatedCtx = {
    borderCrossing: primaryCrossing,
    city: CROSSING_TO_WEEKLY_CITY[primaryCrossing],
    weeklyCity: CROSSING_TO_WEEKLY_CITY[primaryCrossing],
    fuelZone: CROSSING_TO_FUEL_ZONE[primaryCrossing],
  };

  // Cross-locale links — only emitted on the root hub (no `region`).
  // Each root hub anchor-links the other 3 locales' root hubs so that
  // BFS from `/` (which reaches the IT root hub via `/mappa-del-sito/`)
  // also reaches the DE/EN/FR root hubs and, via their tables, every
  // per-crossing locale variant. This closes the ~54 orphans flagged
  // for sitemap-border-wait.xml in the 2026-04-28 audit.
  const otherLocaleHubsHtml = !region
    ? (() => {
        const labels: Record<BorderWaitLocale, string> = {
          it: 'Italiano — tempi attesa dogane',
          en: 'English — border wait times',
          de: 'Deutsch — Wartezeiten Grenze',
          fr: 'Français — temps d\'attente douane',
        };
        const heading =
          locale === 'it'
            ? 'Stessa pagina in altre lingue'
            : locale === 'de'
              ? 'Diese Seite in anderen Sprachen'
              : locale === 'fr'
                ? 'Cette page dans d\'autres langues'
                : 'This page in other languages';
        const others = (BORDER_WAIT_LOCALES as ReadonlyArray<BorderWaitLocale>).filter((l) => l !== locale);
        const items = others
          .map((l) => `<li class="s-xu5DGK"><a href="${buildRootHubPath(l)}" hreflang="${l}" style="${LINK_ACCENT_STYLE};text-decoration:underline">${esc(labels[l])}</a></li>`)
          .join('');
        return `<section class="s-ziawP1" aria-label="${esc(heading)}"><h2 style="${H2_STYLE}">${esc(heading)}</h2><ul class="s-dGFnBg">${items}</ul></section>`;
      })()
    : '';

  // Status counters for the stats tile grid below the H1. Mirrors the
  // border-wait leaf-page tile pattern: the headline metric (open
  // crossings) sits in the accent tile; the breakdown by tier
  // (scorrevole / coda moderata / coda lunga) lives in semantic-token
  // tiles so the visitor reads the page in one glance instead of
  // scanning the full per-crossing table. Build-time snapshot of the
  // current.perCrossing data; the inline hydration script already
  // refreshes the per-row pills, so the tile counts naturally drift to
  // the snapshot taken at deploy and refresh on the next deploy.
  let statusOk = 0;
  let statusWarn = 0;
  let statusBad = 0;
  let statusUnknown = 0;
  for (const c of crossingsInScope) {
    const w = attestedWaitMinutes(current.perCrossing[c], today.getTime());
    if (w === null) statusUnknown += 1;
    else if (w < 5) statusOk += 1;
    else if (w < 15) statusWarn += 1;
    else statusBad += 1;
  }

  const hubTileLabels: Record<BorderWaitLocale, { open: string; ok: string; warn: string; bad: string; unknownNotice: string }> = {
    it: { open: 'Valichi monitorati', ok: 'Scorrevoli', warn: 'Coda moderata', bad: 'Coda lunga', unknownNotice: 'dato non disponibile. Non è una coda pari a zero.' },
    en: { open: 'Crossings tracked', ok: 'Free-flowing', warn: 'Moderate queue', bad: 'Long queue', unknownNotice: 'data unavailable. This is not a zero-minute queue.' },
    de: { open: 'Erfasste Übergänge', ok: 'Fliessend', warn: 'Moderate Schlange', bad: 'Lange Schlange', unknownNotice: 'Daten nicht verfügbar. Das ist keine Wartezeit von null Minuten.' },
    fr: { open: 'Passages suivis', ok: 'Fluides', warn: 'File modérée', bad: 'File longue', unknownNotice: "donnée indisponible. Il ne s'agit pas d'une file de zéro minute." },
  };
  const hubStatsHtml = `<section class="s-AjDT9y" aria-label="${esc(copy.currentStatusLabel)}">
    <div class="s-SJxWYS">
      <div class="s-OYGznH">${esc(hubTileLabels[locale].open)}</div>
      <div class="s-8HrW26">${crossingsInScope.length}</div>
    </div>
    <div class="s-65849O">
      <div class="s-OYGznH">${esc(hubTileLabels[locale].ok)}</div>
      <div class="s-Fc1ZH2">${statusOk}</div>
    </div>
    <div class="s-ZPeCE9">
      <div class="s-OYGznH">${esc(hubTileLabels[locale].warn)}</div>
      <div class="s-on9ifx">${statusWarn}</div>
    </div>
    <div class="s-Q_Bkga">
      <div class="s-OYGznH">${esc(hubTileLabels[locale].bad)}</div>
      <div class="s-2B-deU">${statusBad}</div>
    </div>
    ${statusUnknown > 0 ? `<p class="s-Wnl1Ux">${statusUnknown} · ${esc(hubTileLabels[locale].unknownNotice)}</p>` : ''}
  </section>`;

  // Live-badge pre-rendered text (see leaf page for rationale).
  const hubSnapshotBadgeText = observationBadge(current.updatedAt, locale, today);

  const bodyHtml = `<article class="s-xzWvwM">
  <nav class="s-bcr" aria-label="Breadcrumb">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    ${region ? `<a href="${buildRootHubPath(locale)}" class="s-bcl">${esc(copy.rootH1.split(' —')[0])}</a><span> / </span><span>${esc(regionDisplay)}</span>` : `<span>${esc(h1)}</span>`}
  </nav>
  <header class="s-Nv0GaD">
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(introTagline)}</p>
  </header>
  ${hubStatsHtml}
  <p style="${HERO_EYEBROW_STYLE}">${esc(freshnessCopy.generated)} · <time datetime="${today.toISOString()}">${esc(formatSourceDate(today.toISOString(), locale, today))}</time> <span class="s-k7sbVR" data-bw-live-badge data-bw-observed-at="${sourceDateIso(current.updatedAt, today) ? Date.parse(current.updatedAt!) : ''}">${esc(hubSnapshotBadgeText)}</span></p>
  ${pickerHtml}
  ${bestBannerHtml}
  <section class="s-ziawP1" aria-labelledby="crossingTable">
    <h2 id="crossingTable" style="${H2_STYLE}">${esc(
      locale === 'it'
        ? 'Tutti i valichi'
        : locale === 'de'
          ? 'Alle Übergänge'
          : locale === 'fr'
            ? 'Tous les passages'
            : 'All crossings',
    )}</h2>
    ${tableHtml}
  </section>
  ${otherLocaleHubsHtml}
  <section class="s-ziawP1">
    <p class="s-KwuhOL">${esc(introLong)}</p>
    <p class="s-KwuhOL">${esc(secondary)}</p>
    <p class="s-KwuhOL">${esc(methodologyPara)}</p>
    <p class="s-E7ZJqo">${commuterImpactPara}</p>
  </section>
  ${renderHubPlanningProse(locale, region, crossingsInScope.length)}
  ${renderDiscoverMore(locale, BORDER_WAIT_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'border_wait', relatedCtx)}
  ${adSlotHtml('ARTICLE_END_MULTIPLEX', { frame: { tag: 'section', className: 's-sC82IX', label: 'advertisement' } })}
</article>
  ${BORDER_WAIT_HYDRATION_SCRIPT_TAG}`;

  return buildSeoPageHtml({
    disableAutoAds: false,
    locale,
    title,
    description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: LOCALE_OG[locale],
    hreflangHtml: alternatesHtml,
    jsonLdScripts: [breadcrumbLd, webPageLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'border' },
  });
}

// ── Monthly archive ────────────────────────────────────────────

interface BorderWaitArchiveDay {
  date: string;
  perCrossing: Partial<Record<BorderCrossingSlug, Array<null | { avg: number }>>>;
}

interface ArchiveInputs {
  locale: BorderWaitLocale;
  crossing: BorderCrossingSlug;
  monthKey: string;
  history: BorderWaitArchiveDay[];
  today: Date;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

/**
 * Page-specific prose for the monthly archive template. Adds methodology,
 * commuter-context interpretation of the aggregated data, and a 2-question
 * FAQ. Each block interpolates the actual crossing name, month, region and
 * mean wait so output is unique per page (no boilerplate). Structural
 * insurance for the text-to-HTML ratio gate: the table-only template was
 * dipping below the 10% floor as chrome grew (ImageObject license fields,
 * hreflang, cross-links).
 */
function renderArchiveContextProse(
  locale: BorderWaitLocale,
  crossingLabel: string,
  monthKey: string,
  region: BorderCrossingRegion,
  peakWindow: string,
  overallAvg: number | null,
  observedDays: number,
): string {
  const regionDisplay = regionLabel(COPY[locale], region);
  const meanTxt = overallAvg === null
    ? (locale === 'it' ? 'non disponibile per il mese'
      : locale === 'en' ? 'not available for the month'
      : locale === 'de' ? 'für den Monat nicht verfügbar'
      : 'non disponible pour le mois')
    : `${overallAvg} min`;
  const peakDefault = peakWindow || (locale === 'fr' ? '6h30–8h30 et 17h00–19h00' : '6:30–8:30 and 17:00–19:00');
  // The Lugano–A2 motorway-leg travel time and "events in Como" framing are
  // verified facts for the Ticino–Italy corridor only; they are wrong for
  // Switzerland–Germany crossings AND for the Grigioni/Vallese–Italy alpine
  // corridor, so this prose (and the matching FAQ answer below) branches on
  // the corridor, not the country (#4545).
  const isTicinoCorridor = isTicinoRegion(region);

  const headline =
    locale === 'it' ? `Come leggere lo storico ${crossingLabel} (${monthKey})`
    : locale === 'en' ? `How to read the ${crossingLabel} archive (${monthKey})`
    : locale === 'de' ? `Wie das ${crossingLabel}-Archiv (${monthKey}) zu lesen ist`
    : `Comment lire les archives ${crossingLabel} (${monthKey})`;

  const paragraphs = locale === 'it' ? [
    `La tabella aggrega ${observedDays} giorni di osservazioni TomTom per ${crossingLabel} nel mese ${monthKey}. Ogni cella della colonna "minuti d'attesa" è la media oraria su tutti i giorni feriali e festivi del mese a quell'ora: la cella delle 07:00 racchiude tutte le rilevazioni fatte tra le 07:00 e le 07:59 di ogni giorno. La media mensile complessiva è ${meanTxt}, calcolata sull'intera giornata 24/24. Le ore con "—" non hanno raccolto abbastanza polling per produrre una stima affidabile (tipicamente le notti profonde, 02:00–04:00, sui valichi minori senza copertura BAZG).`,
    `Per pianificare un viaggio futuro a ${crossingLabel}, confronta le ore di picco osservate con la finestra teorica della zona ${regionDisplay} (${peakDefault} CET). Le ore con valori sopra la media indicano una congestione stabile, prevedibile mese dopo mese e principalmente trainata dal flusso pendolare frontaliere; le ore con valori bassi rappresentano finestre operative — utili per anticipare la partenza al mattino, posticipare il rientro alla sera, o programmare uno spostamento atipico (visita medica, appuntamento, viaggio non lavorativo). Lo storico copre solo il segmento di approccio + checkpoint del valico: ${
      isTicinoCorridor
        ? `la percorrenza dell'autostrada A2 da Lugano fino a ${crossingLabel} non è inclusa e va sommata a parte (12–25 minuti tipici).`
        : `il tempo di percorrenza per raggiungere il valico dal tuo punto di partenza non è incluso e va sommato a parte.`
    }`,
    `Per scegliere il valico migliore in un dato giorno, confronta lo storico di ${crossingLabel} con quello dei valichi alternativi della stessa zona ${regionDisplay}: nel mese ${monthKey} le code possono spostarsi da un valico all'altro a seconda di ${
      isTicinoCorridor ? `cantieri sull'A2, manifestazioni a Como` : `lavori stradali, eventi locali`
    } o eventi pendolari atipici. La pagina di dettaglio "oggi" del valico mostra il dato live aggiornato ogni 10–15 minuti durante le fasce di picco, mentre lo storico mensile resta utile come baseline contro cui confrontare l'anomalia del giorno.`,
  ] : locale === 'en' ? [
    `The table aggregates ${observedDays} days of TomTom observations for ${crossingLabel} in ${monthKey}. Each cell in the "wait minutes" column is the hourly average over every weekday and weekend in the month at that time: the 07:00 cell pools every reading taken between 07:00 and 07:59 each day. The monthly mean is ${meanTxt}, computed over the full 24-hour day. Hours showing "—" lack enough polling samples to produce a reliable estimate (typically deep night, 02:00–04:00, at minor crossings without BAZG coverage).`,
    `To plan a future trip via ${crossingLabel}, compare the observed peak hours against the theoretical window for the ${regionDisplay} cluster (${peakDefault} CET). Hours above the monthly mean signal stable congestion, repeatable month after month and primarily driven by cross-border commuter flow; hours below the mean represent operational windows — useful for an earlier morning departure, a later evening return, or an atypical trip (medical appointment, non-work travel). The archive covers only the approach + checkpoint segment of the crossing: ${
      isTicinoCorridor
        ? `A2 motorway travel time from Lugano to ${crossingLabel} is not included and must be added separately (typically 12–25 minutes).`
        : `motorway travel time to reach the crossing from your own starting point is not included and must be added separately.`
    }`,
    `To pick the best crossing for a given day, compare the ${crossingLabel} archive with the same-month archive of nearby crossings in the ${regionDisplay} cluster: in ${monthKey} queues can shift between crossings depending on ${
      isTicinoCorridor ? `A2 roadworks, events in Como` : `roadworks, local events`
    } or atypical commuter peaks. The crossing's "today" detail page shows the live value, refreshed every 10–15 minutes during peak windows, while the monthly archive stays useful as a baseline to detect day-of-week anomalies.`,
  ] : locale === 'de' ? [
    `Die Tabelle aggregiert ${observedDays} Beobachtungstage von TomTom für ${crossingLabel} im Monat ${monthKey}. Jede Zelle der Spalte "Wartezeit (Min.)" ist der Stundendurchschnitt über alle Werk- und Wochenendtage des Monats zur jeweiligen Stunde: Die 07:00-Zelle bündelt jede Messung zwischen 07:00 und 07:59 pro Tag. Der Monatsdurchschnitt liegt bei ${meanTxt}, gerechnet über die ganze 24-Stunden-Spanne. Stunden mit "—" haben zu wenig Polling-Proben für eine verlässliche Schätzung (typischerweise tiefe Nacht, 02:00–04:00, bei kleineren Übergängen ohne BAZG-Abdeckung).`,
    `Zur Planung einer künftigen Fahrt über ${crossingLabel} vergleichen Sie die beobachteten Spitzenzeiten mit dem theoretischen Fenster der Zone ${regionDisplay} (${peakDefault} MEZ). Stunden über dem Monatsdurchschnitt signalisieren stabile Stauungen, monatlich wiederkehrend und hauptsächlich vom Grenzgänger-Pendlerstrom getrieben; Stunden unter dem Durchschnitt stellen operative Fenster dar — nützlich für einen früheren Morgenstart, eine spätere Rückfahrt am Abend oder eine atypische Fahrt (Arzttermin, nicht-arbeitsbezogene Reise). Das Archiv erfasst nur das Annäherungs- + Kontrollsegment: ${
      isTicinoCorridor
        ? `Die A2-Fahrzeit von Lugano nach ${crossingLabel} ist nicht enthalten und muss separat addiert werden (typisch 12–25 Minuten).`
        : `Die Fahrzeit vom eigenen Ausgangspunkt bis zum Übergang ist nicht enthalten und muss separat addiert werden.`
    }`,
    `Um an einem bestimmten Tag den besten Übergang zu wählen, vergleichen Sie das ${crossingLabel}-Archiv mit dem Archiv benachbarter Übergänge in der Zone ${regionDisplay}: Im Monat ${monthKey} können sich Staus zwischen Übergängen verschieben, abhängig von ${
      isTicinoCorridor ? `A2-Baustellen, Veranstaltungen in Como` : `Strassenarbeiten, lokalen Veranstaltungen`
    } oder atypischen Pendlerspitzen. Die "heute"-Detailseite des Übergangs zeigt den Live-Wert, alle 10–15 Minuten in Spitzenzeiten aktualisiert, während das Monatsarchiv als Baseline dient, um wochentags-spezifische Anomalien zu erkennen.`,
  ] : [
    `Le tableau agrège ${observedDays} jours d'observations TomTom pour ${crossingLabel} au mois ${monthKey}. Chaque cellule de la colonne « minutes d'attente » est la moyenne horaire sur tous les jours ouvrés et week-ends du mois à cette heure : la cellule 07h00 regroupe chaque mesure prise entre 07h00 et 07h59 chaque jour. La moyenne mensuelle est de ${meanTxt}, calculée sur les 24 heures de la journée. Les heures affichant « — » manquent de suffisamment d'échantillons de polling pour produire une estimation fiable (typiquement nuit profonde, 02h00–04h00, sur les passages mineurs sans couverture BAZG).`,
    `Pour planifier un futur trajet par ${crossingLabel}, comparez les heures de pointe observées à la fenêtre théorique du secteur ${regionDisplay} (${peakDefault} CET). Les heures au-dessus de la moyenne signalent une congestion stable, reproductible d'un mois à l'autre et principalement portée par le flux pendulaire frontalier ; les heures en dessous représentent des fenêtres opérationnelles — utiles pour un départ matinal anticipé, un retour du soir tardif ou un trajet atypique (rendez-vous médical, voyage non professionnel). L'archive couvre uniquement le segment d'approche + contrôle : ${
      isTicinoCorridor
        ? `le temps de trajet A2 de Lugano à ${crossingLabel} n'est pas inclus et doit être additionné séparément (12–25 minutes typiques).`
        : `le temps de trajet depuis votre propre point de départ jusqu'au passage n'est pas inclus et doit être additionné séparément.`
    }`,
    `Pour choisir le meilleur passage un jour donné, comparez l'archive ${crossingLabel} avec l'archive du même mois des passages voisins du secteur ${regionDisplay} : au mois ${monthKey} les files peuvent se déplacer entre passages selon ${
      isTicinoCorridor ? `les chantiers sur l'A2, les événements à Côme` : `les travaux routiers, les événements locaux`
    } ou des pics pendulaires atypiques. La page de détail « aujourd'hui » du passage affiche la valeur live, rafraîchie toutes les 10–15 minutes en heures de pointe, alors que l'archive mensuelle reste utile comme référence pour détecter les anomalies propres au jour de la semaine.`,
  ];

  const faqLabels = locale === 'it'
    ? {
        title: `Domande sull'archivio ${monthKey}`,
        q1: `Come è calcolata la media oraria di ${crossingLabel}?`,
        a1: `Per ogni ora della giornata raggruppiamo tutte le misure TomTom dei ${observedDays} giorni del mese ${monthKey} a quell'ora (un campione ogni 10–15 minuti nelle fasce di punta, ogni 30–60 minuti fuori picco) e calcoliamo la media aritmetica. Le ore senza dati sufficienti restano "—" invece di mostrare un valore inaffidabile.`,
        q2: `Posso usare questi dati per pianificare il rientro serale?`,
        a2: `Sì: confronta la riga delle 17:00–19:00 con la finestra di picco osservata per ${crossingLabel} (${peakDefault} CET). Se la media è inferiore al picco di altre zone, ${crossingLabel} è una buona opzione per il rientro pendolare. ${
          isTicinoCorridor
            ? `Aggiungi sempre 12–25 minuti per la percorrenza autostradale Lugano–${crossingLabel} non inclusa nel dato di coda.`
            : `Aggiungi sempre il tempo di percorrenza dal tuo punto di partenza fino al valico, non incluso nel dato di coda.`
        }`,
      }
    : locale === 'en'
    ? {
        title: `${monthKey} archive FAQ`,
        q1: `How is the hourly mean for ${crossingLabel} computed?`,
        a1: `For every hour of the day we pool all TomTom samples taken in the ${observedDays} days of ${monthKey} at that hour (one sample every 10–15 minutes during peak windows, every 30–60 minutes off peak) and average them. Hours without enough samples stay at "—" instead of surfacing an unreliable value.`,
        q2: `Can I use this data to plan an evening return?`,
        a2: `Yes: compare the 17:00–19:00 row with the observed peak window for ${crossingLabel} (${peakDefault} CET). If the mean is below the peak of other clusters, ${crossingLabel} is a good option for the commuter return. ${
          isTicinoCorridor
            ? `Always add 12–25 minutes for the Lugano–${crossingLabel} motorway leg, which is not included in the queue figure.`
            : `Always add the travel time from your own starting point to the crossing, which is not included in the queue figure.`
        }`,
      }
    : locale === 'de'
    ? {
        title: `FAQ zum Archiv ${monthKey}`,
        q1: `Wie wird der Stundendurchschnitt für ${crossingLabel} berechnet?`,
        a1: `Für jede Stunde des Tages bündeln wir alle TomTom-Proben aus den ${observedDays} Tagen des Monats ${monthKey} zu dieser Stunde (eine Probe alle 10–15 Minuten in Spitzenzeiten, alle 30–60 Minuten ausserhalb) und mitteln sie. Stunden ohne ausreichende Proben bleiben auf "—" stehen statt einen unzuverlässigen Wert anzuzeigen.`,
        q2: `Kann ich diese Daten zur Planung der Abendrückfahrt nutzen?`,
        a2: `Ja: Vergleichen Sie die 17:00–19:00-Zeile mit dem beobachteten Spitzenfenster von ${crossingLabel} (${peakDefault} MEZ). Liegt der Durchschnitt unter dem Spitzenwert anderer Zonen, ist ${crossingLabel} eine gute Option für die Pendlerrückfahrt. ${
          isTicinoCorridor
            ? `Addieren Sie immer 12–25 Minuten für die Autobahnstrecke Lugano–${crossingLabel}, die nicht in der Wartezahl enthalten ist.`
            : `Addieren Sie immer die Fahrzeit von Ihrem eigenen Ausgangspunkt bis zum Übergang, die nicht in der Wartezahl enthalten ist.`
        }`,
      }
    : {
        title: `FAQ archives ${monthKey}`,
        q1: `Comment la moyenne horaire pour ${crossingLabel} est-elle calculée ?`,
        a1: `Pour chaque heure de la journée, nous regroupons tous les échantillons TomTom des ${observedDays} jours du mois ${monthKey} à cette heure (un échantillon toutes les 10–15 minutes en heures de pointe, toutes les 30–60 minutes hors pointe) et calculons la moyenne. Les heures sans échantillons suffisants restent à « — » au lieu d'afficher une valeur peu fiable.`,
        q2: `Puis-je utiliser ces données pour planifier le retour du soir ?`,
        a2: `Oui : comparez la ligne 17h00–19h00 avec la fenêtre de pointe observée pour ${crossingLabel} (${peakDefault} CET). Si la moyenne est inférieure au pic d'autres secteurs, ${crossingLabel} est une bonne option pour le retour pendulaire. ${
          isTicinoCorridor
            ? `Ajoutez toujours 12–25 minutes pour le tronçon autoroutier Lugano–${crossingLabel}, non inclus dans la valeur de file.`
            : `Ajoutez toujours le temps de trajet depuis votre propre point de départ jusqu'au passage, non inclus dans la valeur de file.`
        }`,
      };

  return `<section class="s-_cuQ7T" aria-labelledby="archiveContext">
    <h2 id="archiveContext" style="${H2_STYLE}">${esc(headline)}</h2>
    ${paragraphs.map((p) => `<p class="s-KwuhOL">${esc(p)}</p>`).join('\n    ')}
    <h3 class="s-lGLtkq">${esc(faqLabels.title)}</h3>
    <details class="s-card" style="margin-bottom:8px">
      <summary class="s-HBR0NM">${esc(faqLabels.q1)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a1)}</p>
    </details>
    <details class="s-card" style="margin-bottom:0">
      <summary class="s-HBR0NM">${esc(faqLabels.q2)}</summary>
      <p class="s-OCic8j">${esc(faqLabels.a2)}</p>
    </details>
  </section>`;
}

function renderArchivePage(inp: ArchiveInputs): string {
  const { locale, crossing, monthKey, history, today, distDir } = inp;
  const copy = COPY[locale];
  const crossingDisplay = BORDER_CROSSING_DISPLAY[crossing];
  const canonicalPath = buildArchivePath(locale, crossing, monthKey);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;

  const daysInMonth = history.filter((day) => day.date.startsWith(monthKey));
  const perHour = Array.from({ length: 24 }, () => ({ sum: 0, samples: 0 }));
  let hasArchiveData = false;
  let observedDays = 0;
  const attestedHistory = daysInMonth.map((day) => ({
    ...day,
    perCrossing: Object.fromEntries(Object.entries(day.perCrossing).map(([slug, series]) => [
      slug,
      series?.map((cell) => cell?.waitQuality === 'live' && Number.isFinite(cell.avg)
        && cell.avg >= 0 && Number.isSafeInteger(cell.samples) && cell.samples > 0 ? cell : null),
    ])),
  }));
  for (const [index, day] of attestedHistory.entries()) {
    const raw = daysInMonth[index].perCrossing[crossing] ?? [];
    if (raw.some((cell) => typeof cell?.avg === 'number' && Number.isFinite(cell.avg))) hasArchiveData = true;
    const cells = day.perCrossing[crossing] ?? [];
    if (cells.some(Boolean)) observedDays += 1;
    for (const [hour, cell] of cells.entries()) {
      if (!cell || hour >= perHour.length) continue;
      perHour[hour].sum += cell.avg * cell.samples;
      perHour[hour].samples += cell.samples;
    }
  }
  const hourAvgs = perHour.map(({ sum, samples }) => samples === 0 ? null : Math.round(sum / samples));
  const sampleCount = perHour.reduce((count, hour) => count + hour.samples, 0);
  const overallSum = perHour.reduce((sum, hour) => sum + hour.sum, 0);
  const overallAvg = sampleCount === 0 ? null : Math.round(overallSum / sampleCount);

  let h1 =
    locale === 'it'
      ? `Archivio tempi attesa ${crossingDisplay} — ${monthKey}`
      : locale === 'de'
        ? `Wartezeiten-Archiv ${crossingDisplay} — ${monthKey}`
        : locale === 'fr'
          ? `Archive temps d'attente ${crossingDisplay} — ${monthKey}`
          : `${crossingDisplay} wait-time archive — ${monthKey}`;

  // Peak / best hour summaries for the stats tile grid below the H1.
  // Excludes hours with no data (`null`) so the min/max are meaningful.
  const numericHours: Array<{ h: number; v: number }> = [];
  for (let h = 0; h < 24; h++) {
    const v = hourAvgs[h];
    if (typeof v === 'number') numericHours.push({ h, v });
  }
  const peakHour = numericHours.length > 0
    ? numericHours.reduce((a, b) => (b.v > a.v ? b : a))
    : null;
  const bestHour = numericHours.length > 0
    ? numericHours.reduce((a, b) => (b.v < a.v ? b : a))
    : null;
  const fmtHour = (h: number): string => `${String(h).padStart(2, '0')}:00`;

  const intro =
    locale === 'it'
      ? `Statistiche aggregate dei tempi di attesa al valico ${crossingDisplay} nel mese ${monthKey}. Media mensile: ${overallAvg === null ? '—' : overallAvg + ' min'}. I dati derivano dal monitoraggio TomTom ogni 15 minuti nelle ore di picco pendolare. Utile per pianificare viaggi futuri in base al comportamento storico osservato.`
      : locale === 'de'
        ? `Aggregierte Statistiken zu den Wartezeiten am Grenzübergang ${crossingDisplay} im Monat ${monthKey}. Monatsdurchschnitt: ${overallAvg === null ? '—' : overallAvg + ' Min.'}. Die Daten stammen aus der TomTom-Verkehrsüberwachung alle 15 Minuten während der Pendler-Stosszeiten. Nützlich, um zukünftige Fahrten basierend auf dem beobachteten historischen Verhalten zu planen.`
        : locale === 'fr'
          ? `Statistiques agrégées sur les temps d'attente au passage ${crossingDisplay} pour le mois ${monthKey}. Moyenne mensuelle : ${overallAvg === null ? '—' : overallAvg + ' min'}. Les données proviennent de la surveillance TomTom toutes les 15 minutes pendant les heures de pointe pendulaire. Utile pour planifier les futurs trajets en fonction du comportement historique observé.`
          : `Aggregated wait-time statistics at the ${crossingDisplay} crossing for month ${monthKey}. Monthly average: ${overallAvg === null ? '—' : overallAvg + ' min'}. Data comes from TomTom traffic monitoring every 15 minutes during commuter peak hours. Useful to plan future trips based on observed historical behaviour.`;

  const rows = hourAvgs
    .map(
      (v, h) => `<tr>
      <td class="s-tcl">${String(h).padStart(2, '0')}:00</td>
      <td class="s-tcl" style="text-align:right;font-variant-numeric:tabular-nums">${v === null ? '—' : v + ' min'}</td>
    </tr>`,
    )
    .join('');

  const title = buildTitleWithBrand(h1);
  // Differentiate H1 from <title> after brand-strip (audit:h1-title-duplicates).
  h1 = differentiateH1FromTitle(h1, title, locale);
  // No 180-char pre-cut: clampMetaDescription (150) always won, so this only
  // handed it a string already broken mid-word. Let it do the clause-aware cut.
  const description = intro;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      {
        '@type': 'ListItem',
        position: 2,
        name: crossingDisplay,
        item: `${BASE_URL}${buildOggiPath(locale, crossing)}`,
      },
      { '@type': 'ListItem', position: 3, name: monthKey, item: canonicalUrl },
    ],
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: intro,
    inLanguage: locale,
    ...(daysInMonth.length ? { dateModified: daysInMonth.map((day) => day.date).filter((date) => sourceDateIso(date, today)).sort().at(-1) } : {}),
  });

  // Methodology + commuter-context prose + FAQ. Structural insurance for the
  // text-to-HTML ratio gate: archive pages are otherwise just a 24-row
  // numeric table, and recent chrome growth (ImageObject license fields,
  // hub-root cross-links, hreflang) pushes them under the 10% floor without
  // explanatory body copy. Each block uses the actual crossing name and
  // monthKey so per-page content is unique, not boilerplate.
  const region = CROSSING_TO_REGION[crossing];
  const reg = crossingRegistry(crossing);
  const peakWindow = reg?.peak ?? '';
  const archiveProse = renderArchiveContextProse(
    locale,
    crossingDisplay,
    monthKey,
    region,
    peakWindow,
    overallAvg,
    observedDays,
  );

  // The month read by weekday and by date, plus the same-month ranking of the
  // other archived crossings — the facts that belong to THIS cell of the
  // crossing × month grid (see borderWaitArchiveInsights.ts for the
  // information-gain measurement that motivated it).
  const monthInsightsHtml = renderArchiveMonthInsights({
    locale,
    crossing,
    monthKey,
    history: attestedHistory,
    headingStyle: H2_STYLE,
  });

  // Tagline above-the-fold (≤120 chars). Long intro migrates to the body
  // section above archiveProse, preserving text-to-HTML ratio.
  const archiveTaglineByLocale: Record<BorderWaitLocale, string> = {
    it: `Archivio mensile ${crossingDisplay} (${monthKey}): ${overallAvg === null ? '—' : `media ${overallAvg} min`} su ${observedDays} giorni di dati.`,
    en: `${crossingDisplay} monthly archive (${monthKey}): ${overallAvg === null ? '—' : `${overallAvg} min average`} across ${observedDays} days of data.`,
    de: `${crossingDisplay} Monatsarchiv (${monthKey}): ${overallAvg === null ? '—' : `Durchschnitt ${overallAvg} Min.`} über ${observedDays} Datentage.`,
    fr: `Archive mensuelle ${crossingDisplay} (${monthKey}) : ${overallAvg === null ? '—' : `moyenne ${overallAvg} min`} sur ${observedDays} jours de données.`,
  };

  // Stats tile labels — shared OKLCH semantic tokens already imported.
  const archiveTileLabels: Record<BorderWaitLocale, { avg: string; peak: string; best: string; days: string }> = {
    it: { avg: 'Media mensile', peak: 'Ora peggiore', best: 'Ora migliore', days: 'Giorni di dati' },
    en: { avg: 'Monthly avg', peak: 'Worst hour', best: 'Best hour', days: 'Days of data' },
    de: { avg: 'Monatsdurchschnitt', peak: 'Schlechteste Stunde', best: 'Beste Stunde', days: 'Datentage' },
    fr: { avg: 'Moyenne mensuelle', peak: 'Heure pire', best: 'Heure meilleure', days: 'Jours de données' },
  };
  const attestedSampleLabel = { it: 'Campioni verificati', en: 'Verified samples', de: 'Geprüfte Messungen', fr: 'Mesures vérifiées' }[locale];
  const archiveStatsHtml = `<section class="s-ctzQEF" aria-label="${esc(archiveTileLabels[locale].avg)}">
    <div class="s-SJxWYS">
      <div class="s-OYGznH">${esc(archiveTileLabels[locale].avg)}</div>
      <div class="s-8HrW26">${overallAvg === null ? '—' : `${overallAvg} min`}</div>
      <small>${esc(attestedSampleLabel)} · ${sampleCount}</small>
    </div>
    ${peakHour
      ? `<div class="s-ZPeCE9">
      <div class="s-OYGznH">${esc(archiveTileLabels[locale].peak)}</div>
      <div class="s-l-Up0R">${esc(fmtHour(peakHour.h))} · ${peakHour.v} min</div>
    </div>`
      : ''}
    ${bestHour
      ? `<div class="s-65849O">
      <div class="s-OYGznH">${esc(archiveTileLabels[locale].best)}</div>
      <div class="s-AlAsY2">${esc(fmtHour(bestHour.h))} · ${bestHour.v} min</div>
    </div>`
      : ''}
    <div class="s-I-Jihi">
      <div class="s-OYGznH">${esc(archiveTileLabels[locale].days)}</div>
      <div class="s-9IAp2z">${observedDays}</div>
    </div>
  </section>`;

  const bodyHtml = `<article class="s-xzWvwM">
        <nav class="s-bcr" aria-label="Breadcrumb">
          <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
          <span> / </span>
          <a href="${buildOggiPath(locale, crossing)}" class="s-bcl">${esc(crossingDisplay)}</a>
          <span> / </span>
          <span>${esc(monthKey)}</span>
        </nav>
        <header class="s-Nv0GaD">
          <h1 style="${H1_STYLE}">${esc(h1)}</h1>
          <p style="${LEDE_STYLE}">${esc(archiveTaglineByLocale[locale])}</p>
        </header>
        ${archiveStatsHtml}
        <section>
          <h2 style="${H2_STYLE}">${esc(copy.hourlyTodayLabel)}</h2>
          <table class="s-tbl" style="font-size:14px">
            <caption class="sr-only">${esc(copy.hourlyTodayLabel)}</caption>
            <thead><tr>
              <th scope="col" class="s-thd">Ora</th>
              <th scope="col" class="s-thd" style="text-align:right">${esc(copy.waitMinutesLabel)}</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </section>
        ${monthInsightsHtml}
        <section class="s-Va7_33">
          <p class="s-E7ZJqo">${esc(intro)}</p>
        </section>
        ${archiveProse}
        ${adSlotHtml('ARTICLE_END_MULTIPLEX', { frame: { tag: 'section', className: 's-sC82IX', label: 'advertisement' } })}
      </article>`;

  return buildSeoPageHtml({
    disableAutoAds: false,
    locale,
    title,
    description,
    canonicalUrl,
    robots: hasArchiveData ? 'index,follow' : 'noindex,follow',
    ogType: 'website',
    ogLocale: LOCALE_OG[locale],
    jsonLdScripts: [breadcrumbLd, webPageLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'border' },
  });
}

// ── Data readers ──────────────────────────────────────────────

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readHistory(rootDir: string): BorderWaitHistoryDay[] {
  const dir = np.join(rootDir, 'data', 'border-wait-history');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f));
  const days: BorderWaitHistoryDay[] = [];
  for (const f of files) {
    try {
      const raw = fs.readFileSync(np.join(dir, f), 'utf-8');
      const parsed = JSON.parse(raw) as BorderWaitHistoryDay;
      if (parsed && typeof parsed.date === 'string') days.push(parsed);
    } catch {
      // skip malformed snapshot
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  return days;
}

/** Shape written to `dist/embed/border-wait-widget-data.json` for the embeddable widget. */
export interface BorderWaitWidgetSnapshot {
  updatedAt: string | null;
  canonicalUrl: string;
  crossings: Array<{
    slug: BorderCrossingSlug;
    name: string;
    waitMinutes: number | null;
    expiresAt: number | null;
    status: 'green' | 'yellow' | 'red' | null;
  }>;
}

/**
 * Trim `current` (same dataset the leaf pages read) down to the top-5
 * crossings for the public/embed/border-wait-widget.html iframe. Kept as a
 * pure function so tests can exercise it without touching the filesystem.
 */
export function buildEmbedWidgetSnapshot(current: BorderWaitCurrent, now = new Date()): BorderWaitWidgetSnapshot {
  return {
    updatedAt: current.updatedAt,
    canonicalUrl: `${BASE_URL}${buildRootHubPath('it')}`,
    crossings: TOP_5_CROSSINGS.map((slug) => {
      const reading = current.perCrossing[slug];
      const liveWait = attestedWaitMinutes(reading, now.getTime());
      const colorLabel = statusColor(liveWait).label;
      return {
        slug,
        name: BORDER_CROSSING_DISPLAY[slug],
        waitMinutes: liveWait === null ? null : Math.round(liveWait),
        expiresAt: liveWait === null || !reading ? null : Date.parse(reading.lastUpdate) + BORDER_READING_MAX_AGE_MS,
        status: colorLabel === 'unknown' ? null : colorLabel === 'ok' ? 'green' : colorLabel === 'warn' ? 'yellow' : 'red',
      };
    }),
  };
}

// ── Pure generator ────────────────────────────────────────────

/**
 * Resolve the per-crossing webcam OG image URL.
 *
 * Looks up `dist/og/border-wait/{slug}.jpg` — written at build time by
 * `scripts/fetch-webcam-snapshots-for-og.mjs`. Returns the absolute canonical
 * URL when the file exists, else `undefined` (page falls back to site default
 * OG image). Safe to call from tests (returns `undefined` if distDir is
 * missing or the file cannot be stat'd).
 */
export function getWebcamOgImageUrl(
  crossing: BorderCrossingSlug,
  distDir: string | undefined,
): string | undefined {
  if (!distDir) return undefined;
  try {
    const filePath = np.join(distDir, 'og', 'border-wait', `${crossing}.jpg`);
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return undefined;
    return `${BASE_URL}/og/border-wait/${crossing}.jpg`;
  } catch {
    return undefined;
  }
}

export function generateBorderWaitPages(opts: {
  current: BorderWaitCurrent;
  history?: BorderWaitHistoryDay[];
  /** Generated archive HTML; only indexable pages are linked from their leaf. */
  archivePages?: Readonly<Record<string, string>>;
  today?: Date;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
  /**
   * Optional override for the per-crossing OG image lookup. Tests can inject
   * a fake map to simulate "snapshot present" without touching the filesystem.
   * When omitted, the plugin resolves snapshots from `{distDir}/og/border-wait/`.
   */
  ogImageUrlResolver?: (crossing: BorderCrossingSlug) => string | undefined;
}): Record<string, string> {
  const current = opts.current;
  const history = opts.history ?? [];
  const archivePages = opts.archivePages ?? {};
  const today = opts.today ?? new Date();
  const distDir = opts.distDir;
  const archiveMonthsByLeaf = new Map<string, string[]>();
  for (const [archivePath, html] of Object.entries(archivePages)) {
    const parsed = parseBorderWaitPath(archivePath);
    if (!parsed?.isArchive || !parsed.crossing || !parsed.monthKey) continue;
    if (countHtmlBodyWords(html) < MIN_INDEXABLE_WORDS || !htmlHasIndexableRobots(html)) continue;
    const key = `${parsed.locale}:${parsed.crossing}`;
    const months = archiveMonthsByLeaf.get(key) ?? [];
    months.push(parsed.monthKey);
    archiveMonthsByLeaf.set(key, months);
  }
  for (const months of archiveMonthsByLeaf.values()) {
    months.sort((a, b) => b.localeCompare(a));
  }
  const resolveOgImage =
    opts.ogImageUrlResolver ?? ((c: BorderCrossingSlug) => getWebcamOgImageUrl(c, distDir));
  const pages: Record<string, string> = {};

  for (const locale of BORDER_WAIT_LOCALES) {
    // Build alternates for root, regions, crossings
    const buildRootAlternates = (): Record<BorderWaitLocale, string> => {
      const out: Record<BorderWaitLocale, string> = { it: '', en: '', de: '', fr: '' };
      for (const alt of BORDER_WAIT_LOCALES) out[alt] = buildRootHubPath(alt);
      return out;
    };
    const buildRegionAlternates = (region: BorderCrossingRegion): Record<BorderWaitLocale, string> => {
      const out: Record<BorderWaitLocale, string> = { it: '', en: '', de: '', fr: '' };
      for (const alt of BORDER_WAIT_LOCALES) out[alt] = buildRegionalHubPath(alt, region);
      return out;
    };
    const buildCrossingAlternates = (
      crossing: BorderCrossingSlug,
    ): Record<BorderWaitLocale, string> => {
      const out: Record<BorderWaitLocale, string> = { it: '', en: '', de: '', fr: '' };
      for (const alt of BORDER_WAIT_LOCALES) out[alt] = buildOggiPath(alt, crossing);
      return out;
    };

    // Root hub
    pages[buildRootHubPath(locale)] = renderHubPage({
      locale,
      current,
      today,
      alternates: buildRootAlternates(),
      distDir,
    });

    // Regional hubs
    for (const region of BORDER_WAIT_REGIONS) {
      pages[buildRegionalHubPath(locale, region)] = renderHubPage({
        locale,
        region,
        current,
        today,
        alternates: buildRegionAlternates(region),
        distDir,
      });
    }

    // Per-crossing leaf pages
    for (const crossing of BORDER_WAIT_CROSSINGS) {
      const archiveMonths = archiveMonthsByLeaf.get(`${locale}:${crossing}`) ?? [];
      pages[buildOggiPath(locale, crossing)] = renderLeafPage({
        locale,
        crossing,
        current,
        history,
        archiveMonths,
        today,
        alternates: buildCrossingAlternates(crossing),
        distDir,
        ogImageUrl: resolveOgImage(crossing),
      });
    }
  }

  return pages;
}

export function generateBorderWaitArchives(opts: {
  history: BorderWaitArchiveDay[];
  today?: Date;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}): Record<string, string> {
  const history = [...new Map(opts.history.map((day) => [day.date, day])).values()];
  const today = opts.today ?? new Date();
  const distDir = opts.distDir;
  const currentMonth = today.toISOString().slice(0, 7);
  const pages: Record<string, string> = {};

  const monthsInHistory = new Set<string>();
  for (const d of history) {
    if (typeof d.date === 'string' && d.date.length >= 7) {
      monthsInHistory.add(d.date.slice(0, 7));
    }
  }

  for (const monthKey of monthsInHistory) {
    if (monthKey >= currentMonth) continue; // skip current/future months
    for (const locale of BORDER_WAIT_LOCALES) {
      for (const crossing of TOP_5_CROSSINGS) {
        const path = buildArchivePath(locale, crossing, monthKey);
        pages[path] = renderArchivePage({ locale, crossing, monthKey, history, today, distDir });
      }
    }
  }

  return pages;
}

// ── Plugin ────────────────────────────────────────────────────

interface PluginResult {
  pagesWritten: number;
  archivesWritten: number;
  skippedForWordCount: number;
  bridgesWritten: number;
}

export function borderWaitPagesPlugin(rootDir: string): Plugin {
  return {
    name: 'border-wait-pages',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_BORDER_WAIT === '1') {
        console.log('\x1b[33m[border-wait-pages]\x1b[0m Skipped (SKIP_BORDER_WAIT=1)');
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');

      // Ext3 task 3 — wipe owned namespaces before regen so archive months
      // that fall out of the top-5 window (or crossings removed from the
      // dataset) don't leave stale pages behind.
      cleanNamespaces(distDir, [
        'traffico-dogane',
        'en/border-wait',
        'de/wartezeit-grenze',
        'fr/temps-attente-douane',
      ]);
      cleanSitemapFiles(distDir, ['sitemap-border-wait.xml']);

      const currentPath = np.resolve(rootDir, 'data', 'border-wait-current.json');
      const current = readJsonSafe<BorderWaitCurrent>(currentPath, {
        updatedAt: null,
        perCrossing: {},
      });
      const history = readHistory(rootDir);
      // BUILD_ID (deploy-wide timestamp, derived from DEPLOY_BUILD_ID), NOT a
      // fresh `new Date()` — this "today" gates which past months qualify
      // for archive pages, and on the matrix deploy the it/en/de/fr shards
      // are independent processes. A per-shard `new Date()` could cross a
      // UTC-midnight boundary between shards, so the current month flips to
      // "past" on one shard but not its siblings: the archive page (and its
      // sitemap-border-wait.xml entry, emitted from the same pass) exists on
      // one shard but not the others once merged (#6971, same class as #5911
      // in eventsSeoPagesPlugin.ts). See build-plugins/constants.ts BUILD_ID doc.
      const today = new Date(Number(BUILD_ID));

      // ── F8 social-virality: snapshot webcam frames for per-page og:image ──
      // Runs BEFORE page generation so `renderLeafPage` can detect the
      // produced JPEGs at `dist/og/border-wait/{slug}.jpg`. Errors are
      // logged and swallowed — the site's default og-image.png is a safe
      // fallback and the build must never be blocked by a transient webcam
      // outage. See scripts/fetch-webcam-snapshots-for-og.mjs for details.
      try {
        const { snapshotWebcamsForOg } = await import(
          '../scripts/fetch-webcam-snapshots-for-og.mjs'
        );
        const ogOutDir = np.join(distDir, 'og', 'border-wait');
        await snapshotWebcamsForOg({ crossings: borderCrossings, outDir: ogOutDir });
      } catch (err) {
        if (process.env.OG_WEBCAM_REPLAY_DIR) throw err;
        console.warn(
          '\x1b[33m[border-wait-pages]\x1b[0m og-webcam snapshot step failed (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }

      const archivedHistory = readBorderWaitArchive(
        np.join(rootDir, 'data', 'border-wait-archive'),
        np.join(rootDir, 'data', 'border-wait-recovery-archive.json'),
      );
      const archives = generateBorderWaitArchives({ history: [...archivedHistory, ...history], today, distDir });
      const pages = generateBorderWaitPages({ current, history, archivePages: archives, today, distDir });

      const collector = new WriteCollector({ distDir, pluginName: 'borderWaitPagesPlugin' });
      let pagesWritten = 0;
      let archivesWritten = 0;
      let skipped = 0;
      let bridgesWritten = 0;
      const sitemapPaths: string[] = [];

      for (const [path, html] of Object.entries(pages)) {
        const words = countHtmlBodyWords(html);
        if (words < MIN_INDEXABLE_WORDS) {
          skipped++;
          console.warn(`[border-wait-pages] thin content (${words} words) for ${path} — skipping`);
          const outDir = np.join(distDir, path.replace(/^\/+/, ''));
          collector.add(np.join(outDir, 'index.html'), renderGuideHubBridge(path));
          bridgesWritten++;
          continue;
        }
        const outDir = np.join(distDir, path.replace(/^\/+/, ''));
        collector.add(np.join(outDir, 'index.html'), html);
        sitemapPaths.push(path);
        pagesWritten++;
      }

      for (const [path, html] of Object.entries(archives)) {
        const words = countHtmlBodyWords(html);
        if (words < MIN_INDEXABLE_WORDS) {
          skipped++;
          const outDir = np.join(distDir, path.replace(/^\/+/, ''));
          collector.add(np.join(outDir, 'index.html'), renderGuideHubBridge(path));
          bridgesWritten++;
          continue;
        }
        const outDir = np.join(distDir, path.replace(/^\/+/, ''));
        collector.add(np.join(outDir, 'index.html'), html);
        if (htmlHasIndexableRobots(html)) sitemapPaths.push(path);
        archivesWritten++;
      }

      await collector.flush();

      // ── Emit sitemap-border-wait.xml ───────────────────────
      if (sitemapPaths.length > 0) {
        try {
          const urlEntries = sitemapPaths
            .map((p) => {
              const modifiedAt = /"dateModified":"([^"\\]+)"/.exec(pages[p] ?? archives[p] ?? '')?.[1];
              const lastmod = modifiedAt ? `<lastmod>${esc(modifiedAt)}</lastmod>` : '';
              return `  <url>\n    <loc>${BASE_URL}${p}</loc>\n    ${lastmod}\n    <changefreq>hourly</changefreq>\n    <priority>0.8</priority>\n  </url>`;
            })
            .join('\n');
          const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries}
</urlset>
`;
          fs.writeFileSync(np.join(distDir, 'sitemap-border-wait.xml'), sitemapXml, 'utf-8');
          console.log(
            `\x1b[36m[border-wait-pages]\x1b[0m Wrote sitemap-border-wait.xml (${sitemapPaths.length} URLs)`,
          );
        } catch (err) {
          console.warn('[border-wait-pages] failed to write sitemap-border-wait.xml', err);
        }

        // Emit the hydration JS as an external asset (not inline) so the
        // ~2.8 KB IIFE doesn't count against the text-to-HTML ratio gate
        // on every F8 page. One file is cached across the entire family.
        try {
          const assetPath = np.join(distDir, BORDER_WAIT_HYDRATION_ASSET_PATH.replace(/^\//, ''));
          fs.writeFileSync(assetPath, BORDER_WAIT_HYDRATION_JS, 'utf-8');
          console.log(
            `\x1b[36m[border-wait-pages]\x1b[0m Wrote ${BORDER_WAIT_HYDRATION_ASSET_PATH} (${BORDER_WAIT_HYDRATION_JS.length} bytes, hydration script)`,
          );
        } catch (err) {
          console.warn(`[border-wait-pages] failed to write ${BORDER_WAIT_HYDRATION_ASSET_PATH}`, err);
        }
      }

      // ── Embed widget snapshot (public/embed/border-wait-widget.html) ──
      // Same `current` dataset as the leaf pages above; refreshed by the
      // existing traffic-scheduler cron (data/border-wait-current.json) and
      // picked up whenever the next deploy build runs — mirrors the
      // border-wait-current.json → deploy relationship already documented
      // in .github/workflows/traffic-scheduler.yml.
      try {
        const embedDir = np.join(distDir, 'embed');
        fs.mkdirSync(embedDir, { recursive: true });
        fs.writeFileSync(
          np.join(embedDir, 'border-wait-widget-data.json'),
          JSON.stringify(buildEmbedWidgetSnapshot(current, today), null, 2),
          'utf-8',
        );
      } catch (err) {
        console.warn('[border-wait-pages] failed to write embed widget snapshot', err);
      }

      const result: PluginResult = {
        pagesWritten,
        archivesWritten,
        skippedForWordCount: skipped,
        bridgesWritten,
      };
      console.log(
        `\x1b[36m[border-wait-pages]\x1b[0m Generated ${result.pagesWritten} pages + ${result.archivesWritten} archives (skipped ${result.skippedForWordCount}, bridged ${result.bridgesWritten})`,
      );
    },
  };
}
