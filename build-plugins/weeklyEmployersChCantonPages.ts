/**
 * Per-canton "Aziende che assumono" pages for F5 (CH-wide expansion — T2.5).
 *
 * Phase 1 added the data scaffolding (loadChCantonMunicipalities,
 * resolveJobCanton, buildCantonJobsIndex, listEligibleChCantons) but
 * DEFERRED actual per-canton page emission. This module fills the gap.
 *
 * What it does
 * ────────────
 *   - Iterates each locale's active-detail route-owned canton bucket; each
 *     emitted locale is gated by {@link MIN_JOBS_FOR_CANTON_PAGE} (TI excluded).
 *   - For each (canton, locale) pair emits ONE page at:
 *       /${localePrefix}/${jobBoardSlug}-${cantonSlug}/aziende-che-assumono/
 *     where `jobBoardSlug` is the locale-aware "find-jobs" prefix and
 *     `cantonSlug` is sourced from data/canton-url-slugs.json.
 *   - Lists locale-specific top employers (by active job count) in that canton.
 *   - Below-floor locale routes receive same-path `noindex,follow` bridges;
 *     eligible locale pages use their own active count for `index,follow`.
 *
 * Backward-compat: legacy TI emission path is untouched. This helper runs
 * AFTER the existing flow in closeBundle.
 */

import { cantonPlacePhrase, frenchCantonNoun, frenchTheCanton } from '../services/cantonList';
import np from 'node:path';
import fs from 'node:fs';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import { WriteCollector } from './batchWrite';
import {
  H1_STYLE,
  H2_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
} from './shared/seoContentTokens';
import {
  buildCantonJobsIndex,
  type ActiveWeeklyCountableJob,
  type ChCantonJobsIndex,
  type WeeklyCountableJob,
} from './weeklyEmployersPlugin';
import { renderCantonSeoProse, buildCantonSeoProseFaqItems, type CantonSeoLocale } from './shared/cantonSeoProse';
import { renderEmployerCtaBlock } from './shared/employerCtaBlock';
import { inlineScriptJson } from './shared/inlineJsonScript';
import {
  MIN_JOBS_FOR_CANTON_PAGE,
  WEEKLY_EMPLOYERS_SECTION,
  type SwissCantonCode,
  type WeeklyEmployersLocale,
} from './weeklyEmployersData';
import { PROFESSION_CANTON_KEYS } from './professionCantonData';
import { renderSalaryStatsBridge } from './shared/salaryStatsBridge';
import { buildCanonicalJobBoardHref } from './shared/cantonJobBoardPrefix';

import {
  type ChCantonEmployersLocale as Locale,
  CH_CANTON_EMPLOYERS_LOCALES as LOCALES,
  CH_CANTON_EMPLOYERS_LOCALE_PREFIX as LOCALE_PREFIX,
  buildCantonEmployersPath,
} from './weeklyEmployersChCantonPathsData';
// Re-exported for existing consumers (tests) that import path builders from
// this plugin file rather than the new browser-safe paths module directly.
export { buildCantonEmployersPath };

const OG_LOCALE: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const COPY: Record<
  Locale,
  {
    eyebrow: string;
    titlePrefix: string;
    descriptionPrefix: string;
    h1: (cantonName: string) => string;
    lede: (cantonName: string, employers: number, jobs: number) => string;
    activeEmployersLabel: string;
    activeJobsLabel: string;
    employersHeading: string;
    employerColumn: string;
    countColumn: string;
    ctaLabel: string;
    breadcrumbHome: string;
    breadcrumbSwitzerland: string;
    breadcrumbSection: string;
    methodologyHeading: string;
    methodologyP1: (cantonName: string, employers: number, jobs: number) => string;
    methodologyP2: string;
  }
> = {
  it: {
    eyebrow: 'Aziende che assumono',
    titlePrefix: 'Aziende che assumono',
    descriptionPrefix: 'Aziende attive nel canton',
    h1: (canton) => `Aziende che assumono nel Canton ${canton} questa settimana`,
    lede: (canton, employers, jobs) =>
      `${employers} aziende stanno cercando personale nel canton ${canton} con ${jobs} offerte attive. L’elenco si aggiorna ogni giorno.`,
    activeEmployersLabel: 'Aziende attive',
    activeJobsLabel: 'Offerte attive',
    employersHeading: 'Top aziende per numero di offerte',
    employerColumn: 'Azienda',
    countColumn: 'Offerte',
    ctaLabel: 'Vedi tutte le offerte cantonali',
    breadcrumbHome: 'Home',
    breadcrumbSwitzerland: 'Svizzera',
    breadcrumbSection: 'Aziende che assumono',
    methodologyHeading: 'Note di lettura',
    methodologyP1: (canton, employers, jobs) =>
      `La pagina elenca le ${employers} aziende che pubblicano almeno un\'offerta attiva nel canton ${canton}, per un totale di ${jobs} posizioni aperte. Leggiamo gli annunci sui siti dei datori di lavoro, sui loro portali di candidatura e, per alcuni cantoni, su Job-Room. L’elenco si aggiorna ogni giorno, ma non è un censimento di tutti i posti liberi.`,
    methodologyP2:
      'Le aziende sono ordinate per numero di posizioni aperte. Per la lista completa delle offerte cantonali, segui il link alla pagina di ricerca; per i dettagli storici settimana per settimana, consulta gli archivi della pagina principale "aziende che assumono".',
  },
  en: {
    eyebrow: 'Companies hiring',
    titlePrefix: 'Companies hiring',
    descriptionPrefix: 'Active employers in canton',
    h1: (canton) => `Companies hiring in ${canton} this week`,
    lede: (canton, employers, jobs) =>
      `${employers} companies are recruiting in canton ${canton} with ${jobs} active openings, updated every day.`,
    activeEmployersLabel: 'Active employers',
    activeJobsLabel: 'Active openings',
    employersHeading: 'Top employers by openings',
    employerColumn: 'Employer',
    countColumn: 'Openings',
    ctaLabel: 'See all cantonal openings',
    breadcrumbHome: 'Home',
    breadcrumbSwitzerland: 'Switzerland',
    breadcrumbSection: 'Companies hiring',
    methodologyHeading: 'How to read this page',
    methodologyP1: (canton, employers, jobs) =>
      `This page lists the ${employers} companies with at least one active opening in canton ${canton}, totalling ${jobs} positions. We read the listings on employers’ websites, on their application portals and, for some cantons, on Job-Room. The list is updated every day, but it is not a census of every vacancy.`,
    methodologyP2:
      'Companies are ordered by number of active openings. For the full cantonal openings list, follow the link to the search page; for week-by-week archives, see the main "companies hiring" landing.',
  },
  de: {
    eyebrow: 'Unternehmen, die einstellen',
    titlePrefix: 'Unternehmen, die einstellen',
    descriptionPrefix: 'Aktive Arbeitgeber im Kanton',
    h1: (canton) => `Unternehmen, die diese Woche im Kanton ${canton} einstellen`,
    lede: (canton, employers, jobs) =>
      `${employers} Unternehmen rekrutieren im Kanton ${canton} mit ${jobs} aktiven Stellen, täglich aktualisiert.`,
    activeEmployersLabel: 'Aktive Arbeitgeber',
    activeJobsLabel: 'Aktive Stellen',
    employersHeading: 'Top-Arbeitgeber nach Stellenzahl',
    employerColumn: 'Arbeitgeber',
    countColumn: 'Stellen',
    ctaLabel: 'Alle kantonalen Stellen ansehen',
    breadcrumbHome: 'Startseite',
    breadcrumbSwitzerland: 'Schweiz',
    breadcrumbSection: 'Unternehmen, die einstellen',
    methodologyHeading: 'Lesehinweise',
    methodologyP1: (canton, employers, jobs) =>
      `Diese Seite listet die ${employers} Unternehmen, die mindestens eine aktive Stelle im Kanton ${canton} ausschreiben — insgesamt ${jobs} Positionen. Wir lesen die Inserate auf den Websites der Arbeitgeber, auf ihren Bewerbungsportalen und für einige Kantone auf Job-Room. Die Liste wird täglich aktualisiert, ist aber keine vollständige Erhebung aller offenen Stellen.`,
    methodologyP2:
      'Unternehmen sind nach Anzahl aktiver Stellen sortiert. Für die vollständige kantonale Stellenliste folgen Sie dem Link zur Suchseite; für wöchentliche Archive siehe die Hauptseite "Unternehmen, die einstellen".',
  },
  fr: {
    eyebrow: 'Entreprises qui recrutent',
    titlePrefix: 'Entreprises qui recrutent',
    descriptionPrefix: 'Employeurs actifs dans le canton',
    h1: (canton) => `Entreprises qui recrutent cette semaine – ${canton}`,
    lede: (canton, employers, jobs) =>
      `${employers} entreprises recrutent ${cantonPlacePhrase(canton, 'fr')} avec ${jobs} offres actives, mises à jour chaque jour.`,
    activeEmployersLabel: 'Employeurs actifs',
    activeJobsLabel: 'Offres actives',
    employersHeading: 'Principaux employeurs par offres',
    employerColumn: 'Employeur',
    countColumn: 'Offres',
    ctaLabel: 'Voir toutes les offres cantonales',
    breadcrumbHome: 'Accueil',
    breadcrumbSwitzerland: 'Suisse',
    breadcrumbSection: 'Entreprises qui recrutent',
    methodologyHeading: 'Notes de lecture',
    methodologyP1: (canton, employers, jobs) =>
      `Cette page recense les ${employers} entreprises ayant au moins une offre active ${cantonPlacePhrase(canton, 'fr')}, pour un total de ${jobs} postes ouverts. Nous lisons les annonces sur les sites des employeurs, sur leurs portails de candidature et, pour certains cantons, sur Job-Room. La liste est mise à jour chaque jour, mais ce n’est pas un recensement de tous les postes vacants.`,
    methodologyP2:
      'Les entreprises sont triées par nombre d\'offres actives. Pour la liste complète des offres cantonales, suivez le lien vers la page de recherche ; pour les archives semaine par semaine, consultez la page principale "entreprises qui recrutent".',
  },
};

// Localised canton display names: shared single source of truth
// (build-plugins/shared/cantonDisplay.ts) — CLAUDE.md rule #6.
import { CANTON_DISPLAY } from './shared/cantonDisplay';

interface CantonSlugFile {
  cantons: Record<string, Record<Locale, string>>;
  cantonGroups?: Record<string, { members: readonly string[] }>;
  aggregate: Record<Locale, string>;
}

let cantonSlugFileCache: CantonSlugFile | null = null;
let memberToGroupCache: ReadonlyMap<string, string> | null = null;

function loadCantonSlugFile(rootDir: string): CantonSlugFile | null {
  if (cantonSlugFileCache) return cantonSlugFileCache;
  try {
    const raw = fs.readFileSync(np.resolve(rootDir, 'data/canton-url-slugs.json'), 'utf-8');
    const parsed = JSON.parse(raw) as CantonSlugFile;
    if (!parsed?.cantons || !parsed?.aggregate) return null;
    cantonSlugFileCache = parsed;
    const map = new Map<string, string>();
    for (const [groupKey, def] of Object.entries(parsed.cantonGroups ?? {})) {
      for (const m of def?.members ?? []) {
        map.set(String(m).toUpperCase(), groupKey);
      }
    }
    memberToGroupCache = map;
    return parsed;
  } catch (err) {
    console.warn('[weekly-employers] canton-url-slugs.json missing — CH-wide canton pages disabled', err);
    return null;
  }
}

/**
 * Half-canton merge: collapse 'AI'/'AR' onto 'APPENZELLO', 'BL'/'BS' onto
 * 'BASILEA'. Every other canton code (and the aggregate sentinel) round-trips
 * unchanged. Requires {@link loadCantonSlugFile} to have been called first.
 */
function resolveCantonGroup(cantonCode: string): string {
  const code = String(cantonCode || '').toUpperCase().trim();
  if (!code) return code;
  return memberToGroupCache?.get(code) ?? code;
}

/** Reset the canton-slug file cache (test-only). */
export function clearChCantonPagesCache(): void {
  cantonSlugFileCache = null;
  memberToGroupCache = null;
}

function getCantonUrlSlugLocal(file: CantonSlugFile, code: string, locale: Locale): string | null {
  const entry = file.cantons[code];
  if (!entry) return null;
  return entry[locale] ?? entry.it ?? null;
}

function getCantonDisplayName(code: string, locale: Locale): string {
  return CANTON_DISPLAY[code]?.[locale] ?? CANTON_DISPLAY[code]?.it ?? code;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface RankedEmployer {
  employer: string;
  count: number;
}

/** Top employers (display name + active count) for a canton bucket. */
function rankEmployers(
  byEmployer: ReadonlyMap<string, readonly WeeklyCountableJob[]>,
  limit = 15,
): RankedEmployer[] {
  const out: RankedEmployer[] = [];
  for (const [, jobs] of byEmployer.entries()) {
    if (jobs.length === 0) continue;
    const display = String(jobs[0]?.company || '').trim();
    if (!display) continue;
    out.push({ employer: display, count: jobs.length });
  }
  out.sort((a, b) => (b.count - a.count) || a.employer.localeCompare(b.employer));
  return out.slice(0, limit);
}

interface RenderInputs {
  locale: Locale;
  cantonCode: string;
  cantonName: string;
  cantonSlug: string;
  canonicalPath: string;
  totalEmployers: number;
  totalJobs: number;
  topEmployers: RankedEmployer[];
  searchHref: string;
  /** Absolute path per locale for the same canton (self-ref + 4 locales + x-default). */
  hreflangPaths: HreflangPaths;
  distDir?: string;
}

function renderEmployersPage(inp: RenderInputs): string {
  const c = COPY[inp.locale];
  const cantonName = inp.cantonName;
  const homeHref = inp.locale === 'it' ? '/' : `${LOCALE_PREFIX[inp.locale]}/`;

  const breadcrumb = `<nav aria-label="breadcrumb" class="s-bcr">
    <a href="${homeHref}" class="s-bcl">${esc(c.breadcrumbHome)}</a>
    <span> / </span>
    <span>${esc(c.breadcrumbSwitzerland)}</span>
    <span> / </span>
    <span>${esc(cantonName)}</span>
    <span> / </span>
    <span aria-current="page">${esc(c.breadcrumbSection)}</span>
  </nav>`;

  const headerBlock = `<header>
    <p style="${HERO_EYEBROW_STYLE}">${esc(c.eyebrow)}</p>
    <h1 style="${H1_STYLE}">${esc(c.h1(cantonName))}</h1>
    <p style="${LEDE_STYLE}">${esc(c.lede(cantonName, inp.totalEmployers, inp.totalJobs))}</p>
  </header>`;

  const tilesBlock = `<section class="s-s0ShLV" aria-label="${esc(c.eyebrow)}">
    <div class="s-tacc">
      <span class="s-tlbl">${esc(c.activeEmployersLabel)}</span>
      <span class="s-tval">${inp.totalEmployers}</span>
    </div>
    <div class="s-tok">
      <span class="s-tlbl">${esc(c.activeJobsLabel)}</span>
      <span class="s-tval">${inp.totalJobs}</span>
    </div>
    <div class="s-tbase">
      <span class="s-tlbl">${esc(c.employersHeading)}</span>
      <span class="s-tval">${inp.topEmployers.length}</span>
    </div>
  </section>`;

  const ctaBlock = `<p class="s-O3JTly"><a href="${esc(inp.searchHref)}" class="s-cta">${esc(c.ctaLabel)} →</a></p>`;

  const employerRows = inp.topEmployers
    .map(
      (emp) =>
        `<tr><td class="s-2xx_KF">${esc(emp.employer)}</td><td class="s-fa9sxU">${emp.count}</td></tr>`,
    )
    .join('\n');
  const employerTable = inp.topEmployers.length
    ? `<section><h2 style="${H2_STYLE}">${esc(c.employersHeading)}</h2>
        <div class="s-card"><table class="s-CuZHSN">
          <thead><tr><th class="s-Gu4ahz">${esc(c.employerColumn)}</th><th class="s-R7ZZFv">${esc(c.countColumn)}</th></tr></thead>
          <tbody>${employerRows}</tbody>
        </table></div></section>`
    : '';

  const methodologyBlock = `<section class="s-sC82IX">
    <h2 style="${H2_STYLE}">${esc(c.methodologyHeading)}</h2>
    <p>${esc(c.methodologyP1(cantonName, inp.totalEmployers, inp.totalJobs))}</p>
    <p>${esc(c.methodologyP2)}</p>
  </section>`;

  // ── audit:text-html-ratio gate (Semrush) ──────────────────────────
  // The canton companies-hiring hub was emitting ~9.9 KB with ~700 bytes
  // text (~7-9 % ratio). Append the canton-aware prose helper for the
  // companies-hub slot (intro + methodology + permit context + FAQ +
  // cross-links). Placed BELOW the table per CLAUDE.md mobile-first
  // rules so the data stays above the fold on small viewports.
  const proseOpts = {
    locale: inp.locale as CantonSeoLocale,
    cantonDisplay: cantonName,
    slot: 'companies-hub' as const,
    entityName: null,
    countHint: inp.totalEmployers,
    ctaHref: inp.searchHref,
    ctaLabel: c.ctaLabel,
  };
  const proseHtml = renderCantonSeoProse(proseOpts);

  const main = `<main class="s-wtIcSy">
    ${breadcrumb}
    ${headerBlock}
    ${tilesBlock}
    ${ctaBlock}
    ${employerTable}
    ${methodologyBlock}
    <p class="s-Zti1kS"><a href="${esc(inp.searchHref)}" style="${LINK_ACCENT_STYLE}">${esc(c.ctaLabel)} →</a></p>
    ${renderEmployerCtaBlock(inp.locale, 'weekly_employers_canton')}
    ${proseHtml}
  </main>`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: c.breadcrumbHome, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 2, name: c.breadcrumbSwitzerland, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 3, name: cantonName, item: `${BASE_URL}${inp.canonicalPath}` },
      { '@type': 'ListItem', position: 4, name: c.breadcrumbSection, item: `${BASE_URL}${inp.canonicalPath}` },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: inp.locale,
    mainEntity: buildCantonSeoProseFaqItems(proseOpts),
  });

  const title = `${c.titlePrefix} ${cantonName}`;
  // French needs the preposition of the canton: «dans le canton de Vaud».
  const descriptionHead = inp.locale === 'fr'
    ? `Employeurs actifs ${cantonPlacePhrase(cantonName, 'fr')}`
    : `${c.descriptionPrefix} ${cantonName}`;
  const description = `${descriptionHead}: ${inp.totalEmployers} ${c.activeEmployersLabel.toLowerCase()}, ${inp.totalJobs} ${c.activeJobsLabel.toLowerCase()}.`;

  // Phase 6 (Cathedral, P2.S1): flip to `index,follow` once the (canton,
  // week) bucket meets the MIN_JOBS_FOR_CANTON_PAGE gate. Below-threshold
  // buckets stay `noindex,follow` so thin pages don't dilute authority.
  const robotsValue = inp.totalJobs >= MIN_JOBS_FOR_CANTON_PAGE
    ? 'index,follow'
    : 'noindex,follow';

  return buildSeoPageHtml({
    locale: inp.locale,
    title,
    description,
    canonicalUrl: `${BASE_URL}${inp.canonicalPath}`,
    hreflangHtml: renderHreflangTags(inp.hreflangPaths),
    bodyHtml: main,
    jsonLdScripts: [breadcrumbLd, faqLd],
    ogLocale: OG_LOCALE[inp.locale],
    robots: robotsValue,
    distDir: inp.distDir,
  });
}

export interface ChCantonEmployersEmitOptions {
  rootDir: string;
  distDir: string;
  jobs: readonly WeeklyCountableJob[];
  routeOwners: ReadonlyMap<string, ActiveWeeklyCountableJob | null>;
}

export interface ChCantonEmployersEmitResult {
  pagesWritten: number;
  // `code` may be either a real BFS canton code (TI/ZH/...) or a virtual
  // URL group key ('APPENZELLO' | 'BASILEA') after the half-canton merge.
  cantonsEmitted: Array<{ code: SwissCantonCode | string; locale: Locale; jobsCount: number; employersCount: number }>;
  cantonsSkipped: Array<{ code: SwissCantonCode | string; locale: Locale; jobsCount: number }>;
  pagesSkippedForWordCount: number;
  /** Below-floor cantons bridged to the salary-stats hub instead of left to 404. */
  bridgesWritten: number;
}

interface BridgeCopy {
  title: (canton: string) => string;
  body: (canton: string) => string;
  cta: (canton: string) => string;
}

const BRIDGE_COPY: Record<Locale, BridgeCopy> = {
  it: {
    title: (c) => `Aziende che assumono — Canton ${c}`,
    body: (c) => `Al momento non ci sono abbastanza aziende attive nel Canton ${c} da mostrare una pagina dedicata. Consulta stipendi e mercato del lavoro nel Canton ${c}.`,
    cta: (c) => `Vai ai dati del Canton ${c}`,
  },
  en: {
    title: (c) => `Companies hiring — Canton ${c}`,
    body: (c) => `There aren't enough active companies in Canton ${c} right now for a dedicated page. See salary and job-market data for Canton ${c}.`,
    cta: (c) => `Go to Canton ${c} data`,
  },
  de: {
    title: (c) => `Firmen, die einstellen — Kanton ${c}`,
    body: (c) => `Im Kanton ${c} gibt es derzeit nicht genug aktive Firmen für eine eigene Seite. Lohn- und Arbeitsmarktdaten für den Kanton ${c} ansehen.`,
    cta: (c) => `Zu den Daten für Kanton ${c}`,
  },
  fr: {
    title: (c) => `Entreprises qui recrutent — canton ${c}`,
    body: (c) => `Il n'y a pas assez d'entreprises actives dans ${frenchTheCanton(c)} pour une page dédiée actuellement. Consultez les données salariales et du marché du travail du ${frenchCantonNoun(c)}.`,
    cta: (c) => `Voir les données du ${frenchCantonNoun(c)}`,
  },
};

/**
 * Below-floor bridge: a canton that doesn't meet MERGE_THRESHOLD this build
 * gets a noindex,follow canonical bridge instead of a hard 404. Job counts
 * fluctuate build to build, and this exact path may have been indexed on a
 * prior build when the canton did meet the floor (same orphaned-static-page
 * class fixed for profession-canton landings — professionCantonLandings.ts).
 */
function renderBelowFloorBridge(locale: Locale, cantonCode: string): string {
  const cantonName = getCantonDisplayName(cantonCode, locale);
  const copy = BRIDGE_COPY[locale];
  return renderSalaryStatsBridge(locale, cantonCode, {
    title: copy.title(cantonName),
    description: copy.body(cantonName),
    ctaLabel: copy.cta(cantonName),
  });
}

/**
 * Emit per-canton "companies hiring" pages for every canton that passes the
 * MIN_JOBS_FOR_CANTON_PAGE gate (TI is excluded — it has the legacy
 * regional + per-city pipeline).
 */
export async function emitChCantonEmployersPages(
  opts: ChCantonEmployersEmitOptions,
): Promise<ChCantonEmployersEmitResult> {
  const result: ChCantonEmployersEmitResult = {
    pagesWritten: 0,
    cantonsEmitted: [],
    cantonsSkipped: [],
    pagesSkippedForWordCount: 0,
    bridgesWritten: 0,
  };

  const slugFile = loadCantonSlugFile(opts.rootDir);
  if (!slugFile) return result;

  const index: ChCantonJobsIndex = buildCantonJobsIndex(opts.jobs, opts.routeOwners);

  type MergedBucket = {
    code: string;
    activeJobsCount: number;
    byEmployer: Map<string, readonly WeeklyCountableJob[]>;
  };
  const mergedByLocale = new Map<Locale, Map<string, MergedBucket>>();
  for (const locale of LOCALES) {
    const mergedByCanton = new Map<string, MergedBucket>();
    const localeBuckets = index.byLocale.get(locale);
    for (const [bfsCode, bucket] of localeBuckets?.entries() ?? []) {
      if (bfsCode === 'TI') continue;
      const urlKey = resolveCantonGroup(bfsCode);
      let merged = mergedByCanton.get(urlKey);
      if (!merged) {
        merged = { code: urlKey, activeJobsCount: 0, byEmployer: new Map() };
        mergedByCanton.set(urlKey, merged);
      }
      merged.activeJobsCount += bucket.activeJobsCount;
      for (const [empKey, jobs] of bucket.byEmployer.entries()) {
        const existing = merged.byEmployer.get(empKey);
        if (existing) merged.byEmployer.set(empKey, [...existing, ...jobs]);
        else merged.byEmployer.set(empKey, jobs);
      }
    }
    for (const code of PROFESSION_CANTON_KEYS) {
      if (!mergedByCanton.has(code)) {
        mergedByCanton.set(code, { code, activeJobsCount: 0, byEmployer: new Map() });
      }
    }
    mergedByLocale.set(locale, mergedByCanton);
  }

  const collector = new WriteCollector({
    distDir: opts.distDir,
    pluginName: 'weeklyEmployersChCantonPages',
  });

  const cantonCodes = [...(mergedByLocale.get('it')?.keys() ?? [])];
  for (const cantonCode of cantonCodes) {
    const itSlug = getCantonUrlSlugLocal(slugFile, cantonCode, 'it');
    const hreflangPaths: HreflangPaths | null = itSlug
      ? (() => {
          const itPath = buildCantonEmployersPath('it', itSlug);
          const paths = { it: itPath, en: itPath, de: itPath, fr: itPath };
          for (const loc of LOCALES) {
            const slug = getCantonUrlSlugLocal(slugFile, cantonCode, loc);
            if (slug) paths[loc] = buildCantonEmployersPath(loc, slug);
          }
          return paths;
        })()
      : null;
    if (!hreflangPaths) continue;

    for (const locale of LOCALES) {
      const bucket = mergedByLocale.get(locale)?.get(cantonCode);
      const cantonSlug = getCantonUrlSlugLocal(slugFile, cantonCode, locale);
      if (!bucket || !cantonSlug) continue;
      const canonicalPath = buildCantonEmployersPath(locale, cantonSlug);
      const outDir = np.join(opts.distDir, canonicalPath.replace(/^\/+/, ''));
      if (bucket.activeJobsCount < MIN_JOBS_FOR_CANTON_PAGE) {
        result.cantonsSkipped.push({ code: cantonCode, locale, jobsCount: bucket.activeJobsCount });
        collector.add(np.join(outDir, 'index.html'), renderBelowFloorBridge(locale, cantonCode));
        result.bridgesWritten++;
        continue;
      }

      const employerCount = bucket.byEmployer.size;
      result.cantonsEmitted.push({
        code: cantonCode,
        locale,
        jobsCount: bucket.activeJobsCount,
        employersCount: employerCount,
      });
      const cantonName = getCantonDisplayName(cantonCode, locale);
      const topEmployers = rankEmployers(bucket.byEmployer, 15);
      const searchHref = buildCanonicalJobBoardHref(locale, cantonCode);
      const html = renderEmployersPage({
        locale,
        cantonCode,
        cantonName,
        cantonSlug,
        canonicalPath,
        totalEmployers: employerCount,
        totalJobs: bucket.activeJobsCount,
        topEmployers,
        searchHref,
        hreflangPaths,
        distDir: opts.distDir,
      });

      if (countHtmlBodyWords(html) < MIN_INDEXABLE_WORDS) {
        result.pagesSkippedForWordCount++;
        collector.add(np.join(outDir, 'index.html'), renderBelowFloorBridge(locale, cantonCode));
        result.bridgesWritten++;
        continue;
      }
      collector.add(np.join(outDir, 'index.html'), html);
      result.pagesWritten++;
    }
  }

  await collector.flush();
  return result;
}
