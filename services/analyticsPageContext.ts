import { isJobBoardPartTimeLandingPath } from '../build-plugins/shared/jobPartTimeLandingSlugs.mjs';
import { isJobBoardSectorHubPath as isSharedJobBoardSectorHubPath } from '../build-plugins/shared/jobSectorSlugs.mjs';
import { classifyEventsPage } from '../scripts/lib/eventsSections.mjs';
import { classifyEmployerLandingFeature } from '../scripts/lib/employerLandingSections.mjs';
import { isHealthFacilitiesSectionPath } from '../scripts/lib/healthFacilitiesSections.mjs';
import { isPharmacySectionPath } from '../scripts/lib/pharmacySections.mjs';
import { isPlateAuctionSectionPath } from '../scripts/lib/plateAuctionSections.mjs';
import { SLUG_TABLES } from './routeSlugs.data';

export type AnalyticsPageContext = {
 contentGroup: string;
 pageTemplate: string;
 siteSection: string;
 contentLocale: 'it' | 'en' | 'de' | 'fr';
 routeFamily: string;
};

export type DirectoryPageKind =
 | 'employer_profile'
 | 'employer_weekly'
 | 'pharmacy'
 | 'health_facility'
 | 'border_municipality'
 | 'fiscal_municipality'
 | 'plate_auction';

const LOCALE_PREFIX_RE = /^\/(en|de|fr)(?=\/|$)/i;
const APPLICATION_CONCIERGE_PATHS = new Set([
 '/automatizza-ricerca-lavoro-svizzera',
 '/automate-job-search-switzerland',
 '/arbeitssuche-schweiz-automatisieren',
 '/automatiser-recherche-emploi-suisse',
]);

function normalizePath(input: string): string {
 let path = String(input || '').trim();
 if (!path) return '/';

 if (/^https?:\/\//i.test(path)) {
 try {
 path = new URL(path).pathname + (new URL(path).search || '');
 } catch {
 return '/';
 }
 }

 const hashIndex = path.indexOf('#');
 if (hashIndex >= 0) path = path.slice(0, hashIndex);
 const queryIndex = path.indexOf('?');
 if (queryIndex >= 0) path = path.slice(0, queryIndex);
 if (!path.startsWith('/')) path = `/${path}`;
 path = path.replace(/\/{2,}/g, '/');
 if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
 return path || '/';
}

function isApplicationConciergePath(input: string): boolean {
 try {
  const url = new URL(String(input || ''), 'https://frontaliereticino.ch');
  const pathname = normalizePath(url.pathname).toLowerCase().replace(LOCALE_PREFIX_RE, '');
  return APPLICATION_CONCIERGE_PATHS.has(pathname)
   || url.searchParams.get('application_concierge') === '1'
   || Boolean(url.searchParams.get('application_concierge_service_id'));
 } catch {
  return false;
 }
}

function startsWithAny(path: string, prefixes: string[]): boolean {
 return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

const BORDER_MUNICIPALITY_ROOTS = [
 '/vivere-in-ticino/comuni-di-frontiera',
 '/living-in-ticino/border-municipalities',
 '/leben-im-tessin/grenzgemeinden',
 '/vivre-au-tessin/communes-frontiere',
];

const FISCAL_MUNICIPALITY_ROOTS = [
 '/tasse-frontalieri-comune',
 '/cross-border-tax-municipality',
 '/grenzgaenger-steuern-gemeinde',
 '/impots-frontaliers-commune',
];

/** Classify published data-backed directories before generic page fallbacks. */
export function classifyDirectoryPage(inputPath: string): DirectoryPageKind | null {
 const path = normalizePath(inputPath);
 const localPath = path.replace(LOCALE_PREFIX_RE, '') || '/';
 const employerFeature = classifyEmployerLandingFeature(path);
 if (employerFeature === 'employer-profiles') return 'employer_profile';
 if (employerFeature === 'weekly-employers' || employerFeature === 'weekly-employers-hub') return 'employer_weekly';
 if (isPharmacySectionPath(path)) return 'pharmacy';
 if (isHealthFacilitiesSectionPath(path)) return 'health_facility';
 if (startsWithAny(localPath, BORDER_MUNICIPALITY_ROOTS)) return 'border_municipality';
 if (startsWithAny(localPath, FISCAL_MUNICIPALITY_ROOTS)) return 'fiscal_municipality';
 if (isPlateAuctionSectionPath(path)) return 'plate_auction';
 return null;
}

/**
 * Sector hubs and job details share the same two-segment URL shape. Keep this
 * exact lookup separate so analytics consumers can reject hub traffic before
 * it is attributed to an employer.
 */
export function isJobBoardSectorHubPath(inputPath: string): boolean {
 return isSharedJobBoardSectorHubPath(inputPath);
}

export function deriveAnalyticsPageContext(inputPath: string): AnalyticsPageContext {
 const normalizedPath = normalizePath(inputPath);
 const localeMatch = normalizedPath.match(LOCALE_PREFIX_RE);
 const contentLocale = (localeMatch?.[1]?.toLowerCase() || 'it') as AnalyticsPageContext['contentLocale'];
 const localPath = normalizedPath.replace(LOCALE_PREFIX_RE, '') || '/';

 if (isApplicationConciergePath(inputPath)) {
  return {
   contentGroup: 'jobs',
   pageTemplate: 'application_concierge',
   siteSection: 'jobs',
   contentLocale,
   routeFamily: 'application_concierge',
  };
 }

 const jobBoardRoots = ['/cerca-lavoro-ticino', '/find-jobs-ticino', '/jobs-im-tessin', '/trouver-emploi-tessin'];
 const isCantonJobBoardPath = /^\/(?:cerca-lavoro|find-jobs|jobs-(?:im|in)|trouver-emploi)-[a-z-]+(?:\/|$)/i.test(localPath);
 const articleRoots = [...new Set(Object.values(SLUG_TABLES).flatMap((slugs) => [slugs.blog, slugs.blogCh]))]
  .map((slug) => `/${slug}`);
 const statsRoots = ['/statistiche', '/statistics', '/statistiken', '/statistiques'];
 const fuelRoots = ['/prezzi-benzina', '/prezzi-diesel', '/fuel-prices', '/diesel-price-switzerland', '/benzinpreise', '/dieselpreise', '/prix-essence', '/prix-diesel'];
 const healthRoots = ['/premi-cassa-malati', '/health-insurance-premiums', '/krankenkassenpraemien', '/primes-assurance-maladie'];
 const borderWaitRoots = [
  '/traffico-dogane',
  '/border-wait',
  '/grenzwartezeiten',
  '/temps-attente-frontiere',
  '/guida-frontaliere/tempi-attesa-dogana',
  '/cross-border-guide/border-waiting-times',
  '/grenzgaenger-ratgeber/wartezeiten-grenze',
  '/guide-frontalier/temps-attente-douane',
 ];
 const guideRoots = ['/guida-frontaliere', '/cross-border-guide', '/grenzgaenger-guide', '/guide-frontalier'];
 const compareRoots = ['/compara-servizi', '/compare-services', '/services-vergleichen', '/comparer-services'];
 const calculatorRoots = ['/calcola-stipendio', '/salary-calculator', '/lohnrechner', '/calcul-salaire'];
 const taxRoots = ['/tasse-e-pensione', '/taxes-and-pension', '/steuern-und-rente', '/impots-et-pension'];
 const lifeRoots = ['/vivere-in-ticino', '/living-in-ticino', '/leben-im-tessin', '/vivre-au-tessin'];
 const glossaryRoots = ['/glossario-frontaliere', '/cross-border-glossary', '/grenzgaenger-glossar', '/glossaire-frontalier'];

 if (localPath === '/') {
 return {
 contentGroup: 'core',
 pageTemplate: 'homepage',
 siteSection: 'home',
 contentLocale,
 routeFamily: 'home',
 };
 }

 const directoryPage = classifyDirectoryPage(normalizedPath);
 if (directoryPage) {
 const pageTemplate = `directory_${directoryPage}`;
 return {
 contentGroup: 'directory',
 pageTemplate,
 siteSection: 'directory',
 contentLocale,
 routeFamily: pageTemplate,
 };
 }

 if (startsWithAny(localPath, jobBoardRoots) || isCantonJobBoardPath) {
 const tail = localPath.split('/').filter(Boolean).slice(1).join('/');
 const firstTail = tail.split('/')[0] || '';
 const isCompany = /^(azienda|company|unternehmen|entreprise)-/i.test(firstTail);
 const isSearch = /^(ricerca|search|suche|recherche)-/i.test(firstTail) || isJobBoardPartTimeLandingPath(normalizedPath);
 const isSectorHub = isJobBoardSectorHubPath(normalizedPath);
 const pageTemplate = !tail ? 'jobs_index' : isCompany ? 'jobs_company' : isSearch ? 'jobs_search' : isSectorHub ? 'jobs_sector' : 'job_detail';
 return {
 contentGroup: 'jobs',
 pageTemplate,
 siteSection: 'jobs',
 contentLocale,
 routeFamily: pageTemplate,
 };
 }

 const eventsPageTemplate = classifyEventsPage(localPath);
 if (eventsPageTemplate) {
  return {
   contentGroup: 'events',
   pageTemplate: eventsPageTemplate,
   siteSection: 'events',
   contentLocale,
   routeFamily: eventsPageTemplate,
  };
 }

 if (startsWithAny(localPath, articleRoots)) {
 const hasArticleSlug = localPath.split('/').filter(Boolean).length > 1;
 return {
 contentGroup: 'articles',
 pageTemplate: hasArticleSlug ? 'article_detail' : 'article_index',
 siteSection: 'articles',
 contentLocale,
 routeFamily: hasArticleSlug ? 'article_detail' : 'article_index',
 };
 }

 if (startsWithAny(localPath, fuelRoots)) {
  return {
   contentGroup: 'stats',
   pageTemplate: 'fuel_detail',
   siteSection: 'stats',
   contentLocale,
   routeFamily: 'fuel',
  };
 }

 if (startsWithAny(localPath, healthRoots)) {
  return {
   contentGroup: 'stats',
   pageTemplate: 'health_detail',
   siteSection: 'stats',
   contentLocale,
   routeFamily: 'health',
  };
 }

 if (startsWithAny(localPath, borderWaitRoots)) {
  return {
   contentGroup: 'guides',
   pageTemplate: 'border_wait',
   siteSection: 'guide',
   contentLocale,
   routeFamily: 'border_wait',
  };
 }

 if (startsWithAny(localPath, statsRoots)) {
 const hasChild = localPath.split('/').filter(Boolean).length > 1;
 return {
 contentGroup: 'stats',
 pageTemplate: hasChild ? 'stats_detail' : 'stats_index',
 siteSection: 'stats',
 contentLocale,
 routeFamily: hasChild ? 'stats_detail' : 'stats_index',
 };
 }

 if (startsWithAny(localPath, calculatorRoots)) {
 return {
 contentGroup: 'tools',
 pageTemplate: localPath === calculatorRoots.find((root) => localPath === root) ? 'calculator_index' : 'calculator_tool',
 siteSection: 'calculator',
 contentLocale,
 routeFamily: 'calculator',
 };
 }

 if (startsWithAny(localPath, compareRoots)) {
 return {
 contentGroup: 'tools',
 pageTemplate: localPath === compareRoots.find((root) => localPath === root) ? 'comparison_index' : 'comparison_tool',
 siteSection: 'compare',
 contentLocale,
 routeFamily: 'comparison',
 };
 }

 if (startsWithAny(localPath, guideRoots)) {
 return {
 contentGroup: 'guides',
 pageTemplate: localPath === guideRoots.find((root) => localPath === root) ? 'guide_index' : 'guide_detail',
 siteSection: 'guide',
 contentLocale,
 routeFamily: 'guide',
 };
 }

 if (startsWithAny(localPath, taxRoots)) {
 return {
 contentGroup: 'guides',
 pageTemplate: localPath === taxRoots.find((root) => localPath === root) ? 'tax_index' : 'tax_detail',
 siteSection: 'tax',
 contentLocale,
 routeFamily: 'tax',
 };
 }

 if (startsWithAny(localPath, lifeRoots)) {
 return {
 contentGroup: 'guides',
 pageTemplate: localPath === lifeRoots.find((root) => localPath === root) ? 'life_index' : 'life_detail',
 siteSection: 'life',
 contentLocale,
 routeFamily: 'life',
 };
 }

 if (startsWithAny(localPath, glossaryRoots)) {
 return {
 contentGroup: 'reference',
 pageTemplate: localPath === glossaryRoots.find((root) => localPath === root) ? 'glossary_index' : 'glossary_detail',
 siteSection: 'glossary',
 contentLocale,
 routeFamily: 'glossary',
 };
 }

 if (startsWithAny(localPath, ['/community'])) {
 return { contentGroup: 'community', pageTemplate: 'community', siteSection: 'community', contentLocale, routeFamily: 'community' };
 }
 if (startsWithAny(localPath, ['/profilo', '/profile', '/profil'])) {
 return { contentGroup: 'account', pageTemplate: 'account', siteSection: 'account', contentLocale, routeFamily: 'account' };
 }
 if (startsWithAny(localPath, ['/newsletter'])) {
 return { contentGroup: 'marketing', pageTemplate: 'newsletter', siteSection: 'newsletter', contentLocale, routeFamily: 'newsletter' };
 }

 const firstSegment = localPath.split('/').filter(Boolean)[0] || 'other';
 return {
 contentGroup: 'other',
 pageTemplate: 'generic_page',
 siteSection: firstSegment,
 contentLocale,
 routeFamily: firstSegment,
 };
}
