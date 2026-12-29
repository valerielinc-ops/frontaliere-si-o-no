/**
 * Cost-of-living city landings — Vite build plugin (AE-4 · template B).
 *
 * Emits 24 static HTML pages (6 cities × 4 locales):
 *
 *   Cities:   Lugano, Mendrisio, Chiasso, Bellinzona, Locarno + Ticino rollup
 *   Locales:  IT canonical (/costo-vita-<city>-ticino/) + EN/DE/FR variants
 *
 * The 2026-05 redesign inverts the page so the killer numbers + live signal
 * (rent median, salary median, open jobs) and a primary CTA to the salary
 * calculator sit ABOVE the fold on mobile (≤414 px) — CLAUDE.md regola #15 / #17.
 * The detailed rent / basket / comparison tables and the long-form narrative
 * (frontaliere context + sources methodology) move BELOW an "Approfondisci"
 * divider so editorial filler can never push the data below the fold.
 *
 * Body order (template B, mobile-first):
 *   1. breadcrumb
 *   2. header (eyebrow · H1 · dense lede ≤120 chars)
 *   3. 3 stat tiles (median salary CHF · 2.5-room rent · live jobs in city)
 *   4. primary CTA → salary calculator
 *   5. featured live jobs (3 cards filtered by city) + "see all" CTA
 *      (falls back to an empty-state card when the city has <3 indexed jobs)
 *   6. employer grid (top 6 hiring brands in the city)
 *   7. ─── "Approfondisci" divider ───
 *   8. TL;DR paragraph + rent table (FSO) + basket table (ISTAT) +
 *      comparison table + frontaliere narrative + sources methodology
 *      (the existing 6-section block)
 *   9. FAQ block · related links · final CTAs
 *
 * Live signal comes from cityJobsAggregate (build-time read of data/jobs.json).
 * FSO rent + ISTAT basket numbers in costOfLivingLandingsCopy.ts remain the
 * editorial authority — this plugin only weaves the live job-market layer
 * around the existing data tables.
 *
 * Hub chrome: `hubChrome: { hubKey: 'confronti', activeSubTab: 'cost-of-living' }`
 * keeps the sub-nav visible on first paint (BUG-2 fix carried over).
 *
 * Sitemap: writes `dist/sitemap-cost-of-living.xml`, patches the index.
 * `sitemapAliasPlugin` auto-discovers the file — no manual wiring.
 *
 * Env gate: SKIP_COST_OF_LIVING=1 fast-exits (local builds only; CI always runs).
 */

import { employerProfileHref, loadKnownEmployerProfileSlugs } from './shared/employerLinks';
import { reportedSalaryNote } from './shared/reportedSalaryNote';
import fs from 'node:fs';
import np from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

// ESM-safe __dirname for module-local data file resolution.
const __dirname_col_plugin = np.dirname(fileURLToPath(import.meta.url));
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { formatPageGenerationDate } from './shared/pageGenerationDate';
import { WriteCollector } from './batchWrite';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import {
  COL_LOCALES,
  COL_CITY_IDS,
  COL_CITY_DISPLAY,
  COL_CITY_TITLE_DISPLAY,
  COL_CITY_GEO,
  buildCostOfLivingLandingPath,
  type ColLocale,
  type ColCityId,
} from './costOfLivingLandingsData';
import {
  buildCitySections,
  buildFaqs,
  getLocaleStrings,
} from './costOfLivingLandingsCopy';
import {
  H1_STYLE,
  H2_STYLE,
  CARD_STYLE,
  LINK_ACCENT_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  SMALL_HEADING_STYLE,
  TABLE_HEAD_STYLE,
  TABLE_CELL_STYLE,
  renderStatGrid,
  pickStatTileTone,
  differentiateH1FromTitle,
} from './shared/seoContentTokens';
import {
  aggregateAllCities,
  buildFeaturedJobUrl,
  buildCityJobBoardUrl,
  buildJobBoardUrl,
  type CityFeaturedJob,
  type CityJobsSnapshot,
} from './cityJobsAggregate';
import {
  renderJobCardListHtml,
  type JobCardJob,
} from './shared/jobCardHtml';
import {
  pickEmptyState,
  pickCtaAllJobs,
} from './shared/landingMicroCopy';
import {
  renderEmployerCardListHtml,
  type EmployerCardEmployer,
} from './shared/employerCardHtml';
import { renderLandingHero, HERO_BADGES } from './shared/landingHeroPersonality';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';

// ── Escape ─────────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const OG_LOCALE: Record<ColLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

// City ↔ paired commuter province (mirrors costOfLivingLandingsCopy)
// — used to build the dense lede and the dense-tile delta percentage.
const CITY_PAIRED_PROVINCE: Record<ColCityId, Record<ColLocale, string>> = {
  lugano: { it: 'Como', en: 'Como', de: 'Como', fr: 'Côme' },
  mendrisio: { it: 'Como', en: 'Como', de: 'Como', fr: 'Côme' },
  chiasso: { it: 'Como', en: 'Como', de: 'Como', fr: 'Côme' },
  bellinzona: { it: 'Lecco', en: 'Lecco', de: 'Lecco', fr: 'Lecco' },
  locarno: { it: 'Varese', en: 'Varese', de: 'Varese', fr: 'Varèse' },
  ticino: { it: 'Lombardia', en: 'Lombardy', de: 'Lombardei', fr: 'Lombardie' },
};

// ── Template B renderers ─────────────────────────────────────────────────────

/** @internal */
export interface CityCopyView {
  readonly statTileSalaryLabel: string;
  readonly statTileRentLabel: string;
  readonly statTileLiveJobsLabel: string;
  readonly statSalaryFmt: (chf: number | null) => string;
  readonly statRentFmt: (chf: number) => string;
  readonly statLiveJobsFmt: (n: number) => string;
  readonly primaryCtaLabel: string;
  readonly featuredJobsTitle: string;
  readonly featuredJobsCtaAll: string;
  readonly featuredJobsEmpty: string;
  readonly featuredElsewhereTitle: string;
  readonly employerGridTitle: string;
  readonly approfondisciHeading: string;
  readonly jobPostedLabel: (daysAgo: number) => string;
  readonly jobSalaryFmt: (min: number | null, max: number | null) => string;
}

/** @internal Exported for test-helper only — not part of the public API. */
export function renderFeaturedJobs(
  cityId: ColCityId,
  locale: ColLocale,
  snapshot: CityJobsSnapshot,
  view: CityCopyView,
): string {
  // The aggregate tops up sparse cities with listings from the rest of the
  // canton. Those go under their own heading: the section title promises
  // openings in the city, and a job elsewhere must not sit under it.
  const toItem = (j: CityFeaturedJob) => ({
    job: {
      id: j.id,
      slug: j.slug,
      title: j.title,
      titleByLocale: j.titleByLocale,
      company: j.company,
      companyKey: j.companyKey ?? undefined,
      companyDomain: j.companyDomain ?? undefined,
      addressLocality: j.addressLocality ?? j.city,
      canton: j.canton ?? undefined,
      contract: j.contract ?? undefined,
      salaryMin: j.salaryMin,
      salaryMax: j.salaryMax,
      salarySource: j.salarySource,
      currency: j.currency,
      postingDateSource: j.postingDateSource,
      datePosted: j.datePosted ?? undefined,
      postedDate: j.postedDate,
      firstSeenAt: j.firstSeenAt,
      url: j.url ?? undefined,
    } satisfies JobCardJob,
    href: buildFeaturedJobUrl(j, locale),
  });
  const inCity = snapshot.featured.filter((job) => !job.isCantonalFallback).map(toItem);
  const elsewhere = snapshot.featured.filter((job) => job.isCantonalFallback).map(toItem);
  const allJobsHref = buildJobBoardUrl(locale);
  const emptyHtml = `<div class="s-card" style="display:flex;flex-direction:column;gap:10px">
    <p class="s-roj_d-">${esc(pickEmptyState(cityId, locale))}</p>
    <a href="${esc(allJobsHref)}" style="${LINK_ACCENT_STYLE};font-weight:700;font-size:15px">${esc(view.featuredJobsCtaAll)}</a>
  </div>`;
  const listHtml = renderJobCardListHtml(inCity, { locale, emptyStateHtml: emptyHtml, hasFollowingItems: elsewhere.length > 0 })
    + (elsewhere.length > 0
      ? `<h3 class="s-8dKmAe" style="margin-top:18px">${esc(view.featuredElsewhereTitle)}</h3>${renderJobCardListHtml(elsewhere, { locale, positionOffset: inCity.length })}`
      : '');
  const ctaHref = buildCityJobBoardUrl(locale, cityId);
  const ctaLabel = inCity.length > 0 && snapshot.liveCount > 0
    ? pickCtaAllJobs(cityId, locale, snapshot.liveCount)
    : view.featuredJobsCtaAll;
  return `<section class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(view.featuredJobsTitle)}</h2>
    ${listHtml}
    ${inCity.length > 0 ? `<a href="${esc(ctaHref)}" style="${LINK_ACCENT_STYLE};font-weight:700;font-size:15px;display:inline-flex;align-items:center;min-height:44px;padding:8px 0;margin-top:14px">${esc(ctaLabel)}</a>` : ''}
  </section>`;
}

/** @internal Exported for test-helper only — not part of the public API. */
export function renderEmployerGrid(
  snapshot: CityJobsSnapshot,
  view: CityCopyView,
  locale: ColLocale,
  cityId: ColCityId,
  profileSlugs?: ReadonlySet<string>,
): string {
  if (snapshot.topEmployers.length === 0) return '';

  const items = snapshot.topEmployers.map((e) => ({
    employer: {
      name: e.name,
      openings: e.count ?? undefined,
    } satisfies EmployerCardEmployer,
    href: employerProfileHref(e.name, locale, profileSlugs) ?? buildCityJobBoardUrl(locale, cityId),
  }));

  const listHtml = renderEmployerCardListHtml(items, {
    locale,
    variant: 'compact',
  });

  return `<section class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(view.employerGridTitle)}</h2>
    ${listHtml}
  </section>`;
}

function renderApprofondisciDivider(label: string): string {
  return `<div class="s-7V0OIo" role="separator" aria-label="${esc(label)}">
    <span class="s-EIg6N7" aria-hidden="true"></span>
    <span style="${SMALL_HEADING_STYLE};margin:0">${esc(label)}</span>
    <span class="s-EIg6N7" aria-hidden="true"></span>
  </div>`;
}

// ── Salary-calculator URL per locale ─────────────────────────────────────────

const CALCULATOR_URL: Record<ColLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

// ── Page rendering ───────────────────────────────────────────────────────────

interface RenderResult {
  readonly urlPath: string;
  readonly html: string;
  readonly wordCount: number;
}

/**
 * Build the place entity used by a cost-of-living landing.
 *
 * These pages compare city-level data. They do not represent a Frontaliere
 * Ticino office or storefront, so the schema must remain a City (or the
 * regional AdministrativeArea) rather than claiming a LocalBusiness at an
 * invented address. A city postal address is emitted only when the source
 * dataset supplies a locality; the Ticino roll-up has no physical address.
 */
export function buildCostOfLivingPlaceSchema(opts: {
  locale: ColLocale;
  city: ColCityId;
  canonicalUrl: string;
}): Record<string, unknown> {
  const { locale, city, canonicalUrl } = opts;
  const cityName = COL_CITY_DISPLAY[city][locale];
  const geo = COL_CITY_GEO[city];
  const place: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': city === 'ticino' ? 'AdministrativeArea' : 'City',
    '@id': `${canonicalUrl}#place`,
    name: cityName,
    url: canonicalUrl,
  };

  if (geo.addressLocality !== null) {
    const address: Record<string, unknown> = {
      '@type': 'PostalAddress',
      addressCountry: 'CH',
      addressRegion: 'TI',
      addressLocality: geo.addressLocality,
    };
    if (geo.postalCode !== null) address.postalCode = geo.postalCode;
    place.address = address;
  }

  if (geo.lat !== null && geo.lon !== null) {
    place.geo = {
      '@type': 'GeoCoordinates',
      latitude: geo.lat,
      longitude: geo.lon,
    };
  }

  return place;
}

function renderPage(opts: {
  locale: ColLocale;
  city: ColCityId;
  dateStamp: string;
  distDir?: string;
  snapshot: CityJobsSnapshot;
  profileSlugs?: ReadonlySet<string>;
  /**
   * Locales whose page for THIS city the build will actually write. The
   * `MIN_INDEXABLE_WORDS` floor below is evaluated per locale, so it can drop
   * DE while keeping IT — and an hreflang block built from the full
   * `COL_LOCALES` list would then advertise a page nothing wrote (the #5114
   * class). Pass 1 of the caller's two-pass render supplies the default empty
   * set: it only needs `wordCount`, computed from the body and thus
   * independent of the hreflang block.
   */
  eligibleLocales?: ReadonlySet<string>;
}): RenderResult {
  const { locale, city, dateStamp, distDir, snapshot } = opts;
  const eligibleLocales = opts.eligibleLocales ?? new Set<string>();
  const L = getLocaleStrings(locale);
  const cityName = COL_CITY_DISPLAY[city][locale];
  // <title> only (see COL_CITY_TITLE_DISPLAY's doc comment, issue #5355) —
  // h1/description/JSON-LD keep the full `cityName` above.
  const titleCityName = COL_CITY_TITLE_DISPLAY[city]?.[locale] ?? cityName;
  const urlPath = buildCostOfLivingLandingPath(locale, city);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const pairedProvince = CITY_PAIRED_PROVINCE[city][locale];

  const title = L.title(titleCityName);
  const description = L.description(cityName, pairedProvince);
  const h1 = differentiateH1FromTitle(L.h1(cityName), title, locale);

  // Hreflang — 4 locales + x-default (IT canonical), emitted only when every
  // locale's page for this city is actually written this build; otherwise
  // nothing, since a partial set trades audit-hreflang's [missingTarget] for
  // [tooFew] (#5114).
  const alternates = buildLocaleAlternateBlock({
    eligibleLocales,
    hrefFor: (alt) => `${BASE_URL}${buildCostOfLivingLandingPath(alt, city)}`,
    indent: '    ',
  });

  // Breadcrumbs
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const hubUrl = `${BASE_URL}${L.breadcrumbHubPath}`;
  const calculatorUrl = `${BASE_URL}${CALCULATOR_URL[locale]}`;

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: L.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: L.breadcrumbHub, item: hubUrl },
      { '@type': 'ListItem', position: 3, name: cityName, item: canonicalUrl },
    ],
  };

  const faqs = buildFaqs(locale, city);
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  };

  const articleLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: h1,
    description: guardArticleJsonLdDescription(description),
    image: `${BASE_URL}/og-image.png`,
    inLanguage: locale,
    url: canonicalUrl,
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
      logo: imageObjectLd({
        url: `${BASE_URL}/icons/icon-512x512.png`,
        width: 512,
        height: 512,
      }),
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
  };

  // Place JSON-LD — city = AdministrativeArea (TI rollup) or City. The
  // landing describes a place and its cost data; it is not a branch of a
  // local business. Do not emit LocalBusiness or fabricate a street address
  // for the editorial site. The page-scoped ID keeps each city entity
  // distinct when crawlers compare the generated pages.
  const placeLd = buildCostOfLivingPlaceSchema({ locale, city, canonicalUrl });

  // ── Long-form prose sections (existing rent / basket / comparison /
  //    frontaliere / sources blocks). We need the FSO rent median number
  //    for the stat tile + dense lede — pull it out before assembling the body.
  const sections = buildCitySections(locale, city);
  const sectionsHtml = sections
    .map(
      (s) => `
        <section class="s-9uoIN2">
          <h2 class="col-h2">${esc(s.title)}</h2>
          ${s.html}
        </section>`,
    )
    .join('');

  // Extract the FSO 2.5-room median CHF/month from the structured copy
  // helper — we re-derive it here from the same source data so the value
  // on the stat tile is always in sync with the value rendered inside the
  // rent table below the fold.
  const rentMedianChf = extractRentMedian(city);
  // ISTAT 2.5-room rent for the paired province — used to compute the
  // headline "−XX% vs Como" delta on the dense lede.
  const pairedRentEur = extractPairedRentEur(city);
  // CHF→EUR approx. parity for the delta computation. Using a simple 0.95
  // CHF/EUR rate (mirrors the existing comparisonHtml block).
  const pairedDeltaPct = Math.max(
    1,
    Math.round((1 - pairedRentEur / (rentMedianChf * 0.95)) * 100),
  );

  // ── Template B header block ────────────────────────────────────────────
  const denseLede = L.denseLedeTemplate({
    city: cityName,
    rentMedianChf,
    pairedProvince,
    pairedDeltaPct,
    liveJobs: snapshot.liveCount,
  });

  const view: CityCopyView = {
    statTileSalaryLabel: L.statTileSalaryLabel,
    statTileRentLabel: L.statTileRentLabel,
    statTileLiveJobsLabel: L.statTileLiveJobsLabel,
    statSalaryFmt: L.statSalaryFmt,
    statRentFmt: L.statRentFmt,
    statLiveJobsFmt: L.statLiveJobsFmt,
    primaryCtaLabel: L.primaryCtaLabel(cityName),
    featuredJobsTitle: L.featuredJobsTitle(cityName),
    featuredJobsCtaAll: L.featuredJobsCtaAll(cityName, snapshot.liveCount),
    featuredJobsEmpty: L.featuredJobsEmpty(cityName),
    featuredElsewhereTitle: L.featuredElsewhereTitle,
    employerGridTitle: L.employerGridTitle(cityName),
    approfondisciHeading: L.approfondisciHeading,
    jobPostedLabel: L.jobPostedLabel,
    jobSalaryFmt: L.jobSalaryFmt,
  };

  const statTilesHtml = `<div class="seo-fade-in">${renderStatGrid([
    {
      label: view.statTileSalaryLabel,
      value: view.statSalaryFmt(snapshot.medianSalaryChf),
      tone: pickStatTileTone('salary', snapshot.medianSalaryChf ?? 0),
    },
    {
      label: view.statTileRentLabel,
      value: view.statRentFmt(rentMedianChf),
      // Rent is "the cost" — semantic warning tone (yellow), not green.
      tone: 'warning',
    },
    {
      label: view.statTileLiveJobsLabel,
      value: view.statLiveJobsFmt(snapshot.liveCount),
      tone: pickStatTileTone('openings', snapshot.liveCount),
    },
  ])}</div>`;

  const primaryCtaHtml = `<div class="s-KZc0LQ"><a href="${esc(calculatorUrl)}" class="s-cta">${esc(view.primaryCtaLabel)} →</a></div>`;
  const featuredHtml = renderFeaturedJobs(city, locale, snapshot, view);
  const employerGridHtml = renderEmployerGrid(snapshot, view, locale, city, opts.profileSlugs);
  const dividerHtml = renderApprofondisciDivider(view.approfondisciHeading);

  // Extract FAQ <details> + table cell styling to a single <style> block +
  // ~5 classes. Each table cell + header had `style="..."` (~110-170 B
  // inline) and there are ~25-35 such elements per page across the rent +
  // basket + comparison tables in costOfLivingLandingsCopy.ts. After PR
  // #338 added the DE/FR/EN locale variants, this floored text-html ratio
  // at ~7.98-8.58% on cost-of-living city pages (just under the Semrush
  // 10 % gate, baseline allowed 25 spa-locale offenders, observed 30).
  //
  // Resolution: define the shared style block ONCE at the top of <main>
  // (so the rules apply to BOTH tables in sectionsHtml AND the FAQ block
  // that follows), and replace `class="s-thd"` with
  // `class="t-h"` in costOfLivingLandingsCopy.ts. Saves ~3-5 KB per page
  // on top of the FAQ extraction already in place. Classes (.cf/.cs/.ca
  // for FAQ; .t-h/.t-c for tables) intentionally short to minimise
  // per-usage overhead.
  const sharedStyleBlock = `<style>.cf{margin:0 0 10px;${CARD_STYLE};border-radius:12px}.cs{font-weight:700;cursor:pointer;color:var(--color-heading);line-height:1.45}.ca{margin:10px 0 0;color:var(--color-body);line-height:1.65}.t-h{${TABLE_HEAD_STYLE}}.t-c{${TABLE_CELL_STYLE}}.col-h2{${H2_STYLE}}.col-lede{${LEDE_STYLE}}.col-eyebrow{${HERO_EYEBROW_STYLE}}</style>`;
  const faqHtml = faqs
    .map(
      (f) => `<details class="cf"><summary class="cs">${esc(f.question)}</summary><p class="ca">${esc(f.answer)}</p></details>`,
    )
    .join('');

  // Keep the city landing family mutually discoverable. The audit already
  // sees the hub and the generic calculator links, but each city leaf still
  // had only three incoming links. Sibling links add direct, topical paths
  // without putting the whole family into the global navigation.
  const siblingRelated = COL_CITY_IDS
    .filter((sibling) => sibling !== city)
    .map((sibling) => {
      const siblingName = COL_CITY_DISPLAY[sibling][locale];
      const label = locale === 'en'
        ? `Cost of living in ${siblingName}`
        : locale === 'de'
          ? `Lebenshaltungskosten ${siblingName}`
          : locale === 'fr'
            ? `Coût de la vie ${siblingName}`
            : `Costo della vita ${siblingName}`;
      return {
        href: buildCostOfLivingLandingPath(locale, sibling),
        label,
      };
    });
  const relatedLinks = [...L.related, ...siblingRelated];
  const relatedHtml = relatedLinks
    .map(
      (r) =>
        `<li class="s-Pkexk_"><a href="${esc(r.href)}" style="${LINK_ACCENT_STYLE}">${esc(r.label)}</a></li>`,
    )
    .join('');

  const body = `
    ${sharedStyleBlock}
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">${esc(L.breadcrumbHome)}</a>
      <span> / </span>
      <a href="${esc(hubUrl)}" class="s-bcl">${esc(L.breadcrumbHub)}</a>
      <span> / </span>
      <span>${esc(cityName)}</span>
    </nav>
    ${city in HERO_BADGES
      ? renderLandingHero(city, locale, {
          openings: snapshot.liveCount,
          // Salary provenance is explained alongside the sample statistic below.
          city: cityName,
        }, h1, denseLede)
      : `<header class="s-YcUNX5">
      <p class="col-eyebrow">${esc(L.eyebrow(cityName))}</p>
      <h1 style="${H1_STYLE}">${esc(h1)}</h1>
      <p class="col-lede">${esc(denseLede)}</p>
    </header>`}
    <p class="text-sm font-medium text-accent mt-1">${esc(formatPageGenerationDate(dateStamp, locale))}</p>
    ${statTilesHtml}
    ${reportedSalaryNote(locale, snapshot.reportedSalary)}
    ${primaryCtaHtml}
    ${featuredHtml}
    ${employerGridHtml}
    ${dividerHtml}
    ${sectionsHtml}
    <section class="s-9uoIN2">
      <h2 class="col-h2">${esc(L.faqTitle)}</h2>
      ${faqHtml}
    </section>
    <section class="s-9uoIN2">
      <h2 class="col-h2">${esc(L.relatedLabel)}</h2>
      <ul class="s-1HBTZ4">${relatedHtml}</ul>
    </section>
    <section class="s-p1QaOi">
      <a href="${esc(calculatorUrl)}" class="s-cta">${esc(L.ctaSimulator)}</a>
      <a href="${esc(hubUrl)}" class="s-card" style="text-decoration:none;font-weight:700;border-radius:12px">${esc(L.ctaCompare)}</a>
    </section>`;

  const wordCount = countHtmlBodyWords(body);
  // `buildSeoPageHtml` supplies the page's single outer `<main>`. Keep the
  // static landing content on a neutral wrapper so the SEO shell does not
  // emit nested main landmarks (a11y/landmark-regions).
  const bodyHtml = `<div class="s-xzWvwM">${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}</div>`;

  const html = buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: alternates,
    jsonLdScripts: [
      JSON.stringify(breadcrumbLd),
      JSON.stringify(articleLd),
      JSON.stringify(faqLd),
      JSON.stringify(placeLd),
    ],
    bodyHtml,
    distDir,
    hubChrome: {
      hubKey: 'confronti',
      activeSubTab: 'cost-of-living',
    },
  });

  return { urlPath, html, wordCount };
}

// ── Rent-data helpers ────────────────────────────────────────────────────────
//
// The plugin reads FSO + ISTAT JSON once at module load (mirroring the copy
// module). We re-derive the city's 2.5-room rent + the paired province's
// 2.5-room rent so the stat tile + dense lede share a single source of truth
// with the rent / comparison tables rendered below the fold.

interface FsoCityRow {
  readonly city: string;
  readonly canton: string;
  readonly rooms_2_5: { readonly median_chf_month: number };
}
interface IstatProvinceRow {
  readonly province: string;
  readonly region: string;
  readonly rent_eur_month: { readonly rooms_2: number };
}

let _fsoRows: readonly FsoCityRow[] | null = null;
let _istatRows: readonly IstatProvinceRow[] | null = null;

function loadFsoRows(): readonly FsoCityRow[] {
  if (_fsoRows) return _fsoRows;
  // build-plugins/ lives at <root>/build-plugins/; the JSON is at <root>/data/seo/.
  const dataPath = np.resolve(__dirname_col_plugin, '..', 'data', 'seo', 'fso-rental-medians.json');
  try {
    const raw = fs.readFileSync(dataPath, 'utf-8');
    const parsed = JSON.parse(raw) as { cities: readonly FsoCityRow[] };
    _fsoRows = parsed.cities;
  } catch {
    _fsoRows = [];
  }
  return _fsoRows;
}

function loadIstatRows(): readonly IstatProvinceRow[] {
  if (_istatRows) return _istatRows;
  const dataPath = np.resolve(__dirname_col_plugin, '..', 'data', 'seo', 'istat-cost-basket.json');
  try {
    const raw = fs.readFileSync(dataPath, 'utf-8');
    const parsed = JSON.parse(raw) as { provinces: readonly IstatProvinceRow[] };
    _istatRows = parsed.provinces;
  } catch {
    _istatRows = [];
  }
  return _istatRows;
}

function extractRentMedian(city: ColCityId): number {
  const target = city === 'ticino' ? 'Ticino' : city.charAt(0).toUpperCase() + city.slice(1);
  const row = loadFsoRows().find((c) => c.city === target);
  if (!row) {
    // Defensive default — the upstream JSON ships with all 6 cities so this
    // branch should never fire in practice. Returning 1 keeps the tile + delta
    // computation finite if the data file is missing in a hypothetical drift.
    return 1;
  }
  return row.rooms_2_5.median_chf_month;
}

const CITY_TO_PROVINCE: Record<ColCityId, string | 'rollup'> = {
  lugano: 'Como',
  mendrisio: 'Como',
  chiasso: 'Como',
  bellinzona: 'Lecco',
  locarno: 'Varese',
  ticino: 'rollup',
};

function extractPairedRentEur(city: ColCityId): number {
  const rows = loadIstatRows();
  const target = CITY_TO_PROVINCE[city];
  if (target === 'rollup') {
    if (rows.length === 0) return 1;
    const sum = rows.reduce((s, r) => s + r.rent_eur_month.rooms_2, 0);
    return Math.round(sum / rows.length);
  }
  const row = rows.find((p) => p.province === target);
  return row ? row.rent_eur_month.rooms_2 : 1;
}

// ── Sitemap ───────────────────────────────────────────────────────

function buildSitemapXml(
  entries: ReadonlyArray<{ readonly canonical: string; readonly alternates: readonly string[] }>,
  today: string,
): string {
  const urls = entries
    .map(({ canonical, alternates }) => {
      const alts = alternates
        .map((a) => {
          const [lang, ...rest] = a.split('|');
          return `    <xhtml:link rel="alternate" hreflang="${lang}" href="${rest.join('|')}" />`;
        })
        .join('\n');
      return `  <url>\n    <loc>${BASE_URL}${canonical}</loc>\n${alts}\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes('sitemap-cost-of-living.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-cost-of-living.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-cost-of-living\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[cost-of-living] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ──────────────────────────────────────────────────

export function costOfLivingLandingsPlugin(rootDir: string): Plugin {
  return {
    name: 'cost-of-living-landings',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_COST_OF_LIVING === '1') {
        console.log(
          '\x1b[33m[cost-of-living]\x1b[0m Skipped (SKIP_COST_OF_LIVING=1)',
        );
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      const dateStamp = new Date().toISOString().slice(0, 10);

      // Aggregate live city jobs ONCE per build (module-level cached).
      const snapshots = aggregateAllCities(rootDir);
      const profileSlugs = loadKnownEmployerProfileSlugs(rootDir);

      const collector = new WriteCollector({
        distDir,
        pluginName: 'costOfLivingLandingsPlugin',
      });
      const sitemapEntries: Array<{
        readonly canonical: string;
        readonly alternates: readonly string[];
      }> = [];

      let pagesWritten = 0;
      let thinSkipped = 0;

      for (const city of COL_CITY_IDS) {
        // ── Pass 1: which locales clear the indexability floor for this city? ─
        // The floor is per-locale AND per-city, so it can drop DE while keeping
        // IT on the same city. Settling the set BEFORE any page is rendered for
        // real is what makes it impossible to advertise a landing that never
        // gets written (#5114 class). `wordCount` is derived from the body
        // alone, so this pass is unaffected by the empty hreflang block it
        // renders with.
        const eligibleLocales = new Set<string>(
          COL_LOCALES.filter(
            (alt) =>
              renderPage({
                locale: alt,
                city,
                dateStamp,
                distDir,
                snapshot: snapshots[city],
                profileSlugs,
              }).wordCount >= MIN_INDEXABLE_WORDS,
          ),
        );

        // Sitemap alternates track the same set: an ineligible locale has no
        // page, so advertising it would point the crawler at a 404.
        const altLinks = COL_LOCALES.filter((alt) => eligibleLocales.has(alt)).map(
          (alt) => `${alt}|${BASE_URL}${buildCostOfLivingLandingPath(alt, city)}`,
        );
        if (eligibleLocales.has('it')) {
          altLinks.push(`x-default|${BASE_URL}${buildCostOfLivingLandingPath('it', city)}`);
        }

        let itWasWritten = false;

        // ── Pass 2: render for real, with the settled alternate set ─────────
        for (const locale of COL_LOCALES) {
          const rendered = renderPage({
            locale,
            city,
            dateStamp,
            distDir,
            snapshot: snapshots[city],
            profileSlugs,
            eligibleLocales,
          });

          if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
            thinSkipped++;
            console.warn(
              `\x1b[33m[cost-of-living]\x1b[0m ${locale}/${city} below MIN_INDEXABLE_WORDS (${rendered.wordCount}) — skipping`,
            );
            continue;
          }

          const indexPath = np.join(distDir, rendered.urlPath, 'index.html');
          const flatPath = np.join(distDir, rendered.urlPath.replace(/\/+$/, '') + '.html');
          collector.add(indexPath, rendered.html);
          collector.add(flatPath, rendered.html);

          // Every locale gets its own reciprocal <loc> entry (all 4 carry the
          // same altLinks set) — an IT-only push here would leave en/de/fr
          // as one-sided alternates, stripped by sanitizeSitemapHreflangReciprocity.
          // Non-IT pushes require the IT anchor itself to have been written
          // this run (COL_LOCALES starts with 'it', so itWasWritten is
          // settled before en/de/fr) — an unconditional push would leave a
          // dangling IT alternate when the IT render is itself thin-skipped.
          if (locale === 'it') {
            itWasWritten = true;
            sitemapEntries.push({ canonical: rendered.urlPath, alternates: altLinks });
          } else if (itWasWritten) {
            sitemapEntries.push({ canonical: rendered.urlPath, alternates: altLinks });
          }

          pagesWritten++;
        }
      }

      if (sitemapEntries.length > 0) {
        try {
          const xml = buildSitemapXml(sitemapEntries, dateStamp);
          fs.mkdirSync(distDir, { recursive: true });
          const sitemapPath = np.join(distDir, 'sitemap-cost-of-living.xml');
          fs.writeFileSync(sitemapPath, xml, 'utf-8');
        } catch (err) {
          console.warn('\x1b[33m[cost-of-living]\x1b[0m sitemap write failed:', err);
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();
      console.log(
        `\x1b[36m[cost-of-living]\x1b[0m Generated ${pagesWritten} pages (${thinSkipped} skipped as thin) — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Always-run: patch sitemap.xml index lastmod regardless of cache state,
      // since sitemap.xml is regenerated each build by sitemapAliasPlugin.
      if (fs.existsSync(np.join(distDir, 'sitemap-cost-of-living.xml'))) {
        try {
          patchSitemapIndex(distDir, dateStamp);
        } catch (err) {
          console.warn('\x1b[33m[cost-of-living]\x1b[0m sitemap-index patch failed:', err);
        }
      }
    },
  };
}

export {
  renderCostOfLivingFeaturedJobsForTest,
  renderCostOfLivingEmployerGridForTest,
} from './costOfLivingLandingsTestExports';

/** @internal Exported only so schema tests can inspect the generated JSON-LD. */
export function renderCostOfLivingPageForTest(
  opts: Parameters<typeof renderPage>[0],
): ReturnType<typeof renderPage> {
  return renderPage(opts);
}
