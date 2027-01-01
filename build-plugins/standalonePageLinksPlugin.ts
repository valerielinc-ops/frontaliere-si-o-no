/**
 * Links the pages that no other page of the site links, from each locale's HTML
 * site map (main nav, depth 1-2).
 *
 * The site map groups the Italian routes by first path segment and lists only
 * the segments with a heading, so a page alone in its segment (`/fisco/`,
 * `/per-le-aziende/`, `/quiz-permesso-b-o-g/`) was in the sitemap and nowhere
 * else, in the four locales. The label is the target's own H1, read from
 * `dist/` once every other hook has written: a page not emitted, noindex or
 * canonical elsewhere is a missing link, never a wrong one.
 *
 * The Ticino town pages are listed too: a town page is linked by the ads of
 * that town, so a small town without open ads had no link in German, English
 * and French.
 *
 * The Ticino search pages written by jobsSeoPagesPlugin («docente ticino»,
 * «stage lugano») go on the search index of the locale, which lists only the
 * related-search clusters. The list is the search pages of `sitemap-jobs*.xml`.
 *
 * Two job hubs get the listing pages of their own section that they do not link
 * yet: the national hub, which linked about ten of its sector pages (a job page
 * links the sector of its canton, never the national one), and the Ticino hub,
 * whose part-time, nursing, care and «no experience» pages were linked in
 * Italian only.
 *
 * The Italian site map also links the video section. Its pages are published
 * outside the build (`scripts/publish-video-pages.mjs`), so they are never in
 * `dist/` and the label is written here.
 *
 * Left out on purpose: `emailConfirmed` (the page after a confirmation link)
 * and the paste-a-link application (its entry is behind a feature gate).
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { getSearchSlugPrefix } from '../services/relatedSearchClusters';
import { SLUG_TABLES, type SlugTable } from '../services/routeSlugs.data';
import {
  careClusterSlug,
  getJobNursesHubSlug,
  getJobPartTimeLandingSlug,
  getJobTodayLandingSlug,
} from './jobEditorialLanding';
import { getJobIntentLandingSlug, JOB_INTENT_KEYS } from './jobIntentLanding';
import { SECTION_IDS, SECTION_PATHS } from './sectionPagesPathsData';
import { LANDING_URL_PATH as SELF_CERTIFICATION_PATH } from './selfCertificationFormsPlugin';
import { getCantonCities, normalizeCitySlug } from './shared/cantonCities';
import { AGGREGATE_KEY } from './shared/cantonSection';
import { hubLinkLabel, hubPath, indexablePageLabel } from './shared/hubDemandLinks';
import { escHtml } from './shared/htmlEscape';
import { injectBlockBeforeMainClose, type InjectionOutcome } from './shared/injectAfterMain';
import { cityHubPath } from './shared/jobExploreLinks';
import { buildCantonSectorHubPath, SECTOR_HUB_KEYS } from './shared/jobSectorPaths';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { SITE_MAP_PAGE_DIR } from './shared/siteMapPageDir';
import { VIDEO_INDEX_PATH } from './videoPageShell';

type Locale = keyof typeof SITE_MAP_PAGE_DIR;

export const STANDALONE_LINKS_MARKER = 'data-standalone-page-links';
export const TICINO_SEARCH_LINKS_MARKER = 'data-ticino-search-links';
export const HUB_LISTING_LINKS_MARKER = 'data-hub-listing-links';

const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];

const TOOL_ROUTES = [
  'tfrCalculator', 'permitQuiz', 'frontaliereWizard', 'sindacati', 'morning',
  'weeklyDigest', 'toolOfWeek', 'dialetto', 'socialHub', 'apiStatus',
] as const satisfies readonly (keyof SlugTable)[];
const EMPLOYER_ROUTES = [
  'forEmployers', 'directEmployers', 'permanentEmployers',
] as const satisfies readonly (keyof SlugTable)[];

const COPY: Record<Locale, { topics: string; tools: string; employers: string; towns: string; searches: string }> = {
  it: { topics: 'Argomenti per frontalieri', tools: 'Strumenti e servizi', employers: 'Per le aziende', towns: 'Lavoro nei comuni del Ticino', searches: 'Ricerche di lavoro in Ticino' },
  en: { topics: 'Cross-border topics', tools: 'Tools and services', employers: 'For employers', towns: 'Jobs by town in Ticino', searches: 'Job searches in Ticino' },
  de: { topics: 'Themen für Grenzgänger', tools: 'Werkzeuge und Dienste', employers: 'Für Unternehmen', towns: 'Stellen in den Tessiner Gemeinden', searches: 'Stellensuche im Tessin' },
  fr: { topics: 'Thèmes pour les frontaliers', tools: 'Outils et services', employers: 'Pour les entreprises', towns: 'Emploi dans les communes du Tessin', searches: 'Recherches d’emploi au Tessin' },
};

export interface StandaloneLinkGroup {
  readonly heading: string;
  readonly paths: readonly string[];
}

function routePath(locale: Locale, route: keyof SlugTable): string {
  return `${locale === 'it' ? '' : `/${locale}`}/${SLUG_TABLES[locale][route]}/`;
}

function ticinoTownPaths(locale: Locale): string[] {
  const slugs = new Set(getCantonCities('TI').map(normalizeCitySlug));
  return [...slugs].sort().map((slug) => cityHubPath(locale, { canton: 'TI', slug }));
}

/** Every page the site map of `locale` must link, by heading. */
export function standaloneLinkGroups(locale: Locale): readonly StandaloneLinkGroup[] {
  const copy = COPY[locale];
  return [
    { heading: copy.topics, paths: SECTION_IDS.map((id) => SECTION_PATHS[id][locale]) },
    {
      heading: copy.tools,
      paths: [
        ...TOOL_ROUTES.map((route) => routePath(locale, route)),
        ...(locale === 'it' ? [SELF_CERTIFICATION_PATH] : []),
      ],
    },
    { heading: copy.employers, paths: EMPLOYER_ROUTES.map((route) => routePath(locale, route)) },
    { heading: copy.towns, paths: ticinoTownPaths(locale) },
  ];
}

const CARE_CLUSTER_KEYS = ['clinics', 'careHomes', 'oss', 'educators'] as const;

type ListingHub = typeof AGGREGATE_KEY | 'TI';

const HUB_LISTING_HEADING: Record<ListingHub, Record<Locale, string>> = {
  [AGGREGATE_KEY]: {
    it: 'Lavoro in Svizzera per settore e mestiere',
    en: 'Jobs in Switzerland by sector and occupation',
    de: 'Stellen in der Schweiz nach Branche und Beruf',
    fr: 'Emploi en Suisse par secteur et métier',
  },
  TI: {
    it: 'Altre pagine di lavoro in Ticino',
    en: 'More job pages for Ticino',
    de: 'Weitere Stellenseiten für das Tessin',
    fr: 'Autres pages emploi au Tessin',
  },
};

/** Listing pages a job hub must link: every sector for the country, the themed pages for Ticino. */
export function hubListingPaths(locale: Locale, hub: ListingHub): string[] {
  if (hub === AGGREGATE_KEY) return SECTOR_HUB_KEYS.map((sector) => buildCantonSectorHubPath(locale, hub, sector));
  return [
    getJobTodayLandingSlug(locale, hub),
    getJobPartTimeLandingSlug(locale, hub),
    getJobNursesHubSlug(locale, hub),
    ...CARE_CLUSTER_KEYS.map((key) => careClusterSlug(key, hub, locale)),
    ...JOB_INTENT_KEYS.map((key) => getJobIntentLandingSlug(locale, key)),
  ].map((slug) => `${hubPath(locale, hub)}${slug}/`);
}

type PageLabel = (html: string, path: string) => string | null;
type PatchOutcome = InjectionOutcome | 'missing-file' | 'empty';

const linkItem = (urlPath: string, label: string): string =>
  `<li class="s-xu5DGK"><a class="s-U9K6Vf" href="${escHtml(urlPath)}">${escHtml(label)}</a></li>`;

const linkSection = (heading: string, items: readonly string[]): string =>
  items.length > 0 ? `<h3 class="s-ghlfvV">${escHtml(heading)}</h3><ul class="s--Vsbr1">${items.join('')}</ul>` : '';

const VIDEO_SECTION_LINK = linkSection('Video', [linkItem(VIDEO_INDEX_PATH, 'Video per frontalieri in Ticino')]);

const pageFile = (distDir: string, urlPath: string): string => np.join(distDir, urlPath, 'index.html');

/** `<li>` links to the emitted pages of `paths`, labelled by `labelOf`; '' when none can be linked. */
function linkList(distDir: string, paths: readonly string[], labelOf: PageLabel, heading: string): string {
  const items = paths.flatMap((urlPath) => {
    const file = pageFile(distDir, urlPath);
    const label = fs.existsSync(file) ? labelOf(fs.readFileSync(file, 'utf-8'), urlPath) : null;
    return label ? [linkItem(urlPath, label)] : [];
  });
  return linkSection(heading, items);
}

function patchPage(distDir: string, urlPath: string, marker: string, renderLists: (html: string) => string): PatchOutcome {
  const file = pageFile(distDir, urlPath);
  if (!fs.existsSync(file)) return 'missing-file';
  const current = fs.readFileSync(file, 'utf-8');
  if (current.includes(marker)) return 'duplicate';
  const lists = renderLists(current);
  if (!lists) return 'empty';
  const { html, outcome } = injectBlockBeforeMainClose(current, `<section ${marker}>${lists}</section>`, marker);
  if (outcome === 'inserted') fs.writeFileSync(file, html, 'utf-8');
  return outcome;
}

/** Patch the site map of one locale. Exported for tests. */
export function patchSiteMapPage(distDir: string, locale: Locale): PatchOutcome {
  return patchPage(distDir, `/${SITE_MAP_PAGE_DIR[locale]}/`, STANDALONE_LINKS_MARKER, () => {
    const lists = standaloneLinkGroups(locale)
      .map(({ heading, paths }) => linkList(distDir, paths, indexablePageLabel, heading))
      .join('');
    return lists && locale === 'it' ? `${lists}${VIDEO_SECTION_LINK}` : lists;
  });
}

/** Search pages of the Ticino section that `sitemap-jobs*.xml` advertise for `locale`. */
export function advertisedTicinoSearches(distDir: string, locale: Locale): string[] {
  const prefix = `https://frontaliereticino.ch${hubPath(locale, 'TI')}${getSearchSlugPrefix(locale)}-`;
  const paths = new Set<string>();
  for (const file of fs.readdirSync(distDir).filter((name) => /^sitemap-jobs(?:-legacy-\d+)?\.xml$/.test(name)).sort()) {
    for (const [, loc] of fs.readFileSync(np.join(distDir, file), 'utf-8').matchAll(/<loc>([^<]+)<\/loc>/g)) {
      if (loc.startsWith(prefix)) paths.add(new URL(loc).pathname);
    }
  }
  return [...paths].sort();
}

/** Link targets of a page; minified HTML drops the attribute quotes. */
function linkedPaths(html: string): Set<string> {
  return new Set([...html.matchAll(/<a\b[^>]*?\shref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
    .map(([, doubleQuoted, singleQuoted, bare]) => doubleQuoted ?? singleQuoted ?? bare));
}

/** Patch the search index of one locale with the searches it does not list yet. Exported for tests. */
export function patchSearchIndexPage(distDir: string, locale: Locale): PatchOutcome {
  return patchPage(distDir, `${hubPath(locale, 'TI')}${getSearchSlugPrefix(locale)}/`, TICINO_SEARCH_LINKS_MARKER, (html) => {
    const linked = linkedPaths(html);
    return linkList(
      distDir,
      advertisedTicinoSearches(distDir, locale).filter((urlPath) => !linked.has(urlPath)),
      hubLinkLabel,
      COPY[locale].searches,
    );
  });
}

/** Patch one job hub with its listing pages it does not link yet; an empty list is not linked. Exported for tests. */
export function patchJobHubPage(distDir: string, locale: Locale, hub: ListingHub): PatchOutcome {
  return patchPage(distDir, hubPath(locale, hub), HUB_LISTING_LINKS_MARKER, (html) => {
    const linked = linkedPaths(html);
    return linkList(
      distDir,
      hubListingPaths(locale, hub).filter((urlPath) => !linked.has(urlPath)),
      hubLinkLabel,
      HUB_LISTING_HEADING[hub][locale],
    );
  });
}

export function standalonePageLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'standalone-page-links',
    apply: 'build',
    enforce: 'post',
    // Sequential in the post bucket: every emitter of a linked page has finished.
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: async () => {
        const distDir = np.resolve(rootDir, 'dist');
        if (!fs.existsSync(distDir)) return;
        const outcomes = LOCALES.filter(shouldEmitLocale).map((locale) => ({
          locale,
          siteMap: patchSiteMapPage(distDir, locale),
          searchIndex: patchSearchIndexPage(distDir, locale),
          swissHub: patchJobHubPage(distDir, locale, AGGREGATE_KEY),
          ticinoHub: patchJobHubPage(distDir, locale, 'TI'),
        }));
        console.log(`\x1b[36m[standalone-page-links]\x1b[0m ${outcomes
          .map(({ locale, siteMap, searchIndex, swissHub, ticinoHub }) =>
            `${locale}: site map ${siteMap}, search index ${searchIndex}, Swiss hub ${swissHub}, Ticino hub ${ticinoHub}`).join('; ')}`);
        // The job pages are optional (SKIP_* builds do not write them); the site map is not.
        const failed = outcomes.filter(({ siteMap, ...jobPages }) =>
          siteMap === 'missing-file' || [siteMap, jobPages.searchIndex, jobPages.swissHub, jobPages.ticinoHub].includes('no-anchor'));
        if (failed.length > 0) {
          throw new Error(
            `[standalone-page-links] pages not patched for ${failed.map(({ locale, siteMap, searchIndex, swissHub, ticinoHub }) => `${locale} (${siteMap}, ${searchIndex}, ${swissHub}, ${ticinoHub})`).join(', ')}: `
              + 'the pages they list have no other internal link (audit:orphan-sitemap-pages).',
          );
        }
      },
    },
  };
}
