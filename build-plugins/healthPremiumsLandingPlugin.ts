/**
 * Vite build plugin — emits evergreen SEO landing pages for LAMal premiums.
 *
 * F2 — LAMal per canton × age (moat play).
 *
 * Data source: `data/health-premiums.json` (48k lines, refreshed annually
 * from BAG/UFSP open data via scripts/fetch-health-premiums.mjs).
 *
 * Page shape (4 locales × 36 pages = 144 static HTML files):
 *   - 1 root hub per locale (canton overview)
 *   - 5 canton hubs per locale (age-bracket overview)
 *   - 30 leaves per locale (canton × age)
 *
 * Each page:
 *   - ≥50 words hard gate (shared MIN_INDEXABLE_WORDS)
 *   - Leaf target ≥400 words, hub target ≥300
 *   - JSON-LD: WebPage + BreadcrumbList + FAQPage (leaves); WebPage + Breadcrumb (hubs)
 *   - Self-referencing canonical + hreflang alternates for all 4 locales
 *   - Service/AggregateOffer LD with priceCurrency CHF on leaf pages
 *   - WriteCollector with skipExisting (preserves prior builds on incremental CI)
 *   - Default-off gate: SKIP_HEALTH_PREMIUMS=1
 *
 * Kept standalone so parallel SEO worktrees merge cleanly.
 */

import type { Plugin } from 'vite';
import fs from 'node:fs';
import np from 'node:path';
import {
  BASE_URL,
  MIN_INDEXABLE_WORDS,
  countHtmlBodyWords,
  DRIVEBY_AD_SNIPPET,
} from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderGuideHubBridge } from './shared/guideHubBridge';
import { sourceDateIso, formatSourceDate } from '../services/dataFreshness';
import { renderHreflangTags } from './shared/hreflang';
import { WriteCollector } from './batchWrite';
import {
  HEALTH_PREMIUM_AGE_BRACKETS,
  HEALTH_PREMIUM_AGE_LABEL,
  HEALTH_PREMIUM_AGE_SLUG,
  HEALTH_PREMIUM_AGE_MULTIPLIER,
  HEALTH_PREMIUM_BRACKET_RISK_CLASS,
  HEALTH_PREMIUM_CANTON_BAG_CODE,
  HEALTH_PREMIUM_CANTON_DISPLAY,
  HEALTH_PREMIUM_CANTON_SLUG,
  HEALTH_PREMIUM_CANTONS,
  HEALTH_PREMIUM_COMPARATOR_PATH,
  HEALTH_PREMIUM_LOCALES,
  HEALTH_PREMIUM_SECTION_SLUG,
  buildHealthPremiumsCantonPath,
  buildHealthPremiumsLeafPath,
  buildHealthPremiumsRootPath,
  computeYoyDelta,
  computeTriYearDelta,
  loadPremiumsForYear,
  type HealthPremiumAgeBracket,
  type HealthPremiumCanton,
  type HealthPremiumLocale,
  type HealthPremiumRiskClass,
  type YoyCantonDelta,
  type TriYearCantonDelta,
  type BracketTrend,
} from './healthPremiumsData';
import { generateRelatedLinksBlock, SWITZERLAND_JOB_ROOT, renderAboveFoldJobCta } from './shared/relatedLinks';
import { renderPeerComparison, type PeerRow } from './shared/peerCohortComparison';
import { adSlotHtml } from './lib/adSlotHtml';
import { cleanNamespaces, cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { inlineScriptJson } from './shared/inlineJsonScript';
import {
  CARD_BODY_CLASS,
  H1_STYLE,
  H2_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
  SMALL_HEADING_STYLE,
  STAT_TILE_ACCENT,
  STAT_TILE_SUCCESS,
  STAT_TILE_WARNING,
  clampSiteSuffix,
  renderDiscoverMore,
} from './shared/seoContentTokens';
import { PARTNERS, buildAffiliateLinkHref } from '../services/affiliateService';
import {
  euMonthlyPremium,
  isCurrentEuPremiumSnapshot,
  type EuHealthPremiums,
  type HealthPremiumAgeGroup,
} from '../services/healthPremiumResidency';
import {
  HEALTH_PREMIUM_ADVICE_COPY,
  HEALTH_PREMIUM_GUIDE_COPY,
  HEALTH_PREMIUM_GUIDE_SOURCES,
  computePremiumLevers,
  type CantonGuideInput,
  type ItalyPremiumRange,
  type PremiumQuotes,
  type PremiumTier,
  type RootGuideInput,
} from './shared/healthPremiumGuides';
import { officialMeanNote } from './shared/officialPremiumChange';
import { TICINO_AVERAGE_PREMIUM_SOURCE_URL, ticinoAdultAveragePremium } from '../services/ticinoAveragePremium';

// ── Feature-specific "Scopri di più" CTAs ─────────────────────
// Three contextually relevant links per locale for the F2 health-premiums feature.
//
// Paths are maintained in small locale-keyed tables below so they stay in
// sync with the actual emitted pages; `HEALTH_PREMIUM_COMPARATOR_PATH` is
// the canonical LAMal compare path per locale (imported from the data
// module so every feature references a single source of truth).

const LAMAL_COMPARE_PATH: Record<HealthPremiumLocale, string> = {
  it: '/compara-servizi/confronta-casse-malati/',
  en: '/en/service-comparison/compare-health-insurance/',
  de: '/de/service-vergleich/krankenkassen-vergleichen/',
  fr: '/fr/comparaison-services/comparer-caisses-maladie/',
};

const BORDER_WAIT_HUB_PATH: Record<HealthPremiumLocale, string> = {
  it: '/traffico-dogane/',
  en: '/en/border-wait/',
  de: '/de/wartezeit-grenze/',
  fr: '/fr/temps-attente-douane/',
};

const HOME_PATH: Record<HealthPremiumLocale, string> = {
  it: '/',
  en: '/en/',
  de: '/de/',
  fr: '/fr/',
};

const HEALTH_PREMIUMS_DISCOVER_MORE_CTAS: Record<
  HealthPremiumLocale,
  ReadonlyArray<{ title: string; href: string }>
> = {
  it: [
    { title: 'Confronto casse malati',                href: LAMAL_COMPARE_PATH.it },
    { title: 'Offerte di lavoro in Svizzera',         href: SWITZERLAND_JOB_ROOT.it },
    { title: 'Calcolatore stipendio frontaliere',     href: HOME_PATH.it },
    { title: 'Tempi di attesa alle dogane',           href: BORDER_WAIT_HUB_PATH.it },
  ],
  en: [
    { title: 'Compare health insurers',               href: LAMAL_COMPARE_PATH.en },
    { title: 'Job openings in Switzerland',           href: SWITZERLAND_JOB_ROOT.en },
    { title: 'Cross-border salary calculator',        href: HOME_PATH.en },
    { title: 'Border crossing wait times',            href: BORDER_WAIT_HUB_PATH.en },
  ],
  de: [
    { title: 'Krankenkassen vergleichen',             href: LAMAL_COMPARE_PATH.de },
    { title: 'Stellenangebote in der Schweiz',        href: SWITZERLAND_JOB_ROOT.de },
    { title: 'Gehaltsrechner Grenzgänger',            href: HOME_PATH.de },
    { title: 'Wartezeiten an der Grenze',             href: BORDER_WAIT_HUB_PATH.de },
  ],
  fr: [
    { title: 'Comparer les caisses maladie',          href: LAMAL_COMPARE_PATH.fr },
    { title: "Offres d'emploi en Suisse",             href: SWITZERLAND_JOB_ROOT.fr },
    { title: 'Calculateur salaire frontalier',        href: HOME_PATH.fr },
    { title: "Temps d'attente aux douanes",           href: BORDER_WAIT_HUB_PATH.fr },
  ],
};

// ── Health partner block (config-driven affiliate surface, #4439) ─────────
//
// Renders the enabled `health`-context partners from the shared registry
// (services/affiliateService.ts) on every premiums landing page, below the
// data area. Zero enabled partners → empty string (surface identical to a
// build without the block — never an empty box). Clicks route through the
// static /go/{partner}/ redirect pages (uniform edge tracking, #4443);
// paid programs carry rel="sponsored", institutional links do not.

const HEALTH_PARTNER_BLOCK_COPY: Record<
  HealthPremiumLocale,
  { heading: string; disclosure: string; taglines: Record<string, string> }
> = {
  it: {
    heading: 'Strumenti consigliati',
    disclosure: 'Alcuni link possono generare una commissione che ci aiuta a mantenere il servizio gratuito.',
    taglines: {
      priminfo: 'Il comparatore ufficiale della Confederazione: verifica ogni premio LAMal alla fonte UFSP.',
      comparis: 'Confronta i premi e cambia cassa malati online in pochi minuti.',
    },
  },
  en: {
    heading: 'Recommended tools',
    disclosure: 'Some links may earn us a commission that helps keep this service free.',
    taglines: {
      priminfo: 'The official federal comparator: verify every LAMal premium at the FOPH source.',
      comparis: 'Compare premiums and switch health insurer online in minutes.',
    },
  },
  de: {
    heading: 'Empfohlene Tools',
    disclosure: 'Einige Links können eine Kommission generieren, die diesen Service kostenlos hält.',
    taglines: {
      priminfo: 'Der offizielle Vergleichsdienst des Bundes: prüfe jede LAMal-Prämie direkt an der BAG-Quelle.',
      comparis: 'Prämien vergleichen und die Krankenkasse online in wenigen Minuten wechseln.',
    },
  },
  fr: {
    heading: 'Outils recommandés',
    disclosure: 'Certains liens peuvent générer une commission qui aide à maintenir ce service gratuit.',
    taglines: {
      priminfo: 'Le comparateur officiel de la Confédération : vérifiez chaque prime LAMal à la source OFSP.',
      comparis: 'Comparez les primes et changez de caisse maladie en ligne en quelques minutes.',
    },
  },
};

export function renderHealthPartnerBlock(locale: HealthPremiumLocale): string {
  const copy = HEALTH_PARTNER_BLOCK_COPY[locale];
  const partners = PARTNERS
    .filter((p) => p.enabled && p.contexts.includes('health') && copy.taglines[p.id])
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 2);
  if (partners.length === 0) return '';
  const cards = partners
    .map((p, index) => {
      const rel = p.sponsored ? 'noopener sponsored' : 'noopener';
      const href = buildAffiliateLinkHref(p, {
        surface: 'web',
        position: `health-premiums-${locale}-${index + 1}`,
        campaign: 'g4-contextual',
        variant: 'v1',
      });
      return `<li class="s-6FVpHG"><a href="${esc(href)}" rel="${rel}" style="${LINK_ACCENT_STYLE};display:inline-block;padding:8px 0;font-weight:600;font-size:15px">${p.emoji} ${esc(p.name)} →</a><br><span style="font-size:14px">${esc(copy.taglines[p.id])}</span></li>`;
    })
    .join('');
  const disclosure = partners.some((p) => p.sponsored)
    ? `<p style="font-size:12px;margin:10px 0 0">${esc(copy.disclosure)}</p>`
    : '';
  return `<section class="${CARD_BODY_CLASS}" style="margin:32px 0 0;padding:20px 24px" aria-label="${esc(copy.heading)}">
  <p style="${SMALL_HEADING_STYLE}">${esc(copy.heading)}</p>
  <ul class="s-h04l3F">${cards}</ul>
  ${disclosure}
</section>`;
}

// ── Types (dataset shape) ──────────────────────────────────────

export interface InsurerEntry {
  id: string;
  name: string;
  website?: string;
}

type ModelType = 'standard' | 'hausarzt' | 'telmed' | 'hmo';
type ModelPremiums = Partial<Record<ModelType, number>>;

/**
 * Insurer entry under `block.insurers[id]`. The dataset exposes both:
 *  - flat model keys (`standard`, `hausarzt`, ...) which alias the AKL-ERW
 *    (adult 26+) premium — preserved for backward compatibility with the
 *    pre-F2-KIN/JUG schema.
 *  - `byAgeClass.{KIN|JUG|ERW}.{standard|hausarzt|...}` which holds the real
 *    BAG-published premium per risk class. Consumers that want
 *    bracket-specific values must read `byAgeClass`.
 */
export type PremiumByModel = ModelPremiums & {
  byAgeClass?: Partial<Record<HealthPremiumRiskClass, ModelPremiums>>;
};

type PremiumByInsurer = Record<string, PremiumByModel>;

interface CantonPremiumBlock {
  type?: 'canton';
  canton?: string;
  region?: number | null;
  insurers: PremiumByInsurer;
  bfsNr?: number;
}

export interface HealthPremiumsDataset {
  fetchedAt?: string;
  year?: number;
  insurers?: InsurerEntry[];
  premiums?: Record<string, CantonPremiumBlock>;
  /** Quotazioni per franchigia e modello; assenti negli archivi storici. */
  quotes?: PremiumQuotes;
}

// ── Helpers ────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PREMIUM_FRESHNESS_COPY = {
  it: { year: 'Anno dei premi', fetched: 'Dati acquisiti', generated: 'Pagina generata', missing: 'data non documentata', stale: 'Premi di un anno precedente: verifica il premio attuale alla fonte.', source: 'Fonte' },
  en: { year: 'Premium year', fetched: 'Data retrieved', generated: 'Page generated', missing: 'date not documented', stale: 'Previous-year premiums: check the current premium at the source.', source: 'Source' },
  de: { year: 'Prämienjahr', fetched: 'Daten abgerufen', generated: 'Seite erstellt', missing: 'Datum nicht dokumentiert', stale: 'Prämien eines früheren Jahres: aktuelle Prämie an der Quelle prüfen.', source: 'Quelle' },
  fr: { year: 'Année des primes', fetched: 'Données récupérées', generated: 'Page générée', missing: 'date non documentée', stale: 'Primes d’une année antérieure : vérifiez la prime actuelle à la source.', source: 'Source' },
};

const PRIMINFO_PREMIUM_PATH: Record<HealthPremiumLocale, string> = {
  it: '/it/praemien',
  en: '/de/praemien',
  de: '/de/praemien',
  fr: '/fr/praemien',
};

function renderPremiumFreshness(dataset: HealthPremiumsDataset, locale: HealthPremiumLocale, today: Date): string {
  const copy = PREMIUM_FRESHNESS_COPY[locale];
  const fetchedAt = sourceDateIso(dataset.fetchedAt, today);
  const oldYear = Number.isInteger(dataset.year) && dataset.year! < today.getUTCFullYear();
  return `<p class="text-xs text-muted" data-premium-freshness="${oldYear ? 'stale' : fetchedAt ? 'dated' : 'unknown'}">
    ${esc(copy.year)}: ${esc(dataset.year ?? '—')} · ${esc(copy.fetched)}: ${fetchedAt ? `<time datetime="${esc(fetchedAt)}">${esc(formatSourceDate(dataset.fetchedAt, locale, today))}</time>` : esc(copy.missing)} ·
    ${esc(copy.source)}: <a href="https://www.priminfo.admin.ch${PRIMINFO_PREMIUM_PATH[locale]}" class="underline">UFSP / BAG / FOPH / OFSP — Priminfo</a>
    ${oldYear ? `<strong>${esc(copy.stale)}</strong>` : ''}
    <span class="block">${esc(copy.generated)}: <time datetime="${today.toISOString()}">${esc(formatSourceDate(today.toISOString(), locale, today))}</time></span>
  </p>`;
}

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function roundCHF(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatCHF(n: number | null, locale: HealthPremiumLocale): string {
  if (n === null || Number.isNaN(n)) return '—';
  const sep = locale === 'it' || locale === 'fr' ? ',' : '.';
  return n.toFixed(2).replace('.', sep);
}

/**
 * Format a YoY delta percentage for display. Always include the sign so the
 * direction is visible at a glance; returns '—' when the value is null.
 */
function formatPct(n: number | null, locale: HealthPremiumLocale): string {
  if (n === null || Number.isNaN(n)) return '—';
  const sep = locale === 'it' || locale === 'fr' ? ',' : '.';
  const sign = n > 0 ? '+' : n < 0 ? '' : '';
  return `${sign}${n.toFixed(2).replace('.', sep)}%`;
}

/**
 * Render a small inline SVG sparkline plotting the bracket median across the
 * 2- or 3-year window. Returns an empty string when fewer than 2 points are
 * available (no curve to draw).
 *
 * The sparkline is fully self-contained (no external CSS, no `dark:` prefix
 * because dark-mode tokens come from `index.css`) and uses semantic `aria-*`
 * markup so screen readers narrate the trend.
 */
function renderSparkline(
  trend: BracketTrend,
  locale: HealthPremiumLocale,
  ariaLabel: string,
): string {
  const pts = trend.points.filter((p) => p.median !== null) as Array<{
    year: number;
    median: number;
    insurers: number;
  }>;
  if (pts.length < 2) return '';
  const W = 220;
  const H = 60;
  const PAD = 12;
  const minY = Math.min(...pts.map((p) => p.median));
  const maxY = Math.max(...pts.map((p) => p.median));
  const span = maxY - minY || 1;
  const stepX = (W - 2 * PAD) / (pts.length - 1);
  const coords = pts.map((p, i) => {
    const x = PAD + i * stepX;
    // Higher CHF → lower y so the chart reads "up = more expensive".
    const y = H - PAD - ((p.median - minY) / span) * (H - 2 * PAD);
    return { x, y, p };
  });
  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const dots = coords
    .map(
      (c) =>
        `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" fill="#1d4ed8" stroke="#ffffff" stroke-width="1.5" />`,
    )
    .join('');
  const labels = coords
    .map((c, i) => {
      const isFirst = i === 0;
      const isLast = i === coords.length - 1;
      const anchor = isFirst ? 'start' : isLast ? 'end' : 'middle';
      const dx = isFirst ? -2 : isLast ? 2 : 0;
      return `<text x="${(c.x + dx).toFixed(1)}" y="${H - 1}" font-size="9" fill="#475569" text-anchor="${anchor}">${c.p.year}</text>`;
    })
    .join('');
  const tooltips = coords
    .map((c) => {
      const valueLabel = `${c.p.year}: ${formatCHF(roundCHF(c.p.median), locale)} CHF`;
      return `<title>${esc(valueLabel)}</title>`;
    })
    .join('');
  return `<svg class="s-reNCT-" role="img" aria-label="${esc(ariaLabel)}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    ${tooltips}
    <path d="${linePath}" stroke="#1d4ed8" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
    ${dots}
    ${labels}
  </svg>`;
}

const LOCALE_OG: Record<HealthPremiumLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

// ── Data extraction ────────────────────────────────────────────

/**
 * Given the dataset, return all premium blocks that belong to a given BAG
 * canton code. For canton-level-only cantons (UR, ZH, AG, ...) there is one
 * block keyed by canton code. For commune-level cantons (TI, GR, VS) there
 * are many blocks keyed by "{plz}-{commune}". Missing canton → empty array.
 */
function blocksForCanton(
  dataset: HealthPremiumsDataset,
  cantonCode: string,
): CantonPremiumBlock[] {
  const out: CantonPremiumBlock[] = [];
  const all = dataset.premiums ?? {};
  // Canton-level block: key equals canton code, type === 'canton'
  const cantonBlock = all[cantonCode];
  if (cantonBlock && cantonBlock.type === 'canton' && cantonBlock.canton === cantonCode) {
    out.push(cantonBlock);
  }
  // Commune-level blocks: iterate, pick where block.canton matches.
  for (const [key, block] of Object.entries(all)) {
    if (key === cantonCode) continue;
    if (!block || typeof block !== 'object') continue;
    if (block.canton === cantonCode) {
      out.push(block);
    }
  }
  return out;
}

/**
 * Aggregate per-insurer standard premium for a given risk class across all
 * provided blocks. Returns a map keyed by insurer id → average standard
 * premium (CHF/month), plus a `sourceByInsurer` marker that records whether
 * the value came from a real `byAgeClass[riskClass]` entry ('real') or
 * was back-filled from the flat ERW alias ('ambiguous' — for ERW this is
 * identical to 'real'). An insurer appears in the output only when at
 * least one block contributed a usable premium.
 */
interface AggregatedPremiums {
  byInsurer: Record<string, number>;
  sourceByInsurer: Record<string, 'real' | 'derived'>;
}

function aggregatePremiumsByRiskClass(
  blocks: CantonPremiumBlock[],
  riskClass: HealthPremiumRiskClass,
): AggregatedPremiums {
  const sums: Record<string, { sum: number; count: number; realCount: number }> = {};
  for (const block of blocks) {
    for (const [insurerId, models] of Object.entries(block.insurers || {})) {
      // Prefer real per-risk-class value when present.
      const bac = models.byAgeClass?.[riskClass];
      let price: number | null = null;
      let isReal = false;
      if (bac && typeof bac.standard === 'number') {
        price = bac.standard;
        isReal = true;
      } else if (riskClass === 'ERW' && typeof models.standard === 'number') {
        // Back-compat: legacy dataset exposes flat fields that alias ERW.
        price = models.standard;
        isReal = true;
      } else if (typeof models.standard === 'number') {
        // Fallback for KIN / JUG when real data is missing: apply the
        // statutory multiplier. Marked as 'derived' so downstream UI can
        // caveat the leaf page.
        const mult = riskClass === 'KIN' ? 0.25 : riskClass === 'JUG' ? 0.80 : 1.0;
        price = models.standard * mult;
        isReal = false;
      }
      if (price === null) continue;
      if (!sums[insurerId]) sums[insurerId] = { sum: 0, count: 0, realCount: 0 };
      sums[insurerId].sum += price;
      sums[insurerId].count += 1;
      if (isReal) sums[insurerId].realCount += 1;
    }
  }
  const byInsurer: Record<string, number> = {};
  const sourceByInsurer: Record<string, 'real' | 'derived'> = {};
  for (const [id, { sum, count, realCount }] of Object.entries(sums)) {
    if (count === 0) continue;
    byInsurer[id] = roundCHF(sum / count);
    // 'real' iff every contributing block provided a real BAG KIN/JUG/ERW
    // premium — otherwise at least one value was multiplier-derived and we
    // surface that to the consumer.
    sourceByInsurer[id] = realCount === count ? 'real' : 'derived';
  }
  return { byInsurer, sourceByInsurer };
}

export interface BracketPremiumStats {
  bracket: HealthPremiumAgeBracket;
  riskClass: HealthPremiumRiskClass;
  /** Per-insurer standard premium (CHF/month) for this risk class. */
  byInsurer: Record<string, number>;
  /** 'real' = every block exposed byAgeClass data; 'derived' = multiplier fallback. */
  sourceByInsurer: Record<string, 'real' | 'derived'>;
  /** Ranked ascending. */
  ranked: Array<{ insurerId: string; price: number; source: 'real' | 'derived' }>;
  min: number | null;
  max: number | null;
  medianPrice: number | null;
  /** True when every insurer's price came from real BAG byAgeClass data. */
  allReal: boolean;
}

function buildBracketStats(
  blocks: CantonPremiumBlock[],
  bracket: HealthPremiumAgeBracket,
): BracketPremiumStats | null {
  const riskClass = HEALTH_PREMIUM_BRACKET_RISK_CLASS[bracket];
  const { byInsurer, sourceByInsurer } = aggregatePremiumsByRiskClass(blocks, riskClass);
  const ids = Object.keys(byInsurer);
  if (ids.length === 0) return null;
  const ranked = ids
    .map((id) => ({ insurerId: id, price: byInsurer[id], source: sourceByInsurer[id] }))
    .sort((a, b) => a.price - b.price);
  const prices = ranked.map((r) => r.price);
  const allReal = ranked.every((r) => r.source === 'real');
  return {
    bracket,
    riskClass,
    byInsurer,
    sourceByInsurer,
    ranked,
    min: Math.min(...prices),
    max: Math.max(...prices),
    medianPrice: median(prices),
    allReal,
  };
}

export interface CantonPremiumStats {
  canton: HealthPremiumCanton;
  cantonBagCode: string;
  /** Number of source blocks (1 for canton-level, N for commune-level). */
  sourceBlocks: number;
  /** Per-insurer adult standard premium (CHF/month), averaged if commune-level. */
  adultByInsurer: Record<string, number>;
  /** Ranked list of (insurerId, price) ascending. */
  ranked: Array<{ insurerId: string; price: number }>;
  adultMin: number | null;
  adultMax: number | null;
  adultMedian: number | null;
  /**
   * Pre-computed bracket stats for every LAMal age bracket. Leaf pages use
   * the entry for their own bracket; the canton hub uses the medians to
   * populate its age-grid.
   */
  bracketStats: Record<HealthPremiumAgeBracket, BracketPremiumStats | null>;
}

export function computeCantonStats(
  dataset: HealthPremiumsDataset,
  canton: HealthPremiumCanton,
): CantonPremiumStats | null {
  const cantonBagCode = HEALTH_PREMIUM_CANTON_BAG_CODE[canton];
  const blocks = blocksForCanton(dataset, cantonBagCode);
  if (blocks.length === 0) return null;
  const erw = aggregatePremiumsByRiskClass(blocks, 'ERW');
  const adultByInsurer = erw.byInsurer;
  const prices = Object.values(adultByInsurer);
  if (prices.length === 0) return null;
  const ranked = Object.entries(adultByInsurer)
    .map(([id, price]) => ({ insurerId: id, price }))
    .sort((a, b) => a.price - b.price);
  const bracketStats = {} as Record<HealthPremiumAgeBracket, BracketPremiumStats | null>;
  for (const ab of HEALTH_PREMIUM_AGE_BRACKETS) {
    bracketStats[ab.id] = buildBracketStats(blocks, ab.id);
  }
  return {
    canton,
    cantonBagCode,
    sourceBlocks: blocks.length,
    adultByInsurer,
    ranked,
    adultMin: Math.min(...prices),
    adultMax: Math.max(...prices),
    adultMedian: median(prices),
    bracketStats,
  };
}

/**
 * Resolve the insurer display name from the dataset's insurer directory.
 * Falls back to the raw ID if not found.
 */
function resolveInsurerName(dataset: HealthPremiumsDataset, id: string): string {
  const match = (dataset.insurers ?? []).find((ins) => ins.id === id);
  return match?.name ?? `Cassa #${id}`;
}

/** Distanza fra il premio più alto e il più basso, `null` se non c'è scelta. */
function premiumGap(min: number | null, max: number | null, locale: HealthPremiumLocale): string | null {
  return min !== null && max !== null && max > min ? formatCHF(max - min, locale) : null;
}

const EU_AGE_GROUP: Record<HealthPremiumRiskClass, HealthPremiumAgeGroup> = { KIN: '0-18', JUG: '19-25', ERW: '26+' };

/** Forchetta dei premi per chi abita in Italia (fonte UFSP, premi UE), senza infortuni. */
function italyPremiumRange(
  snapshot: EuHealthPremiums | null | undefined,
  riskClass: HealthPremiumRiskClass,
  locale: HealthPremiumLocale,
): ItalyPremiumRange | null {
  if (!snapshot) return null;
  const amounts = Object.values(snapshot.countries.IT.insurers)
    .map((insurer) => euMonthlyPremium(insurer, EU_AGE_GROUP[riskClass], false))
    .filter((amount): amount is number => amount !== null);
  if (amounts.length === 0) return null;
  return {
    year: snapshot.year,
    min: formatCHF(Math.min(...amounts), locale),
    max: formatCHF(Math.max(...amounts), locale),
  };
}

const GUIDE_SOURCE_LABELS: Record<keyof typeof HEALTH_PREMIUM_GUIDE_SOURCES, string> = {
  residencePremium: 'UFSP / BAG / FOPH / OFSP — UE / EU',
  crossBorder: 'UFSP / BAG / FOPH / OFSP — permesso G / Ausweis G / permit G / permis G',
  choiceLeaflet: 'Istituzione comune LAMal / Gemeinsame Einrichtung KVG / Institution commune LAMal',
  switching: 'Priminfo',
};

function renderGuideSources(locale: HealthPremiumLocale): string {
  const links = (Object.keys(HEALTH_PREMIUM_GUIDE_SOURCES) as Array<keyof typeof HEALTH_PREMIUM_GUIDE_SOURCES>)
    .map((key) => `<a href="${esc(HEALTH_PREMIUM_GUIDE_SOURCES[key])}" class="underline">${esc(GUIDE_SOURCE_LABELS[key])}</a>`)
    .join(' · ');
  return `<p class="s-E7ZJqo">${esc(HEALTH_PREMIUM_GUIDE_COPY[locale].sourcesLabel)}: ${links}</p>`;
}

// ── Localised copy ─────────────────────────────────────────────

interface LeafCopy {
  breadcrumbHome: string;
  breadcrumbRoot: string;
  h1: (canton: string, age: string, year: number) => string;
  intro: (canton: string, age: string, median: string, min: string, max: string, year: number) => string;
  /**
   * 1-line tagline (≤120 chars) used as the lede on per-age leaf pages.
   * Mobile-first: numbers live in the stats tiles, not in this prose, so
   * the action area (advice banner + tiles + CTA + ranking) stays above
   * the fold. The figures-laden full prose moves to the bottom
   * `editorial` section — the page text content (and Semrush
   * text-to-HTML ratio) is preserved.
   */
  introShort: (canton: string, age: string, year: number) => string;
  tableHeaders: { rank: string; insurer: string; premium: string };
  top20Title: (canton: string, age: string) => string;
  editorialTitle: string;
  editorial: (canton: string, age: string, median: string, year: number) => string;
  derivationNote: string;
  comparatorCTA: string;
  comparatorCTAText: string;
  statsLabels: { median: string; min: string; max: string; insurers: string };
  faqTitle: string;
  priceUnit: string;
  /**
   * Anchor text for the link out to the national table. The 26-canton ranking
   * used to sit inline on every leaf, byte-identical across the 26 pages of a
   * bracket; the root hub is the page whose job it is, so the leaf keeps the
   * affordance as one link instead of the whole block.
   */
  fullRankingLink: string;
  /** Unità del riquadro «Δ»: «32 casse». */
  fundsUnit: string;
  /** Localised copy for the "Variazione vs {priorYear}" section (F2 A3). */
  yoy: {
    sectionTitle: (priorYear: number) => string;
    summary: (canton: string, age: string, medianPct: string, priorYear: number, insurersCount: number) => string;
    tableCaption: (priorYear: number) => string;
    tableHeaders: { rank: string; insurer: string; delta: string };
    emptyPriorNote: (priorYear: number) => string;
  };
  /**
   * Localised copy for the tri-year trend section (B-cont-4). Renders only
   * when 2024 + 2025 + current data are all available. Falls back silently
   * when 2024 is missing (the YoY block above already covers the 2-year case).
   */
  triYear: {
    sectionTitle: (oldestYear: number, currentYear: number) => string;
    summary: (
      canton: string,
      age: string,
      oldestYear: number,
      priorYear: number,
      currentYear: number,
      yoyOlder: string,
      yoyRecent: string,
      cumulative: string,
    ) => string;
    sparklineLabel: (canton: string, age: string) => string;
  };
}

interface HubCopy {
  breadcrumbHome: string;
  h1Root: (year: number) => string;
  h1Canton: (canton: string, year: number) => string;
  introRoot: (year: number) => string;
  introCanton: (canton: string, median: string, min: string, max: string, year: number) => string;
  /**
   * 1-line tagline (≤120 chars) used as the lede on canton-hub pages.
   * Mobile-first: numbers live in the stats tiles, not in this prose, so
   * the action area (advice banner + tiles + CTA) stays above the fold.
   * The long figures-laden prose moves to the bottom `cantonContext`
   * section — the page text content (and Semrush text-to-HTML ratio)
   * is preserved.
   */
  introCantonShort: (canton: string, year: number) => string;
  ageGridTitle: (canton: string) => string;
  cantonGridTitle: string;
  cantonGridHeaders: { canton: string; median: string; min: string; max: string };
  ageGridHeaders: { age: string; median: string; slug: string };
  comparatorCTA: string;
  comparatorCTAText: string;
  viewCantonCTA: (canton: string) => string;
  openLeafCTA: string;
  rootBackgroundTitle: string;
  rootBackground: string;
  faqTitle: string;
  priceUnit: string;
  updatedLabel: string;
  /** Canton-hub YoY summary copy (F2 A3). */
  yoy: {
    sectionTitle: (priorYear: number) => string;
    cantonSummary: (canton: string, adultMedianPct: string, priorYear: number) => string;
    gridCaption: (priorYear: number) => string;
    gridHeaders: { age: string; delta: string };
  };
  /** Canton-hub tri-year trend copy (B-cont-4). */
  triYear: {
    sectionTitle: (oldestYear: number, currentYear: number) => string;
    cantonSummary: (
      canton: string,
      oldestYear: number,
      currentYear: number,
      cumulative: string,
    ) => string;
  };

}

const LEAF_COPY: Record<HealthPremiumLocale, LeafCopy> = {
  it: {
    breadcrumbHome: 'Home',
    breadcrumbRoot: 'Premi Cassa Malati',
    h1: (c, a, y) => `Premi Cassa Malati ${c} ${y} — fascia ${a}`,
    intro: (c, a, median, min, max, year) =>
      `Premi LAMal ${year} in ${c} per ${a}: mediana ${median} CHF/mese, range da ${min} a ${max} CHF. Dati ufficiali UFSP/BAG con franchigia minima (CHF 300 adulti, CHF 0 bambini), senza copertura infortuni. Confronta le principali casse malati e trova l'assicurazione più conveniente per la tua situazione familiare.`,
    introShort: (c, a, year) =>
      `Premi LAMal ${year} in ${c} — fascia ${a}. Ranking delle casse e delta sull'anno scorso.`,
    tableHeaders: { rank: 'Posizione', insurer: 'Cassa Malati', premium: 'Premio mensile' },
    top20Title: (c, a) => `Top 20 casse malati in ${c} — ${a}`,
    editorialTitle: 'Come funziona il premio LAMal in questa fascia',
    editorial: (c, a, median, year) =>
      `Sotto la legge LAMal svizzera, tutti i residenti devono stipulare un'assicurazione malattia di base. Il premio varia per cantone, regione di premio, cassa, franchigia e modello, ma dai 26 anni in su non cambia con l’età, a differenza di quanto può succedere nelle assicurazioni complementari. Per ${c} nel ${year}, la mediana della fascia ${a} si attesta su ${median} CHF/mese. I premi di questa pagina sono quelli di chi abita nel cantone. Chi abita in Italia e lavora in Svizzera ha un’altra scelta: chiedere l’esenzione entro tre mesi e restare nel SSN, oppure assicurarsi con la LAMal e pagare il premio che la cassa fissa per chi abita in Italia. La cassa più economica può cambiare ogni anno: la tabella qui sopra le ordina per prezzo e il comparatore permette di impostare residenza, età, franchigia e copertura infortuni.`,
    derivationNote:
      'Nota: per una parte delle casse manca il premio ufficiale di questa fascia; qui è stimato in proporzione al premio adulto (25% fino a 18 anni, 80% da 19 a 25). Per i valori esatti usa il comparatore o Priminfo.',
    comparatorCTA: 'Vai al comparatore',
    comparatorCTAText: 'Apri il comparatore pre-filtrato su questo cantone e fascia d\'età per vedere tutte le casse con preventivi personalizzati.',
    statsLabels: { median: 'Mediana', min: 'Premio minimo', max: 'Premio massimo', insurers: 'Casse considerate' },
    faqTitle: 'Domande frequenti',
    priceUnit: 'CHF/mese',
    fullRankingLink: 'Classifica completa dei 26 cantoni',
    fundsUnit: 'casse',
    yoy: {
      sectionTitle: (py) => `Variazione rispetto al ${py}`,
      summary: (c, a, medPct, py, n) =>
        `In ${c}, per la fascia ${a}, la variazione mediana dei premi rispetto al ${py} è di ${medPct}: è il valore centrale fra le ${n} casse che hanno una tariffa in entrambi gli anni. I due anni si confrontano a parità di regione di premio, franchigia ordinaria, modello standard e senza infortuni, e per bambini e ragazzi senza gli sconti dal terzo figlio. Le tariffe nuove sono approvate dall’Ufficio federale della sanità pubblica e pubblicate a fine settembre. La tabella mostra la variazione di ogni cassa.`,
      tableCaption: (py) => `Top 20 casse per variazione percentuale rispetto al ${py}, dalla riduzione più marcata all'aumento più alto`,
      tableHeaders: { rank: 'Posizione', insurer: 'Cassa malati', delta: `Δ vs anno prec.` },
      emptyPriorNote: (py) =>
        `I dati ${py} non sono disponibili per questa combinazione: la sezione di variazione verrà popolata al prossimo refresh dell'archivio BAG.`,
    },
    triYear: {
      sectionTitle: (oy, cy) => `Trend triennale ${oy} → ${cy}`,
      summary: (c, a, oy, py, cy, yoyOlder, yoyRecent, cum) =>
        `Premi LAMal in ${c} per la fascia ${a}, ${oy} → ${py} → ${cy}: la variazione mediana per cassa è stata di ${yoyOlder} il primo anno e di ${yoyRecent} il secondo, ${cum} in totale. Il grafico mostra invece la mediana di tutte le casse attive in ciascun anno.`,
      sparklineLabel: (c, a) => `Mediana dei premi mensili in ${c} per la fascia ${a} negli ultimi tre anni (CHF/mese)`,
    },
  },
  en: {
    breadcrumbHome: 'Home',
    breadcrumbRoot: 'Health Insurance Premiums',
    h1: (c, a, y) => `Health insurance premiums ${c} ${y} — ${a}`,
    intro: (c, a, m, min, max, year) =>
      `LAMal health insurance premiums ${year} in ${c} for ${a}: median ${m} CHF/month, range from ${min} to ${max} CHF. Official FOPH/BAG data with the minimum deductible (CHF 300 for adults, CHF 0 for children) and no accident cover. Compare the main health funds and find the most affordable insurer for your situation.`,
    introShort: (c, a, year) =>
      `LAMal premiums ${year} in ${c} — bracket ${a}. Fund ranking and YoY delta vs last year.`,
    tableHeaders: { rank: 'Rank', insurer: 'Health fund', premium: 'Monthly premium' },
    top20Title: (c, a) => `Top 20 health funds in ${c} — ${a}`,
    editorialTitle: 'How the LAMal premium works in this bracket',
    editorial: (c, a, m, year) =>
      `Under Swiss LAMal law, every resident must hold a basic health insurance. The premium varies by canton, premium region and health fund, but it is flat across all adults aged 26 and over — there is no age-based increase inside LAMal itself (unlike supplementary LCA cover). In ${c} for ${year}, the median for bracket ${a} is ${m} CHF/month. The premiums on this page are for people who live in the canton. People who live in Italy and work in Switzerland have a different choice: request an exemption within three months and stay in the SSN, or insure themselves under LAMal and pay the premium their fund sets for residents of Italy. The cheapest fund can change every year: the table above lists them by price, and in the comparator you can set residence, age, deductible and accident cover.`,
    derivationNote:
      'Note: the official premium for this bracket is missing for some funds; here it is estimated as a share of the adult premium (25% up to age 18, 80% from 19 to 25). For exact figures use the comparator or Priminfo.',
    comparatorCTA: 'Open the comparator',
    comparatorCTAText: 'Pre-filtered on this canton and age bracket — see every fund with a personalised quote.',
    statsLabels: { median: 'Median', min: 'Lowest premium', max: 'Highest premium', insurers: 'Funds surveyed' },
    faqTitle: 'Frequently asked questions',
    priceUnit: 'CHF/month',
    fullRankingLink: 'Full ranking of all 26 cantons',
    fundsUnit: 'funds',
    yoy: {
      sectionTitle: (py) => `Change vs ${py}`,
      summary: (c, a, medPct, py, n) =>
        `In ${c}, for bracket ${a}, the median premium change from ${py} is ${medPct}: it is the middle value among the ${n} funds with a tariff in both years. The two years are compared for the same premium region, ordinary deductible, standard model and no accident cover, and for children without the discounts from the third child on. New tariffs are approved by the Federal Office of Public Health and published in late September. The table shows the change for each fund.`,
      tableCaption: (py) => `Top 20 funds by percentage change vs ${py}, from biggest drop to biggest rise`,
      tableHeaders: { rank: 'Rank', insurer: 'Health fund', delta: `Δ vs prior year` },
      emptyPriorNote: (py) =>
        `${py} data is not available for this combination: the change section will populate on the next BAG archive refresh.`,
    },
    triYear: {
      sectionTitle: (oy, cy) => `Three-year trend ${oy} → ${cy}`,
      summary: (c, a, oy, py, cy, yoyOlder, yoyRecent, cum) =>
        `LAMal premiums in ${c} for ${a}, ${oy} → ${py} → ${cy}: the median change per fund was ${yoyOlder} in the first year and ${yoyRecent} in the second, ${cum} overall. The chart shows the median of all funds active in each year.`,
      sparklineLabel: (c, a) => `Median monthly premium in ${c} for ${a} over the last three years (CHF/month)`,
    },
  },
  de: {
    breadcrumbHome: 'Startseite',
    breadcrumbRoot: 'Krankenkassenprämien',
    h1: (c, a, y) => `Krankenkassenprämien ${c} ${y} — ${a}`,
    intro: (c, a, m, min, max, year) =>
      `KVG-Prämien ${year} in ${c} für ${a}: Median ${m} CHF/Monat, Spannweite von ${min} bis ${max} CHF. Offizielle BAG/UFSP-Daten mit Mindestfranchise (CHF 300 Erwachsene, CHF 0 Kinder) und ohne Unfalldeckung. Vergleichen Sie die wichtigsten Krankenkassen und finden Sie den günstigsten Versicherer für Ihre Situation.`,
    introShort: (c, a, year) =>
      `KVG-Prämien ${year} in ${c} — Altersgruppe ${a}. Kassen-Ranking und Vorjahresveränderung.`,
    tableHeaders: { rank: 'Rang', insurer: 'Krankenkasse', premium: 'Monatsprämie' },
    top20Title: (c, a) => `Top 20 Krankenkassen in ${c} — ${a}`,
    editorialTitle: 'Wie die KVG-Prämie in dieser Gruppe funktioniert',
    editorial: (c, a, m, year) =>
      `Nach dem Schweizer KVG müssen alle Einwohner eine Grundversicherung abschliessen. Die Prämie variiert nach Kanton, Prämienregion und Krankenkasse, ist aber für alle Erwachsenen ab 26 Jahren einheitlich — innerhalb des KVG selbst gibt es keinen altersbedingten Prämienanstieg (im Gegensatz zur Zusatzversicherung VVG). In ${c} beträgt der Median für die Kategorie ${a} im Jahr ${year} ${m} CHF/Monat. Die Prämien auf dieser Seite gelten für Personen, die im Kanton wohnen. Wer in Italien wohnt und in der Schweiz arbeitet, hat eine andere Wahl: innerhalb von drei Monaten die Befreiung beantragen und im SSN bleiben oder sich nach KVG versichern und die Prämie zahlen, die die Kasse für Personen mit Wohnsitz in Italien festlegt. Die günstigste Kasse kann jedes Jahr wechseln: Die Tabelle oben ordnet sie nach Preis, im Vergleich lassen sich Wohnsitz, Alter, Franchise und Unfalldeckung einstellen.`,
    derivationNote:
      'Hinweis: Für einen Teil der Kassen fehlt die offizielle Prämie dieser Altersgruppe; hier ist sie als Anteil der Erwachsenenprämie geschätzt (25% bis 18 Jahre, 80% von 19 bis 25). Genaue Werte liefern der Vergleich und Priminfo.',
    comparatorCTA: 'Zum Prämienvergleich',
    comparatorCTAText: 'Vorgefiltert auf diesen Kanton und Altersbereich — sehen Sie alle Kassen mit personalisiertem Angebot.',
    statsLabels: { median: 'Median', min: 'Tiefste Prämie', max: 'Höchste Prämie', insurers: 'Berücksichtigte Kassen' },
    faqTitle: 'Häufige Fragen',
    priceUnit: 'CHF/Monat',
    fullRankingLink: 'Vollständiges Ranking aller 26 Kantone',
    fundsUnit: 'Kassen',
    yoy: {
      sectionTitle: (py) => `Veränderung gegenüber ${py}`,
      summary: (c, a, medPct, py, n) =>
        `In ${c} liegt der Median der Prämienveränderungen für die Gruppe ${a} gegenüber ${py} bei ${medPct}: Das ist der mittlere Wert in der Rangfolge der ${n} Kassen mit einem Tarif in beiden Jahren. Verglichen wird bei gleicher Prämienregion, ordentlicher Franchise, Standardmodell und ohne Unfall, bei Kindern ohne die Rabatte ab dem dritten Kind. Die neuen Tarife genehmigt das Bundesamt für Gesundheit, veröffentlicht werden sie Ende September. Die Tabelle zeigt die Veränderung jeder Kasse.`,
      tableCaption: (py) => `Top 20 Kassen nach prozentualer Veränderung vs ${py}, vom grössten Rückgang bis zur grössten Erhöhung`,
      tableHeaders: { rank: 'Rang', insurer: 'Krankenkasse', delta: `Δ vs Vorjahr` },
      emptyPriorNote: (py) =>
        `${py}-Daten sind für diese Kombination nicht verfügbar: Der Veränderungsabschnitt wird beim nächsten BAG-Archiv-Refresh befüllt.`,
    },
    triYear: {
      sectionTitle: (oy, cy) => `Dreijahres-Trend ${oy} → ${cy}`,
      summary: (c, a, oy, py, cy, yoyOlder, yoyRecent, cum) =>
        `KVG-Prämien in ${c} für ${a}, ${oy} → ${py} → ${cy}: Der Median der Veränderungen pro Kasse betrug ${yoyOlder} im ersten und ${yoyRecent} im zweiten Jahr, insgesamt ${cum}. Die Grafik zeigt den Median aller im jeweiligen Jahr aktiven Kassen.`,
      sparklineLabel: (c, a) => `Medianprämie pro Monat in ${c} für ${a} in den letzten drei Jahren (CHF/Monat)`,
    },
  },
  fr: {
    breadcrumbHome: 'Accueil',
    breadcrumbRoot: 'Primes assurance maladie',
    h1: (c, a, y) => `Primes assurance maladie ${c} ${y} — ${a}`,
    intro: (c, a, m, min, max, year) =>
      `Primes LAMal ${year} à ${c} pour ${a} : médiane ${m} CHF/mois, plage de ${min} à ${max} CHF. Données officielles OFSP/BAG avec franchise minimale (CHF 300 adultes, CHF 0 enfants) et sans couverture accident. Comparez les principales caisses maladie et trouvez l'assureur le plus avantageux pour votre situation.`,
    introShort: (c, a, year) =>
      `Primes LAMal ${year} à ${c} — tranche ${a}. Classement des caisses et variation sur un an.`,
    tableHeaders: { rank: 'Rang', insurer: 'Caisse maladie', premium: 'Prime mensuelle' },
    top20Title: (c, a) => `Top 20 caisses maladie à ${c} — ${a}`,
    editorialTitle: 'Comment la prime LAMal fonctionne dans cette tranche',
    editorial: (c, a, m, year) =>
      `Selon la loi suisse LAMal, tout résident doit souscrire une assurance maladie de base. La prime varie selon le canton, la région de prime et la caisse, mais elle est la même pour tous les adultes dès 26 ans — aucune hausse liée à l'âge dans la LAMal elle-même (contrairement à la LCA complémentaire). À ${c} en ${year}, la médiane pour la tranche ${a} s'établit à ${m} CHF/mois. Les primes de cette page concernent les personnes qui habitent dans le canton. Celles qui habitent en Italie et travaillent en Suisse ont un autre choix : demander l’exemption dans les trois mois et rester au SSN, ou s’assurer selon la LAMal et payer la prime que la caisse fixe pour les habitants de l’Italie. La caisse la moins chère peut changer chaque année : le tableau ci-dessus les classe par prix et le comparateur permet de régler domicile, âge, franchise et couverture accident.`,
    derivationNote:
      'Note : pour certaines caisses, la prime officielle de cette tranche manque ; elle est estimée ici en proportion de la prime adulte (25 % jusqu’à 18 ans, 80 % de 19 à 25 ans). Pour les valeurs exactes, utilisez le comparateur ou Priminfo.',
    comparatorCTA: 'Ouvrir le comparateur',
    comparatorCTAText: 'Pré-filtré sur ce canton et cette tranche d\'âge — voir toutes les caisses avec devis personnalisé.',
    statsLabels: { median: 'Médiane', min: 'Prime la plus basse', max: 'Prime la plus élevée', insurers: 'Caisses analysées' },
    faqTitle: 'Questions fréquentes',
    priceUnit: 'CHF/mois',
    fullRankingLink: 'Classement complet des 26 cantons',
    fundsUnit: 'caisses',
    yoy: {
      sectionTitle: (py) => `Variation par rapport à ${py}`,
      summary: (c, a, medPct, py, n) =>
        `Pour ${c}, tranche ${a}, la variation médiane des primes par rapport à ${py} est de ${medPct} : c’est la valeur centrale parmi les ${n} caisses qui ont un tarif les deux années. Les deux années sont comparées à région de prime, franchise ordinaire et modèle standard identiques, sans accident, et pour les enfants sans les rabais accordés dès le troisième enfant. Les nouveaux tarifs sont approuvés par l’Office fédéral de la santé publique et publiés fin septembre. Le tableau montre la variation de chaque caisse.`,
      tableCaption: (py) => `Top 20 caisses par variation en pourcentage vs ${py}, de la plus forte baisse à la plus forte hausse`,
      tableHeaders: { rank: 'Rang', insurer: 'Caisse maladie', delta: `Δ vs année préc.` },
      emptyPriorNote: (py) =>
        `Les données ${py} ne sont pas disponibles pour cette combinaison : la section variation sera remplie au prochain rafraîchissement de l'archive BAG.`,
    },
    triYear: {
      sectionTitle: (oy, cy) => `Tendance triennale ${oy} → ${cy}`,
      summary: (c, a, oy, py, cy, yoyOlder, yoyRecent, cum) =>
        `Primes LAMal, ${c}, tranche ${a}, ${oy} → ${py} → ${cy} : la variation médiane par caisse a été de ${yoyOlder} la première année et de ${yoyRecent} la seconde, soit ${cum} au total. Le graphique montre la médiane de toutes les caisses actives chaque année.`,
      sparklineLabel: (c, a) => `Prime mensuelle médiane à ${c} pour ${a} sur les trois dernières années (CHF/mois)`,
    },
  },
};

const HUB_COPY: Record<HealthPremiumLocale, HubCopy> = {
  it: {
    breadcrumbHome: 'Home',
    h1Root: (y) => `Premi Cassa Malati ${y} per cantone e fascia d'età`,
    h1Canton: (c, y) => `${c} — Premi Cassa Malati ${y}`,
    introRoot: (y) =>
      `Il sistema LAMal svizzero impone a ogni residente un'assicurazione malattia di base. I premi ${y} variano in modo significativo fra cantoni, regioni premio e fasce d'età: questa è la pagina hub del nostro monitor dei premi, con dati ufficiali UFSP/BAG aggiornati ogni anno. Per ognuno dei 26 cantoni trovi mediana, minimo e massimo del premio mensile in 6 fasce d'età. I premi cantonali riguardano chi abita in Svizzera: chi abita in Italia e lavora in Svizzera può restare nel SSN grazie al diritto di opzione, oppure assicurarsi con la LAMal pagando il premio fissato per chi abita in Italia. Ogni pagina porta al comparatore, dove puoi impostare la residenza in Svizzera o in Italia.`,
    introCanton: (c, m, min, max, y) =>
      `Panoramica dei premi LAMal ${y} nel ${c} per tutte le fasce d'età: mediana ${m} CHF/mese, range da ${min} a ${max} CHF fra le casse attive. I valori provengono da UFSP/BAG (franchigia 300 adulti, senza infortuni). Usa la griglia sotto per aprire la pagina della fascia d'età che ti interessa e vedere la classifica completa delle casse.`,
    introCantonShort: (c, y) =>
      `Premi LAMal ${y} nel ${c}: mediana, range e ranking nazionale per scegliere la cassa più conveniente.`,
    ageGridTitle: (c) => `Mediane per fascia di età in ${c}`,
    cantonGridTitle: 'Mediane per cantone — fascia adulti (26+)',
    cantonGridHeaders: { canton: 'Cantone', median: 'Mediana', min: 'Minimo', max: 'Massimo' },
    ageGridHeaders: { age: 'Fascia', median: 'Mediana', slug: 'Apri' },
    comparatorCTA: 'Apri il comparatore',
    comparatorCTAText: 'Trova la cassa più conveniente per la tua situazione',
    viewCantonCTA: (c) => `Apri la pagina ${c}`,
    openLeafCTA: 'Apri',
    rootBackgroundTitle: 'Cosa copre la LAMal',
    rootBackground:
      "La legge federale sull'assicurazione malattia (LAMal) garantisce a tutti i residenti in Svizzera — e ai frontalieri che scelgono il sistema svizzero — le prestazioni mediche di base: visite mediche, ricoveri in reparto comune, farmaci della lista positiva, maternità, psichiatria di base, fisioterapia prescritta. Non copre cure dentali di routine, stanze private, medicina alternativa non riconosciuta, lenti a contatto: per questi serve una complementare (LCA).",
    faqTitle: 'Domande frequenti',
    priceUnit: 'CHF/mese',
    updatedLabel: 'Aggiornato',
    yoy: {
      sectionTitle: (py) => `Variazione rispetto al ${py}`,
      cantonSummary: (c, adultPct, py) =>
        `Per gli adulti dai 26 anni in ${c} la variazione mediana dei premi rispetto al ${py} è di ${adultPct}. La tabella mostra la stessa misura per ogni fascia d’età, calcolata sulle casse con una tariffa in entrambi gli anni (fonte: archivio premi UFSP/BAG).`,
      gridCaption: (py) => `Variazione mediana per fascia di età (${py} → anno corrente)`,
      gridHeaders: { age: 'Fascia', delta: 'Δ vs anno precedente' },
    },
    triYear: {
      sectionTitle: (oy, cy) => `Trend triennale ${oy} → ${cy}`,
      cantonSummary: (c, oy, cy, cum) =>
        `Fra il ${oy} e il ${cy} i premi per adulti (26+) in ${c} sono cambiati complessivamente di ${cum}: è la somma composta delle variazioni mediane per cassa dei due anni. Il grafico mostra la mediana di tutte le casse attive in ciascun anno.`,
    },
  },
  en: {
    breadcrumbHome: 'Home',
    h1Root: (y) => `Swiss health insurance premiums ${y} by canton and age`,
    h1Canton: (c, y) => `${c} — Health insurance premiums ${y}`,
    introRoot: (y) =>
      `The Swiss LAMal system requires every resident to hold basic health insurance. ${y} premiums vary substantially by canton, premium region and age bracket: this hub is the entry point to our premium tracker, with official FOPH/BAG data refreshed annually. For each of the 26 cantons you will find the median, minimum and maximum monthly premium across 6 age brackets. Cantonal premiums are for people who live in Switzerland: those who live in Italy and work in Switzerland can stay in the Italian SSN under the right of option, or insure themselves under LAMal and pay the premium set for residents of Italy. Every page links to the comparator, where you can set Switzerland or Italy as your residence.`,
    introCanton: (c, m, min, max, y) =>
      `${y} LAMal premium overview in ${c} across all age brackets: median ${m} CHF/month, range from ${min} to ${max} CHF across active health funds. Data from FOPH/BAG (CHF 300 deductible for adults, no accident cover). Use the grid below to open the age bracket you need and see the full ranking of funds.`,
    introCantonShort: (c, y) =>
      `${y} LAMal premiums in ${c}: median, range and national ranking to pick the cheapest fund.`,
    ageGridTitle: (c) => `Median by age bracket in ${c}`,
    cantonGridTitle: 'Median by canton — adult bracket (26+)',
    cantonGridHeaders: { canton: 'Canton', median: 'Median', min: 'Min', max: 'Max' },
    ageGridHeaders: { age: 'Bracket', median: 'Median', slug: 'Open' },
    comparatorCTA: 'Open the comparator',
    comparatorCTAText: 'Find the most affordable fund for your situation',
    viewCantonCTA: (c) => `Open ${c}`,
    openLeafCTA: 'Open',
    rootBackgroundTitle: 'What LAMal covers',
    rootBackground:
      'The Swiss Federal Health Insurance Act (LAMal) guarantees every resident — and cross-border workers electing the Swiss system — basic medical care: doctor visits, ward-level hospital stays, prescription drugs on the positive list, maternity, basic psychiatry, prescribed physiotherapy. It does not cover routine dental care, private rooms, non-recognised alternative medicine, contact lenses: for these you need supplementary cover (LCA/VVG).',
    faqTitle: 'Frequently asked questions',
    priceUnit: 'CHF/month',
    updatedLabel: 'Updated',
    yoy: {
      sectionTitle: (py) => `Change vs ${py}`,
      cantonSummary: (c, adultPct, py) =>
        `For adults aged 26 and over in ${c}, the median premium change from ${py} is ${adultPct}. The table shows the same measure for every age bracket, based on funds with a tariff in both years (source: FOPH/BAG premium archive).`,
      gridCaption: (py) => `Median change by age bracket (${py} → current year)`,
      gridHeaders: { age: 'Bracket', delta: 'Δ vs prior year' },
    },
    triYear: {
      sectionTitle: (oy, cy) => `Three-year trend ${oy} → ${cy}`,
      cantonSummary: (c, oy, cy, cum) =>
        `Between ${oy} and ${cy} adult (26+) premiums in ${c} changed by ${cum} overall, compounding the two yearly median changes per fund. The chart shows the median of all funds active in each year.`,
    },
  },
  de: {
    breadcrumbHome: 'Startseite',
    h1Root: (y) => `Krankenkassenprämien ${y} nach Kanton und Altersgruppe`,
    h1Canton: (c, y) => `${c} — Krankenkassenprämien ${y}`,
    introRoot: (y) =>
      `Das Schweizer KVG verpflichtet jeden Einwohner zu einer Grundversicherung. Die Prämien ${y} variieren deutlich nach Kanton, Prämienregion und Altersgruppe: Diese Hub-Seite ist der Einstieg zu unserem Prämienmonitor mit amtlichen BAG/UFSP-Daten, jährlich aktualisiert. Für jeden der 26 Kantone finden Sie Median, Minimum und Maximum der Monatsprämie in 6 Altersgruppen. Kantonale Prämien gelten für Personen mit Wohnsitz in der Schweiz: Wer in Italien wohnt und in der Schweiz arbeitet, kann dank Optionsrecht im italienischen SSN bleiben oder sich nach KVG versichern und die für Italien festgelegte Prämie zahlen. Jede Seite führt zum Vergleich, in dem Sie Wohnsitz Schweiz oder Italien wählen können.`,
    introCanton: (c, m, min, max, y) =>
      `Übersicht der KVG-Prämien ${y} in ${c} für alle Altersgruppen: Median ${m} CHF/Monat, Spanne von ${min} bis ${max} CHF bei den aktiven Krankenkassen. Daten aus BAG/UFSP (Franchise 300 Erwachsene, ohne Unfall). Wählen Sie in der Tabelle die gewünschte Altersgruppe, um das vollständige Kassen-Ranking zu sehen.`,
    introCantonShort: (c, y) =>
      `KVG-Prämien ${y} in ${c}: Median, Spanne und nationales Ranking, um die günstigste Kasse zu wählen.`,
    ageGridTitle: (c) => `Median nach Altersgruppe in ${c}`,
    cantonGridTitle: 'Median nach Kanton — Erwachsene (26+)',
    cantonGridHeaders: { canton: 'Kanton', median: 'Median', min: 'Min', max: 'Max' },
    ageGridHeaders: { age: 'Gruppe', median: 'Median', slug: 'Öffnen' },
    comparatorCTA: 'Prämienvergleich öffnen',
    comparatorCTAText: 'Finden Sie die günstigste Kasse für Ihre Situation',
    viewCantonCTA: (c) => `${c} öffnen`,
    openLeafCTA: 'Öffnen',
    rootBackgroundTitle: 'Was das KVG abdeckt',
    rootBackground:
      'Das Bundesgesetz über die Krankenversicherung (KVG) garantiert allen Einwohnern — und Grenzgängern, die sich für das Schweizer System entscheiden — die medizinische Grundversorgung: Arztbesuche, Spitalaufenthalte in allgemeiner Abteilung, Medikamente auf der Spezialitätenliste, Mutterschaft, psychiatrische Grundversorgung, ärztlich verordnete Physiotherapie. Nicht abgedeckt sind Routinezahnbehandlungen, Privatzimmer, nicht anerkannte Alternativmedizin, Kontaktlinsen: dafür braucht es eine Zusatzversicherung (VVG).',
    faqTitle: 'Häufige Fragen',
    priceUnit: 'CHF/Monat',
    updatedLabel: 'Aktualisiert',
    yoy: {
      sectionTitle: (py) => `Veränderung gegenüber ${py}`,
      cantonSummary: (c, adultPct, py) =>
        `Für Erwachsene ab 26 Jahren liegt der Median der Prämienveränderungen in ${c} gegenüber ${py} bei ${adultPct}. Die Tabelle zeigt dieselbe Grösse für jede Altersgruppe, berechnet aus den Kassen mit einem Tarif in beiden Jahren (Quelle: Prämienarchiv des BAG).`,
      gridCaption: (py) => `Mediane Veränderung nach Altersgruppe (${py} → laufendes Jahr)`,
      gridHeaders: { age: 'Gruppe', delta: 'Δ vs Vorjahr' },
    },
    triYear: {
      sectionTitle: (oy, cy) => `Dreijahres-Trend ${oy} → ${cy}`,
      cantonSummary: (c, oy, cy, cum) =>
        `Zwischen ${oy} und ${cy} haben sich die Prämien für Erwachsene (26+) in ${c} insgesamt um ${cum} verändert: Das ist die Verkettung der Medianveränderungen beider Jahre. Die Grafik zeigt den Median aller im jeweiligen Jahr aktiven Kassen.`,
    },
  },
  fr: {
    breadcrumbHome: 'Accueil',
    h1Root: (y) => `Primes d'assurance maladie ${y} par canton et tranche d'âge`,
    h1Canton: (c, y) => `${c} — Primes assurance maladie ${y}`,
    introRoot: (y) =>
      `Le système LAMal suisse oblige tout résident à souscrire une assurance maladie de base. Les primes ${y} varient sensiblement selon le canton, la région de prime et la tranche d'âge : cette page hub est le point d'entrée de notre moniteur des primes, avec des données officielles OFSP/BAG mises à jour chaque année. Pour chacun des 26 cantons, vous trouvez la médiane, le minimum et le maximum de la prime mensuelle pour 6 tranches d'âge. Les primes cantonales concernent les personnes domiciliées en Suisse : celles qui habitent en Italie et travaillent en Suisse peuvent rester au SSN italien grâce au droit d’option, ou s’assurer selon la LAMal et payer la prime fixée pour les habitants de l’Italie. Chaque page renvoie au comparateur, où vous pouvez choisir la Suisse ou l’Italie comme domicile.`,
    introCanton: (c, m, min, max, y) =>
      `Aperçu des primes LAMal ${y} à ${c} pour toutes les tranches d'âge : médiane ${m} CHF/mois, plage de ${min} à ${max} CHF entre les caisses actives. Données OFSP/BAG (franchise 300 adultes, sans accident). Utilisez la grille ci-dessous pour ouvrir la tranche d'âge souhaitée et voir le classement complet des caisses.`,
    introCantonShort: (c, y) =>
      `Primes LAMal ${y} à ${c} : médiane, plage et classement national pour choisir la caisse la moins chère.`,
    ageGridTitle: (c) => `Médiane par tranche d'âge à ${c}`,
    cantonGridTitle: 'Médiane par canton — adultes (26+)',
    cantonGridHeaders: { canton: 'Canton', median: 'Médiane', min: 'Min', max: 'Max' },
    ageGridHeaders: { age: 'Tranche', median: 'Médiane', slug: 'Ouvrir' },
    comparatorCTA: 'Ouvrir le comparateur',
    comparatorCTAText: 'Trouvez la caisse la plus avantageuse pour votre situation',
    viewCantonCTA: (c) => `Ouvrir ${c}`,
    openLeafCTA: 'Ouvrir',
    rootBackgroundTitle: 'Ce que couvre la LAMal',
    rootBackground:
      "La loi fédérale sur l'assurance maladie (LAMal) garantit à tout résident — et aux frontaliers ayant choisi le système suisse — les soins médicaux de base : consultations, hospitalisation en division commune, médicaments de la liste des spécialités, maternité, psychiatrie de base, physiothérapie prescrite. Elle ne couvre pas les soins dentaires de routine, la chambre privée, les médecines alternatives non reconnues, les lentilles de contact : il faut pour cela une complémentaire (LCA).",
    faqTitle: 'Questions fréquentes',
    priceUnit: 'CHF/mois',
    updatedLabel: 'Mis à jour',
    yoy: {
      sectionTitle: (py) => `Variation par rapport à ${py}`,
      cantonSummary: (c, adultPct, py) =>
        `Pour les adultes dès 26 ans, ${c} : la variation médiane des primes par rapport à ${py} est de ${adultPct}. Le tableau montre la même mesure pour chaque tranche d’âge, calculée sur les caisses qui ont un tarif les deux années (source : archives des primes OFSP/BAG).`,
      gridCaption: (py) => `Variation médiane par tranche d'âge (${py} → année courante)`,
      gridHeaders: { age: 'Tranche', delta: 'Δ vs année préc.' },
    },
    triYear: {
      sectionTitle: (oy, cy) => `Tendance triennale ${oy} → ${cy}`,
      cantonSummary: (c, oy, cy, cum) =>
        `Entre ${oy} et ${cy}, les primes des adultes (26+), ${c}, ont changé de ${cum} au total : c’est le cumul des variations médianes par caisse des deux années. Le graphique montre la médiane de toutes les caisses actives chaque année.`,
    },
  },
};

// ── Page builders ─────────────────────────────────────────────

interface LeafInputs {
  locale: HealthPremiumLocale;
  canton: HealthPremiumCanton;
  age: HealthPremiumAgeBracket;
  dataset: HealthPremiumsDataset;
  stats: CantonPremiumStats;
  allCantonStats: Record<HealthPremiumCanton, CantonPremiumStats | null>;
  canonicalPath: string;
  alternates: Record<HealthPremiumLocale, string>;
  today: Date;
  /** Year-over-year delta for this canton; null when prior-year data absent. */
  yoy: YoyCantonDelta | null;
  /** Tri-year trend (oldest→prior→current); null when no archive available. */
  triYear: TriYearCantonDelta | null;
  /** Premi UFSP per chi abita in Italia; `null` se lo snapshot dell'anno manca. */
  italianPremiums?: EuHealthPremiums | null;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

/**
 * Explain the Swiss-residence cohort behind cantonal figures separately from
 * Italy-resident cross-border insurance, temporary-stay care and S1 registration.
 */
export function renderHealthPremiumFrontalierContext(args: {
  locale: HealthPremiumLocale;
  canton: string;
  age: string;
  ageId: string;
  year: number;
  median: string;
  min: string;
  max: string;
}): string {
  const { locale, canton, age, year, median, min, max } = args;
  const copy = {
    it: {
      h: `Premi cantonali e domicilio: come leggere il confronto`,
      p1: `Questi dati riguardano l’assicurazione per residenti in Svizzera: ${canton}, fascia ${age}, anno ${year}, mediana CHF ${median}/mese e intervallo CHF ${min}–${max}. Non sono premi per frontalieri domiciliati in Italia. Confrontare soltanto profili omogenei per regione di premio, età, franchigia, infortuni e modello; la mediana del gruppo non è un preventivo personale.`,
      p2: `Per i residenti in Italia assicurati LAMal si applicano premi del Paese di domicilio, modello standard e franchigia ordinaria; HMO, Telmed e franchigie opzionali non sono disponibili. Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone.`,
      p3: `Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio.`,
      p4: `Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera.`,
    },
    en: {
      h: `Cantonal premiums and residence: reading this comparison`,
      p1: `These figures concern insurance for Swiss residents: ${canton}, ${age} age bracket, year ${year}, median CHF ${median}/month and range CHF ${min}–${max}. They are not premiums for cross-border workers resident in Italy. Compare matching premium region, age, deductible, accident cover and model; a group median is not a personal quote.`,
      p2: `Italy-resident LAMal policyholders pay country-of-residence premiums with standard insurance and the ordinary deductible; HMO, Telmed and optional deductibles are unavailable. The right of option depends on citizenship and residence. Eligible workers choosing the SSN must formally request exemption from the competent authority in their canton of employment within three months of starting their contract; SSN registration alone is insufficient. The choice cannot be changed freely: check any new circumstances with the canton.`,
      p3: `LAMal-insured people resident in Italy receive form S1 from their insurer and register it with the competent Italian healthcare institution to access care under the rules of their country of residence.`,
      p4: `During a temporary stay in Switzerland, people entitled to use the EHIC can receive medically necessary public healthcare, taking account of the treatment and length of stay, on the conditions and at the costs applicable to locally insured people. This is not limited to emergencies and is not necessarily free. The EHIC does not cover travel for planned treatment, private care or repatriation; planned treatment and care in the country of residence follow separate procedures to check beforehand with the ASL and insurer. Eligibility also depends on insurance affiliation and citizenship: do not assume every card can be used in Switzerland.`,
    },
    de: {
      h: `Kantonale Prämien und Wohnsitz: den Vergleich einordnen`,
      p1: `Diese Daten betreffen Versicherungen für Personen mit Wohnsitz in der Schweiz: ${canton}, Altersgruppe ${age}, Jahr ${year}, Median CHF ${median}/Monat und Spanne CHF ${min}–${max}. Sie sind keine Prämien für Grenzgänger mit Wohnsitz in Italien. Nur gleiche Prämienregion, Altersgruppe, Franchise, Unfalldeckung und Modelle vergleichen; der Gruppenmedian ist keine persönliche Offerte.`,
      p2: `Für KVG-Versicherte mit Wohnsitz in Italien gelten Prämien des Wohnsitzlands, Standardversicherung und ordentliche Franchise; HMO, Telmed und Wahlfranchisen sind nicht verfügbar. Das Optionsrecht hängt von Staatsangehörigkeit und Wohnsitz ab. Berechtigte, die den SSN wählen, müssen innerhalb von drei Monaten nach Vertragsbeginn bei der zuständigen Behörde des Arbeitskantons formell die Befreiung beantragen; die SSN-Anmeldung allein genügt nicht. Die Wahl lässt sich nicht frei ändern: Neue Umstände sind mit dem Kanton zu prüfen.`,
      p3: `In Italien wohnhafte KVG-Versicherte erhalten vom Versicherer das Formular S1 und registrieren es bei der zuständigen italienischen Gesundheitsinstitution, um Leistungen nach den Regeln des Wohnsitzlands zu erhalten.`,
      p4: `Bei einem vorübergehenden Aufenthalt in der Schweiz können Personen mit Anspruch auf Nutzung der EHIC medizinisch notwendige Leistungen im öffentlichen Gesundheitssystem erhalten, unter Berücksichtigung der Behandlung und Aufenthaltsdauer, zu den Bedingungen und Kosten für lokal Versicherte. Dies ist nicht auf Notfälle beschränkt und nicht zwingend kostenlos. Die EHIC deckt weder Reisen für geplante Behandlungen noch private Versorgung oder Rücktransport; geplante Behandlungen und Versorgung im Wohnsitzland folgen eigenen Verfahren, die vorab mit ASL und Versicherer zu klären sind. Die Berechtigung hängt auch von Versicherungszugehörigkeit und Staatsangehörigkeit ab: Nicht jede Karte ist automatisch in der Schweiz nutzbar.`,
    },
    fr: {
      h: `Primes cantonales et domicile : comprendre le comparatif`,
      p1: `Ces données concernent les assurés domiciliés en Suisse : ${canton}, tranche ${age}, année ${year}, médiane CHF ${median}/mois et fourchette CHF ${min}–${max}. Ce ne sont pas les primes des frontaliers domiciliés en Italie. Comparer des profils identiques quant à la région de prime, l’âge, la franchise, les accidents et le modèle ; la médiane du groupe n’est pas un devis personnel.`,
      p2: `Pour les assurés LAMal résidant en Italie, les primes du pays de domicile, le modèle standard et la franchise ordinaire s’appliquent ; HMO, Telmed et franchises à option ne sont pas disponibles. Le droit d’option dépend de la nationalité et du domicile. Les personnes éligibles choisissant le SSN doivent demander formellement l’exemption à l’autorité compétente du canton de travail dans les trois mois suivant le début du contrat ; l’inscription au SSN seule ne suffit pas. Le choix ne se modifie pas librement : vérifier les nouveaux événements auprès du canton.`,
      p3: `Les assurés LAMal domiciliés en Italie reçoivent le formulaire S1 de leur assureur et le font enregistrer auprès de l’institution sanitaire italienne compétente pour accéder aux prestations selon les règles du pays de résidence.`,
      p4: `Pendant un séjour temporaire en Suisse, les personnes autorisées à utiliser la CEAM peuvent recevoir les soins médicalement nécessaires du système public, compte tenu du traitement et de la durée du séjour, aux conditions et aux coûts applicables aux assurés locaux. Cela ne se limite pas aux urgences et ne garantit pas la gratuité. La CEAM ne couvre pas les voyages pour soins programmés, les soins privés ou le rapatriement ; les soins programmés et la couverture dans le pays de résidence suivent des procédures distinctes à vérifier au préalable avec l’ASL et l’assureur. L’éligibilité dépend aussi de l’affiliation et de la nationalité : toute carte n’est pas automatiquement utilisable en Suisse.`,
    },
  };
  const c = copy[locale] || copy.it;
  return `<section class="s-ziawP1" aria-labelledby="frontalierContext">
    <h2 id="frontalierContext" style="${H2_STYLE}">${esc(c.h)}</h2>
    <p class="s-KwuhOL">${esc(c.p1)}</p>
    <p class="s-KwuhOL">${esc(c.p2)}</p>
    <p class="s-KwuhOL">${esc(c.p3)}</p>
    <p class="s-E7ZJqo">${esc(c.p4)}</p>
    <p class="s-E7ZJqo"><a href="https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero">UFSP / BAG / FOPH / OFSP — S1</a> · <a href="https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en">EU — TEAM / EHIC / CEAM</a></p>
  </section>`;
}

/**
 * Compute the canton's ranking position relative to all other cantons in
 * Switzerland for the matching age bracket (or the adult median when `age`
 * is omitted, i.e. for the canton-hub page). Returns position as
 * `1..total` where 1 = cheapest. Cantons with no data are excluded from
 * the denominator.
 */
function computeCantonRanking(
  allCantonStats: Record<HealthPremiumCanton, CantonPremiumStats | null>,
  currentCanton: HealthPremiumCanton,
  age: HealthPremiumAgeBracket | null,
): { position: number; total: number } | null {
  const prices: Array<{ canton: HealthPremiumCanton; price: number }> = [];
  for (const c of HEALTH_PREMIUM_CANTONS) {
    const s = allCantonStats[c];
    if (!s) continue;
    let price: number | null = null;
    if (age) {
      const bs = s.bracketStats[age];
      if (bs && bs.medianPrice !== null && bs.allReal) {
        price = bs.medianPrice;
      } else {
        const adultMed = s.adultMedian ?? null;
        if (adultMed !== null) price = adultMed * HEALTH_PREMIUM_AGE_MULTIPLIER[age];
      }
    } else {
      price = s.adultMedian ?? null;
    }
    if (price === null) continue;
    prices.push({ canton: c, price });
  }
  prices.sort((a, b) => a.price - b.price);
  const idx = prices.findIndex((p) => p.canton === currentCanton);
  if (idx === -1) return null;
  return {
    position: idx + 1,
    total: prices.length,
  };
}

/**
 * Three-state classification of the canton's premium tier vs the rest of
 * Switzerland. Splits on tertiles of `total` cantons:
 * `cheap` ≤ ⌈total/3⌉ ; `mid` middle third ; `expensive` ≥ ⌈2·total/3⌉ + 1.
 */
function rankingTier(position: number, total: number): PremiumTier {
  if (total <= 0) return 'mid';
  const lower = Math.ceil(total / 3);
  const upper = Math.ceil((2 * total) / 3);
  if (position <= lower) return 'cheap';
  if (position > upper) return 'expensive';
  return 'mid';
}

/**
 * YoY signal classifier for the advice banner. Treats |delta| < 1.5%
 * as "stable" — within typical noise of single-insurer revisions.
 */
function yoyTier(deltaPct: number | null): 'positive' | 'stable' | 'negative' | null {
  if (deltaPct === null || !Number.isFinite(deltaPct)) return null;
  if (deltaPct > 1.5) return 'positive';
  if (deltaPct < -1.5) return 'negative';
  return 'stable';
}

/**
 * Render the actionable "Consiglio" banner that sits directly under the H1.
 *
 * Visual style reuses the shared `STAT_TILE_*` tokens so the colour
 * stays in lock-step with the matching tier (cheap → success, mid →
 * accent neutral, expensive → warning) and follows the user's dark-mode
 * preference automatically. No new colour values are introduced.
 *
 * The banner combines the canton tier, the real distance between the dearest
 * and the cheapest fund for this profile, and the YoY median. The savings used
 * to be a fixed range («CHF 100–200/mese») printed even on the 0-18 pages,
 * where the whole premium costs less than that.
 */
function renderHpAdviceBanner(input: {
  tier: PremiumTier;
  position: number;
  total: number;
  /** Cassa più cara meno più economica per questo profilo, già formattata. */
  gap: string | null;
  yoyDeltaPct: number | null;
  priorYear: number | null;
  cantonLabel: string;
  locale: HealthPremiumLocale;
}): string {
  const { tier, position, total, gap, yoyDeltaPct, priorYear, cantonLabel, locale } = input;
  const copy = HEALTH_PREMIUM_ADVICE_COPY[locale];
  const tile =
    tier === 'cheap'
      ? STAT_TILE_SUCCESS
      : tier === 'expensive'
        ? STAT_TILE_WARNING
        : STAT_TILE_ACCENT;
  const head = copy.head({ canton: cantonLabel, tier, position, total, gap });
  const yoyTierValue = yoyTier(yoyDeltaPct);
  const yoyLine = yoyTierValue !== null && yoyDeltaPct !== null && priorYear !== null
    ? copy.yoy({ delta: formatPct(yoyDeltaPct, locale), priorYear, stable: yoyTierValue === 'stable' })
    : '';
  return `<aside data-hp-advice data-hp-advice-tier="${esc(tier)}" aria-label="${esc(copy.eyebrow)}" style="${tile};margin:0 0 18px">
    <div class="s-a8IQOM">${esc(copy.eyebrow)}</div>
    <p class="s-lEdUfz">${esc(head)}${yoyLine ? ` ${esc(yoyLine)}` : ''}</p>
  </aside>`;
}

function renderLeafPage(inp: LeafInputs): string {
  const { locale, canton, age, dataset, stats, allCantonStats, canonicalPath, alternates, today, yoy, triYear, italianPremiums, distDir } = inp;
  const copy = LEAF_COPY[locale];
  const cantonLabel = HEALTH_PREMIUM_CANTON_DISPLAY[locale][canton];
  const ageLabel = HEALTH_PREMIUM_AGE_LABEL[locale][age];
  const multiplier = HEALTH_PREMIUM_AGE_MULTIPLIER[age];
  const year = dataset.year ?? today.getUTCFullYear();

  // Per-bracket national ranking — drives the advice banner tier and
  // the "X° su Y" line below the stats grid.
  const ranking = computeCantonRanking(allCantonStats, canton, age);
  const tier = ranking ? rankingTier(ranking.position, ranking.total) : 'mid';
  const bracketYoyDelta = yoy?.byBracket[age]?.medianPct ?? null;

  // Prefer real BAG KIN/JUG/ERW per-insurer premiums when the dataset
  // publishes them; otherwise fall back to multiplier-derived values so
  // legacy datasets keep rendering. The `bracketSource` flag drives the
  // editorial note shown below the ranking table.
  const bracketStats = stats.bracketStats[age];
  const bracketIsReal = bracketStats?.allReal === true;
  const perInsurer = (bracketStats?.ranked ?? stats.ranked.map((r) => ({
    insurerId: r.insurerId,
    price: roundCHF(r.price * multiplier),
    source: 'derived' as const,
  }))).map((r) => ({
    insurerId: r.insurerId,
    insurerName: resolveInsurerName(dataset, r.insurerId),
    price: r.price,
    source: 'source' in r ? r.source : ('derived' as 'real' | 'derived'),
  }));
  const top20 = perInsurer.slice(0, 20);
  const prices = perInsurer.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const med = median(prices) ?? 0;

  const medFmt = formatCHF(med, locale);
  const minFmt = formatCHF(min, locale);
  const maxFmt = formatCHF(max, locale);

  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // H1 is narrative for users; title is keyword-first for SERP. They must
  // differ in text (Semrush W3, issue 105).
  //
  // Title-uniqueness fix (2026-04-27): the age bracket is the unique
  // disambiguator across the 6 per-canton-per-age pages. Putting it (in
  // its compact `0-18` / `31-45` / `56-plus` form) before the canton
  // guarantees the truncating clampSiteSuffix can never collapse two
  // brackets to the same title. The verbose `ageLabel` ("giovani adulti
  // 19-25 anni" / "young adults age 19-25" / …) still appears in the H1,
  // intro and tables for human readers.
  // Compact age tag — strip the locale-specific "jeunes-adultes-" /
  // "young-adults-" / "junge-erwachsene-" prefix so the title fits the
  // 48-char headline budget (after reserving 22 chars for the brand).
  // Without this, fr cantons like "Appenzell Rhodes-Intérieures" pushed
  // the age qualifier past the truncate boundary and 4 per-age pages per
  // canton collapsed to the same title.
  const ageShort = age === '56-plus'
    ? '56+'
    : age.replace(/^(?:jeunes-adultes|young-adults|junge-erwachsene|jugendliche|giovani-adulti|adulte|adult|adulto|erwachsene)-/, '');
  // Compact title format: drop the "anni"/"age"/"Jahre"/"ans" filler word so
  // The age token MUST come FIRST — even before the canton — so the universal
  // 70-char cap (build-plugins/shared/titleSuffix.ts, which truncates the
  // last ~22 chars to make room for " | Frontaliere Ticino") can never
  // collapse two age brackets to the same prefix. We tried "{canton} —
  // primes LAMal {ageShort} {year}" first, but for long fr canton names
  // ("Appenzell Rhodes-Intérieures") the truncate amputated `{ageShort}`
  // and the 4 per-age pages per canton collapsed to the same title.
  // Order: age → canton → noun → year — `age` is unique per bracket and
  // canton is the secondary disambiguator. Both stay inside the cap.
  const titleBase =
    locale === 'it' ? `${ageShort} — ${cantonLabel}: premi LAMal ${year}`
    : locale === 'en' ? `${ageShort} — ${cantonLabel}: LAMal premiums ${year}`
    : locale === 'de' ? `${ageShort} — ${cantonLabel}: KVG-Prämien ${year}`
    : `${ageShort} — ${cantonLabel}: primes LAMal ${year}`;
  const h1 = copy.h1(cantonLabel, ageLabel, year);
  const introShort = copy.introShort(cantonLabel, ageLabel, year);
  const introLong = copy.intro(cantonLabel, ageLabel, medFmt, minFmt, maxFmt, year);
  const adviceBannerHtml = ranking
    ? renderHpAdviceBanner({
        tier,
        position: ranking.position,
        total: ranking.total,
        gap: premiumGap(min, max, locale),
        yoyDeltaPct: bracketYoyDelta,
        priorYear: yoy?.priorYear ?? null,
        cantonLabel,
        locale,
      })
    : '';
  const rankingLineHtml = ranking
    ? `<p class="s-5kS4rj">${esc(HEALTH_PREMIUM_ADVICE_COPY[locale].rankingLine(cantonLabel, ranking.position, ranking.total))}</p>`
    : '';

  // Top-20 table
  const tableHtml = `<table class="s-tbl" style="font-size:14px">
    <thead><tr>
      <th class="s-thd">${esc(copy.tableHeaders.rank)}</th>
      <th class="s-thd">${esc(copy.tableHeaders.insurer)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.tableHeaders.premium)}</th>
    </tr></thead>
    <tbody>${top20
      .map(
        (r, i) => `<tr>
        <td class="s-tcl" style="font-variant-numeric:tabular-nums">${i + 1}</td>
        <td class="s-tcl">${esc(r.insurerName)}</td>
        <td class="s-tcl" style="color:var(--color-link);font-weight:700;text-align:right;font-variant-numeric:tabular-nums">${formatCHF(r.price, locale)} ${esc(copy.priceUnit)}</td>
      </tr>`,
      )
      .join('')}</tbody>
  </table>`;

  // Canton ranking comparison — use real per-bracket medians when the
  // dataset exposes them, else fall back to the adult median × multiplier.
  const rankingRows: Array<{ canton: HealthPremiumCanton; price: number | null }> = [];
  for (const c of HEALTH_PREMIUM_CANTONS) {
    const s = allCantonStats[c];
    if (!s) {
      rankingRows.push({ canton: c, price: null });
      continue;
    }
    const bs = s.bracketStats[age];
    if (bs && bs.medianPrice !== null && bs.allReal) {
      rankingRows.push({ canton: c, price: roundCHF(bs.medianPrice) });
    } else {
      const adultMed = s.adultMedian ?? 0;
      rankingRows.push({ canton: c, price: roundCHF(adultMed * multiplier) });
    }
  }
  // Sort by price ascending, missing last
  rankingRows.sort((a, b) => {
    if (a.price === null && b.price === null) return 0;
    if (a.price === null) return 1;
    if (b.price === null) return -1;
    return a.price - b.price;
  });
  // The 26-canton table this replaces was byte-identical on all 26 canton
  // pages of a bracket — the biggest block on the page and worth zero
  // Information Gain, the same `RELATED.slice(0, N)` defect #5002 removed from
  // four municipality families and #5107 from the articles. A window around
  // THIS canton, with the neighbours named, moves with the page instead
  // (shared/peerCohortComparison.ts; docs/INFORMATION-GAIN.md, «I 37 offender
  // del 2026-09-01», median IGS 2,6-2,7 % on this family). The full ranking
  // stays one click away on the root hub, which is the page whose job it is
  // (`renderRootHubPage` is where the 26-canton table actually lives).
  const peerRows: PeerRow[] = rankingRows.map((r) => ({
    key: r.canton,
    name: HEALTH_PREMIUM_CANTON_DISPLAY[locale][r.canton],
    href: buildHealthPremiumsLeafPath(locale, r.canton, age),
    value: r.price,
  }));
  const peerCopy: Record<HealthPremiumLocale, { heading: string; metricLabel: string; peerNoun: string }> = {
    it: { heading: `${cantonLabel} nel confronto fra cantoni (${ageLabel})`, metricLabel: 'premio mediano', peerNoun: 'cantoni' },
    en: { heading: `${cantonLabel} against the other cantons (${ageLabel})`, metricLabel: 'median premium', peerNoun: 'cantons' },
    de: { heading: `${cantonLabel} im Kantonsvergleich (${ageLabel})`, metricLabel: 'Medianprämie', peerNoun: 'Kantonen' },
    fr: { heading: `${cantonLabel} face aux autres cantons (${ageLabel})`, metricLabel: 'prime médiane', peerNoun: 'cantons' },
  };
  // Provenance line, extended with the two funds that bracket the local
  // spread. The peer prose alone names the two neighbouring CANTONS and
  // nothing else — one sentence out of ~24 on the page, which is why the
  // family measured 4,2 % after the window replaced the table and still
  // under the 5 % floor. The cheapest and dearest fund is the other
  // per-page fact that survives both masks: fund NAMES differ from canton
  // to canton (mask no. 2 folds only the page's own canton), and the figure
  // is read off `perInsurer`, not composed. It is the same fact the top-20
  // table already carries in cells too short to count as prose
  // (MIN_SEGMENT_CHARS = 25 in scripts/lib/informationGain.mjs).
  const byPrice = perInsurer.slice().sort((a, b) => a.price - b.price || (a.insurerName < b.insurerName ? -1 : a.insurerName > b.insurerName ? 1 : 0));
  const cheapestIns = byPrice[0];
  const dearestIns = byPrice[byPrice.length - 1];
  const spreadNote = cheapestIns && dearestIns && cheapestIns.insurerId !== dearestIns.insurerId
    ? {
        it: `Dentro ${cantonLabel} la cassa più economica per questa fascia è ${cheapestIns.insurerName} (${formatCHF(cheapestIns.price, locale)}), la più cara ${dearestIns.insurerName} (${formatCHF(dearestIns.price, locale)}).`,
        en: `Inside ${cantonLabel} the cheapest fund for this bracket is ${cheapestIns.insurerName} (${formatCHF(cheapestIns.price, locale)}), the dearest ${dearestIns.insurerName} (${formatCHF(dearestIns.price, locale)}).`,
        de: `Innerhalb von ${cantonLabel} ist ${cheapestIns.insurerName} (${formatCHF(cheapestIns.price, locale)}) die günstigste Kasse dieser Altersgruppe, ${dearestIns.insurerName} (${formatCHF(dearestIns.price, locale)}) die teuerste.`,
        fr: `À l’intérieur de ${cantonLabel}, la caisse la moins chère pour cette tranche est ${cheapestIns.insurerName} (${formatCHF(cheapestIns.price, locale)}), la plus chère ${dearestIns.insurerName} (${formatCHF(dearestIns.price, locale)}).`,
      }[locale]
    : undefined;
  const rankingHtml = renderPeerComparison({
    locale,
    currentKey: canton,
    rows: peerRows,
    labels: peerCopy[locale] ?? peerCopy.it,
    formatValue: (value) => `${formatCHF(value, locale)} ${copy.priceUnit}`,
    // Cheapest first: on a premium, rank 1 is the lowest figure.
    higherIsBetter: false,
    sourceNote: spreadNote,
  });

  // Stats cards — when YoY data is available for the current bracket we
  // append a fifth tile showing the median delta. Only rendered when the
  // prior-year dataset exposes ≥ 3 overlapping insurers so the median is not
  // dominated by noise.
  const bracketYoy = yoy?.byBracket[age] ?? null;
  const showYoyTile = bracketYoy !== null && bracketYoy.medianPct !== null && bracketYoy.sourceInsurers >= 3;
  const yoyTileHtml = showYoyTile && bracketYoy
    ? `<div class="s-tdng">
      <div class="s-tlbl">Δ vs ${yoy?.priorYear ?? ''}</div>
      <div class="s-tval" style="font-size:24px;color:${(bracketYoy.medianPct ?? 0) >= 0 ? 'var(--color-danger)' : 'var(--color-success)'}">${esc(formatPct(bracketYoy.medianPct, locale))}</div>
      <div class="s-iydat0">${bracketYoy.sourceInsurers} ${esc(copy.fundsUnit)}</div>
    </div>`
    : '';
  const statsHtml = `<section class="s-XENO3U">
    <div class="s-tacc">
      <div class="s-tlbl">${esc(copy.statsLabels.median)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800">${medFmt}</div>
      <div class="s-iydat0">${esc(copy.priceUnit)}</div>
    </div>
    <div class="s-tok">
      <div class="s-tlbl">${esc(copy.statsLabels.min)}</div>
      <div class="s-tval" style="font-size:24px">${minFmt}</div>
      <div class="s-iydat0">${esc(copy.priceUnit)}</div>
    </div>
    <div class="s-twrn">
      <div class="s-tlbl">${esc(copy.statsLabels.max)}</div>
      <div class="s-tval" style="font-size:24px">${maxFmt}</div>
      <div class="s-iydat0">${esc(copy.priceUnit)}</div>
    </div>
    <div class="s-tbase">
      <div class="s-tlbl">${esc(copy.statsLabels.insurers)}</div>
      <div class="s-tval" style="font-size:24px">${perInsurer.length}</div>
    </div>
    ${yoyTileHtml}
  </section>`;

  // YoY section — ranked table of top-20 insurers by absolute delta, plus an
  // editorial summary. Rendered only when we have real prior-year data so
  // A3's "no fake data" rule is honoured.
  const yoyHtml = (() => {
    if (!yoy || !bracketYoy || bracketYoy.medianPct === null) return '';
    const rows = Object.entries(bracketYoy.perInsurer)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number')
      .map(([insurerId, delta]) => ({
        insurerId,
        insurerName: resolveInsurerName(dataset, insurerId),
        delta,
      }))
      .sort((a, b) => a.delta - b.delta)
      .slice(0, 20);
    if (rows.length === 0) return '';
    const medPctFmt = formatPct(bracketYoy.medianPct, locale);
    const table = `<table class="s-tbl" style="font-size:14px">
      <thead><tr>
        <th class="s-thd">${esc(copy.yoy.tableHeaders.rank)}</th>
        <th class="s-thd">${esc(copy.yoy.tableHeaders.insurer)}</th>
        <th class="s-thd" style="text-align:right">${esc(copy.yoy.tableHeaders.delta)}</th>
      </tr></thead>
      <tbody>${rows
        .map((r, i) => {
          const positive = r.delta > 0;
          const neutral = r.delta === 0;
          const deltaColor = neutral ? 'var(--color-subtle)' : positive ? 'var(--color-danger)' : 'var(--color-success)';
          return `<tr>
          <td class="s-tcl" style="font-variant-numeric:tabular-nums">${i + 1}</td>
          <td class="s-tcl">${esc(r.insurerName)}</td>
          <td class="s-tcl" style="color:${deltaColor};font-weight:700;text-align:right;font-variant-numeric:tabular-nums">${esc(formatPct(r.delta, locale))}</td>
        </tr>`;
        })
        .join('')}</tbody>
    </table>`;
    return `<section class="s-ziawP1" aria-labelledby="yoy">
      <h2 id="yoy" style="${H2_STYLE}">${esc(copy.yoy.sectionTitle(yoy.priorYear))}</h2>
      <p class="s-1j3K91">${esc(copy.yoy.summary(cantonLabel, ageLabel, medPctFmt, yoy.priorYear, bracketYoy.sourceInsurers))} ${esc(officialMeanNote(locale, year, stats.cantonBagCode, HEALTH_PREMIUM_BRACKET_RISK_CLASS[age]))}</p>
      <p class="s-ubTE3b">${esc(copy.yoy.tableCaption(yoy.priorYear))}</p>
      ${table}
    </section>`;
  })();

  // Tri-year trend section (B-cont-4) — renders only when 3 years of data
  // are available for this bracket; falls back to silence (the YoY section
  // above already covers the 2-year case) when 2024 is missing. Per
  // CLAUDE.md rule #6: no fake data, no fabricated values.
  const triYearHtml = (() => {
    if (!triYear) return '';
    const trend = triYear.byBracket[age];
    if (!trend) return '';
    if (trend.points.length < 3) return '';
    const oldestYear = trend.points[0].year;
    const priorYear = trend.points[trend.points.length - 2].year;
    const currentYear = trend.points[trend.points.length - 1].year;
    const yoyOlderFmt = formatPct(trend.yoyPct[0] ?? null, locale);
    const yoyRecentFmt = formatPct(trend.yoyPct[trend.yoyPct.length - 1] ?? null, locale);
    const cumFmt = formatPct(trend.cumulativePct, locale);
    const sparkAria = copy.triYear.sparklineLabel(cantonLabel, ageLabel);
    const sparkHtml = renderSparkline(trend, locale, sparkAria);
    const sequence = `${oldestYear} → ${priorYear} → ${currentYear}`;
    return `<section class="s-ziawP1" aria-labelledby="triYear">
      <h2 id="triYear" style="${H2_STYLE}">${esc(copy.triYear.sectionTitle(oldestYear, currentYear))}</h2>
      <p class="s-1j3K91">${esc(copy.triYear.summary(cantonLabel, ageLabel, oldestYear, priorYear, currentYear, yoyOlderFmt, yoyRecentFmt, cumFmt))}</p>
      <div class="s-nYwIZw">
        <div class="s-tacc" style="padding:14px 18px;border-radius:14px">
          <div class="s-tlbl" style="font-size:11px">${esc(sequence)}</div>
          <div class="s--RQH7i">${esc(yoyOlderFmt)} · ${esc(yoyRecentFmt)}</div>
          <div class="s-Xya6Gm">${esc(cumFmt)}</div>
        </div>
        ${sparkHtml}
      </div>
    </section>`;
  })();

  // FAQ
  const riskClass = HEALTH_PREMIUM_BRACKET_RISK_CLASS[age];
  const faqItems = HEALTH_PREMIUM_GUIDE_COPY[locale].leafFaq({
    canton: cantonLabel,
    age: ageLabel,
    riskClass,
    year,
    median: medFmt,
    min: minFmt,
    max: maxFmt,
    levers: computePremiumLevers(dataset.quotes, stats.cantonBagCode, riskClass),
    italy: italyPremiumRange(italianPremiums, riskClass, locale),
    fmt: (value) => formatCHF(value, locale),
  });
  const faqHtml = `<section class="s-ZqtBbL" aria-labelledby="hpFaq">
    <h2 id="hpFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
    ${faqItems
      .map(
        (f) => `<details class="s-card" style="margin-bottom:8px">
        <summary class="s-HBR0NM">${esc(f.q)}</summary>
        <p class="s-OCic8j">${esc(f.a)}</p>
      </details>`,
      )
      .join('')}
  </section>`;

  // hreflang alternates
  // Shared helper guarantees 4 locales + x-default on canonical host.
  const alternatesHtml = renderHreflangTags(alternates);

  // Comparator CTA with pre-filter hash (crawler-invisible: avoids `?canton=`
  // URL variants leaking into the link graph — the SPA reads `location.hash`
  // on mount, see components/comparators/HealthInsurance.tsx).
  const comparatorHref = `${HEALTH_PREMIUM_COMPARATOR_PATH[locale]}#canton=${stats.cantonBagCode}&age=${age}`;

  // JSON-LD
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: copy.breadcrumbRoot, item: `${BASE_URL}${buildHealthPremiumsRootPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: cantonLabel, item: `${BASE_URL}${buildHealthPremiumsCantonPath(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: ageLabel, item: canonicalUrl },
    ],
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: introLong.slice(0, 200),
    inLanguage: locale,
    ...(sourceDateIso(dataset.fetchedAt, today) ? { dateModified: sourceDateIso(dataset.fetchedAt, today) } : {}),
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqItems.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });

  // A canton/age comparison summarizes insurance services from many providers;
  // it is not one purchasable product with product-specific customer reviews.
  const insuranceServiceLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: `LAMal premium ${cantonLabel} ${ageLabel}`,
    description: introLong.slice(0, 200),
    serviceType: 'Health insurance',
    url: canonicalUrl,
    areaServed: { '@type': 'AdministrativeArea', name: cantonLabel },
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'CHF',
      lowPrice: min.toFixed(2),
      highPrice: max.toFixed(2),
      offerCount: perInsurer.length,
      url: canonicalUrl,
      availability: 'https://schema.org/InStock',
    },
  });

  // Phase 3A: clamp brand suffix only when it fits the 60-char SERP budget.
  const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = introLong;

  const bodyHtml = `<article class="s-xzWvwM" data-ft-driveby-top-ad="true">
  <nav class="s-bcr">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <a href="${buildHealthPremiumsRootPath(locale)}" class="s-bcl">${esc(copy.breadcrumbRoot)}</a>
    <span> / </span>
    <a href="${buildHealthPremiumsCantonPath(locale, canton)}" class="s-bcl">${esc(cantonLabel)}</a>
    <span> / </span>
    <span>${esc(ageLabel)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <p style="${HERO_EYEBROW_STYLE}">LAMal ${year}</p>
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(introShort)}</p>
  </header>
  ${renderPremiumFreshness(dataset, locale, today)}
  ${adviceBannerHtml}
  ${statsHtml}
  ${rankingLineHtml}
  ${renderAboveFoldJobCta(locale, 'switzerland')}
  <section class="s-ziawP1" aria-labelledby="comparatorCta">
    <h2 id="comparatorCta" style="${H2_STYLE}">${esc(copy.comparatorCTA)}</h2>
    <p class="s-1j3K91">${esc(copy.comparatorCTAText)}</p>
    <a href="${esc(comparatorHref)}" class="s-cta" style="font-size:15px">${esc(copy.comparatorCTA)}</a>
  </section>
  <section class="s-ziawP1" aria-labelledby="top20">
    <h2 id="top20" style="${H2_STYLE}">${esc(copy.top20Title(cantonLabel, ageLabel))}</h2>
    ${tableHtml}
    ${(age === '0-18' || age === '19-25') && !bracketIsReal ? `<p class="s-iFFsKs">${esc(copy.derivationNote)}</p>` : ''}
  </section>
  ${rankingHtml}
  <p class="s-1j3K91"><a href="${esc(buildHealthPremiumsRootPath(locale))}">${esc(copy.fullRankingLink)}</a></p>
  ${yoyHtml}
  ${triYearHtml}
  ${DRIVEBY_AD_SNIPPET}
  <section class="s-ziawP1" aria-labelledby="editorial">
    <h2 id="editorial" style="${H2_STYLE}">${esc(copy.editorialTitle)}</h2>
    <p class="s-KwuhOL">${esc(copy.editorial(cantonLabel, ageLabel, medFmt, year))}</p>
    <p class="s-E7ZJqo">${esc(introLong)}</p>
  </section>
  ${renderHealthPremiumFrontalierContext({ locale, canton: cantonLabel, age: ageLabel, ageId: age, year, median: medFmt, min: minFmt, max: maxFmt })}
  ${faqHtml}
  ${renderHealthPartnerBlock(locale)}
  ${renderDiscoverMore(locale, HEALTH_PREMIUMS_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'health_premiums', { cantonSlug: canton, age })}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('ARTICLE_END_MULTIPLEX')}
  </section>
</article>`;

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
    jsonLdScripts: [breadcrumbLd, webPageLd, faqLd, insuranceServiceLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'stats', activeSubTab: 'health-premiums' },
  });
}

interface CantonHubInputs {
  locale: HealthPremiumLocale;
  canton: HealthPremiumCanton;
  dataset: HealthPremiumsDataset;
  stats: CantonPremiumStats;
  /**
   * All-cantons snapshot — needed by the canton-hub to compute the
   * current canton's national ranking position (cheapest → most
   * expensive) and surface a tier-aware advice banner.
   */
  allCantonStats: Record<HealthPremiumCanton, CantonPremiumStats | null>;
  canonicalPath: string;
  alternates: Record<HealthPremiumLocale, string>;
  today: Date;
  yoy: YoyCantonDelta | null;
  /**
   * YoY of every canton, so the hub can say where THIS canton's increase sits
   * among the others (the adult figure ranked, sibling cantons named). Optional:
   * a caller without the prior-year archive simply gets no YoY comparison.
   */
  allYoy?: Record<HealthPremiumCanton, YoyCantonDelta | null>;
  /** Tri-year trend (oldest→prior→current); null when no archive available. */
  triYear: TriYearCantonDelta | null;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

/**
 * Il confronto nazionale dell'hub cantonale — la parte della pagina che
 * appartiene a QUEL cantone e a nessun altro.
 *
 * Misura del 2026-10-02 (run 36977215802, `audit:information-gain`): le quattro
 * coorti dell'hub `/premi-cassa-malati/<cantone>/` stavano al 2,3-2,6 % di
 * IGS mediano, 2 segmenti propri su ~80. Tutto il resto della pagina è lo stesso
 * testo con il nome del cantone e le cifre cambiate — e le cifre la maschera
 * n. 1 le riduce a `#` per costruzione. Le foglie cantone × fascia avevano già
 * avuto la finestra dei cantoni pari (#7594); l'hub no.
 *
 * Qui entrano tre fatti che solo il dataset BAG sa e che cambiano DAVVERO da un
 * cantone all'altro, con i nomi in chiaro (la maschera n. 2 piega solo i token
 * identitari della pagina corrente, mai quelli di un vicino o di una cassa):
 *   1. dove sta la mediana adulti fra i cantoni, con i vicini di classifica;
 *   2. dove sta l'AUMENTO sull'anno precedente fra i cantoni — una classifica
 *      diversa dalla prima (Ginevra può essere cara e crescere poco);
 *   3. quali casse sono le tre più economiche e le tre più care per un adulto
 *      in quel cantone, lette da `ranked`, non composte.
 */
function renderCantonNationalComparison(args: {
  locale: HealthPremiumLocale;
  canton: HealthPremiumCanton;
  cantonLabel: string;
  dataset: HealthPremiumsDataset;
  stats: CantonPremiumStats;
  allCantonStats: Record<HealthPremiumCanton, CantonPremiumStats | null>;
  allYoy?: Record<HealthPremiumCanton, YoyCantonDelta | null>;
  priceUnit: string;
}): string {
  const { locale, canton, cantonLabel, dataset, stats, allCantonStats, allYoy, priceUnit } = args;

  const priceRows: PeerRow[] = HEALTH_PREMIUM_CANTONS.map((c) => {
    const median = allCantonStats[c]?.adultMedian ?? null;
    return {
      key: c,
      name: HEALTH_PREMIUM_CANTON_DISPLAY[locale][c],
      href: buildHealthPremiumsCantonPath(locale, c),
      value: median === null ? null : roundCHF(median),
    };
  });

  // Le casse agli estremi, per nome. `ranked` è già ordinato per prezzo
  // crescente; i pari merito si rompono sul nome perché l'HTML emesso non
  // deve dipendere dall'ordine d'iterazione del dataset.
  const insurers = stats.ranked
    .map((r) => ({ name: resolveInsurerName(dataset, r.insurerId), price: r.price }))
    .sort((a, b) => a.price - b.price || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const cheapest = insurers.slice(0, 3);
  const dearest = insurers.length >= 6 ? insurers.slice(-3).reverse() : [];
  const conjunction = { it: ' e ', en: ' and ', de: ' und ', fr: ' et ' }[locale];
  const fmtIns = (rows: typeof insurers): string => {
    const items = rows.map((r) => `${r.name} (${formatCHF(r.price, locale)} ${priceUnit})`);
    return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')}${conjunction}${items[items.length - 1]}`;
  };
  const insurerProse: string[] = [];
  if (cheapest.length >= 2) {
    insurerProse.push({
      it: `Per un adulto (franchigia 300 CHF, modello standard) le casse più economiche del cantone sono ${fmtIns(cheapest)}.`,
      en: `For an adult (300 CHF deductible, standard model) the cheapest funds in the canton are ${fmtIns(cheapest)}.`,
      de: `Für Erwachsene (Franchise 300 CHF, Standardmodell) sind die günstigsten Kassen im Kanton ${fmtIns(cheapest)}.`,
      fr: `Pour un adulte (franchise 300 CHF, modèle standard), les caisses les moins chères du canton sont ${fmtIns(cheapest)}.`,
    }[locale]);
  }
  if (dearest.length > 0) {
    insurerProse.push({
      it: `All'estremo opposto, le più care: ${fmtIns(dearest)}.`,
      en: `At the other end, the dearest: ${fmtIns(dearest)}.`,
      de: `Am anderen Ende die teuersten: ${fmtIns(dearest)}.`,
      fr: `À l’autre extrémité, les plus chères : ${fmtIns(dearest)}.`,
    }[locale]);
  }

  const priceBlock = renderPeerComparison({
    locale,
    currentKey: canton,
    rows: priceRows,
    labels: {
      it: { heading: `${cantonLabel} fra i cantoni: premio mediano adulti`, metricLabel: 'premio mediano adulti', peerNoun: 'cantoni' },
      en: { heading: `${cantonLabel} among the cantons: adult median premium`, metricLabel: 'adult median premium', peerNoun: 'cantons' },
      de: { heading: `${cantonLabel} im Kantonsvergleich: Medianprämie Erwachsene`, metricLabel: 'Medianprämie Erwachsene', peerNoun: 'Kantonen' },
      fr: { heading: `${cantonLabel} parmi les cantons : prime médiane adultes`, metricLabel: 'prime médiane adultes', peerNoun: 'cantons' },
    }[locale],
    formatValue: (value) => `${formatCHF(value, locale)} ${priceUnit}`,
    // Il premio più basso è il rango 1.
    higherIsBetter: false,
    sourceNote: insurerProse.join(' ') || undefined,
  });

  const yoyRows: PeerRow[] = allYoy
    ? HEALTH_PREMIUM_CANTONS.map((c) => ({
        key: c,
        name: HEALTH_PREMIUM_CANTON_DISPLAY[locale][c],
        href: buildHealthPremiumsCantonPath(locale, c),
        value: allYoy[c]?.adultMedianPct ?? null,
      }))
    : [];
  const priorYear = allYoy?.[canton]?.priorYear ?? null;
  const yoyBlock = allYoy && priorYear !== null
    ? renderPeerComparison({
        locale,
        currentKey: canton,
        rows: yoyRows,
        labels: {
          it: { heading: `Aumento sul ${priorYear}: ${cantonLabel} rispetto agli altri cantoni`, metricLabel: `variazione sul ${priorYear}`, peerNoun: 'cantoni' },
          en: { heading: `Change since ${priorYear}: ${cantonLabel} against the other cantons`, metricLabel: `change since ${priorYear}`, peerNoun: 'cantons' },
          de: { heading: `Veränderung seit ${priorYear}: ${cantonLabel} im Vergleich`, metricLabel: `Veränderung seit ${priorYear}`, peerNoun: 'Kantonen' },
          fr: { heading: `Évolution depuis ${priorYear} : ${cantonLabel} face aux autres cantons`, metricLabel: `évolution depuis ${priorYear}`, peerNoun: 'cantons' },
        }[locale],
        formatValue: (value) => formatPct(value, locale),
        // L'aumento più contenuto è il rango 1.
        higherIsBetter: false,
      })
    : '';

  return `${priceBlock}${yoyBlock}`;
}

const TICINO_OFFICIAL_AVERAGE_COPY = {
  it: {
    title: 'Premio medio ufficiale per chi vive in Ticino',
    amount: (year: number, chf: string) => `Nel ${year} gli adulti dai 26 anni residenti in Ticino pagano in media ${chf} CHF al mese per la LAMal, considerando tutte le franchigie e tutti i modelli assicurativi.`,
    context: 'La mediana del confronto qui sopra riguarda le offerte delle casse. Per chi risiede in Italia valgono i premi per il paese di residenza.',
    source: 'Tabella dei premi medi dell’UFSP (PDF)',
  },
  en: {
    title: 'Official average premium for Ticino residents',
    amount: (year: number, chf: string) => `In ${year}, Ticino residents aged 26 and over pay an average of CHF ${chf} a month for basic health insurance across all deductibles and insurance models.`,
    context: 'The median in the comparison above describes insurers’ quotes. Residents of Italy pay premiums set for their country of residence.',
    source: 'FOPH average premium table (PDF)',
  },
  de: {
    title: 'Offizielle Durchschnittsprämie für Personen mit Wohnsitz im Tessin',
    amount: (year: number, chf: string) => `${year} zahlen Erwachsene ab 26 Jahren mit Wohnsitz im Tessin durchschnittlich ${chf} CHF pro Monat für die Grundversicherung, über alle Franchisen und Versicherungsmodelle hinweg.`,
    context: 'Der Median im Vergleich oben bezieht sich auf die Angebote der Krankenkassen. Für Personen mit Wohnsitz in Italien gelten die Prämien für ihr Wohnland.',
    source: 'BAG-Tabelle der mittleren Prämien (PDF)',
  },
  fr: {
    title: 'Prime moyenne officielle pour les personnes qui résident au Tessin',
    amount: (year: number, chf: string) => `En ${year}, les adultes de 26 ans et plus qui résident au Tessin paient en moyenne ${chf} CHF par mois pour l’assurance de base, toutes franchises et tous modèles confondus.`,
    context: 'La médiane du comparatif ci-dessus porte sur les offres des caisses. Pour les personnes qui résident en Italie, les primes applicables sont celles de leur pays de résidence.',
    source: 'Tableau des primes moyennes de l’OFSP (PDF)',
  },
};

function renderTicinoOfficialAverage(locale: HealthPremiumLocale, today: Date): string {
  const copy = TICINO_OFFICIAL_AVERAGE_COPY[locale];
  const { year, chf } = ticinoAdultAveragePremium(today);
  return `<section class="s-ziawP1" aria-labelledby="ticinoOfficialAverage">
    <h2 id="ticinoOfficialAverage" style="${H2_STYLE}">${esc(copy.title)}</h2>
    <p class="s-1j3K91">${esc(copy.amount(year, formatCHF(chf, locale)))} ${esc(copy.context)}</p>
    <p class="s-1j3K91"><a href="${esc(TICINO_AVERAGE_PREMIUM_SOURCE_URL)}" style="${LINK_ACCENT_STYLE}">${esc(copy.source)}</a></p>
  </section>`;
}

function renderCantonHubPage(inp: CantonHubInputs): string {
  const { locale, canton, dataset, stats, allCantonStats, canonicalPath, alternates, today, yoy, allYoy, triYear, distDir } = inp;
  const copy = HUB_COPY[locale];
  const leafCopy = LEAF_COPY[locale];
  const cantonLabel = HEALTH_PREMIUM_CANTON_DISPLAY[locale][canton];
  const year = dataset.year ?? today.getUTCFullYear();

  // National ranking (adult bracket) — drives the advice banner tier and
  // the "X° su Y cantoni" line below the stats grid. `null` when this
  // canton has no usable data (extremely rare; the call-site already
  // skips renderCantonHubPage in that case via `if (!stats) continue`).
  const ranking = computeCantonRanking(allCantonStats, canton, null);
  const tier = ranking ? rankingTier(ranking.position, ranking.total) : 'mid';
  const yoyAdult = yoy?.adultMedianPct ?? null;

  const adultMed = stats.adultMedian ?? 0;
  const adultMin = stats.adultMin ?? 0;
  const adultMax = stats.adultMax ?? 0;
  const medFmt = formatCHF(adultMed, locale);
  const minFmt = formatCHF(adultMin, locale);
  const maxFmt = formatCHF(adultMax, locale);

  // Age grid — prefer real BAG KIN/JUG/ERW median when dataset exposes it,
  // else fall back to adult median × multiplier.
  const ageGridRows = HEALTH_PREMIUM_AGE_BRACKETS.map((ab) => {
    const bs = stats.bracketStats[ab.id];
    const mult = HEALTH_PREMIUM_AGE_MULTIPLIER[ab.id];
    const med = bs && bs.medianPrice !== null && bs.allReal
      ? roundCHF(bs.medianPrice)
      : roundCHF(adultMed * mult);
    const leafPath = buildHealthPremiumsLeafPath(locale, canton, ab.id);
    return { ab, med, leafPath };
  });
  const ageGridHtml = `<table class="s-tbl" style="font-size:14px">
    <thead><tr>
      <th class="s-thd">${esc(copy.ageGridHeaders.age)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.ageGridHeaders.median)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.ageGridHeaders.slug)}</th>
    </tr></thead>
    <tbody>${ageGridRows
      .map(
        (r) => `<tr>
        <td class="s-tcl">${esc(HEALTH_PREMIUM_AGE_LABEL[locale][r.ab.id])}</td>
        <td class="s-tcl" style="text-align:right;font-variant-numeric:tabular-nums">${formatCHF(r.med, locale)} ${esc(copy.priceUnit)}</td>
        <td class="s-tcl" style="text-align:right"><a href="${esc(r.leafPath)}" style="${LINK_ACCENT_STYLE};font-weight:700">${esc(copy.openLeafCTA)} →</a></td>
      </tr>`,
      )
      .join('')}</tbody>
  </table>`;

  // Stats cards
  // Optional YoY tile — appended to the stats grid when adult-bracket
  // prior-year data is available. Mirrors the leaf-page yoyTileHtml
  // pattern so the canton hub now exposes the same YoY signal at a
  // glance, instead of forcing the visitor to scroll to the full YoY
  // section below.
  const cantonHubYoyTileHtml = yoyAdult !== null
    ? `<div class="s-tdng">
      <div class="s-tlbl">Δ vs ${esc(String(yoy?.priorYear ?? ''))}</div>
      <div class="s-tval" style="font-size:24px;color:${yoyAdult >= 0 ? 'var(--color-danger)' : 'var(--color-success)'}">${esc(formatPct(yoyAdult, locale))}</div>
    </div>`
    : '';

  const statsHtml = `<section class="s-XENO3U">
    <div class="s-tacc">
      <div class="s-tlbl">${esc(leafCopy.statsLabels.median)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800">${medFmt}</div>
      <div class="s-iydat0">${esc(copy.priceUnit)}</div>
    </div>
    <div class="s-tok">
      <div class="s-tlbl">${esc(leafCopy.statsLabels.min)}</div>
      <div class="s-tval" style="font-size:24px">${minFmt}</div>
    </div>
    <div class="s-twrn">
      <div class="s-tlbl">${esc(leafCopy.statsLabels.max)}</div>
      <div class="s-tval" style="font-size:24px">${maxFmt}</div>
    </div>
    <div class="s-tbase">
      <div class="s-tlbl">${esc(leafCopy.statsLabels.insurers)}</div>
      <div class="s-tval" style="font-size:24px">${stats.ranked.length}</div>
    </div>
    ${cantonHubYoyTileHtml}
  </section>`;

  // Canton-level YoY grid — one row per age bracket with the bracket's
  // median percent change. Rendered only when prior-year data is available.
  const yoyHubHtml = (() => {
    if (!yoy) return '';
    const rows = HEALTH_PREMIUM_AGE_BRACKETS.map((ab) => {
      const slice = yoy.byBracket[ab.id];
      return {
        ab,
        pct: slice?.medianPct ?? null,
        n: slice?.sourceInsurers ?? 0,
      };
    }).filter((r) => r.pct !== null);
    if (rows.length === 0) return '';
    const adultPctFmt = formatPct(yoy.adultMedianPct, locale);
    const gridTable = `<table class="s-tbl" style="font-size:14px">
      <thead><tr>
        <th class="s-thd">${esc(copy.yoy.gridHeaders.age)}</th>
        <th class="s-thd" style="text-align:right">${esc(copy.yoy.gridHeaders.delta)}</th>
      </tr></thead>
      <tbody>${rows
        .map((r) => {
          const color = (r.pct ?? 0) > 0 ? 'var(--color-danger)' : (r.pct ?? 0) < 0 ? 'var(--color-success)' : 'var(--color-subtle)';
          return `<tr>
          <td class="s-tcl">${esc(HEALTH_PREMIUM_AGE_LABEL[locale][r.ab.id])}</td>
          <td class="s-tcl" style="color:${color};font-weight:700;text-align:right;font-variant-numeric:tabular-nums">${esc(formatPct(r.pct, locale))}</td>
        </tr>`;
        })
        .join('')}</tbody>
    </table>`;
    return `<section class="s-ziawP1" aria-labelledby="yoy">
      <h2 id="yoy" style="${H2_STYLE}">${esc(copy.yoy.sectionTitle(yoy.priorYear))}</h2>
      <p class="s-1j3K91">${esc(copy.yoy.cantonSummary(cantonLabel, adultPctFmt, yoy.priorYear))} ${esc(officialMeanNote(locale, year, stats.cantonBagCode, 'ERW'))}</p>
      <p class="s-ubTE3b">${esc(copy.yoy.gridCaption(yoy.priorYear))}</p>
      ${gridTable}
    </section>`;
  })();

  // Tri-year trend on the canton hub — short headline + adult sparkline.
  // Renders only when 3 distinct years feed the adult bracket; falls back to
  // silence when 2024 archive is missing for this canton.
  const triYearHubHtml = (() => {
    if (!triYear) return '';
    const adult = triYear.byBracket['31-45'];
    if (!adult || adult.points.length < 3) return '';
    const oldestYear = adult.points[0].year;
    const currentYear = adult.points[adult.points.length - 1].year;
    const cumFmt = formatPct(adult.cumulativePct, locale);
    const sparkAria = HUB_COPY[locale].triYear.cantonSummary(cantonLabel, oldestYear, currentYear, cumFmt);
    const sparkHtml = renderSparkline(adult, locale, sparkAria);
    return `<section class="s-ziawP1" aria-labelledby="triYearHub">
      <h2 id="triYearHub" style="${H2_STYLE}">${esc(copy.triYear.sectionTitle(oldestYear, currentYear))}</h2>
      <p class="s-1j3K91">${esc(copy.triYear.cantonSummary(cantonLabel, oldestYear, currentYear, cumFmt))}</p>
      ${sparkHtml}
    </section>`;
  })();

  const nationalComparisonHtml = renderCantonNationalComparison({
    locale,
    canton,
    cantonLabel,
    dataset,
    stats,
    allCantonStats,
    allYoy,
    priceUnit: copy.priceUnit,
  });

  // Testi esplicativi: cifre calcolate dal dataset, regole dalle fonti ufficiali
  // (build-plugins/shared/healthPremiumGuides.ts).
  const guides = HEALTH_PREMIUM_GUIDE_COPY[locale];
  const guideInput: CantonGuideInput = {
    canton: cantonLabel,
    year,
    median: medFmt,
    gap: premiumGap(stats.adultMin, stats.adultMax, locale),
    levers: computePremiumLevers(dataset.quotes, stats.cantonBagCode, 'ERW'),
    fmt: (value) => formatCHF(value, locale),
  };
  const cantonContext = guides.cantonContext(guideInput);

  // Canton FAQ
  const faqItems = guides.cantonFaq(guideInput);
  const faqHtml = `<section class="s-ZqtBbL" aria-labelledby="hpFaq">
    <h2 id="hpFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
    ${faqItems
      .map(
        (f) => `<details class="s-card" style="margin-bottom:8px">
        <summary class="s-HBR0NM">${esc(f.q)}</summary>
        <p class="s-OCic8j">${esc(f.a)}</p>
      </details>`,
      )
      .join('')}
  </section>`;

  // Shared helper guarantees 4 locales + x-default on canonical host.
  const alternatesHtml = renderHreflangTags(alternates);

  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // SEO title (keyword-first) vs narrative H1 — Semrush W3. The H1 does not
  // inflect by canton: the information-gain gate groups a family by it.
  const titleBase = copy.h1Canton(cantonLabel, year);
  const h1 =
    locale === 'it' ? `Confronto premi LAMal ${year} nel Canton ${cantonLabel}`
    : locale === 'en' ? `LAMal premium comparison ${year} in ${cantonLabel}`
    : locale === 'de' ? `KVG-Prämienvergleich ${year} im Kanton ${cantonLabel}`
    : `Comparatif des primes LAMal ${year} – ${cantonLabel}`;
  // Two intros now coexist: the SHORT one (tagline) sits in the page
  // header above the fold; the LONG figures-laden one is moved to the
  // bottom `cantonContext` section so the page text content (and Semrush
  // text-to-HTML ratio) is preserved while mobile-first hierarchy is
  // restored. SEO description still uses the long form so the SERP
  // snippet stays substantive.
  const introShort = copy.introCantonShort(cantonLabel, year);
  const introLong = copy.introCanton(cantonLabel, medFmt, minFmt, maxFmt, year);
  const adviceBannerHtml = ranking
    ? renderHpAdviceBanner({
        tier,
        position: ranking.position,
        total: ranking.total,
        gap: guideInput.gap,
        yoyDeltaPct: yoyAdult,
        priorYear: yoy?.priorYear ?? null,
        cantonLabel,
        locale,
      })
    : '';
  const rankingLineHtml = ranking
    ? `<p class="s-5kS4rj">${esc(HEALTH_PREMIUM_ADVICE_COPY[locale].rankingLine(cantonLabel, ranking.position, ranking.total))}</p>`
    : '';
  const comparatorHref = `${HEALTH_PREMIUM_COMPARATOR_PATH[locale]}#canton=${stats.cantonBagCode}`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: leafCopy.breadcrumbRoot, item: `${BASE_URL}${buildHealthPremiumsRootPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: cantonLabel, item: canonicalUrl },
    ],
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: introLong.slice(0, 200),
    inLanguage: locale,
    ...(sourceDateIso(dataset.fetchedAt, today) ? { dateModified: sourceDateIso(dataset.fetchedAt, today) } : {}),
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqItems.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });

  const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
  // Pre-cut removed: clampMetaDescription (150) runs downstream and is
  // word-aware. Slicing first only handed it a string already broken
  // mid-word, which is what reached the SERP snippet.
  const description = introLong;

  const bodyHtml = `<article class="s-xzWvwM" data-ft-driveby-top-ad="true">
  <nav class="s-bcr">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <a href="${buildHealthPremiumsRootPath(locale)}" class="s-bcl">${esc(leafCopy.breadcrumbRoot)}</a>
    <span> / </span>
    <span>${esc(cantonLabel)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <p style="${HERO_EYEBROW_STYLE}">LAMal ${year}</p>
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(introShort)}</p>
  </header>
  ${renderPremiumFreshness(dataset, locale, today)}
  ${adviceBannerHtml}
  ${statsHtml}
  ${rankingLineHtml}
  ${renderAboveFoldJobCta(locale, 'switzerland')}
  ${canton === 'ticino' ? renderTicinoOfficialAverage(locale, today) : ''}
  <section class="s-ziawP1" aria-labelledby="cantonComparatorCta">
    <h2 id="cantonComparatorCta" style="${H2_STYLE}">${esc(copy.comparatorCTA)}</h2>
    <p class="s-1j3K91">${esc(copy.comparatorCTAText)}</p>
    <a href="${esc(comparatorHref)}" class="s-cta" style="font-size:15px">${esc(copy.comparatorCTA)}</a>
  </section>
  <section class="s-ziawP1" aria-labelledby="ageGrid">
    <h2 id="ageGrid" style="${H2_STYLE}">${esc(copy.ageGridTitle(cantonLabel))}</h2>
    ${ageGridHtml}
  </section>
  ${nationalComparisonHtml}
  ${DRIVEBY_AD_SNIPPET}
  ${yoyHubHtml}
  ${triYearHubHtml}
  <section class="s-ziawP1" aria-labelledby="cantonContext">
    <h2 id="cantonContext" style="${H2_STYLE}">${esc(cantonContext.title)}</h2>
    <p class="s-KwuhOL">${esc(cantonContext.body)}</p>
    <p class="s-E7ZJqo">${esc(introLong)}</p>
  </section>
  ${renderMethodologyBulletList({ id: 'cantonDeductibleGuide', ...guides.cantonLevers(guideInput) })}
  ${renderMethodologyBulletList({ id: 'cantonFrontalierGuide', ...guides.cantonFrontalier({ canton: cantonLabel }) })}
  ${renderGuideSources(locale)}
  ${faqHtml}
  ${renderHealthPartnerBlock(locale)}
  ${renderDiscoverMore(locale, HEALTH_PREMIUMS_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'health_premiums', { cantonSlug: canton })}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('ARTICLE_END_MULTIPLEX')}
  </section>
</article>`;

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
    jsonLdScripts: [breadcrumbLd, webPageLd, faqLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'stats', activeSubTab: 'health-premiums' },
  });
}

interface RootHubInputs {
  locale: HealthPremiumLocale;
  dataset: HealthPremiumsDataset;
  cantonStats: Record<HealthPremiumCanton, CantonPremiumStats | null>;
  canonicalPath: string;
  alternates: Record<HealthPremiumLocale, string>;
  today: Date;
  /** Premi UFSP per chi abita in Italia; `null` se lo snapshot dell'anno manca. */
  italianPremiums?: EuHealthPremiums | null;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}

/**
 * Render an `<h2>` + intro paragraph + bulleted list of `{heading, body}` items.
 * Used by the root and canton hub pages to surface methodology / frontaliere
 * checklists with substantive prose. Every label is escaped and the section
 * is anchored with a stable id derived from the supplied id prefix.
 */
function renderMethodologyBulletList(args: {
  id: string;
  title: string;
  intro: string;
  bullets: ReadonlyArray<{ heading: string; body: string }>;
}): string {
  const { id, title, intro, bullets } = args;
  const items = bullets
    .map(
      (b) => `<li class="s-7H35Rg"><strong class="s-MLbk8r">${esc(b.heading)}</strong> — <span class="s-_B4enX">${esc(b.body)}</span></li>`,
    )
    .join('');
  return `<section class="s-ziawP1" aria-labelledby="${esc(id)}">
    <h2 id="${esc(id)}" style="${H2_STYLE}">${esc(title)}</h2>
    <p class="s-KwuhOL">${esc(intro)}</p>
    <ul class="s-E9R09i">${items}</ul>
  </section>`;
}

function renderRootHubPage(inp: RootHubInputs): string {
  const { locale, dataset, cantonStats, canonicalPath, alternates, today, italianPremiums, distDir } = inp;
  const copy = HUB_COPY[locale];
  const leafCopy = LEAF_COPY[locale];
  const year = dataset.year ?? today.getUTCFullYear();

  // National headline metrics — drives the stats tile grid below the H1
  // and the eyebrow-style summary in the lede tagline. Computed once
  // here from the same `cantonStats` already passed in.
  const adultMedians = HEALTH_PREMIUM_CANTONS
    .map((c) => cantonStats[c]?.adultMedian)
    .filter((v): v is number => typeof v === 'number');
  const cantonsCount = adultMedians.length;
  const nationalMedian = adultMedians.length > 0
    ? Math.round(adultMedians.reduce((a, b) => a + b, 0) / adultMedians.length)
    : 0;
  const nationalCheapest = adultMedians.length > 0 ? Math.min(...adultMedians) : 0;
  const nationalMostExpensive = adultMedians.length > 0 ? Math.max(...adultMedians) : 0;
  const cheapestCanton = HEALTH_PREMIUM_CANTONS.find(
    (c) => cantonStats[c]?.adultMedian === nationalCheapest && nationalCheapest > 0,
  );
  const cheapestCantonName = cheapestCanton
    ? HEALTH_PREMIUM_CANTON_DISPLAY[locale][cheapestCanton]
    : '';

  // Canton grid with adult median/min/max
  const cantonRows = HEALTH_PREMIUM_CANTONS.map((c) => {
    const s = cantonStats[c];
    if (!s) return { canton: c, med: null, min: null, max: null };
    return {
      canton: c,
      med: s.adultMedian,
      min: s.adultMin,
      max: s.adultMax,
    };
  });
  const cantonGridHtml = `<table class="s-tbl" style="font-size:14px">
    <thead><tr>
      <th class="s-thd">${esc(copy.cantonGridHeaders.canton)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.cantonGridHeaders.median)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.cantonGridHeaders.min)}</th>
      <th class="s-thd" style="text-align:right">${esc(copy.cantonGridHeaders.max)}</th>
      <th class="s-thd" style="text-align:right">&nbsp;</th>
    </tr></thead>
    <tbody>${cantonRows
      .map((r) => {
        const cantonPath = buildHealthPremiumsCantonPath(locale, r.canton);
        const name = HEALTH_PREMIUM_CANTON_DISPLAY[locale][r.canton];
        return `<tr>
        <td class="s-tcl" style="font-weight:700"><a href="${esc(cantonPath)}" style="${LINK_ACCENT_STYLE}">${esc(name)}</a></td>
        <td class="s-tcl" style="text-align:right;font-variant-numeric:tabular-nums">${r.med === null ? '—' : formatCHF(r.med, locale) + ' ' + esc(copy.priceUnit)}</td>
        <td class="s-tcl" style="text-align:right;font-variant-numeric:tabular-nums">${r.min === null ? '—' : formatCHF(r.min, locale)}</td>
        <td class="s-tcl" style="text-align:right;font-variant-numeric:tabular-nums">${r.max === null ? '—' : formatCHF(r.max, locale)}</td>
        <td class="s-tcl" style="text-align:right"><a href="${esc(cantonPath)}" style="${LINK_ACCENT_STYLE};font-weight:700">${esc(copy.viewCantonCTA(name))} →</a></td>
      </tr>`;
      })
      .join('')}</tbody>
  </table>`;

  const guides = HEALTH_PREMIUM_GUIDE_COPY[locale];
  const guideInput: RootGuideInput = {
    year,
    ranking: HEALTH_PREMIUM_CANTONS
      .flatMap((c) => {
        const median = cantonStats[c]?.adultMedian;
        return typeof median === 'number' ? [{ name: HEALTH_PREMIUM_CANTON_DISPLAY[locale][c], value: median }] : [];
      })
      .sort((a, b) => a.value - b.value)
      .map(({ name, value }) => ({ name, median: formatCHF(value, locale) })),
    levers: computePremiumLevers(dataset.quotes, null, 'ERW'),
    italy: italyPremiumRange(italianPremiums, 'ERW', locale),
    fmt: (value) => formatCHF(value, locale),
  };
  const rootMethodology = guides.rootMethodology(guideInput);

  const faqItems = guides.rootFaq(guideInput);
  const faqHtml = `<section class="s-ZqtBbL" aria-labelledby="hpFaq">
    <h2 id="hpFaq" style="${H2_STYLE}">${esc(copy.faqTitle)}</h2>
    ${faqItems
      .map(
        (f) => `<details class="s-card" style="margin-bottom:8px">
        <summary class="s-HBR0NM">${esc(f.q)}</summary>
        <p class="s-OCic8j">${esc(f.a)}</p>
      </details>`,
      )
      .join('')}
  </section>`;

  // Shared helper guarantees 4 locales + x-default on canonical host.
  const alternatesHtml = renderHreflangTags(alternates);

  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // Title vs H1 differentiated. Title is keyword-led (≤60 char), H1 narrative.
  const titleBase =
    locale === 'it' ? `Premi Cassa Malati ${year} per cantone`
    : locale === 'en' ? `Swiss health insurance premiums ${year}`
    : locale === 'de' ? `Krankenkassenprämien ${year} nach Kanton`
    : `Primes assurance maladie ${year} par canton`;
  const h1 = copy.h1Root(year);
  const intro = copy.introRoot(year);

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: `${BASE_URL}/` },
      { '@type': 'ListItem', position: 2, name: leafCopy.breadcrumbRoot, item: canonicalUrl },
    ],
  });

  const webPageLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: h1,
    url: canonicalUrl,
    description: intro.slice(0, 200),
    inLanguage: locale,
    ...(sourceDateIso(dataset.fetchedAt, today) ? { dateModified: sourceDateIso(dataset.fetchedAt, today) } : {}),
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqItems.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });

  const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
  // No 180-char pre-cut: clampMetaDescription (150) always won, so this only
  // handed it a string already broken mid-word. Let it do the clause-aware cut.
  const description = intro;

  // Tagline 1-line (≤120 chars) — replaces the long intro in the page
  // header. Numbers live in the stats tiles below; the long intro
  // (with year context + frontaliere note) is migrated to the
  // `background` section so the page text content (and Semrush
  // text-to-HTML ratio) is preserved while the action area stays
  // mobile-first above the fold.
  const taglineByLocale: Record<HealthPremiumLocale, string> = {
    it: `Premi LAMal ${year}: confronto tra ${cantonsCount} cantoni svizzeri.`,
    en: `LAMal premiums ${year}: comparison across ${cantonsCount} Swiss cantons.`,
    de: `KVG-Prämien ${year}: Vergleich zwischen ${cantonsCount} Schweizer Kantonen.`,
    fr: `Primes LAMal ${year} : comparaison entre ${cantonsCount} cantons suisses.`,
  };
  const rootTileLabels: Record<HealthPremiumLocale, { cantons: string; median: string; cheapest: string; mostExp: string }> = {
    it: { cantons: 'Cantoni', median: 'Mediana CH', cheapest: 'Più economico', mostExp: 'Più caro' },
    en: { cantons: 'Cantons', median: 'CH median', cheapest: 'Cheapest', mostExp: 'Most expensive' },
    de: { cantons: 'Kantone', median: 'CH-Median', cheapest: 'Günstigster', mostExp: 'Teuerster' },
    fr: { cantons: 'Cantons', median: 'Médiane CH', cheapest: 'Le moins cher', mostExp: 'Le plus cher' },
  };
  const rootTl = rootTileLabels[locale];
  const rootStatsHtml = cantonsCount > 0
    ? `<section class="s-kdmhjX">
    <div class="s-tbase">
      <div class="s-tlbl">${esc(rootTl.cantons)}</div>
      <div class="s-tval" style="font-size:24px;font-variant-numeric:tabular-nums">${cantonsCount}</div>
    </div>
    <div class="s-tacc">
      <div class="s-tlbl">${esc(rootTl.median)}</div>
      <div class="s-tval" style="font-size:32px;font-weight:800;font-variant-numeric:tabular-nums">${esc(formatCHF(nationalMedian, locale))}</div>
      <div class="s-iydat0">${esc(copy.priceUnit)}</div>
    </div>
    <div class="s-tok">
      <div class="s-tlbl">${esc(rootTl.cheapest)}</div>
      <div class="s-tval" style="font-size:22px;font-variant-numeric:tabular-nums">${esc(formatCHF(nationalCheapest, locale))}</div>
      ${cheapestCantonName ? `<div class="s-iydat0">${esc(cheapestCantonName)}</div>` : ''}
    </div>
    <div class="s-twrn">
      <div class="s-tlbl">${esc(rootTl.mostExp)}</div>
      <div class="s-tval" style="font-size:22px;font-variant-numeric:tabular-nums">${esc(formatCHF(nationalMostExpensive, locale))}</div>
    </div>
  </section>`
    : '';

  const bodyHtml = `<article class="s-xzWvwM" data-ft-driveby-top-ad="true">
  <nav class="s-bcr">
    <a href="/" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
    <span> / </span>
    <span>${esc(leafCopy.breadcrumbRoot)}</span>
  </nav>
  <header class="s-Nv0GaD">
    <p style="${HERO_EYEBROW_STYLE}">LAMal ${year}</p>
    <h1 style="${H1_STYLE}">${esc(h1)}</h1>
    <p style="${LEDE_STYLE}">${esc(taglineByLocale[locale])}</p>
  </header>
  ${renderPremiumFreshness(dataset, locale, today)}
  ${rootStatsHtml}
  ${renderAboveFoldJobCta(locale, 'switzerland')}
  <section class="s-ziawP1" aria-labelledby="rootComparatorCta">
    <h2 id="rootComparatorCta" style="${H2_STYLE}">${esc(copy.comparatorCTA)}</h2>
    <p class="s-1j3K91">${esc(copy.comparatorCTAText)}</p>
    <a href="${esc(HEALTH_PREMIUM_COMPARATOR_PATH[locale])}" class="s-cta" style="font-size:15px">${esc(copy.comparatorCTA)}</a>
  </section>
  <section class="s-ziawP1" aria-labelledby="cantonGrid">
    <h2 id="cantonGrid" style="${H2_STYLE}">${esc(copy.cantonGridTitle)}</h2>
    ${cantonGridHtml}
  </section>
  ${DRIVEBY_AD_SNIPPET}
  <section class="s-ziawP1" aria-labelledby="background">
    <h2 id="background" style="${H2_STYLE}">${esc(copy.rootBackgroundTitle)}</h2>
    <p class="s-KwuhOL">${esc(intro)}</p>
    <p class="s-E7ZJqo">${esc(copy.rootBackground)}</p>
  </section>
  <section class="s-ziawP1" aria-labelledby="rootMethodology">
    <h2 id="rootMethodology" style="${H2_STYLE}">${esc(rootMethodology.title)}</h2>
    <p class="s-E7ZJqo">${esc(rootMethodology.body)}</p>
  </section>
  ${renderMethodologyBulletList({ id: 'rootDeductibleAndModelGuide', ...guides.rootLevers(guideInput) })}
  ${renderMethodologyBulletList({ id: 'rootFrontalierGuide', ...guides.rootFrontalier(guideInput) })}
  ${renderGuideSources(locale)}
  ${faqHtml}
  ${renderHealthPartnerBlock(locale)}
  ${renderDiscoverMore(locale, HEALTH_PREMIUMS_DISCOVER_MORE_CTAS[locale])}
  ${generateRelatedLinksBlock(locale, 'health_premiums', { cantonSlug: 'ticino' })}
  <section class="s-sC82IX" aria-label="advertisement">
    ${adSlotHtml('ARTICLE_END_MULTIPLEX')}
  </section>
</article>`;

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
    jsonLdScripts: [breadcrumbLd, webPageLd, faqLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'stats', activeSubTab: 'health-premiums' },
  });
}

// ── Pure generator ─────────────────────────────────────────────

/**
 * Pure generator — used by both the Vite plugin (closeBundle) and tests.
 * Produces a map of canonical path → HTML string and a summary of cantons
 * that had to be skipped for missing data.
 */
export interface GenerateHealthPremiumsResult {
  pages: Record<string, string>;
  skippedCantons: HealthPremiumCanton[];
  /**
   * Per-canton YoY delta computed against the optional `priorDataset`.
   * Empty record when no prior-year data was provided — the plugin then
   * renders leaves and hubs without the "Variazione vs {priorYear}" section.
   */
  yoyByCanton: Record<HealthPremiumCanton, YoyCantonDelta | null>;
  /**
   * Per-canton tri-year trend computed against the optional `oldestDataset`
   * (e.g. 2024) plus `priorDataset` (e.g. 2025). Empty record when neither
   * archive was provided — leaves and hubs then skip the tri-year block.
   */
  triYearByCanton: Record<HealthPremiumCanton, TriYearCantonDelta | null>;
}

/**
 * A live, indexed route used by the deploy gate to detect a missing premium
 * dataset before a build artifact can publish a 404 (#8507).
 */
export const HEALTH_PREMIUMS_CRITICAL_PATHS = [
  buildHealthPremiumsLeafPath('it', 'ticino', '26-30'),
] as const;

export function assertHealthPremiumsCriticalPages(result: GenerateHealthPremiumsResult): void {
  const missing = HEALTH_PREMIUMS_CRITICAL_PATHS.filter((pagePath) => !result.pages[pagePath]);
  if (missing.length === 0) return;

  const skippedCantons = result.skippedCantons.length > 0
    ? result.skippedCantons.join(',')
    : 'none';
  throw new Error(
    `[health-premiums] critical page guard failed: missing=${missing.join(',')} skippedCantons=${skippedCantons}`,
  );
}

export function generateHealthPremiumsPages(opts: {
  dataset: HealthPremiumsDataset;
  /** Optional prior-year dataset (same schema) for YoY computation. */
  priorDataset?: HealthPremiumsDataset | null;
  /**
   * Optional oldest dataset (typically 2024) used together with
   * `priorDataset` to render the tri-year trend (B-cont-4). When absent the
   * tri-year block is omitted but the YoY block still renders.
   */
  oldestDataset?: HealthPremiumsDataset | null;
  today?: Date;
  /** Premi UFSP per chi abita in Italia (data/health-premiums-eu/{anno}.json). */
  italianPremiums?: EuHealthPremiums | null;
  /** dist directory for entry-asset resolution (omit in tests). */
  distDir?: string;
}): GenerateHealthPremiumsResult {
  const dataset = opts.dataset;
  const priorDataset = opts.priorDataset ?? null;
  const oldestDataset = opts.oldestDataset ?? null;
  const today = opts.today ?? new Date();
  const distDir = opts.distDir;

  // Precompute per-canton stats once. Records are initialised from the
  // canonical canton list so adding new cantons in healthPremiumsData.ts
  // automatically lights up the full pipeline (no hand-maintained partial
  // record to keep in sync).
  const makeNullCantonRecord = <T>(): Record<HealthPremiumCanton, T | null> =>
    HEALTH_PREMIUM_CANTONS.reduce(
      (acc, c) => {
        acc[c] = null;
        return acc;
      },
      {} as Record<HealthPremiumCanton, T | null>,
    );
  const cantonStats = makeNullCantonRecord<CantonPremiumStats>();
  const yoyByCanton = makeNullCantonRecord<YoyCantonDelta>();
  const triYearByCanton = makeNullCantonRecord<TriYearCantonDelta>();
  const skippedCantons: HealthPremiumCanton[] = [];
  for (const c of HEALTH_PREMIUM_CANTONS) {
    const stats = computeCantonStats(dataset, c);
    cantonStats[c] = stats;
    if (!stats) {
      skippedCantons.push(c);
      console.warn(
        `[health-premiums] no premium data for canton ${c} (BAG code ${HEALTH_PREMIUM_CANTON_BAG_CODE[c]}) — skipping its pages`,
      );
      continue;
    }
    if (priorDataset) {
      yoyByCanton[c] = computeYoyDelta({
        current: dataset,
        prior: priorDataset,
        cantonBagCode: HEALTH_PREMIUM_CANTON_BAG_CODE[c],
      });
    }
    // Tri-year trend: needs at least the current dataset; oldestDataset and
    // priorDataset are optional. When only the current dataset is available
    // computeTriYearDelta returns null because no consecutive YoY can
    // be computed — keeping the leaf rendering clean.
    if (priorDataset || oldestDataset) {
      triYearByCanton[c] = computeTriYearDelta({
        current: dataset,
        prior: priorDataset,
        oldest: oldestDataset,
        cantonBagCode: HEALTH_PREMIUM_CANTON_BAG_CODE[c],
      });
    }
  }

  const pages: Record<string, string> = {};

  for (const locale of HEALTH_PREMIUM_LOCALES) {
    // Root hub
    const rootPath = buildHealthPremiumsRootPath(locale);
    const rootAlternates: Record<HealthPremiumLocale, string> = {
      it: buildHealthPremiumsRootPath('it'),
      en: buildHealthPremiumsRootPath('en'),
      de: buildHealthPremiumsRootPath('de'),
      fr: buildHealthPremiumsRootPath('fr'),
    };
    pages[rootPath] = renderRootHubPage({
      locale,
      dataset,
      cantonStats,
      canonicalPath: rootPath,
      alternates: rootAlternates,
      today,
      italianPremiums: opts.italianPremiums,
      distDir,
    });

    for (const canton of HEALTH_PREMIUM_CANTONS) {
      const stats = cantonStats[canton];
      if (!stats) continue;

      const cantonPath = buildHealthPremiumsCantonPath(locale, canton);
      const cantonAlternates: Record<HealthPremiumLocale, string> = {
        it: buildHealthPremiumsCantonPath('it', canton),
        en: buildHealthPremiumsCantonPath('en', canton),
        de: buildHealthPremiumsCantonPath('de', canton),
        fr: buildHealthPremiumsCantonPath('fr', canton),
      };
      pages[cantonPath] = renderCantonHubPage({
        locale,
        canton,
        dataset,
        stats,
        allCantonStats: cantonStats,
        canonicalPath: cantonPath,
        alternates: cantonAlternates,
        today,
        yoy: yoyByCanton[canton],
        allYoy: priorDataset ? yoyByCanton : undefined,
        triYear: triYearByCanton[canton],
        distDir,
      });

      for (const ab of HEALTH_PREMIUM_AGE_BRACKETS) {
        const leafPath = buildHealthPremiumsLeafPath(locale, canton, ab.id);
        const leafAlternates: Record<HealthPremiumLocale, string> = {
          it: buildHealthPremiumsLeafPath('it', canton, ab.id),
          en: buildHealthPremiumsLeafPath('en', canton, ab.id),
          de: buildHealthPremiumsLeafPath('de', canton, ab.id),
          fr: buildHealthPremiumsLeafPath('fr', canton, ab.id),
        };
        pages[leafPath] = renderLeafPage({
          locale,
          canton,
          age: ab.id,
          dataset,
          stats,
          allCantonStats: cantonStats,
          canonicalPath: leafPath,
          alternates: leafAlternates,
          today,
          yoy: yoyByCanton[canton],
          triYear: triYearByCanton[canton],
          italianPremiums: opts.italianPremiums,
          distDir,
        });
      }
    }
  }

  return { pages, skippedCantons, yoyByCanton, triYearByCanton };
}

// ── Sitemap ────────────────────────────────────────────────────

function buildSitemapXml(
  paths: string[],
  pathsByCanonical: Record<string, { alternates: string[] }>,
): string {
  const entries = paths
    .filter((p) => !p.startsWith('/en/') && !p.startsWith('/de/') && !p.startsWith('/fr/'))
    .map((canonical) => {
      const meta = pathsByCanonical[canonical];
      const alt = meta
        ? meta.alternates
            .map((h) => `    <xhtml:link rel="alternate" hreflang="${h.split(':')[0]}" href="${h.split(':').slice(1).join(':')}" />`)
            .join('\n')
        : '';
      return `  <url>
    <loc>${BASE_URL}${canonical}</loc>
${alt}
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries}
</urlset>
`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes('sitemap-health-premiums.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-health-premiums.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-health-premiums\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[health-premiums] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ───────────────────────────────────────────────

/**
 * Enumerate the runtime data files this plugin reads via `fs.readFileSync`.
 *
 * esbuild's import tracer covers code dependencies but does NOT see files
 * loaded with `fs` at runtime. The cache hashes every file in this list to
 * make sure dataset edits invalidate the cache automatically.
 *
 * Returns ABSOLUTE paths so the cache hashes raw bytes (path-independent).
 * The list is sorted by path inside `computeCacheKey` for determinism.
 *
 * Tolerates missing files (the cache encodes a sentinel for absence so the
 * cache key still shifts when a file appears or disappears).
 */
function healthPremiumsRuntimeFiles(rootDir: string): string[] {
  const list: string[] = [];
  const legacy = np.resolve(rootDir, 'data', 'health-premiums.json');
  if (fs.existsSync(legacy)) list.push(legacy);
  const dir = np.resolve(rootDir, 'data', 'health-premiums');
  if (fs.existsSync(dir)) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.json')) list.push(np.join(dir, f));
      }
    } catch {
      /* ignore — missing dir captured by the absence sentinel */
    }
  }
  return list;
}

/** Snapshot ufficiale dei premi UE dello stesso anno, `null` se manca o non è valido. */
export function loadItalianPremiums(rootDir: string, year: number): EuHealthPremiums | null {
  const file = np.resolve(rootDir, 'data', 'health-premiums-eu', `${year}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return isCurrentEuPremiumSnapshot(value, year) ? value : null;
  } catch {
    return null;
  }
}

export function healthPremiumsLandingPlugin(rootDir: string): Plugin {
  return {
    name: 'health-premiums-landing',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_HEALTH_PREMIUMS === '1') {
        console.log('\x1b[33m[health-premiums]\x1b[0m Skipped (SKIP_HEALTH_PREMIUMS=1)');
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      // Ext3 task 3 — wipe owned namespaces before regen so per-canton /
      // per-age pages that drop out of the dataset don't linger. Runs on
      // every build (cache hit or miss): the cache restore later refills
      // the namespace with the canonical set, so wiping first ensures no
      // stale leaves survive a dataset shrink.
      cleanNamespaces(
        distDir,
        HEALTH_PREMIUM_LOCALES.map((locale) =>
          buildHealthPremiumsRootPath(locale).replace(/^\/+|\/+$/g, ''),
        ),
      );
      cleanSitemapFiles(distDir, ['sitemap-health-premiums.xml']);

      // Keep the generation date separate from the dataset retrieval date.
      const today = new Date();
      const dayKey = today.toISOString().slice(0, 10);

      // Locate the canonical current-year dataset. Preferred path is the
      // F2-A3 multi-year directory (`data/health-premiums/{year}.json`);
      // fall back to the legacy flat file when the directory is absent.
      const preferredYear = today.getUTCFullYear();
      const dirCandidate = np.resolve(
        rootDir,
        'data',
        'health-premiums',
        `${preferredYear}.json`,
      );
      const legacyCandidate = np.resolve(rootDir, 'data', 'health-premiums.json');
      let dataPath: string | null = null;
      if (fs.existsSync(dirCandidate)) dataPath = dirCandidate;
      else if (fs.existsSync(legacyCandidate)) dataPath = legacyCandidate;

      let dataset: HealthPremiumsDataset = {};
      if (!dataPath) {
        console.warn(
          `[health-premiums] no dataset found at ${dirCandidate} or ${legacyCandidate} — skipping plugin`,
        );
        return;
      }
      try {
        const raw = fs.readFileSync(dataPath, 'utf-8');
        dataset = JSON.parse(raw) as HealthPremiumsDataset;
      } catch (err) {
        console.warn(`[health-premiums] failed to read ${dataPath}`, err);
        return;
      }

      // Optional prior-year dataset for YoY rendering (F2 A3).
      let priorDataset: HealthPremiumsDataset | null = null;
      const currentYear = dataset.year ?? preferredYear;
      const priorYear = currentYear - 1;
      const priorLoaded = loadPremiumsForYear(rootDir, priorYear);
      if (priorLoaded) {
        priorDataset = priorLoaded as HealthPremiumsDataset;
        console.log(`[health-premiums] loaded prior-year dataset ${priorYear} for YoY`);
      } else {
        console.log(`[health-premiums] no ${priorYear}.json archive — YoY section will be skipped`);
      }

      // Optional oldest-year dataset for tri-year trend (B-cont-4).
      let oldestDataset: HealthPremiumsDataset | null = null;
      const oldestYear = currentYear - 2;
      const oldestLoaded = loadPremiumsForYear(rootDir, oldestYear);
      if (oldestLoaded) {
        oldestDataset = oldestLoaded as HealthPremiumsDataset;
        console.log(
          `[health-premiums] loaded oldest-year dataset ${oldestYear} for tri-year trend`,
        );
      } else {
        console.log(
          `[health-premiums] no ${oldestYear}.json archive — tri-year trend section will be skipped`,
        );
      }

      const italianPremiums = loadItalianPremiums(rootDir, currentYear);
      if (!italianPremiums) {
        console.warn(`[health-premiums] no valid data/health-premiums-eu/${currentYear}.json — pages omit the Italy-resident range`);
      }

      const generation = generateHealthPremiumsPages({
        dataset,
        priorDataset,
        oldestDataset,
        italianPremiums,
        today,
        distDir,
      });
      assertHealthPremiumsCriticalPages(generation);
      const { pages, skippedCantons, yoyByCanton, triYearByCanton } = generation;
      const yoyActive = Object.values(yoyByCanton).filter((y) => y !== null).length;
      const triYearActive = Object.values(triYearByCanton).filter((y) => y !== null).length;

      const collector = new WriteCollector({
        distDir,
        skipExisting: false,
        pluginName: 'healthPremiumsLandingPlugin',
      });
      let pagesWritten = 0;
      let skippedForWordCount = 0;
      let bridgesWritten = 0;
      const writtenPaths: string[] = [];

      for (const [pageRel, html] of Object.entries(pages)) {
        const words = countHtmlBodyWords(html);
        if (words < MIN_INDEXABLE_WORDS) {
          skippedForWordCount++;
          console.warn(
            `[health-premiums] thin content (${words} words) for ${pageRel} — skipping`,
          );
          const outDir = np.join(distDir, pageRel.replace(/^\/+/, ''));
          collector.add(np.join(outDir, 'index.html'), renderGuideHubBridge(pageRel));
          bridgesWritten++;
          continue;
        }
        const outDir = np.join(distDir, pageRel.replace(/^\/+/, ''));
        collector.add(np.join(outDir, 'index.html'), html);
        pagesWritten++;
        writtenPaths.push(pageRel);
      }

      await collector.flush();

      // Sitemap — emit only IT canonicals, with hreflang alternates.
      try {
        const pathsByCanonical: Record<string, { alternates: string[] }> = {};
        for (const pageRel of writtenPaths) {
          if (
            pageRel.startsWith('/en/') ||
            pageRel.startsWith('/de/') ||
            pageRel.startsWith('/fr/')
          )
            continue;
          const alts: string[] = [];
          for (const alt of HEALTH_PREMIUM_LOCALES) {
            const altPath = deriveAltPath(pageRel, alt);
            if (altPath && writtenPaths.includes(altPath)) {
              alts.push(`${alt}:${BASE_URL}${altPath}`);
            }
          }
          alts.push(`x-default:${BASE_URL}${pageRel}`);
          pathsByCanonical[pageRel] = { alternates: alts };
        }
        const xml = buildSitemapXml(writtenPaths, pathsByCanonical);
        const sitemapPath = np.join(distDir, 'sitemap-health-premiums.xml');
        fs.writeFileSync(sitemapPath, xml, 'utf-8');
      } catch (err) {
        console.warn('[health-premiums] failed to write sitemap', err);
      }

      console.log(
        `\x1b[36m[health-premiums]\x1b[0m Generated ${pagesWritten} pages (skipped ${skippedForWordCount} thin, bridged ${bridgesWritten}; missing cantons: ${skippedCantons.length > 0 ? skippedCantons.join(',') : 'none'}; YoY active on ${yoyActive}/${HEALTH_PREMIUM_CANTONS.length} cantons; tri-year trend active on ${triYearActive}/${HEALTH_PREMIUM_CANTONS.length} cantons)`,
      );

      // Always-run: patch sitemap.xml index `<lastmod>` for the
      // sitemap-health-premiums.xml entry. Only when the sitemap actually
      // exists in dist (either freshly written or restored from cache) —
      // skipping this when the dataset was missing and the work returned
      // early without writing anything.
      if (fs.existsSync(np.join(distDir, 'sitemap-health-premiums.xml'))) {
        patchSitemapIndex(distDir, dayKey);
      }
    },
  };
}

/**
 * Given an Italian canonical path like `/premi-cassa-malati/ticino/adulto-31-45/`,
 * derive the equivalent path in the target locale by re-mapping the section,
 * canton and age slugs. Returns `null` when the path does not match the
 * expected shape.
 */
function deriveAltPath(itPath: string, targetLocale: HealthPremiumLocale): string | null {
  if (targetLocale === 'it') return itPath;
  const parts = itPath.split('/').filter(Boolean);
  if (parts.length < 1) return null;
  // Expected: [section] or [section, canton] or [section, canton, age]
  const section = parts[0];
  // Validate the IT section slug and resolve the age slug from the same
  // canonical table used by the generator and the audit.
  if (section !== HEALTH_PREMIUM_SECTION_SLUG.it) return null;
  // Build the IT-slug → canton identifier lookup dynamically from the
  // canonical slug table so new cantons added to healthPremiumsData.ts are
  // recognised here without a hand-edit. The IT slug is used because this
  // function only consumes IT-locale canonical paths (the sitemap emits IT
  // canonicals and derives alternates from them).
  const cantonMap: Record<string, HealthPremiumCanton> = {};
  for (const c of Object.keys(HEALTH_PREMIUM_CANTON_SLUG.it) as HealthPremiumCanton[]) {
    cantonMap[HEALTH_PREMIUM_CANTON_SLUG.it[c]] = c;
  }
  if (parts.length === 1) return buildHealthPremiumsRootPath(targetLocale);
  const canton = cantonMap[parts[1]];
  if (!canton) return null;
  if (parts.length === 2) return buildHealthPremiumsCantonPath(targetLocale, canton);
  const age = Object.entries(HEALTH_PREMIUM_AGE_SLUG.it).find(([, slug]) => slug === parts[2])?.[0] as HealthPremiumAgeBracket | undefined;
  if (!age) return null;
  return buildHealthPremiumsLeafPath(targetLocale, canton, age);
}
