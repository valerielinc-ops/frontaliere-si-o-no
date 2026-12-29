/**
 * Vite build plugin that emits static HTML for the recency-filtered
 * job hubs (last-3-days + since-yesterday) in all 4 locales. Also writes
 * a dedicated sitemap-recency.xml and patches it into the master
 * sitemap.xml index.
 *
 * Kept as a standalone plugin so the much larger jobsSeoPagesPlugin.ts
 * (shared with other SEO landings) stays untouched — lower merge-conflict
 * risk when parallel agents are shipping neighbouring SEO work.
 */

// Import statici, NON `await import()` dentro closeBundle (#5001): closeBundle e'
// un hook Rollup async/parallelo, quindi quell'await sospende il plugin e un
// altro plugin `enforce:'post'` puo' girare per intero prima che questo
// riprenda. E' gia' costato due bug silenziosi (pdfWhitepapersPlugin,
// staticPagesPlugin): le hero card venivano drenate prima di essere registrate.
import fs from 'node:fs';
import { readJsonFile } from '../scripts/lib/read-large-json.mjs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { clampMetaDescription, finalizeJobBoardTitle } from './shared/titleSuffix';
import { railGutters } from './shared/railGutters';
import { classifyStaffingEmployer, loadStaffingRegistry } from '../scripts/lib/prospector/seco-staffing-classifier.mjs';
import { renderCompactJobRows, renderJobRowLanguageLinks } from './shared/compactJobRows';
import { DatasetReadError, jobsFromParsedDataset } from './shared/readJobsDatasetStrict';
import {
  BASE_URL,
  FAVICON_LINKS,
  GTAG_SNIPPET,
  META_PIXEL_BASE_CODE,
  THIRD_PARTY_DOCUMENT_GUARD_SNIPPET,
  ADSENSE_SNIPPET,
  CDN_PRECONNECT_HINT,
  robotsMetaEnhancedForContent,
} from './constants';
import { asyncCssHeadBlock, rootShell } from './htmlTemplate';
import { localeHomeUrl } from './shared/breadcrumbHome';
import { jobBoardHeadTags } from './jobBoardGpt';
import {
  buildJobDetailHref,
  JOB_RECENCY_LANDING_SLUGS,
  RECENCY_HUB_MAX_LINKED_JOBS,
  type JobRecencyVariant,
  type RecencyCompactJobLink,
  buildJobRecencyLandingModel,
} from './jobRecencyLanding';
import {
  getActiveJobSitemapLocs,
  getJobSitemapAllowlist,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
} from './shared/buildSignals';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import type { JobLandingLocale } from './jobEditorialLanding';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { renderLatestPostingKicker } from './shared/latestPostingDate';
import {
  H1_STYLE,
  LEDE_STYLE,
  BODY_STYLE,
  H2_STYLE,
  LINK_ACCENT_STYLE,
  HERO_EYEBROW_STYLE,
} from './shared/seoContentTokens';
import {
  renderJobCardListHtml,
  type JobCardJob,
  type JobCardListItem,
} from './shared/jobCardHtml';
import { renderRecencyHubProse } from './shared/jobListingProse';
import { renderJobBoardCommuterContext } from './shared/jobBoardCommuterContext';
import { windowDaysForVariant } from './jobRecencyLanding';
import { resolveJobCanton, SECTION_LEGACY_TI } from './shared/cantonSection';
import {
  isActiveJobDetailLocaleRouteOwner,
  selectActiveJobDetailInventoryWithRouteOwners,
} from './shared/activeJobDetailInventory.mjs';
import { localizedActiveJobSlug } from './shared/activeJobPageSelection';
import { stableJobId } from './shared/stableJobId.mjs';
import {
  freshLinksPercent,
  inFreshLinksGroup,
  isFreshLinksHoldout,
} from './shared/freshLinksExperiment.mjs';
import { recencyHubPath } from './shared/recencyHubLink';
import { isListingInventoryJob, type ListingInventoryJob } from '../services/jobBoardInventory';
import { getSafeDistPageTargets } from './shared/distPathSafety';
import {
  claim,
  declareSharedPath,
  getClaimingPlugin,
  getLatestClaimVersion,
  hashContent,
    isJobAliasRedirectPath,
  isRetainedJobBridgeOutputPath,
} from './sharedWriteRegistry';

const LOCALES: ReadonlyArray<JobLandingLocale> = ['it', 'en', 'de', 'fr'];

const SECTION_BY_LOCALE: Record<JobLandingLocale, string> = SECTION_LEGACY_TI;

type RecencyCorpusJob = Record<string, unknown> & ListingInventoryJob;

function isRecencyCorpusJob(job: Record<string, unknown>): job is RecencyCorpusJob {
  return isListingInventoryJob(job);
}

function resolveRecencyJobCanton(job: ListingInventoryJob): string {
  return resolveJobCanton({
    canton: typeof job.canton === 'string' ? job.canton : undefined,
    location: typeof job.location === 'string' ? job.location : undefined,
  });
}

const LOCALE_PREFIX: Record<JobLandingLocale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

const RECENCY_LANGUAGE_NAMES: Record<JobLandingLocale, string> = {
  it: 'Italiano',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
};

const RECENCY_LANGUAGE_NAV_LABEL: Record<JobLandingLocale, string> = {
  it: 'Altre lingue',
  en: 'Other languages',
  de: 'Weitere Sprachen',
  fr: 'Autres langues',
};

const LOCALE_OG: Record<JobLandingLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const SECTION_NAME: Record<JobLandingLocale, string> = {
  it: 'Cerca lavoro in Ticino',
  en: 'Find jobs in Ticino',
  de: 'Jobs im Tessin',
  fr: 'Trouver un emploi au Tessin',
};

function esc(s: unknown): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function withSlash(s: string): string {
  return s.endsWith('/') ? s : `${s}/`;
}

function recencyLocalePath(locale: JobLandingLocale, variant: JobRecencyVariant): string {
  if (variant === 'last-3-days') return recencyHubPath(locale);
  return withSlash(
    `${LOCALE_PREFIX[locale]}/${SECTION_BY_LOCALE[locale]}/${JOB_RECENCY_LANDING_SLUGS[variant][locale]}`
      .replace(/\/+/g, '/'),
  );
}

function renderRecencyLocaleLinks(locale: JobLandingLocale, variant: JobRecencyVariant): string {
  const links = LOCALES.filter((otherLocale) => otherLocale !== locale).map((otherLocale) => {
    const href = recencyLocalePath(otherLocale, variant);
    return `<a data-recency-locale-link href="${esc(href)}" hreflang="${otherLocale}" style="${LINK_ACCENT_STYLE};display:inline-flex;align-items:center;min-height:44px;padding:0 8px">${esc(RECENCY_LANGUAGE_NAMES[otherLocale])}</a>`;
  }).join('');
  return `<nav data-recency-locale-links aria-label="${esc(RECENCY_LANGUAGE_NAV_LABEL[locale])}" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px">${links}</nav>`;
}

const VARIANTS: ReadonlyArray<JobRecencyVariant> = ['last-3-days', 'since-yesterday'];

/** Rich cards at the top of a hub; the rest of the window is the compact list. */
const RECENCY_HUB_CARD_LIMIT = 30;

/** Upper bound of fresh-language anchors emitted by one recency page. */
const MAX_FRESH_LANGUAGE_LINKS = 6000;

/** Heading of the link-only list that follows the cards. */
const ALL_JOBS_HEADING: Record<JobRecencyVariant, Record<JobLandingLocale, string>> = {
  'last-3-days': {
    it: 'Tutti gli annunci degli ultimi 3 giorni',
    en: 'All openings from the last 3 days',
    de: 'Alle Stellen der letzten 3 Tage',
    fr: 'Toutes les offres des 3 derniers jours',
  },
  'since-yesterday': {
    it: 'Tutti gli annunci da ieri',
    en: 'All openings since yesterday',
    de: 'Alle Stellen seit gestern',
    fr: 'Toutes les offres depuis hier',
  },
};

/**
 * Heading and note of the separate list of postings the site first met in the
 * last 72 hours. Deliberately "added to the site", not "published": `firstSeenAt`
 * is our crawler's first sight, not the employer's publication date.
 */
const ADDED_JOBS_COPY: Record<JobLandingLocale, { heading: string; note: string }> = {
  it: {
    heading: 'Aggiunti di recente sul sito',
    note: 'Annunci entrati nel nostro archivio nelle ultime 72 ore che non compaiono nell’elenco qui sopra. Conta il momento in cui li abbiamo trovati, non la data di pubblicazione.',
  },
  en: {
    heading: 'Recently added to the site',
    note: 'Openings that entered our archive in the last 72 hours and are not in the list above. What counts is when we found them, not when they were published.',
  },
  de: {
    heading: 'Kürzlich zur Website hinzugefügt',
    note: 'Stellen, die in den letzten 72 Stunden in unser Archiv aufgenommen wurden und nicht in der Liste oben stehen. Maßgeblich ist, wann wir sie gefunden haben, nicht das Veröffentlichungsdatum.',
  },
  fr: {
    heading: 'Récemment ajoutées sur le site',
    note: 'Offres entrées dans nos archives ces 72 dernières heures et absentes de la liste ci-dessus. Ce qui compte, c’est le moment où nous les avons trouvées, pas leur date de publication.',
  },
};

/** The same 72-hour list, for workplaces outside Ticino. */
const ADDED_OTHER_CANTONS_COPY: Record<JobLandingLocale, { heading: string; note: string }> = {
  it: {
    heading: 'Aggiunti di recente in altri cantoni',
    note: 'Annunci con luogo di lavoro fuori dal Ticino, trovati nelle ultime 72 ore.',
  },
  en: {
    heading: 'Recently added in other cantons',
    note: 'Openings located outside Ticino that we found in the last 72 hours.',
  },
  de: {
    heading: 'Kürzlich in anderen Kantonen hinzugefügt',
    note: 'Stellen mit Arbeitsort ausserhalb des Tessins, die wir in den letzten 72 Stunden gefunden haben.',
  },
  fr: {
    heading: 'Récemment ajoutées dans d’autres cantons',
    note: 'Offres situées hors du Tessin, trouvées ces 72 dernières heures.',
  },
};

/** Heading and note of the separate list of window jobs located outside Ticino. */
const OTHER_CANTONS_COPY: Record<JobLandingLocale, { heading: string; note: string }> = {
  it: {
    heading: 'Annunci recenti in altri cantoni',
    note: 'Offerte con luogo di lavoro fuori dal Ticino, pubblicate nello stesso periodo. Non sono comprese nel conteggio qui sopra.',
  },
  en: {
    heading: 'Recent openings in other cantons',
    note: 'Openings located outside Ticino, published in the same period. They are not included in the count above.',
  },
  de: {
    heading: 'Aktuelle Stellen in anderen Kantonen',
    note: 'Stellen mit Arbeitsort ausserhalb des Tessins, im selben Zeitraum veröffentlicht. Sie sind in der Zahl oben nicht enthalten.',
  },
  fr: {
    heading: 'Offres récentes dans d’autres cantons',
    note: 'Offres situées hors du Tessin, publiées pendant la même période. Elles ne sont pas comprises dans le nombre ci-dessus.',
  },
};

/**
 * Link-only list of the window jobs that did not fit the rich cards. Hrefs are
 * site-relative (the page is on the canonical origin): a window can hold
 * thousands of rows and the origin would be a third of every anchor. Each row
 * is one tap target tall enough for a thumb (min-height 44px).
 */
export function renderRecencyCompactListHtml(
  rows: ReadonlyArray<RecencyCompactJobLink>,
  heading: string,
  baseUrl: string = BASE_URL,
  options: { marker?: string; note?: string } = {},
): string {
  if (rows.length === 0) return '';
  const marker = options.marker ?? 'data-recency-all-jobs';
  const noteHtml = options.note
    ? `<p style="margin:0 0 8px;font-size:14px;color:var(--color-subtle)">${esc(options.note)}</p>`
    : '';
  return `<section class="s-m_ILbB" ${marker}>
    <h2 style="${H2_STYLE}">${esc(heading)}</h2>
    ${noteHtml}${renderCompactJobRows(rows, baseUrl)}
  </section>`;
}

/** Writer id used for every shared-write-registry claim of the recency hubs. */
const JOB_RECENCY_WRITER = 'job-recency-pages';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Module-load declaration (survives `reset()`, so it exists before any other
 * writer claims): the recency hub is the canonical owner of its 8 hub URLs
 * (variant x locale), both `<dir>/index.html` and the flat `<dir>.html`.
 * Any other writer reaching them after our claim is suppressed (skip-write).
 */
declareSharedPath({
  pattern: new RegExp(
    `(?:${VARIANTS.flatMap((variant) => LOCALES.map((locale) =>
      escapeRegExp(`${LOCALE_PREFIX[locale]}/${SECTION_BY_LOCALE[locale]}/${JOB_RECENCY_LANDING_SLUGS[variant][locale]}`),
    )).join('|')})(?:/index\\.html|\\.html)$`,
  ),
  winner: JOB_RECENCY_WRITER,
  reason:
    'jobRecencyPagesPlugin owns the 8 recency hubs (last-3-days / since-yesterday x it/en/de/fr) and lists them in sitemap-recency.xml, which feeds the publisher page manifest. Another writer reaching the same URL would make sitemap and manifest describe a page that is not the final one. Winner is job-recency-pages.',
});

export function jobRecencyPagesPlugin(rootDir: string): Plugin {
  return {
    name: 'job-recency-pages',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      const distDir = np.resolve(rootDir, 'dist');
      const jobsPath = np.resolve(rootDir, 'data/jobs.json');

      // A hub may only link canonical, indexable job pages. The jobs SEO
      // producer owns that decision (its active-detail registry) and publishes
      // it at the end of its run, so wait for it exactly like
      // tiHubLatestJobsPlugin does. FAST_BUILD omits the producer: then the
      // registry stays null and the hubs keep their unfiltered window.
      if (shouldAwaitJobsSeoPagesFlushed()) await jobsSeoPagesFlushed;
      const activeJobLocs = getActiveJobSitemapLocs();
      const jobSitemapAllowlist = getJobSitemapAllowlist();
      const freshPercent = freshLinksPercent();

      // `dateStamp` is fixed once per build and baked into JSON-LD/sitemap.
      // One clock for the whole build: the 72-hour edge of the freshness
      // windows and of the "recently added" list is the same on every page.
      const buildNow = new Date();
      const dateStamp = buildNow.toISOString().slice(0, 10);

      // Read jobs.json (gitignored in dev; present in CI). Missing file is
      // a soft failure — empty-state pages are still generated.
      let jobs: Array<Record<string, unknown>> = [];
      try {
        if (fs.existsSync(jobsPath)) {
          const raw = readJsonFile(jobsPath);
          jobs = jobsFromParsedDataset<Record<string, unknown>>(raw, 'job-recency-pages', jobsPath);
        }
      } catch (err) {
        // Fail closed: "empty-state pages" are for a MISSING file, not an unreadable one.
        if (err instanceof DatasetReadError) throw err;
        throw new DatasetReadError('job-recency-pages', jobsPath, err);
      }

      // Match active-detail inventory before deriving any locale window or
      // page cardinality: retired/expired/non-listing rows and duplicate
      // stable IDs must not leak into cards, copy, metadata, or ItemList.
      // Preserve the legacy `expired` flag while applying the shared detailed
      // predicate and stable winner ordering used by the active renderer.
      const listingJobs = jobs.filter(isRecencyCorpusJob).filter((job) => !job.expired);
      const { jobs: activeJobs, routeOwners } = selectActiveJobDetailInventoryWithRouteOwners(
        listingJobs,
        resolveRecencyJobCanton,
      );
      const validJobsBase = activeJobs.filter((j) => !!(j.title && j.company && j.location));
      const validJobsForLocale = (locale: JobLandingLocale): Array<Record<string, unknown>> =>
        validJobsBase.filter((j) => {
          const nr = (j as { needsRetranslation?: unknown }).needsRetranslation;
          const sourceLang = (j as { sourceLang?: string }).sourceLang || 'it';
          if (nr === true && locale !== sourceLang) return false;
          if (nr && typeof nr === 'object' && (nr as Record<string, boolean>)[locale]) return false;
          return isActiveJobDetailLocaleRouteOwner(j, locale, resolveRecencyJobCanton, routeOwners);
        });

      // Race-free SPA bundle hash extraction. See spaBundleResolver.ts.
      const { resolveSpaBundle } = await import('./spaBundleResolver');
      const spaBundle = resolveSpaBundle(distDir);
      const entryJs = spaBundle.entryJs;
      const entryCss = spaBundle.entryCss;
      const hasSpaBundle = spaBundle.hasSpaBundle;

      const sitemapEntries: string[] = [];
      let claimedByOtherWriter = 0;
      const claimedByOtherWriterExamples: string[] = [];

      const ensuredDirs = new Set<string>();
      const ensureDir = (dir: string): void => {
        if (ensuredDirs.has(dir)) return;
        fs.mkdirSync(dir, { recursive: true });
        ensuredDirs.add(dir);
      };

      const staffingRegistry = loadStaffingRegistry();
      const agencyByCompany = new Map<string, boolean>();
      const isStaffingAgency = (company: string): boolean => {
        const cached = agencyByCompany.get(company);
        if (cached !== undefined) return cached;
        const agency = classifyStaffingEmployer(company, staffingRegistry).classification === 'agency';
        agencyByCompany.set(company, agency);
        return agency;
      };

      for (const variant of VARIANTS) {
        for (const locale of LOCALES) {
          const validJobs = validJobsForLocale(locale);
          // The active detail registry proves which canonical URLs are
          // actually emitted for this locale. Apply it before model counts,
          // title/description, cards, compact links, and ItemList are derived.
          // The registry only lists locales this build renders (#14380), so a
          // non-rendered locale keeps the route-owner-only test above.
          const isLinkable = activeJobLocs && shouldEmitLocale(locale)
            ? (_job: Record<string, unknown>, href: string) => activeJobLocs.has(href)
            : undefined;
          const model = buildJobRecencyLandingModel({
            jobs: validJobs,
            locale,
            variant,
            now: buildNow,
            localizedSlug: localizedActiveJobSlug,
            baseUrl: BASE_URL,
            sectionSlug: SECTION_BY_LOCALE[locale],
            localePrefix: LOCALE_PREFIX[locale],
            // Rich cards for the freshest 30 (users scan the top 20-30), then a
            // compact list so EVERY active indexable job of the window stays
            // one click from a page Googlebot revisits all day.
            maxJobs: RECENCY_HUB_CARD_LIMIT,
            maxLanguageLinks: MAX_FRESH_LANGUAGE_LINKS,
            isStaffingAgency: staffingRegistry.available ? isStaffingAgency : undefined,
            maxLinkedJobs: RECENCY_HUB_MAX_LINKED_JOBS,
            maxAddedJobs: isLinkable ? RECENCY_HUB_MAX_LINKED_JOBS : 0,
            // The page, its count and its title speak about Ticino: only
            // Ticino jobs form the main list; the rest is linked separately.
            scopeCanton: 'TI',
            maxOtherCantonJobs: RECENCY_HUB_MAX_LINKED_JOBS,
            isLinkable,
            // The full sitemap allowlist spans locales. The active-detail
            // registry above is narrowed to locale shards in this build, so
            // it cannot prove sibling-locale URLs during an Italian build.
            altHrefsFor: locale === 'it' && freshPercent > 0 && jobSitemapAllowlist !== null
              ? (job) => {
                  const id = stableJobId(job);
                  if (!inFreshLinksGroup(id, freshPercent)) return [];
                  return (['fr', 'de', 'en'] as const).flatMap((altLocale) => {
                    const href = buildJobDetailHref(
                      BASE_URL,
                      altLocale,
                      job,
                      localizedActiveJobSlug(job, altLocale),
                      SECTION_BY_LOCALE[altLocale],
                    );
                    return jobSitemapAllowlist.has(href) ? [{ locale: altLocale, href }] : [];
                  });
                }
              : undefined,
            isNofollow: locale !== 'it' && freshPercent === 80
              ? (job) => isFreshLinksHoldout(stableJobId(job), freshPercent)
              : undefined,
          });

          const canonicalPath = withSlash(
            `${LOCALE_PREFIX[locale]}/${SECTION_BY_LOCALE[locale]}/${model.slug}`.replace(/\/+/g, '/'),
          );
          const canonicalUrl = `${BASE_URL}${canonicalPath}`;

          const alternates = LOCALES.map((altLocale) => {
            const altSlug = JOB_RECENCY_LANDING_SLUGS[variant][altLocale];
            const altPath = withSlash(
              `${LOCALE_PREFIX[altLocale]}/${SECTION_BY_LOCALE[altLocale]}/${altSlug}`.replace(/\/+/g, '/'),
            );
            return `    <link rel="alternate" hreflang="${altLocale}" href="${BASE_URL}${altPath}">`;
          }).join('\n');

          const cardItems: JobCardListItem[] = model.jobs.map((job) => ({
            // RecencyJobLink already includes title/company/location/href/date
            // plus the SPA-card enrichment fields (companyKey, salary, contract,
            // canton, featured, titleByLocale).
            job: job as JobCardJob,
            href: job.href,
            nofollow: job.nofollow,
            afterCardHtml: renderJobRowLanguageLinks(job, BASE_URL),
          }));
          const jobsHtml = renderJobCardListHtml(cardItems, {
            locale,
            emptyStateHtml: `<p class="s-twrn" style="margin:0;padding:16px;border-radius:12px">${esc(model.noResultsLabel)}</p>`,
          });

          const faqHtml = model.faq.length > 0
            ? `<section class="s-m_ILbB">
    <h2 style="${H2_STYLE}">FAQ</h2>
    ${model.faq.map((f) => `<details class="s-card" style="border-radius:12px;margin-bottom:8px"><summary class="s-HBR0NM">${esc(f.question)}</summary><p class="s-bOIp6r">${esc(f.answer)}</p></details>`).join('')}
  </section>`
            : '';

          const allJobsHtml = renderRecencyCompactListHtml(
            model.moreJobs,
            ALL_JOBS_HEADING[variant][locale],
          );
          const addedJobsHtml = renderRecencyCompactListHtml(
            model.addedJobs,
            ADDED_JOBS_COPY[locale].heading,
            BASE_URL,
            { marker: 'data-recency-added-jobs', note: ADDED_JOBS_COPY[locale].note },
          );
          const addedOtherCantonsHtml = renderRecencyCompactListHtml(
            model.addedOtherCantonJobs,
            ADDED_OTHER_CANTONS_COPY[locale].heading,
            BASE_URL,
            { marker: 'data-recency-added-other-cantons', note: ADDED_OTHER_CANTONS_COPY[locale].note },
          );

          const otherCantonsHtml = renderRecencyCompactListHtml(
            model.otherCantonJobs,
            OTHER_CANTONS_COPY[locale].heading,
            BASE_URL,
            { marker: 'data-recency-other-cantons', note: OTHER_CANTONS_COPY[locale].note },
          );

          // SEO content gate (text-to-HTML ratio): the recency hubs were
          // flagged as <10 % visible text in the Apr 2026 audit because the
          // body is mostly job-card markup. Append a methodology + extended
          // FAQ block built from the shared frontaliere-relevant prose pool.
          // Different `windowDays` values pick different variants so the
          // 3-day and 1-day hubs aren't textually identical.
          const proseHtml = renderRecencyHubProse(
            locale,
            windowDaysForVariant(variant),
          );

          // JSON-LD — BreadcrumbList + ItemList + (when jobs present) JobPosting array + FAQPage
          const sectionRootUrl = `${BASE_URL}${withSlash(
            `${LOCALE_PREFIX[locale]}/${SECTION_BY_LOCALE[locale]}`.replace(/\/+/g, '/'),
          )}`;
          const breadcrumbLd = inlineScriptJson({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
              { '@type': 'ListItem', position: 2, name: SECTION_NAME[locale], item: sectionRootUrl },
              { '@type': 'ListItem', position: 3, name: model.heading, item: canonicalUrl },
            ],
          });

          const itemListLd = model.jobs.length > 0
            ? inlineScriptJson({
                '@context': 'https://schema.org',
                '@type': 'ItemList',
                name: model.heading,
                numberOfItems: model.jobs.length,
                itemListElement: model.jobs.slice(0, 50).map((j, idx) => ({
                  '@type': 'ListItem',
                  position: idx + 1,
                  name: j.title,
                  url: j.href,
                })),
              })
            : '';

          const collectionLd = inlineScriptJson({
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: model.heading,
            url: canonicalUrl,
            description: model.description,
            inLanguage: locale,
            isPartOf: sectionRootUrl,

          });

          const faqLd = model.faq.length > 0
            ? inlineScriptJson({
                '@context': 'https://schema.org',
                '@type': 'FAQPage',
                mainEntity: model.faq.map((f) => ({
                  '@type': 'Question',
                  name: f.question,
                  acceptedAnswer: { '@type': 'Answer', text: f.answer },
                })),
              })
            : '';

          const openAllHref = sectionRootUrl;

          // Extracted (not inlined) so its text can feed the body word count
          // below -- this accordion is what keeps low-inventory windows past
          // the text-to-HTML ratio floor (see comment above proseHtml).
          const commuterContextSummary = ({
            it: 'Guida frontalieri: salario, permesso G, fisco, rientro',
            en: 'Cross-border guide: salary, G permit, tax, weekly return',
            de: 'Grenzgänger-Leitfaden: Lohn, G-Bewilligung, Steuer, Rückkehr',
            fr: 'Guide frontaliers : salaire, permis G, fiscalité, retour',
          } as Record<JobLandingLocale, string>)[locale];
          const commuterContextInner = renderJobBoardCommuterContext({ locale, location: 'Ticino', omitCommute: true });
          const commuterContextHtml = `<details class="hub-seo-context s-mxdIN0">
          <summary class="s-1yn7b_">${commuterContextSummary}</summary>
          <div class="s-yZU6bn">
            <section class="s-p_RJwm">
              ${commuterContextInner}
            </section>
          </div>
        </details>`;

          // No upstream inventory floor gates this page (unlike the
          // canton/city editorial hubs in jobsSeoPagesPlugin.ts) -- every
          // variant x locale combo emits regardless of job count, so the
          // robots tag must be computed per-render from the actual assembled
          // body content instead of assumed indexable.
          const recencyBodyHtml = `${jobsHtml}${allJobsHtml}${addedJobsHtml}${otherCantonsHtml}${addedOtherCantonsHtml}${proseHtml}${faqHtml}${commuterContextHtml}`;
          const recencyRobotsTag = robotsMetaEnhancedForContent(recencyBodyHtml);

          const html = `<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n    ` : ''}${FAVICON_LINKS}
    <title>${esc(finalizeJobBoardTitle(model.title))}</title>
    <meta name="description" content="${esc(clampMetaDescription(model.description, undefined, locale))}">${recencyRobotsTag}
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Frontaliere Ticino">
    <meta property="og:locale" content="${LOCALE_OG[locale]}">
    <meta property="og:title" content="${esc(model.title)}">
    <meta property="og:description" content="${esc(clampMetaDescription(model.description, undefined, locale))}">
    <meta property="og:url" content="${canonicalUrl}">
    <meta property="og:image" content="${BASE_URL}/og-image.png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:type" content="image/png">
    <meta property="og:image:alt" content="${esc(model.title)}">
    <link rel="canonical" href="${canonicalUrl}">
${alternates}
    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${withSlash(
            `/${SECTION_BY_LOCALE.it}/${JOB_RECENCY_LANDING_SLUGS[variant].it}`.replace(/\/+/g, '/'),
          )}">
    <script type="application/ld+json">${breadcrumbLd}</script>
    <script type="application/ld+json">${collectionLd}</script>${itemListLd ? `\n    <script type="application/ld+json">${itemListLd}</script>` : ''}${faqLd ? `\n    <script type="application/ld+json">${faqLd}</script>` : ''}
    ${asyncCssHeadBlock(hasSpaBundle ? entryCss : undefined)}
    ${GTAG_SNIPPET}
    ${META_PIXEL_BASE_CODE}
    ${ADSENSE_SNIPPET}
    ${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}
    ${jobBoardHeadTags(canonicalUrl)}
  </head>
  <body class="bg-surface-alt text-heading overflow-x-hidden">
    ${rootShell(hasSpaBundle)}
    ${railGutters(true).open}
    <main class="seo-static-content s-xzWvwM">
      <nav class="s-bcr">
        <a href="/" class="s-bcl">Home</a>
        <span> / </span>
        <a href="${sectionRootUrl}" class="s-bcl">${esc(SECTION_NAME[locale])}</a>
        <span> / </span>
        <span>${esc(model.timeframeLabel)}</span>
      </nav>
      <header class="s-sy52lX">
        ${renderLatestPostingKicker(model.jobs, locale, `style="${HERO_EYEBROW_STYLE}"`)}
        <h1 style="${H1_STYLE}">${esc(model.heading)}</h1>
        ${renderRecencyLocaleLinks(locale, variant)}
        <p style="${LEDE_STYLE};max-width:860px">${esc(model.description)}</p>
        <p style="${BODY_STYLE};max-width:860px">${esc(model.intro)}</p>
      </header>
      <section class="s-uhqVU-">
        <div class="s-tacc" style="border-radius:20px">
          <div class="s-tlbl">${esc(model.countsLabel)}</div>
          <div class="s-tval" style="font-size:32px;font-weight:800">${model.totalJobs}</div>
        </div>
        <div class="s-tok" style="border-radius:20px">
          <div class="s-tlbl">${esc(model.timeframeLabel)}</div>
          <div class="s-_c4-r2">${esc(dateStamp)}</div>
        </div>
        <a href="${esc(model.sisterLinkHref)}" class="s-twrn" style="border-radius:20px;text-decoration:none;font-weight:700;display:flex;align-items:center">${esc(model.sisterLinkLabel)} →</a>
      </section>
      <section class="s-ziawP1">
        <div class="s-r2QmTP">
          <h2 style="${H2_STYLE};margin:0">${esc(model.jobsLabel)}</h2>
          <a href="${openAllHref}" style="${LINK_ACCENT_STYLE};font-weight:700">${esc(model.openAllLabel)} →</a>
        </div>
        ${jobsHtml}
      </section>
      ${allJobsHtml}
      ${addedJobsHtml}
      ${otherCantonsHtml}
      ${addedOtherCantonsHtml}
      ${proseHtml}
      ${faqHtml}
      ${commuterContextHtml}
    </main>${railGutters(true).close}
    <div id="footer-root"></div>${hasSpaBundle ? `\n    <script type="module" crossorigin src="/assets/${entryJs}"></script>` : ''}
  </body>
</html>`;

          // Write both /path/index.html and /path.html to match existing pattern
          const safeTargets = getSafeDistPageTargets(distDir, canonicalPath);
          if (!safeTargets?.flatPath) {
            console.warn(`[job-recency-pages] skipped unsafe path ${canonicalPath}`);
            continue;
          }
          if (isJobAliasRedirectPath(safeTargets.indexPath)
            || isJobAliasRedirectPath(safeTargets.flatPath)) continue;
          // Never overwrite a retained active-job bridge.
          if (isRetainedJobBridgeOutputPath(safeTargets.indexPath)
            || isRetainedJobBridgeOutputPath(safeTargets.flatPath)) continue;
          // The recency hub is the declared owner of both outputs (see
          // declareSharedPath at module scope): a claim by another plugin is
          // not a reason to skip, but it is surfaced so the claimer can be
          // fixed. Ownership goes through the registry, so concurrent writers
          // are suppressed (skip-write) before reaching the disk.
          const priorIndexClaimer = getClaimingPlugin(safeTargets.indexPath);
          const priorFlatClaimer = getClaimingPlugin(safeTargets.flatPath);
          if (priorIndexClaimer !== undefined || priorFlatClaimer !== undefined) {
            claimedByOtherWriter += 1;
            if (claimedByOtherWriterExamples.length < 10) {
              claimedByOtherWriterExamples.push(
                `${variant}:${locale}:${canonicalPath}:claimedBy=${priorIndexClaimer ?? '-'}|${priorFlatClaimer ?? '-'}`,
              );
            }
          }
          const indexOutcome = claim(safeTargets.indexPath, JOB_RECENCY_WRITER, html);
          const flatOutcome = claim(safeTargets.flatPath, JOB_RECENCY_WRITER, html);
          if (indexOutcome === 'allow-write') {
            ensureDir(safeTargets.directoryPath);
            fs.writeFileSync(safeTargets.indexPath, html, 'utf-8');
          }
          if (flatOutcome === 'allow-write') {
            ensureDir(np.dirname(safeTargets.flatPath));
            fs.writeFileSync(safeTargets.flatPath, html, 'utf-8');
          }
          // The sitemap must describe the final page: list it only when the
          // latest registry version of both outputs is ours (or carries the
          // identical recency HTML, e.g. an earlier identical claim).
          const htmlHash = hashContent(html);
          const ownsOutput = (outputPath: string): boolean => {
            const latest = getLatestClaimVersion(outputPath);
            return latest?.plugin === JOB_RECENCY_WRITER || latest?.contentHash === htmlHash;
          };
          if (!ownsOutput(safeTargets.indexPath) || !ownsOutput(safeTargets.flatPath)) {
            console.warn(`[job-recency-pages] final owner of ${canonicalPath} is not job-recency-pages: not listed in sitemap-recency.xml`);
            continue;
          }

          // Every locale gets its own reciprocal <loc> entry (all 4 carry the
          // same alternate set) — an IT-only push here would leave en/de/fr
          // as one-sided alternates, stripped by sanitizeSitemapHreflangReciprocity.
          const altLinks = LOCALES.map((altLocale) => {
            const altSlug = JOB_RECENCY_LANDING_SLUGS[variant][altLocale];
            const altPath = withSlash(
              `${LOCALE_PREFIX[altLocale]}/${SECTION_BY_LOCALE[altLocale]}/${altSlug}`.replace(/\/+/g, '/'),
            );
            return `    <xhtml:link rel="alternate" hreflang="${altLocale}" href="${BASE_URL}${altPath}" />`;
          }).join('\n');
          // x-default always anchors to the IT canonical, regardless of which
          // locale this <url> block itself represents.
          const itSlug = JOB_RECENCY_LANDING_SLUGS[variant].it;
          const itUrl = `${BASE_URL}${withSlash(
            `${LOCALE_PREFIX.it}/${SECTION_BY_LOCALE.it}/${itSlug}`.replace(/\/+/g, '/'),
          )}`;
          const priority = variant === 'last-3-days' ? '0.9' : '0.8';
          sitemapEntries.push(
            `  <url>\n    <loc>${canonicalUrl}</loc>\n${altLinks}\n    <xhtml:link rel="alternate" hreflang="x-default" href="${itUrl}" />\n    <changefreq>hourly</changefreq>\n    <priority>${priority}</priority>\n  </url>`,
          );
        }
      }

      if (claimedByOtherWriter > 0) {
        console.warn(
          `[job-recency-pages] claimed-by-other-writer=${claimedByOtherWriter} examples=${JSON.stringify(claimedByOtherWriterExamples)}`,
        );
      }

      // Write sitemap-recency.xml.
      if (sitemapEntries.length > 0) {
        const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemapEntries.join('\n')}
</urlset>
`;
        try {
          const sitemapPath = np.join(distDir, 'sitemap-recency.xml');
          fs.writeFileSync(sitemapPath, sitemapXml, 'utf-8');
        } catch (err) {
          console.warn('[job-recency-pages] failed to write sitemap-recency.xml', err);
        }
      }

      console.log(
        `\x1b[36m[job-recency-pages]\x1b[0m Generated ${LOCALES.length * VARIANTS.length} recency hubs (${validJobsBase.length} candidate jobs)`,
      );

      // Always-run: patch sitemap.xml index lastmod entry. Other plugins
      // regenerate sitemap.xml every build, so our entry's <lastmod> would
      // otherwise drop out. Runs whether the cache hit or miss, but only
      // when our sitemap actually exists (freshly written or restored).
      if (fs.existsSync(np.join(distDir, 'sitemap-recency.xml'))) {
        try {
          const sitemapIndexPath = np.join(distDir, 'sitemap.xml');
          if (fs.existsSync(sitemapIndexPath)) {
            let idx = fs.readFileSync(sitemapIndexPath, 'utf-8');
            if (!idx.includes('sitemap-recency.xml')) {
              idx = idx.replace(
                '</sitemapindex>',
                `  <sitemap>\n    <loc>${BASE_URL}/sitemap-recency.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
              );
            } else {
              idx = idx.replace(
                /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-recency\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
                `$1${dateStamp}$2`,
              );
            }
            fs.writeFileSync(sitemapIndexPath, idx, 'utf-8');
          }
        } catch (err) {
          console.warn('[job-recency-pages] sitemap-index patch failed', err);
        }
      }
    },
  };
}
