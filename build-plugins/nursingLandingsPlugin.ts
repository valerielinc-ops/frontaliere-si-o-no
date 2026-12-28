/**
 * Nursing / healthcare evergreen SEO landings — Vite build plugin (P2).
 *
 * Emits 12 static HTML pages (3 IT canonicals × 4 locales):
 *
 *   IT canonical                             EN / DE / FR variants
 *   /lavoro-infermieri-svizzera/             /en/nursing-jobs-switzerland/ …
 *   /lavoro-oss-svizzera/                    /en/healthcare-assistant-jobs-switzerland/ …
 *   /lavoro-sanitario-ticino/                /en/healthcare-jobs-ticino/ …
 *
 * 2026-05 redesign (template B, mobile-first per CLAUDE.md regola #17):
 * the live signal — open positions, median salary, freshness, featured
 * jobs and employer grid — sits above the fold; the long-form hand-written
 * prose lives below an "Approfondisci" divider where it preserves the
 * text-to-HTML ratio gate without pushing the meaty content off the first
 * mobile viewport.
 *
 * Body order:
 *   1. breadcrumb
 *   2. <header>: eyebrow + H1 + dense lede (≤120 char, 1 line)
 *   3. 3 stat tiles (open positions · median salary · fresh in 30 days)
 *   4. primary CTA → salary calculator
 *   5. featured live jobs (top 3) + "see all" link
 *   6. compact journey links (secondary navigation after the primary task)
 *   7. employer grid (top 6 employers)
 *   8. ─── "Approfondisci" divider ───
 *   9. lede paragraph + hand-written H2 sections + FAQ + related
 *  10. final CTA row (sector hub + simulator)
 *
 * Live signal comes from `nursingJobsAggregate` (build-time read of
 * data/jobs.json). The hand-written editorial copy lives in
 * `nursingLandingsCopy.ts` and is untouched by the template B redesign.
 *
 * JSON-LD emitted: BreadcrumbList + FAQPage + Article + ItemList.
 *
 * Routing: paths are registered as `staticOverlay` routes in
 * `services/router.ts` so the SPA doesn't replace the SEO content with a
 * NotFoundSuggestions UI on hydrate.
 *
 * Sitemap: writes `dist/sitemap-nursing.xml` and patches `sitemap.xml`
 * index. `sitemapAliasPlugin` auto-discovers the file.
 *
 * Gate: SKIP_NURSING=1 fast-exits the plugin for local builds only. CI
 * (`npm run build:ci`) always exercises it — exit 0 required.
 */

import { reportedSalaryNote } from './shared/reportedSalaryNote';
import { reportedSalarySummary } from './shared/realSalaryMedian';
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { NURSING_FACILITIES_ANCHOR } from './shared/nursingFacilityLinks';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { formatPageGenerationDate } from './shared/pageGenerationDate';
import { WriteCollector } from './batchWrite';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import {
  LINK_ACCENT_STYLE,
  HERO_EYEBROW_STYLE,
  H1_STYLE,
  LEDE_STYLE,
  SMALL_HEADING_STYLE,
  renderStatGrid,
  pickStatTileTone,
} from './shared/seoContentTokens';
import {
  NURSING_LOCALES,
  NURSING_LANDING_IDS,
  buildNursingLandingPath,
  type NursingLocale,
  type NursingLandingId,
} from './nursingLandingsData';
import {
  buildNursingLandingCopy,
  type NursingLandingComposedCopy,
} from './nursingLandingsCopy';
import { employerProfileHref, loadKnownEmployerProfileSlugs } from './shared/employerLinks';
import { buildSectorHubPath, type SectorHubKey } from './jobSectorLanding';
import {
  aggregateNursingJobs,
  buildFeaturedJobUrl,
  buildJobBoardUrl,
  type NursingFeaturedJob,
  type NursingJobsSnapshot,
} from './nursingJobsAggregate';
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
import { inlineScriptJson } from './shared/inlineJsonScript';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';
import { resolveNursingLandingsFlushed } from './shared/buildSignals';
import {
  buildProfessionJourneyAlertHref,
  buildProfessionJourneyNetHref,
  PROFESSION_JOURNEY_ANCHORS,
  renderProfessionJourney,
} from './shared/professionJourney';

// CTA target sector for each landing id — null means "fall back to the
// unfiltered job-board hub" (used by `healthcare-ticino`, whose CTA copy
// explicitly says "all openings"). The other two landings target a
// concrete sector so the final-row CTA lands on a filtered list.
const CTA_SECTOR: Record<NursingLandingId, SectorHubKey | null> = {
  nurses: 'infermieri',
  oss: 'case-anziani',
  'healthcare-ticino': null,
};

// Salary-calculator URL per locale — the primary CTA's killer-hook target.
const CALCULATOR_URL: Record<NursingLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

const NURSING_ALERT_QUERY: Record<NursingLandingId, Record<NursingLocale, string>> = {
  nurses: { it: 'infermiere', en: 'nurse', de: 'Pflegefachfrau', fr: 'infirmier' },
  oss: { it: 'OSS', en: 'healthcare assistant', de: 'Pflegehelfer', fr: 'aide-soignant' },
  // Not "sanitario": to the alert matcher that is the plumber.
  'healthcare-ticino': { it: 'sanità', en: 'healthcare', de: 'Gesundheit', fr: 'santé' },
};

const NURSING_ROLE_LABEL: Record<NursingLandingId, Record<NursingLocale, string>> = {
  nurses: { it: 'infermieri', en: 'nurses', de: 'Pflegefachpersonen', fr: 'infirmiers' },
  oss: { it: 'OSS', en: 'healthcare assistants', de: 'Pflegeassistenz', fr: 'aides-soignants' },
  'healthcare-ticino': { it: 'sanità in Ticino', en: 'Ticino healthcare jobs', de: 'Gesundheitsjobs im Tessin', fr: 'emplois de santé au Tessin' },
};

/** Requirement-bearing section positions are stable in each curated copy. */
const NURSING_REQUIREMENTS_SECTION_INDEX: Record<NursingLandingId, Record<NursingLocale, number>> = {
  nurses: { it: 3, en: 3, de: 3, fr: 3 },
  oss: { it: 3, en: 5, de: 5, fr: 5 },
  'healthcare-ticino': { it: 5, en: 5, de: 5, fr: 5 },
};

// ── Helpers ──────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const OG_LOCALE: Record<NursingLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

/**
 * Related internal links per locale. IT canonicals are verified against
 * `services/router.ts`.
 */
const RELATED_LINKS: Record<NursingLocale, Array<{ href: string; label: string }>> = {
  it: [
    { href: buildSectorHubPath('it', 'infermieri'), label: 'Offerte infermieri in Ticino' },
    { href: buildSectorHubPath('it', 'case-anziani'), label: 'Lavoro nelle case anziani' },
    { href: '/concorsi-pubblici-lugano/', label: 'Concorsi pubblici OSC e EOC aperti' },
    { href: '/contratti-lavoro-frontalieri/', label: 'Contratti lavoro frontalieri: CCL e accordo fiscale' },
    { href: '/calcola-stipendio/', label: 'Calcolatore stipendio frontaliero' },
    { href: '/statistiche/confronta-stipendi/', label: 'Confronto stipendi Italia vs Svizzera' },
    { href: '/cerca-lavoro-ticino/', label: 'Tutte le offerte lavoro in Ticino' },
  ],
  en: [
    { href: buildSectorHubPath('en', 'infermieri'), label: 'Nursing jobs in Ticino' },
    { href: buildSectorHubPath('en', 'case-anziani'), label: 'Elderly-care jobs' },
    { href: '/en/public-sector-jobs-lugano/', label: 'Open public-sector jobs (OSC, EOC)' },
    { href: '/en/cross-border-work-contracts/', label: 'Cross-border employment contracts' },
    { href: '/en/calculate-salary/', label: 'Cross-border salary calculator' },
    { href: '/en/statistics/compare-salaries/', label: 'Italy vs Switzerland salary comparison' },
    { href: '/en/find-jobs-ticino/', label: 'All Ticino job openings' },
  ],
  de: [
    { href: buildSectorHubPath('de', 'infermieri'), label: 'Pflegestellen im Tessin' },
    { href: buildSectorHubPath('de', 'case-anziani'), label: 'Altenpflegestellen' },
    { href: '/de/oeffentliche-stellen-lugano/', label: 'Offene öffentliche Stellen (OSC, EOC)' },
    { href: '/de/grenzgaenger-arbeitsvertraege/', label: 'Grenzgänger-Arbeitsverträge' },
    { href: '/de/gehalt-berechnen/', label: 'Grenzgänger-Gehaltsrechner' },
    { href: '/de/statistiken/gehaelter-vergleichen/', label: 'Lohnvergleich Italien vs Schweiz' },
    { href: '/de/jobs-im-tessin/', label: 'Alle Tessin-Stellenangebote' },
  ],
  fr: [
    { href: buildSectorHubPath('fr', 'infermieri'), label: 'Emplois infirmiers au Tessin' },
    { href: buildSectorHubPath('fr', 'case-anziani'), label: 'Emplois en EMS' },
    { href: '/fr/concours-publics-lugano/', label: 'Concours publics ouverts (OSC, EOC)' },
    { href: '/fr/contrats-travail-frontaliers/', label: 'Contrats de travail frontaliers' },
    { href: '/fr/calculer-salaire/', label: 'Calculateur salaire frontalier' },
    { href: '/fr/statistiques/comparer-salaires/', label: 'Comparaison salaires Italie vs Suisse' },
    { href: '/fr/trouver-emploi-tessin/', label: 'Toutes les offres Tessin' },
  ],
};

// ── Rendering ─────────────────────────────────────────────────────

interface RenderResult {
  urlPath: string;
  html: string;
  wordCount: number;
}

function renderSection(title: string, paragraphs: string[], id?: string): string {
  const ps = paragraphs
    .map(
      (p) =>
        `<p class="s-Poj6T0">${esc(p)}</p>`,
    )
    .join('');
  return `<section${id ? ` id="${esc(id)}"` : ''} class="s-KZc0LQ"><h2 class="s-BEjFo9">${esc(title)}</h2>${ps}</section>`;
}

function renderFaqBlock(faqs: NursingLandingComposedCopy['faqs']): string {
  return faqs
    .map(
      (f) => `
      <details class="s-RTovxW">
        <summary class="s-ZAbW3N">${esc(f.question)}</summary>
        <p class="s-XXXebZ">${esc(f.answer)}</p>
      </details>`,
    )
    .join('');
}

function renderRelatedLinks(locale: NursingLocale, label: string): string {
  const items = RELATED_LINKS[locale]
    .map(
      (l) =>
        `<li class="s-Pkexk_"><a href="${esc(l.href)}" style="${LINK_ACCENT_STYLE}">${esc(l.label)}</a></li>`,
    )
    .join('');
  return `<section class="s-KZc0LQ"><h2 class="s-zlWKhs">${esc(label)}</h2><ul class="s-Bidr8Y">${items}</ul></section>`;
}

function renderApprofondisciDivider(label: string): string {
  return `<div class="s-7V0OIo" role="separator" aria-label="${esc(label)}">
    <span class="s-EIg6N7" aria-hidden="true"></span>
    <span style="${SMALL_HEADING_STYLE};margin:0">${esc(label)}</span>
    <span class="s-EIg6N7" aria-hidden="true"></span>
  </div>`;
}

// ── Featured-jobs + employer-grid renderers (template B) ─────────────────────

// Exact employer aliases from the TI inventory and the institutions’ own
// directories (Swiss Medical Network, Moncucco, Hildebrand, EOC and Lugano).
const HEALTHCARE_EMPLOYERS = {
  private: ['swiss medical network', 'clinica sant’anna', "clinica sant'anna", 'clinica ars medica',
    'clinica luganese moncucco', 'gruppo ospedaliero moncucco', 'clinica santa chiara',
    'clinica hildebrand', 'clinica hildebrand centro di riabilitazione brissago', 'hirslanden'],
  public: ['eoc – ente ospedaliero cantonale', 'ente ospedaliero cantonale (eoc)', 'ente ospedaliero cantonale', 'eoc'],
  elderly: ['lugano istituti sociali', 'lis – lugano istituti sociali', 'lugano istituti sociali (lis)'],
};

type HealthcareGroup = keyof typeof HEALTHCARE_EMPLOYERS | 'other';

const HEALTHCARE_GROUPS: Record<HealthcareGroup, {
  labels: Record<NursingLocale, string>;
  employer: { name: string; href: string };
}> = {
  private: {
    labels: { it: 'Cliniche private', en: 'Private clinics', de: 'Privatkliniken', fr: 'Cliniques privées' },
    employer: { name: 'Swiss Medical Network', href: 'https://www.swissmedical.net/' },
  },
  public: {
    labels: { it: 'Ospedali pubblici (EOC)', en: 'Public hospitals (EOC)', de: 'Öffentliche Spitäler (EOC)', fr: 'Hôpitaux publics (EOC)' },
    employer: { name: 'EOC', href: 'https://www.eoc.ch/' },
  },
  elderly: {
    labels: { it: 'Case per anziani', en: 'Nursing homes', de: 'Pflegeheime', fr: 'Établissements médico-sociaux' },
    employer: { name: 'Lugano Istituti Sociali', href: 'https://www.lugano-lis.ch/' },
  },
  other: {
    labels: { it: 'Cure a domicilio e altri', en: 'Home care and other employers', de: 'Ambulante Pflege und weitere Arbeitgeber', fr: 'Soins à domicile et autres employeurs' },
    employer: { name: 'SCuDo', href: 'https://www.scudo.ch/' },
  },
};

function healthcareEmployerGroup(company: string): HealthcareGroup {
  const name = company.trim().toLowerCase();
  if (HEALTHCARE_EMPLOYERS.private.includes(name)) return 'private';
  if (HEALTHCARE_EMPLOYERS.public.includes(name)) return 'public';
  if (HEALTHCARE_EMPLOYERS.elderly.includes(name)) return 'elderly';
  return 'other';
}

function renderFeaturedJobs(
  id: NursingLandingId,
  locale: NursingLocale,
  snapshot: NursingJobsSnapshot,
  copy: NursingLandingComposedCopy,
): string {
  const toCard = (j: NursingJobsSnapshot['featured'][number]) => ({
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
  const emptyHtml = `<p class="s-card" style="color:var(--color-subtle);font-size:14px;margin:0">${esc(pickEmptyState(id, locale))}</p>`;
  const isHealthcare = id === 'healthcare-ticino';
  const ctaSector = CTA_SECTOR[id];
  const ctaHref = ctaSector ? buildSectorHubPath(locale, ctaSector) : buildJobBoardUrl(locale);
  const ctaLabel = snapshot.featured.length > 0 && snapshot.liveCount > 0
    ? pickCtaAllJobs(id, locale, snapshot.liveCount)
    : (copy.featuredJobsCtaAllLabel ?? 'Vedi tutti gli annunci →');
  const ctaLinks = isHealthcare
    ? RELATED_LINKS[locale].filter(({ href }) =>
      href === buildSectorHubPath(locale, 'infermieri') || href === buildSectorHubPath(locale, 'case-anziani'))
    : snapshot.featured.length > 0 ? [{ href: ctaHref, label: ctaLabel }] : [];
  let listHtml: string;
  if (isHealthcare) {
    const groups: Record<HealthcareGroup, ReturnType<typeof toCard>[]> = { private: [], public: [], elderly: [], other: [] };
    for (const job of snapshot.jobs ?? snapshot.featured) {
      groups[healthcareEmployerGroup(job.company)].push(toCard(job));
    }
    const order: HealthcareGroup[] = groups.private.length >= 3
      ? ['private', 'public', 'elderly', 'other']
      : ['public', 'private', 'elderly', 'other'];
    const total = order.reduce((count, key) => count + groups[key].length, 0);
    let positionOffset = 0;
    listHtml = order.map((key) => {
      const { labels, employer } = HEALTHCARE_GROUPS[key];
      const fallback = `<p><a href="${esc(employer.href)}" style="${LINK_ACCENT_STYLE}">${esc(employer.name)}</a></p>`;
      const cards = renderJobCardListHtml(groups[key], {
        locale, emptyStateHtml: fallback, positionOffset,
        hasFollowingItems: positionOffset + groups[key].length < total,
      });
      positionOffset += groups[key].length;
      return `<section><h3>${esc(labels[locale])}</h3>${cards}</section>`;
    }).join('');
  } else {
    listHtml = renderJobCardListHtml(snapshot.featured.map(toCard), { locale, emptyStateHtml: emptyHtml });
  }
  return `<section id="${PROFESSION_JOURNEY_ANCHORS.offers}" class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(copy.shell.featuredJobsTitle)}</h2>
    ${listHtml}
    ${ctaLinks.map(({ href, label }) => `<div><a href="${esc(href)}" style="${LINK_ACCENT_STYLE};font-weight:700;font-size:15px;display:inline-flex;align-items:center;min-height:44px;padding:8px 0;margin-top:14px">${esc(label)}</a></div>`).join('')}
  </section>`;
}

function renderEmployerGrid(
  snapshot: NursingJobsSnapshot,
  copy: NursingLandingComposedCopy,
  locale: NursingLocale,
  id: NursingLandingId,
  profileSlugs?: ReadonlySet<string>,
): string {
  const sector = CTA_SECTOR[id];
  const sectorHref = sector ? buildSectorHubPath(locale, sector) : buildJobBoardUrl(locale);
  const items = snapshot.topEmployers.map((e) => {
    return {
      employer: { name: e.name, openings: e.count } satisfies EmployerCardEmployer,
      href: employerProfileHref(e.name, locale, profileSlugs) ?? sectorHref,
    };
  });

  const listHtml = renderEmployerCardListHtml(items, {
    locale,
    variant: 'compact',
    emptyStateHtml: `<p class="s-card">${{
      it: 'Le offerte attive non riportano aziende per questa selezione.',
      en: 'Active listings do not report employers for this selection.',
      de: 'Die aktiven Stellenanzeigen nennen für diese Auswahl keine Unternehmen.',
      fr: 'Les offres actives ne mentionnent pas d’employeurs pour cette sélection.',
    }[locale]}</p>`,
  });

  return `<section id="${PROFESSION_JOURNEY_ANCHORS.companies}" class="s-KZc0LQ">
    <h2 class="s-8dKmAe">${esc(copy.shell.employerGridTitle)}</h2>
    ${listHtml}
  </section>`;
}

/** Exported for unit tests — builds minimal copy and delegates to renderEmployerGrid. */
export function renderNursingEmployerGridForTest(
  id: NursingLandingId,
  locale: NursingLocale,
  snapshot: { topEmployers: ReadonlyArray<{ name: string; count: number }> },
): string {
  const copy = buildNursingLandingCopy(locale, id, {
    liveCount: snapshot.topEmployers.length,
    fresh30Count: 0,
    medianSalaryChf: null,
  });
  return renderEmployerGrid(snapshot as NursingJobsSnapshot, copy, locale, id);
}

// ── Page assembly ────────────────────────────────────────────────────────────

function renderPage(opts: {
  locale: NursingLocale;
  id: NursingLandingId;
  dateStamp: string;
  distDir?: string;
  snapshot: NursingJobsSnapshot;
  profileSlugs?: ReadonlySet<string>;
  /**
   * Locales whose page for THIS landing `id` the build will actually write.
   * The `MIN_INDEXABLE_WORDS` floor below is evaluated per locale (and per
   * id), so it can drop DE while keeping IT for the same landing — and an
   * hreflang block built from the full `NURSING_LOCALES` list would then
   * advertise a page nothing wrote (the #5114 `missingTarget` class). Pass 1
   * of the caller's two-pass render leaves this at the empty default: it only
   * reads `wordCount`, which is derived from the body and does not depend on
   * the hreflang block.
   */
  eligibleLocales?: ReadonlySet<string>;
}): RenderResult {
  const { locale, id, dateStamp, distDir, snapshot, eligibleLocales = new Set<string>() } = opts;
  const copy = buildNursingLandingCopy(locale, id, {
    liveCount: snapshot.liveCount,
    fresh30Count: snapshot.fresh30Count,
    medianSalaryChf: snapshot.medianSalaryChf,
  });
  const urlPath = buildNursingLandingPath(locale, id);
  const canonicalUrl = `${BASE_URL}${urlPath}`;

  // Hreflang — all 4 locales + x-default → IT canonical, emitted only when
  // every locale's page for this landing is actually written this build —
  // otherwise nothing, since a partial set only trades audit-hreflang's
  // [missingTarget] for [tooFew] (#5114).
  const alternates = buildLocaleAlternateBlock({
    eligibleLocales,
    hrefFor: (alt) => `${BASE_URL}${buildNursingLandingPath(alt as NursingLocale, id)}`,
    indent: '    ',
  });

  // Breadcrumbs + downstream URLs
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const jobBoardUrl = `${BASE_URL}${buildJobBoardUrl(locale)}`;
  const ctaSector = CTA_SECTOR[id];
  const ctaJobsUrl = ctaSector
    ? `${BASE_URL}${buildSectorHubPath(locale, ctaSector)}`
    : jobBoardUrl;
  const calculatorUrl = `${BASE_URL}${CALCULATOR_URL[locale]}`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: copy.breadcrumbJobs, item: jobBoardUrl },
      { '@type': 'ListItem', position: 3, name: copy.h1, item: canonicalUrl },
    ],
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: copy.faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  });

  const articleLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: copy.h1,
    description: guardArticleJsonLdDescription(copy.description),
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
  });

  // ItemList — top employers from the live aggregate. Empty featured grid =
  // skip the JSON-LD entry (rather than emit an empty list, which Google
  // flags as a structured-data warning).
  const itemListLd =
    snapshot.topEmployers.length > 0
      ? JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: copy.shell.employerGridTitle,
          itemListOrder: 'https://schema.org/ItemListOrderAscending',
          numberOfItems: snapshot.topEmployers.length,
          itemListElement: snapshot.topEmployers.map((e, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            item: { '@type': 'Organization', name: e.name },
          })),
        })
      : null;

  // ── Template B body ──────────────────────────────────────────────────────

  const statTilesHtml = `<div class="seo-fade-in">${renderStatGrid([
    { label: copy.shell.statTileLiveLabel, value: copy.statLiveValue, tone: pickStatTileTone('openings', snapshot.liveCount) },
    { label: copy.shell.statTileSalaryLabel, value: copy.statSalaryValue, tone: pickStatTileTone('salary', snapshot.medianSalaryChf ?? 0) },
    { label: copy.shell.statTileFreshLabel, value: copy.statFreshValue, tone: pickStatTileTone('fresh', snapshot.fresh30Count) },
  ])}</div>`;

  const primaryCtaHtml = `<div class="s-KZc0LQ"><a href="${esc(calculatorUrl)}" class="s-cta">${esc(copy.shell.primaryCtaLabel)} →</a></div>`;

  const featuredHtml = renderFeaturedJobs(id, locale, snapshot, copy);
  const employerGridHtml = renderEmployerGrid(snapshot, copy, locale, id, opts.profileSlugs);
  const dividerHtml = renderApprofondisciDivider(copy.shell.approfondisciHeading);

  const requirementsIndex = NURSING_REQUIREMENTS_SECTION_INDEX[id][locale];
  if (!copy.sections[requirementsIndex]) {
    throw new Error(`Missing profession journey requirements section for ${id}/${locale}.`);
  }
  const sectionsHtml = copy.sections.map((s, index) => renderSection(
    s.title,
    s.paragraphs,
    index === requirementsIndex ? PROFESSION_JOURNEY_ANCHORS.requirements : undefined,
  )).join('');
  const faqHtml = renderFaqBlock(copy.faqs);
  const relatedHtml = renderRelatedLinks(locale, copy.relatedLabel);
  const reportedSalary = snapshot.reportedSalary ?? reportedSalarySummary(snapshot.jobs ?? snapshot.featured);
  const reportedGrossChf = reportedSalary.medianChf;
  const journeyHtml = renderProfessionJourney({
    locale,
    professionKey: id,
    roleLabel: NURSING_ROLE_LABEL[id][locale],
    hrefs: {
      offers: `#${PROFESSION_JOURNEY_ANCHORS.offers}`,
      requirements: `#${PROFESSION_JOURNEY_ANCHORS.requirements}`,
      net: buildProfessionJourneyNetHref(CALCULATOR_URL[locale], reportedGrossChf),
      companies: `#${PROFESSION_JOURNEY_ANCHORS.companies}`,
      alert: buildProfessionJourneyAlertHref(buildJobBoardUrl(locale), NURSING_ALERT_QUERY[id][locale]),
    },
    compactNetScope: true,
    netSalaryPrefilled: typeof reportedGrossChf === 'number' && reportedGrossChf > 0,
  });

  const body = `
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">${esc(copy.breadcrumbHome)}</a>
      <span> / </span>
      <a href="${esc(jobBoardUrl)}" class="s-bcl">${esc(copy.breadcrumbJobs)}</a>
      <span> / </span>
      <span>${esc(copy.h1)}</span>
    </nav>
    ${id in HERO_BADGES
      ? renderLandingHero(id, locale, {
          openings: snapshot.liveCount,
          // Salary provenance is explained alongside the sample statistic below.
        }, copy.h1, copy.denseLede)
      : `<header class="s-YcUNX5">
      <p style="${HERO_EYEBROW_STYLE}">${esc(copy.shell.eyebrow)}</p>
      <h1 style="${H1_STYLE}">${esc(copy.h1)}</h1>
      <p style="${LEDE_STYLE}">${esc(copy.denseLede)}</p>
    </header>`}
    <p class="text-sm font-medium text-accent mt-1">${esc(formatPageGenerationDate(dateStamp, locale))}</p>
    ${statTilesHtml}
    ${reportedSalaryNote(locale, snapshot.reportedSalary)}
    ${primaryCtaHtml}
    ${featuredHtml}
    ${journeyHtml}
    ${employerGridHtml}
    ${dividerHtml}
    ${sectionsHtml}
    ${NURSING_FACILITIES_ANCHOR}
    <section class="s-KZc0LQ">
      <h2 class="s-BEjFo9">${esc(copy.faqTitle)}</h2>
      ${faqHtml}
    </section>
    ${relatedHtml}
    <section class="s-p1QaOi">
      <a href="${esc(ctaJobsUrl)}" class="s-cta">${esc(copy.ctaJobs)}</a>
      <a class="s-bX1C8q" href="${esc(calculatorUrl)}">${esc(copy.ctaSimulator)}</a>
    </section>
    <section class="s-GCEyQg" aria-label="${esc(copy.h1)}">
      <p class="s-y8VKoI">${esc(copy.lede)}</p>
    </section>`;

  const wordCount = countHtmlBodyWords(body);
  // buildSeoPageHtml supplies the single crawler-facing main landmark. Keep
  // the template layout class on a neutral wrapper so nursing landings do
  // not nest a second main inside the shared SEO shell.
  const bodyHtml = `<div class="s-it71Rt">${body}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: body })}</div>`;

  const jsonLdScripts = [breadcrumbLd, faqLd, articleLd];
  if (itemListLd) jsonLdScripts.push(itemListLd);

  const html = buildSeoPageHtml({
    locale,
    title: copy.title,
    description: copy.description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: alternates,
    jsonLdScripts,
    bodyHtml,
    distDir,
  });

  return { urlPath, html, wordCount };
}

// ── Sitemap ───────────────────────────────────────────────────────

function buildSitemapXml(entries: Array<{ canonical: string; alternates: string[] }>, today: string): string {
  const urls = entries
    .map(({ canonical, alternates }) => {
      const alts = alternates.map((a) => `    <xhtml:link rel="alternate" hreflang="${a.split('|')[0]}" href="${a.split('|').slice(1).join('|')}" />`).join('\n');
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
    if (!idx.includes('sitemap-nursing.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-nursing.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-nursing\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[nursing-landings] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ──────────────────────────────────────────────────

export function nursingLandingsPlugin(rootDir: string): Plugin {
  return {
    name: 'nursing-landings',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_NURSING === '1') {
        console.log('\x1b[33m[nursing-landings]\x1b[0m Skipped (SKIP_NURSING=1)');
        // Unblock the downstream links injector — nothing to link against.
        resolveNursingLandingsFlushed();
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) {
        resolveNursingLandingsFlushed();
        return;
      }

      const dateStamp = new Date().toISOString().slice(0, 10);

      // Aggregate live jobs per nursing landing once. Module-level cached.
      const snapshots = aggregateNursingJobs(rootDir);
      const profileSlugs = loadKnownEmployerProfileSlugs(rootDir);

      const collector = new WriteCollector({
        distDir,
        pluginName: 'nursingLandingsPlugin',
      });
      const sitemapEntries: Array<{ canonical: string; alternates: string[] }> = [];

      let pagesWritten = 0;
      let thinSkipped = 0;

      for (const id of NURSING_LANDING_IDS) {
        // ── Pass 1: which locales clear the indexability floor? ────────────
        // The floor is per-locale AND per landing id, so it can drop DE while
        // keeping IT for the same landing. Settling the set BEFORE any page is
        // rendered for real is what makes it impossible to advertise a landing
        // that never gets written (#5114 class). `wordCount` derives from the
        // body alone, so this pass is unaffected by the empty hreflang block
        // it renders with.
        const eligibleLocales = new Set<string>(
          NURSING_LOCALES.filter(
            (locale) =>
              renderPage({ locale, id, dateStamp, distDir, snapshot: snapshots[id], profileSlugs }).wordCount >=
              MIN_INDEXABLE_WORDS,
          ),
        );

        // Sitemap alternates track the same set: an ineligible locale has no
        // page, so advertising it would point the crawler at a 404.
        const alternates = NURSING_LOCALES.filter((alt) => eligibleLocales.has(alt)).map(
          (alt) => `${alt}|${BASE_URL}${buildNursingLandingPath(alt, id)}`,
        );
        if (eligibleLocales.has('it')) {
          alternates.push(`x-default|${BASE_URL}${buildNursingLandingPath('it', id)}`);
        }

        let itWasWritten = false;

        // ── Pass 2: render for real, with the settled alternate set ────────
        for (const locale of NURSING_LOCALES) {
          const rendered = renderPage({
            locale,
            id,
            dateStamp,
            distDir,
            snapshot: snapshots[id],
            profileSlugs,
            eligibleLocales,
          });

          if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
            thinSkipped++;
            console.warn(
              `\x1b[33m[nursing-landings]\x1b[0m ${locale}/${id} below MIN_INDEXABLE_WORDS (${rendered.wordCount}) — skipping`,
            );
            continue;
          }

          const indexPath = np.join(distDir, rendered.urlPath, 'index.html');
          const flatPath = np.join(distDir, rendered.urlPath.replace(/\/+$/, '') + '.html');
          collector.add(indexPath, rendered.html);
          collector.add(flatPath, rendered.html);

          // Every locale gets its own reciprocal <loc> entry (all 4 carry the
          // same alternates set) — an IT-only push here would leave en/de/fr
          // as one-sided alternates, stripped by sanitizeSitemapHreflangReciprocity.
          // Non-IT pushes require the IT anchor itself to have been written
          // this run (NURSING_LOCALES starts with 'it', so itWasWritten is
          // settled before en/de/fr) — an unconditional push would leave a
          // dangling IT alternate when the IT render is itself thin-skipped.
          if (locale === 'it') {
            itWasWritten = true;
            sitemapEntries.push({ canonical: rendered.urlPath, alternates });
          } else if (itWasWritten) {
            sitemapEntries.push({ canonical: rendered.urlPath, alternates });
          }

          pagesWritten++;
        }
      }

      if (sitemapEntries.length > 0) {
        try {
          const xml = buildSitemapXml(sitemapEntries, dateStamp);
          fs.mkdirSync(distDir, { recursive: true });
          const sitemapPath = np.join(distDir, 'sitemap-nursing.xml');
          fs.writeFileSync(sitemapPath, xml, 'utf-8');
        } catch (err) {
          console.warn('\x1b[33m[nursing-landings]\x1b[0m sitemap write failed:', err);
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();
      // Signal downstream link injectors (healthFacilitiesLinksPlugin) that the
      // landing HTML is final on disk. Fires AFTER flush, same contract as the
      // other producers in buildSignals.ts.
      resolveNursingLandingsFlushed();
      console.log(
        `\x1b[36m[nursing-landings]\x1b[0m Generated ${pagesWritten} pages (${thinSkipped} skipped as thin) — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Always-run: patch sitemap.xml index lastmod (regenerated each build).
      if (fs.existsSync(np.join(distDir, 'sitemap-nursing.xml'))) {
        try {
          patchSitemapIndex(distDir, dateStamp);
        } catch (err) {
          console.warn('\x1b[33m[nursing-landings]\x1b[0m sitemap-index patch failed:', err);
        }
      }
    },
  };
}

// Test-only export: allows tests/build-plugins/job-card-canonical-adoption.test.ts
// to verify the migrated renderer emits canonical job-card markers.
export function renderNursingFeaturedJobsForTest(
  id: NursingLandingId,
  locale: NursingLocale,
  snapshot: NursingJobsSnapshot,
): string {
  const copy = buildNursingLandingCopy(locale, id, {
    liveCount: snapshot.liveCount,
    fresh30Count: snapshot.fresh30Count,
    medianSalaryChf: snapshot.medianSalaryChf,
  });
  return renderFeaturedJobs(id, locale, snapshot, copy);
}

/** Test-only export that exercises the full page template used by the build. */
export function renderNursingLandingForJourneyTest(
  id: NursingLandingId,
  locale: NursingLocale,
  snapshot: NursingJobsSnapshot,
): string {
  return renderPage({ id, locale, dateStamp: '2026-10-20', snapshot }).html;
}
