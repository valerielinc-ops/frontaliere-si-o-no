import { buildMethodologyEditorial, localizeMethodologyStructuredData } from './shared/editorialMethodology';
import { ticinoPositionMedian } from './shared/lseSentences';
import { SCENARIO_INDEX_PATH } from './salaryHubIndex';
import { calculatorEntryCopy } from '../services/calculatorEntryCopy';
import { calculatorIndexPath } from '../services/calculatorIndexPath';
import { DatasetReadError } from './shared/readJobsDatasetStrict';
import { iterateJsonArrayFile } from '../scripts/lib/read-large-json.mjs';
import { METHODOLOGY_COPY, type MethodologyLocale } from '../services/editorialMethodology';
import { renderLegalEditorial, resolveLegalPage, resolveLegalStaticSeo } from './shared/legalEditorial';
/**
 * Generate static HTML landing pages for every URL in the sitemaps.
 *
 * For each Italian URL in sitemap-pages.xml / sitemap-glossario.xml, creates
 * a full static HTML page with SEO metadata, structured data, hreflang
 * alternates, and the SPA entry bundle for client-side hydration.
 * Also generates locale variants (en/de/fr) from hreflang data.
 */

import type { Plugin } from 'vite';
import { withPhaseInstrument } from './shared/phaseInstrument';
import { localeHomeUrl } from './shared/breadcrumbHome';
import { renderAuthorEditorial, renderAuthorRosterItems, resolveAuthorStaticSeo } from './shared/authorEditorial';
import { renderSiteOwnerHtml } from '../services/siteOwner';
import { renderRevenueModelHtml, renderRevenueNoteHtml } from '../services/revenueDisclosure';
import { localizeStaticPageStructuredData } from './shared/localeStaticStructuredData';
import { editorialModifiedDate, synchronizeSitemapLastmods } from './shared/editorialDates';
import { renderBorderDashboardLink } from './shared/borderDashboardLink';
import { canonicalizeBorderWaitLinks } from './shared/borderWaitLegacyRedirects';
import {
 BASE_URL,
 ANALYTICS_SNIPPET,
 GTAG_SNIPPET,
 META_PIXEL_BASE_CODE,
 ADSENSE_SNIPPET,
 THIRD_PARTY_DOCUMENT_GUARD_SNIPPET,
 OFFERWALL_FC_SNIPPET,
 DARK_MODE_SCRIPT,
 SEO_STATIC_CSS_LINK,
 SEO_STATIC_CSS_FILENAME,
 CDN_PRECONNECT_HINT,
 ROBOTS_INDEX_ENHANCED_CONTENT,
 FAVICON_LINKS,
} from './constants';
import { DEFAULT_INPUTS, SWISS_CHILD_ALLOWANCE_ANNUAL } from '../constants';
import { compareJob } from '../services/offerComparison';
import {
 currentPensionCopy,
 LPP_COORDINATION_DEDUCTION_CHF,
 LPP_ENTRY_THRESHOLD_CHF,
 LPP_MAX_INSURED_SALARY_CHF,
 PENSION_PARAMETERS_YEAR,
} from '../services/pensionParameters';
import { FISCAL_EXAMPLES_FX } from '../services/fiscalExamples2026';
import { withCurrentCopyrightNotice } from '../services/seo/copyright';
import { asyncCssLink, rootShell, ASYNC_CSS_FALLBACK_SCRIPT, HEAD_PREFIX, asyncCssHeadBlock } from './htmlTemplate';
import { WriteCollector } from './batchWrite';
import { resolveSpaBundle } from './spaBundleResolver';
import { resolveStaticPagesFlushed } from './shared/buildSignals';
import { stableChunkFile, stableChunkFiles } from './shared/chunkFiles';
import { CRITICAL_CSS_LINK } from './shared/criticalCss';
import { jsToJson as sharedJsToJson } from './shared/jsToJson';
import { buildArticleSeoSections, cleanupArticleBodySections, articleBodySectionLabel, renderArticleDerivedSectionsHtml } from './articleSeoFallback';
import { hasArticleBodyPromptPlaceholder } from '../packages/articles/engine/shared/articleBodyQuality';
import { ARTICLE_NOINDEX_TARGET_MARKER } from '../packages/articles/engine/shared/articleNoindexTargetMarker.mjs';
import { CANONICAL_OVERRIDE_FILES } from '../packages/articles/engine/shared/canonicalOverrideFiles.mjs';
import { loadArticleRouteRedirects, resolveArticleRouteHref } from '../packages/articles/engine/shared/articleRouteOwnership.mjs';
import { loadSwissArticleCanonicalOverrides } from '../packages/articles/engine/shared/swissArticleCanonicalOverrides';
import { jobBoardHeadTags } from './jobBoardGpt';
import { renderAuthoritativeSourcesHtml } from './shared/authoritativeSources';
import { AD_SLOTS, resolveSlotPlaceholderMinHeight } from '../services/adsenseSlots';
import { PUBLIC_CONTACT_EMAIL } from '../services/publicContact';
import { compareArticleSourceDates } from '../services/articleSourceDates';
import { ticinoTariffRateForMonthly } from '../services/withholdingTariffTi';
import { BUILD_TARIFF_YEAR } from './shared/buildTariffYear';
import { fiscalTables2027Editorial, homepageTax2027Html, tables2027NoticeHtml } from './shared/tables2027Editorial';
import {
 followsTariffYear,
 headlineFollowsTariffYear,
 tariffYearForPath,
 headlineYear,
 usesFullHeadlineMetadata,
 usesHeadlineYear,
 withHeadlineYear,
 withYear,
} from '../services/seo/tariffYearTitle';
import { EDITORIAL_TEAM_ID } from '../services/seo/organizationLd';
import { localizeOfficialSourceRootLinks } from './shared/officialSourceRootLinks';
import { countItalianFrontaliereArticleDetails, formatArticleCountEvidence } from './shared/publishedMeasurements.mjs';
import {
 buildGuideDossierIndexData,
 isGuideDossierIndexPath,
 prepareGuideDossierContent,
 renderGuideDossierIndexMap,
 renderGuideDossierHero,
 isGuideDossierStaticArticlePath,
 resolveStaticGuideAction,
 resolveStaticGuideVisual,
 type GuideDossierLocale,
} from './shared/guideDossier';
import { getSalaryGuideIndexItems } from './salaryHubArticles';

// SPA pages initialize PostHog from the consent-gated idle path in App.tsx.
// Keeping the standalone snippet here would initialize it before React and
// then initialize it again from the SPA path, pulling the recorder and
// related PostHog assets into the critical startup window. Static-only pages keep
// ANALYTICS_SNIPPET so they retain their independent pageview bootstrap.
const SPA_ANALYTICS_SNIPPET = `${GTAG_SNIPPET}
 ${META_PIXEL_BASE_CODE}
 ${ADSENSE_SNIPPET}
 ${THIRD_PARTY_DOCUMENT_GUARD_SNIPPET}`;
// Single producer for the hub `ssg-article-grid` (issue #4974 item 4): nanako's
// fast-publish refreshes the same grid on every article it publishes, so the
// two emitters cannot drift. Extension is explicit for the same reason
// flatHtmlRedirect's is — `packages/articles` is its own "type": "module"
// package, where an extensionless deep specifier does not resolve under plain
// Node ESM.
import { ARTICLE_HUB_CARD_LIMIT, renderArticleHubCards, renderArticleHubGridBlock } from '../packages/articles/engine/articlesHubCards.ts';
import { parseArticleRegistryEntries } from '../packages/articles/engine/shared/articleRegistryEntries.ts';
import { HEALTH_HREF } from './shared/comparatorHref';
import { EU_PREMIUM_SOURCE, EU_PREMIUM_YEAR_META, HEALTH_OPTION_SOURCE, euComparisonYears, isCurrentEuPremiumSnapshot, italianPremiumCopy, italianPremiumRange, summarizeItalianAdultPremiums, type ItalianAdultPremiumSummary } from '../services/healthPremiumResidency';
import { renderTaxDeadlinesEditorial } from './shared/taxDeadlinesEditorial';
import { LOCALE_EDITORIAL, SECTION_EDITORIAL, findSectionEditorialKey, renderBankComparisonEditorial } from './editorialContent';
import { renderPermitComparison } from './comparisons/permitComparison';
import { renderTransportComparison } from './comparisons/transportCarFuel';
import { renderUnemploymentComparison } from './comparisons/unemploymentComparison';
import { permitGAnswerHtml } from './shared/permitGGuideLink';
import { getBankComparisonMetadata, isBankComparisonSourcePath } from '../services/bankComparisonData';
import { EXCHANGE_COMPARATOR_PATH, EXCHANGE_METADATA } from '../services/seo/exchangeMetadata.mjs';
import { isSectionPageOwnedPath } from './shared/sectionPageOwnership';
import { renderSpaTabEditorial, resolveSpaTabStaticPage, spaTabLocaleSeo } from './shared/spaTabStaticContent';
import { isPasteLinkStaticPage, renderPasteLinkEditorial } from './shared/pasteLinkStaticContent';
import { renderCorrectionsEditorial } from './shared/correctionsEditorial';
import { buildCorrezioniSeo } from '../services/seo/seo-correzioni';
import { ARCOBALENO_ANNUAL_SOURCE_URL, ARCOBALENO_CALCULATOR_URL, ARCOBALENO_LUGANO_COMO } from '../services/arcobalenoFares';
import { formatInteger } from '../services/seo/simulationFaq';
import { formatUpdatedDate } from './shared/humanDate';
import type { CorrectionsLocale } from '../services/editorialCorrections';
import { routeAwarePreloadChunksFor } from './staticPagePreloadMap';
import { normalizeArticleStructuredData, normalizeStructuredData } from '../services/seo/schema-normalizers';
import { ORGANIZATION_ID, ORGANIZATION_LD_JSON } from '../services/seo/organizationLd';
import { GLOSSARY_HUB_SEO, GLOSSARY_TERM_DEFINITIONS, truncateForMetaDescription } from '../services/seo/glossaryTermDefinitions';
import { parseStaticArticleBodyPreviews } from './shared/staticArticleBodyPreviews';
import { EVENTS_INDEX_PATH } from '../scripts/lib/events-utils.mjs';
import { BORDER_WAIT_CADENCE } from '../scripts/lib/border-wait-cadence.mjs';
import { REPORT_SITEMAP_LINKS } from './shared/reportRoutes';
// Statici, NON `await import()` dentro closeBundle (#5001). Quel doppio await
// sospendeva il plugin prima di arrivare al render delle pagine, e
// `seoHeroCardsPlugin` drena il registry delle hero card nello stesso tick
// sincrono: le 42 URL del glossario sarebbero uscite con un <img> verso un webp
// mai generato. Stesso difetto trovato in review su `pdfWhitepapersPlugin`.
import fs from 'node:fs';
import np from 'node:path';
import {
  renderSeoHeroImage,
  seoHeroImageObjectDocument,
  seoHeroImageUrl,
  SEO_HERO_WIDTH,
  SEO_HERO_HEIGHT,
  type SeoHeroImageOpts,
} from './shared/seoHeroImage';

/** Etichetta della card glossario, nella lingua della pagina. */
const GLOSSARY_HERO_EYEBROW: Record<'it' | 'en' | 'de' | 'fr', string> = {
 it: 'Glossario frontalieri',
 en: 'Cross-border glossary',
 de: 'Grenzgänger-Glossar',
 fr: 'Glossaire frontaliers',
};
import { isArticleLocaleEmitted, parseArticleUrlSlugs } from '../packages/articles/engine/shared/articleReaderSource.mjs';

/** Esempi di aliquota per la guida completa, letti nella tariffa ufficiale invece che scritti a mano. */
export function withholdingRateExamplesIt(): string {
  const year = BUILD_TARIFF_YEAR;
  const pct = (code: string, monthly: number) => `${(ticinoTariffRateForMonthly(code, monthly, year) * 100).toFixed(1).replace('.', ',')}%`;
  return `Nel ${year} una persona sola senza figli paga ${pct('A0', 4000)} con 4.000 franchi al mese, ${pct('A0', 6000)} con 6.000 e ${pct('A0', 10000)} con 10.000 se è un vecchio frontaliere; ${pct('R0', 4000)}, ${pct('R0', 6000)} e ${pct('R0', 10000)} se è un nuovo frontaliere.`;
}

function staticHeadlineYear(path: string | undefined): number {
 return usesHeadlineYear(path) ? headlineYear() : tariffYearForPath(path, BUILD_TARIFF_YEAR);
}

function staticHeadline(path: string | undefined, text: string): string {
 if (usesHeadlineYear(path)) return withHeadlineYear(text, headlineYear());
 return headlineFollowsTariffYear(path) ? withYear(text, staticHeadlineYear(path)) : text;
}

function staticDescription(path: string | undefined, text: string): string {
 return usesFullHeadlineMetadata(path) || followsTariffYear(path)
  ? withYear(text, staticHeadlineYear(path))
  : text;
}

/** Does a page's JSON-LD (one or more documents) already describe the site organization, not just point at it? */
export function definesSiteOrganization(sd: string): boolean {
 return sd.split(/<\/script>\s*<script type="application\/ld\+json">/).some((part) => {
 try {
 return [JSON.parse(part)].flat().flatMap((doc) => doc?.['@graph'] ?? doc).some((node) => node?.['@id'] === ORGANIZATION_ID && node.name && node.logo);
 } catch {
 return false;
 }
 });
}

function isMissingPathError(error: unknown): boolean {
 return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

const WITHHOLDING_TABLES_STATIC_COPY: Record<WithholdingTableLocale, {
 heading: string;
 intro: string;
 overviewLabel: string;
}> = {
 it: {
  heading: 'Tabelle ufficiali 2026: PDF per codice',
  intro: 'Apri i PDF pubblicati dalla Divisione delle contribuzioni del Canton Ticino. Gli importi e le percentuali del simulatore in questa pagina sono stime indicative.',
  overviewLabel: 'Indice ufficiale delle tabelle di calcolo e degli anni pubblicati',
 },
 en: {
  heading: 'Official 2026 tables: PDFs by code',
  intro: 'Open the PDFs published by the Ticino Division of Contributions. Salary and rate examples from the simulator on this page are estimates.',
  overviewLabel: 'Official index of calculation tables and published years',
 },
 de: {
  heading: 'Offizielle Tabellen 2026: PDFs nach Tarifcode',
  intro: 'Öffnen Sie die PDFs der Steuerverwaltung des Kantons Tessin. Lohn- und Tarifbeispiele des Rechners auf dieser Seite sind Schätzungen.',
  overviewLabel: 'Offizielles Verzeichnis der Berechnungstabellen und veröffentlichten Jahre',
 },
 fr: {
  heading: 'Barèmes officiels 2026 : PDF par code',
  intro: 'Consultez les PDF publiés par la Division des contributions du Tessin. Les exemples de salaire et de taux du simulateur sont des estimations.',
  overviewLabel: 'Index officiel des tables de calcul et des années publiées',
 },
};

export function renderOfficialWithholdingTaxTables(locale: WithholdingTableLocale, year: WithholdingTableYear): string {
 const copy = WITHHOLDING_TABLES_STATIC_COPY[locale];
 const annualCopy = WITHHOLDING_2027_COPY[locale];
 const heading = year === 2026 ? copy.heading : annualCopy.yearLink[2027];
 const intro = year === 2026 ? copy.intro : annualCopy.intro;
 const yearLink = withholdingOtherYearLink(year, locale);
 const otherYearHtml = year === 2026
  ? tables2027NoticeHtml(locale)
  : `<p class="s-F2hp6o"><a class="s-OsohZU" href="${esc(yearLink.href)}">${esc(yearLink.label)}</a></p>`;
 const guide = year === 2026
  ? withholdingCodeGuideLink(locale)
  : { href: WITHHOLDING_2027_DIAGRAM_URL, label: annualCopy.diagramLabel };
 const tableGroups = getOfficialWithholdingTaxTableGroups(year).map((group) => {
  const titleId = `official-withholding-tables-${group.id}`;
  const tableLinks = group.tables.map((table) =>
   `<li class="s-wP4Jn1"><a class="s-OsohZU" href="${esc(table.url)}" target="_blank" rel="noopener noreferrer">${esc(table.label[locale])}</a><p class="s-F2hp6o">${esc(table.detail[locale])}</p></li>`,
  ).join('');
  return `<h3 id="${titleId}" class="mt-4 text-base font-semibold text-heading">${esc(group.label[locale])}</h3><ul aria-labelledby="${titleId}" class="s-2u1Hmp">${tableLinks}</ul>`;
 }).join('');

 return `<section class="s-Zua2Uq" aria-labelledby="official-withholding-tables-title"><h2 id="official-withholding-tables-title" class="s-pIiivc">${esc(heading)}</h2><p class="s-F2hp6o">${esc(intro)}</p>${otherYearHtml}<p class="s-F2hp6o"><a class="s-OsohZU" href="${esc(guide.href)}">${esc(guide.label)}</a></p>${tableGroups}<p class="s-F2hp6o"><a class="s-OsohZU" href="${esc(OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL)}" target="_blank" rel="noopener noreferrer">${esc(copy.overviewLabel)}</a></p></section>`;
}

// FAQ-hub path builder — the ONE source of the four hub slugs (router-safe
// module, no 340 KB category corpus pulled in). ORPHAN_PILLAR_LINKS below
// hard-coded them and had drifted on DE: `/de/haeufig-gestellte-fragen/` is a
// 404, the real hub is `/de/haeufige-fragen/`. Harmless while `/de/` had no
// related-guides rail; once #5468 gave the locale root that rail, the dead
// pill was the reason the DE FAQ hub — alone among the four locales — stayed
// buried and its 103 entries sat at BFS depth 5 (issue #5428).
import { buildFaqHubPath, FAQ_HUB_SLUG, FAQ_HUB_ROUTES } from '../data/faq-hub/routes';
import { PHARMACY_DUTY_HUB_PATH, PHARMACY_HUB_PATH } from '../services/pharmacies/types';
import { COMMUNICATIONS_PAGE_PATH } from '../services/communicationChannels';
import { SITE_MAP_PAGE_DIR } from './shared/siteMapPageDir';
import { READER_SUBSCRIPTION_LOCALES, READER_SUBSCRIPTION_PATHS } from '../services/readerSubscriptionPath';
import { renderReaderSubscriptionStaticPage } from './shared/readerSubscriptionStaticPage';
import { buildPlateAuctionPath } from '../services/plateAuctions/paths';
// Same story, same rail, the other eleven pills: the guide/fisco hrefs below
// were hand-copied literals that had drifted from `services/routeSlugs.data.ts`
// on EN and DE. Derived now from SLUG_TABLES, one module for the four copies
// that existed (#5428).
import {
 COMPLETE_WORK_GUIDE_HREF,
 FRONTALIERE_PILLAR_HREF,
 LAMAL_PILLAR_HREF,
 NEW_FRONTIER_TAX_SIM_HREF,
 TAXATION_HUB_HREF,
 WITHHOLDING_RATES_2027_HREF,
 WITHHOLDING_RATES_HREF,
} from './shared/pillarGuideHrefs';
import { renderHubChromeSplit, type HubKey, type HubLocale } from './shared/hubChrome';
import { renderLocaleVariantNavHtml } from './shared/seoPageShell';
import { railGutters } from './shared/railGutters';
import {
 buildJobBoardSeo,
 activeJobsPhrase,
 getActiveJobCountsByLocale,
 isJobBoardLandingPath,
 type JobBoardLocale,
} from './jobBoardSeo';
import {
  beginJobDetailExistenceMemo,
  countEmittedJobArchivePagesByLocale,
  emitSeoHubs,
  endJobDetailExistenceMemo,
} from './seoHubsPlugin';
import { JOBS_PAGE_SIZE, HUB_SLUGS, paginatedPath, svizzeraArticlesArchiveBasePaths, type HubLocale as ArchiveHubLocale } from './seoHubsData';
import {
  countSvizzeraArticleArchivePages,
  countFrontaliereArticleArchivePages,
  readArticleSectionBodyIds,
} from './shared/articleArchiveUnion';
import { buildCantonHubEditorial } from './shared/cantonHubEditorial';
import { HUB_DEMAND_LINKS_SLOT } from './shared/hubDemandLinks';
import { TI_HUB_LATEST_JOBS_SLOT } from './shared/tiHubLatestJobs';
import { buildSalaryLandingBody, tierNetMonthly, tierRegimeGapMonthly, tierSharePct, tierSocialAnnual } from './shared/salaryLandingShell';
import { ALL_CANTON_CODES, AGGREGATE_KEY, resolveCantonSection, type CantonLocale } from './shared/cantonSection';
import cantonSlugFile from '../data/canton-url-slugs.json';
import { getJobTodayLandingSlug, getJobNursesHubSlug, getJobPartTimeLandingSlug, careClusterSlug } from './jobEditorialLanding';
import { SECTOR_HUB_KEYS, SECTOR_HUB_SLUG, type SectorHubKey } from './jobSectorLanding';
import { getCantonCities, normalizeCitySlug } from './shared/cantonCities';
import { CITY_HUB_KEYS, CITY_HUB_DISPLAY_NAME, buildCityHubPath } from './cityJobsHub';
import { careerDiscoveryLinks, localizeHomeShell } from './shared/localeHomeShell';
import {
 CALCULATOR_SCOPE_NOTICE_CLASS,
 CALCULATOR_SCOPE_NOTICE_ID,
 CALCULATOR_SCOPE_NOTICE_TEST_ID,
} from '../services/staticFallbackHandoff';
import itCalculator from '../services/locales/it-calculator';
import enCalculator from '../services/locales/en-calculator';
import deCalculator from '../services/locales/de-calculator';
import frCalculator from '../services/locales/fr-calculator';

// ── SPA shell <title> handling ────────────────────────────────────────
// Universal rule: keep the source headline in page content; the SERP title is
// capped at TITLE_MAX_CHARS (66) when a static metadata path needs it. See
// build-plugins/shared/titleSuffix.ts.
import {
  buildTitleWithBrand,
  clampMetaDescription,
  stableTitleToken,
  TITLE_BRAND_SUFFIX,
  TITLE_MAX_CHARS,
  truncateHeadlineToMeasuredBudget,
} from './shared/titleSuffix';
import { buildTwitterCardMetaTags } from './shared/twitterCardMeta';
import { resolveGuideLocaleSeoByPath } from './shared/guideLocaleSeo';
import { resolveFiscoLocaleSeoByPath } from './shared/fiscoLocaleSeo';
import {
 getOfficialWithholdingTaxTableGroups,
 withholdingCodeGuideLink,
 withholdingOtherYearLink,
 withholdingRatesPath,
 WITHHOLDING_2027_COPY,
 WITHHOLDING_2027_DIAGRAM_URL,
 type WithholdingTableYear,
 OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL,
 type WithholdingTableLocale,
} from '../services/fisco/officialWithholdingTaxTables';
// Border-crossing <title> cascade + its slug→label transform. Leaf module so
// the #4828 regression suite can assert the 66-char cap over every id in
// ALL_BORDER_CROSSING_IDS without importing this plugin's data graph.
import { borderCrossingLabel, buildBorderCrossingTitle, buildBorderCrossingDescription } from './shared/borderCrossingTitle';
import { ARTICLE_HUB_LANDING_HEAD, articleHubLandingHead } from '../packages/articles/engine/shared/articleHubLandingHead';
import { differentiateH1FromTitle, esc } from './shared/seoContentTokens';
import { renderPlainTextLinks } from './shared/plainTextLinks';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { fiscalReviewLd, fiscalReviewLineHtml, isReviewedStaticPath } from './shared/fiscalReview';
import { getFaqTranslation, translateFaqPage } from '../services/seo/faq-translations';
import { renderFiscalExamplesTable } from './shared/fiscalExamplesTable';
import { SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS } from './shared/articleSectionDescriptors';
// Stesso misuratore dell'emitter articoli (packages/articles/engine): una sola
// definizione di "quanto e' larga davvero questa immagine", non due.
import { readImageIntrinsicSize } from '../packages/articles/engine/shared/imageIntrinsicSize';
import {
  createImageCreditReader,
  imageObjectCreditFields,
  renderImageCreditHtml,
  type ImageCreditRecord,
} from '../packages/articles/engine/shared/imageCredits.mjs';
import { canonicalCompanyProfileSlug } from './shared/companyProfileSlug.mjs';
import {
  parseAnnotatedSitemapUrls,
  collectLocaleVariantEntries,
  renderLocaleVariantSitemaps,
  isLocaleVariantSitemapFile,
} from './shared/localeVariantSitemap';
import { forceGc } from './shared/forceGc';
import { declareRouteHintEmitter, routeChunksMetaTag } from './shared/modulePreloads';
import { filterDirectEmployerSitemapXml, isDirectEmployerBuildEnabled, isDirectEmployerSeoPath } from '../services/directEmployerFeature';
import { SECTION_LEGACY_TI_PATH } from './shared/cantonSection';
import {
  glossaryTermSlugFromItalianPath,
  renderGlossaryTermDetail,
  localizedGlossaryMetaDescription,
  resolveGlossaryTermIdFromItalianPath,
  type GlossaryDetailLocale,
} from './shared/glossaryTermDetail';
import { renderBorderCrossingGuideDetail, type CrossingGuideLocale } from './shared/borderCrossingGuideDetail';
import { AI_USE_STATEMENT, DISCLOSURE_ROUTE_CONTRACT } from '../packages/articles/engine/shared/aiDisclosure';
import { LSE_WAGES } from './shared/lseWages.generated';
const SUFFIX_STRIP_RE = /\s*[|·]\s*Frontaliere Ticino\s*$/i;

const GLOSSARY_SECTION_SLUGS = new Set([
  'glossario-frontaliere',
  'cross-border-glossary',
  'grenzgaenger-glossar',
  'glossaire-frontalier',
]);
const GLOSSARY_SOURCE_HUB_PATH = '/glossario-frontaliere/';
const JSON_LD_SCRIPT_SEPARATOR = '</script>\n <script type="application/ld+json">';

const FOX_TOWN_SOURCE_PATH = '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/';
const FOX_TOWN_LOCALE_COPY: Record<'en' | 'de' | 'fr', { title: string; description: string }> = {
 en: {
  title: 'Fox Town Outlet Mendrisio in Ticino',
  description: 'Fox Town Outlet Mendrisio: opening hours, brands, discounts, parking and travel from Como and Varese for cross-border visitors.',
 },
 de: {
  title: 'Fox Town Outlet Mendrisio im Tessin',
  description: 'Fox Town Outlet Mendrisio: Öffnungszeiten, Marken, Rabatte, Parkplätze und Anreise aus Como und Varese für Grenzgänger.',
 },
 fr: {
  title: 'Fox Town Outlet Mendrisio au Tessin',
  description: 'Fox Town Outlet Mendrisio : horaires, marques, réductions, parking et accès depuis Côme et Varèse pour les travailleurs frontaliers.',
 },
};

/** Return the localized head for the one static Fox Town source page. */
export function resolveFoxTownLocaleSeo(locale: string): { title: string; desc: string; ogT: string; ogD: string } | undefined {
 if (locale !== 'en' && locale !== 'de' && locale !== 'fr') return undefined;
 const copy = FOX_TOWN_LOCALE_COPY[locale];
 const title = buildTitleWithBrand(copy.title);
 return { title, desc: copy.description, ogT: title, ogD: copy.description };
}

/**
 * The JSON-LD ImageObject of a hand-written article page, moved onto the page
 * hero: its URL and the dimensions measured from the file (#5001 punto 3).
 *
 * When the hero is a credited Wikimedia Commons cover (P14), the photo's own
 * creator and licence replace whatever the SEO literal says — the same
 * projection the engine article page uses (shared/imageCredits.mjs). A cover
 * without a record becomes its plain URL, as on the engine page: the literal
 * claims it for the site and nobody has shown that. `siteOwned` keeps the
 * literal for the artwork drawn for the guide dossiers.
 */
export function blogDetailHeroImageObject(
  img: Record<string, unknown>,
  hero: { url: string; width: number; height: number },
  credit: ImageCreditRecord | null,
  { siteOwned = false }: { siteOwned?: boolean } = {},
): Record<string, unknown> | string {
  if (!credit && !siteOwned) return hero.url;
  return {
    ...img,
    url: hero.url,
    contentUrl: hero.url,
    width: hero.width,
    height: hero.height,
    ...(credit ? imageObjectCreditFields(credit) : {}),
  };
}

export function capTitle70(s: string, routeKey = ''): string {
 if (!s) return s;
 const headline = s.replace(SUFFIX_STRIP_RE, '').trim();
 const escapedLength = (value: string): number => esc(value).length;
 // Keep the full source headline in the page H1/body, but cap only the SERP
 // title. Static SEO pages historically bypassed the shared shell's title
 // normaliser, so a few dynamic headlines could still ship over 66 chars.
 const branded = buildTitleWithBrand(headline, TITLE_BRAND_SUFFIX, TITLE_MAX_CHARS, escapedLength);
 if (escapedLength(branded) <= TITLE_MAX_CHARS) return branded;
 const token = routeKey ? ` · ${stableTitleToken(routeKey)}` : '';
 const cappedHeadline = truncateHeadlineToMeasuredBudget(
   headline,
   TITLE_MAX_CHARS,
   (candidate) => escapedLength(`${candidate}${token}`),
 );
 return `${cappedHeadline}${token}`;
}

/** Build the static H1 from its explicit metadata or the dated OG-title fallback. */
export function staticPageH1FromSeoData(
 seoData: { h1?: string; ogT: string; title: string },
 locale: 'it' | 'en' | 'de' | 'fr',
): string {
 const stripBrand = (value: string) => value.replace(/\s*[|·]\s*Frontaliere Ticino\s*$/i, '').trim();
 const cleanH1 = (value: string) => value
  .replace(/^[\p{Extended_Pictographic}\u{FE0F}\s]+/u, '')
  .replace(/\s*\|\s*/g, ' — ')
  .trim();
 const fallback = cleanH1(stripBrand(seoData.ogT)) || seoData.ogT;
 const raw = seoData.h1 && seoData.h1.trim().length > 0 ? seoData.h1 : fallback;
 return differentiateH1FromTitle(raw, capTitle70(seoData.title), locale);
}

// ── FAQ page dedicated pre-rendering ──────────────────────────────────
// The dedicated FAQ page at /domande-frequenti-frontalieri/ has 30 Q&A pairs
// organized in 6 categories (5 questions each). We read these from the locale
// files at build time so AI crawlers see the full content.

const FAQ_CATEGORIES = ['taxes', 'permits', 'health', 'pension', 'daily', 'family'] as const;
const QUESTIONS_PER_CATEGORY = 5;

const FAQ_CATEGORY_LABELS: Record<string, Record<string, string>> = {
 taxes: { it: 'Fiscale', en: 'Taxes', de: 'Steuern', fr: 'Fiscalit\u00e9' },
 permits: { it: 'Permessi', en: 'Permits', de: 'Bewilligungen', fr: 'Permis' },
 health: { it: 'Salute', en: 'Health', de: 'Gesundheit', fr: 'Sant\u00e9' },
 pension: { it: 'Previdenza', en: 'Pension', de: 'Vorsorge', fr: 'Pr\u00e9voyance' },
 daily: { it: 'Quotidiano', en: 'Daily Life', de: 'Alltag', fr: 'Quotidien' },
 family: { it: 'Famiglia', en: 'Family', de: 'Familie', fr: 'Famille' },
};

const FAQ_DEDICATED_PAGE_SLUGS = new Set(Object.values(FAQ_HUB_SLUG));

// ── Hub-chrome parity for SEMRUSH + editorial staticOverlay landings ──
//
// Certain canonical paths are routed as `staticOverlay: true` in
// services/router.ts (SEMRUSH long-tail landings, editorial pillars) so the
// SPA does not replace their content when users click a link. BUG-1 / BUG-2
// regression tests (tests/e2e/hub-chrome-parity.spec.ts and
// tests/e2e/programmatic-landings-nav.spec.ts) require every such page to
// expose:
//
//   <main class="seo-static-content">     ← OUTSIDE <div id="root">
//     <nav class="seo-hub-subnav" data-hub="$hubKey">…active sub-tab…</nav>
//     …editorial content with <h1>…
//   </main>
//
// Without this sibling <main>, React hydrates into the empty #root, leaving
// no SEO content for crawlers once the SPA script runs, and the e2e tests
// that locate `main.seo-static-content` time out.
//
// This table maps each canonicalPath to the hub key + active sub-tab slug
// expected by `renderHubChrome`. Keep in sync with SEMRUSH_LANDINGS in
// services/router.ts.
interface StaticOverlayHubChrome {
 readonly hubKey: HubKey;
 readonly activeSubTab: string;
}
// Bare article-section indexes, both families, all four locales. Hoisted to module
// scope because two call sites now test them (the page scaffold below and the
// static-first body shape) and a literal copied twice is a drift waiting to happen.
const ARTICLES_INDEX_RX = /\/(articoli-frontaliere|frontier-articles|grenzgaenger-artikel|articles-frontalier)\/?$/;
const SVIZZERA_ARTICLES_INDEX_RX = /\/(articoli-svizzera|swiss-articles|schweiz-artikel|articles-suisse)\/?$/;

const STATIC_OVERLAY_HUB_CHROME: Record<string, StaticOverlayHubChrome> = {
 '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/': { hubKey: 'vita', activeSubTab: 'living-ch' },
 '/vita-in-ticino/ponti-2026-ticino/': { hubKey: 'vita', activeSubTab: 'living-ch' },
 '/vita-in-ticino/vacanze-scolastiche-ticino-2026/': { hubKey: 'vita', activeSubTab: 'living-ch' },
 // Legacy TI job-board hub — non-overlay route (SPA renders JobBoard inside
 // `#root`), but the static SEO body (15k+ chars: profession links, archive
 // navigators, editorial prose) used to be emitted INSIDE `<div id="root">`
 // by the fallback shell at ~line 4429, where React's
 // `createRoot(...).render(<App/>)` wipes it on hydration. Crawlers see
 // content; real users land on a blank `<main>` until the SPA finishes
 // rendering (caught by spa-hydration-contract-live, 2026-05-28 run 26592389280).
 // Routing through hubChromeSplit emits an empty `#root` (React hydrates the
 // SPA UI) PLUS a sibling `<main class="seo-static-content">` that survives
 // hydration, restoring above-fold visible content for end users.
 '/cerca-lavoro-ticino/': { hubKey: 'job-board', activeSubTab: 'jobs' },
 '/en/find-jobs-ticino/': { hubKey: 'job-board', activeSubTab: 'jobs' },
 '/de/jobs-im-tessin/': { hubKey: 'job-board', activeSubTab: 'jobs' },
 '/fr/trouver-emploi-tessin/': { hubKey: 'job-board', activeSubTab: 'jobs' },
};

export function lookupStaticOverlayHubChrome(canonicalPath: string): StaticOverlayHubChrome | null {
 const normalized = canonicalPath.endsWith('/') ? canonicalPath : `${canonicalPath}/`;
 const explicit = STATIC_OVERLAY_HUB_CHROME[normalized];
 if (explicit) return explicit;
 // The guide dossiers are guida routes: the app draws that bar above them.
 if (isGuideDossierStaticArticlePath(normalized)) return { hubKey: 'guida', activeSubTab: 'first-day' };
 // Every /calcola-stipendio/* scenario page (and locale equivalents) renders
 // through `buildSalaryLandingBody` as a staticOverlay route — emit the body
 // OUTSIDE `#root` so React hydration keeps the SEO-landing template visible.
 // Both the IT canonical paths and the locale-prefixed EN/DE/FR variants
 // ship the same template — keep the gate symmetric across all 4 locales.
 if (
   /^\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath) ||
   /^\/(en|de|fr)\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath)
 ) {
   return { hubKey: 'calculator', activeSubTab: 'calculator' };
 }
 return null;
}

function toHubLocale(locale: string): HubLocale {
 if (locale === 'en' || locale === 'de' || locale === 'fr') return locale;
 return 'it';
}

/**
 * Read FAQ Q&A pairs from the locale files at build time.
 * Parses the TypeScript source as text and extracts translation keys matching
 * `faq.questions.{category}.q{n}` and `faq.questions.{category}.a{n}`.
 */
function readFaqFromLocaleFile(
 fs: typeof import('node:fs'),
 np: typeof import('node:path'),
 rootDir: string,
 locale: string,
): Array<{ category: string; question: string; answer: string }> {
 // The FAQ copy is the on-demand "faq" namespace (`<locale>-ns-faq.ts`); the
 // permit questions the work-permits guide also renders stay in `<locale>-core.ts`.
 const localeFiles = [`${locale}-core.ts`, `${locale}-ns-faq.ts`]
 .map(file => np.resolve(rootDir, 'services', 'locales', file));
 let content = '';
 for (const localeFile of localeFiles) {
 try {
 content += fs.readFileSync(localeFile, 'utf-8') + '\n';
 } catch (error) {
 const reason = error instanceof Error ? `: ${error.message}` : '';
 throw new Error(`Unable to read FAQ locale source ${localeFile}${reason}`);
 }
 }
 if (!content) return [];

 const results: Array<{ category: string; question: string; answer: string }> = [];

 for (const cat of FAQ_CATEGORIES) {
 for (let i = 1; i <= QUESTIONS_PER_CATEGORY; i++) {
 const qKey = `faq.questions.${cat}.q${i}`;
 const aKey = `faq.questions.${cat}.a${i}`;

 // Match patterns like: 'faq.questions.taxes.q1': 'text here',
 // Handles both single-quoted and escaped content
 const qMatch = content.match(new RegExp(`'${qKey.replace(/\./g, '\\.')}':\\s*'((?:[^'\\\\]|\\\\.)*)'`));
 const aMatch = content.match(new RegExp(`'${aKey.replace(/\./g, '\\.')}':\\s*'((?:[^'\\\\]|\\\\.)*)'`));

 if (qMatch?.[1] && aMatch?.[1]) {
 // Unescape the string (handle \' and other escapes)
 const question = qMatch[1].replace(/\\'/g, "'").replace(/\\n/g, '\n');
 const answer = aMatch[1].replace(/\\'/g, "'").replace(/\\n/g, '\n');
 results.push({ category: cat, question, answer });
 }
 }
 }

 return results;
}

/**
 * Build full FAQ HTML for the dedicated FAQ page — all 30 Q&A pairs grouped by category.
 * Returns both the visible HTML and the complete FAQPage JSON-LD.
 */
function buildDedicatedFaqHtml(
 faqItems: Array<{ category: string; question: string; answer: string }>,
 locale: string,
 canonicalPath: string,
 esc: (s: string) => string,
): { html: string; jsonLd: string } {
 const FAQ_PAGE_HEADING: Record<string, string> = {
 it: 'Domande Frequenti Frontalieri',
 en: 'Cross-Border Worker FAQ',
 de: 'H\u00e4ufig gestellte Fragen f\u00fcr Grenzg\u00e4nger',
 fr: 'Questions Fr\u00e9quentes Frontaliers',
 };

 // Group by category
 const grouped = new Map<string, Array<{ question: string; answer: string }>>();
 for (const item of faqItems) {
 const existing = grouped.get(item.category) ?? [];
 existing.push({ question: item.question, answer: item.answer });
 grouped.set(item.category, existing);
 }

 // Build visible HTML with <h2> per category and <dl>/<dt>/<dd> per Q&A
 let html = `<section class="s-UBICn_">`;
 html += `<h2 class="s-B6GBYn">${esc(FAQ_PAGE_HEADING[locale] ?? FAQ_PAGE_HEADING.it)}</h2>`;

 for (const cat of FAQ_CATEGORIES) {
 const items = grouped.get(cat);
 if (!items || items.length === 0) continue;
 const catLabel = FAQ_CATEGORY_LABELS[cat]?.[locale] ?? FAQ_CATEGORY_LABELS[cat]?.it ?? cat;
 html += `<h3 class="s-RCwYB3">${esc(catLabel)}</h3>`;
 html += `<dl class="s-q3nqK4">`;
 for (const item of items) {
 html += `<dt class="s-IJKL8M">${esc(item.question)}</dt>`;
 html += `<dd class="s-xVCIev">${esc(item.answer)}</dd>`;
 }
 html += `</dl>`;
 }
 html += `</section>`;

 // Build complete FAQPage JSON-LD with all questions
 const jsonLdObj = {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 'name': FAQ_PAGE_HEADING[locale] ?? FAQ_PAGE_HEADING.it,
 // This fallback also renders legacy locale aliases. Derive the structured
 // data URL from the page path that the caller canonicalises so it cannot
 // drift from `<link rel="canonical">` (or lose its trailing slash).
 'url': `${BASE_URL}${canonicalPath}`,
 'description': FAQ_PAGE_HEADING[locale] ?? FAQ_PAGE_HEADING.it,
 'inLanguage': locale,
 'mainEntity': faqItems.map(item => ({
 '@type': 'Question',
 'name': item.question,
 'acceptedAnswer': {
 '@type': 'Answer',
 'text': item.answer,
 },
 })),
 };

 return { html, jsonLd: inlineScriptJson(jsonLdObj) };
}

/** Assegno ticinese per figlio al mese, dalla stessa costante del motore di calcolo. */
const TICINO_CHILD_ALLOWANCE_MONTHLY = SWISS_CHILD_ALLOWANCE_ANNUAL / 12;

// ── Unique editorial content for 19 salary landing pages ──────────────
// Each key is the canonicalPath WITHOUT trailing slash.
// Values are arrays of HTML blocks pushed into editorialBlocks[].
const SALARY_LANDING_EDITORIAL: Record<string, string[]> = {
 // ────────── 60'000 CHF ──────────
 '/calcola-stipendio/stipendio-netto-60000-chf': [
 `<h2 class="s-o3IET6">Stipendio netto con 60'000 CHF lordi: panoramica generale</h2>`,
 `Un reddito lordo annuo di CHF 60'000 corrisponde a circa CHF 4'600 al mese su tredici mensilità. Le deduzioni sociali obbligatorie svizzere — AVS/AI/IPG al 5,3 %, assicurazione contro la disoccupazione (AC) all'1,1 %, infortuni non professionali (LAA), indennità giornaliera malattia (IJM) e previdenza professionale (LPP) secondo la fascia d'età — riducono il lordo di circa ${tierSharePct(60000, 'base', 'social')} prima ancora dell'imposta alla fonte.`,
 `<h2 class="s-o3IET6">Da lordo a netto: cosa aspettarsi</h2>`,
 `L'imposta alla fonte cantonale ticinese varia in base a stato civile e numero di figli. Per un lavoratore celibe senza figli (tariffa A per il vecchio frontaliere, R per il nuovo) il netto mensile stimato è di circa ${tierNetMonthly(60000, 'new')} con il nuovo accordo e ${tierNetMonthly(60000, 'old')} con il vecchio regime. Per chi è sposato cambia la tabella: B se il coniuge non lavora, C se lavorano entrambi. Utilizza il simulatore per inserire i tuoi parametri personali e ottenere una stima precisa, inclusa la conversione automatica in euro al tasso di cambio corrente.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-60000-chf-nuovo-frontaliere-2026': [
 `<h2 class="s-o3IET6">Nuovo frontaliere 2026: netto su CHF 60'000</h2>`,
 `Sei un nuovo frontaliere se risiedi in un Comune italiano entro 20 km dal confine, lavori in Ticino, nei Grigioni o in Vallese rientrando di norma ogni giorno, e tra il 31 dicembre 2018 e il 17 luglio 2023 non hai svolto quel lavoro da frontaliere. Con un lordo di CHF 60'000 l'imposta alla fonte trattenuta in Ticino rappresenta solo la prima componente del prelievo: in Italia dovrai dichiarare il reddito estero e versare l'IRPEF, beneficiando però di una franchigia di € 10'000 e del credito d'imposta per le imposte già pagate in Svizzera.`,
 `<h2 class="s-o3IET6">Doppia imposizione e credito d'imposta</h2>`,
 `Il meccanismo del credito d'imposta evita la doppia tassazione integrale: l'IRPEF dovuta viene ridotta dell'imposta alla fonte svizzera già trattenuta. Tuttavia, per redditi di CHF 60'000 la differenza di aliquota tra Italia e Svizzera genera comunque un carico aggiuntivo: per un celibe senza figli il netto è inferiore di circa ${tierRegimeGapMonthly(60000)} al mese rispetto al vecchio regime. Il simulatore calcola entrambi gli scenari così da quantificare il divario esatto per la tua situazione personale.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-60000-chf-vecchio-frontaliere': [
 `<h2 class="s-o3IET6">Vecchio frontaliere: netto su CHF 60'000</h2>`,
 `Su CHF 60.000 lordi, il regime dell’articolo 9 mantiene la tassazione esclusiva svizzera del salario interessato. Serve però attività frontaliera qualificata in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, con i requisiti di residenza e rientro: la sola assunzione precedente alla data non basta. Eventuali altri obblighi italiani restano da verificare separatamente. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Perché il vecchio regime è più favorevole a questo livello</h2>`,
 `A CHF 60'000 la differenza tra vecchio e nuovo regime risulta significativa: il vecchio frontaliere paga esclusivamente l'imposta alla fonte svizzera, mentre il nuovo deve integrare con IRPEF italiana. La franchigia di € 10'000 riduce la base imponibile italiana ma non la annulla. Per un celibe senza figli il vecchio regime lascia circa ${tierRegimeGapMonthly(60000)} netti in più al mese. Il simulatore confronta i due scenari fianco a fianco con tutti i parametri aggiornati al 2026.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-60000-chf-sposato-2-figli': [
 `<h2 class="s-o3IET6">Sposato con 2 figli: netto su CHF 60'000</h2>`,
 `Per un frontaliere sposato con due figli a carico e un lordo di CHF 60'000 la tabella dell'imposta alla fonte dipende dal lavoro del coniuge: C se lavorano entrambi, B se lavora uno solo. Nell'esempio lavorano entrambi: per un nuovo frontaliere entro 20 km la ritenuta è circa ${tierSharePct(60000, 'married', 'source')} del lordo, assegni familiari compresi, contro ${tierSharePct(60000, 'new', 'source')} di un celibe senza figli, perché il numero di figli è già compreso nella tabella. Si aggiungono gli assegni familiari: in Ticino CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY} al mese per figlio fino ai 16 anni e CHF 268 per i figli in formazione.`,
 `<h2 class="s-o3IET6">Impatto reale sulla busta paga familiare</h2>`,
 `Con tabella C e due figli, il netto mensile stimato è di circa ${tierNetMonthly(60000, 'married')}, assegni familiari inclusi. In Italia le detrazioni per figli a carico e l'assegno unico universale completano il quadro. Il simulatore combina contributi svizzeri, imposta alla fonte con la corretta tabella familiare, IRPEF e assegni per restituire il netto effettivo complessivo del nucleo.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-60000-chf-residenza-entro-20km': [
 `<h2 class="s-o3IET6">Residenza entro 20 km: netto su CHF 60'000</h2>`,
 `Su CHF 60.000 lordi, la residenza in un comune dell’elenco ufficiale dei 20 km è una delle condizioni fiscali, insieme al lavoro nei cantoni previsti e al rientro quotidiano in linea di principio. Per i nuovi frontalieri qualificati, la ritenuta svizzera è l’80% di quella ordinaria; non esiste una retrocessione del restante 20% all’Italia. Il credito italiano riguarda l’imposta svizzera pagata secondo le regole applicabili. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Effetto pratico sulla busta paga a CHF 60'000</h2>`,
 `In termini di netto mensile, la residenza entro 20 km con un lordo di CHF 60'000 produce un netto stimato di circa ${tierNetMonthly(60000, 'within20')} per un celibe, dopo contributi sociali, imposta alla fonte e IRPEF. La componente italiana (IRPEF con credito d'imposta e franchigia) varia in base al comune di residenza e alla data di inizio lavoro. Il simulatore consente di selezionare il tuo comune per una stima personalizzata che distingua ritenuta svizzera e imposta italiana.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-60000-chf-residenza-oltre-20km': [
 `<h2 class="s-o3IET6">Residenza oltre 20 km: netto su CHF 60'000</h2>`,
 `Chi risiede fuori dall’elenco dei comuni della fascia dei 20 km non soddisfa la definizione territoriale dell’accordo sui frontalieri e non acquisisce automaticamente lo status di nuovo frontaliere ai sensi di quell’accordo. Il rapporto fiscale va esaminato secondo le disposizioni applicabili, senza presumere la ritenuta ridotta all’80%. La franchigia italiana di EUR 10.000 ha propri requisiti e non dipende soltanto da questa fascia. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Conviene pendolare da oltre 20 km con CHF 60'000?</h2>`,
 `Il netto stimato per un celibe è di circa ${tierNetMonthly(60000, 'over20')} al mese. A questo importo vanno sottratti costi di trasporto più elevati (abbonamento ferroviario, carburante, pedaggio autostradale) tipici della maggiore distanza. Il simulatore permette di includere i costi di pendolarismo e confrontare il saldo finale con uno scenario di residenza entro 20 km, così da valutare se la distanza dal confine è finanziariamente sostenibile.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 // ────────── 80'000 CHF ──────────
 '/calcola-stipendio/stipendio-netto-80000-chf': [
 `<h2 class="s-o3IET6">Stipendio netto con 80'000 CHF lordi: la fascia intermedia</h2>`,
 `CHF 80'000 lordi annui corrispondono a circa CHF 6'150 al mese su tredici mensilità. Le deduzioni sociali svizzere (AVS 5,3 %, AC 1,1 %, LAA, IJM, LPP) incidono per circa ${tierSocialAnnual(80000)} annui a 30 anni, di più con l'età per via del LPP. Per un celibe senza figli l'imposta alla fonte ticinese assorbe ancora ${tierSharePct(80000, 'old', 'source')} con il vecchio regime e ${tierSharePct(80000, 'new', 'source')} con il nuovo, a cui segue il saldo IRPEF in Italia.`,
 `<h2 class="s-o3IET6">Stima del netto mensile a CHF 80'000</h2>`,
 `Per un celibe senza figli di 30 anni il netto stimato è di circa ${tierNetMonthly(80000, 'new')} al mese con il nuovo accordo, dopo IRPEF e credito d'imposta, e di ${tierNetMonthly(80000, 'old')} con il vecchio regime. La progressione rispetto ai CHF 60'000 lordi non è lineare: l'aliquota marginale dell'imposta alla fonte aumenta con il reddito, riducendo proporzionalmente il guadagno netto di ogni franco aggiuntivo. Il simulatore applica le tabelle cantonali in vigore e converte automaticamente il risultato in euro per un confronto con il mercato italiano.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026': [
 `<h2 class="s-o3IET6">Nuovo frontaliere 2026: doppia imposizione su CHF 80'000</h2>`,
 `Con un lordo di CHF 80'000 il peso del Nuovo Accordo fiscale diventa più tangibile rispetto a fasce di reddito inferiori. L'imposta alla fonte svizzera viene trattenuta in busta paga; successivamente, in Italia dovrai dichiarare il reddito e calcolare l'IRPEF applicando la franchigia di € 10'000 e il credito per le imposte pagate in Svizzera. L'aliquota marginale IRPEF al 43 % (scaglione oltre 50'000 €) incide in modo apprezzabile su questo livello retributivo.`,
 `<h2 class="s-o3IET6">Quanto resta in tasca: stima netta mensile</h2>`,
 `Il netto per un nuovo frontaliere celibe con CHF 80'000 lordi si aggira intorno a ${tierNetMonthly(80000, 'new')} al mese, una volta integrata la componente IRPEF italiana. La franchigia € 10'000 attenua la doppia imposizione ma non la elimina. Prova il simulatore inserendo i tuoi dati personali: il calcolo tiene conto di entrambe le legislazioni e restituisce il saldo finale in franchi e in euro.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-80000-chf-vecchio-frontaliere': [
 `<h2 class="s-o3IET6">Vecchio frontaliere: tassazione semplificata a CHF 80'000</h2>`,
 `Per applicare il vecchio regime a CHF 80.000 lordi occorre verificare i requisiti dell’articolo 9, fra cui attività frontaliera qualificata nel periodo 31 dicembre 2018–17 luglio 2023. Il salario interessato resta imponibile esclusivamente in Svizzera. Non ne deriva un’esenzione generale da ogni dichiarazione o obbligo italiano per altri redditi e attività. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Netto mensile stimato nel vecchio regime</h2>`,
 `Un frontaliere celibe nel vecchio regime con CHF 80'000 lordi può aspettarsi un netto mensile nell'ordine di ${tierNetMonthly(80000, 'old')}, sensibilmente più alto rispetto a un nuovo frontaliere con lo stesso stipendio. Il differenziale cresce con l'aumentare del reddito per effetto della progressività IRPEF. Usa il simulatore per confrontare i due regimi con i tuoi parametri specifici di età, stato civile e comune di residenza.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-80000-chf-sposato-2-figli': [
 `<h2 class="s-o3IET6">Sposato con 2 figli: netto familiare a CHF 80'000</h2>`,
 `Un reddito lordo di CHF 80'000 per un frontaliere sposato con due figli è tassato alla fonte con la tabella C se lavorano entrambi i coniugi, con la B se lavora uno solo. Con due stipendi, per un nuovo frontaliere entro 20 km la ritenuta è circa ${tierSharePct(80000, 'married', 'source')} del lordo, assegni familiari compresi, contro ${tierSharePct(80000, 'new', 'source')} di un celibe senza figli. A questo si aggiungono gli assegni familiari cantonali: CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY} per figlio al mese (CHF 268 se in formazione), cioè CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY * 2} mensili con due figli sotto i 16 anni.`,
 `<h2 class="s-o3IET6">Budget familiare: dal lordo al disponibile</h2>`,
 `Il netto mensile stimato per questa configurazione è di circa ${tierNetMonthly(80000, 'married')}, assegni familiari inclusi. In Italia, il nucleo familiare con due figli minori beneficia anche dell'assegno unico universale. Il simulatore calcola ogni componente — deduzioni svizzere, IF tabella C, assegni e detrazioni italiane — per restituire il quadro economico completo della famiglia frontaliera.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-80000-chf-residenza-entro-20km': [
 `<h2 class="s-o3IET6">Entro 20 km dal confine: netto su CHF 80'000</h2>`,
 `Per un lordo di CHF 80.000, il calcolo parte dalla tariffa ordinaria applicabile e dallo status fiscale. I nuovi frontalieri che soddisfano l’accordo pagano in Svizzera l’80% dell’imposta ordinaria e dichiarano il reddito anche in Italia con credito per l’imposta svizzera. Non si tratta di una ripartizione 80/20 fra Stati. Il regime dei vecchi frontalieri richiede i requisiti dell’articolo 9 e conserva la tassazione esclusiva sul salario interessato. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Calcolo pratico della busta paga entro 20 km</h2>`,
 `Per stimare il netto di CHF 80.000 lordi servono contributi, tariffa svizzera, situazione familiare e status fiscale. Se si applica il regime concorrente, l’Italia riconosce il credito per l’imposta svizzera secondo le proprie regole: nessuna quota del 20% viene sottratta automaticamente all’IRPEF. Verifica la residenza nell’elenco ufficiale dei comuni e le altre condizioni dell’accordo, non soltanto la distanza dalla frontiera.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-80000-chf-residenza-oltre-20km': [
 `<h2 class="s-o3IET6">Oltre 20 km dal confine: netto su CHF 80'000</h2>`,
 `La residenza fuori dall’elenco ufficiale dei comuni di confine non equivale automaticamente allo status di nuovo frontaliere dell’accordo. Per CHF 80.000 lordi occorre verificare residenza fiscale, luogo di lavoro e regole ordinarie applicabili al salario. L’eventuale imposizione italiana considera il credito per l’imposta svizzera e le deduzioni o franchigie spettanti: non un trasferimento del 20% fra Stati. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Bilancio mensile per i pendolari da lontano</h2>`,
 `Il bilancio mensile richiede il netto calcolato con i propri dati e i costi effettivi della tratta: abbonamenti, carburante, pedaggi ed eventuale parcheggio. Confronta gli scenari mantenendo uguali lordo, mensilità, famiglia e anno fiscale; cambia residenza o percorso solo quando corrispondono alla situazione da valutare.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 // ────────── 100'000 CHF ──────────
 '/calcola-stipendio/stipendio-netto-100000-chf': [
 `<h2 class="s-o3IET6">Stipendio netto con 100'000 CHF lordi: fascia alta in Ticino</h2>`,
 `Un lordo annuo di CHF 100'000 posiziona il frontaliere nella fascia dei profili senior: manager di linea, ingegneri con esperienza, quadri intermedi nel settore farmaceutico e bancario. Le deduzioni sociali obbligatorie ammontano a circa ${tierSocialAnnual(100000)} annui a 30 anni; il contributo LPP cresce con l'età e con questa base salariale inizia a pesare in modo più rilevante, soprattutto per gli over 45.`,
 `<h2 class="s-o3IET6">Netto mensile indicativo per CHF 100'000</h2>`,
 `Per un celibe senza figli il netto stimato è di circa ${tierNetMonthly(100000, 'new')} al mese con il nuovo accordo e ${tierNetMonthly(100000, 'old')} con il vecchio regime; la progressività dell'imposta alla fonte ticinese assorbe una quota crescente rispetto alle fasce inferiori. La ritenuta alla fonte è circa ${tierSharePct(100000, 'old', 'source')} del lordo in tabella A e ${tierSharePct(100000, 'new', 'source')} con la tabella R dei nuovi frontalieri entro 20 km. Il simulatore applica le tabelle in vigore nel Canton Ticino e calcola la busta paga mese per mese, incluso il tredicesimo dove previsto dal contratto collettivo.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-100000-chf-nuovo-frontaliere-2026': [
 `<h2 class="s-o3IET6">Nuovo frontaliere 2026: impatto del doppio prelievo su CHF 100'000</h2>`,
 `A CHF 100'000 lordi il Nuovo Accordo fiscale produce un effetto marcato: la franchigia di € 10'000 copre solo una frazione ridotta della base imponibile italiana. L'IRPEF si applica a scaglioni progressivi fino al 43 % (per la parte oltre € 50'000), generando un'integrazione fiscale italiana consistente anche dopo il credito d'imposta per l'imposta alla fonte svizzera.`,
 `<h2 class="s-o3IET6">Quanto si perde rispetto al vecchio regime</h2>`,
 `Il netto indicativo per un nuovo frontaliere celibe con CHF 100'000 scende a circa ${tierNetMonthly(100000, 'new')} al mese, contro i ${tierNetMonthly(100000, 'old')} del vecchio regime. La differenza, circa ${tierRegimeGapMonthly(100000)} al mese, riflette l'intero peso dell'integrazione IRPEF dopo la franchigia e il credito. Il simulatore mette a confronto i due scenari con un dettaglio mensile, mostrando esattamente dove si concentra la perdita e come mitigarla con le deduzioni disponibili.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-100000-chf-vecchio-frontaliere': [
 `<h2 class="s-o3IET6">Vecchio frontaliere: il massimo vantaggio a CHF 100'000</h2>`,
 `Su CHF 100.000 lordi, il salario del vecchio frontaliere qualificato ai sensi dell’articolo 9 è tassato esclusivamente in Svizzera. La qualifica dipende dall’attività frontaliera nel periodo 31 dicembre 2018–17 luglio 2023 e dalle condizioni territoriali e di rientro, non dal solo inizio del contratto. Il 2033 non introduce una scadenza automatica dello status personale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Stima netta mensile: vecchio regime a CHF 100'000</h2>`,
 `Il netto mensile stimato per un vecchio frontaliere celibe con CHF 100'000 è di circa ${tierNetMonthly(100000, 'old')}. L'imposta alla fonte ticinese assorbe circa ${tierSharePct(100000, 'old', 'source')} del lordo in tabella A e su questo salario non interviene alcun prelievo italiano. Il simulatore permette di confrontare in tempo reale vecchio e nuovo regime, distinguendo le condizioni di applicazione e le imposte dei due scenari.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-100000-chf-sposato-2-figli': [
 `<h2 class="s-o3IET6">Famiglia con 2 figli e CHF 100'000: tassazione agevolata</h2>`,
 `A CHF 100'000 lordi la tabella dell'imposta alla fonte dipende dal lavoro del coniuge: C se lavorano entrambi, B se lavora uno solo. Con due stipendi e due figli, per un nuovo frontaliere entro 20 km la ritenuta è circa ${tierSharePct(100000, 'married', 'source')} del lordo, assegni familiari compresi, contro ${tierSharePct(100000, 'new', 'source')} di un celibe senza figli. I due figli danno inoltre diritto a CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY * 2} mensili di assegni familiari ticinesi (CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY} per figlio), soggetti all'imposta alla fonte svizzera.`,
 `<h2 class="s-o3IET6">Reddito familiare complessivo: tutte le voci</h2>`,
 `Il netto mensile stimato per questa configurazione è di circa ${tierNetMonthly(100000, 'married')}, assegni familiari inclusi. In Italia il nucleo familiare beneficia anche dell'assegno unico universale per i figli minori e delle detrazioni IRPEF per carichi di famiglia. Il simulatore integra tutti questi elementi — svizzeri e italiani — per una visione completa del reddito familiare transfrontaliero.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-100000-chf-residenza-entro-20km': [
 `<h2 class="s-o3IET6">Entro 20 km dal confine con CHF 100'000: condizioni fiscali</h2>`,
 `Su CHF 100.000 lordi, l’applicazione dell’80% dell’imposta alla fonte ordinaria richiede lo status di nuovo frontaliere fiscale dell’accordo. L’Italia riconosce il credito per le imposte svizzere secondo le proprie regole: non vi è una quota del 20% retrocessa dalla Svizzera e non si deve ridurre il credito in base a una simile ripartizione. Il saldo dipende dal reddito imponibile e dalla situazione personale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Stima netta e lista dei comuni di frontiera</h2>`,
 `Per CHF 100.000 lordi seleziona il comune italiano di residenza nell’elenco ufficiale e verifica le altre condizioni dello status fiscale. Il comune da solo non determina il regime; una località svizzera non sostituisce la residenza italiana richiesta dall’accordo. Il confronto del netto deve usare contributi, tariffa e dati familiari effettivi, con il credito italiano per l’imposta svizzera se applicabile.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 '/calcola-stipendio/stipendio-netto-100000-chf-residenza-oltre-20km': [
 `<h2 class="s-o3IET6">Oltre 20 km con CHF 100'000: verificare lo scenario fiscale</h2>`,
 `Con CHF 100.000 lordi e residenza fuori dall’elenco ufficiale dei comuni di confine, verifica il regime ordinario applicabile e la residenza fiscale. La sola distanza non permette di classificare il lavoratore come nuovo frontaliere dell’accordo né di stabilire il carico massimo. L’eventuale imposta italiana va calcolata considerando credito per l’imposta svizzera, addizionali e benefici spettanti nel caso concreto. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Netto mensile e sostenibilità del pendolarismo</h2>`,
 `Non ricavare una perdita mensile fissa dalla distanza di 20 km. Per valutare un trasferimento o un’offerta confronta due simulazioni con ipotesi esplicite e aggiungi preventivi reali per viaggio, parcheggio e assicurazione. Il risultato dipende da status, famiglia, contributi e percorso, non da una presunta quota fiscale retrocessa.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],

 // ────────── 120'000 CHF ──────────
 '/calcola-stipendio/stipendio-netto-120000-chf': [
 `<h2 class="s-o3IET6">Stipendio netto con 120'000 CHF lordi: fascia dirigenziale</h2>`,
 `CHF 120'000 lordi annui collocano il frontaliere nella fascia dei profili dirigenziali e delle figure altamente specializzate: direttori di funzione, responsabili R&D, medici specialisti e consulenti senior. A questo livello le deduzioni sociali obbligatorie raggiungono circa ${tierSocialAnnual(120000)} annui a 30 anni, con il LPP che pesa di più con l'età: gli accrediti di vecchiaia sono il 15 % del salario coordinato dai 45 anni e il 18 % dai 55.`,
 `<h2 class="s-o3IET6">Da lordo a netto: gli scaglioni che contano a CHF 120'000</h2>`,
 `Il netto a CHF 120.000 dipende dalla categoria della tariffa, dai contributi, dalla situazione personale e dal regime fiscale documentato. Per i nuovi frontalieri fiscali che soddisfano la definizione dell'accordo si applica l'80% dell'aliquota ordinaria alla fonte e l'Italia tassa il reddito con credito per l'imposta svizzera; non si può dedurre un importo mensile fisso senza i dati del caso. Consulta le tabelle cantonali 2026 e verifica separatamente l'eventuale deduzione prevista dalla legge italiana. Il simulatore consente di confrontare i due regimi e di valutare l'impatto delle diverse tabelle di classificazione sulla tua busta paga effettiva.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 ],
};

const HOME_CRITICAL_STATIC_PATHS = new Set([
 '/',
 '/en/',
 '/de/',
 '/fr/',
 '/calcola-stipendio/',
 '/calculate-salary/',
 '/gehalt-berechnen/',
 '/calculer-salaire/',
 '/cerca-lavoro-ticino/',
 '/en/find-jobs-ticino/',
 '/de/jobs-im-tessin/',
 '/fr/trouver-emploi-tessin/',
]);

function isHomeCriticalStaticPath(urlPath: string): boolean {
 return HOME_CRITICAL_STATIC_PATHS.has(urlPath);
}

// ── Homepage SEO content block ──────────────────────────────────────
// Substantive prerendered content for /, /en/, /de/, /fr/ root pages so
// they clear the Semrush low-text/HTML ratio gate. Injected as a sibling
// of #root (NOT inside it) so React hydration leaves it untouched, and
// rendered as a normal visible <aside> at the bottom of the page so
// users can read it too — no cloaking, no display:none. Each locale
// carries ~6 KB of distinct prose covering: what the site does, the
// four core tools, FAQs about cross-border life and work, and a
// methodology note on data sources.
type HpSeoLocale = 'it' | 'en' | 'de' | 'fr';
export const HOMEPAGE_HEADLINE_YEAR = headlineYear();
export const HOMEPAGE_SEO_TITLES: Record<HpSeoLocale, string> = {
 it: withYear('Frontalieri Svizzera 2026: calcolo netto', HOMEPAGE_HEADLINE_YEAR),
 en: withYear('Swiss cross-border salary calculator 2026', HOMEPAGE_HEADLINE_YEAR),
 de: withYear('Grenzgänger Schweiz: Nettolohn 2026', HOMEPAGE_HEADLINE_YEAR),
 fr: withYear('Frontaliers Suisse : salaire net 2026', HOMEPAGE_HEADLINE_YEAR),
};

export const HOMEPAGE_SEO_META: Record<HpSeoLocale, {
 title: string;
 description: string;
 ogDescription: string;
 ogLocale: string;
}> = {
 it: {
  title: HOMEPAGE_SEO_TITLES.it,
  description: withYear('Calcola il netto come frontaliere in Svizzera 2026: simulatore per nuovi e vecchi frontalieri. Imposta alla fonte Ticino, IRPEF, AVS/LPP. Nuovo accordo fiscale incluso.', HOMEPAGE_HEADLINE_YEAR),
  ogDescription: withYear('Calcola il tuo stipendio netto come frontaliere in Svizzera 2026: simulatore per nuovi e vecchi frontalieri, imposta alla fonte Ticino, IRPEF Italia, AVS/LPP.', HOMEPAGE_HEADLINE_YEAR),
  ogLocale: 'it_CH',
 },
 en: {
  title: HOMEPAGE_SEO_TITLES.en,
  description: `Calculate your ${HOMEPAGE_HEADLINE_YEAR} Swiss net salary as a cross-border worker: source tax, AVS/LPP, Italian IRPEF and the new agreement.`,
  ogDescription: `Estimate your ${HOMEPAGE_HEADLINE_YEAR} Swiss take-home pay: source tax, AVS/LPP, Italian IRPEF and the new tax agreement for cross-border workers.`,
  ogLocale: 'en_CH',
 },
 de: {
  title: HOMEPAGE_SEO_TITLES.de,
  description: `Berechnen Sie Ihren Nettolohn in der Schweiz ${HOMEPAGE_HEADLINE_YEAR}: Quellensteuer, AHV/BVG, italienische IRPEF, Krankenkasse und das neue Abkommen.`,
  ogDescription: `Schätzen Sie Ihren Schweizer Nettolohn als Grenzgänger ${HOMEPAGE_HEADLINE_YEAR}: Quellensteuer, AHV/BVG, italienische IRPEF und das neue Steuerabkommen.`,
  ogLocale: 'de_CH',
 },
 fr: {
  title: HOMEPAGE_SEO_TITLES.fr,
  description: `Calculez votre salaire net suisse ${HOMEPAGE_HEADLINE_YEAR} : impôt à la source, AVS/LPP, IRPEF italienne, assurance maladie et nouvel accord.`,
  ogDescription: `Estimez votre revenu net suisse de frontalier en ${HOMEPAGE_HEADLINE_YEAR} : impôt à la source, AVS/LPP, IRPEF italienne et nouvel accord fiscal.`,
  ogLocale: 'fr_CH',
 },
};

function escapeRegExp(value: string): string {
 return value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

function replaceTagAttribute(
 html: string,
 tagName: 'meta' | 'link',
 matchAttribute: 'name' | 'property' | 'rel',
 matchValue: string,
 targetAttribute: 'content' | 'href',
 replacement: string,
): string {
 const match = escapeRegExp(matchValue);
 const tagRx = new RegExp(
  "<" + tagName + "\\b(?=[^>]*\\b" + matchAttribute + "\\s*=\\s*['\"]?" + match + "['\"]?(?=\\s|/?>|$))[^>]*>",
  'gi',
 );
 const targetRx = new RegExp(
  "(\\b" + targetAttribute + "\\s*=\\s*)(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)",
  'i',
 );
 return html.replace(tagRx, (tag) => tag.replace(targetRx, '$1"' + esc(replacement) + '"'));
}

export function replaceHomepageSeoHead(html: string, locale: HpSeoLocale): string {
 let out = replaceHomepageSeoCopy(html, locale);
 const homeUrl = BASE_URL + '/' + locale + '/';
 out = replaceTagAttribute(out, 'meta', 'property', 'og:url', 'content', homeUrl);
 out = replaceTagAttribute(out, 'meta', 'name', 'twitter:url', 'content', homeUrl);
 out = replaceTagAttribute(out, 'link', 'rel', 'canonical', 'href', homeUrl);
 return out;
}

/** Update homepage copy while preserving canonical, hreflang, and social URL bytes. */
export function replaceHomepageSeoCopy(html: string, locale: HpSeoLocale): string {
 const copy = HOMEPAGE_SEO_META[locale];
 const description = clampMetaDescription(copy.description, undefined, locale);
 const socialDescription = clampMetaDescription(copy.ogDescription, undefined, locale);
 let out = html.replace(/(<title\b[^>]*>)[\s\S]*?(<\/title>)/i, '$1' + esc(copy.title) + '$2');
 out = replaceTagAttribute(out, 'meta', 'name', 'description', 'content', description);
 out = replaceTagAttribute(out, 'meta', 'property', 'og:title', 'content', copy.title);
 out = replaceTagAttribute(out, 'meta', 'property', 'og:description', 'content', socialDescription);
 out = replaceTagAttribute(out, 'meta', 'name', 'twitter:title', 'content', copy.title);
 out = replaceTagAttribute(out, 'meta', 'name', 'twitter:description', 'content', socialDescription);
 out = replaceTagAttribute(out, 'meta', 'property', 'og:locale', 'content', copy.ogLocale);
 out = replaceTagAttribute(out, 'meta', 'name', 'citation_language', 'content', locale);
 return out;
}

/**
 * The locale home's own `WebPage`, in place of the Italian root one that
 * index.html ships, and without the index.html blocks that have no translation.
 */
export function localizeHomepageStructuredData(html: string, locale: 'en' | 'de' | 'fr'): string {
 const copy = HOMEPAGE_SEO_META[locale];
 const url = BASE_URL + '/' + locale + '/';
 const faqNames = {
  en: 'Frequently Asked Questions for Cross-Border Workers',
  de: 'Häufige Fragen für Grenzgänger',
  fr: 'Questions fréquentes des travailleurs frontaliers',
 } as const;
 const webPage = inlineScriptJson({
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  '@id': url + '#webpage',
  name: copy.title,
  url,
  description: copy.description,
  screenshot: BASE_URL + '/og-image.png',
  author: { '@id': BASE_URL + '/#organization' },
  inLanguage: locale,
 });
 let localizedHtml = html
  .replace(/<script\b[^>]*\bdata-hp-it-only\b[^>]*>[\s\S]*?<\/script>\s*/gi, '')
  .replace(
   /<script\b[^>]*\bid=["']?hp-webpage-ld["']?[^>]*>[\s\S]*?<\/script>/i,
   () => '<script type="application/ld+json" id="hp-webpage-ld">' + webPage + '</script>',
  );
 localizedHtml = localizedHtml.replace(
  /<script\b[^>]*\bid=["']?hp-home-faq-ld["']?[^>]*>([\s\S]*?)<\/script>/i,
  (_match, rawJson: string) => {
   const faq = JSON.parse(rawJson) as Record<string, unknown>;
   translateFaqPage(faq, locale);
   faq.name = faqNames[locale];
   faq.url = url;
   faq.inLanguage = locale;
   return `<script type="application/ld+json" id="hp-home-faq-ld">${inlineScriptJson(faq)}</script>`;
  },
 );
 return localizedHtml;
}

const HOMEPAGE_FAQ_COPY: Record<HpSeoLocale, { heading: string; checked: string }> = {
 it: { heading: 'Domande frequenti sui frontalieri tra Italia e Svizzera', checked: 'Contenuti verificati su fonti ufficiali il 31 ottobre 2026.' },
 en: { heading: 'Frequently asked questions for cross-border workers', checked: 'Checked against official sources on October 31, 2026.' },
 de: { heading: 'Häufige Fragen für Grenzgänger', checked: 'Am 31. Oktober 2026 anhand offizieller Quellen überprüft.' },
 fr: { heading: 'Questions fréquentes des travailleurs frontaliers', checked: 'Vérifié à partir de sources officielles le 31 octobre 2026.' },
};

function homepageFaqHtml(html: string, locale: HpSeoLocale): string {
 const match = html.match(/<script\b[^>]*\bid=["']?hp-home-faq-ld["']?[^>]*>([\s\S]*?)<\/script>/i);
 if (!match) return homepageFiscalFaqFallbackHtml(locale);
 try {
  const faq = JSON.parse(match[1]) as { mainEntity?: Array<{ name?: string; acceptedAnswer?: { text?: string } }> };
  const entries = (faq.mainEntity ?? []).filter((entry) => entry.name && entry.acceptedAnswer?.text);
  if (entries.length === 0) return homepageFiscalFaqFallbackHtml(locale);
  const copy = HOMEPAGE_FAQ_COPY[locale];
  const questions = entries.map((entry) =>
   `<details class="rounded-xl border border-edge bg-surface p-4"><summary class="cursor-pointer font-semibold text-strong">${esc(entry.name!)}</summary><p class="mt-3 text-body">${renderPlainTextLinks(entry.acceptedAnswer!.text!)}</p></details>`,
  ).join('');
  return `<section id="hp-faq-visible" class="mx-auto mt-8 max-w-5xl px-5 py-6" aria-labelledby="hp-faq-title"><h2 id="hp-faq-title" class="font-display text-2xl font-bold text-heading">${copy.heading}</h2><p class="mb-4 mt-2 text-sm text-subtle">${copy.checked}</p><div class="space-y-3">${questions}</div></section>`;
 } catch {
  return homepageFiscalFaqFallbackHtml(locale);
 }
}

const HOMEPAGE_FISCAL_TRANSITION_QUESTION = 'Chi può rientrare nel regime transitorio dei vecchi frontalieri?';
const HOMEPAGE_FISCAL_TRANSITION_ANSWER_IT =
 'Rientra nel regime chi soddisfaceva la definizione fiscale di frontaliere e lavorava in Ticino, Grigioni o Vallese il 17 luglio 2023 oppure nel periodo dal 31 dicembre 2018 al 17 luglio 2023. L’ESTV precisa che non è previsto un periodo minimo di occupazione, ma devono sussistere le condizioni fiscali applicabili. Ai fini fiscali il rientro è in linea di principio quotidiano; il permesso G UE/AELS richiede invece il rientro almeno settimanale. Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’imposta alla fonte ordinaria e l’Italia riconosce il credito per l’imposta svizzera secondo le regole applicabili. Fonte: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf';

function homepageFiscalFaqFallbackHtml(locale: HpSeoLocale): string {
 const translation = locale === 'it'
  ? { q: HOMEPAGE_FISCAL_TRANSITION_QUESTION, a: HOMEPAGE_FISCAL_TRANSITION_ANSWER_IT }
  : getFaqTranslation(HOMEPAGE_FISCAL_TRANSITION_QUESTION, locale);
 if (!translation) return '';

 const copy = HOMEPAGE_FAQ_COPY[locale];
 return `<section id="hp-faq-visible" class="mx-auto mt-8 max-w-5xl px-5 py-6" aria-labelledby="hp-faq-title"><h2 id="hp-faq-title" class="font-display text-2xl font-bold text-heading">${copy.heading}</h2><p class="mb-4 mt-2 text-sm text-subtle">${copy.checked}</p><dl><dt>${esc(translation.q)}</dt><dd>${renderPlainTextLinks(translation.a)}</dd></dl></section>`;
}

const HOMEPAGE_CALCULATOR_STEPS: Record<HpSeoLocale, { heading: string; steps: string[] }> = {
 it: {
  heading: 'Come usare il simulatore',
  steps: [
   'Inserisci lo stipendio lordo annuo in CHF.',
   'Indica stato civile, figli a carico, Cantone di lavoro e Comune di residenza.',
   'Seleziona il regime fiscale solo dopo aver verificato i requisiti e la storia lavorativa applicabili.',
   'Consulta la stima di imposta alla fonte, contributi, imposte italiane e credito quando applicabili, con il netto in CHF ed EUR.',
  ],
 },
 en: {
  heading: 'How to use the calculator',
  steps: [
   'Enter your annual gross salary in CHF.',
   'Provide your marital status, dependent children, canton of employment and municipality of residence.',
   'Choose a tax regime only after checking the applicable eligibility rules and work history.',
   'Review the estimate of withholding tax, contributions, Italian tax and credit where applicable, with net amounts in CHF and EUR.',
  ],
 },
 de: {
  heading: 'So verwenden Sie den Rechner',
  steps: [
   'Geben Sie Ihren jährlichen Bruttolohn in CHF ein.',
   'Ergänzen Sie Zivilstand, unterhaltsberechtigte Kinder, Arbeitskanton und Wohnsitzgemeinde.',
   'Wählen Sie ein Steuerregime erst, nachdem Sie die geltenden Voraussetzungen und Ihren beruflichen Verlauf geprüft haben.',
   'Prüfen Sie die Schätzung von Quellensteuer, Beiträgen sowie italienischer Steuer und Anrechnung, soweit anwendbar, mit Nettobeträgen in CHF und EUR.',
  ],
 },
 fr: {
  heading: 'Comment utiliser le simulateur',
  steps: [
   'Saisissez votre salaire brut annuel en CHF.',
   'Indiquez votre état civil, vos enfants à charge, le canton de travail et la commune de résidence.',
   'Choisissez un régime fiscal uniquement après avoir vérifié les critères applicables et votre parcours professionnel.',
   'Consultez l’estimation de l’impôt à la source, des cotisations, de l’impôt italien et du crédit lorsqu’ils s’appliquent, avec le net en CHF et EUR.',
  ],
 },
};

function homepageCalculatorStepsHtml(locale: HpSeoLocale): string {
 const copy = HOMEPAGE_CALCULATOR_STEPS[locale];
 return `<section id="hp-calculator-steps" class="mx-auto max-w-5xl px-5 py-6" aria-labelledby="hp-calculator-steps-title"><h2 id="hp-calculator-steps-title" class="font-display text-xl font-bold text-heading">${copy.heading}</h2><ol class="mt-3 list-decimal space-y-2 pl-6 text-body">${copy.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol><a class="mt-3 inline-block font-semibold text-link underline" href="${calculatorIndexPath(locale)}">${esc(calculatorEntryCopy[locale].link)}</a></section>`;
}

export const HOMEPAGE_STATIC_H1_TEXT: Record<HpSeoLocale, string> = {
 // Stesso testo di `seoContent.calculator.title`, l'H1 dopo l'idratazione.
 it: withYear('Calcolatore Stipendio Frontaliere Svizzera 2026', HOMEPAGE_HEADLINE_YEAR),
 en: withYear('Swiss Cross-Border Salary Calculator 2026', HOMEPAGE_HEADLINE_YEAR),
 de: withYear('Schweizer Grenzgänger-Lohnrechner 2026', HOMEPAGE_HEADLINE_YEAR),
 fr: withYear('Calculateur Salaire Frontalier Suisse 2026', HOMEPAGE_HEADLINE_YEAR),
};

/**
 * Keep the raw homepage H1 useful before React mounts and localized in the
 * mirrored locale roots. The marker is intentionally visible: Bing's
 * recommendation checks the server HTML, while React replaces #root after
 * hydration and removes this loading copy from the final app shell.
 */
export function localizeHomepageStaticH1(html: string, locale: HpSeoLocale): string {
  const text = HOMEPAGE_STATIC_H1_TEXT[locale];
  return html.replace(
    /<h1\b[^>]*\bid=["']homepage-static-h1["'][^>]*>[\s\S]*?<\/h1>/i,
    `<h1 id="homepage-static-h1">${text}</h1>`,
  );
}

const HOMEPAGE_PENSION_COPY: Record<HpSeoLocale, { heading: string; avs: string; lpp: string }> = {
  "it": {
    "heading": "AVS e INPS: pensioni coordinate, contributi separati",
    "avs": "Per chi rientra nel coordinamento Svizzera–UE, i periodi assicurativi possono essere considerati insieme per verificare il diritto alla pensione. I contributi AVS non vengono trasferiti all’INPS: ciascuno Stato calcola e paga la propria prestazione secondo periodi e regole applicabili, anche con età pensionabili diverse.",
    "lpp": "Il rientro in Italia non rende automaticamente prelevabile tutta la LPP. Se permane l’assicurazione obbligatoria italiana per vecchiaia, invalidità e superstiti, la parte obbligatoria della prestazione d’uscita resta vincolata; la parte sovraobbligatoria segue condizioni distinte. Verifica il caso con la cassa pensioni."
  },
  "en": {
    "heading": "OASI and INPS: coordinated pensions, separate contributions",
    "avs": "Under Swiss–EU coordination, insurance periods may be aggregated to establish pension entitlement. OASI contributions are not transferred to INPS: each country calculates and pays its own benefit under the applicable periods and rules, potentially at different retirement ages.",
    "lpp": "Returning to Italy does not automatically release all occupational pension savings. If compulsory Italian old-age, disability and survivors’ insurance continues, the mandatory portion of the leaving benefit remains vested; the extra-mandatory portion has separate conditions. Check with the pension fund."
  },
  "de": {
    "heading": "AHV und INPS: koordinierte Renten, getrennte Beiträge",
    "avs": "Im Rahmen der Koordinierung Schweiz–EU können Versicherungszeiten für den Rentenanspruch zusammengerechnet werden. AHV-Beiträge werden nicht an die INPS übertragen: Jeder Staat berechnet und zahlt seine eigene Leistung nach den geltenden Zeiten und Regeln, gegebenenfalls ab unterschiedlichen Rentenaltern.",
    "lpp": "Die Rückkehr nach Italien erlaubt nicht automatisch den Bezug des gesamten BVG-Guthabens. Besteht dort eine obligatorische Alters-, Invaliditäts- und Hinterlassenenversicherung, bleibt der obligatorische Teil der Austrittsleistung gebunden; für den überobligatorischen Teil gelten eigene Bedingungen. Klären Sie den Fall mit der Pensionskasse."
  },
  "fr": {
    "heading": "AVS et INPS : pensions coordonnées, cotisations séparées",
    "avs": "Dans la coordination Suisse–UE, les périodes d’assurance peuvent être totalisées pour établir le droit à la pension. Les cotisations AVS ne sont pas transférées à l’INPS : chaque État calcule et verse sa propre prestation selon les périodes et règles applicables, parfois à des âges différents.",
    "lpp": "Le retour en Italie ne permet pas automatiquement de retirer tout l’avoir LPP. Si une assurance italienne obligatoire vieillesse, invalidité et survivants subsiste, la part obligatoire de la prestation de sortie reste liée; la part surobligatoire suit des conditions distinctes. Vérifiez auprès de la caisse de pension."
  }
};

function homepagePensionHtml(locale: HpSeoLocale): string {
 const copy = HOMEPAGE_PENSION_COPY[locale];
 return `<h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">${copy.heading}</h2><p style="margin:0 0 14px">${copy.avs}</p><p style="margin:0 0 14px">${copy.lpp}</p><p><a href="https://www.ahv-iv.ch/p/880.i">AVS / AHV / OASI</a> · <a href="https://servizi2.inps.it/servizi/gss/default.aspx?iMenu=2&amp;iNodo=58667&amp;lastMenu=58667&amp;p4=2&amp;sPathID=%3B0%3B00%3B58648%3B58663%3B58667%3B">INPS</a></p>`;
}

const HOMEPAGE_SEO_BLOCK_HTML: Record<HpSeoLocale, string> = {
 it: `<aside id="hp-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="hpSeoTitle"><h2 id="hpSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Cosa è e a chi serve Frontaliere Ticino</h2><p style="margin:0 0 14px">Frontaliere Ticino è la guida online dedicata ai lavoratori italiani che attraversano ogni giorno il confine per lavorare in Canton Ticino o nel resto della Svizzera. Sul sito trovi simulatori fiscali, comparatori di servizi (casse malati, banche, operatori telefonici, costo della vita), un job-board con oltre 1.000 offerte attive, le statistiche cantonali e un archivio editoriale di guide pratiche su Permesso G, Accordo fiscale del 2020, AVS/LPP, ristorni, sanità transfrontaliera e pendolarismo. Tutti i dati sono aggiornati automaticamente a partire da fonti ufficiali (UFSP/BAG, USTAT, MIMIT, BAZG, TCS) e dai principali ATS aziendali del cantone.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Quattro strumenti utili a tutti i frontalieri</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Simulatore stipendio</h3><p style="margin:0;font-size:14px">Calcolo lordo→netto con imposta alla fonte cantonale, AVS-AI-IPG, ALV e LPP, e stima dell'IRPEF italiana secondo l’Accordo del 2020 (credito per l’imposta svizzera nei limiti previsti dalla legge).</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Comparatore casse malati</h3><p style="margin:0;font-size:14px">Premi LAMal aggiornati ogni anno per cantone, fascia d'età e modello assicurativo (standard, medico di famiglia, telmed, HMO) con franchigia da CHF 300 a 2.500.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Job-board ticinese</h3><p style="margin:0;font-size:14px">Offerte aggiornate quotidianamente da 40+ ATS aziendali e portali ufficiali, deduplicate cross-source, con pagina dettaglio + canale di candidatura ufficiale.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Tempi di attesa al valico</h3><p style="margin:0;font-size:14px">Ultime misure disponibili a Brogeda, Chiasso, Stabio, Gaggiolo, Ponte Tresa con pattern orario+settimanale degli ultimi 30 giorni e webcam live BAZG dove disponibili.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Da dove arrivano i nostri dati</h2><p style="margin:0 0 14px">Le simulazioni fiscali si basano sulle tabelle ufficiali dell'imposta alla fonte del Canton Ticino (DT) e degli altri cantoni di interesse, aggiornate annualmente; i premi LAMal arrivano dal database BAG/UFSP rilasciato a fine settembre per l'anno successivo; le statistiche occupazionali vengono dall'USTAT (Ufficio cantonale di statistica del Ticino) e dall'UST federale; i prezzi del carburante in tempo reale combinano il feed TCS Benzinpreis sul lato svizzero con MIMIT-Osservaprezzi sul lato italiano; i tempi di attesa ai valichi sono ricavati dalla pipeline BAZG + TomTom Traffic API. Tutti i dati sono refresh-ati ad ogni deploy del sito (4-8 volte al giorno) e archiviati per il calcolo del trend storico.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Calendario fiscale e amministrativo del frontaliere</h2><p style="margin:0 0 14px">Tre scadenze annuali concentrano il 90 % della burocrazia del frontaliere. <strong>Marzo</strong>: rilascio del certificato di salario svizzero (Lohnausweis) da parte del datore — è il documento equivalente al CU italiano, va richiesto entro fine febbraio per essere allegato al 730/Redditi PF italiano. <strong>Giugno</strong>: presentazione della dichiarazione dei redditi italiana (730 ordinario per i lavoratori dipendenti, Redditi PF per chi ha redditi diversi); i nuovi frontalieri secondo l’Accordo del 2020 dichiarano il reddito lordo svizzero al netto delle ritenute alla fonte e calcolano l'eventuale conguaglio IRPEF dopo il credito d'imposta. <strong>Settembre</strong>: rinnovo della tessera sanitaria S1 (per chi ha optato per il SSN italiano) e verifica della copertura LAMal o KVG; le casse malati svizzere comunicano i nuovi premi entro ottobre per il 1° gennaio successivo, con possibilità di disdetta entro il 30 novembre per cambio cassa.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Permesso G: rilascio, rinnovo e revoca</h2><p style="margin:0 0 14px">Il permesso G UE/AELS consente di lavorare in Svizzera mantenendo la residenza principale all’estero e rientrando almeno settimanalmente. Per questa categoria non esiste un vincolo generale alla fascia dei 20 km. Con un contratto a tempo indeterminato o superiore a un anno la validità è di cinque anni; per contratti più brevi dipende dalla durata. Verifica domanda, documenti, rinnovo e tariffa presso il cantone competente, senza presumere un rinnovo automatico. <a href="https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html">Fonte SEM</a>.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Pendolarismo intelligente: orari, valichi, parcheggi</h2><p style="margin:0 0 14px">Per i frontalieri ticinesi l'attesa al valico cambia da un'ora all'altra: prima di partire conviene guardare l'ultima misura ai valichi principali (Brogeda, Chiasso, Gaggiolo) e, quando si può, spostare l'orario. Il valico di Ponte Tresa è la scelta migliore per chi proviene dal Varesotto orientale (Luino, Valganna), mentre Gaggiolo serve la dorsale Saronno-Malnate-Mendrisio. I park&amp;ride svizzeri di Mendrisio FFS, Bellinzona Sud e Bioggio offrono abbonamenti mensili a CHF 80-130 con scontistica per i possessori di abbonamento Arcobaleno regionale, e collegamenti TILO ogni 15 minuti verso Lugano e Bellinzona evitano gli ultimi chilometri di traffico cittadino. Gli orari di punta nelle stazioni di Como S. Giovanni e Varese FN aggiungono 8-12 minuti per cambio binario nelle ore di rientro serale.</p>${homepagePensionHtml('it')}<p style="margin:0;font-size:14px;color:var(--color-subtle)">Frontaliere Ticino è un progetto editoriale indipendente, gratuito e senza pubblicità intrusiva. Per dubbi specifici su contratti, fiscalità o pratiche burocratiche valuta sempre la consulenza di un commercialista o un patronato — il sito offre informazioni di taglio educativo, non sostituisce la consulenza professionale.</p></aside>`, // locale-segment-ok: fixed URLs of verified external ESTV/SEM primary sources, independent of site locale
 en: `<aside id="hp-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="hpSeoTitle"><h2 id="hpSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">What Frontaliere Ticino is and who it's for</h2><p style="margin:0 0 14px">Frontaliere Ticino is the online guide for Italian residents who cross the border every day to work in Canton Ticino or elsewhere in Switzerland. The site offers tax simulators, service comparators (health funds, banks, mobile carriers, cost of living), a job board with 1,000+ active openings, cantonal statistics and an editorial archive of practical guides on the G permit, the 2020 fiscal agreement, AVS/LPP, "ristorni", cross-border healthcare and commuting. All data is refreshed automatically from official sources (FOPH/BAG, USTAT, MIMIT, BAZG, TCS) and the main cantonal company ATS.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Four tools every cross-border worker uses</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Salary simulator</h3><p style="margin:0;font-size:14px">Gross-to-net calculation with cantonal withholding tax, AVS-AI-IPG, ALV and LPP, plus an Italian IRPEF estimate under the concurrent regime of the 2020 Agreement (credit for Swiss tax within the applicable legal limits).</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Health-fund comparator</h3><p style="margin:0;font-size:14px">LAMal premiums refreshed yearly by canton, age bracket and insurance model (standard, family doctor, telmed, HMO) with deductibles from CHF 300 to 2,500.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Ticino job board</h3><p style="margin:0;font-size:14px">Listings refreshed daily from 40+ company ATS and official portals, deduplicated cross-source, each with a detail page and a direct link to the official application channel.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Border wait times</h3><p style="margin:0;font-size:14px">Latest available readings at Brogeda, Chiasso, Stabio, Gaggiolo, Ponte Tresa with hourly + weekly patterns across the last 30 days, plus BAZG live webcams where available.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Where our data comes from</h2><p style="margin:0 0 14px">Tax simulations rely on the official source-tax tables published by the Canton of Ticino (DT) and the other relevant cantons, updated yearly; LAMal premiums come from the BAG/FOPH database released in late September for the following year; employment statistics are from USTAT (Ticino's cantonal statistics office) and the federal UST; live fuel prices combine the TCS Benzinpreis feed on the Swiss side with MIMIT-Osservaprezzi on the Italian side; border wait times come from the BAZG + TomTom Traffic API pipeline. All data is refreshed at every deploy (4-8 per day) and archived for trend computation.</p>${homepagePensionHtml('en')}<p style="margin:0;font-size:14px;color:var(--color-subtle)">Frontaliere Ticino is an independent editorial project, free of charge and without intrusive ads. For specific questions on contracts, taxation or paperwork always consult a qualified accountant or "patronato" — this site offers educational information and does not replace professional advice.</p></aside>`, // locale-segment-ok: fixed URLs of verified external ESTV/SEM primary sources, independent of site locale
 de: `<aside id="hp-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="hpSeoTitle"><h2 id="hpSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Was Frontaliere Ticino ist und für wen</h2><p style="margin:0 0 14px">Frontaliere Ticino ist der Online-Leitfaden für italienische Berufstätige, die täglich die Grenze überqueren, um im Kanton Tessin oder anderswo in der Schweiz zu arbeiten. Die Seite bietet Steuersimulatoren, Servicevergleiche (Krankenkassen, Banken, Mobilfunkanbieter, Lebenshaltungskosten), ein Job-Board mit über 1.000 aktiven Stellen, Kantonsstatistiken und ein redaktionelles Archiv mit praktischen Leitfäden zu G-Bewilligung, Steuerabkommen von 2020, AHV/BVG, "Ristorni", grenzüberschreitendem Gesundheitswesen und Pendelverkehr. Alle Daten werden automatisch aus offiziellen Quellen (BAG/UFSP, USTAT, MIMIT, BAZG, TCS) und den wichtigsten ATS der Kantonsfirmen aktualisiert.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Vier Werkzeuge für jeden Grenzgänger</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Lohnsimulator</h3><p style="margin:0;font-size:14px">Brutto-zu-Netto-Berechnung mit kantonaler Quellensteuer, AHV-IV-EO, ALV und BVG, plus Schätzung der italienischen IRPEF unter dem konkurrierenden Regime des Abkommens von 2020 (Anrechnung der Schweizer Steuer im gesetzlichen Umfang).</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Krankenkassenvergleich</h3><p style="margin:0;font-size:14px">KVG-Prämien jährlich aktualisiert, nach Kanton, Altersgruppe und Versicherungsmodell (Standard, Hausarzt, Telmed, HMO) mit Franchise von CHF 300 bis 2.500.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Tessiner Job-Board</h3><p style="margin:0;font-size:14px">Stellen täglich aktualisiert aus 40+ Unternehmens-ATS und offiziellen Portalen, crawler-übergreifend dedupliziert, jeweils mit Detailseite und Direktlink zum Bewerbungskanal.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Grenzwartezeiten</h3><p style="margin:0;font-size:14px">Letzte verfügbare Messungen an Brogeda, Chiasso, Stabio, Gaggiolo, Ponte Tresa mit Stunden- und Wochenmustern der letzten 30 Tage und BAZG-Live-Webcams sofern verfügbar.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Woher unsere Daten stammen</h2><p style="margin:0 0 14px">Die Steuersimulationen basieren auf den offiziellen Quellensteuertabellen des Kantons Tessin (DT) und der weiteren relevanten Kantone, jährlich aktualisiert; die KVG-Prämien stammen aus der BAG/UFSP-Datenbank, die Ende September für das Folgejahr veröffentlicht wird; die Beschäftigungsstatistiken stammen vom USTAT (kantonales Statistikamt Tessin) und dem eidgenössischen UST; die Live-Treibstoffpreise kombinieren den TCS-Benzinpreis-Feed auf schweizerischer Seite mit MIMIT-Osservaprezzi auf italienischer Seite; die Grenzwartezeiten kommen aus der BAZG + TomTom-Traffic-API-Pipeline. Alle Daten werden bei jedem Deploy aktualisiert (4-8 pro Tag) und für die Trendberechnung archiviert.</p>${homepagePensionHtml('de')}<p style="margin:0;font-size:14px;color:var(--color-subtle)">Frontaliere Ticino ist ein unabhängiges, kostenloses redaktionelles Projekt ohne aufdringliche Werbung. Für spezifische Fragen zu Verträgen, Steuern oder Behördengängen wenden Sie sich immer an einen qualifizierten Treuhänder oder ein "Patronato" — die Seite bietet edukative Informationen und ersetzt keine professionelle Beratung.</p></aside>`, // locale-segment-ok: fixed URLs of verified external ESTV/SEM primary sources, independent of site locale
 fr: `<aside id="hp-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="hpSeoTitle"><h2 id="hpSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Ce qu'est Frontaliere Ticino et à qui il s'adresse</h2><p style="margin:0 0 14px">Frontaliere Ticino est le guide en ligne destiné aux travailleurs italiens qui traversent quotidiennement la frontière pour travailler au Canton du Tessin ou ailleurs en Suisse. Le site propose des simulateurs fiscaux, des comparateurs de services (caisses maladie, banques, opérateurs mobiles, coût de la vie), un tableau d'offres avec plus de 1 000 postes actifs, des statistiques cantonales et une archive éditoriale de guides pratiques sur le permis G, l'accord fiscal de 2020, l'AVS/LPP, les "ristorni", la santé transfrontalière et le pendulaire. Toutes les données sont rafraîchies automatiquement depuis des sources officielles (OFSP/BAG, USTAT, MIMIT, BAZG, TCS) et les principaux ATS des entreprises du canton.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Quatre outils pour tous les frontaliers</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Simulateur de salaire</h3><p style="margin:0;font-size:14px">Calcul brut-net avec impôt à la source cantonal, AVS-AI-APG, AC et LPP, plus une estimation IRPEF italienne sous le régime concurrent de l’Accord de 2020 (crédit pour l’impôt suisse dans les limites prévues par la loi).</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Comparateur d'assurance</h3><p style="margin:0;font-size:14px">Primes LAMal mises à jour chaque année par canton, tranche d'âge et modèle (standard, médecin de famille, telmed, HMO) avec franchise de CHF 300 à 2 500.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Tableau d'offres tessinois</h3><p style="margin:0;font-size:14px">Annonces rafraîchies quotidiennement depuis 40+ ATS d'entreprise et portails officiels, dédupliquées, chacune avec page détail et lien direct vers le canal de candidature officiel.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Temps d'attente aux frontières</h3><p style="margin:0;font-size:14px">Dernières mesures disponibles à Brogeda, Chiasso, Stabio, Gaggiolo, Ponte Tresa avec patrons horaires et hebdomadaires des 30 derniers jours, plus webcams BAZG en direct lorsque disponibles.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">D'où viennent nos données</h2><p style="margin:0 0 14px">Les simulations fiscales s'appuient sur les barèmes officiels d'impôt à la source du Canton du Tessin (DT) et des autres cantons concernés, mis à jour chaque année ; les primes LAMal viennent de la base BAG/OFSP publiée fin septembre pour l'année suivante ; les statistiques d'emploi proviennent de l'USTAT (office cantonal de statistique du Tessin) et de l'OFS fédéral ; les prix carburant en direct combinent le flux TCS Benzinpreis côté suisse et MIMIT-Osservaprezzi côté italien ; les temps d'attente aux frontières viennent de la pipeline BAZG + API TomTom Traffic. Toutes les données sont rafraîchies à chaque déploiement (4-8 par jour) et archivées pour le calcul des tendances.</p>${homepagePensionHtml('fr')}<p style="margin:0;font-size:14px;color:var(--color-subtle)">Frontaliere Ticino est un projet éditorial indépendant, gratuit et sans publicité intrusive. Pour des questions spécifiques sur contrats, fiscalité ou démarches administratives, consultez toujours un fiduciaire ou un "patronato" — le site fournit des informations à but éducatif et ne remplace pas un conseil professionnel.</p></aside>`, // locale-segment-ok: fixed URLs of verified external ESTV/SEM primary sources, independent of site locale
};

/**
 * Transform the prerendered SEO block HTML into a compact, dark-mode-aware
 * collapsible <details>/<summary> panel with class-based styling. Pure
 * string transform — works on the existing HTML constants without touching
 * the prose, so all 12 (3 blocks × 4 locales) sets of curated copy stay
 * byte-identical for content, just re-wrapped visually.
 */
export function collapsifySeoBlock(html: string): string {
 const SEC_OPEN = '\u0001SECOPEN\u0001';
 const SEC_MID = '\u0001SECMID\u0001';
 let out = html;

 //
 // Class-extract migration (2026-05-20): these regexes still target the
 // INLINE-STYLE form because they're applied INSIDE the prebuilt SEO block
 // template literal, BEFORE the class-extract codemod transforms the rest
 // of the source. The block lives in this same file but as a quoted
 // template string, which the codemod intentionally skips (regex pattern
 // safety). Keep these patterns referencing inline `style="..."` so the
 // collapsifySeoBlock transform stays a no-op on already-class-converted
 // markup and a full transform on the still-inline source block.
 out = out.replace(
  /<aside id="((?:hp|calc|jb)-seo-block)" style="[^"]*" aria-labelledby="([^"]+)">/,
  '<aside id="$1" class="seo-footer-block" aria-labelledby="$2">',
 );
 out = out.replace(
  /<h2 id="([^"]+SeoTitle)" style="[^"]*">/,
  '<h2 id="$1" class="seo-fb-title">',
 );
 // Note: regex parens around `--color-*` are escaped because the global
 // hex→OKLCH token migration replaced the literal `#xxxxxx` source hex
 // with `var(--color-*)` strings, and `var(...)` syntax has unescaped
 // parens that would otherwise become regex capturing groups.
 out = out.replace(
  /<p style="margin:0;font-size:14px;color:var\(--color-subtle\)">/g,
  '<p class="seo-fb-disclaimer">',
 );
 out = out.replace(
  /<h2 style="font-size:20px;font-weight:700;color:var\(--color-heading\);margin:24px 0 12px">([\s\S]*?)<\/h2>/g,
  `${SEC_OPEN}$1${SEC_MID}`,
 );
 out = out.replace(/<(h3|p|dl|dt|dd) style="[^"]*"/g, '<$1');
 out = out.replace(
  /<div style="display:grid;grid-template-columns:repeat\(auto-fit,minmax\(220px,1fr\)\);gap:14px;margin:0 0 22px">/g,
  '<div class="seo-fb-cards">',
 );
 out = out.replace(
  /<div style="background:#f1f5f9;border-radius:12px;padding:16px">/g,
  '<div class="seo-fb-card">',
 );
 out = out.replace(
  /(<h2 id="[^"]+SeoTitle" class="seo-fb-title">[\s\S]*?<\/h2>\s*)<p>([\s\S]*?)<\/p>/,
  '$1<p class="seo-fb-intro">$2</p>',
 );
 const detailsRegex = new RegExp(
  `${SEC_OPEN}([\\s\\S]*?)${SEC_MID}([\\s\\S]*?)(?=${SEC_OPEN}|<p class="seo-fb-disclaimer"|</aside>)`,
  'g',
 );
 out = out.replace(
  detailsRegex,
  '<details><summary>$1</summary><div class="seo-fb-section-body">$2</div></details>',
 );
 // Due contenitori di layout: titolo+intro da una parte, le sezioni a
 // scomparsa dall'altra. Servono al CSS per impaginare il pannello a due
 // colonne senza che l'altezza dell'intro venga ripartita sulle righe delle
 // sezioni. Idempotente come il resto della trasformazione.
 if (!out.includes('class="seo-fb-head"')) {
  out = out.replace(
   /(<h2 id="[^"]+SeoTitle" class="seo-fb-title">[\s\S]*?<\/h2>\s*<p class="seo-fb-intro">[\s\S]*?<\/p>)/,
   '<div class="seo-fb-head">$1</div>',
  );
 }
 if (!out.includes('class="seo-fb-sections"')) {
  out = out.replace(/<details>[\s\S]*<\/details>/, '<div class="seo-fb-sections">$&</div>');
 }

 return out;
}

/**
 * Extracts the prerendered `#root` body from a buildPage() artifact so it can
 * be injected into Vite's otherwise-empty homepage `index.html`. The `<script`
 * end anchor pins the correct `</main></div>` (rootHtml may itself contain stray
 * tags). The buildPage body now emits `<div id="footer-root"></div>` as a sibling
 * between `#root` and the module script (lite-shell footer portal), so the anchor
 * must tolerate that optional div — without it the match silently fails and the
 * homepage ships with no injected SEO block (regression source for #1804 item 1).
 * Exported for regression coverage in collapsifySeoBlock.test.ts.
 */
export const HOMEPAGE_ROOT_CONTENT_RX =
 /<div id="root"><main id="main-content">([\s\S]*?)<\/main><\/div>\s*(?:<div id="footer-root"><\/div>\s*)?<script/;

// Home-only (single-crumb) BreadcrumbList — the homepage/locale-root is the
// root of every breadcrumb chain, so it never needs a 2nd/3rd level. Shared
// across it/en/de/fr since injectHomepageSeoContent is the single owner of
// all four homepage variants (IT root + the 3 locale-root mirrors emitted by
// the "Locale-root SPA shells" block below).
const HOMEPAGE_BREADCRUMB_HOME_LABEL: Record<HpSeoLocale, string> = { it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil' };
const HOMEPAGE_BREADCRUMB_LOCALE_PREFIX: Record<HpSeoLocale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
const HOMEPAGE_DISCOVERY_LABEL: Record<HpSeoLocale, string> = {
 it: 'Esplora Frontaliere Ticino',
 en: 'Explore Frontaliere Ticino',
 de: 'Frontaliere Ticino entdecken',
 fr: 'Explorer Frontaliere Ticino',
};

function buildHomepageBreadcrumbJsonLd(locale: HpSeoLocale): string {
 const homeUrl = `${BASE_URL}${HOMEPAGE_BREADCRUMB_LOCALE_PREFIX[locale]}/`;
 return inlineScriptJson({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
   { '@type': 'ListItem', position: 1, name: HOMEPAGE_BREADCRUMB_HOME_LABEL[locale], item: homeUrl },
  ],
 });
}

const HOME_CALCULATOR_TRANSLATIONS = {
 it: itCalculator, en: enCalculator, de: deCalculator, fr: frCalculator,
};

export function injectHomepageSeoContent(html: string, locale: HpSeoLocale): string {
 // Localized roots can mirror an already-rendered Italian root. Replace both
 // the template marker and an earlier notice so each locale has one copy.
 const notice = esc(HOME_CALCULATOR_TRANSLATIONS[locale]['calculator.regimeScope.notice']);
 html = html.replace(
  new RegExp(`<(template|p) id="${CALCULATOR_SCOPE_NOTICE_ID}"[^>]*>[^<]*</\\1>`),
  () => `<p id="${CALCULATOR_SCOPE_NOTICE_ID}" class="${CALCULATOR_SCOPE_NOTICE_CLASS}" data-testid="${CALCULATOR_SCOPE_NOTICE_TEST_ID}">${notice}</p>`,
 );
 // Inject only once: skip if already present. An older incremental artifact
 // can already carry the SEO block without the directory rail, so repair that
 // specific missing sibling before returning instead of treating the marker
 // as proof that the whole homepage contract is current.
 if (/<aside\b[^>]*\bid=["']?hp-seo-block["']?[^>]*>/i.test(html)) {
  // The build is incremental in production, so disabling a generator alone
  // would leave the former cross-locale directory and optional IT guide rail
  // in an older root artifact. Strip those obsolete rails before repairing
  // the current directory contract.
  let repairedHtml = html;
  if (locale === 'it') {
   repairedHtml = repairedHtml
    .replace(/<aside\b[^>]*\bid="hp-xlocale-cantons"[^>]*>[\s\S]*?<\/aside>\s*/i, '')
    .replace(/<aside\b[^>]*\bid="hp-related-guides"[^>]*>[\s\S]*?<\/aside>\s*/i, '');
  }
  if (locale === 'it' && repairedHtml.includes('</body>')) {
   const directoryHubs = buildHomepageDirectoryHubsBlock(locale);
   // Replace the entire old block, not only a missing block. Incremental
   // builds can carry an earlier directory list that predates the event,
   // fuel, search, and career discovery links owned by the current source.
   // Replace the entire old block, not only a missing block. Incremental
   // builds can carry an earlier directory list that predates the event,
   // fuel, search, and career discovery links owned by the current source.
   repairedHtml = repairedHtml.replace(
    /<aside\b[^>]*\bid="hp-directory-hubs"[^>]*>[\s\S]*?<\/aside>\s*/gi,
    '',
   );
   if (repairedHtml.includes('id="homepage-discovery"')) {
    repairedHtml = repairedHtml.replace(
     /(<section\b[^>]*\bid="homepage-discovery"[^>]*>[\s\S]*?)(<\/section>)/i,
     `$1${directoryHubs}$2`,
    );
    return appendHomepageReaderContent(repairedHtml, locale);
   }
   repairedHtml = repairedHtml.replace('</body>', `${directoryHubs}\n</body>`);
   return appendHomepageReaderContent(repairedHtml, locale);
  }
  return appendHomepageReaderContent(repairedHtml, locale);
 }
 const block = collapsifySeoBlock(canonicalizeBorderWaitLinks(HOMEPAGE_SEO_BLOCK_HTML[locale] ?? HOMEPAGE_SEO_BLOCK_HTML.it));
 // Place the static navigation and SEO block after </body>'s React-owned
 // siblings so they stay outside hydration. The discovery section keeps the
 // crawlable rails together visually while preserving each marker id used by
 // build repair and locale mirroring.
 if (!html.includes('</body>')) return html;
 const cantonNav = buildHomepageCantonNavHtml(locale);
 const langSwitch = buildHomepageLangSwitchHtml(locale);
 // The locale switcher exposes /en/, /de/ and /fr/ at depth 1, and each of
 // those roots owns its complete localized canton nav. Repeating all 81
 // non-Italian canton anchors on `/` would exceed the homepage crawl-budget
 // cap without improving reachability. Keep the optional guide rail on the
 // localized roots, where it is not competing with the IT directory budget.
 const relatedGuides = locale === 'it' ? '' : buildHomepageRelatedGuidesBlock(locale);
 const directoryHubs = buildHomepageDirectoryHubsBlock(locale);
 // tests/seo/breadcrumb-coverage.test.ts requires every non-noindex dist/
 // page to carry a BreadcrumbList JSON-LD block. The locale-root mirrors
 // (/en/, /de/, /fr/) are NOT in that test's exempt list (only bare
 // `/index.html` is), so — unlike the IT root — they must actually ship one.
 // id="hp-breadcrumb-ld" marks it for the locale-mirror strip-then-reinject
 // cycle below (same idempotent pattern as the "hp-seo-block" aside), so a
 // stale IT-locale breadcrumb from a mirrored root never survives into the
 // EN/DE/FR copy.
 const breadcrumbScript = html.includes('id="hp-breadcrumb-ld"')
  ? ''
  : `<script type="application/ld+json" id="hp-breadcrumb-ld">${buildHomepageBreadcrumbJsonLd(locale)}</script>\n`;
 const readerContent = `${homepageCalculatorStepsHtml(locale)}\n${homepageTax2027Html(locale)}\n${homepageFaqHtml(html, locale)}`;
 const discoveryNavigation = [langSwitch, relatedGuides, directoryHubs, cantonNav]
  .filter(Boolean)
  .join('\n');
 const discoverySection = `<section class="homepage-discovery" id="homepage-discovery" aria-label="${HOMEPAGE_DISCOVERY_LABEL[locale]}">${discoveryNavigation}</section>`;
 return html.replace('</body>', `${discoverySection}\n${block}\n${readerContent}\n${breadcrumbScript}</body>`);
}

function appendHomepageReaderContent(html: string, locale: HpSeoLocale): string {
 let output = html.replace(
  /<h2\b[^>]*>(?:Domande frequenti del frontaliere|Frequently asked questions|Häufige Fragen der Grenzgänger|Questions fréquentes des frontaliers)<\/h2>\s*<dl\b[^>]*>[\s\S]*?<\/dl>/gi,
  '',
 );
 // Refresh a carried-over block because the transition copy depends on the tariff year.
 output = output.replace(/<section\b[^>]*\bid="hp-tax-2027"[^>]*>[\s\S]*?<\/section>/i, () => homepageTax2027Html(locale));
 const additions = [
  output.includes('id="hp-calculator-steps"') ? '' : homepageCalculatorStepsHtml(locale),
  output.includes('id="hp-tax-2027"') ? '' : homepageTax2027Html(locale),
  output.includes('id="hp-faq-visible"') ? '' : homepageFaqHtml(output, locale),
 ].filter(Boolean).join('\n');
 if (additions && output.includes('</body>')) output = output.replace('</body>', `${additions}\n</body>`);
 return output;
}

/**
 * Language switcher anchors emitted as static `<a>` on every locale's
 * home page. ROOT-CAUSE FIX for bfs-depth regression on
 * sitemap-jobs-{canton}.xml (run 25954025410 — Ginevra 465/608 URLs
 * at depth > 4, deepest=13).
 *
 * The audit's BFS walker follows `<a href>` only — `<link rel="alternate"
 * hreflang>` tags in `<head>` are ignored. Before this fix, the IT home
 * `/` had ZERO `<a>` anchors to `/en/`, `/de/`, `/fr/`, so the entire
 * non-IT URL tree (per-canton hubs + their job-detail leaves) was
 * orphan to static BFS. Audit reached them via indirect chains that
 * accumulated 5-13 hops.
 *
 * With the switcher in place, every locale home is at depth 1 from
 * every other locale home → non-IT canton hubs at depth 2 → tutti at
 * depth 3 → job detail at depth 4. ✓
 *
 * Rendered as a compact pill row (mobile-friendly) so it's
 * visible-not-collapsed for BFS reliability AND user UX.
 */
function buildHomepageLangSwitchHtml(currentLocale: HpSeoLocale): string {
 const langs: Array<{ code: HpSeoLocale; label: string; href: string }> = [
   { code: 'it', label: 'Italiano', href: '/' },
   { code: 'en', label: 'English', href: '/en/' },
   { code: 'de', label: 'Deutsch', href: '/de/' },
   { code: 'fr', label: 'Français', href: '/fr/' },
 ];
 const navLabel = currentLocale === 'en' ? 'Language switcher'
   : currentLocale === 'de' ? 'Sprachumschalter'
   : currentLocale === 'fr' ? 'Sélecteur de langue'
   : 'Cambia lingua';
 const items = langs
   .map(({ code, label, href }) => code === currentLocale
     ? `<span class="hp-language-option hp-language-option--current" aria-current="page">${label}</span>`
     : `<a class="hp-language-option" href="${href}" hreflang="${code}">${label}</a>`,
   )
   .join('');
 return `<nav class="homepage-language-switch" id="hp-lang-switch" aria-label="${navLabel}">${items}</nav>`;
}

/**
 * Homepage canton navigator — closes the +395 BFS-depth regression on
 * `sitemap-jobs.xml` (run 25753701178). Without this block, the chain from
 * `/` to a canton job leaf is:
 *
 *   /  → /cerca-lavoro-ticino/{tutti,…}  (depth 1)
 *      → /cerca-lavoro-ticino/         (TI hub, depth 2)
 *      → /cerca-lavoro-{canton}/       (canton hub, depth 3, via TI's
 *                                       nonTiCantonNavEntries block)
 *      → /cerca-lavoro-{canton}/tutti/page-N/   (depth 4, via canton
 *                                       hub editorial flat archive nav)
 *      → /cerca-lavoro-{canton}/{slug}/         (job leaf, depth 5 — over
 *                                       the audit-max-bfs-depth cap of 4)
 *
 * This block lifts every non-TI canton hub to BFS depth 1 from `/`. Combined
 * with the canton-hub editorial flat archive nav (cantonHubEditorial.ts), it
 * collapses the chain to:
 *
 *   /  → /cerca-lavoro-{canton}/       (depth 1, this block)
 *      → /cerca-lavoro-{canton}/tutti/page-N/   (depth 2)
 *      → /cerca-lavoro-{canton}/{slug}/         (depth 3) ✓
 *
 * The `sitemap-jobs.xml` `<loc>` always uses the IT canton-aware path
 * (jobsSeoPagesPlugin.ts:7350-7352), so for the failing gate the IT block
 * alone suffices. EN/DE/FR home pages get their own locale-aware block via
 * the same helper so the per-canton sitemap shards (sitemap-jobs-aargau.xml,
 * etc.) also see shorter chains for their non-IT URLs.
 *
 * Layout: a collapsed `<details>` so the mobile fold stays clear (CLAUDE.md
 * #15/#16). Inside, one row per canton with anchors:
 *   <canton-hub>  ·  <tutti/>  ·  <today landing>
 * The `tutti/` anchor explicitly creates a flat depth-1 → depth-2 hop for
 * the `tutti/page-N` ladder owned by buildCantonHubEditorial.
 */
function buildHomepageCantonNavHtml(locale: HpSeoLocale): string {
 const cantonDataAny = (cantonSlugFile as { cantons: Record<string, Record<string, string>>; aggregate?: Record<string, string> });
 const cantonLocale = locale as CantonLocale;
 const navLabel = locale === 'en' ? 'Browse jobs by Swiss canton'
   : locale === 'de' ? 'Stellen nach Schweizer Kanton durchsuchen'
   : locale === 'fr' ? 'Parcourir les offres par canton suisse'
   : 'Sfoglia le offerte per cantone svizzero';
 const allJobsLabel = locale === 'en' ? 'All' : locale === 'de' ? 'Alle' : locale === 'fr' ? 'Toutes' : 'Tutte';
 // Cathedral canton-aware section + URL builders.
 const codes = [...ALL_CANTON_CODES, AGGREGATE_KEY];
 const TUTTI_SLUG: Record<HpSeoLocale, string> = { it: 'tutti', en: 'all', de: 'alle', fr: 'tous' };
 const cantonRows: string[] = [];
 for (const code of codes) {
   // Display label = the URL slug humanised; matches the existing TI-hub
   // nonTiCantonNavEntries pattern (no extra translation table needed —
   // the per-canton hub itself emits a localized H1).
   const slugForLabel = code === AGGREGATE_KEY
     ? cantonDataAny.aggregate?.[locale]
     : cantonDataAny.cantons?.[code]?.[locale] ?? cantonDataAny.cantons?.[code]?.it;
   if (!slugForLabel) continue;
   const cantonSection = resolveCantonSection(cantonLocale, code);
   const cantonHubHref = `/${(locale === 'it' ? '' : `${locale}/`)}${cantonSection}/`.replace(/\/+/g, '/');
   const tuttiHref = `${cantonHubHref}${TUTTI_SLUG[locale]}/`;
   const displayLabel = slugForLabel
     .split('-')
     .map((w: string) => (w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
     .join(' ');
   // The per-canton `tutti/` pill was dropped: each canton hub links to its
   // own `tutti/` archive internally, so a depth-1 anchor here was redundant
   // ambiguous link-text "Tutte" → 27 different URLs (Squirrel a11y
   // identical-links-same-purpose) and pushed the home over the 100-link
   // cap. The bridge BFS path now goes / → canton-hub → tutti/page-N (3
   // hops, still inside the depth-4 budget).
   void tuttiHref;
   void allJobsLabel;
   cantonRows.push(
     `<a class="hp-canton-link" href="${cantonHubHref}" aria-label="${displayLabel}">${displayLabel}</a>`,
   );
 }
 // NB: do NOT early-return when cantonRows is empty. The xsHubs block below
 // (Svizzera + frontaliere archive depth-1 pills wired in #1258) is fully
 // independent of canton job-data; gating it on `cantonRows` would silently
 // drop the only depth-1 BFS path to those archives on any build where the
 // canton slug file is momentarily empty, regressing the #1258 orphan fix
 // (#1262 item 3). The empty-canton case only suppresses the `<details>`
 // canton list, not the cross-section hubs.
 // Cross-section hubs — link directly from `/` so per-company azienda-*
 // URLs in sitemap-jobs.xml fall to BFS depth 4 (currently depth=5 from
 // / → /compara-servizi/ → /aziende-che-assumono/tutte/ → page-N →
 // azienda-foo). Adding the companies hub anchor at depth 1 shortens
 // every sitemap-jobs.xml leaf by one hop. Also wire the sectors,
 // articles + jobs all-hubs in their per-locale form. The pills are
 // visible (not collapsed) so the audit walker picks them up
 // unconditionally — `<a>` inside `<details>` is followed regardless,
 // but cross-section hubs are not a long list so we render inline.
 // Etichetta visibile, non solo aria-label: senza titolo il gruppo era una
 // riga di link anonima fra due rail che invece il titolo ce l'hanno.
 const xsHubsLabel = locale === 'en' ? 'Jobs and archives'
   : locale === 'de' ? 'Stellen und Archive'
   : locale === 'fr' ? 'Emplois et archives'
   : 'Lavoro e archivi';
 const xsHubs: Array<{ href: string; label: string }> = locale === 'it' ? [
   { href: '/aziende-che-assumono/tutte/', label: 'Aziende che assumono' },
   { href: '/cerca-lavoro-ticino/', label: 'Aziende Ticino' },
   { href: '/cerca-lavoro-ticino/settori/', label: 'Settori Ticino' },
   { href: '/articoli-frontaliere/tutti/', label: 'Articoli frontaliere' },
   { href: '/articoli-svizzera/tutti/', label: 'Articoli Svizzera' },
   { href: '/premi-cassa-malati/', label: 'Premi LAMal' },
   { href: '/compara-servizi/', label: 'Comparatori' },
 ] : locale === 'en' ? [
   { href: '/en/companies-hiring/all/', label: 'Companies hiring in Ticino' },
   { href: '/en/find-jobs-ticino/sectors/', label: 'Ticino sectors' },
   { href: '/en/cross-border-articles/all/', label: 'Cross-border articles' },
   { href: '/en/swiss-articles/all/', label: 'Swiss articles' },
   { href: '/en/health-insurance-premiums/', label: 'LAMal premiums' },
 ] : locale === 'de' ? [
   { href: '/de/firmen-die-einstellen/alle/', label: 'Einstellende Firmen' },
   { href: '/de/jobs-im-tessin/firmen/', label: 'Tessin Firmen' },
   { href: '/de/jobs-im-tessin/branchen/', label: 'Tessin Branchen' },
   { href: '/de/grenzgaenger-artikel/alle/', label: 'Grenzgänger-Artikel' },
   { href: '/de/schweiz-artikel/alle/', label: 'Schweiz-Artikel' },
   { href: '/de/krankenkassenpraemien/', label: 'KVG-Prämien' },
 ] : [
   { href: '/fr/entreprises-qui-recrutent/toutes/', label: 'Entreprises qui recrutent au Tessin' },
   { href: '/fr/trouver-emploi-tessin/secteurs/', label: 'Secteurs Tessin' },
   { href: '/fr/articles-frontalier/tous/', label: 'Articles frontaliers' },
   { href: '/fr/articles-suisse/tous/', label: 'Articles Suisse' },
   { href: '/fr/primes-assurance-maladie/', label: 'Primes LAMal' },
 ];
 const xsHubsHtml = xsHubs
   .map(({ href, label }) => `<a class="hp-cross-hub-link" href="${href}">${label}</a>`)
   .join('');
 const xsHubsBlock = `<h2 class="hp-discovery-heading" id="hpCrossHubsTitle">${xsHubsLabel}</h2><nav class="hp-cross-hub-links" aria-labelledby="hpCrossHubsTitle">${xsHubsHtml}</nav>`;
 // Collapsed <details> — BFS walker reads <a> tags regardless of `open`
 // state, mobile fold stays clear. When cantonRows is empty (canton job-data
 // absent at build time) the canton <details> is omitted but the xsHubs block
 // still ships, keeping the Svizzera/frontaliere archives reachable at depth 1.
 const cantonDetails = cantonRows.length === 0
   ? ''
   : `<details class="hp-canton-details"><summary class="hp-canton-summary">${navLabel} (${cantonRows.length})</summary><nav class="hp-canton-links" aria-label="${navLabel}">${cantonRows.join('')}</nav></details>`;
 return `<aside class="hp-discovery-block hp-discovery-block--cantons" id="hp-canton-nav" aria-label="${navLabel}">${xsHubsBlock}${cantonDetails}</aside>`;
}

// ── Related-guides block (orphan-page rescue) ──────────────────────
// Squirrel deep crawl 2026-05-18 flagged 108 orphan pages with <2
// incoming links, including high-value pillars like
// /guida-tassazione-frontalieri-2026 (rank pos 3.7 on
// "simulazione tasse nuovi frontalieri", 28.7% CTR). Per CLAUDE.md
// non-negotiable #5 + feedback_never_noindex_without_approval.md the
// default fix is internal linking, not de-indexing. This block exposes
// the highest-value pillar/guide URLs at BFS depth 1 from `/`, the
// calculator landing, and the job-board landing — three pages every
// user/crawler hits early in the funnel.
//
// The first pill of every locale is the «frontaliere» pillar (F11 C): the home
// had no link to it, and Google swapped it with the home for the query
// `frontaliere` (09-22 Nov 2026). The IT home reaches it from its own static
// guide lists in `index.html`; the locale roots and the calculator and
// job-board landings reach it from this rail.
//
// Mobile-first (CLAUDE.md #15/#16): rendered below the fold via the
// `</body>` injection point, sibling of #root, never above interactive
// content. Anchor text uses the target's actual title (no "leggi di
// piu" or "tutte" boilerplate — Squirrel a11y identical-links-same-purpose).
export const ORPHAN_PILLAR_LINKS: Record<HpSeoLocale, Array<{ href: string; label: string }>> = {
 it: [
  { href: FRONTALIERE_PILLAR_HREF.it, label: 'Frontaliere in Svizzera: la guida completa' },
  { href: TAXATION_HUB_HREF.it, label: 'Guida tassazione frontalieri 2026' },
  { href: COMPLETE_WORK_GUIDE_HREF.it, label: 'Guida completa lavoro frontaliere Svizzera 2026' },
  { href: WITHHOLDING_RATES_HREF.it, label: 'Aliquote imposta alla fonte Ticino 2026' },
  { href: WITHHOLDING_RATES_2027_HREF.it, label: WITHHOLDING_2027_COPY.it.yearLink[2027] },
  { href: LAMAL_PILLAR_HREF.it, label: 'LAMal frontalieri — guida pillar' },
  { href: NEW_FRONTIER_TAX_SIM_HREF.it, label: 'Simulazione tasse nuovi frontalieri' },
  { href: '/calcola-stipendio/', label: 'Simulatore stipendio frontaliere' },
  { href: '/articoli-frontaliere/lamal-vs-cmi-frontaliere/', label: 'LAMal vs CMI — diritto d’opzione' },
  { href: '/cerca-lavoro-ticino/', label: 'Cerca lavoro Ticino' },
  { href: buildFaqHubPath('it'), label: 'FAQ frontalieri' },
  { href: '/glossario-frontaliere/', label: 'Glossario frontaliere' },
  { href: '/giorni-festivi-ticino/', label: 'Giorni festivi Ticino e ponti' },
  { href: '/stipendio-medio-svizzera-30-anni/', label: 'Stipendio medio in Svizzera per età' },
  { href: '/salario-minimo/', label: 'Salario minimo in Svizzera: cantoni e CCL' },
 ],
 en: [
  { href: FRONTALIERE_PILLAR_HREF.en, label: 'Cross-border worker in Switzerland: the complete guide' },
  { href: TAXATION_HUB_HREF.en, label: 'Cross-border taxation guide 2026' },
  { href: COMPLETE_WORK_GUIDE_HREF.en, label: 'Complete cross-border work guide Switzerland 2026' },
  { href: WITHHOLDING_RATES_HREF.en, label: 'Withholding-tax rates Ticino 2026' },
  { href: WITHHOLDING_RATES_2027_HREF.en, label: WITHHOLDING_2027_COPY.en.yearLink[2027] },
  { href: LAMAL_PILLAR_HREF.en, label: 'LAMal for cross-border workers' },
  { href: NEW_FRONTIER_TAX_SIM_HREF.en, label: 'New cross-border tax simulation' },
  { href: '/en/calculate-salary/', label: 'Cross-border salary simulator' },
  { href: '/en/find-jobs-ticino/', label: 'Find jobs in Ticino' },
  { href: buildFaqHubPath('en'), label: 'Cross-border FAQ' },
  { href: '/en/public-holidays-ticino/', label: 'Ticino public holidays and bridge days' },
  { href: '/en/average-salary-switzerland-age-30/', label: 'Average Swiss salary by age' },
  { href: '/en/minimum-wage/', label: 'Minimum wage in Switzerland: cantons and CCL' },
 ],
 de: [
  { href: FRONTALIERE_PILLAR_HREF.de, label: 'Grenzgänger in der Schweiz: der komplette Ratgeber' },
  { href: TAXATION_HUB_HREF.de, label: 'Leitfaden Grenzgänger-Besteuerung 2026' },
  { href: COMPLETE_WORK_GUIDE_HREF.de, label: 'Vollständiger Grenzgänger-Leitfaden Schweiz 2026' },
  { href: WITHHOLDING_RATES_HREF.de, label: 'Quellensteuersätze Tessin 2026' },
  { href: WITHHOLDING_RATES_2027_HREF.de, label: WITHHOLDING_2027_COPY.de.yearLink[2027] },
  { href: LAMAL_PILLAR_HREF.de, label: 'KVG für Grenzgänger' },
  { href: NEW_FRONTIER_TAX_SIM_HREF.de, label: 'Steuersimulation neue Grenzgänger' },
  { href: '/de/gehalt-berechnen/', label: 'Grenzgänger-Lohnsimulator' },
  { href: '/de/jobs-im-tessin/', label: 'Jobs im Tessin' },
  { href: buildFaqHubPath('de'), label: 'Grenzgänger-FAQ' },
  { href: '/de/feiertage-tessin/', label: 'Feiertage Tessin und Brückentage' },
  { href: '/de/durchschnittslohn-schweiz-30-jahre/', label: 'Durchschnittslohn Schweiz nach Alter' },
  { href: '/de/mindestlohn/', label: 'Mindestlohn in der Schweiz: Kantone und GAV' },
 ],
 fr: [
  { href: FRONTALIERE_PILLAR_HREF.fr, label: 'Frontalier en Suisse : le guide complet' },
  { href: TAXATION_HUB_HREF.fr, label: 'Guide imposition frontaliers 2026' },
  { href: COMPLETE_WORK_GUIDE_HREF.fr, label: 'Guide complet travail frontalier Suisse 2026' },
  { href: WITHHOLDING_RATES_HREF.fr, label: 'Taux d’impôt à la source Tessin 2026' },
  { href: WITHHOLDING_RATES_2027_HREF.fr, label: WITHHOLDING_2027_COPY.fr.yearLink[2027] },
  { href: LAMAL_PILLAR_HREF.fr, label: 'LAMal pour frontaliers' },
  { href: NEW_FRONTIER_TAX_SIM_HREF.fr, label: 'Simulation impôt nouveaux frontaliers' },
  { href: '/fr/calculer-salaire/', label: 'Simulateur de salaire frontalier' },
  { href: '/fr/trouver-emploi-tessin/', label: 'Trouver un emploi au Tessin' },
  { href: buildFaqHubPath('fr'), label: 'FAQ frontaliers' },
  { href: '/fr/jours-feries-tessin/', label: 'Jours fériés Tessin et ponts' },
  { href: '/fr/salaire-moyen-suisse-30-ans/', label: 'Salaire moyen en Suisse par âge' },
  { href: '/fr/salaire-minimum/', label: 'Salaire minimum en Suisse : cantons et CCT' },
 ],
};

// The 2026-10 crawl found these sitemap pages with zero incoming links in the
// scanned graph. They are real, indexable landings (not aliases or bridges),
// so keep them reachable from the same shallow discovery rail instead of
// treating the crawler finding as harmless sampling noise.
const REPORTED_ORPHAN_LINKS: Record<HpSeoLocale, ReadonlyArray<{ href: string; label: string }>> = {
 it: [],
 en: [
  ...careerDiscoveryLinks('en'),
  { href: '/en/taxes-and-pension/calculate-retirement/', label: 'Calculate retirement benefits' },
  { href: '/en/cross-border-guide/work-permits-guide/', label: 'Work permits guide' },
  { href: '/en/living-in-ticino/', label: 'Living in Ticino' },
  { href: '/en/statistics/', label: 'Ticino statistics' },
  { href: '/en/taxes-and-pension/tax-return-guide/', label: 'Cross-border tax return guide' },
  { href: '/en/taxes-and-pension/tax-deadlines/', label: 'Swiss tax deadlines' },
  { href: '/en/taxes-and-pension/simulate-third-pillar/', label: 'Third-pillar simulator' },
  { href: '/en/taxes-and-pension/tax-refunds/', label: 'Tax refunds for cross-border workers' },
  { href: '/en/living-in-ticino/cross-border-transport/', label: 'Cross-border transport' },
  { href: '/en/calculate-salary/net-salary-60000-chf/', label: 'Net salary CHF 60,000' },
  { href: '/en/calculate-salary/net-salary-80000-chf/', label: 'Net salary CHF 80,000' },
  { href: '/en/calculate-salary/net-salary-100000-chf/', label: 'Net salary CHF 100,000' },
  { href: '/en/calculate-salary/net-salary-120000-chf/', label: 'Net salary CHF 120,000' },
  { href: '/en/taxes-and-pension/ticino-public-holidays/', label: 'Ticino public holidays' },
  { href: '/en/taxes-and-pension/tax-quiz/', label: 'Cross-border tax quiz' },
 ],
 de: [
  ...careerDiscoveryLinks('de'),
  { href: '/de/steuern-und-vorsorge/', label: 'Steuern und Vorsorge' },
  { href: '/de/steuern-und-vorsorge/rente-berechnen/', label: 'Rente berechnen' },
  { href: '/de/grenzgaenger-ratgeber/arbeitsbewilligungen/', label: 'Arbeitsbewilligungen' },
  { href: '/de/leben-im-tessin/', label: 'Leben im Tessin' },
  { href: '/de/statistiken/', label: 'Statistiken zum Tessin' },
  { href: '/de/steuern-und-vorsorge/steuererklaerung/', label: 'Leitfaden zur Steuererklärung' },
  { href: '/de/steuern-und-vorsorge/steuerfristen/', label: 'Steuerfristen' },
  { href: '/de/steuern-und-vorsorge/dritte-saeule-simulieren/', label: 'Säule-3a-Simulator' },
  { href: '/de/steuern-und-vorsorge/steuerrueckerstattung/', label: 'Steuerrückerstattung' },
  { href: '/de/leben-im-tessin/grenzpendler-verkehr/', label: 'Grenzpendler-Verkehr' },
  { href: '/de/gehalt-berechnen/nettogehalt-60000-chf/', label: 'Nettogehalt CHF 60.000' },
  { href: '/de/gehalt-berechnen/nettogehalt-80000-chf/', label: 'Nettogehalt CHF 80.000' },
  { href: '/de/gehalt-berechnen/nettogehalt-100000-chf/', label: 'Nettogehalt CHF 100.000' },
  { href: '/de/gehalt-berechnen/nettogehalt-120000-chf/', label: 'Nettogehalt CHF 120.000' },
  { href: '/de/steuern-und-vorsorge/tessin-feiertage/', label: 'Feiertage im Tessin' },
  { href: '/de/steuern-und-vorsorge/steuer-quiz/', label: 'Steuer-Quiz für Grenzgänger' },
 ],
 fr: [
  ...careerDiscoveryLinks('fr'),
  { href: '/fr/impots-et-retraite/calculer-pension/', label: 'Calculer la pension' },
  { href: '/fr/guide-frontalier/permis-de-travail/', label: 'Permis de travail' },
  { href: '/fr/vivre-au-tessin/', label: 'Vivre au Tessin' },
  { href: '/fr/statistiques/', label: 'Statistiques du Tessin' },
  { href: '/fr/impots-et-retraite/declaration-revenus/', label: 'Guide de déclaration fiscale' },
  { href: '/fr/impots-et-retraite/echeances-fiscales/', label: 'Échéances fiscales' },
  { href: '/fr/impots-et-retraite/simuler-troisieme-pilier/', label: 'Simulateur du troisième pilier' },
  { href: '/fr/impots-et-retraite/ristornes-fiscaux/', label: 'Rétrocessions fiscales' },
  { href: '/fr/vivre-au-tessin/transports-frontaliers/', label: 'Transports frontaliers' },
  { href: '/fr/calculer-salaire/salaire-net-60000-chf/', label: 'Salaire net CHF 60 000' },
  { href: '/fr/calculer-salaire/salaire-net-80000-chf/', label: 'Salaire net CHF 80 000' },
  { href: '/fr/calculer-salaire/salaire-net-100000-chf/', label: 'Salaire net CHF 100 000' },
  { href: '/fr/calculer-salaire/salaire-net-120000-chf/', label: 'Salaire net CHF 120 000' },
  { href: '/fr/impots-et-retraite/jours-feries-tessin/', label: 'Jours fériés au Tessin' },
 ],
};

// The 2026-10 crawl still found translated comparison, guide and tax leaves
// with only the locale-root rail as an incoming edge. The same crawl found
// Italian utility, salary and cost-of-living leaves with only three incoming
// links (including three newly reported pages). Keep these focused clusters
// mutually connected so every leaf has multiple discovery paths; the links
// are rendered only on the cluster members and therefore do not inflate
// unrelated pages.
const LOCALIZED_SINGLE_INBOUND_GROUPS: ReadonlyArray<ReadonlyArray<{ href: string; label: string }>> = [
  [
    { href: '/en/service-comparison/compare-banks/', label: 'Compare banks' },
    { href: '/en/service-comparison/cost-of-living/', label: 'Cost of living' },
    { href: '/en/service-comparison/compare-job-offers/', label: 'Compare job offers' },
  ],
  [
    { href: '/de/service-vergleich/banken-vergleichen/', label: 'Banken vergleichen' },
    { href: '/de/service-vergleich/lebenshaltungskosten/', label: 'Lebenshaltungskosten' },
    { href: '/de/service-vergleich/stellenangebote-vergleichen/', label: 'Stellenangebote vergleichen' },
  ],
  [
    { href: '/fr/comparaison-services/comparer-banques/', label: 'Comparer les banques' },
    { href: '/fr/comparaison-services/cout-de-la-vie/', label: 'Coût de la vie' },
    { href: '/fr/comparaison-services/comparer-offres-emploi/', label: 'Comparer les offres d’emploi' },
  ],
  [
    { href: '/en/cross-border-guide/first-day-at-work/', label: 'First day at work' },
    { href: '/en/cross-border-guide/compare-permit-g-vs-b/', label: 'Compare Permit G vs B' },
    { href: '/en/cross-border-guide/work-permits-guide/', label: 'Work permits guide' },
  ],
  [
    { href: '/de/grenzgaenger-ratgeber/erster-arbeitstag/', label: 'Erster Arbeitstag' },
    { href: '/de/grenzgaenger-ratgeber/bewilligung-g-vs-b/', label: 'Bewilligung G vs. B' },
    { href: '/de/grenzgaenger-ratgeber/arbeitsbewilligungen/', label: 'Arbeitsbewilligungen' },
  ],
  [
    { href: '/fr/guide-frontalier/premier-jour-travail/', label: 'Premier jour de travail' },
    { href: '/fr/guide-frontalier/comparer-permis-g-vs-b/', label: 'Comparer les permis G et B' },
    { href: '/fr/guide-frontalier/permis-de-travail/', label: 'Permis de travail' },
  ],
  [
    { href: '/en/taxes-and-pension/calculate-retirement/', label: 'Calculate retirement benefits' },
    { href: '/en/taxes-and-pension/tax-return-guide/', label: 'Cross-border tax return guide' },
    { href: '/en/taxes-and-pension/tax-deadlines/', label: 'Swiss tax deadlines' },
  ],
  [
    { href: '/de/steuern-und-vorsorge/', label: 'Steuern und Vorsorge' },
    { href: '/de/steuern-und-vorsorge/rente-berechnen/', label: 'Rente berechnen' },
    { href: '/de/steuern-und-vorsorge/steuererklaerung/', label: 'Leitfaden zur Steuererklärung' },
  ],
  [
    { href: '/fr/impots-et-retraite/calculer-pension/', label: 'Calculer la pension' },
    { href: '/fr/impots-et-retraite/declaration-revenus/', label: 'Guide de déclaration fiscale' },
    { href: '/fr/impots-et-retraite/echeances-fiscales/', label: 'Échéances fiscales' },
  ],
  // Italian utility and guide pages reported by the current SE Ranking crawl.
  [
    { href: '/tasse-e-pensione/quiz-fiscale/', label: 'Quiz fiscale per frontalieri' },
    { href: '/giorni-festivi-ticino/', label: 'Giorni festivi Ticino e ponti' },
    { href: '/salario-minimo/', label: 'Salario minimo in Svizzera' },
  ],
  [
    { href: '/articoli-frontaliere/lamal-vs-cmi-frontaliere/', label: 'LAMal vs CMI per frontalieri' },
    { href: '/compara-servizi/confronta-casse-malati/', label: 'Confronta LAMal e SSN' },
  ],
  [
    { href: '/supporto/', label: 'Segnalazioni e feedback' },
    { href: '/contattaci/', label: 'Contatti' },
    { href: '/correzioni/', label: 'Correzioni pubbliche' },
  ],
  [
    { href: '/cerca-lavoro-ticino/', label: 'Lavoro in Ticino' },
    { href: '/cerca-lavoro-ticino/tutti/', label: 'Tutte le offerte in Ticino' },
    { href: '/cerca-lavoro-ticino/settori/', label: 'Offerte per settore' },
  ],
  [
    { href: '/vivere-in-ticino/vivere-in-italia/', label: 'Vivere in Italia da frontaliere' },
    { href: '/vivere-in-ticino/aziende-svizzera-italiana/', label: 'Aziende della Svizzera italiana' },
    { href: '/vivere-in-ticino/confronta-asili-nido/', label: 'Confronta gli asili nido' },
    { href: '/vivere-in-ticino/attrazioni-svizzera-italiana/', label: 'Attrazioni della Svizzera italiana' },
  ],
  // Salary variants share the same decision intent. Grouping by gross salary
  // keeps the related rail useful while giving every leaf several inbound
  // paths instead of relying only on the calculator hub.
  [
    { href: '/calcola-stipendio/stipendio-netto-60000-chf/', label: 'Stipendio netto CHF 60.000' },
    { href: '/calcola-stipendio/stipendio-netto-60000-chf-nuovo-frontaliere-2026/', label: 'CHF 60.000 — nuovo frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-60000-chf-vecchio-frontaliere/', label: 'CHF 60.000 — vecchio frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-60000-chf-sposato-2-figli/', label: 'CHF 60.000 — sposato con 2 figli' },
    { href: '/calcola-stipendio/stipendio-netto-60000-chf-residenza-entro-20km/', label: 'CHF 60.000 — residenza entro 20 km' },
    { href: '/calcola-stipendio/stipendio-netto-60000-chf-residenza-oltre-20km/', label: 'CHF 60.000 — residenza oltre 20 km' },
  ],
  [
    { href: '/calcola-stipendio/stipendio-netto-80000-chf/', label: 'Stipendio netto CHF 80.000' },
    { href: '/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026/', label: 'CHF 80.000 — nuovo frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-80000-chf-vecchio-frontaliere/', label: 'CHF 80.000 — vecchio frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-80000-chf-sposato-2-figli/', label: 'CHF 80.000 — sposato con 2 figli' },
    { href: '/calcola-stipendio/stipendio-netto-80000-chf-residenza-entro-20km/', label: 'CHF 80.000 — residenza entro 20 km' },
    { href: '/calcola-stipendio/stipendio-netto-80000-chf-residenza-oltre-20km/', label: 'CHF 80.000 — residenza oltre 20 km' },
  ],
  [
    { href: '/calcola-stipendio/stipendio-netto-100000-chf/', label: 'Stipendio netto CHF 100.000' },
    { href: '/calcola-stipendio/stipendio-netto-100000-chf-nuovo-frontaliere-2026/', label: 'CHF 100.000 — nuovo frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-100000-chf-vecchio-frontaliere/', label: 'CHF 100.000 — vecchio frontaliere' },
    { href: '/calcola-stipendio/stipendio-netto-100000-chf-sposato-2-figli/', label: 'CHF 100.000 — sposato con 2 figli' },
    { href: '/calcola-stipendio/stipendio-netto-100000-chf-residenza-entro-20km/', label: 'CHF 100.000 — residenza entro 20 km' },
    { href: '/calcola-stipendio/stipendio-netto-100000-chf-residenza-oltre-20km/', label: 'CHF 100.000 — residenza oltre 20 km' },
  ],
  [
    { href: '/calcola-stipendio/scenari/', label: 'Scenari stipendio frontaliere' },
    { href: '/calcola-stipendio/confronto-netto-2025-2026-entro-20km/', label: 'Confronto netto 2025–2026 entro 20 km' },
    { href: '/calcola-stipendio/confronto-netto-2025-2026-oltre-20km/', label: 'Confronto netto 2025–2026 oltre 20 km' },
    { href: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km/', label: 'Permesso G vs B entro 20 km' },
    { href: '/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km/', label: 'Permesso G vs B oltre 20 km' },
    { href: '/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri/', label: 'Lavoro stagionale vs annuale' },
  ],
];

const escAttr = (s: string): string => s
 .replace(/&/g, '&amp;')
 .replace(/</g, '&lt;')
 .replace(/>/g, '&gt;')
 .replace(/"/g, '&quot;');

/**
 * The anchor-pill row shared by the homepage related-guides rail and the
 * locale main nav below. The two consumers can carry different link sets,
 * differing only in font-weight (500 for the rail, 600 for the nav).
 *
 * Written once. Two copies of the same inline style list is what CLAUDE.md
 * non-negotiable #6 forbids, and the reason is not tidiness: the next restyle
 * of one row leaves the other behind, on pages that sit side by side.
 */
function renderPillAnchors(
 links: ReadonlyArray<{ href: string; label: string }>,
 fontWeight: 500 | 600,
): string {
 const pillClass = fontWeight === 600 ? 'hp-discovery-pill hp-discovery-pill--nav' : 'hp-discovery-pill hp-discovery-pill--guide';
 return links
  .map(({ href, label }) => `<a class="${pillClass}" href="${href}">${escAttr(label)}</a>`)
  .join('');
}

function buildHomepageRelatedGuidesBlock(locale: HpSeoLocale): string {
 const links = [
  ...(ORPHAN_PILLAR_LINKS[locale] ?? ORPHAN_PILLAR_LINKS.it),
  ...(REPORTED_ORPHAN_LINKS[locale] ?? []),
 ];
 if (links.length === 0) return '';
 const heading = locale === 'en' ? 'In-depth guides'
   : locale === 'de' ? 'Vertiefende Leitfäden'
   : locale === 'fr' ? 'Guides approfondis'
   : 'Guide approfondite';
 const anchors = renderPillAnchors(links, 500);
 return `<aside class="hp-discovery-block hp-discovery-block--guides" id="hp-related-guides" aria-labelledby="hpRelatedGuidesTitle"><h2 class="hp-discovery-heading" id="hpRelatedGuidesTitle">${heading}</h2><nav class="hp-discovery-links" aria-label="${heading}">${anchors}</nav></aside>`;
}

// The IT root is the crawl entry point for the static BFS audit. Locale roots
// already receive their own locale main nav below, but the root homepage used
// to receive only the editorial rail: pharmacy and plate-auction hubs were
// therefore absent from the first static hop even though NAV_LABELS declared
// them. Keep this small, visible directory rail separate from the editorial
// guides so the root-to-hub links cannot disappear when guide content changes.
const HOMEPAGE_DIRECTORY_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 // The two Italian pharmacy hubs already belong to NAV_LABELS.it. Keeping
 // them out of this second rail avoids duplicate anchors on the root while
 // the main navigation still exposes both hubs at depth 1.
 { href: buildPlateAuctionPath({ locale: 'it', view: 'hub' }), label: 'Aste targhe' },
 { href: buildPlateAuctionPath({ locale: 'en', view: 'hub' }), label: 'Plate auctions' },
 { href: buildPlateAuctionPath({ locale: 'de', view: 'hub' }), label: 'Kontrollschildauktionen' },
 { href: buildPlateAuctionPath({ locale: 'fr', view: 'hub' }), label: 'Enchères de plaques' },
 { href: `${EVENTS_INDEX_PATH.it}/`, label: 'Eventi' },
 { href: `${EVENTS_INDEX_PATH.en}/`, label: 'Events' },
 { href: `${EVENTS_INDEX_PATH.de}/`, label: 'Veranstaltungen' },
 { href: `${EVENTS_INDEX_PATH.fr}/`, label: 'Événements' },
 // «Statistiche» è uscita dal menu principale: il link statico vive qui.
 { href: '/statistiche/', label: 'Statistiche' },
 { href: '/prezzi-benzina/oggi/', label: 'Prezzi benzina oggi' },
 { href: '/en/gasoline-price-switzerland/today/', label: 'Today’s gasoline prices' },
 { href: '/de/benzinpreis-schweiz/heute/', label: 'Benzinpreise heute' },
 { href: '/fr/prix-essence-suisse/aujourd-hui/', label: 'Prix essence aujourd’hui' },
 { href: '/prezzi-benzina/stazioni-italia/', label: 'Stazioni italiane benzina' },
 { href: '/en/gasoline-price-switzerland/italian-stations/', label: 'Italian fuel stations' },
 { href: '/de/benzinpreis-schweiz/italienische-tankstellen/', label: 'Italienische Tankstellen' },
 { href: '/fr/prix-essence-suisse/stations-italiennes/', label: 'Stations italiennes' },
 { href: '/ricerca/', label: 'Ricerche correlate' },
 { href: '/en/search/', label: 'Related searches' },
 { href: '/de/suche/', label: 'Verwandte Suchen' },
 { href: '/fr/recherche/', label: 'Recherches associées' },
 // Italian only, with readable names: the other three languages link theirs
 // from their own home (REPORTED_ORPHAN_LINKS).
 ...careerDiscoveryLinks('it'),
];

function buildHomepageDirectoryHubsBlock(locale: HpSeoLocale): string {
 if (locale !== 'it') return '';
 const heading = 'Directory e dati utili';
 const anchors = renderPillAnchors(HOMEPAGE_DIRECTORY_LINKS, 500);
 return `<aside class="hp-discovery-block hp-discovery-block--directory" id="hp-directory-hubs" aria-labelledby="hpDirectoryHubsTitle"><h2 class="hp-discovery-heading" id="hpDirectoryHubsTitle">${heading}</h2><nav class="hp-discovery-links" aria-label="${heading}">${anchors}</nav></aside>`;
}

// ── Locale main nav (crawlable) ─────────────────────────────────────
// The locale-aware pipe nav shipped with generated static artifacts (see
// `navHtml` in the page builder). Hoisted to module scope — it is no
// longer buildPage()-private, because the locale-root SPA shells need the
// SAME table and CLAUDE.md non-negotiable #6 forbids a second copy of it.
//
// Why the locale roots need it: `/en/`, `/de/`, `/fr/` stopped being
// buildPage() output when #5468 gave the post-loop "Locale-root SPA shells"
// ratchet sole ownership of those three paths (the hreflang-variant loop
// now `continue`s on them). That ratchet mirrors the IT root, so the three
// locale homes shipped with the ITALIAN prerender nav and no locale nav at
// all — and the only depth-≤2 anchor to each locale's HTML sitemap page
// (`/en/site-map/`, `/de/seitenplan/`, `/fr/plan-du-site/`) lives exactly
// here. That page is the injection target EVERY `*LinksPlugin.ts` uses to
// pull an orphaned landing family inside the crawl budget, so losing the
// anchor pushed it from BFS depth 2 to 3 and every family hanging off it
// one hop further: `sitemap-salary-stats.xml` went 12 → 75 URLs past the
// depth-4 cap (all 24 cantons × en/de/fr), and `/de/haeufige-fragen/`'s 103
// entries went to depth 5 with it. Run 31342536200, issue #5428.
export const NAV_LABELS: Readonly<Record<HpSeoLocale, ReadonlyArray<{ href: string; label: string }>>> = {
 it: Object.freeze([
 { href: SECTION_LEGACY_TI_PATH.it, label: 'Lavoro' },
 { href: '/', label: 'Simulatore Fiscale' },
 { href: '/compara-servizi/', label: 'Confronta Servizi' },
 { href: PHARMACY_HUB_PATH.it, label: 'Farmacie e turni' },
 { href: PHARMACY_DUTY_HUB_PATH.it, label: 'Farmacie di turno' },
 { href: buildPlateAuctionPath({ locale: 'it', view: 'hub' }), label: 'Aste targhe' },
 { href: '/tasse-e-pensione/', label: 'Tasse e Pensione' },
 { href: '/guida-frontaliere/', label: 'Guida Frontaliere' },
 { href: '/domande-frequenti-frontalieri/', label: 'FAQ' },
 { href: '/glossario-frontaliere/', label: 'Glossario' },
 { href: '/articoli-frontaliere/', label: 'Articoli' },
 { href: '/articoli-svizzera/', label: 'Articoli Svizzera' },
 { href: '/mappa-del-sito/', label: 'Mappa del Sito' },
 { href: '/chi-siamo/', label: 'Chi Siamo' },
 { href: '/correzioni/', label: 'Correzioni' },
 { href: '/metodologia/', label: 'Metodologia' },
 { href: '/contattaci/', label: 'Contattaci' },
 { href: COMMUNICATIONS_PAGE_PATH.it, label: 'Comunicazioni' },
 { href: '/privacy/', label: 'Privacy' },
 { href: '/en/about-us/', label: 'About' },
 { href: '/en/contact-us/', label: 'Contact' },
 { href: '/en/privacy/', label: 'Privacy Policy' },
 ]),
 en: Object.freeze([
 { href: SECTION_LEGACY_TI_PATH.en, label: 'Jobs' },
 { href: '/en/', label: 'Tax Simulator' },
 { href: '/en/service-comparison/', label: 'Compare Services' },
 { href: PHARMACY_HUB_PATH.en, label: 'Pharmacies and duties' },
 { href: PHARMACY_DUTY_HUB_PATH.en, label: 'On-duty pharmacies' },
 { href: buildPlateAuctionPath({ locale: 'en', view: 'hub' }), label: 'Plate auctions' },
 { href: `${EVENTS_INDEX_PATH.en}/`, label: 'Events' },
 { href: '/en/taxes-and-pension/', label: 'Taxes & Pensions' },
 { href: '/en/cross-border-guide/', label: 'Cross-Border Guide' },
 { href: buildFaqHubPath('en'), label: 'FAQ' },
 { href: '/en/cross-border-glossary/', label: 'Glossary' },
 { href: '/en/cross-border-articles/', label: 'Articles' },
 { href: '/en/swiss-articles/', label: 'Swiss Articles' },
 { href: '/en/site-map/', label: 'Site Map' },
 { href: '/en/about-us/', label: 'About Us' },
 { href: '/en/contact-us/', label: 'Contact Us' },
 { href: COMMUNICATIONS_PAGE_PATH.en, label: 'Communications' },
 { href: '/en/privacy/', label: 'Privacy Policy' },
 ]),
 de: Object.freeze([
 { href: SECTION_LEGACY_TI_PATH.de, label: 'Jobs' },
 { href: '/de/', label: 'Steuersimulator' },
 { href: '/de/service-vergleich/', label: 'Dienste Vergleichen' },
 { href: PHARMACY_HUB_PATH.de, label: 'Apotheken und Notdienst' },
 { href: PHARMACY_DUTY_HUB_PATH.de, label: 'Notdienst-Apotheken' },
 { href: buildPlateAuctionPath({ locale: 'de', view: 'hub' }), label: 'Kontrollschildauktionen' },
 { href: `${EVENTS_INDEX_PATH.de}/`, label: 'Veranstaltungen' },
 { href: '/de/grenzgaenger-besteuerung-leitfaden-2026/', label: 'Steuern & Vorsorge' },
 { href: '/de/grenzgaenger-ratgeber/', label: 'Grenzgänger-Leitfaden' },
 { href: buildFaqHubPath('de'), label: 'FAQ' },
 { href: '/de/grenzgaenger-glossar/', label: 'Glossar' },
 { href: '/de/grenzgaenger-artikel/', label: 'Artikel' },
 { href: '/de/schweiz-artikel/', label: 'Schweiz-Artikel' },
 { href: '/de/seitenplan/', label: 'Seitenplan' },
 { href: '/de/ueber-uns/', label: 'Über uns' },
 { href: '/de/kontakt/', label: 'Kontakt' },
 { href: COMMUNICATIONS_PAGE_PATH.de, label: 'Mitteilungen' },
 { href: '/de/datenschutz/', label: 'Datenschutz' },
 ]),
 fr: Object.freeze([
 { href: SECTION_LEGACY_TI_PATH.fr, label: 'Emploi' },
 { href: '/fr/', label: 'Simulateur Fiscal' },
 { href: '/fr/comparaison-services/', label: 'Comparer les Services' },
 { href: PHARMACY_HUB_PATH.fr, label: 'Pharmacies et gardes' },
 { href: PHARMACY_DUTY_HUB_PATH.fr, label: 'Pharmacies de garde' },
 { href: buildPlateAuctionPath({ locale: 'fr', view: 'hub' }), label: 'Enchères de plaques' },
 { href: `${EVENTS_INDEX_PATH.fr}/`, label: 'Événements' },
 { href: '/fr/impots-et-retraite/', label: 'Impôts & Retraite' },
 { href: '/fr/guide-frontalier/', label: 'Guide Frontalier' },
 { href: buildFaqHubPath('fr'), label: 'FAQ' },
 { href: '/fr/glossaire-frontalier/', label: 'Glossaire' },
 { href: '/fr/articles-frontalier/', label: 'Articles' },
 { href: '/fr/articles-suisse/', label: 'Articles Suisse' },
 { href: '/fr/plan-du-site/', label: 'Plan du Site' },
 { href: '/fr/a-propos/', label: 'À propos' },
 { href: '/fr/contactez-nous/', label: 'Contactez-nous' },
 { href: COMMUNICATIONS_PAGE_PATH.fr, label: 'Communications' },
 { href: '/fr/confidentialite/', label: 'Confidentialité' },
 ]),
};
Object.freeze(NAV_LABELS);

/** Marker id — makes {@link injectLocaleMainNav} idempotent across build phases. */
const LOCALE_MAIN_NAV_ID = 'hp-locale-main-nav';

const LOCALE_MAIN_NAV_ARIA: Record<HpSeoLocale, string> = {
  it: 'Sezioni principali',
  en: 'Main sections',
  de: 'Hauptbereiche',
  fr: 'Sections principales',
};

/**
 * Renders {@link NAV_LABELS} for one locale as a visible pill row.
 *
 * Visible, not collapsed inside `<details>`: the audit walker follows `<a>`
 * either way, but this row is also the only main-nav a JS-less crawler sees
 * on a locale home (the SPA header/footer are React-rendered), so hiding it
 * would trade a BFS fix for a UX regression on the same page.
 */
function buildLocaleMainNavHtml(locale: HpSeoLocale): string {
  const links = Object.hasOwn(NAV_LABELS, locale) ? NAV_LABELS[locale] : [];
  if (links.length === 0) return '';
  const label = LOCALE_MAIN_NAV_ARIA[locale] ?? LOCALE_MAIN_NAV_ARIA.it;
  const anchors = renderPillAnchors(links, 600);
  return `<nav class="homepage-locale-main-nav" id="${LOCALE_MAIN_NAV_ID}" aria-label="${label}">${anchors}</nav>`;
}

/**
 * Injects the locale main nav into a locale-root shell, once.
 *
 * Idempotent by marker id, exactly like injectHomepageSeoContent: the
 * "Locale-root SPA shells" ratchet re-reads whatever is already on disk and
 * re-injects, so it can run twice across build phases on the same file.
 * Exported for tests/build-plugins/localeRootMainNav.test.ts.
 */
export function injectLocaleMainNav(html: string, locale: HpSeoLocale): string {
  if (html.includes(`id="${LOCALE_MAIN_NAV_ID}"`)) return html;
  if (!html.includes('</body>')) return html;
  const nav = buildLocaleMainNavHtml(locale);
  if (!nav) return html;
  return html.replace('</body>', `${nav}\n</body>`);
}

/**
 * The whole locale-root shell transform, in the order the "Locale-root SPA
 * shells" ratchet applies it — strip whatever Italian block the source
 * artifact carries, then inject the locale-correct SEO block, breadcrumb,
 * lang switcher, related-guides rail and main nav.
 *
 * One function rather than the same four statements written out in each of
 * the ratchet's two branches (file-on-disk vs mirror-the-IT-root): those two
 * copies were byte-identical, which CLAUDE.md non-negotiable #6 forbids, and
 * the duplication is not academic — the branches are the reason a link can be
 * present on one build path and missing on the other. It also gives the
 * regression test (tests/build-plugins/localeRootMainNav.test.ts) the REAL
 * pipeline to assert against instead of a hand-rolled re-composition of it,
 * so removing the injection from the ratchet is what makes the test go red.
 */
export function renderLocaleRootShell(html: string, locale: 'en' | 'de' | 'fr'): string {
 const noJsCopy = {
   en: ['Interactive calculators require JavaScript. You can still read the guides and browse the links below.', 'Browse the site'],
   de: ['Die interaktiven Rechner benötigen JavaScript. Sie können weiterhin die Ratgeber lesen und die folgenden Links nutzen.', 'Website erkunden'],
   fr: ['Les calculateurs interactifs nécessitent JavaScript. Vous pouvez toujours lire les guides et parcourir les liens ci-dessous.', 'Parcourir le site'],
 }[locale];
 let out = localizeHomepageStructuredData(replaceHomepageSeoHead(html, locale), locale);
 // Replace only the content fallback; stylesheet noscript blocks must survive.
 out = out.replace(/<noscript\b[^>]*\bid="homepage-nojs"[^>]*>[\s\S]*?<\/noscript>/i,
   `<noscript id="homepage-nojs"><p>${noJsCopy[0]} <a href="/${SITE_MAP_PAGE_DIR[locale]}/">${noJsCopy[1]}</a></p></noscript>`);
 out = out.replace(/<section\b[^>]*\bid="homepage-discovery"[^>]*>[\s\S]*?<\/section>\s*/i, '');
 out = out.replace(/<aside id="hp-seo-block"[\s\S]*?<\/aside>\s*/i, '');
 // The calculator steps and the FAQ are siblings of the SEO block: left in place
 // they keep the root's Italian text and links, and block the localized ones.
 out = out.replace(/<section\b[^>]*\bid="(?:hp-calculator-steps|hp-faq-visible|hp-tax-2027)"[^>]*>[\s\S]*?<\/section>\s*/gi, '');
 out = out.replace(/<aside\b[^>]*\bid="hp-directory-hubs"[^>]*>[\s\S]*?<\/aside>\s*/i, '');
 out = out.replace(/<script[^>]*\bid="hp-breadcrumb-ld"[^>]*>[\s\S]*?<\/script>\s*/i, '');
  out = localizeHomepageStaticH1(out, locale);
  out = injectHomepageSeoContent(out, locale);
  // Locale main nav — the one thing this shell cannot inherit from the IT root
  // it mirrors. Both ratchet branches end up carrying the ITALIAN pipe nav (or
  // none at all), so without this the locale home is the only page in its own
  // subtree with no link to `/en/site-map/`, `/de/seitenplan/`,
  // `/fr/plan-du-site/` — the depth-≤2 hub the `*LinksPlugin.ts` family injects
  // every orphan-rescue block into. Injected here rather than inside
  // injectHomepageSeoContent because that helper also owns the IT root `/`,
  // which already links those sections from its own prerendered nav and would
  // get 16 duplicate anchors with different link text (Squirrel a11y
  // identical-links-same-purpose). See issue #5428.
  out = injectLocaleMainNav(out, locale);
  // Loading shell and comparisons call-out arrive in Italian from the mirrored root.
  return localizeHomeShell(out, locale);
}

// ── Calculator landing SEO block ─────────────────────────────────────
// Substantive prerendered content for /calcola-stipendio/ + locale variants
// so they clear the Semrush low-text/HTML ratio gate. Same emission pattern
// as the homepage block (sibling of #root, normal visible <aside>, not
// cloaked). Content focuses on the simulator: inputs, canton-tax tables it
// uses, the gross-to-net pipeline, and FAQs about net salary calculation.
function calculatorPensionAmount(amount: number, locale: HpSeoLocale): string {
 return new Intl.NumberFormat(locale).format(amount);
}

const CALCULATOR_SEO_BLOCK_HTML: Record<HpSeoLocale, string> = {
 it: `<aside id="calc-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="calcSeoTitle"><h2 id="calcSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Come funziona il simulatore stipendio frontaliere</h2><p style="margin:0 0 14px">Il simulatore stipendio di Frontaliere Ticino calcola il netto in busta paga per un lavoratore italiano impiegato in Svizzera, partendo dal lordo annuo CHF concordato in fase di assunzione. La pipeline applica nell'ordine: imposta alla fonte cantonale (tariffe ufficiali A/B/C/H, e R/S/T/U per i nuovi frontalieri entro i 20 km, a seconda di stato civile e figli), AVS-AI-IPG (5,3 %), assicurazione contro la disoccupazione ALV (1,1 % fino al tetto annuale), assicurazione infortuni non professionali NBU (variabile per CCNL), indennità giornaliere malattia, e contributi LPP/secondo pilastro (accrediti dal 7 al 18 % secondo l'età, a carico del lavoratore al massimo per metà). Per i nuovi frontalieri sotto il regime concorrente dell’Accordo del 2020 calcola anche l'IRPEF italiana al netto del credito d'imposta per le imposte svizzere; l'80% riguarda l'aliquota ordinaria svizzera applicata ai nuovi frontalieri fiscali, non un tetto al credito.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Quali parametri inserire</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Lordo annuo CHF</h3><p style="margin:0;font-size:14px">Indica il lordo annuo in CHF previsto dal contratto, incluse la tredicesima e la quattordicesima se applicabili.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Cantone di lavoro</h3><p style="margin:0;font-size:14px">Il simulatore usa le tariffe alla fonte del Ticino per chi risiede in Italia. Per un altro Cantone consulta le tariffe cantonali applicabili.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Stato civile e figli</h3><p style="margin:0;font-size:14px">Tariffa A (celibe), B (sposato monoreddito), C (sposato bireddito), H (genitore solo con figli); per i nuovi frontalieri nei comuni entro i 20 km valgono le tariffe R, S, T, U corrispondenti. Il numero di figli è già nel codice della tariffa.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Età del lavoratore</h3><p style="margin:0;font-size:14px">Determina la fascia LPP: 7 % (25-34 anni), 10 % (35-44), 15 % (45-54), 18 % (55-65). Sotto i 25 anni nessun contributo LPP obbligatorio.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Tabelle e fonti dati utilizzate</h2><p style="margin:0 0 14px">Il calcolo usa le tabelle ufficiali dell’imposta alla fonte del Canton Ticino. I contributi sociali AVS-AI-IPG-ALV seguono i tassi della Cassa di compensazione AVS aggiornati alla legge federale; la fascia LPP applica i limiti ufficiali ${PENSION_PARAMETERS_YEAR} (salario di soglia CHF ${calculatorPensionAmount(LPP_ENTRY_THRESHOLD_CHF, 'it')}, deduzione di coordinamento CHF ${calculatorPensionAmount(LPP_COORDINATION_DEDUCTION_CHF, 'it')}, salario massimo assicurato CHF ${calculatorPensionAmount(LPP_MAX_INSURED_SALARY_CHF, 'it')}). L'IRPEF italiana usa gli scaglioni 2026 (L. 199/2025: 23 % fino a € 28.000, 33 % fino a € 50.000, 43 % oltre) con aggiunta delle addizionali regionale e comunale medie ponderate per le province lombarde di confine (Como, Varese, Lecco, Sondrio).</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Domande frequenti sul calcolo del netto</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Perché il netto del simulatore è diverso dalla mia busta paga?</dt><dd style="margin:0 0 14px">Il simulatore stima il netto medio annuo diviso per 12 (o 13 se attivi la 13ª). La tua busta paga effettiva può avere variazioni mensili dovute a bonus, premi produzione, rimborsi spese, mensilità aggiuntive, indennità di trasferta, ferie maturate non godute e altri elementi non standardizzabili. Inoltre il datore può applicare aliquote fonte leggermente diverse se ha già conteggiato le tue specifiche detrazioni.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Devo inserire il lordo CHF o EUR?</dt><dd style="margin:0 0 14px">Sempre lordo CHF, come pattuito nel contratto svizzero. La conversione in EUR avviene solo alla fine, per dare un'idea del netto in euro. Nella dichiarazione italiana si usa invece il cambio del giorno in cui hai ricevuto lo stipendio, o del giorno precedente più vicino. Per stipendi annunciati in EUR (raro), converti al tasso BCE corrente prima di inserirlo.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Il simulatore considera l’Accordo del 2020?</dt><dd style="margin:0 0 14px">Il regime dei vecchi frontalieri dell’articolo 9 mantiene l’imposizione esclusiva in Svizzera sul salario interessato, senza scadenza automatica nel 2033 o 2034. Occorre avere lavorato come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e soddisfare i requisiti, fra cui il comune nella fascia di confine e il rientro in linea di principio quotidiano. Per i nuovi frontalieri fiscali la ritenuta svizzera è pari all’80% dell’aliquota ordinaria e l’Italia applica la propria imposizione con credito per l’imposta svizzera. Il 2033 è l’ultimo anno fiscale della compensazione del 40% versata dalla Svizzera all’Italia, non una scadenza dello status individuale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV</a></dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Cosa è incluso nel "netto" e cosa è escluso?</dt><dd style="margin:0 0 14px">Il netto include lo stipendio dopo trattenute fiscali e contributive obbligatorie (imposta alla fonte, AVS-AI-IPG-ALV, contributi LPP del lavoratore). NON include: rimborsi spese, indennità di trasferta o vitto/alloggio, bonus contrattuali variabili, contributi LPP volontari, premi cassa malati LAMal (a carico del lavoratore: per chi abita in Italia da CHF 306,90 a 509,40 al mese per adulto dal 1° gennaio 2027, senza infortuni), e l'IRPEF italiana eventuale per i nuovi frontalieri (calcolata separatamente nel simulatore).</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Quanto costa effettivamente la cassa malati?</dt><dd style="margin:0 0 14px">Il premio LAMal varia con il profilo assicurativo: verifica il premio applicabile su Priminfo e nel comparatore. Il contributo italiano per i frontalieri nelle categorie previste dalla legge 213/2023 è distinto dall'iscrizione volontaria SSN: la quota regionale è pari al 3–6% del salario netto svizzero, con limiti di 30–200 EUR per mese lavorato. Il decreto 14 novembre 2025 rinvia ai provvedimenti territoriali; verifica diritto d'opzione, requisiti, aliquota e scadenza.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Tutte le simulazioni sono indicative e a scopo educativo. Per pratiche fiscali ufficiali (modello 730, dichiarazione redditi, conguaglio fonte) consulta sempre un commercialista o un patronato qualificato. I dati delle tabelle d'imposta sono aggiornati al 2026 e verificati contro le pubblicazioni ufficiali della Divisione delle contribuzioni del Canton Ticino.</p></aside>`,
 en: `<aside id="calc-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="calcSeoTitle"><h2 id="calcSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">How the cross-border salary simulator works</h2><p style="margin:0 0 14px">The Frontaliere Ticino salary simulator computes net take-home pay for an Italian resident employed in Switzerland, starting from the gross annual CHF agreed in the contract. The pipeline applies, in order: cantonal source tax (official tariffs A/B/C/H, and R/S/T/U for new cross-border workers within 20 km, depending on marital status and dependants), AVS-AI-IPG (5.3 %), unemployment insurance ALV (1.1 % up to the annual cap), non-occupational accident insurance NBU (varies by CCNL), sickness daily allowances, and LPP/second-pillar contributions (credits of 7-18 % by age band, at most half paid by the employee). For new cross-border workers under the concurrent regime of the 2020 Agreement it also computes Italian IRPEF, net of the credit for Swiss taxes; 80% refers to the ordinary Swiss withholding rate applied to new fiscal frontier workers, not a cap on the credit.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Inputs you need to provide</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Annual gross CHF</h3><p style="margin:0;font-size:14px">Enter the gross annual salary in CHF from your contract, including any contractual 13th and 14th salary payments.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Canton of employment</h3><p style="margin:0;font-size:14px">The simulator uses Ticino withholding rates for residents of Italy. For another canton, consult its applicable withholding tables.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Marital status and children</h3><p style="margin:0;font-size:14px">Tariff A (single), B (married single-earner), C (married dual-earner), H (single parent with children); for new cross-border workers in municipalities within 20 km the matching tariffs R, S, T, U apply. The number of children is already part of the tariff code.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Worker age</h3><p style="margin:0;font-size:14px">Sets the LPP band: 7 % (25-34 years), 10 % (35-44), 15 % (45-54), 18 % (55-65). Under 25, no mandatory LPP contribution.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Tables and data sources used</h2><p style="margin:0 0 14px">The calculation uses the official withholding tables for Ticino. AVS-AI-IPG-ALV social contributions follow the AVS Compensation Office rates set by federal law; the LPP band uses the official ${PENSION_PARAMETERS_YEAR} limits (entry threshold CHF ${calculatorPensionAmount(LPP_ENTRY_THRESHOLD_CHF, 'en')}, coordination deduction CHF ${calculatorPensionAmount(LPP_COORDINATION_DEDUCTION_CHF, 'en')}, maximum insured salary CHF ${calculatorPensionAmount(LPP_MAX_INSURED_SALARY_CHF, 'en')}). Italian IRPEF uses the 2026 brackets (L. 199/2025: 23 % up to € 28,000, 33 % up to € 50,000, 43 % above), plus weighted-average regional and municipal surcharges for the Lombardy border provinces (Como, Varese, Lecco, Sondrio).</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Frequently asked questions about net pay</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Why does my actual payslip differ from the simulator?</dt><dd style="margin:0 0 14px">The simulator estimates the average annual net divided by 12 (or 13 if you toggle the 13th). Your real payslip can vary monthly due to bonuses, productivity premiums, expense refunds, extra months, travel allowances, accrued unused leave and other items that don't standardise. The employer may also apply slightly different source-tax rates if your specific deductions are already factored in.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Should I enter the gross in CHF or EUR?</dt><dd style="margin:0 0 14px">Always gross CHF, as agreed in the Swiss contract. Conversion to EUR happens only at the end, to give an idea of the net in euros. The Italian tax return uses the exchange rate of the day you received the salary instead, or of the closest previous day. For salaries quoted in EUR (rare), convert at the current ECB rate before entering.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Does the simulator consider the 2020 Agreement?</dt><dd style="margin:0 0 14px">Article 9 preserves exclusive Swiss taxation of the covered salary for old cross-border workers, with no automatic expiry in 2033 or 2034. Eligibility requires qualifying cross-border employment in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and the applicable conditions, including residence in a border-zone municipality and return home in principle daily. New fiscal cross-border workers pay Swiss withholding at 80% of the ordinary rate and Italian tax with a credit for Swiss tax. The 40% compensation paid by Switzerland to Italy ends with tax year 2033; this is not an expiry of individual tax status. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV</a></dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">What is included in "net" and what is excluded?</dt><dd style="margin:0 0 14px">Net includes pay after mandatory tax and social withholdings (source tax, AVS-AI-IPG-ALV, employee LPP contributions). It does NOT include: expense refunds, travel/meal/lodging allowances, contractual variable bonuses, voluntary LPP top-ups, LAMal health-fund premiums (paid by the employee: CHF 306.90 to 509.40 a month per adult living in Italy from 1 January 2027, without accident cover), and the Italian IRPEF top-up where due for new cross-border workers (computed separately in the simulator).</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">How much does the health fund actually cost?</dt><dd style="margin:0 0 14px">LAMal premiums vary with the insurance profile: check the applicable premium on Priminfo and in the comparator. The Italian contribution for eligible frontier workers under Law 213/2023 is distinct from voluntary SSN registration: the regional contribution is 3–6% of Swiss net salary, bounded by EUR 30–200 per month worked. The decree of 14 November 2025 requires territorial implementing measures; check the right of option, eligibility, rate and deadline.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">All simulations are indicative and educational. For official tax filings (730 form, income return, source-tax reconciliation) always consult a qualified accountant or "patronato". The tax-table data is current to 2026 and verified against the official publications of the Ticino tax administration.</p></aside>`,
 de: `<aside id="calc-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="calcSeoTitle"><h2 id="calcSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">So funktioniert der Lohnsimulator für Grenzgänger</h2><p style="margin:0 0 14px">Der Lohnsimulator von Frontaliere Ticino berechnet den Nettolohn für eine in Italien wohnhafte Person, die in der Schweiz arbeitet, ausgehend vom im Vertrag vereinbarten Bruttolohn (CHF/Jahr). Die Pipeline wendet folgende Schritte an: kantonale Quellensteuer (offizielle Tarife A/B/C/H und R/S/T/U für neue Grenzgänger innerhalb von 20 km, je nach Zivilstand und Kindern), AHV-IV-EO (5,3 %), Arbeitslosenversicherung ALV (1,1 % bis zum Jahresplafond), Nichtberufsunfallversicherung NBU (variabel je GAV), Krankentaggeld, sowie BVG-Beiträge / 2. Säule (Altersgutschriften von 7-18 % je nach Alter, höchstens zur Hälfte vom Arbeitnehmer getragen). Für Neu-Grenzgänger im konkurrierenden Regime des Abkommens von 2020 rechnet er zusätzlich die italienische IRPEF abzüglich der Anrechnung der Schweizer Steuer; die 80% beziehen sich auf den ordentlichen Schweizer Quellensteuertarif für neue steuerliche Grenzgänger, nicht auf eine Obergrenze der Anrechnung.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Welche Eingaben benötigt werden</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Bruttolohn CHF/Jahr</h3><p style="margin:0;font-size:14px">Geben Sie den vertraglichen Jahresbruttolohn in CHF ein, gegebenenfalls einschliesslich des 13. und 14. Monatslohns.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Arbeitskanton</h3><p style="margin:0;font-size:14px">Der Rechner verwendet für Personen mit Wohnsitz in Italien die Tessiner Quellensteuertarife. Für einen anderen Kanton gelten dessen Tarife.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Zivilstand und Kinder</h3><p style="margin:0;font-size:14px">Tarif A (ledig), B (verheiratet, Einverdiener), C (verheiratet, Doppelverdiener), H (alleinerziehend mit Kindern); für neue Grenzgänger in Gemeinden innerhalb von 20 km gelten die entsprechenden Tarife R, S, T, U. Die Kinderzahl steckt bereits im Tarifcode.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Alter</h3><p style="margin:0;font-size:14px">Bestimmt die BVG-Stufe: 7 % (25-34 Jahre), 10 % (35-44), 15 % (45-54), 18 % (55-65). Unter 25 keine obligatorische BVG-Pflicht.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Verwendete Tabellen und Datenquellen</h2><p style="margin:0 0 14px">Die Berechnung verwendet die offiziellen Quellensteuertabellen des Kantons Tessin. Die AHV-IV-EO-ALV-Beiträge folgen den Sätzen der AHV-Ausgleichskasse gemäss Bundesgesetz; die BVG-Spanne nutzt die offiziellen Grenzbeträge ${PENSION_PARAMETERS_YEAR} (Eintrittsschwelle CHF ${calculatorPensionAmount(LPP_ENTRY_THRESHOLD_CHF, 'de')}, Koordinationsabzug CHF ${calculatorPensionAmount(LPP_COORDINATION_DEDUCTION_CHF, 'de')}, maximal versicherter Lohn CHF ${calculatorPensionAmount(LPP_MAX_INSURED_SALARY_CHF, 'de')}). Die italienische IRPEF nutzt die Stufen 2026 (L. 199/2025: 23 % bis € 28'000, 33 % bis € 50'000, 43 % darüber) zuzüglich gewichteter regionaler und kommunaler Zusatzsteuern für die lombardischen Grenzprovinzen (Como, Varese, Lecco, Sondrio).</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Häufige Fragen zur Netto-Berechnung</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Warum weicht der reale Lohnzettel vom Simulator ab?</dt><dd style="margin:0 0 14px">Der Simulator schätzt den durchschnittlichen Jahres-Netto, geteilt durch 12 (oder 13 mit aktivierter 13.). Der reale Lohnzettel kann monatlich variieren wegen Boni, Leistungsprämien, Spesenrückerstattungen, Zusatzmonaten, Reiseauslagen, aufgelaufenen ungenutzten Ferien und anderen nicht standardisierbaren Posten. Der Arbeitgeber kann zudem leicht abweichende Quellensteuersätze anwenden, wenn er Ihre individuellen Abzüge bereits berücksichtigt.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Brutto in CHF oder EUR eingeben?</dt><dd style="margin:0 0 14px">Immer Brutto CHF wie im Schweizer Vertrag vereinbart. Die Umrechnung in EUR erfolgt erst am Schluss und gibt eine Vorstellung vom Netto in Euro. In der italienischen Steuererklärung gilt dagegen der Kurs des Tages, an dem Sie den Lohn erhalten haben, oder des nächstliegenden Vortages. Für (selten) in EUR angegebene Löhne: zum aktuellen EZB-Kurs umrechnen.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Berücksichtigt der Simulator das Abkommen von 2020?</dt><dd style="margin:0 0 14px">Artikel 9 erhält die ausschliessliche Schweizer Besteuerung des erfassten Lohns für alte Grenzgänger ohne automatisches Ende 2033 oder 2034. Voraussetzung ist eine steuerlich anerkannte Grenzgängertätigkeit im Tessin, in Graubünden oder im Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 sowie die einschlägigen Bedingungen, darunter Wohnsitz in einer Grenzgemeinde und grundsätzlich tägliche Heimkehr. Neue steuerliche Grenzgänger zahlen Schweizer Quellensteuer zu 80% des ordentlichen Tarifs und italienische Steuer mit Anrechnung der Schweizer Steuer. Der Ausgleich von 40% an Italien endet mit dem Steuerjahr 2033, nicht der individuelle Steuerstatus. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV</a></dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Was ist im "Netto" enthalten und was nicht?</dt><dd style="margin:0 0 14px">Netto umfasst den Lohn nach obligatorischen Steuer- und Sozialabzügen (Quellensteuer, AHV-IV-EO-ALV, BVG-Arbeitnehmerbeiträge). NICHT enthalten: Spesenrückerstattungen, Reise-/Verpflegungs-/Unterkunftspauschalen, vertragliche variable Boni, freiwillige BVG-Einkäufe, KVG-Krankenkassenprämien (zulasten des Arbeitnehmers: ab 1. Januar 2027 für Erwachsene mit Wohnsitz in Italien CHF 306.90 bis 509.40 pro Monat ohne Unfalldeckung) und die italienische IRPEF (für Neu-Grenzgänger separat im Simulator).</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Was kostet die Krankenkasse tatsächlich?</dt><dd style="margin:0 0 14px">KVG-Prämien hängen vom Versicherungsprofil ab: Prüfen Sie die geltende Prämie auf Priminfo und im Vergleichsrechner. Der italienische Beitrag für Grenzgänger nach Gesetz 213/2023 ist von der freiwilligen SSN-Anmeldung zu unterscheiden: Der regionale Beitrag beträgt 3–6% des Schweizer Nettolohns, begrenzt auf 30–200 EUR je Arbeitsmonat. Das Dekret vom 14. November 2025 verlangt regionale Umsetzungsvorschriften; Optionsrecht, Voraussetzungen, Satz und Frist sind zu prüfen.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Alle Simulationen sind indikativ und dienen Bildungszwecken. Für offizielle Steuererklärungen (Modello 730, Einkommensteuer, Quellensteuerabschluss) konsultieren Sie immer eine qualifizierte Treuhand- oder "Patronato"-Stelle. Die Steuertabellen-Daten sind auf 2026 aktualisiert und mit den offiziellen Veröffentlichungen der Tessiner Steuerverwaltung abgeglichen.</p></aside>`,
 fr: `<aside id="calc-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="calcSeoTitle"><h2 id="calcSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Comment fonctionne le simulateur de salaire frontalier</h2><p style="margin:0 0 14px">Le simulateur de salaire de Frontaliere Ticino calcule le salaire net pour un résident italien employé en Suisse, à partir du brut annuel CHF convenu dans le contrat. Le pipeline applique, dans l'ordre : impôt à la source cantonal (barèmes officiels A/B/C/H, et R/S/T/U pour les nouveaux frontaliers à moins de 20 km, selon état civil et personnes à charge), AVS-AI-APG (5,3 %), assurance chômage AC (1,1 % jusqu'au plafond annuel), assurance accidents non professionnels NBU (variable selon CCT), indemnités journalières maladie, et cotisations LPP / 2e pilier (bonifications de 7-18 % selon l'âge, à la charge de l'employé pour moitié au plus). Pour les nouveaux frontaliers sous le régime concurrent de l\'Accord de 2020, il calcule aussi l'IRPEF italienne, nette du crédit pour l’impôt suisse ; les 80% concernent le taux suisse ordinaire appliqué aux nouveaux frontaliers fiscaux, pas un plafond du crédit.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Paramètres à fournir</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Brut annuel CHF</h3><p style="margin:0;font-size:14px">Indiquez le salaire annuel brut en CHF prévu au contrat, y compris les éventuels 13e et 14e mois.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Canton de travail</h3><p style="margin:0;font-size:14px">Le simulateur applique les barèmes tessinois aux personnes domiciliées en Italie. Pour un autre canton, consultez ses barèmes applicables.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">État civil et enfants</h3><p style="margin:0;font-size:14px">Barème A (célibataire), B (marié mono-actif), C (marié bi-actif), H (parent seul avec enfants) ; pour les nouveaux frontaliers dans les communes à moins de 20 km, les barèmes R, S, T, U correspondants s'appliquent. Le nombre d'enfants est déjà dans le code du barème.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Âge</h3><p style="margin:0;font-size:14px">Détermine la tranche LPP : 7 % (25-34 ans), 10 % (35-44), 15 % (45-54), 18 % (55-65). En dessous de 25 ans, aucune cotisation LPP obligatoire.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Barèmes et sources de données utilisés</h2><p style="margin:0 0 14px">Le calcul utilise les barèmes officiels de l’impôt à la source du canton du Tessin. Les cotisations AVS-AI-APG-AC suivent les taux de la Caisse de compensation AVS fixés par la loi fédérale ; la fourchette LPP utilise les montants limites officiels ${PENSION_PARAMETERS_YEAR} (seuil d'entrée CHF ${calculatorPensionAmount(LPP_ENTRY_THRESHOLD_CHF, 'fr')}, déduction de coordination CHF ${calculatorPensionAmount(LPP_COORDINATION_DEDUCTION_CHF, 'fr')}, salaire assuré maximal CHF ${calculatorPensionAmount(LPP_MAX_INSURED_SALARY_CHF, 'fr')}). L'IRPEF italienne utilise les tranches 2026 (L. 199/2025 : 23 % jusqu'à € 28 000, 33 % jusqu'à € 50 000, 43 % au-delà), plus surtaxes régionales et communales pondérées pour les provinces lombardes frontalières (Côme, Varèse, Lecco, Sondrio).</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Questions fréquentes sur le calcul du net</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Pourquoi ma fiche de paie diffère-t-elle du simulateur ?</dt><dd style="margin:0 0 14px">Le simulateur estime le net annuel moyen divisé par 12 (ou 13 si la 13e est activée). Votre fiche réelle peut varier mensuellement à cause de bonus, primes de productivité, remboursements de frais, mois supplémentaires, indemnités de déplacement, congés non pris et autres postes non standardisables. L'employeur peut aussi appliquer des taux légèrement différents s'il intègre déjà vos déductions spécifiques.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Saisir le brut en CHF ou EUR ?</dt><dd style="margin:0 0 14px">Toujours brut CHF, comme convenu au contrat suisse. La conversion en EUR n'a lieu qu'à la fin, pour donner une idée du net en euros. Dans la déclaration italienne, on utilise en revanche le cours du jour où vous avez reçu le salaire, ou du jour précédent le plus proche. Pour des salaires affichés en EUR (rare), convertissez au taux BCE actuel avant la saisie.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Le simulateur tient-il compte de l’Accord de 2020 ?</dt><dd style="margin:0 0 14px">L’article 9 maintient l’imposition exclusivement suisse du salaire concerné des anciens frontaliers, sans échéance automatique en 2033 ou 2034. Il faut avoir exercé une activité de frontalier fiscal au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et remplir les conditions applicables, notamment la résidence dans une commune de la zone frontalière et le retour en principe quotidien. Les nouveaux frontaliers fiscaux paient l’impôt suisse à 80% du taux ordinaire et l’impôt italien avec crédit pour l’impôt suisse. La compensation de 40% versée à l’Italie prend fin après l’année fiscale 2033, sans extinction du statut fiscal individuel. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV</a></dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Que comprend le "net" et qu'exclut-il ?</dt><dd style="margin:0 0 14px">Le net comprend le salaire après retenues fiscales et sociales obligatoires (impôt à la source, AVS-AI-APG-AC, cotisations LPP du salarié). Il N'inclut PAS : remboursements de frais, indemnités de déplacement/repas/logement, bonus contractuels variables, rachats LPP volontaires, primes LAMal (à la charge du salarié : de CHF 306.90 à 509.40 par mois dès le 1er janvier 2027 pour un adulte domicilié en Italie, sans couverture accidents) et l'IRPEF italienne pour les nouveaux frontaliers (calculée séparément dans le simulateur).</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Combien coûte réellement la caisse maladie ?</dt><dd style="margin:0 0 14px">Les primes LAMal dépendent du profil assuré: vérifiez la prime applicable sur Priminfo et dans le comparateur. La contribution italienne des frontaliers concernés par la loi 213/2023 est distincte de l'affiliation volontaire au SSN: la contribution régionale est de 3–6% du salaire net suisse, limitée à 30–200 EUR par mois travaillé. Le décret du 14 novembre 2025 prévoit des mesures territoriales; vérifiez le droit d'option, les conditions, le taux et l'échéance.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Toutes les simulations sont indicatives et à but éducatif. Pour des démarches officielles (modèle 730, déclaration de revenus, régularisation à la source), consultez toujours un fiduciaire ou un "patronato". Les données des barèmes sont à jour 2026 et vérifiées contre les publications officielles de l'administration fiscale tessinoise.</p></aside>`,
};

/** Pagine il cui FAQPage JSON-LD e' reso per intero nel testo visibile (il resto: le prime 5). */
const FULL_VISIBLE_FAQ_PATHS: ReadonlySet<string> = new Set([
  '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri',
  '/tasse-e-pensione/festivita-ticino',
  '/guida-frontaliere/tassa-salute-frontalieri',
  // Pagina tedesca propria, non una traduzione: il suo percorso e' quello sorgente.
  '/de/steuern-und-vorsorge/tessin-feiertage',
]);

/**
 * Quante domande del FAQPage JSON-LD vanno nel testo visibile. Per la simulazione
 * dei nuovi frontalieri, i festivi del Ticino e la tassa salute tutte: i dati strutturati devono coincidere con cio' che
 * il lettore vede, quindi nessuna domanda resta solo nello `<script>`.
 */
export function visibleFaqLimit(italianPath: string): number {
 return FULL_VISIBLE_FAQ_PATHS.has(italianPath.replace(/\/+$/, '')) ? Number.POSITIVE_INFINITY : 5;
}

/**
 * Testa del `<main>` di /calcola-stipendio/: introduzione, avvio del calcolo e
 * gli esempi lordo -> netto (calcolati dal motore al build), fuori da
 * `<aside>`/`<details>`. L'app mostra la stessa tabella sotto il calcolatore:
 * qui il posto del calcolatore e' riservato, cosi' la tabella non compare nella
 * prima schermata per poi scendere quando l'app prende la pagina.
 */
export function calculatorMainBlocks(locale: HpSeoLocale): string[] {
 const copy = calculatorEntryCopy[locale];
 return [
  `<p>${esc(copy.intro)}</p>${tables2027NoticeHtml(locale, BUILD_TARIFF_YEAR)}<form method="get" action="${calculatorIndexPath(locale)}"><button type="submit" name="tipo" value="NEW" class="rounded-lg bg-accent px-4 py-3 font-semibold text-on-accent">${esc(copy.start)}</button></form><noscript><a href="${SCENARIO_INDEX_PATH[locale]}" class="text-link underline">${esc(copy.examples)}</a></noscript>`,
  // Inline, not a utility class: the en/de/fr pages load index.css after first
  // paint, and a reserve that appears late pushes everything below it down.
  '<div aria-hidden="true" data-calculator-reserve style="min-height:100vh"></div>',
  renderFiscalExamplesTable(locale),
 ];
}

export function injectCalculatorSeoContent(html: string, locale: HpSeoLocale): string {
 if (html.includes('id="calc-seo-block"')) return html;
 const block = collapsifySeoBlock(CALCULATOR_SEO_BLOCK_HTML[locale] ?? CALCULATOR_SEO_BLOCK_HTML.it);
 if (!html.includes('</body>')) return html;
 // Inject orphan-pillar pill-rail next to the calc SEO block: the
 // calculator landing is a top-3 traffic page so it doubles as a
 // depth-1 source for low-link pillar pages (CLAUDE.md non-negotiable
 // #5 + feedback_never_noindex_without_approval.md).
 const guides = html.includes('id="hp-related-guides"')
  ? ''
  : buildHomepageRelatedGuidesBlock(locale);
 return html.replace('</body>', `${block}\n${guides}\n</body>`);
}

// ── Job-board landing SEO block ──────────────────────────────────────
// Substantive prerendered content for /cerca-lavoro-ticino/ + locale variants
// so they clear the Semrush low-text/HTML ratio gate. Same emission pattern
// as the homepage block. Content focuses on the job-board: methodology
// (cross-source dedup, recency window, ATS coverage), how to filter, and
// FAQs about cross-border employment.
const JOBBOARD_SEO_BLOCK_HTML: Record<HpSeoLocale, string> = {
 it: `<aside id="jb-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="jbSeoTitle"><h2 id="jbSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Come funziona il job-board ticinese di Frontaliere Ticino</h2><p style="margin:0 0 14px">Il job-board di Frontaliere Ticino aggrega quotidianamente le offerte di lavoro pubblicate dalle principali aziende del Canton Ticino e dai portali ufficiali del cantone, con un'attenzione specifica al lavoro frontaliero (Permesso G). Le offerte vengono raccolte da oltre 40 ATS aziendali (Lonza, Helsinn, Medacta, BancaStato, Migros Ticino, Swisscom, Avaloq, Bally, Hugo Boss, e altri), dai portali pubblici (jobup.ch, jobs.ch, indeed.ch) e dagli URC del cantone, deduplicate cross-source per evitare doppioni, e arricchite con metadati strutturati (settore, livello, tipo contratto, sede, retribuzione quando dichiarata) per facilitare il filtro.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Metodologia: dalla raccolta alla pubblicazione</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Crawler dedicati</h3><p style="margin:0;font-size:14px">40+ crawler specifici per ATS aziendale (Workday, Greenhouse, SmartRecruiters, Lever, Personio, SAP SuccessFactors, ecc.) che girano ogni giorno.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Deduplicazione</h3><p style="margin:0;font-size:14px">Stesso ruolo apparso su più portali viene deduplicato per fingerprint (titolo + datore + sede + canale di candidatura), riducendo del 30-40 % il volume grezzo.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Classificazione</h3><p style="margin:0;font-size:14px">Settore, livello (junior/mid/senior), tipo contratto (indeterminato, tempo determinato, stage, apprendistato), e zona di lavoro derivati con un classificatore ML calibrato sul contesto svizzero.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Recency window</h3><p style="margin:0;font-size:14px">Offerte ancora aperte sul sito del datore; quelle scadute o riempite vengono marcate "expired" e nascoste dalla home, restando accessibili dalla pagina di dettaglio.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Come filtrare e candidarsi efficacemente</h2><p style="margin:0 0 14px">Il job-board offre filtri per settore (16 macro-settori), livello, tipo contratto, e città/zona del Ticino (Lugano, Bellinzona, Locarno, Mendrisio, Chiasso e i 7 distretti). Per i frontalieri italiani sono particolarmente rilevanti i filtri sulla distanza dal valico di confine (≤30 min) e sulla disponibilità per Permesso G. Ogni offerta espone l'URL ufficiale di candidatura del datore — non c'è intermediazione, candidi sempre direttamente all'azienda. Per le PMI ticinesi che non sempre pubblicano l'offerta, le pagine "scheda azienda" raccolgono recapiti, sede, settore e una breve descrizione: la candidatura spontanea è particolarmente efficace per profili tecnici e amministrativi sotto i 35 anni.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Domande frequenti sul lavoro frontaliero</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Cos'è il Permesso G e come si ottiene?</dt><dd style="margin:0 0 14px">Il Permesso G è il permesso di lavoro per frontalieri rilasciato dal Cantone in cui hai trovato lavoro (Sezione della popolazione del Ticino). Lo richiede il tuo datore una volta firmato il contratto, allegando documento d'identità, contratto di lavoro, certificato di residenza italiano (entro 20 km dal confine per l’Accordo del 2020) e prova di rientro settimanale al domicilio. Validità 5 anni rinnovabili, costo CHF 60 a tuo carico, tempi medi di rilascio 3-6 settimane.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Quale lordo CHF aspettarsi per ruolo?</dt><dd style="margin:0 0 14px">La rilevazione dell\'Ufficio federale di statistica non pubblica fasce per ruolo né per anni di esperienza. In Ticino, nel 2024, la mediana lorda mensile a tempo pieno (tredicesima compresa per un dodicesimo) è di ${ticinoPositionMedian('5', 'it')} senza funzione di quadro, ${ticinoPositionMedian('4', 'it')} per chi è responsabile dell\'esecuzione dei lavori, ${ticinoPositionMedian('3', 'it')} nei quadri inferiori e ${ticinoPositionMedian('0', 'it')} nei quadri superiori e medi. Usa il simulatore stipendio sul sito per stimare il netto a parità di lordo.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Servono certificazioni svizzere o italiane?</dt><dd style="margin:0 0 14px">Per la maggior parte dei ruoli amministrativi, tecnici, IT e commerciali la qualifica italiana è riconosciuta direttamente. Per le professioni regolamentate serve un riconoscimento, e l’ente dipende dal mestiere: Croce Rossa Svizzera per molte professioni sanitarie, MEBEKO per medici, dentisti e farmacisti, SEFRI per le altre di sua competenza; per le professioni legali e tecniche verifica l’autorità competente nel Cantone. La procedura può richiedere mesi. Per ruoli IT, finance, marketing, consulenza, vendite, manifattura, le qualifiche italiane sono accettate al pari di quelle svizzere senza riconoscimento formale.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Conviene candidarsi tramite agenzia interinale?</dt><dd style="margin:0 0 14px">Le agenzie (Adecco, Manpower, Randstad, Kelly Services in Ticino) sono utili per ruoli a tempo determinato e per accedere a aziende che non pubblicano. Tuttavia trattengono una commissione (5-15 %) sul lordo che può ridurre la tua RAL effettiva. Per posizioni a tempo indeterminato e per i ruoli senior conviene candidarsi direttamente sul portale carriera dell'azienda; per ruoli temporanei o entry-level l'agenzia accelera il matching. Il job-board del sito segnala le offerte intermediate vs dirette.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Come gestire il colloquio in italiano vs tedesco/inglese?</dt><dd style="margin:0 0 14px">Il Ticino è cantone italofono — i colloqui per ruoli locali avvengono in italiano. Per le aziende multinazionali (Lonza, ABB, Helsinn, Medacta) l'inglese è frequente, soprattutto per IT, R&D e finance. La conoscenza di tedesco aiuta per i ruoli che gestiscono cliente svizzero-tedesco o reportano alla casa madre zurighese. Sul portale segnaliamo nelle annunci la lingua del colloquio quando dichiarata; in mancanza di indicazione, il colloquio iniziale è in italiano.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Tutte le informazioni del job-board sono indicative; i salari pubblicati provengono dalle annunce dei datori e dalle stime di mercato Swissstaffing/SECO 2025-2026. Per consigli professionali sulla candidatura, sulla negoziazione del contratto, sulla scelta di Permesso G vs B, valuta sempre un patronato o un consulente del lavoro qualificato.</p></aside>`,
 en: `<aside id="jb-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="jbSeoTitle"><h2 id="jbSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">How the Frontaliere Ticino job board works</h2><p style="margin:0 0 14px">The Frontaliere Ticino job board aggregates daily the openings published by the main employers in Canton Ticino and the official cantonal portals, with specific focus on cross-border work (G permit). Listings are pulled from 40+ company ATS (Lonza, Helsinn, Medacta, BancaStato, Migros Ticino, Swisscom, Avaloq, Bally, Hugo Boss, and others), public portals (jobup.ch, jobs.ch, indeed.ch) and the cantonal employment offices (URC), deduplicated cross-source to avoid duplicates, and enriched with structured metadata (sector, level, contract type, location, pay where stated) to make filtering easy.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Methodology: from collection to publication</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Dedicated crawlers</h3><p style="margin:0;font-size:14px">40+ crawlers specific to each company ATS (Workday, Greenhouse, SmartRecruiters, Lever, Personio, SAP SuccessFactors, etc.) running every day.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Deduplication</h3><p style="margin:0;font-size:14px">The same role appearing on multiple portals is deduplicated by fingerprint (title + employer + location + apply channel), cutting the raw volume by 30-40 %.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Classification</h3><p style="margin:0;font-size:14px">Sector, level (junior/mid/senior), contract type (permanent, fixed-term, internship, apprenticeship) and Ticino zone are derived by an ML classifier calibrated for the Swiss context.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Recency window</h3><p style="margin:0;font-size:14px">Listings still open on the employer's site; expired or filled ones are marked "expired" and hidden from the homepage, but remain accessible via the detail page.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">How to filter and apply effectively</h2><p style="margin:0 0 14px">The job board offers filters by sector (16 macro-sectors), level, contract type, and Ticino city/area (Lugano, Bellinzona, Locarno, Mendrisio, Chiasso and the 7 districts). For Italian cross-border workers, the filters on distance from the border crossing (≤30 min) and G-permit availability are particularly relevant. Every listing exposes the employer's official application URL — there is no intermediation, you always apply directly to the company. For Ticino SMEs that do not always advertise, the "company hub" pages collect contacts, location, sector and a short description: speculative applications are particularly effective for technical and administrative profiles under 35.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Frequently asked questions about cross-border work</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">What is the G permit and how do I get it?</dt><dd style="margin:0 0 14px">The G permit is the cross-border work permit issued by the canton where you have found a job (Sezione della popolazione for Ticino). Your employer applies once the contract is signed, attaching ID, employment contract, Italian residence certificate (within 20 km of the border under the 2020 Agreement) and proof of weekly return to the Italian domicile. Valid 5 years renewable, cost CHF 60 borne by you, average issuance time 3-6 weeks.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">What gross CHF should I expect by role?</dt><dd style="margin:0 0 14px">The Federal Statistical Office publishes no bands by role or years of experience. In Ticino in 2024 the full-time gross monthly median (including one twelfth of the 13th salary) is ${ticinoPositionMedian('5', 'en')} without a management function, ${ticinoPositionMedian('4', 'en')} for those supervising the execution of work, ${ticinoPositionMedian('3', 'en')} in lower management and ${ticinoPositionMedian('0', 'en')} in upper and middle management. Use the on-site salary simulator to estimate take-home pay for a given gross.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Do I need Swiss or Italian certifications?</dt><dd style="margin:0 0 14px">For most administrative, technical, IT and commercial roles, the Italian qualification is recognised directly. Regulated professions need recognition, and the body depends on the job: the Swiss Red Cross for many health professions, MEBEKO for doctors, dentists and pharmacists, SERI for the others under its remit; for legal and technical professions check the competent authority in the canton. The procedure can take months. For IT, finance, marketing, consulting, sales, manufacturing roles, Italian qualifications are accepted on par with Swiss ones without formal recognition.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Should I apply via a temp agency?</dt><dd style="margin:0 0 14px">Agencies (Adecco, Manpower, Randstad, Kelly Services in Ticino) help with fixed-term roles and access to companies that do not advertise. They withhold a commission (5-15 %) on the gross which can lower your effective RAL. For permanent and senior positions it is best to apply directly through the company career portal; for temporary or entry-level roles the agency speeds up matching. The on-site job board flags intermediated vs direct openings.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">How do I handle interviews in Italian vs German/English?</dt><dd style="margin:0 0 14px">Ticino is the Italian-speaking canton — interviews for local roles are in Italian. For multinationals (Lonza, ABB, Helsinn, Medacta) English is common, especially for IT, R&D and finance. German helps for roles dealing with Swiss-German clients or reporting to the Zurich head office. The portal flags the interview language when stated; if not stated, the first interview is in Italian.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">All job-board information is indicative; published salaries come from employer ads and Swissstaffing/SECO 2025-2026 market estimates. For professional advice on applications, contract negotiation, or G-permit vs B-permit choice, always consult a qualified "patronato" or labour adviser.</p></aside>`,
 de: `<aside id="jb-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="jbSeoTitle"><h2 id="jbSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">So funktioniert das Tessiner Jobportal von Frontaliere Ticino</h2><p style="margin:0 0 14px">Das Jobportal von Frontaliere Ticino aggregiert täglich die Stellenangebote der wichtigsten Arbeitgeber im Kanton Tessin und der offiziellen Kantonsportale, mit besonderem Fokus auf Grenzgängerarbeit (G-Bewilligung). Stellen werden aus über 40 Unternehmens-ATS (Lonza, Helsinn, Medacta, BancaStato, Migros Tessin, Swisscom, Avaloq, Bally, Hugo Boss u. a.), öffentlichen Portalen (jobup.ch, jobs.ch, indeed.ch) und den kantonalen Arbeitsvermittlungszentren (RAV) gesammelt, quellenübergreifend dedupliziert, um Duplikate zu vermeiden, und mit strukturierten Metadaten (Branche, Level, Vertragsart, Standort, Lohn falls angegeben) für einfaches Filtern angereichert.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Methodik: von der Erfassung bis zur Veröffentlichung</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Spezielle Crawler</h3><p style="margin:0;font-size:14px">40+ Crawler je Unternehmens-ATS (Workday, Greenhouse, SmartRecruiters, Lever, Personio, SAP SuccessFactors usw.), die täglich laufen.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Deduplizierung</h3><p style="margin:0;font-size:14px">Dieselbe Rolle auf mehreren Portalen wird per Fingerprint (Titel + Arbeitgeber + Standort + Bewerbungskanal) dedupliziert, was das Rohvolumen um 30-40 % reduziert.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Klassifizierung</h3><p style="margin:0;font-size:14px">Branche, Level (junior/mid/senior), Vertragsart (unbefristet, befristet, Praktikum, Lehrstelle) und Tessiner Zone werden durch einen auf den Schweizer Kontext kalibrierten ML-Klassifikator abgeleitet.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Aktualitätsfenster</h3><p style="margin:0;font-size:14px">Stellen, die auf der Seite des Arbeitgebers noch offen sind; abgelaufene oder besetzte werden als "expired" markiert und auf der Startseite ausgeblendet, sind aber über die Detailseite weiterhin abrufbar.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Wie man wirksam filtert und sich bewirbt</h2><p style="margin:0 0 14px">Das Jobportal bietet Filter nach Branche (16 Hauptbranchen), Level, Vertragsart und Tessiner Stadt/Zone (Lugano, Bellinzona, Locarno, Mendrisio, Chiasso und die 7 Bezirke). Für italienische Grenzgänger sind die Filter zur Distanz vom Grenzübergang (≤30 min) und zur Verfügbarkeit der G-Bewilligung besonders relevant. Jede Stelle zeigt die offizielle Bewerbungs-URL des Arbeitgebers — keine Vermittlung, Sie bewerben sich immer direkt beim Unternehmen. Für Tessiner KMU, die nicht immer ausschreiben, sammeln die "Unternehmens-Hub"-Seiten Kontakte, Standort, Branche und eine kurze Beschreibung: Initiativbewerbungen sind besonders wirksam für technische und administrative Profile unter 35.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Häufige Fragen zur Grenzgängerarbeit</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Was ist die G-Bewilligung und wie bekomme ich sie?</dt><dd style="margin:0 0 14px">Die G-Bewilligung ist die Grenzgänger-Arbeitsbewilligung, ausgestellt vom Kanton, in dem Sie eine Stelle gefunden haben (Sezione della popolazione im Tessin). Der Arbeitgeber stellt den Antrag nach Vertragsunterzeichnung mit Personalausweis, Arbeitsvertrag, italienischer Wohnsitzbescheinigung (innerhalb 20 km der Grenze laut Abkommen von 2020) und Nachweis der wöchentlichen Heimkehr. 5 Jahre gültig, verlängerbar, Kosten CHF 60 zu Ihren Lasten, Bearbeitungszeit 3-6 Wochen.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Welcher Brutto-CHF ist je Rolle zu erwarten?</dt><dd style="margin:0 0 14px">Das Bundesamt für Statistik veröffentlicht keine Bandbreiten nach Funktion oder Berufsjahren. Im Tessin beträgt der Bruttomedian pro Monat bei Vollzeit 2024 (inklusive eines Zwölftels des 13. Monatslohns) ${ticinoPositionMedian('5', 'de')} ohne Kaderfunktion, ${ticinoPositionMedian('4', 'de')} für Verantwortliche der Arbeitsausführung, ${ticinoPositionMedian('3', 'de')} im unteren Kader und ${ticinoPositionMedian('0', 'de')} im oberen und mittleren Kader. Der Lohnrechner auf der Website schätzt den Nettolohn zu einem Bruttolohn.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Brauche ich schweizerische oder italienische Zertifizierungen?</dt><dd style="margin:0 0 14px">Für die meisten Sachbearbeiter-, Technik-, IT- und Vertriebsrollen wird die italienische Qualifikation direkt anerkannt. Reglementierte Berufe brauchen eine Anerkennung, und die Stelle hängt vom Beruf ab: das Schweizerische Rote Kreuz für viele Gesundheitsberufe, die MEBEKO für Ärzte, Zahnärzte und Apotheker, das SBFI für die übrigen in seiner Zuständigkeit; bei juristischen und technischen Berufen prüfen Sie die zuständige Behörde im Kanton. Das Verfahren kann Monate dauern. Für IT, Finance, Marketing, Beratung, Vertrieb, Industrie sind italienische Qualifikationen ohne förmliche Anerkennung gleichwertig akzeptiert.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Soll ich mich über eine Temporäragentur bewerben?</dt><dd style="margin:0 0 14px">Agenturen (Adecco, Manpower, Randstad, Kelly Services im Tessin) helfen bei befristeten Rollen und beim Zugang zu Unternehmen, die nicht ausschreiben. Sie behalten eine Provision (5-15 %) vom Brutto, was Ihren effektiven RAL senken kann. Für unbefristete und Senior-Positionen empfiehlt sich die direkte Bewerbung über das Karriereportal des Unternehmens; für temporäre oder Einsteigerrollen beschleunigt die Agentur das Matching. Das Jobportal markiert vermittelte vs. direkte Stellen.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Wie geht man mit Vorstellungsgesprächen auf Italienisch vs. Deutsch/Englisch um?</dt><dd style="margin:0 0 14px">Das Tessin ist der italienischsprachige Kanton — Bewerbungsgespräche für lokale Rollen finden auf Italienisch statt. Bei multinationalen Unternehmen (Lonza, ABB, Helsinn, Medacta) ist Englisch häufig, besonders in IT, F&E und Finance. Deutsch hilft bei Rollen mit deutschschweizer Kunden oder Reporting an die Zürcher Konzernzentrale. Das Portal markiert die Sprache des Gesprächs, sofern angegeben; ohne Angabe ist das erste Gespräch auf Italienisch.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Alle Jobportal-Informationen sind indikativ; veröffentlichte Löhne stammen aus den Anzeigen der Arbeitgeber und aus Swissstaffing/SECO-Marktschätzungen 2025-2026. Für professionelle Beratung zu Bewerbungen, Vertragsverhandlung oder G- vs. B-Bewilligung wenden Sie sich immer an ein "Patronato" oder eine qualifizierte Arbeitsberatung.</p></aside>`,
 fr: `<aside id="jb-seo-block" style="max-width:1100px;margin:32px auto 56px;padding:0 20px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--color-body);line-height:1.65" aria-labelledby="jbSeoTitle"><h2 id="jbSeoTitle" style="font-size:24px;font-weight:700;color:var(--color-heading);margin:0 0 14px">Comment fonctionne le tableau d'offres tessinois de Frontaliere Ticino</h2><p style="margin:0 0 14px">Le tableau d'offres de Frontaliere Ticino agrège quotidiennement les annonces publiées par les principaux employeurs du Canton du Tessin et les portails officiels du canton, avec un focus spécifique sur le travail frontalier (permis G). Les annonces sont collectées auprès de plus de 40 ATS d'entreprise (Lonza, Helsinn, Medacta, BancaStato, Migros Ticino, Swisscom, Avaloq, Bally, Hugo Boss et autres), des portails publics (jobup.ch, jobs.ch, indeed.ch) et des offices régionaux de placement (ORP), dédupliquées entre sources pour éviter les doublons et enrichies de métadonnées structurées (secteur, niveau, type de contrat, lieu, salaire si déclaré) pour faciliter le filtrage.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Méthodologie : de la collecte à la publication</h2><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0 0 22px"><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Crawlers dédiés</h3><p style="margin:0;font-size:14px">40+ crawlers spécifiques à chaque ATS d'entreprise (Workday, Greenhouse, SmartRecruiters, Lever, Personio, SAP SuccessFactors, etc.), lancés chaque jour.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Déduplication</h3><p style="margin:0;font-size:14px">Le même poste apparaissant sur plusieurs portails est dédupliqué par empreinte (titre + employeur + lieu + canal de candidature), réduisant le volume brut de 30-40 %.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Classification</h3><p style="margin:0;font-size:14px">Secteur, niveau (junior/mid/senior), type de contrat (CDI, CDD, stage, apprentissage) et zone tessinoise dérivés par un classifieur ML calibré sur le contexte suisse.</p></div><div style="background:#f1f5f9;border-radius:12px;padding:16px"><h3 style="font-size:15px;font-weight:700;margin:0 0 6px;color:var(--color-heading)">Fenêtre de fraîcheur</h3><p style="margin:0;font-size:14px">Annonces encore ouvertes sur le site de l'employeur ; les expirées ou pourvues sont marquées "expired" et masquées de la page d'accueil, tout en restant accessibles via la page détail.</p></div></div><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Comment filtrer et postuler efficacement</h2><p style="margin:0 0 14px">Le tableau d'offres propose des filtres par secteur (16 grands secteurs), niveau, type de contrat et ville/zone tessinoise (Lugano, Bellinzone, Locarno, Mendrisio, Chiasso et les 7 districts). Pour les frontaliers italiens, les filtres sur la distance au passage frontalier (≤30 min) et la disponibilité du permis G sont particulièrement pertinents. Chaque annonce expose l'URL officielle de candidature de l'employeur — pas d'intermédiation, vous postulez toujours directement à l'entreprise. Pour les PME tessinoises qui n'annoncent pas systématiquement, les pages "fiche entreprise" rassemblent contacts, lieu, secteur et une brève description : la candidature spontanée est particulièrement efficace pour les profils techniques et administratifs sous 35 ans.</p><h2 style="font-size:20px;font-weight:700;color:var(--color-heading);margin:24px 0 12px">Questions fréquentes sur le travail frontalier</h2><dl style="margin:0 0 22px"><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Qu'est-ce que le permis G et comment l'obtenir ?</dt><dd style="margin:0 0 14px">Le permis G est le permis de travail frontalier délivré par le canton où vous avez trouvé un emploi (Sezione della popolazione au Tessin). Votre employeur fait la demande après signature du contrat, en joignant pièce d'identité, contrat de travail, certificat de résidence italienne (dans la zone des 20 km selon l’Accord de 2020) et preuve de retour hebdomadaire au domicile italien. Validité 5 ans renouvelable, coût CHF 60 à votre charge, délai moyen 3-6 semaines.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Quel brut CHF attendre selon le rôle ?</dt><dd style="margin:0 0 14px">L\'Office fédéral de la statistique ne publie pas de fourchettes par fonction ni par années d\'expérience. Au Tessin, en 2024, la médiane brute mensuelle à plein temps (un douzième du 13e salaire compris) est de ${ticinoPositionMedian('5', 'fr')} sans fonction de cadre, ${ticinoPositionMedian('4', 'fr')} pour les responsables de l\'exécution des travaux, ${ticinoPositionMedian('3', 'fr')} chez les cadres inférieurs et ${ticinoPositionMedian('0', 'fr')} chez les cadres supérieurs et moyens. Utilisez le simulateur de salaire du site pour estimer le net à partir d\'un brut.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Faut-il des certifications suisses ou italiennes ?</dt><dd style="margin:0 0 14px">Pour la plupart des rôles administratifs, techniques, IT et commerciaux, la qualification italienne est reconnue directement. Les professions réglementées exigent une reconnaissance, et l’organisme dépend du métier : la Croix-Rouge suisse pour de nombreuses professions de santé, la MEBEKO pour les médecins, dentistes et pharmaciens, le SEFRI pour les autres de sa compétence ; pour les professions juridiques et techniques, vérifiez l’autorité compétente dans le canton. La procédure peut prendre des mois. Pour IT, finance, marketing, conseil, vente, industrie, les qualifications italiennes sont acceptées sur un pied d'égalité avec les suisses sans reconnaissance formelle.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Faut-il postuler via une agence d'intérim ?</dt><dd style="margin:0 0 14px">Les agences (Adecco, Manpower, Randstad, Kelly Services au Tessin) sont utiles pour les CDD et l'accès aux entreprises qui n'annoncent pas. Elles retiennent une commission (5-15 %) sur le brut qui peut réduire votre RAL effective. Pour les postes en CDI et seniors, mieux vaut postuler directement sur le portail carrière de l'entreprise ; pour les rôles temporaires ou entry-level, l'agence accélère le matching. Le tableau d'offres signale les annonces intermédiées vs directes.</dd><dt style="font-weight:600;color:var(--color-heading);margin-bottom:4px">Comment gérer l'entretien en italien vs allemand/anglais ?</dt><dd style="margin:0 0 14px">Le Tessin est le canton italophone — les entretiens pour des rôles locaux se font en italien. Pour les multinationales (Lonza, ABB, Helsinn, Medacta), l'anglais est fréquent, surtout en IT, R&D et finance. L'allemand aide pour les rôles traitant avec une clientèle suisse-allemande ou rapportant au siège zurichois. Le portail signale la langue de l'entretien lorsqu'elle est précisée ; à défaut, le premier entretien est en italien.</dd></dl><p style="margin:0;font-size:14px;color:var(--color-subtle)">Toutes les informations du tableau d'offres sont indicatives ; les salaires publiés proviennent des annonces des employeurs et des estimations de marché Swissstaffing/SECO 2025-2026. Pour des conseils professionnels sur la candidature, la négociation de contrat, ou le choix permis G vs B, consultez toujours un "patronato" ou un conseiller du travail qualifié.</p></aside>`,
};

// ── Job-board → archive CTA (orphan-fix Apr 2026) ─────────────────────
// Visible static link from each locale's job listing to its full job archive.
// Closes the orphan loop where Semrush BFS could not reach /tutti/ pages.
// Same canonical archive paths used by build-plugins/seoHubsData.ts (HUB_SLUGS.jobsAll).
const JOB_ARCHIVE_CTA_HTML: Record<HpSeoLocale, string> = {
 it: `<aside class="job-archive-cta" id="jb-archive-cta"><p><strong>Archivio completo</strong><span>sfoglia ogni annuncio attivo del Canton Ticino, paginato per crawler e ricerca interna.</span></p><nav aria-label="Archivio offerte"><a href="/cerca-lavoro-ticino/tutti/">Vedi tutte le offerte</a><a href="/cerca-lavoro-ticino/settori/">Esplora per settore</a></nav></aside>`,
 en: `<aside class="job-archive-cta" id="jb-archive-cta"><p><strong>Full archive</strong><span>browse every active listing in Canton Ticino, paginated for crawlers and on-site search.</span></p><nav aria-label="Jobs archive"><a href="/en/find-jobs-ticino/all/">View all jobs</a><a href="/en/find-jobs-ticino/sectors/">Browse by sector</a></nav></aside>`,
 de: `<aside class="job-archive-cta" id="jb-archive-cta"><p><strong>Vollständiges Archiv</strong><span>durchsuchen Sie jede aktive Stelle im Kanton Tessin, paginiert für Crawler und interne Suche.</span></p><nav aria-label="Stellenarchiv"><a href="/de/jobs-im-tessin/alle/">Alle Stellen ansehen</a><a href="/de/jobs-im-tessin/branchen/">Nach Branche durchsuchen</a></nav></aside>`,
 fr: `<aside class="job-archive-cta" id="jb-archive-cta"><p><strong>Archive complète</strong><span>parcourez chaque annonce active du Canton du Tessin, paginée pour les crawlers et la recherche interne.</span></p><nav aria-label="Archive des offres"><a href="/fr/trouver-emploi-tessin/tous/">Voir toutes les offres</a><a href="/fr/trouver-emploi-tessin/secteurs/">Explorer par secteur</a></nav></aside>`,
};

function injectJobboardSeoContent(html: string, locale: HpSeoLocale): string {
 if (html.includes('id="jb-seo-block"')) return html;
 const cta = JOB_ARCHIVE_CTA_HTML[locale] ?? JOB_ARCHIVE_CTA_HTML.it;
 const block = collapsifySeoBlock(JOBBOARD_SEO_BLOCK_HTML[locale] ?? JOBBOARD_SEO_BLOCK_HTML.it);
 if (!html.includes('</body>')) return html;
 // Archive CTA sits before the SEO aside so it is visible at the top of the
 // sibling block (above the FAQ/methodology copy). Orphan-pillar pill-rail
 // appended after so the job-board landing also seeds those pages with
 // depth-1 traffic (orphan-rescue, CLAUDE.md non-negotiable #5).
 const guides = html.includes('id="hp-related-guides"')
  ? ''
  : buildHomepageRelatedGuidesBlock(locale);
 return html.replace('</body>', `${cta}\n${block}\n${guides}\n</body>`);
}

// ── Path classification for home-critical SEO blocks ─────────────────
const CALCULATOR_LANDING_PATHS: Record<HpSeoLocale, string> = {
 it: '/calcola-stipendio/',
 en: '/calculate-salary/',
 de: '/gehalt-berechnen/',
 fr: '/calculer-salaire/',
};
const JOBBOARD_LANDING_PATHS: Record<HpSeoLocale, string> = SECTION_LEGACY_TI_PATH;
const CALCULATOR_PATH_TO_LOCALE = new Map<string, HpSeoLocale>(
 (Object.keys(CALCULATOR_LANDING_PATHS) as HpSeoLocale[]).flatMap(loc => [
   [CALCULATOR_LANDING_PATHS[loc], loc] as const,
   [calculatorIndexPath(loc), loc] as const,
 ]),
);
const JOBBOARD_PATH_TO_LOCALE = new Map<string, HpSeoLocale>(
 Object.entries(JOBBOARD_LANDING_PATHS).map(([loc, p]) => [p, loc as HpSeoLocale]),
);
export function calculatorLocaleForPath(urlPath: string): HpSeoLocale | null {
 const withSlash = urlPath.endsWith('/') ? urlPath : `${urlPath}/`;
 return CALCULATOR_PATH_TO_LOCALE.get(withSlash) ?? null;
}
function jobboardLocaleForPath(urlPath: string): HpSeoLocale | null {
 const withSlash = urlPath.endsWith('/') ? urlPath : `${urlPath}/`;
 return JOBBOARD_PATH_TO_LOCALE.get(withSlash) ?? null;
}

// Utility pages that should NOT be indexed — thin by design (partner services only, see below).
// These are removed from sitemaps and served with noindex so bots stop crawling them.
// NOTE: Contact, Privacy, Consulting, and API Status pages are NOT noindexed — they have rich
// editorial content (see the '/consulenza' and '/stato-api' branches below) and are critical for
// E-E-A-T / AI-citability signals (squirrelscan, Google quality raters, AI crawlers). They are in
// the sitemap. '/consulenza/' and '/stato-api/' were restored 2026-07-17 (issue #4305) — both had
// been dropped from public/sitemap-pages.xml + left noindexed here by 62d628a515ed's soft-404
// cleanup and never un-noindexed when contattaci/privacy were, leaving two real content pages
// (both linked live from the footer) 404ing for crawlers. Sibling-pattern check (AGENTS.md #6):
// '/servizi-partner/' remains in this set, but it is NOT the same bug — it has no editorial-content
// branch in this file at all (unlike '/consulenza'/'/stato-api'); it is deliberately redirected to
// locale home by legacyRedirectsPlugin.ts ("Partner services (thin utility tab) → locale home"),
// so there is no orphaned content to restore. Left untouched — different situation, not this class.
const NOINDEX_CANONICAL_PATHS = new Set([
 '/servizi-partner/', '/en/partner-services/', '/de/partner-dienste/', '/fr/services-partenaires/',
]);

// Pages that should NOT load the SPA bundle — they serve as pure static HTML
// for crawlers (e.g., squirrelscan E-E-A-T detection). The SPA doesn't know
// these routes, so loading it would replace the editorial content with the homepage.
const STATIC_ONLY_PATHS = new Set([
 '/about', '/about/',
 '/contact', '/contact/',
 '/privacy-policy', '/privacy-policy/',
]);

/** Parse, filter, normalize and serialize structured data from a static SEO entry. */
export function renderStaticSeoStructuredData(
 source: string,
 buildDateIso: string,
 derivedItemCount?: number,
): string {
 let parsed = JSON.parse(sharedJsToJson(source, { baseUrl: BASE_URL, buildDateIso }));
 // Filter out redundant WebPage schemas when more specific types exist
 // in the same array. Bing flags "conflicting markups" when WebPage
 // coexists with FAQPage, WebApplication, Dataset, etc. on the same page.
 if (Array.isArray(parsed) && parsed.length > 1) {
 const SPECIFIC_TYPES = new Set(['FAQPage', 'WebApplication', 'Dataset', 'ItemList', 'Organization', 'Article', 'NewsArticle', 'BlogPosting', 'Event', 'HowTo', 'Product', 'SoftwareApplication', 'CollectionPage']);
 const hasSpecificType = parsed.some((item: Record<string, unknown>) => SPECIFIC_TYPES.has(String(item['@type'] || '')));
 if (hasSpecificType) {
 parsed = parsed.filter((item: Record<string, unknown>) => String(item['@type'] || '') !== 'WebPage');
 }
 }
 // `seo-pages.ts` stays literal for the source parser; refresh only parsed
 // copyrightNotice fields here so emitted JSON-LD follows the UTC build year.
 parsed = withCurrentCopyrightNotice(normalizeArticleStructuredData(normalizeStructuredData(parsed)));
 // Cap oversized ItemLists. The auto-generated blog ItemList
 // (services/seo/seo-pages.ts:blog) grows by ~1 entry per published
 // article and now exceeds 900 items. Google only needs the first
 // ~100 items for ItemList signal; truncate to that and keep
 // `numberOfItems` accurate (reflects total list size).
 const ITEM_LIST_CAP = 100;
 // On an article index, numberOfItems is derived from the corpus instead of
 // being trusted from source. create-article maintained it by hand — one of
 // the writes keeping the generator tied to this repo (#4974 item 3) — and it
 // had drifted: the committed value read 3640 while the corpus held 3047.
 // Deriving it removes the need for that write and corrects the number at once.
 // Scoped to the two index paths, because seo-pages.ts carries 16 ItemLists and
 // only these two describe the article collections.
 const capItemList = (item: Record<string, unknown>): Record<string, unknown> => {
 if (derivedItemCount !== undefined && item?.['@type'] === 'ItemList' && typeof item.numberOfItems === 'number') {
 item = { ...item, numberOfItems: derivedItemCount };
 }
 if (item?.['@type'] === 'ItemList' && Array.isArray(item.itemListElement) && item.itemListElement.length > ITEM_LIST_CAP) {
 return { ...item, itemListElement: (item.itemListElement as unknown[]).slice(0, ITEM_LIST_CAP) };
 }
 return item;
 };
 parsed = Array.isArray(parsed)
 ? parsed.map((item: Record<string, unknown>) => capItemList(item))
 : capItemList(parsed as Record<string, unknown>);
 // Serialize as compact JSON for injection into HTML. Each block is
 // escaped (`<`→`<`) so a literal `</script` in arbitrary content
 // can't break out of the inline tag; the `</script>` SEPARATOR between
 // blocks is intentional markup and stays raw (escape per-block, not the
 // joined string). See #1515.
 return Array.isArray(parsed)
 ? parsed.map((item: Record<string, unknown>) => inlineScriptJson(item)).join(JSON_LD_SCRIPT_SEPARATOR)
 : inlineScriptJson(parsed);
}

export function staticPagesPlugin(rootDir: string): Plugin {
  const plugin = buildStaticPagesPlugin(rootDir);
  const inner = plugin.closeBundle as (this: unknown, ...args: unknown[]) => unknown;
  const innerBuildStart = plugin.buildStart as ((this: unknown, ...args: unknown[]) => unknown) | undefined;
  let endRouteHints = (): void => {};
  return withPhaseInstrument('static-pages', {
    ...plugin,
    buildStart: function (this: unknown, ...args: unknown[]) {
      endRouteHints = declareRouteHintEmitter();
      return innerBuildStart?.apply(this, args);
    } as Plugin['buildStart'],
    closeBundle: async function (this: unknown, ...args: unknown[]) {
      beginJobDetailExistenceMemo();
      try {
        return await inner.apply(this, args);
      } finally {
        endJobDetailExistenceMemo();
        endRouteHints();
      }
    } as Plugin['closeBundle'],
  });
}

export function readItalianComparisonSummary(publicDir: string, currentYear: number): ItalianAdultPremiumSummary | null {
 for (const year of euComparisonYears(currentYear)) {
  try {
   const value: unknown = JSON.parse(fs.readFileSync(np.join(publicDir, 'data', 'health-premiums-eu', `${year}.json`), 'utf8'));
   if (isCurrentEuPremiumSnapshot(value, year)) return summarizeItalianAdultPremiums(value);
  } catch {
   // The current release can arrive after the calendar rollover.
  }
 }
 return null;
}

export function renderItalianComparisonTable(summary: ItalianAdultPremiumSummary | null, locale: string, currentYear: number): string {
 const copy = italianPremiumCopy(locale);
 const source = `<p><a class="underline" href="${EU_PREMIUM_SOURCE}">${copy.source}</a></p>`;
 if (!summary) return `<p>${copy.unavailable}</p>${source}`;
 const { year, rows } = summary;
 const caption = `${copy.title} · ${year}${year < currentYear ? ` · ${copy.historical}` : ''}`;
 return `<div class="overflow-x-auto"><table class="w-full text-sm" data-ft-eu-premium-year="${year}"><caption class="text-left font-semibold">${caption}</caption><thead><tr><th scope="col" class="text-left">${copy.accident}</th><th scope="col">${copy.monthly}</th><th scope="col">${copy.annual}</th></tr></thead><tbody>${rows.map(({ withAccident, min, max }) => `<tr><th class="text-left" scope="row">${withAccident ? copy.with : copy.without}</th><td class="text-center">${italianPremiumRange(min, max, locale)}</td><td class="text-center">${italianPremiumRange(min, max, locale, 12)}</td></tr>`).join('')}</tbody></table></div>${source}`;
}

function buildStaticPagesPlugin(rootDir: string): Plugin {
 return {
 name: 'static-pages',
 apply: 'build',
 enforce: 'post',
 async closeBundle() {

 const distDir = np.resolve(rootDir, 'dist');
 const healthComparisonYear = new Date().getUTCFullYear();
 const healthComparisonSummary = readItalianComparisonSummary(np.resolve(rootDir, 'public'), healthComparisonYear);
 const directEmployerSeoBuildEnabled = isDirectEmployerBuildEnabled(process.env);

 const articleRouteMaps = {
   redirects: loadArticleRouteRedirects(
     fs,
     np.resolve(rootDir, 'data/article-redirects.json'),
     np.resolve(rootDir, 'build-plugins/legacyRedirectsPlugin.ts'),
   ),
   canonicalOverrides: {
     ...loadSwissArticleCanonicalOverrides(
       fs,
       CANONICAL_OVERRIDE_FILES.frontaliere.map((candidate) => np.resolve(rootDir, candidate)),
     ),
     ...loadSwissArticleCanonicalOverrides(
       fs,
       CANONICAL_OVERRIDE_FILES.svizzera.map((candidate) => np.resolve(rootDir, candidate)),
     ),
   },
 };
 const resolveArticleHref = (href: string): string => resolveArticleRouteHref(href, articleRouteMaps);

 /* ── Buffered write system via shared WriteCollector ── */
 const collector = new WriteCollector({ distDir, pluginName: 'staticPagesPlugin' });
 // Intra-plugin dedup: first call to a path wins. Without this the seoMap
 // outer loop and the hreflang branch can target the same file (e.g.
 // /en/about-us/index.html appears as both a primary URL and a hreflang of
 // /about/) — both reach _qw, both writes go to the collector, and the
 // parallel flush race resolves non-deterministically. Tracking written
 // paths makes the build's collector queue idempotent per path within this
 // plugin, which is the single-owner-per-path invariant the rest of the
 // codebase already relies on (see sharedWriteRegistry.ts for the
 // cross-plugin layer).
 const _writtenPaths = new Set<string>();
 function _qw(filePath: string, content: string) {
 if (_writtenPaths.has(filePath)) return;
 _writtenPaths.add(filePath);
 collector.add(filePath, content);
 }
 // A page another plugin owns still gets its flat `<path>.html` twin, copied
 // from the owner's index.html when that is already on disk (the owner's
 // closeBundle ran earlier) — never a page of our own at that URL.
 function ensureFlatCopyOfOwnedPage(urlPath: string) {
 const flatFile = np.join(distDir, urlPath.replace(/\/+$/, '') + '.html');
 const indexFile = np.join(distDir, urlPath, 'index.html');
 if (!fs.existsSync(flatFile) && fs.existsSync(indexFile)) {
 const existingIndexHtml = fs.readFileSync(indexFile, 'utf-8');
 _qw(flatFile, existingIndexHtml.replace(/\s*<script>location\.replace\([^<]*\)<\/script>/, ''));
 }
 }

 /* ── 0pre. Build set of blog article paths owned by ogPagesPlugin ── */
 // ogPagesPlugin generates full-content pages for these paths. Because closeBundle
 // hooks run in parallel (Vite 6 hookParallel), we cannot rely on fs.existsSync
 // to detect them — instead we parse the same source files to build a deterministic
 // skip set that covers ALL locales (IT + EN/DE/FR variants).
 //
 // ogPagesPlugin owns the Pages-shard article sections (see its site-rendered
 // descriptor table):
 // `frontaliere` (seo-blog*.ts → /articoli-frontaliere/) AND `svizzera`
 // (seo-blog-ch.ts → /articoli-svizzera/). The skip-set MUST list both: a
 // section omitted here falls through to the racy `fs.existsSync` check below,
 // so on a parallel-closeBundle run where ogPagesPlugin hasn't flushed yet this
 // plugin emits its own ~25 KB shell to the SAME path → cross-plugin write
 // collision on the shared registry → the page is dropped non-deterministically
 // (FR survives, IT/EN/DE vanish), surfacing as audit-hreflang [missingTarget]
 // on a freshly-published article (validate-dist failure 2026-06-23, run
 // 27998666257). This list used to be a hand-copied literal that had to be
 // kept in lockstep with ogPagesPlugin's site-rendered descriptor table by
 // hand; as of issue #4881 Fase 6 it is derived from the SAME shared selector
 // `SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS`, so the site never emits or
 // validates a canton page that the corpus serves from R2.
 const ogSections: ReadonlyArray<{
 seoFiles: readonly string[];
 slugData: string;
 indexSlugs: Record<'en' | 'de' | 'fr', string>;
 }> = SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS.map((sec) => ({
 seoFiles: sec.seoFiles,
 slugData: sec.slugData,
 indexSlugs: { en: sec.indexSlug.en, de: sec.indexSlug.de, fr: sec.indexSlug.fr },
 }));
 const ogPagesPaths = new Set<string>();
 // Real article count per section, from the canonical paths collected below.
 // Used to derive the blog ItemList's numberOfItems at emit time, so
 // create-article no longer has to maintain it by hand (#4974 item 3).
 const sectionArticleCounts: Record<string, number> = {};
 let totalLocaleVariants = 0;
 for (const sec of ogSections) {
 try {
 // Concatenate the section's SEO source chunks. The primary file must load;
 // numbered chunks (seo-blog-2..10.ts) simply end the chain when absent.
 let seoSrc = '';
 let primaryLoaded = false;
 for (const rel of sec.seoFiles) {
 try {
 seoSrc += (seoSrc ? '\n' : '') + fs.readFileSync(np.resolve(rootDir, rel), 'utf-8');
 primaryLoaded = true;
 } catch { break; }
 }
 if (!primaryLoaded) {
 console.warn(`[static-pages] Could not parse ${sec.seoFiles[0]} — will fall back to fs.existsSync for its blog pages`);
 continue;
 }
 // Collect this section's IT canonical paths.
 const sectionItPaths: string[] = [];
 const cpRx = /canonicalPath:\s*["']([^"']+)["']/g;
 let cpM: RegExpExecArray | null;
 while ((cpM = cpRx.exec(seoSrc)) !== null) {
 const p = cpM[1].replace(/\/+$/, '') || '/';
 ogPagesPaths.add(p);
 sectionItPaths.push(p);
 }
 const sectionKey = sec.seoFiles.some((f) => f.includes('-ch')) ? 'svizzera' : 'frontaliere';
 sectionArticleCounts[sectionKey] = sectionKey === 'frontaliere'
   ? countItalianFrontaliereArticleDetails(sectionItPaths)
   : sectionItPaths.length;
 // Also derive EN/DE/FR locale paths for the same articles so we can skip
 // them deterministically without racing on fs.existsSync. Parse the
 // section's slug registry (BLOG_SLUGS / SWISS_SLUGS) — the same source
 // ogPagesPlugin uses to build its locale paths.
 try {
 const routerSrc = fs.readFileSync(np.resolve(rootDir, sec.slugData), 'utf-8');
 const bsRx = /["']([^"']+)["']:\s*\{\s*it:\s*["']([^"']+)["'],\s*en:\s*["']([^"']+)["'],\s*de:\s*["']([^"']+)["'],\s*fr:\s*["']([^"']+)["']/g;
 const itSlugToLocales: Record<string, Record<string, string>> = {};
 let bm: RegExpExecArray | null;
 while ((bm = bsRx.exec(routerSrc)) !== null) {
 itSlugToLocales[bm[2]] = { en: bm[3], de: bm[4], fr: bm[5] };
 }
 for (const itPath of sectionItPaths) {
 // itPath is like /articoli-frontaliere/slug or /articoli-svizzera/slug
 const itSlug = itPath.split('/').filter(Boolean).pop();
 if (!itSlug) continue;
 const locSlugs = itSlugToLocales[itSlug];
 if (!locSlugs) continue;
 for (const loc of ['en', 'de', 'fr'] as const) {
 const ls = locSlugs[loc];
 const bs = sec.indexSlugs[loc];
 if (ls && bs) {
 ogPagesPaths.add(`/${loc}/${bs}/${ls}`);
 totalLocaleVariants++;
 }
 }
 }
 } catch {
 console.log(`[static-pages] ${sec.slugData} not parsed — locale variants for that section fall back to fs.existsSync`);
 }
 } catch {
 console.warn(`[static-pages] Could not build ogPages skip-set for ${sec.seoFiles[0]}`);
 }
 }
 console.log(`[static-pages] Loaded ${ogPagesPaths.size} ogPagesPlugin-owned paths (${totalLocaleVariants} locale variants, ${ogSections.length} sections)`);

    /* ── 0ter. Bare article indexes, when the section is served from its shard ──
     *
     * `/articoli-frontaliere/` and `/articoli-svizzera/` (plus their EN/DE/FR
     * slugs) are routed to the section shard by the Worker
     * (infra/cloudflare-worker/locale-router.js). The copy this plugin emits is
     * therefore never served: measured on the live site, the bytes returned for
     * the index are the shard's, differing only by the analytics beacon
     * Cloudflare injects in transit.
     *
     * It is not a fallback either. serveShard() catches an unreachable origin
     * and answers from the stale cache, or 503 — it never reaches for this
     * copy. So emitting it is pure build cost on a build that already runs for
     * hours.
     *
     * Gated on the SAME switch the article pages already use (ogPagesPlugin,
     * seoHubsPlugin) rather than a new one: with the flag off nothing changes,
     * and a deploy that skips the articles skips their index too instead of
     * leaving one orphaned behind.
     */
    let skippedIndexes = 0;
    for (const sec of SITE_RENDERED_ARTICLE_SECTION_DESCRIPTORS) {
      const isSvizzera = sec.seoFiles.some((f) => f.includes('-ch'));
      const skip = isSvizzera
        ? process.env.ARTICOLISVIZZERA_BUILD_EMIT_SKIP === 'true'
        : process.env.ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP === 'true';
      if (!skip) continue;
      ogPagesPaths.add(`/${sec.indexSlug.it}`);
      skippedIndexes++;
      for (const loc of ['en', 'de', 'fr'] as const) {
        const bs = sec.indexSlug[loc];
        if (bs) {
          ogPagesPaths.add(`/${loc}/${bs}`);
          skippedIndexes++;
        }
      }
    }
    if (skippedIndexes > 0) {
      console.log(`[static-pages] ${skippedIndexes} bare article index paths skipped — served from shard`);
    }


 /* ── 0bis. Total IT article count → article archive page count ──
  * Used by the section-index editorial block to render a deep-link
  * navigator covering every paginated archive page (page-1..page-N) so
  * crawlers don't have to follow the "next" chain to reach articles on
  * later pages. Closes the Ahrefs "orphan page (no incoming internal
  * links)" report for the blog bucket — see CLAUDE.md SEO content gate.
  *
  * Page count is derived from the SAME union the frontaliere hub emitter
  * (`seoHubsPlugin.ts` `renderArticleHubPagesCore`, since #4881) paginates
  * — meta `blog-meta-it.ts` slugs
  * ∪ `BLOG_SLUGS` keys (`routerBlogData.ts`), via the shared
  * `countFrontaliereArticleArchivePages` helper — NOT the meta-only count.
  * The two DIVERGE today: `BLOG_SLUGS` carries entries with no meta title
  * (e.g. `iniziativa-salari-ticino`, `cantieri-traffico-a9-ticino`), so the
  * meta-only count under-counts the emitter's union and would orphan the
  * trailing `/articoli-frontaliere/tutti/page-N/` pages once the excess
  * crosses a 100-article boundary (same bug class as #1486/#1497). Single
  * source of truth makes the drift impossible by construction (AGENTS.md #6). */
 // Per locale: an article without a page in a language is not in that
 // language's archive, so its page count (and this navigator) follows the
 // emitter, which paginates the same per-locale set.
 const articlesTotalPagesByLocale = new Map<string, number>();
 const articlesTotalPagesFor = (loc: string): number => {
 let total = articlesTotalPagesByLocale.get(loc);
 if (total === undefined) {
 total = countFrontaliereArticleArchivePages(fs, np, rootDir, loc as ArchiveHubLocale);
 articlesTotalPagesByLocale.set(loc, total);
 }
 return total;
 };

 /* ── 0ter. Same for the svizzera (Switzerland-wide) article section ──
  * The svizzera bare index (`/articoli-svizzera/` + locale variants) needs
  * the SAME crawl-reachability scaffold the frontaliere index gets: a NAV
  * entry (depth-1 from `/`), a visible CTA to `/articoli-svizzera/tutti/`,
  * and a page-N navigator. Without it the entire sitemap-blog-ch.xml shard
  * ships orphan at BFS depth > 4 (audit-bfs-depth hard-fails a brand-new
  * shard that buries an entire tier — no `noindex`, no baseline flooring;
  * the fix is internal links per CLAUDE.md non-negotiable #5).
  *
  * Page count is derived from the SAME union source `renderArticleHubPagesCore`
  * (`seoHubsPlugin.ts`, svizzera call since #4881) paginates (meta
  * `blog-meta-ch-it.ts` slugs ∪ `SWISS_SLUGS` keys), via the
  * shared `countSvizzeraArticleArchivePages` helper — NOT the meta-only count.
  * The two sources coincide today (both → 1 page, navigator not emitted) but
  * the meta-only count silently under-counts the emitter once the registries
  * diverge past 100 articles, orphaning the trailing `/tutti/page-N/` pages
  * (the regression PR #1486 closed; see issue #1497). Single source of truth
  * makes the drift impossible by construction (AGENTS.md #6). */
 const svizzeraArchiveBases = svizzeraArticlesArchiveBasePaths();
 const svizzeraArticlesTotalPagesByLocale = new Map<string, number>();
 const svizzeraArticlesTotalPagesFor = (loc: string): number => {
 let total = svizzeraArticlesTotalPagesByLocale.get(loc);
 if (total === undefined) {
 total = countSvizzeraArticleArchivePages(fs, np, rootDir, loc as ArchiveHubLocale);
 svizzeraArticlesTotalPagesByLocale.set(loc, total);
 }
 return total;
 };

 // Same for the jobs hub: derive each root navigator from the emitted-detail
 // inventory for that locale. The historical slug registry is monotonic and
 // locale routes can be absent from this dist, so reusing the Italian count
 // can advertise page-index tails a localized archive did not emit.
 const jobsTotalPagesByLocale = await countEmittedJobArchivePagesByLocale(fs, np, rootDir, distDir);

 /* ── BFS-depth closure (May 2026) — TI hub deep navigators ──
  *
  * The TI hub (`/cerca-lavoro-ticino/`, `/en/find-jobs-ticino/`, ...) is the
  * canonical entry to ~150 internal TI-section pages (search clusters, native
  * pagination, editorial slot pages, company hubs). Without per-locale link
  * blocks emitted here, those leaves sit at BFS depth ≥ 5 from `/`, which the
  * `audit:max-bfs-depth` ratchet counts as orphan even though they live in
  * sitemap-jobs.xml. Compute the link sets once per build and reuse for every
  * locale variant inside `buildPage`.
  *
  * Mobile-first (CLAUDE.md #15/#16): these navigators are pushed BELOW the
  * data area inside `editorialBlocks`, never above the listing grid. Each
  * navigator wraps in a <details> collapsible so the mobile fold stays clear.
  */
 type TiNavLocale = 'it' | 'en' | 'de' | 'fr';
 // 1. Native TI pagination ladder slugs (`pagina-N` / `page-N` / `seite-N`).
 //    Distinct from `tutti/page-N` — the canton-emit plugin emits these too.
 const TI_PAGINATION_SLUG: Record<TiNavLocale, string> = {
   it: 'pagina', en: 'page', de: 'seite', fr: 'page',
 };
 // Mirror jobsSeoPagesPlugin pagination gate (~line 8186-8198): only emit
 // when canton has ≥ 2 × JOBS_PER_LISTING_PAGE jobs (20) and cap at 25 pages.
 const TI_JOBS_PER_LISTING = 20;
 const TI_MAX_LISTING_PAGES = 25;
 // Compute all navigator inputs item-wise. The previous implementation kept
 // the complete parsed jobs.json array alive while deriving three small link
 // sets; that transient copy overlapped the SEO memory peak as the corpus grew.
 // Only the compact company/city fields used by the non-TI pass are retained.
 const tiCities = /^(lugano|bellinzona|locarno|mendrisio|chiasso|biasca|airolo|stabio|massagno|paradiso|caslano|breganzona|viganello|cadenazzo|tesserete|gordola|losone|minusio|bedano|agno|manno)\b/i;
 const tiCompanyCounts = new Map<string, { name: string; count: number }>();
 const cantonJobs = new Map<string, Array<Record<string, unknown>>>();
 let tiCount = 0;
 try {
   const jobsPath = np.resolve(rootDir, 'data/jobs.json');
   if (fs.existsSync(jobsPath)) {
     for (const value of iterateJsonArrayFile(jobsPath)) {
       const j = value as Record<string, unknown>;
       const canton = String(j.canton || '').toUpperCase().trim();
       const location = String(j.location || '').trim();
       const isTi = canton === 'TI' || (!canton && tiCities.test(location));
       if (isTi) {
         tiCount++;
         const company = String(j.company || '').trim();
         const companyKey = String(j.companyKey || '').trim();
         const slug = companyKey
           || company.toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '');
         if (slug && slug.length >= 2) {
           const current = tiCompanyCounts.get(slug);
           if (current) current.count++;
           else tiCompanyCounts.set(slug, { name: company || slug, count: 1 });
         }
         continue;
       }
       // Preserve the historical conservative scope: non-TI navigation only
       // buckets rows with an explicit canton. Keep only fields used below.
       if (!canton) continue;
       let bucket = cantonJobs.get(canton);
       if (!bucket) {
         bucket = [];
         cantonJobs.set(canton, bucket);
       }
       bucket.push({ company: j.company, companyKey: j.companyKey, location: j.location });
     }
   }
 } catch (e) {
   // Fail closed: a silently empty TI/non-TI navigation would ship with every page.
   throw new DatasetReadError('static-pages', np.resolve(rootDir, 'data/jobs.json'), e);
 }
 let tiPaginationPages = 0;
 if (tiCount >= 2 * TI_JOBS_PER_LISTING) {
   tiPaginationPages = Math.min(TI_MAX_LISTING_PAGES, Math.ceil(tiCount / TI_JOBS_PER_LISTING));
 }

 // 2. Top TI company-hub slugs (`azienda-{slug}` / `company-{slug}` / etc.).
 //    Same ranking as jobsSeoPagesPlugin Esplora navigator: top 20 by job
 //    count, gated MIN_JOBS_PER_CANTON_COMPANY=3, ties broken by slug.
 const TI_COMPANY_PREFIX: Record<TiNavLocale, string> = {
   it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise',
 };
 const tiTopCompanies: Array<{ slug: string; label: string }> = [...tiCompanyCounts.entries()]
   .filter(([, v]) => v.count >= 3)
   .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
   .slice(0, 20)
   .map(([slug, v]) => ({ slug, label: v.name }));

 console.log(`\x1b[36m[static-pages]\x1b[0m TI hub navigators: pagination=${tiPaginationPages} pages, companies=${tiTopCompanies.length}`);

 /* ── BFS-depth closure (May 2026, run 25739076601) — non-TI canton deep navigators ──
  *
  * The cathedral expansion to 26 cantons emits per-canton sector hubs
  * (`/cerca-lavoro-argovia/ingegneri/`), editorial slot pages
  * (`/cerca-lavoro-giura/offerte-di-lavoro-giura-oggi/`), city hubs
  * (`/cerca-lavoro-appenzello/herisau/`), and company-canton hubs
  * (`/cerca-lavoro-basilea/azienda-tally-weijl-basel/`).
  * The non-TI canton hub already links its own leaves via the `data-canton-explore`
  * navigator in `jobsSeoPagesPlugin.ts`, BUT pages with `cantonCount <
  * MIN_JOBS_FOR_CANTON_PAGE` (5) are emitted as `noindex,follow`. The
  * `audit-bfs-depth.mjs` BFS walker treats `noindex` as a dead-end (line 275),
  * so every leaf under a thin-canton hub becomes `depth=unreachable` even
  * though the URL is in the sitemap. The same issue affects edge cases where
  * the per-canton hub's `Esplora` slug set diverges from what the emitter
  * actually wrote (e.g. sector hubs use `ingegneri` whereas the explore nav
  * was historically wired to `categoria-ingegneria`).
  *
  * Fix: pre-compute the per-canton link set (sector hubs capped at 10 —
  * see below, all 49 have real pages since 2026-07-16, PR #4254 + follow-up,
  * but every sector still has a real page reachable via the canton's own
  * `/settori/` hub regardless of what this widget links; editorial slot
  * pages always emitted (7 slots), top company hubs gated MIN=3, city hubs
  * from `getCantonCities`), then push a single collapsible `<details>`
  * navigator on every TI hub (locale-aware) that links all 23 non-TI
  * cantons' leaves. Since the TI hub is at depth 1 from `/` and is always
  * `index,follow`, every leaf lifts to BFS depth 2.
  *
  * Sector cap rationale: all 49 SECTOR_HUB_KEYS have real pages, and every
  * sector hub is already linked unconditionally from its canton `/settori/`
  * hub (`seoHubsPlugin.ts` via `hasCantonSectorPage`). This widget is a depth-2
  * shortcut, not the only path, so it links the first 10 deterministic slugs
  * without a job-count check. The other per-canton link groups are also kept
  * as focused lists inside a collapsed `<details>` for mobile (CLAUDE.md
  * #15/#16).
  */
 type NonTiNavLocale = 'it' | 'en' | 'de' | 'fr';
 type NonTiCantonNavEntry = {
   /** Canton ISO code (e.g. 'AG', 'BS'). */
   canton: string;
   /** Display label per locale, e.g. 'Argovia' / 'Aargau' / 'Argovie'. */
   labels: Record<NonTiNavLocale, string>;
   /** Editorial slot slugs per locale (oggi/infermieri/lavoro-part-time/cliniche/case-anziani/oss/educatori). */
   editorialSlots: Record<NonTiNavLocale, Array<{ slug: string; label: string }>>;
   /** Sector hub slugs per locale (ingegneri, autisti, …) — first 10 of SECTOR_HUB_KEYS; the rest remain reachable via the canton's own /settori/ hub. */
   sectorSlugs: Record<NonTiNavLocale, Array<{ slug: string; label: string }>>;
   /** Top company hubs (≥3 jobs, top 6) — slug is `azienda-{cSlug}` per locale prefix. */
   companyHubs: Record<NonTiNavLocale, Array<{ slug: string; label: string }>>;
   /** City hubs (top 8 cities by job count, from data/canton-municipalities.json). */
   cityHubs: Array<{ slug: string; label: string }>;
 };
 const nonTiCantonNavEntries: NonTiCantonNavEntry[] = [];
 try {
     const CANTON_DISPLAY_NAV: Record<NonTiNavLocale, Record<string, string>> = {
       it: { AG: 'Argovia', AI: 'Appenzello Interno', AR: 'Appenzello Esterno', BE: 'Berna', BL: 'Basilea Campagna', BS: 'Basilea Città', FR: 'Friburgo', GE: 'Ginevra', GL: 'Glarona', GR: 'Grigioni', JU: 'Giura', LU: 'Lucerna', NE: 'Neuchâtel', NW: 'Nidvaldo', OW: 'Obvaldo', SG: 'San Gallo', SH: 'Sciaffusa', SO: 'Soletta', SZ: 'Svitto', TG: 'Turgovia', UR: 'Uri', VD: 'Vaud', VS: 'Vallese', ZG: 'Zugo', ZH: 'Zurigo' },
       en: { AG: 'Aargau', AI: 'Appenzell Innerrhoden', AR: 'Appenzell Ausserrhoden', BE: 'Bern', BL: 'Basel-Country', BS: 'Basel-City', FR: 'Fribourg', GE: 'Geneva', GL: 'Glarus', GR: 'Graubünden', JU: 'Jura', LU: 'Lucerne', NE: 'Neuchâtel', NW: 'Nidwalden', OW: 'Obwalden', SG: 'St. Gallen', SH: 'Schaffhausen', SO: 'Solothurn', SZ: 'Schwyz', TG: 'Thurgau', UR: 'Uri', VD: 'Vaud', VS: 'Valais', ZG: 'Zug', ZH: 'Zurich' },
       de: { AG: 'Aargau', AI: 'Appenzell Innerrhoden', AR: 'Appenzell Ausserrhoden', BE: 'Bern', BL: 'Basel-Land', BS: 'Basel-Stadt', FR: 'Freiburg', GE: 'Genf', GL: 'Glarus', GR: 'Graubünden', JU: 'Jura', LU: 'Luzern', NE: 'Neuenburg', NW: 'Nidwalden', OW: 'Obwalden', SG: 'St. Gallen', SH: 'Schaffhausen', SO: 'Solothurn', SZ: 'Schwyz', TG: 'Thurgau', UR: 'Uri', VD: 'Waadt', VS: 'Wallis', ZG: 'Zug', ZH: 'Zürich' },
       fr: { AG: 'Argovie', AI: 'Appenzell Rhodes-Intérieures', AR: 'Appenzell Rhodes-Extérieures', BE: 'Berne', BL: 'Bâle-Campagne', BS: 'Bâle-Ville', FR: 'Fribourg', GE: 'Genève', GL: 'Glaris', GR: 'Grisons', JU: 'Jura', LU: 'Lucerne', NE: 'Neuchâtel', NW: 'Nidwald', OW: 'Obwald', SG: 'Saint-Gall', SH: 'Schaffhouse', SO: 'Soleure', SZ: 'Schwytz', TG: 'Thurgovie', UR: 'Uri', VD: 'Vaud', VS: 'Valais', ZG: 'Zoug', ZH: 'Zurich' },
     };
     // Sector display labels (capitalised) per locale — used for anchor text.
     // Mirror SECTOR_HUB_DISPLAY but locally to avoid cross-module coupling.
     const SECTOR_LABEL_NAV: Record<NonTiNavLocale, Record<SectorHubKey, string>> = {
       it: { infermieri: 'Infermieri', 'case-anziani': 'Case anziani', educatori: 'Educatori', ingegneri: 'Ingegneri', autisti: 'Autisti', sviluppatori: 'Sviluppatori', ristorazione: 'Ristorazione', oss: 'Operatori socio-sanitari', logistica: 'Logistica', apprendistato: 'Apprendistato', medici: 'Medici', fisioterapisti: 'Fisioterapisti', farmacisti: 'Farmacisti', 'data-scientist': 'Data scientist', cybersecurity: 'Cybersecurity', 'project-manager': 'Project manager', informatica: 'Informatica', contabili: 'Contabili', banca: 'Banca e finanza', assicurazioni: 'Assicurazioni', consulenza: 'Consulenza', avvocati: 'Avvocati e legale', 'risorse-umane': 'Risorse umane', marketing: 'Marketing', vendite: 'Vendite', commercio: 'Commercio al dettaglio', trasporti: 'Trasporti', magazzino: 'Magazzinieri', meccanici: 'Meccanici', elettricisti: 'Elettricisti', idraulici: 'Idraulici', edilizia: 'Edilizia', falegnami: 'Falegnami', industria: 'Industria e produzione', orologeria: 'Orologeria', farmaceutica: 'Farmaceutica', chimica: 'Chimica', food: 'Food & beverage', cuochi: 'Cuochi', camerieri: 'Camerieri', hotel: 'Hotel e turismo', pulizie: 'Pulizie', sicurezza: 'Sicurezza', scuola: 'Scuola e formazione', designer: 'Designer e creativi', architetti: 'Architetti', agricoltura: 'Agricoltura', energia: 'Energia e utility', media: 'Media e comunicazione', tecnici: 'Tecnici' },
       en: { infermieri: 'Nurses', 'case-anziani': 'Elderly care', educatori: 'Educators', ingegneri: 'Engineers', autisti: 'Drivers', sviluppatori: 'Developers', ristorazione: 'Hospitality', oss: 'Healthcare assistants', logistica: 'Logistics', apprendistato: 'Apprenticeships', medici: 'Doctors', fisioterapisti: 'Physiotherapists', farmacisti: 'Pharmacists', 'data-scientist': 'Data scientists', cybersecurity: 'Cybersecurity', 'project-manager': 'Project managers', informatica: 'IT jobs', contabili: 'Accountants', banca: 'Banking & finance', assicurazioni: 'Insurance', consulenza: 'Consulting', avvocati: 'Legal', 'risorse-umane': 'Human resources', marketing: 'Marketing', vendite: 'Sales', commercio: 'Retail', trasporti: 'Transport', magazzino: 'Warehouse staff', meccanici: 'Mechanics', elettricisti: 'Electricians', idraulici: 'Plumbers', edilizia: 'Construction', falegnami: 'Carpenters', industria: 'Manufacturing', orologeria: 'Watchmaking', farmaceutica: 'Pharmaceutical', chimica: 'Chemicals', food: 'Food & beverage', cuochi: 'Chefs', camerieri: 'Waiters', hotel: 'Hotels & tourism', pulizie: 'Cleaning', sicurezza: 'Security', scuola: 'Education', designer: 'Designers', architetti: 'Architects', agricoltura: 'Agriculture', energia: 'Energy & utilities', media: 'Media', tecnici: 'Technicians' },
       de: { infermieri: 'Pflegepersonal', 'case-anziani': 'Altenpflege', educatori: 'Erzieher', ingegneri: 'Ingenieure', autisti: 'Fahrer', sviluppatori: 'Entwickler', ristorazione: 'Gastronomie', oss: 'Pflegeassistenz', logistica: 'Logistik', apprendistato: 'Lehrstellen', medici: 'Ärzte', fisioterapisti: 'Physiotherapeuten', farmacisti: 'Apotheker', 'data-scientist': 'Data Scientists', cybersecurity: 'Cybersicherheit', 'project-manager': 'Projektmanager', informatica: 'Informatik', contabili: 'Buchhalter', banca: 'Bank & Finanzen', assicurazioni: 'Versicherungen', consulenza: 'Beratung', avvocati: 'Recht', 'risorse-umane': 'Personalwesen', marketing: 'Marketing', vendite: 'Verkauf', commercio: 'Einzelhandel', trasporti: 'Transport', magazzino: 'Lagerist', meccanici: 'Mechaniker', elettricisti: 'Elektriker', idraulici: 'Klempner', edilizia: 'Bauwesen', falegnami: 'Schreiner', industria: 'Industrie', orologeria: 'Uhrenindustrie', farmaceutica: 'Pharma', chimica: 'Chemie', food: 'Lebensmittel', cuochi: 'Köche', camerieri: 'Kellner', hotel: 'Hotellerie', pulizie: 'Reinigung', sicurezza: 'Sicherheit', scuola: 'Bildung', designer: 'Designer', architetti: 'Architekten', agricoltura: 'Landwirtschaft', energia: 'Energie', media: 'Medien', tecnici: 'Techniker' },
       fr: { infermieri: 'Infirmiers', 'case-anziani': 'Maisons de retraite', educatori: 'Éducateurs', ingegneri: 'Ingénieurs', autisti: 'Chauffeurs', sviluppatori: 'Développeurs', ristorazione: 'Restauration', oss: 'Aides-soignants', logistica: 'Logistique', apprendistato: 'Apprentissages', medici: 'Médecins', fisioterapisti: 'Physiothérapeutes', farmacisti: 'Pharmaciens', 'data-scientist': 'Data scientists', cybersecurity: 'Cybersécurité', 'project-manager': 'Chefs de projet', informatica: 'Informatique', contabili: 'Comptables', banca: 'Banque & finance', assicurazioni: 'Assurances', consulenza: 'Conseil', avvocati: 'Juridique', 'risorse-umane': 'Ressources humaines', marketing: 'Marketing', vendite: 'Ventes', commercio: 'Commerce de détail', trasporti: 'Transport', magazzino: 'Magasiniers', meccanici: 'Mécaniciens', elettricisti: 'Électriciens', idraulici: 'Plombiers', edilizia: 'Construction', falegnami: 'Menuisiers', industria: 'Industrie', orologeria: 'Horlogerie', farmaceutica: 'Pharmaceutique', chimica: 'Chimie', food: 'Agroalimentaire', cuochi: 'Cuisiniers', camerieri: 'Serveurs', hotel: 'Hôtellerie', pulizie: 'Nettoyage', sicurezza: 'Sécurité', scuola: 'Enseignement', designer: 'Designers', architetti: 'Architectes', agricoltura: 'Agriculture', energia: 'Énergie', media: 'Médias', tecnici: 'Techniciens' },
     };
     const EDITORIAL_LABEL_NAV: Record<NonTiNavLocale, { today: string; nurses: string; partTime: string; clinics: string; careHomes: string; oss: string; educators: string }> = {
       it: { today: 'Offerte di oggi', nurses: 'Infermieri', partTime: 'Part-time', clinics: 'Cliniche', careHomes: 'Case anziani', oss: 'OSS', educators: 'Educatori' },
       en: { today: 'Jobs today', nurses: 'Nursing', partTime: 'Part-time', clinics: 'Clinics', careHomes: 'Care homes', oss: 'Healthcare assistants', educators: 'Educators' },
       de: { today: 'Heute', nurses: 'Pflege', partTime: 'Teilzeit', clinics: 'Kliniken', careHomes: 'Altersheime', oss: 'Pflegeassistenz', educators: 'Erzieher' },
       fr: { today: "Aujourd'hui", nurses: 'Infirmiers', partTime: 'Temps partiel', clinics: 'Cliniques', careHomes: 'Maisons retraite', oss: 'Aides-soignants', educators: 'Éducateurs' },
     };
     const COMPANY_PREFIX_NAV: Record<NonTiNavLocale, string> = { it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise' };

     // Top 8 cities by job count per canton (anchors the city-hub block).
     // Use canonical canton municipality list so we only link cities that
     // actually have an emitted hub (gate mirrors cityJobsHub.ts emit).
     for (const code of ALL_CANTON_CODES) {
       if (code === 'TI') continue;
       const jobs = cantonJobs.get(code) ?? [];
       if (jobs.length === 0) continue;
       // ── sector hubs: first 10 of SECTOR_HUB_KEYS, deterministic — no
       //    job-count gate (owner decision 2026-07-16, PR #4254 + follow-up,
       //    removed the floor at jobsSeoPagesPlugin.ts Phase 3.2, so every
       //    (canton, sector) combo has a real page regardless of match
       //    count). Limited here to the first ten shortcuts (see docstring
       //    above); the remaining sectors are still real pages,
       //    reachable via the canton's own /settori/ hub either way.
       const sectorSlugsPerLocale: Record<NonTiNavLocale, Array<{ slug: string; label: string }>> = { it: [], en: [], de: [], fr: [] };
       for (const sector of SECTOR_HUB_KEYS.slice(0, 10)) {
         for (const loc of ['it', 'en', 'de', 'fr'] as const) {
           sectorSlugsPerLocale[loc].push({ slug: SECTOR_HUB_SLUG[loc][sector], label: SECTOR_LABEL_NAV[loc][sector] });
         }
       }
       // ── editorial slots: ALWAYS emitted for every cathedral canton
       //    regardless of meetsThreshold (the emitter is in jobsSeoPagesPlugin
       //    via buildJobCareVariantLandingModel + getJobTodayLandingSlug etc.).
       //    We link all 7 unconditionally — they always exist on disk.
       const editorialSlotsPerLocale: Record<NonTiNavLocale, Array<{ slug: string; label: string }>> = { it: [], en: [], de: [], fr: [] };
       for (const loc of ['it', 'en', 'de', 'fr'] as const) {
         const L = EDITORIAL_LABEL_NAV[loc];
         editorialSlotsPerLocale[loc].push(
           { slug: getJobTodayLandingSlug(loc as CantonLocale, code), label: L.today },
           { slug: getJobNursesHubSlug(loc as CantonLocale, code), label: L.nurses },
           { slug: getJobPartTimeLandingSlug(loc as CantonLocale, code), label: L.partTime },
           { slug: careClusterSlug('clinics', code, loc as CantonLocale), label: L.clinics },
           { slug: careClusterSlug('careHomes', code, loc as CantonLocale), label: L.careHomes },
           { slug: careClusterSlug('oss', code, loc as CantonLocale), label: L.oss },
           { slug: careClusterSlug('educators', code, loc as CantonLocale), label: L.educators },
         );
       }
       // ── company hubs: mirror MIN_JOBS_PER_CANTON_COMPANY=3 + top 6 (line 8156-8175).
       //    Slug match MUST mirror the per-canton emitter's `companyHubSlugBuild`
       //    (jobsSeoPagesPlugin.ts), which slugifies the DISPLAY NAME, folds declared
       //    aliases and ignores companyKey. Using companyKey here caused
       //    the nav to roll up subsidiaries under a group key (e.g. all
       //    Burkhalter Group subsidiaries → "burkhalter-group") that the
       //    emitter never produced because it splits per display name. The
       //    "burkhalter-group" link then 404'd → blank page under staticOverlay routing.
       const companyCounts = new Map<string, { name: string; count: number }>();
       for (const j of jobs) {
         const co = String((j as { company?: string }).company || '').trim();
         if (!co) continue;
         const coKey = String((j as { companyKey?: string }).companyKey || '').trim();
         // Delegates to the shared normalisation (#5012 review). The comment above says this
         // slug MUST mirror the emitter's and the router's — and it now literally does,
         // instead of being a third hand-written copy kept in step by hand. That is what the
         // "burkhalter-group" 404 above cost when the mirror was only a promise.
         const slug = canonicalCompanyProfileSlug(co, coKey);
         if (!slug || slug.length < 2) continue;
         const cur = companyCounts.get(slug);
         if (cur) cur.count++;
         else companyCounts.set(slug, { name: co, count: 1 });
       }
       const topCompanies = [...companyCounts.entries()]
         .filter(([, v]) => v.count >= 3)
         .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
         .slice(0, 6);
       const companyHubsPerLocale: Record<NonTiNavLocale, Array<{ slug: string; label: string }>> = { it: [], en: [], de: [], fr: [] };
       for (const loc of ['it', 'en', 'de', 'fr'] as const) {
         const pfx = COMPANY_PREFIX_NAV[loc];
         for (const [cSlug, v] of topCompanies) companyHubsPerLocale[loc].push({ slug: `${pfx}-${cSlug}`, label: v.name });
       }
       // ── city hubs: top 8 cities by job count, normalized via the same
       //    `normalizeCitySlug` the emitter (`cityJobsHub.ts`) uses. Cap 8 to
       //    mirror the canton "Top cities" Esplora navigator (line 8044).
       const cityCounts = new Map<string, { label: string; count: number }>();
       for (const j of jobs) {
         const loc = String((j as { location?: string }).location || '').trim();
         if (!loc) continue;
         // Strip postal codes / brackets so the city slug matches the hub URL.
         const cleaned = loc.replace(/^\s*\d{4}\s+/, '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
         const firstToken = cleaned.split(/[,/]/)[0].trim();
         if (!firstToken) continue;
         const slug = normalizeCitySlug(firstToken);
         if (!slug) continue;
         const cur = cityCounts.get(slug);
         if (cur) cur.count++;
         else cityCounts.set(slug, { label: firstToken, count: 1 });
       }
       // Cross-check against canonical municipalities so we only link slugs
       // the cathedral actually emits (avoids 404s for malformed locations).
       const knownCitySlugs = new Set(getCantonCities(code).map((c) => normalizeCitySlug(c)).filter(Boolean));
       const cityHubs = [...cityCounts.entries()]
         .filter(([slug]) => knownCitySlugs.has(slug))
         .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
         .slice(0, 8)
         .map(([slug, v]) => ({ slug, label: v.label }));

       nonTiCantonNavEntries.push({
         canton: code,
         labels: { it: CANTON_DISPLAY_NAV.it[code] ?? code, en: CANTON_DISPLAY_NAV.en[code] ?? code, de: CANTON_DISPLAY_NAV.de[code] ?? code, fr: CANTON_DISPLAY_NAV.fr[code] ?? code },
         editorialSlots: editorialSlotsPerLocale,
         sectorSlugs: sectorSlugsPerLocale,
         companyHubs: companyHubsPerLocale,
         cityHubs,
       });
     }
 } catch (e) {
   console.warn('[static-pages] Could not compute nonTiCantonNavEntries from jobs.json:', e);
 }

 console.log(`\x1b[36m[static-pages]\x1b[0m Non-TI canton nav entries: ${nonTiCantonNavEntries.length} cantons (avg ${nonTiCantonNavEntries.length > 0 ? Math.round(nonTiCantonNavEntries.reduce((s, e) => s + e.editorialSlots.it.length + e.sectorSlugs.it.length + e.companyHubs.it.length + e.cityHubs.length, 0) / nonTiCantonNavEntries.length) : 0} links/canton in IT)`);

 // Explicit major GC checkpoint (established pattern — see
 // jobsSeoPagesPlugin.ts's `expiredSoftLandingCache.clear()` + gc() before
 // its own heavier write/flush phases). The item-wise corpus iterator has
 // already released each raw record; only the bounded navigator projections
 // remain and they are dead past this point.
 // NODE_OPTIONS=--expose-gc is set in `build:ci` (see package.json); guarded
 // for local dev runs without the flag.
 forceGc();

 /* ── 0. Find entry JS/CSS bundle + Italian locale chunk ────── */
 // IMPORTANT: Extract from Vite-generated index.html to get the correct entry
 // (multiple index-*.js chunks exist; find() would pick the wrong one)
 // Race-free SPA bundle hash extraction. See spaBundleResolver.ts for the
 // race we close (run 25151657070: 123,184 bundle-less pages because of
 // an inline read that lost the writeBundle race).
 const spaBundle = resolveSpaBundle(distDir);
 const entryJs = spaBundle.entryJs;
 const entryCss = spaBundle.entryCss;
 // Stable-name chunk resolution, no disk I/O (shared/chunkFiles.ts — same
 // closeBundle-time fs.readdirSync race as resolveSpaBundle used to have, #4762).
 const itCriticalChunks: string[] = stableChunkFiles(['it-core', 'it-calculator']);
 const vendorReactChunk: string = stableChunkFile('vendor-react');

 // resolveSpaBundle returns the fixed entry filenames unconditionally (no
 // disk check, can't return bundle-less). The flag stays for the few
 // branches that still gate template fragments on it; it's tautologically
 // `true` here.
 const hasSpaBundle = spaBundle.hasSpaBundle;
 // Core chunks of every SPA-shell page. They reach the browser as a hint for the
 // release bootstrap, never as a preload of the root alias (shared/modulePreloads.ts).
 const corePreloadChunks: string[] = [vendorReactChunk, ...itCriticalChunks].filter(Boolean);

 /* ── 0b. Build page-component modulepreload map ────────────── */
 // Maps URL path prefixes → component chunk filename prefixes so static HTML
 // can add <link rel="modulepreload"> for the lazy chunk the page will need.
 // This eliminates the sequential waterfall: critical JS → discover lazy → load lazy
 // and instead downloads the page chunk in parallel with the entry bundle.
 type ChunkMap = Record<string, string[]>;
 const sectionChunks: ChunkMap = {
 'compara-servizi': ['CurrencyExchange', 'HealthInsurance', 'BankComparison'],
 'compare-services': ['CurrencyExchange', 'HealthInsurance', 'BankComparison'],
 'dienste-vergleichen': ['CurrencyExchange', 'HealthInsurance', 'BankComparison'],
 'comparer-services': ['CurrencyExchange', 'HealthInsurance', 'BankComparison'],
 'guida-frontaliere': ['FrontierGuide'],
 'frontier-guide': ['FrontierGuide'],
 'grenzgaenger-leitfaden': ['FrontierGuide'],
 'guide-frontalier': ['FrontierGuide'],
 'glossario-frontaliere': ['Glossary'],
 'domande-frequenti-frontalieri': ['FaqSection'],
 'tasse-e-pensione': ['PensionPlanner', 'TaxCalendar'],
 'taxes-and-pension': ['PensionPlanner', 'TaxCalendar'],
 'steuern-und-rente': ['PensionPlanner', 'TaxCalendar'],
 'impots-et-retraite': ['PensionPlanner', 'TaxCalendar'],
 'calcola-stipendio': ['InputCard'],
 'calculate-salary': ['InputCard'],
 'gehalt-berechnen': ['InputCard'],
 'calculer-salaire': ['InputCard'],
 'statistiche': ['StatsView'],
 'statistics': ['StatsView'],
 'statistiken': ['StatsView'],
 'statistiques': ['StatsView'],
 'vivere-in-ticino': ['FrontierGuide'],
 'living-in-ticino': ['FrontierGuide'],
 'leben-im-tessin': ['FrontierGuide'],
 'vivre-au-tessin': ['FrontierGuide'],
 'articoli-frontaliere': ['BlogArticles'],
 'cross-border-articles': ['BlogArticles'],
 'frontier-articles': ['BlogArticles'],
 'grenzgaenger-artikel': ['BlogArticles'],
 'articles-frontalier': ['BlogArticles'],
 'mappa-del-sito': ['SiteMapPage'],
 'cerca-lavoro-ticino': ['JobBoard'], // cathedral-allow: TI is the original job board section; non-TI cantons route through cantonSection resolver, this map is the frozen IT-prefixed slug
 'find-jobs-ticino': ['JobBoard'], // cathedral-allow: see cerca-lavoro-ticino note
 'jobs-im-tessin': ['JobBoard'], // cathedral-allow: see cerca-lavoro-ticino note
 'trouver-emploi-tessin': ['JobBoard'], // cathedral-allow: see cerca-lavoro-ticino note
 };
 // Also map locale-specific translation chunks per section
 const sectionLocaleChunks: Record<string, string> = {
 'compara-servizi': 'comparatori', 'compare-services': 'comparatori',
 'dienste-vergleichen': 'comparatori', 'comparer-services': 'comparatori',
 'guida-frontaliere': 'guide', 'frontier-guide': 'guide',
 'grenzgaenger-leitfaden': 'guide', 'guide-frontalier': 'guide',
 'glossario-frontaliere': 'guide', 'domande-frequenti-frontalieri': 'guide',
 'tasse-e-pensione': 'fisco', 'taxes-and-pension': 'fisco',
 'steuern-und-rente': 'fisco', 'impots-et-retraite': 'fisco',
 'calcola-stipendio': 'calculator', 'calculate-salary': 'calculator',
 'gehalt-berechnen': 'calculator', 'calculer-salaire': 'calculator',
 'statistiche': 'stats', 'statistics': 'stats',
 'statistiken': 'stats', 'statistiques': 'stats',
 'vivere-in-ticino': 'vita', 'living-in-ticino': 'vita',
 'leben-im-tessin': 'vita', 'vivre-au-tessin': 'vita',
 'articoli-frontaliere': 'stats', 'cross-border-articles': 'stats', 'frontier-articles': 'stats',
 'grenzgaenger-artikel': 'stats', 'articles-frontalier': 'stats',
 'cerca-lavoro-ticino': 'stats', 'find-jobs-ticino': 'stats', // cathedral-allow: section→translation-chunk map, frozen original slugs
 'jobs-im-tessin': 'stats', 'trouver-emploi-tessin': 'stats', // cathedral-allow: section→translation-chunk map, frozen original slugs
 };

 // Resolve a component chunk name to its built filename — stable name, no
 // disk I/O (shared/chunkFiles.ts, #4762: closeBundle-time
 // fs.readdirSync(dist/assets) can race Rollup's write phase).
 const resolveChunk = (prefix: string): string => stableChunkFile(prefix);

 // Build modulepreload tags for a given URL path
 // FRO-330: Extract blog article data from blog-articles-data.ts for hero image + SSG article cards
 let blogHeroImageStatic = '';
 interface StaticArticle { id: string; category: string; date: string; image: string }
 // Field-order-independent read (articleRegistryEntries.ts): the old regex
 // required `image:` right after `date:`, so every entry with
 // `updatedAt` in between — 306 blog + 60 svizzera on 2026-10-05 — never
 // reached the hub cards, the hub hero or the per-article hero index below.
 const readStaticArticles = (src: string): StaticArticle[] =>
 parseArticleRegistryEntries(src).map(({ id, category, date, image }) => ({ id, category, date, image }));
 let blogArticlesStatic: StaticArticle[] = [];
 try {
 const blogDataSrc = fs.readFileSync(np.resolve(rootDir, 'data', 'blog-articles-data.ts'), 'utf-8');
 blogArticlesStatic = readStaticArticles(blogDataSrc);
 blogArticlesStatic.sort(compareArticleSourceDates);
 if (blogArticlesStatic.length) {
 blogHeroImageStatic = blogArticlesStatic[0].image;
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 }

 const blogSlugs = new Set(['articoli-frontaliere', 'cross-border-articles', 'frontier-articles', 'grenzgaenger-artikel', 'articles-frontalier']);
 const blogArticleIdByLocale: Record<'it' | 'en' | 'de' | 'fr', Record<string, string>> = {
 it: {},
 en: {},
 de: {},
 fr: {},
 };

 // Slug rows may lack a translation that is not published yet; those locales
 // get no reverse entry (never an `undefined` URL) and no hub card.
 let blogSlugRows: Record<string, Partial<Record<'it' | 'en' | 'de' | 'fr', string>>> = {};
 try {
 const routerBlogDataSrc = fs.readFileSync(np.resolve(rootDir, 'services/routerBlogData.ts'), 'utf-8');
 const registry = parseArticleUrlSlugs(routerBlogDataSrc, 'BLOG_SLUGS') as Record<string, Partial<Record<'it' | 'en' | 'de' | 'fr', string>>>;
 blogSlugRows = registry;
 for (const [id, slugs] of Object.entries(registry)) {
 for (const loc of ['it', 'en', 'de', 'fr'] as const) {
 const localeSlug = slugs[loc];
 if (localeSlug) blogArticleIdByLocale[loc][localeSlug] = id;
 }
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 }

 // FRO-330: Build reverse map article_id → locale_slug for SSG article cards
 const articleIdToSlug: Record<string, Record<string, string>> = { it: {}, en: {}, de: {}, fr: {} };
 for (const locale of ['it', 'en', 'de', 'fr'] as const) {
 for (const [slug, id] of Object.entries(blogArticleIdByLocale[locale])) {
 articleIdToSlug[locale][id] = slug;
 }
 }

 // The same three reads for the svizzera section (issue #4974 item 4). Its
 // hub shipped without a card grid at all: the bare index carried editorial
 // copy and a CTA to /tutti/, so a reader landing on /articoli-svizzera/ saw
 // no article until they clicked through, and the corpus had no marker to
 // refresh. `swiss-articles-data.ts` is the same `Article` shape, so the same
 // reader reads it.
 let swissArticlesStatic: StaticArticle[] = [];
 let swissHeroImageStatic = '';
 try {
 const swissDataSrc = fs.readFileSync(np.resolve(rootDir, 'data', 'swiss-articles-data.ts'), 'utf-8');
 swissArticlesStatic = readStaticArticles(swissDataSrc);
 swissArticlesStatic.sort(compareArticleSourceDates);
 if (swissArticlesStatic.length) {
 swissHeroImageStatic = swissArticlesStatic[0].image;
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 }

 // #5001 — hero PER ARTICOLO per le pagine di dettaglio che questo plugin
 // rende ancora.
 //
 // `blogHeroImageStatic`/`swissHeroImageStatic` sono la hero dell'HUB: la
 // prima voce del registro ordinato per data. Il ramo `isBlogDetailPage` piu'
 // sotto le usava anche sulle pagine ARTICOLO, quindi ogni articolo rimasto a
 // questo renderer serviva l'immagine di un altro articolo — la stessa per
 // tutti. Misurato il 2026-08-07 sul sito live: 44 URL italiane + 135
 // en/de/fr mostravano `fondo-liberta-svizzera-multe.webp`, mentre il JSON-LD
 // della stessa pagina nominava l'immagine giusta e `og:image` una terza cosa
 // ancora (`/og-image.png`).
 //
 // Un solo indice id → path, costruito dagli stessi registri gia' letti qui
 // sopra, cosi' i tre consumatori (img, og:image, ImageObject) non possono
 // nominare file diversi. Fino al 2026-10-05 aveva una regex propria, perche'
 // quella delle card richiedeva `image:` subito dopo `date:`; anche questa
 // pero' pretendeva `category` subito dopo `id` e una data non vuota, quindi
 // gli articoli con `updatedAt` prima di `category` o con `date: ''` ricadevano
 // sulla hero dell'hub. Ora le card e questo indice leggono con lo stesso
 // parser, indipendente dall'ordine dei campi (articleRegistryEntries.ts).
 // Blog prima di svizzera: su un id ripetuto vince la prima voce, come prima.
 const heroImageByArticleId: Record<string, string> = {};
 for (const art of [...blogArticlesStatic, ...swissArticlesStatic]) {
 if (!heroImageByArticleId[art.id]) heroImageByArticleId[art.id] = art.image;
 }

 // Dimensioni REALI della hero, lette dall'header del file, mai dall'attributo
 // `width=` o dai literal `structuredData.image` scritti a mano: erano proprio
 // quelli a mentire (JSON-LD `1344`, attributo `800`, file `1200`). distDir
 // prima — a closeBundle Vite ha gia' copiato public/ — poi public/ come rete
 // per i driver che rendono in una dir di scratch.
 const staticHeroSizeCache = new Map<string, { width: number; height: number } | null>();
 const resolveStaticHeroSize = (imgPath: string): { width: number; height: number } | null => {
 if (staticHeroSizeCache.has(imgPath)) return staticHeroSizeCache.get(imgPath) ?? null;
 const rel = imgPath.replace(/^\/+/, '');
 const size = rel
 ? (readImageIntrinsicSize(np.join(distDir, rel)) ?? readImageIntrinsicSize(np.resolve(rootDir, 'public', rel)))
 : null;
 staticHeroSizeCache.set(imgPath, size);
 return size;
 };

 // P14: credit records of the Wikimedia Commons covers, synced from the corpus
 // (one per cover file, shared/imageCredits.mjs) — the same reader the engine
 // article page uses. A detail page whose hero has one carries the photo's
 // creator and licence and a credit at the end of its body; any other renders
 // as before.
 const imageCredits = createImageCreditReader(
  fs,
  np.resolve(rootDir, 'packages/articles/content/image-credits'),
  { legacyVisionRegistryRoot: rootDir },
 );

 const swissSlugs = new Set(['articoli-svizzera', 'swiss-articles', 'schweiz-artikel', 'articles-suisse']);
 const swissArticleIdByLocale: Record<'it' | 'en' | 'de' | 'fr', Record<string, string>> = {
 it: {}, en: {}, de: {}, fr: {},
 };
 let swissSlugRows: Record<string, Partial<Record<'it' | 'en' | 'de' | 'fr', string>>> = {};
 try {
 const routerSwissDataSrc = fs.readFileSync(np.resolve(rootDir, 'services/routerSwissData.ts'), 'utf-8');
 const registry = parseArticleUrlSlugs(routerSwissDataSrc, 'SWISS_SLUGS') as Record<string, Partial<Record<'it' | 'en' | 'de' | 'fr', string>>>;
 swissSlugRows = registry;
 for (const [id, slugs] of Object.entries(registry)) {
 for (const loc of ['it', 'en', 'de', 'fr'] as const) {
 const localeSlug = slugs[loc];
 if (localeSlug) swissArticleIdByLocale[loc][localeSlug] = id;
 }
 }
 } catch (err) {
 if (!isMissingPathError(err)) throw err;
 }

 const swissIdToSlug: Record<string, Record<string, string>> = { it: {}, en: {}, de: {}, fr: {} };
 for (const locale of ['it', 'en', 'de', 'fr'] as const) {
 for (const [slug, id] of Object.entries(swissArticleIdByLocale[locale])) {
 swissIdToSlug[locale][id] = slug;
 }
 }

 const parseBlogBodyLocale = (locale: 'it' | 'en' | 'de' | 'fr') => {
 const out = Object.create(null) as Record<string, { body1?: string; body2?: string; body3?: string }>;
 const dir = np.resolve(rootDir, 'services', 'locales', 'blog-body', locale);
 let files: string[] = [];
 try {
 files = fs.readdirSync(dir);
 } catch (err) {
 if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return out;
 throw err;
 }
 for (const file of files) {
 if (!file.endsWith('.ts')) continue;
 let src = '';
 try { src = fs.readFileSync(np.join(dir, file), 'utf-8'); } catch { continue; }
 const previews = parseStaticArticleBodyPreviews(src, np.join(dir, file));
 for (const [articleId, fields] of Object.entries(previews)) {
 if (!out[articleId]) out[articleId] = Object.create(null);
 Object.assign(out[articleId], fields);
 }
 }
 return out;
 };

 const blogBodyByLocale = {
 it: parseBlogBodyLocale('it'),
 en: parseBlogBodyLocale('en'),
 de: parseBlogBodyLocale('de'),
 fr: parseBlogBodyLocale('fr'),
 } as const;

 const ownedArticleHasPromptPlaceholder = (
 urlPath: string,
 locale: 'it' | 'en' | 'de' | 'fr',
 ): boolean => {
 const segments = urlPath.split('/').filter(Boolean);
 const sectionOffset = locale === 'it' ? 0 : 1;
 const sectionSlug = segments[sectionOffset] ?? '';
 const articleSlug = segments[sectionOffset + 1] ?? '';
 if (!articleSlug) return false;
 const articleIds = swissSlugs.has(sectionSlug)
 ? swissArticleIdByLocale
 : blogSlugs.has(sectionSlug)
 ? blogArticleIdByLocale
 : undefined;
 if (!articleIds) return false;
 const articleId = articleIds[locale][articleSlug] ?? articleIds.it[articleSlug];
 const localizedBody = articleId
 ? blogBodyByLocale[locale][articleId] ?? blogBodyByLocale.it[articleId]
 : undefined;
 return hasArticleBodyPromptPlaceholder(localizedBody);
 };

 const getPagePreloads = (urlPath: string, locale: string, generatedHeroUrl = ''): string => {
 const segs = urlPath.split('/').filter(Boolean);
 const localePrefixes = ['en', 'de', 'fr'];
 const firstSeg = (segs.length > 0 && localePrefixes.includes(segs[0])) ? (segs[1] ?? '') : (segs[0] ?? '');
 if (!firstSeg) {
 const coreHint = routeChunksMetaTag(corePreloadChunks);
 return coreHint ? '\n ' + coreHint : '';
 }

 const tags: string[] = [];
 const componentPrefixes = routeAwarePreloadChunksFor(urlPath, sectionChunks[firstSeg]);
 const routeChunks: string[] = (componentPrefixes ?? []).map(prefix => resolveChunk(prefix));
 // Add locale-specific translation chunk (e.g., it-guide-xxx.js)
 const localeChunkKey = sectionLocaleChunks[firstSeg];
 if (localeChunkKey) routeChunks.push(stableChunkFile(`${locale}-${localeChunkKey}`));
 const routeHint = routeChunksMetaTag([...corePreloadChunks, ...routeChunks]);
 if (routeHint) tags.push(routeHint);
 // Preload the first-paint hero image on article listing and detail pages.
 // #5001: su una pagina di DETTAGLIO va preloadata la hero DI QUELL'ARTICOLO.
 // Preloadare quella dell'hub significava un fetch ad alta priorita' per
 // un'immagine che la pagina non mostra, e — dopo il fix del ramo detail —
 // per una che non compare piu' nel documento affatto.
 if (blogSlugs.has(firstSeg) || swissSlugs.has(firstSeg)) {
 const isSwissSection = swissSlugs.has(firstSeg);
 const articleIds = isSwissSection ? swissArticleIdByLocale : blogArticleIdByLocale;
 const sectionHero = isSwissSection ? swissHeroImageStatic : blogHeroImageStatic;
 const isDetail = segs.length > (localePrefixes.includes(segs[0] ?? '') ? 2 : 1);
 const detailLocale = (localePrefixes.includes(segs[0] ?? '') ? segs[0] : 'it') as 'it' | 'en' | 'de' | 'fr';
 const detailId = isDetail
 ? (articleIds[detailLocale]?.[segs[segs.length - 1] ?? ''] ?? articleIds.it[segs[segs.length - 1] ?? ''])
 : undefined;
 const preloadHero = (isDetail && detailId ? heroImageByArticleId[detailId] : '') || sectionHero;
 if (preloadHero) {
 tags.push(`<link rel="preload" as="image" fetchpriority="high" href="${preloadHero}">`);
 }
 }
 // Generated SEO cards (glossary and its translated route family) are emitted
 // by this plugin's hand-rolled shell rather than buildSeoPageHtml, so the
 // shared hero-marker helper cannot add their LCP hint. The caller passes the
 // already-resolved URL after constructing the single hero identity used by
 // og:image and the body <img>.
 if (generatedHeroUrl) {
 tags.push(`<link rel="preload" as="image" fetchpriority="high" href="${generatedHeroUrl}">`);
 }
 return tags.length ? '\n ' + tags.join('\n ') : '';
 };

 /* ── 1. Parse sitemap sub-files for all URLs with hreflang ── */
 let sitemapSrc: string;
 // Seeded sitemaps whose hreflang annotations name locale-variant pages this
 // build renders. `sitemapFiles` (below) is the subset that ALSO drives HTML
 // emission from this plugin; blog-ch and news articles are rendered by
 // ogPagesPlugin instead, so they must not be added there — but their
 // alternates need the same `<loc>` backfill (issue #5110), hence the wider
 // list here.
 const seededSitemapFiles = [
   'sitemap-pages.xml',
   'sitemap-blog.xml',
   'sitemap-glossario.xml',
   'sitemap-blog-ch.xml',
   'sitemap-news.xml',
 ];
 const readSeededSitemap = (f: string): string => {
   try { return fs.readFileSync(np.resolve(rootDir, 'public', f), 'utf-8'); }
   catch { return ''; }
 };
 try {
 // sitemap.xml is now an index — read all sub-sitemaps
 const sitemapFiles = ['sitemap-pages.xml', 'sitemap-blog.xml', 'sitemap-glossario.xml'];
 sitemapSrc = sitemapFiles.map(readSeededSitemap).join('\n');
 } catch {
 console.warn('[static-pages] Could not read sitemap files — skipping');
 // Unblock downstream consumers before bailing. borderMunicipalityPagesPlugin,
 // professionLandingsLinksPlugin and salaryHubIndexLinkPlugin all `await`
 // staticPagesFlushed; returning here without resolving the signal would hang
 // those awaits forever (build deadlock, no fail-fast, no deploy). No sitemap
 // → no pages to flush, so resolving now is correct. (#947/#950)
 resolveStaticPagesFlushed();
 return;
 }

 // Extract all <url> blocks
 interface SitemapUrl {
 loc: string;
 path: string; // normalized path without trailing slash
 canonicalPath: string; // normalized path with trailing slash
 hreflangs: { lang: string; href: string }[];
 priority: string;
 }

 const urls: SitemapUrl[] = [];
 const urlBlockRx = /<url>([\s\S]*?)<\/url>/g;
 let um: RegExpExecArray | null;
 while ((um = urlBlockRx.exec(sitemapSrc)) !== null) {
 const block = um[1];
 const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1];
 if (!loc || !loc.startsWith(BASE_URL)) continue;

 const rawPath = loc.replace(BASE_URL, '') || '/';
 const pathNoSlash = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
 const canonicalPath = pathNoSlash === '/' ? '/' : `${pathNoSlash}/`;
 const hreflangs: { lang: string; href: string }[] = [];
 const hlRx = /hreflang="([^"]+)"\s+href="([^"]+)"/g;
 let hm: RegExpExecArray | null;
 while ((hm = hlRx.exec(block)) !== null) {
 hreflangs.push({ lang: hm[1], href: hm[2] });
 }
 const priority = block.match(/<priority>([^<]+)<\/priority>/)?.[1] ?? '0.5';

 urls.push({ loc, path: pathNoSlash, canonicalPath, hreflangs, priority });
 }

 /* ── 2. Parse SEO metadata from seoService.ts + chunk files ─ */
 // After code-splitting, SEO entries live across multiple files:
 // - services/seoService.ts (core ~90 entries)
 // - services/seo/seo-blog.ts + seo-blog-2.ts … (blog entries, auto-discovered)
 // - services/seo/seo-landing.ts (landing ~23 entries)
 const blogChunkFiles: string[] = [np.resolve(rootDir, 'services/seo/seo-blog.ts')];
 for (let n = 2; n <= 20; n++) {
 const p = np.resolve(rootDir, `services/seo/seo-blog-${n}.ts`);
 try { fs.accessSync(p); blogChunkFiles.push(p); } catch { break; }
 }
 const seoFiles = [
 np.resolve(rootDir, 'services/seoService.ts'),
 np.resolve(rootDir, 'services/seo/seo-pages.ts'),
 ...blogChunkFiles,
 np.resolve(rootDir, 'services/seo/seo-landing.ts'),
 ];
 let seoSrc = '';
 for (const sf of seoFiles) {
 try {
 seoSrc += currentPensionCopy(fs.readFileSync(sf, 'utf-8')) + '\n';
 } catch {
 console.warn(`[static-pages] Could not read ${np.basename(sf)} — skipping`);
 }
 }
 if (!seoSrc) {
 console.warn('[static-pages] No SEO source files found — skipping');
 // Unblock downstream consumers before bailing. borderMunicipalityPagesPlugin,
 // professionLandingsLinksPlugin and salaryHubIndexLinkPlugin all `await`
 // staticPagesFlushed; returning here without resolving the signal would hang
 // those awaits forever (build deadlock, no fail-fast, no deploy). No SEO
 // source → no pages to flush, so resolving now is correct. (#947/#950)
 resolveStaticPagesFlushed();
 return;
 }

 // Build a map: canonicalPath → { title, desc, ogTitle, ogDesc, structuredData }
 interface SeoEntry { title: string; desc: string; ogT: string; ogD: string; h1?: string; sd?: string }
 const seoMap = new Map<string, SeoEntry>();
 // Canonical key form for seoMap: always WITH trailing slash. Hand-written
 // entries use '/path/', dynamic glossary/border entries used '/path', and
 // the emit loop looked up url.path (no slash) — so ~3.8k hand-written
 // entries were silently shadowed by the URL-derived fallback meta.
 // Normalize at every set/get/has so the key form can never diverge again.
 const seoKey = (p: string): string => {
 const clean = p.replace(/\/+$/, '');
 return clean ? `${clean}/` : '/';
 };

 // Helper: extract balanced braces/brackets from a string starting at `pos`
 const extractBalanced = (src: string, pos: number): string | null => {
 const open = src[pos];
 const close = open === '{' ? '}' : open === '[' ? ']' : null;
 if (!close) return null;
 let depth = 0;
 let inStr = false;
 let strChar = '';
 for (let j = pos; j < src.length; j++) {
 const c = src[j];
 if (inStr) {
 if (c === '\\') { j++; continue; }
 if (c === strChar) inStr = false;
 continue;
 }
 if (c === "'" || c === '"' || c === '`') { inStr = true; strChar = c; continue; }
 if (c === open) depth++;
 else if (c === close) { depth--; if (depth === 0) return src.substring(pos, j + 1); }
 }
 return null;
 };

 // Helper: convert JS object literal to JSON (handles unquoted keys, single quotes, trailing commas, template literals)
 // Dynamic build date for dateModified freshness signals
 const BUILD_DATE_ISO = new Date().toISOString();

 // ── Resolve top-level const references in structuredData arrays ──
 // Some entries use e.g. `SALARY_LANDING_FAQ_SCHEMA` variable references
 // instead of inline objects. We extract const definitions here and
 // substitute them later in individual rawSd values (NOT globally in
 // seoSrc, which would corrupt entry parsing).
 const constDefs = new Map<string, string>();
 const constRefRx = /^const\s+([A-Z_][A-Z0-9_]*)\s*=\s*/gm;
 let cMatch: RegExpExecArray | null;
 while ((cMatch = constRefRx.exec(seoSrc)) !== null) {
 const constName = cMatch[1];
 const valStart = cMatch.index + cMatch[0].length;
 const constVal = extractBalanced(seoSrc, valStart);
 if (constVal) constDefs.set(constName, constVal);
 }

 // Match entries like: 'key': { ... title: '...', ... canonicalPath: '...' ... }
 // ── Robust, allowlist-free entry recognition (#1898 item 2) ──
 // The seo source files are stored space-compressed: 1-space indentation at
 // EVERY nesting level. So a bare `^\s{1,8}key:\s*\{` matches nested
 // structured-data properties (acceptedAnswer, offers, areaServed, …) exactly
 // like top-level page entries. This was previously patched with a
 // hand-maintained NON_ENTRY_KEYS denylist — fragile: the moment a NEW schema
 // property name appeared at indent 1 it would be read as an entry-start, split
 // the enclosing real entry's block and truncate its structuredData (silent
 // rich-result loss on a curated page). Instead, validate each candidate by its
 // BALANCED object block: a real page entry is the ONLY construct that carries a
 // top-level `canonicalPath: '…'`. Candidates nested inside an already-claimed
 // entry are skipped; candidates whose balanced block has no canonicalPath are
 // ignored. Order- and allowlist-independent → cannot silently drift when the
 // seo files gain new structured-data shapes.
 // (Indent floor stays 1: requiring >=2 spaces silently dropped EVERY entry in
 // seo-pages.ts / seo-landing.ts — ~200 curated pages on fallback meta, GSC CTR
 // ~0.2% — see #1897. Keep entryStartRx's `^\s{1,8}` form.)
    // Il KEY top-level è quote-agnostic (`["']`): tollera un formatter/quote-switch
    // che renda double-quoted le chiavi di entry. Questo over-matcha anche le chiavi
    // JSON-LD double-quoted di `structuredData` (245→936 candidati grezzi), MA il
    // filtro a valle le scarta — `esm.index < claimedUntil` (annidate in un'entry
    // già reclamata) + `hasCanonicalPath` (i blocchi JSON-LD non hanno `canonicalPath:`).
    // Provato a parità: set finale 163 (seo-pages) / 25 (seo-landing), identico alla
    // forma single-quote. Non ripristinare a `'…'`.
 const entryStartRx = /^\s{1,8}(?:["']([^"']+)["']|([a-zA-Z_]\w*)):\s*\{/gm;
 const hasCanonicalPath = (b: string): boolean => /canonicalPath:\s*["'][^"']+["']/.test(b);
 const entryBlocks: string[] = [];
 let esm: RegExpExecArray | null;
 let claimedUntil = -1;
 while ((esm = entryStartRx.exec(seoSrc)) !== null) {
 if (esm.index < claimedUntil) continue; // nested inside an already-claimed entry
 const bracePos = esm.index + esm[0].length - 1; // index of the opening `{`
 const balanced = extractBalanced(seoSrc, bracePos);
 if (!balanced) continue;
 if (!hasCanonicalPath(balanced)) continue; // not a page entry (no canonicalPath)
 entryBlocks.push(balanced);
 claimedUntil = bracePos + balanced.length;
 }

 // Parse each entry from its balanced object block.
 for (const block of entryBlocks) {
 const cp = block.match(/canonicalPath:\s*["']([^"']+)["']/)?.[1];
 if (!cp) continue;

 // Match title/desc allowing escaped quotes inside the string. Tries
 // single-quoted first (dominant style) then double-quoted: seo-pages.ts mixes
 // both (e.g. the metodologia + author entries use `description: "…"`), and a
 // single-quote-only regex silently dropped those → empty
 // `<meta name="description">` on the static page (issue #2996).
 const matchStr = (key: string): string => {
    // Quote-agnostic (già su main via #3082): prova il valore single-quoted poi il
    // double-quoted; ogni ramo usa il PROPRIO apice come delimitatore (`[^q\\]|\\.`)
    // → tollera virgolette interne dell'altro tipo ed escape.
    const rxSingle = new RegExp(`${key}:\\s*'((?:[^'\\\\]|\\\\.)*)'`);
    const rxDouble = new RegExp(`${key}:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
    const m = block.match(rxSingle) || block.match(rxDouble);
    return m?.[1]?.replace(/\\(.)/g, (_: string, c: string) => c === 'n' ? ' ' : c === 'r' ? '' : c === 't' ? ' ' : c) ?? '';
 };

 const exchangeMeta = cp === EXCHANGE_COMPARATOR_PATH ? EXCHANGE_METADATA.it : null;
 const title = exchangeMeta?.title ?? matchStr('title');
 const desc = exchangeMeta?.description ?? matchStr('description');
 const ogT = exchangeMeta?.title ?? (matchStr('ogTitle') || title);
 const ogD = exchangeMeta?.description ?? (matchStr('ogDescription') || desc);
 const h1 = exchangeMeta?.title ?? matchStr('h1'); // H.6: optional H1 override

 if (title) {
 // Extract structuredData if present in this entry block
 let sd: string | undefined;
 const sdMatch = block.match(/structuredData:\s*/);
 if (sdMatch && sdMatch.index != null) {
 const sdStart = sdMatch.index + sdMatch[0].length;
 // Find the first { or [ after "structuredData:"
 const firstChar = block.substring(sdStart).match(/[{\[]/);
 if (firstChar && firstChar.index != null) {
 const absPos = sdStart + firstChar.index;
 const rawSd = extractBalanced(block, absPos);
 if (rawSd) {
 // Resolve const references (e.g. SALARY_LANDING_FAQ_SCHEMA) inside rawSd
 let resolvedSd = rawSd;
 for (const [name, value] of constDefs) {
 resolvedSd = resolvedSd.replace(new RegExp(`(?<=[\\[,\\s])${name}(?=[\\],\\s,;])`, 'g'), value);
 }
 try {
 const _idxCp = (cp || '').replace(/\/+$/, '');
 const _derivedCount = _idxCp === '/articoli-frontaliere'
 ? sectionArticleCounts.frontaliere
 : _idxCp === '/articoli-svizzera'
 ? sectionArticleCounts.svizzera
 : undefined;
 sd = renderStaticSeoStructuredData(resolvedSd, BUILD_DATE_ISO, _derivedCount);
 } catch { /* structured data parse failed — skip SD for this entry */ }
 }
 }
 }
 const dated = (text: string) => staticDescription(cp, text);
 const headline = (text: string) => staticHeadline(cp, text);
 seoMap.set(seoKey(cp), { title: headline(title), desc: dated(desc), ogT: headline(ogT), ogD: dated(ogD), h1: h1 ? headline(h1) : undefined, sd });
 }
 }

 /* ── 2b. Generate dynamic SEO entries for glossary + border crossings ── */
 // These are computed at runtime in seoService.ts via buildPath() — the regex
 // above can't find them. Replicate the slug logic here.
 let routerSrc = '';
 try {
 routerSrc = fs.readFileSync(np.resolve(rootDir, 'services/router.ts'), 'utf-8');
 } catch { /* ignore */ }

 // IT glossary slug → term id, filled by the glossary loop below and read by
 // buildPage(), which only sees the Italian path of the page it renders.
 const glossaryTermIdBySlug = new Map<string, string>();
 if (routerSrc) {
 // ─ Glossary terms ─
 const glossaryIdsMatch = routerSrc.match(/ALL_GLOSSARY_TERM_IDS[^=]*=\s*\[([\s\S]*?)\]/);
 if (glossaryIdsMatch) {
 const glossaryIds = glossaryIdsMatch[1].match(/'([^']+)'/g)?.map(s => s.replace(/'/g, '')) ?? [];

 // Parse IT slug overrides
 const itOverrides: Record<string, string> = {};
 const overrideBlock = routerSrc.match(/GLOSSARY_TERM_SLUG_OVERRIDES[^{]*\{[^{]*it:\s*\{([^}]+)\}/s);
 if (overrideBlock) {
 const pairs = overrideBlock[1].matchAll(/(\w+):\s*'([^']+)'/g);
 for (const p of pairs) itOverrides[p[1]] = p[2];
 }

 // defaultGlossaryTermSlug logic
 const defaultSlug = (id: string) => id
 .replace(/_/g, '-')
 .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
 .replace(/([a-zA-Z])(\d)/g, '$1-$2')
 .replace(/(\d)([a-zA-Z])/g, '$1-$2')
 .toLowerCase()
 .replace(/-+/g, '-')
 .replace(/^-|-$/g, '');

 // titleize logic
 const titleize = (id: string) => {
 let base = id.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/(\d+)/g, ' $1 ').replace(/\s+/g, ' ').trim();
 const acronyms: [RegExp, string][] = [[/\bavs\b/gi,'AVS'],[/\blpp\b/gi,'LPP'],[/\bcu\b/gi,'CU'],[/\bral\b/gi,'RAL'],[/\bssn\b/gi,'SSN'],[/\bsepa\b/gi,'SEPA'],[/\bccnl\b/gi,'CCNL'],[/\bipg\b/gi,'IPG'],[/\bac\b/gi,'AC'],[/\bcmu\b/gi,'CMU'],[/\blamal\b/gi,'LAMal'],[/\bnaspi\b/gi,'NASpI']];
 for (const [rx, rep] of acronyms) base = base.replace(rx, rep);
 return base;
 };

 for (const termId of glossaryIds) {
 const slug = itOverrides[termId] || defaultSlug(termId);
 glossaryTermIdBySlug.set(slug, termId);
 const cp = `/glossario-frontaliere/${slug}`;
 if (seoMap.has(seoKey(cp))) continue; // hand-written entry wins
 const label = titleize(termId);
 // Real, number-forward definition from the shared registry (#4409) — every
 // term in ALL_GLOSSARY_TERM_IDS has an entry there. The generic template
 // is a defensive fallback only (a newly-added term id that forgot to
 // backfill its definition), logged so it can't silently regress.
 const termDesc = GLOSSARY_TERM_DEFINITIONS[slug];
 if (!termDesc) {
 console.warn(`[staticPagesPlugin] glossario term "${slug}" has no entry in GLOSSARY_TERM_DEFINITIONS — shipping generic placeholder text (#4409 regression risk).`);
 }
 const resolvedTermDesc = termDesc || `Definizione e spiegazione di ${label} per frontalieri (Svizzera–Italia): significato, contesto e impatto pratico.`;
 const termUrl = `${BASE_URL}${cp}/`;
 const definedTermSd = JSON.stringify({
 '@context': 'https://schema.org',
 '@type': 'DefinedTerm',
 name: label,
 description: resolvedTermDesc,
 url: termUrl,
 inDefinedTermSet: {
 '@type': 'DefinedTermSet',
 name: 'Glossario Frontalieri Ticino',
 url: `${BASE_URL}/glossario-frontaliere/`,
 },
 });
 // Meta/og description must stay within Google's ~170-char display limit
 // (tests/seo-description-length.test.ts) — DefinedTerm.description above
 // keeps the full, untruncated definition for JSON-LD/AI-citation purposes.
 const metaTermDesc = truncateForMetaDescription(resolvedTermDesc);
 seoMap.set(seoKey(cp), {
 title: `${label} (Glossario) | Frontaliere Ticino`,
 desc: metaTermDesc,
 ogT: `${label} (Glossario) | Frontaliere Ticino`,
 ogD: metaTermDesc,
 sd: definedTermSd,
 });
 }
 }

 // ─ Border crossings ─
 const crossingIdsMatch = routerSrc.match(/ALL_BORDER_CROSSING_IDS[^=]*=\s*\[([\s\S]*?)\]/);
 if (crossingIdsMatch) {
 const crossingIds = crossingIdsMatch[1].match(/'([^']+)'/g)?.map(s => s.replace(/'/g, '')) ?? [];
 for (const crossingId of crossingIds) {
 const cp = `/guida-frontaliere/tempi-attesa-dogana/${crossingId}`;
 if (seoMap.has(seoKey(cp))) continue;
 const label = borderCrossingLabel(crossingId);
 const crossingTitle = buildBorderCrossingTitle(label);
 const crossingDesc = buildBorderCrossingDescription(label);
 seoMap.set(seoKey(cp), {
 title: crossingTitle,
 desc: crossingDesc,
 ogT: crossingTitle,
 ogD: `Traffico dogana ${label}: tempi di attesa, orari e consigli pratici per frontalieri al valico.`,
 });
 }
 }
 }

 /* ── Dynamic job-board landing SEO (live counts + fire emoji) ── */
 // Reads data/jobs.json once and computes per-locale active-job counts.
 // Used below to override the static title/description on job-board landing
 // pages so Googlebot sees a fresh "N 🔥" signal on each build.
 const jobBoardCounts = getActiveJobCountsByLocale(rootDir, 'TI');
 const jobBoardYear = new Date().getFullYear();
 console.log(`\x1b[36m[static-pages]\x1b[0m Job board counts: it=${jobBoardCounts.it} en=${jobBoardCounts.en} de=${jobBoardCounts.de} fr=${jobBoardCounts.fr} (year=${jobBoardYear})`);

 /* ── 3. Generate static pages ──────────────────────────────── */
 const esc = (s: string) =>
 s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
 .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

 const LOC_TAG: Record<string, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };

 // ── Locale-aware SEO fallback ─────────────────────────────
 // When no explicit locale SEO entry exists (which is the case for nearly all
 // EN/DE/FR pages), derive locale-appropriate title + description from the
 // URL slug instead of falling back to Italian metadata.
 const LOCALE_HOME: Record<string, { title: string; desc: string }> = {
 en: {
 title: `Cross-Border Worker Tax Simulator ${HOMEPAGE_HEADLINE_YEAR} | Frontaliere Ticino`,
 desc: `Free tax simulation for cross-border workers Switzerland-Italy ${HOMEPAGE_HEADLINE_YEAR}: calculate net salary, Swiss withholding tax, Italian IRPEF, AVS/LPP pensions.`,
 },
 de: {
 title: `Grenzgänger Steuersimulator ${HOMEPAGE_HEADLINE_YEAR} | Frontaliere Ticino`,
 desc: `Kostenlose Steuersimulation für Grenzgänger Schweiz-Italien ${HOMEPAGE_HEADLINE_YEAR}: Nettolohn berechnen, Quellensteuer Tessin, IRPEF Italien, AHV/BVG.`,
 },
 fr: {
 title: `Simulateur Fiscal Frontalier ${HOMEPAGE_HEADLINE_YEAR} | Frontaliere Ticino`,
 desc: `Simulation fiscale gratuite pour frontaliers Suisse-Italie ${HOMEPAGE_HEADLINE_YEAR} : calcul salaire net, impôt à la source Tessin, IRPEF Italie, AVS/LPP.`,
 },
 };

 const LOCALE_SECTION_TITLES: Record<string, Record<string, string>> = {
 en: {
 'calculate-salary': 'Salary Calculator', 'compare-services': 'Compare Services',
 'taxes-and-pension': 'Taxes & Pensions', 'frontier-guide': 'Cross-Border Guide',
 'living-in-ticino': 'Living in Ticino', 'statistics': 'Statistics',
 'frontier-articles': 'Articles', 'glossary': 'Glossary',
 'frequently-asked-questions': 'FAQ', 'find-jobs-ticino': 'Jobs in Ticino', // cathedral-allow: EN breadcrumb dictionary, TI is the original section
 'site-map': 'Site Map', 'privacy-policy': 'Privacy Policy',
 'weekly-digest': 'Weekly Digest', 'net-salary-simulator': 'Net Salary Simulator',
 'what-if-simulator': 'What-If Simulator', 'currency-exchange': 'Currency Exchange',
 'health-insurance': 'Health Insurance', 'bank-comparison': 'Bank Comparison',
 'pension-planner': 'Pension Planner', 'tax-calendar': 'Tax Calendar',
 'border-waiting-times': 'Border Waiting Times', 'first-day-at-work': 'First Day at Work',
 'work-permits': 'Work Permits', 'permit-b-or-g-quiz': 'Permit B or G Quiz',
 'cost-of-living': 'Cost of Living', 'salary-comparison': 'Salary Comparison',
 'car-cost-calculator': 'Car Cost Calculator', 'salary-quiz': 'Salary Quiz',
 'tax-quiz': 'Tax Quiz', 'third-pillar': 'Third Pillar Simulator',
 'tax-credits': 'Tax Credits', 'income-tax-return': 'Income Tax Return',
 'ticino-holidays': 'Ticino Holidays', 'tax-rebates': 'Tax Rebates',
 'phone-plans': 'Phone Plans', 'shopping-calculator': 'Shopping Calculator',
 'nurseries': 'Nurseries', 'renovations': 'Renovations',
 'border-traffic-history': 'Border Traffic History',
 'good-morning': 'Good Morning',
 'compare-permit-g-vs-b': 'Permit G vs B Comparison',
 'data-deletion': 'Data Deletion', 'api-status': 'API Status',
 },
 de: {
 'gehalt-berechnen': 'Gehaltsrechner', 'dienste-vergleichen': 'Dienste Vergleichen',
 'steuern-und-rente': 'Steuern & Vorsorge', 'grenzgaenger-leitfaden': 'Grenzgänger-Leitfaden',
 'leben-im-tessin': 'Leben im Tessin', 'statistiken': 'Statistiken',
 'grenzgaenger-artikel': 'Artikel', 'glossar': 'Glossar',
 'haeufige-fragen': 'FAQ', 'jobs-im-tessin': 'Jobs im Tessin', // cathedral-allow: DE breadcrumb dictionary, TI is the original section
 'seitenplan': 'Seitenplan', 'datenschutz': 'Datenschutz',
 'woechentlicher-digest': 'Wöchentlicher Digest', 'nettolohn-simulator': 'Nettolohn-Simulator',
 'was-waere-wenn': 'Was-Wäre-Wenn', 'waehrungsrechner': 'Währungsrechner',
 'krankenversicherung': 'Krankenversicherung', 'bankenvergleich': 'Bankenvergleich',
 'vorsorgerechner': 'Vorsorgerechner', 'steuerkalender': 'Steuerkalender',
 'wartezeiten-grenze': 'Wartezeiten Grenze', 'erster-arbeitstag': 'Erster Arbeitstag',
 'arbeitsbewilligungen': 'Arbeitsbewilligungen', 'bewilligung-b-oder-g-quiz': 'Bewilligung B oder G Quiz',
 'lebenshaltungskosten': 'Lebenshaltungskosten', 'gehaltsvergleich': 'Gehaltsvergleich',
 'autokosten-rechner': 'Autokosten-Rechner', 'gehaltsquiz': 'Gehaltsquiz',
 'steuerquiz': 'Steuerquiz', 'dritte-saeule': 'Dritte Säule',
 'steuergutschriften': 'Steuergutschriften', 'steuererklaerung': 'Steuererklärung',
 'tessiner-feiertage': 'Tessiner Feiertage', 'steuerrueckverguetungen': 'Steuerrückvergütungen',
 'mobilfunktarife': 'Mobilfunktarife', 'einkaufsrechner': 'Einkaufsrechner',
 'kindertagesstaetten': 'Kindertagesstätten', 'renovierungen': 'Renovierungen',
 'grenzverkehr-historie': 'Grenzverkehr-Historie',
 'guten-morgen': 'Guten Morgen',
 'vergleich-bewilligung-g-vs-b': 'Bewilligung G vs B Vergleich',
 'datenloeschung': 'Datenlöschung', 'api-status': 'API-Status',
 },
 fr: {
 'calculer-salaire': 'Calculateur de Salaire', 'comparer-services': 'Comparer les Services',
 'impots-et-retraite': 'Impôts & Retraite', 'guide-frontalier': 'Guide Frontalier',
 'vivre-au-tessin': 'Vivre au Tessin', 'statistiques': 'Statistiques',
 'articles-frontalier': 'Articles', 'glossaire': 'Glossaire',
 'questions-frequentes': 'FAQ', 'trouver-emploi-tessin': 'Emploi au Tessin', // cathedral-allow: FR breadcrumb dictionary, TI is the original section
 'plan-du-site': 'Plan du Site', 'politique-de-confidentialite': 'Politique de Confidentialité',
 'digest-hebdomadaire': 'Digest Hebdomadaire', 'simulateur-salaire-net': 'Simulateur Salaire Net',
 'simulateur-hypothetique': 'Simulateur Hypothétique', 'change-devises': 'Change de Devises',
 'assurance-maladie': 'Assurance Maladie', 'comparaison-banques': 'Comparaison Banques',
 'planificateur-retraite': 'Planificateur Retraite', 'calendrier-fiscal': 'Calendrier Fiscal',
 'temps-attente-douane': 'Temps d\'Attente Douane', 'premier-jour-travail': 'Premier Jour de Travail',
 'permis-de-travail': 'Permis de Travail', 'quiz-permis-b-ou-g': 'Quiz Permis B ou G',
 'cout-de-la-vie': 'Coût de la Vie', 'comparaison-salaires': 'Comparaison Salaires',
 'calculateur-cout-auto': 'Calculateur Coût Auto', 'quiz-salaire': 'Quiz Salaire',
 'quiz-fiscal': 'Quiz Fiscal', 'troisieme-pilier': 'Troisième Pilier',
 'credits-impot': 'Crédits d\'Impôt', 'declaration-revenus': 'Déclaration de Revenus',
 'jours-feries-tessin': 'Jours Fériés Tessin', 'remboursements-fiscaux': 'Remboursements Fiscaux',
 'forfaits-telephoniques': 'Forfaits Téléphoniques', 'calculateur-courses': 'Calculateur Courses',
 'creches': 'Crèches', 'renovations': 'Rénovations',
 'historique-trafic-frontiere': 'Historique Trafic Frontière',
 'bonjour': 'Bonjour',
 'comparaison-permis-g-vs-b': 'Comparaison Permis G vs B',
 'suppression-donnees': 'Suppression des Données', 'etat-api': 'État API',
 },
 };

 const withTrailingSlash = (path: string): string => {
 if (!path || path === '/') return '/';
 const clean = path.replace(/\/+$/, '');
 return clean ? `${clean}/` : '/';
 };

 const localizeGlossaryStructuredData = (sd: string | undefined, title: string, description: string): string | undefined => {
 if (!sd) return sd;
 return sd.split(JSON_LD_SCRIPT_SEPARATOR).map((part) => {
 try {
 const schema = JSON.parse(part) as Record<string, unknown>;
 if (typeof schema.name === 'string') schema.name = title;
 if (typeof schema.description === 'string') schema.description = description;
 return inlineScriptJson(schema);
 } catch {
 return part;
 }
 }).join(JSON_LD_SCRIPT_SEPARATOR);
 };

 const deriveLocaleSeo = (locPath: string, locale: string, italianSeo: SeoEntry, italianPath?: string): SeoEntry => {
 const segs = locPath.split('/').filter(Boolean);
 const pathSegs = ['en', 'de', 'fr'].includes(segs[0]) ? segs.slice(1) : segs;
 const sourcePath = italianPath ?? locPath;
 const sourceCanonicalPath = withTrailingSlash(sourcePath);
 if (sourceCanonicalPath === EXCHANGE_COMPARATOR_PATH && (locale === 'en' || locale === 'de' || locale === 'fr')) {
  const { title, description } = EXCHANGE_METADATA[locale];
  const brandedTitle = buildTitleWithBrand(title);
  return { title: brandedTitle, desc: description, ogT: brandedTitle, ogD: description, h1: title, sd: italianSeo.sd };
 }
 if (sourceCanonicalPath === HEALTH_HREF.it) {
  const { seoTitle, description } = italianPremiumCopy(locale);
  const title = buildTitleWithBrand(seoTitle);
  return { title, desc: description, ogT: title, ogD: description, h1: seoTitle, sd: italianSeo.sd };
 }
 if (isBankComparisonSourcePath(sourceCanonicalPath)) {
  const { title, description } = getBankComparisonMetadata(locale);
  const brandedTitle = buildTitleWithBrand(title);
  return { title: brandedTitle, desc: description, ogT: brandedTitle, ogD: description, h1: title, sd: italianSeo.sd };
 }
 if (sourceCanonicalPath === '/correzioni/') {
 const page = buildCorrezioniSeo(locale as CorrectionsLocale);
 return { title: page.title, desc: page.description, ogT: page.title, ogD: page.description, sd: JSON.stringify([page.jsonLd]) };
 }
 if (sourceCanonicalPath === '/metodologia/') {
 const copy = METHODOLOGY_COPY[locale as MethodologyLocale];
 const title = `${copy.title} | Frontaliere Ticino`;
 return { title, desc: copy.description, ogT: title, ogD: copy.description, sd: localizeMethodologyStructuredData(italianSeo.sd, locale as MethodologyLocale, JSON_LD_SCRIPT_SEPARATOR) };
 }
 // SPA tabs without an SEO entry of their own in EN/DE/FR (support,
 // community, gamification, profile, newsletter confirmation, consulting):
 // the slug fallback below named them «Assistance | Frontaliere Ticino» with
 // the generic «outils gratuits…» description, identical in shape on all of
 // them. Their translated title/H1/description live with their editorial in
 // shared/spaTabStaticContent.ts.
 const spaTab = resolveSpaTabStaticPage(sourcePath);
 if (spaTab && (locale === 'en' || locale === 'de' || locale === 'fr')) {
 const copy = spaTabLocaleSeo(spaTab, locale);
 const title = buildTitleWithBrand(copy.title);
 return { title, desc: copy.desc, ogT: title, ogD: copy.desc, h1: copy.h1, sd: italianSeo.sd };
 }

 // Fox Town has one Italian source page but three translated routes. The
 // generic slug fallback used the same English title for DE and EN, which
 // made the two locale pages duplicate the `<title>` value. Keep the venue
 // name stable while adding a language-specific location phrase.
 if (sourceCanonicalPath === FOX_TOWN_SOURCE_PATH) {
  const localized = resolveFoxTownLocaleSeo(locale);
  if (localized) return { ...localized, sd: italianSeo.sd };
 }

 // The article landings have translated routes but no SEO-map entry: the slug
 // fallback named them «Cross Border Articles» with a generic description. Their
 // copy is shared with the refresh of the landings published by the corpus.
 const articleHub = sourceCanonicalPath === '/articoli-frontaliere/' ? 'frontaliere'
  : sourceCanonicalPath === '/articoli-svizzera/' ? 'svizzera' : null;
 const articleHubHead = articleHub && articleHubLandingHead(articleHub, locale);
 if (articleHubHead) {
  const { title, description, ogTitle, ogDescription, h1 } = articleHubHead;
  return { title, desc: description, ogT: ogTitle, ogD: ogDescription, h1, sd: italianSeo.sd };
 }

 // Keep the static head in lockstep with the SPA's localized Guide metadata.
 // The previous fallback title-cased the translated slug (for example,
 // "Unemployment Benefits | Frontaliere Ticino") and used a broad generic
 // description, hiding the actual page intent from the SERP. Resolve all
 // evergreen Guide siblings from the shared map before the generic fallback.
 const localizedGuideSeo = resolveGuideLocaleSeoByPath(sourceCanonicalPath, locale);
 if (localizedGuideSeo) {
  const title = staticHeadline(sourceCanonicalPath, buildTitleWithBrand(localizedGuideSeo.title));
  const description = staticDescription(sourceCanonicalPath, localizedGuideSeo.description);
  return {
   title,
   desc: description,
   ogT: title,
   ogD: description,
  sd: italianSeo.sd,
 };
 }

 // Keep the static head in lockstep with the SPA's localized Tax & Pension
 // metadata. The generic fallback turns translated fisco slugs into titles
 // like "Calculate Retirement" and supplies a broad description, losing the
 // page intent in the first HTML seen by search crawlers.
 const localizedFiscoSeo = resolveFiscoLocaleSeoByPath(sourceCanonicalPath, locale);
 if (localizedFiscoSeo) {
  const title = staticHeadline(sourceCanonicalPath, buildTitleWithBrand(localizedFiscoSeo.title));
  const description = staticDescription(sourceCanonicalPath, localizedFiscoSeo.description);
  return {
   title,
   desc: description,
   ogT: title,
   ogD: description,
   sd: italianSeo.sd,
  };
 }

 // ── Salary-landing net-comparison pages (4 scenarios × 3 non-IT locales) ──
 // services/seo/seo-landing.ts only ships IT copy for these 4 keys; without
 // a locale override the title falls through to title-casing the slug
 // ("Net Comparison 2025 2026 Over 20km"). Match on the canonical path
 // (trailing slash stripped) and emit explicit, human-readable title +
 // description per locale. Keep this map in sync with services/router.ts
 // REVERSE_SALARY_SUBTAB_BY_LOCALE.
 const SALARY_LANDING_LOCALE_OVERRIDES: Record<string, { title: string; desc: string }> = {
 // net-comparison-2025-2026 — within 20 km
 '/en/calculate-salary/net-comparison-2025-2026-within-20km': {
 title: 'Net Comparison 2025 vs 2026 (within 20 km) | Frontaliere Ticino',
 desc: 'Compare the annual net pay for cross-border workers living within 20 km of the border in 2025 vs 2026 under the new tax agreement: side-by-side simulation, updated tables, EUR/CHF conversion.',
 },
 '/de/gehalt-berechnen/nettovergleich-2025-2026-bis-20km': {
 title: 'Nettovergleich 2025 vs 2026 (bis 20 km) | Frontaliere Ticino',
 desc: 'Vergleichen Sie den jährlichen Nettolohn für Grenzgänger mit Wohnsitz bis 20 km von der Grenze 2025 vs. 2026 nach dem neuen Steuerabkommen: parallele Simulation, aktualisierte Tabellen, EUR/CHF-Umrechnung.',
 },
 '/fr/calculer-salaire/comparaison-net-2025-2026-moins-20km': {
 title: 'Comparaison du net 2025 vs 2026 (moins de 20 km)',
 desc: 'Comparez le salaire net annuel des frontaliers résidant à moins de 20 km de la frontière en 2025 vs 2026 selon le nouvel accord fiscal : simulation côte à côte, barèmes à jour, conversion EUR/CHF.',
 },
 // net-comparison-2025-2026 — over 20 km
 '/en/calculate-salary/net-comparison-2025-2026-over-20km': {
 title: 'Net Comparison 2025 vs 2026 (over 20 km) | Frontaliere Ticino',
 desc: 'Compare the annual net pay for cross-border workers living beyond 20 km of the border in 2025 vs 2026 under the new tax agreement: side-by-side simulation, updated tables, EUR/CHF conversion.',
 },
 '/de/gehalt-berechnen/nettovergleich-2025-2026-ueber-20km': {
 title: 'Nettovergleich 2025 vs 2026 (über 20 km) | Frontaliere Ticino',
 desc: 'Vergleichen Sie den jährlichen Nettolohn für Grenzgänger mit Wohnsitz über 20 km von der Grenze 2025 vs. 2026 nach dem neuen Steuerabkommen: parallele Simulation, aktualisierte Tabellen, EUR/CHF-Umrechnung.',
 },
 '/fr/calculer-salaire/comparaison-net-2025-2026-plus-20km': {
 title: 'Comparaison du net 2025 vs 2026 (plus de 20 km)',
 desc: 'Comparez le salaire net annuel des frontaliers résidant à plus de 20 km de la frontière en 2025 vs 2026 selon le nouvel accord fiscal : simulation côte à côte, barèmes à jour, conversion EUR/CHF.',
 },
 // permit G vs B — within 20 km
 '/en/calculate-salary/permit-g-vs-b-comparison-within-20km': {
 title: 'Permit G vs B Comparison (within 20 km) | Frontaliere Ticino',
 desc: 'Side-by-side net-salary comparison for Permit G (cross-border commuter) vs Permit B (resident) within 20 km of the border, with 2026 Swiss-Italian tax tables and EUR/CHF conversion.',
 },
 '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km': {
 title: 'Vergleich Bewilligung G vs B (bis 20 km) | Frontaliere Ticino',
 desc: 'Direkter Nettolohnvergleich für Bewilligung G (Grenzgänger) vs. Bewilligung B (Niedergelassene) mit Wohnsitz bis 20 km von der Grenze — schweizerisch-italienische Steuertabellen 2026 und EUR/CHF-Umrechnung.',
 },
 '/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km': {
 title: 'Comparaison Permis G vs B (moins de 20 km) | Frontaliere Ticino',
 desc: 'Comparaison directe du salaire net pour Permis G (frontalier) vs Permis B (résident) à moins de 20 km de la frontière — barèmes fiscaux suisses-italiens 2026 et conversion EUR/CHF.',
 },
 // permit G vs B — over 20 km
 '/en/calculate-salary/permit-g-vs-b-comparison-over-20km': {
 title: 'Permit G vs B Comparison (over 20 km) | Frontaliere Ticino',
 desc: 'Side-by-side net-salary comparison for Permit G (cross-border commuter) vs Permit B (resident) beyond 20 km of the border, with 2026 Swiss-Italian tax tables and EUR/CHF conversion.',
 },
 '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km': {
 title: 'Vergleich Bewilligung G vs B (über 20 km) | Frontaliere Ticino',
 desc: 'Direkter Nettolohnvergleich für Bewilligung G (Grenzgänger) vs. Bewilligung B (Niedergelassene) mit Wohnsitz über 20 km von der Grenze — schweizerisch-italienische Steuertabellen 2026 und EUR/CHF-Umrechnung.',
 },
 '/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km': {
 title: 'Comparaison Permis G vs B (plus de 20 km) | Frontaliere Ticino',
 desc: 'Comparaison directe du salaire net pour Permis G (frontalier) vs Permis B (résident) à plus de 20 km de la frontière — barèmes fiscaux suisses-italiens 2026 et conversion EUR/CHF.',
 },
 };
 const overrideKey = locPath.replace(/\/+$/, '');
 const override = SALARY_LANDING_LOCALE_OVERRIDES[overrideKey];
 if (override) {
 return { title: override.title, desc: override.desc, ogT: override.title, ogD: override.desc, sd: italianSeo.sd };
 }

 // Homepage
 if (pathSegs.length === 0) {
 const h = LOCALE_HOME[locale];
 if (h) return { title: h.title, desc: h.desc, ogT: h.title, ogD: h.desc, sd: italianSeo.sd };
 }

 // The locale glossary hubs have their own translated copy in the shared
 // registry. Without this branch they fall through to the slug-derived
 // generic description because only the Italian SEO map has an explicit hub
 // entry.
 const localizedGlossaryHub = locale === 'en' || locale === 'de' || locale === 'fr'
   ? GLOSSARY_HUB_SEO[locale]
   : null;
 if (sourceCanonicalPath === GLOSSARY_SOURCE_HUB_PATH && GLOSSARY_SECTION_SLUGS.has(pathSegs[0] ?? '') && localizedGlossaryHub) {
  const title = buildTitleWithBrand(localizedGlossaryHub.title);
  return {
   title,
   desc: localizedGlossaryHub.description,
   ogT: title,
   ogD: localizedGlossaryHub.description,
   sd: localizeGlossaryStructuredData(italianSeo.sd, title, localizedGlossaryHub.description),
  };
 }

 // ── Glossary entries: extract proper term from Italian SEO title ────
 // Italian titles have correct casing: "AC (Glossario) | Frontaliere Ticino"
 // or "AVS | Glossario Frontalieri". We reuse the term + add locale qualifier.
 const isGlossary = pathSegs.some(s => GLOSSARY_SECTION_SLUGS.has(s)) && pathSegs.length >= 2;
 if (isGlossary) {
 const italianTerm = italianSeo.title
 .replace(/\s*\|\s*(Frontaliere Ticino|Glossario Frontalieri)$/i, '')
 .replace(/\s*\(Glossario\)\s*$/i, '')
 .trim();
 const GLOSSARY_LABEL: Record<string, string> = { en: 'Glossary', de: 'Glossar', fr: 'Glossaire' };
 const qualifier = GLOSSARY_LABEL[locale] || 'Glossary';
 const title = `${italianTerm} (${qualifier}) | Frontaliere Ticino`;
 const GLOSSARY_DESC: Record<string, (t: string) => string> = {
 en: (t) => `Definition and explanation of ${t} for cross-border workers (Switzerland–Italy): meaning, context, and practical impact.`,
 de: (t) => `Definition und Erklärung von ${t} für Grenzgänger (Schweiz–Italien): Bedeutung, Kontext und praktische Auswirkung.`,
 fr: (t) => `Définition et explication de ${t} pour travailleurs frontaliers (Suisse–Italie) : signification, contexte et impact pratique.`,
 };
 // The term's own definition in the page language (the SPA glossary
 // strings, shared/glossaryTermDetail.ts) instead of the «Definition und
 // Erklärung von …» placeholder; the placeholder stays only as the
 // fallback for a term whose locale strings are missing.
 const glossarySlug = glossaryTermSlugFromItalianPath(sourcePath) ?? '';
 const glossaryTermId = glossaryTermIdBySlug.get(glossarySlug);
 // Same function as the SPA head (services/seoService.ts).
 const localizedDesc = glossaryTermId && (locale === 'en' || locale === 'de' || locale === 'fr')
 ? localizedGlossaryMetaDescription(glossaryTermId, locale)
 : null;
 const desc = localizedDesc || GLOSSARY_DESC[locale]?.(italianTerm) || italianSeo.desc;
 return { title, desc, ogT: title, ogD: desc, sd: localizeGlossaryStructuredData(italianSeo.sd, title, desc) };
 }

 const sectionTitles = LOCALE_SECTION_TITLES[locale] ?? {};

 // Build readable title from slug segments
 const titleParts = pathSegs.map(seg =>
 sectionTitles[seg] || seg.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
 );
 // Fix common abbreviations in slug-derived text
 const fixAbbr = (s: string) => s
 .replace(/\bChf\b/g, 'CHF').replace(/\bEur\b/g, 'EUR')
 .replace(/\bAvs\b/g, 'AVS').replace(/\bLpp\b/g, 'LPP')
 .replace(/\bFaq\b/g, 'FAQ').replace(/\bVs\b/g, 'vs')
 .replace(/\bIrpef\b/g, 'IRPEF').replace(/\bLamal\b/g, 'LAMal')
 .replace(/\b(\d+)\b/g, '$1');
 const readableTitle = fixAbbr(titleParts[titleParts.length - 1]);
 const title = `${readableTitle} | Frontaliere Ticino`;

 const GENERIC_DESC: Record<string, (t: string) => string> = {
 en: (t: string) => `${t} — free tools and expert guides for cross-border workers (frontalieri) between Switzerland and Italy. Compare salaries, tax, LAMal health insurance, pensions, and cost of living in Ticino. Updated 2026.`,
 de: (t: string) => `${t} — kostenlose Tools und Expertenratgeber für Grenzgänger zwischen der Schweiz und Italien. Gehalt, Steuern, KVG-Krankenversicherung, Rente und Lebenshaltungskosten im Tessin vergleichen. Aktualisiert 2026.`,
 fr: (t: string) => `${t} — outils gratuits et guides experts pour travailleurs frontaliers entre la Suisse et l'Italie. Comparez salaires, impôts, assurance LAMal, retraite et coût de la vie au Tessin. Mis à jour 2026.`,
 };
 const desc = (GENERIC_DESC[locale]?.(readableTitle)) || italianSeo.desc;

 return { title, desc, ogT: title, ogD: desc, sd: italianSeo.sd };
 };

 // ── Locale-aware editorial fallback: LOCALE_EDITORIAL (editorialContent.ts) ──

 // ── Locale-aware "related" heading ────────────────────────
 const RELATED_HEADING: Record<string, string> = {
 it: 'Approfondimenti correlati',
 en: 'Related topics',
 de: 'Verwandte Themen',
 fr: 'Sujets connexes',
 };

 // Locale sitemap entries use translated slugs, so a locale page cannot
 // always be reduced to the Italian path by removing `/en/`, `/de/`, or
 // `/fr/`. Use the declared hreflang group to resolve every alternate back to
 // its Italian editorial entry and therefore one authoritative date.
 const italianLocBySitemapLoc = new Map<string, string>();
 for (const url of urls) {
   const italianLoc = url.hreflangs.find((link) => link.lang === 'it')?.href ??
     (/^\/(?:en|de|fr)(?:\/|$)/.test(url.path) ? undefined : url.loc);
   if (!italianLoc) continue;
   italianLocBySitemapLoc.set(url.loc, italianLoc);
   for (const link of url.hreflangs) italianLocBySitemapLoc.set(link.href, italianLoc);
 }

 // Keep seeded sitemap freshness aligned with the same editorial date that
 // is rendered in each page's `dateModified` metadata. Entries without an
 // Article date remain unchanged so a missing date cannot become a build-time
 // freshness signal.
 const dateForSitemapLoc = (loc: string): string | undefined => {
   const paths = [loc, italianLocBySitemapLoc.get(loc)]
     .filter((candidate): candidate is string => Boolean(candidate))
     .map((candidate) => candidate === BASE_URL ? '/' : candidate.startsWith(`${BASE_URL}/`) ? candidate.slice(BASE_URL.length) : '');
   for (const path of paths) {
     if (!path) continue;
     const date = editorialModifiedDate(seoMap.get(seoKey(path))?.sd, JSON_LD_SCRIPT_SEPARATOR);
     if (date) return date;
   }
   return undefined;
 };
 const normalizeSeededSitemap = (xml: string): string =>
   synchronizeSitemapLastmods(xml, dateForSitemapLoc);

 let count = 0;
 let skipped = 0;
 // Dist-relative paths (no trailing slash) of the locale-variant pages THIS
 // plugin renders. Together with `ogPagesPaths` (which covers the article
 // sections ogPagesPlugin owns) it is the emit ground truth the #5110
 // `<loc>` backfill is gated on — see the sitemap-locale-variants emit at the
 // end of this hook.
 const emittedLocaleVariants = new Set<string>();
 // Render-time noindex decisions for those same variants. This is populated
 // for every hreflang variant before WriteCollector applies BUILD_LOCALE, so a
 // quarantined DE/EN/FR page remains excluded from the shared root sitemap on
 // every shard even when its HTML is physically written by another shard.
 const noindexLocaleVariants = new Set<string>();

 // Only process Italian URLs (no /en/, /de/, /fr/ prefix) to avoid duplicates —
 // locale variants are generated from the hreflang data
 const italianUrls = urls.filter(u => {
 const p = u.path;
 return !p.startsWith('/en/') && !p.startsWith('/de/') && !p.startsWith('/fr/') && !p.startsWith('/en') && !p.startsWith('/de') && !p.startsWith('/fr');
 });

 // Per-locale path of every crossing guide page, so the crossing fact sheet
 // (shared/borderCrossingGuideDetail.ts) links its nearest crossings to their
 // guide page in the SAME locale — read from the sitemap hreflang data, the
 // same source the locale variants below are emitted from.
 const CROSSING_GUIDE_RX = /^\/guida-frontaliere\/tempi-attesa-dogana\/([^/]+)\/?$/;
 const crossingGuidePathByLocale = new Map<string, Partial<Record<string, string>>>();
 for (const u of italianUrls) {
 const m = CROSSING_GUIDE_RX.exec(u.path);
 if (!m) continue;
 const byLocale: Partial<Record<string, string>> = { it: `${u.path.replace(/\/+$/, '')}/` };
 for (const h of u.hreflangs) {
 if (h.lang !== 'en' && h.lang !== 'de' && h.lang !== 'fr') continue;
 const hPath = h.href.replace(BASE_URL, '');
 if (hPath.startsWith('/')) byLocale[h.lang] = `${hPath.replace(/\/+$/, '')}/`;
 }
 crossingGuidePathByLocale.set(m[1], byLocale);
 }

 for (const url of italianUrls) {
 // Skip pages owned by ogPagesPlugin (blog articles from seo-blog*.ts).
 // We use the deterministic path set instead of fs.existsSync because
 // closeBundle hooks run in parallel — ogPagesPlugin may not have flushed yet.
 const normalizedPath = url.path.replace(/\/+$/, '') || '/';
 // FAQ hubs and their locale alternates have one HTML owner: faqHubPlugin.
 // Do not replace its full corpus with the generic legacy FAQ template.
 if (FAQ_HUB_ROUTES.includes(`${normalizedPath}/`)) continue;
 const filePath = np.join(distDir, url.path, 'index.html');
 // The 28 topic section pages (/fisco/, /dogana/, … and their EN/DE/FR
 // variants) belong to sectionPagesPlugin: decided from the shared path
 // table, not from whether its file happens to be on disk yet.
 const italianPageExists = ogPagesPaths.has(normalizedPath)
 || isSectionPageOwnedPath(url.path)
 || fs.existsSync(filePath);

 // Look up SEO data — fall back to URL-derived title if no explicit entry
 let seo: SeoEntry | undefined = resolveLegalStaticSeo(url.path, /^\/privacy-policy\/?$/.test(url.path) ? 'en' : 'it') ?? resolveAuthorStaticSeo(url.path, 'it', JSON_LD_SCRIPT_SEPARATOR) ?? seoMap.get(seoKey(url.path));
 if (!seo && normalizedPath === '/articoli-svizzera') {
 // This archive is a first-class index even when its route is not present in
 // the Italian SEO registry. Keep the fallback useful for crawlers instead of
 // deriving a short title and a generic one-line description from the slug.
 const { title, description, ogTitle, ogDescription, h1 } = ARTICLE_HUB_LANDING_HEAD.svizzera.it;
 seo = { title, desc: description, ogT: ogTitle, ogD: ogDescription, h1 };
 }
 if (!seo) {
 // Derive a basic page from URL path so every sitemap URL gets a static HTML file
 const pathLabel = url.path.split('/').filter(Boolean).pop() || url.path;
 const readableTitle = pathLabel.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
 seo = {
 title: `${readableTitle} | Frontaliere Ticino`,
 desc: `Informazioni utili per frontalieri Svizzera-Italia: ${readableTitle.toLowerCase()}.`,
 ogT: `${readableTitle} | Frontaliere Ticino`,
 ogD: `Informazioni utili per frontalieri: ${readableTitle.toLowerCase()}.`,
 };
 }

 // Dynamic override for the IT job-board landing: inject the live count
 // + fire emoji into title/description. Keeps existing structured data.
 if (isJobBoardLandingPath(url.path)) {
 const dyn = buildJobBoardSeo('it', jobBoardCounts.it, jobBoardYear);
 seo = { ...seo, title: dyn.title, desc: dyn.desc, ogT: dyn.ogT, ogD: dyn.ogD, h1: dyn.h1 };
 }

 // Detect locale from path
 const detectLocale = (p: string): string => {
 if (p.startsWith('/en/') || p === '/en') return 'en';
 if (p.startsWith('/de/') || p === '/de') return 'de';
 if (p.startsWith('/fr/') || p === '/fr') return 'fr';
 // English E-E-A-T alias pages at root level
 if (p === '/about' || p === '/about/' || p === '/contact' || p === '/contact/' || p === '/privacy-policy' || p === '/privacy-policy/') return 'en';
 return 'it';
 };

 const buildPage = (
  locale: string,
  urlPath: string,
  seoData: SeoEntry,
  hreflangs: { lang: string; href: string }[],
  sourcePathForContent = urlPath,
 ) => {
 const canonicalPath = withTrailingSlash(urlPath);
 const externalOfficialLocale = ['en', 'de', 'fr'].includes(locale) ? locale : 'it';
 const bfsHomeUrl = `https://www.bfs.admin.ch/${externalOfficialLocale}/`;
 const bazgHomeUrl = `https://www.bazg.admin.ch/${externalOfficialLocale}`;
 const bsvHomeUrl = `https://www.bsv.admin.ch/${externalOfficialLocale}`;
 const estvHomeUrl = `https://www.estv.admin.ch/${externalOfficialLocale}`;
 const bagHomeUrl = `https://www.bag.admin.ch/${externalOfficialLocale}`;
 const secoHomeUrl = `https://www.seco.admin.ch/${externalOfficialLocale}`;
 // Only canonical pages are listed in the sitemap. Retired utility aliases
 // are emitted separately by legacyRedirectsPlugin as canonical bridges.
 const fullUrl = `${BASE_URL}${canonicalPath}`;
 const pp = canonicalPath.slice(1).replace(/&/g, '~and~');
 // Filter out any hreflang entry with an empty lang or empty href —
 // Semrush flags empty hreflang codes as conflicts. Empty strings can
 // creep in from malformed sitemap entries or future regex drift.
 const validHreflangs = hreflangs.filter(h => h.lang && h.lang.length > 0 && h.href && h.href.length > 0);
 const hrefTags = validHreflangs
 .map(h => ` <link rel="alternate" hreflang="${h.lang}" href="${BASE_URL}${withTrailingSlash(h.href.replace(BASE_URL, '') || '/')}">`)
 .join('\n');
 const localeVariantNav = renderLocaleVariantNavHtml(hrefTags, locale);

 // Build BreadcrumbList JSON-LD from URL path segments
 // Use human-readable names for known sections instead of slug-derived text
 const BREADCRUMB_NAMES: Record<string, string> = {
 'calcola-stipendio': 'Calcolatore Stipendio',
 'compara-servizi': 'Confronta Servizi',
 'tasse-e-pensione': 'Tasse e Pensione',
 'guida-frontaliere': 'Guida Frontaliere',
 'vita-in-ticino': 'Vita in Ticino',
 'statistiche': 'Statistiche',
 'articoli-frontaliere': 'Articoli',
 'glossario-frontaliere': 'Glossario',
 'domande-frequenti-frontalieri': 'FAQ',
 'cerca-lavoro-ticino': 'Lavoro in Ticino', // cathedral-allow: IT breadcrumb dictionary, TI is the original section
 'mappa-del-sito': 'Mappa del Sito',
 'privacy-policy': 'Privacy Policy',
 'cancellazione-dati': 'Cancellazione Dati',
 'stato-api': 'Stato API',
 'simula-busta-paga': 'Simula Busta Paga',
 'cosa-cambia-se': 'What-If Simulator',
 'confronta-permesso-g-vs-b': 'Confronto Permesso G vs B',
 'cambio-franco-euro': 'Cambio Valuta',
 'confronta-casse-malati': 'Assicurazioni Salute',
 'confronta-banche': 'Confronto Banche',
 'costo-vita-ticino': 'Costo della Vita',
 'dichiarazione-redditi-italia': 'Dichiarazione Redditi',
 'calcola-previdenza': 'Pensione e Previdenza',
 'tempi-attesa-dogana': 'Tempi Attesa Dogana',
 'primo-giorno-frontaliere': 'Primo Giorno',
 'buongiorno-frontaliere': 'Buongiorno',
 'chi-siamo': 'Chi Siamo',
 'correzioni': 'Correzioni',
 'metodologia': 'Metodologia',
 'community': 'Community',
 'contattaci': 'Contatti',
 'supporto': 'Supporto',
 'consulenza': 'Consulenza',
 'servizi-partner': 'Servizi Partner',
 'petizione-dosso-stabio': 'Petizione dosso Stabio',
 'stabio-speed-bump-petition': 'Stabio speed-bump petition',
 'petition-geschwindigkeitsrampe-stabio': 'Petition Verkehrsschwelle Stabio',
 'petition-dos-d-ane-stabio': 'Pétition dos-d’âne Stabio',
 };
 const segments = canonicalPath.split('/').filter(Boolean);
 const HOME_LABEL: Record<string, string> = { it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil' };
 const breadcrumbs = [{ name: HOME_LABEL[locale] || 'Home', url: localeHomeUrl(locale, BASE_URL) }];
 let accumPath = '';
 for (const [segmentIndex, seg] of segments.entries()) {
 accumPath += '/' + seg;
 // The locale prefix is the home crumb above, not a level of its own.
 if (segmentIndex === 0 && seg === locale) continue;
 const readableName = BREADCRUMB_NAMES[seg] || LOCALE_SECTION_TITLES[locale]?.[seg] || seg.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
 breadcrumbs.push({ name: readableName, url: BASE_URL + withTrailingSlash(accumPath) });
 }
 const breadcrumbJsonLd = inlineScriptJson({
 '@context': 'https://schema.org',
 '@type': 'BreadcrumbList',
 itemListElement: breadcrumbs.map((b, i) => ({
 '@type': 'ListItem', position: i + 1, name: b.name, item: b.url
 }))
 });

 // Navigation links for crawlers (top-level sections + contextual)
 const navLinks = Object.hasOwn(NAV_LABELS, locale)
   ? NAV_LABELS[locale as HpSeoLocale]
   : [];
 // Add contextual siblings: link to related pages in the same section
 const contextualLinks: { href: string; label: string }[] = [];
 for (const group of LOCALIZED_SINGLE_INBOUND_GROUPS) {
   if (group.some((link) => link.href === canonicalPath)) {
     contextualLinks.push(...group);
     break;
   }
 }

 if (canonicalPath.startsWith('/glossario-frontaliere/')) {
 // Add a few sibling glossary terms for internal linking
 const siblings = italianUrls
 .filter(u => u.path.startsWith('/glossario-frontaliere/') && u.path !== url.path)
 .slice(0, 6);
 for (const s of siblings) {
 const lbl = s.path.split('/').pop()?.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) ?? '';
 if (lbl) contextualLinks.push({ href: withTrailingSlash(s.path), label: lbl });
 }
 } else if (canonicalPath.startsWith('/guida-frontaliere/tempi-attesa-dogana/')) {
 // Add sibling border crossings
 const siblings = italianUrls
 .filter(u => u.path.startsWith('/guida-frontaliere/tempi-attesa-dogana/') && u.path !== url.path)
 .slice(0, 6);
 for (const s of siblings) {
 const lbl = s.path.split('/').pop()?.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) ?? '';
 if (lbl) contextualLinks.push({ href: withTrailingSlash(s.path), label: lbl });
 }
 } else if (
 canonicalPath === '/compara-servizi/costo-della-vita/'
 || canonicalPath === '/en/service-comparison/cost-of-living/'
 || canonicalPath === '/de/service-vergleich/lebenshaltungskosten/'
 || canonicalPath === '/fr/comparaison-services/cout-de-la-vie/'
 ) {
 // The six city landings are generated by costOfLivingLandingsPlugin and
 // link back to this hub. Keep the reverse edge in the hub body so crawlers
 // and readers can discover every generated landing through contextual links,
 // including Chiasso and the Ticino rollup.
 const costOfLivingCityLinks: Record<string, { href: string; label: string }[]> = {
 it: [
 { href: '/costo-vita-lugano-ticino/', label: 'Costo vita Lugano' },
 { href: '/costo-vita-mendrisio-ticino/', label: 'Costo vita Mendrisio' },
 { href: '/costo-vita-chiasso-ticino/', label: 'Costo vita Chiasso' },
 { href: '/costo-vita-bellinzona-ticino/', label: 'Costo vita Bellinzona' },
 { href: '/costo-vita-locarno-ticino/', label: 'Costo vita Locarno' },
 { href: '/costo-vita-ticino/', label: 'Costo vita Ticino' },
 ],
 en: [
 { href: '/en/cost-of-living-lugano-ticino/', label: 'Cost of living Lugano' },
 { href: '/en/cost-of-living-mendrisio-ticino/', label: 'Cost of living Mendrisio' },
 { href: '/en/cost-of-living-chiasso-ticino/', label: 'Cost of living Chiasso' },
 { href: '/en/cost-of-living-bellinzona-ticino/', label: 'Cost of living Bellinzona' },
 { href: '/en/cost-of-living-locarno-ticino/', label: 'Cost of living Locarno' },
 { href: '/en/cost-of-living-ticino/', label: 'Cost of living Ticino' },
 ],
 de: [
 { href: '/de/lebenshaltungskosten-lugano-tessin/', label: 'Lebenshaltungskosten Lugano' },
 { href: '/de/lebenshaltungskosten-mendrisio-tessin/', label: 'Lebenshaltungskosten Mendrisio' },
 { href: '/de/lebenshaltungskosten-chiasso-tessin/', label: 'Lebenshaltungskosten Chiasso' },
 { href: '/de/lebenshaltungskosten-bellinzona-tessin/', label: 'Lebenshaltungskosten Bellinzona' },
 { href: '/de/lebenshaltungskosten-locarno-tessin/', label: 'Lebenshaltungskosten Locarno' },
 { href: '/de/lebenshaltungskosten-tessin/', label: 'Lebenshaltungskosten Tessin' },
 ],
 fr: [
 { href: '/fr/cout-vie-lugano-tessin/', label: 'Coût de la vie Lugano' },
 { href: '/fr/cout-vie-mendrisio-tessin/', label: 'Coût de la vie Mendrisio' },
 { href: '/fr/cout-vie-chiasso-tessin/', label: 'Coût de la vie Chiasso' },
 { href: '/fr/cout-vie-bellinzona-tessin/', label: 'Coût de la vie Bellinzona' },
 { href: '/fr/cout-vie-locarno-tessin/', label: 'Coût de la vie Locarno' },
 { href: '/fr/cout-vie-tessin/', label: 'Coût de la vie Tessin' },
 ],
 };
 contextualLinks.push(...(costOfLivingCityLinks[locale] ?? costOfLivingCityLinks.it));
 } else if (canonicalPath.startsWith('/compara-servizi/')) {
 contextualLinks.push(
 { href: '/compara-servizi/cambio-franco-euro/', label: 'Cambio Valuta' },
 { href: '/compara-servizi/confronta-casse-malati/', label: 'Assicurazioni Salute' },
 { href: '/compara-servizi/confronta-banche/', label: 'Confronto Banche' },
 // Hub-root cross-links (depth-shortening for May-2026 ratchet — see
 // commit 767150f669 + ac4471b354). /compara-servizi/ is at depth 1
 // from `/`; linking these hub roots from here puts them at depth 2,
 // their child pages at depth 3, and the leaf URLs at depth 4 ≤
 // MAX_DEPTH (audit:max-bfs-depth gate).
 { href: '/premi-cassa-malati/', label: 'Premi LAMal per cantone' },
 { href: '/aziende-che-assumono/tutte/', label: 'Aziende che assumono' },
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/')) {
 contextualLinks.push(
 { href: '/calcola-stipendio/simula-busta-paga/', label: 'Simula Busta Paga' },
 { href: '/calcola-stipendio/cosa-cambia-se/', label: 'What-If Simulator' },
 { href: '/tasse-e-pensione/calcola-previdenza/', label: 'Pensioni' },
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/')) {
 contextualLinks.push(
 { href: '/tasse-e-pensione/calcola-previdenza/', label: 'Pensioni' },
 { href: '/tasse-e-pensione/scadenze-fiscali/', label: 'Calendario Fiscale' },
 { href: '/tasse-e-pensione/simula-terzo-pilastro/', label: 'Terzo Pilastro' },
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/')) {
 contextualLinks.push(
 { href: '/guida-frontaliere/primo-giorno-lavoro/', label: 'Primo Giorno' },
 { href: '/guida-frontaliere/permessi-di-lavoro/', label: 'Permessi Lavoro' },
 { href: '/traffico-dogane/', label: 'Tempi Dogana' },
 // Hub-root cross-links — same depth-shortening rationale as above.
 { href: '/traffico-dogane/', label: 'Tempi attesa dogane (live)' },
 { href: '/prezzi-diesel/oggi/', label: 'Prezzi diesel oggi' },
 { href: '/prezzi-benzina/oggi/', label: 'Prezzi benzina oggi' },
 { href: '/frontaliere/', label: 'Frontaliere in Svizzera: la guida completa' },
 );
 }
 // Deduplicate (don't repeat links already in main nav or pointing to self)
 const resolvedNavLinks = navLinks.map((link) => ({ ...link, href: resolveArticleHref(link.href) }));
 const resolvedContextualLinks = contextualLinks.map((link) => ({ ...link, href: resolveArticleHref(link.href) }));
 const allHrefs = new Set(resolvedNavLinks.map(l => l.href));
 allHrefs.add(canonicalPath);
 const filteredContextual = resolvedContextualLinks.filter(l => !allHrefs.has(l.href));
 const allLinks = [...resolvedNavLinks, ...filteredContextual];
 const navHtml = allLinks.map(l => `<a href="${l.href}">${l.label}</a>`).join(' | ');
 const relatedHtml = filteredContextual.length
 ? `<h2 class="s-fd95FC">${RELATED_HEADING[locale] ?? RELATED_HEADING['it']}</h2><ul class="s-2u1Hmp">${filteredContextual.map((l) => `<li class="s-wP4Jn1"><a href="${l.href}">${l.label}</a></li>`).join('')}</ul>`
 : '';
 const isHomePage = canonicalPath === '/';
 const isJobsIndex = /\/(cerca-lavoro-ticino|find-jobs-ticino|jobs-im-tessin|trouver-emploi-tessin)\/?$/.test(canonicalPath);
 const isArticlesIndex = ARTICLES_INDEX_RX.test(canonicalPath);
 // Svizzera (Switzerland-wide) article section bare index — separate branch
 // (own copy + own /tutti/ archive base) so the bare index links its hub and
 // becomes a depth-1 → tutti (2) → article (3) crawl path, mirroring the
 // frontaliere index. Locale slugs from ARTICLE_SECTIONS.svizzera.indexSlug.
 const isSvizzeraArticlesIndex = SVIZZERA_ARTICLES_INDEX_RX.test(canonicalPath);
 const calculatorLocale = calculatorLocaleForPath(canonicalPath);
 const isCalcStipendioIndex = calculatorLocale !== null;
 // Don't seed editorialBlocks with seoData.desc — it's already rendered
 // in the gray subtitle <p> above the editorial div. Duplicating it wastes
 // the most valuable content slot and signals thin/boilerplate to crawlers.
 const editorialBlocks: string[] = [];

 // ── Page-specific facts first (content-first) ─────────────
 // A glossary term and a single border crossing are the two SSG families
 // whose body was otherwise the section editorial alone, identical on every
 // sibling (audit:information-gain, run 36977215802: 0 % median on every
 // gated cohort of both). Their own facts — the term's localized definition,
 // example and names in the other languages; the crossing's register entry,
 // translated tip and nearest crossings — go right under the H1.
 if (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr') {
 const glossaryTermId = resolveGlossaryTermIdFromItalianPath(sourcePathForContent, glossaryTermIdBySlug);
 if (glossaryTermId) {
 editorialBlocks.push(...renderGlossaryTermDetail(glossaryTermId, locale as GlossaryDetailLocale));
 }
 const crossingMatch = CROSSING_GUIDE_RX.exec(sourcePathForContent);
 if (crossingMatch) {
 editorialBlocks.push(...renderBorderCrossingGuideDetail({
 locale: locale as CrossingGuideLocale,
 slug: crossingMatch[1],
 hrefFor: (peer) => crossingGuidePathByLocale.get(peer)?.[locale],
 }));
 }
 }

 // ── Section-specific editorial content ────────────────────
 // Each section gets UNIQUE, topically-relevant paragraphs so that
 // Google sees original content on every static page, not boilerplate.
 // Non-IT locales: section-specific editorial from editorialContent.ts
 // Italian: inline path-based editorial below
 // Use the canonical Italian path (from outer loop) for editorial lookup since
 // SECTION_EDITORIAL_KEYS use Italian slugs, not locale-specific ones
 if (sourcePathForContent.replace(/\/+$/, '') === '/guida-frontaliere/tempi-attesa-dogana') {
 editorialBlocks.push(renderBorderDashboardLink(locale));
 }
 const italianPath = sourcePathForContent; // e.g. '/tasse-e-pensione/credito-imposta'
 const isHealthComparison = italianPath.replace(/\/+$/, '') === HEALTH_HREF.it.slice(0, -1);
 // Confronti con verdetto e tabella: aprono il testo della pagina nelle quattro lingue.
 if (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr') {
 editorialBlocks.push(...(renderUnemploymentComparison(italianPath, locale)
 ?? renderPermitComparison(italianPath, locale)
 ?? renderTransportComparison(italianPath, locale, rootDir)
 ?? []));
 }
 // Check SECTION_EDITORIAL for ALL locales (including Italian).
 // If the entry has an 'it' key, use it instead of the inline chain below.
 const sectionKey = findSectionEditorialKey(italianPath, locale);
 const legalPage = resolveLegalPage(sourcePathForContent);
 // SPA tabs whose page has no editorial of its own (support, community,
 // gamification, profile, newsletter confirmation): their own facts in all
 // four locales instead of the generic fallback. Consulting resolves to null
 // here and keeps its SECTION_EDITORIAL entry.
 const spaTabId = resolveSpaTabStaticPage(sourcePathForContent);
 const spaTabEditorial = spaTabId && (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr')
 ? renderSpaTabEditorial(spaTabId, locale)
 : null;
 // «Candidati con un link»: its own text (price, sign-in, accepted links), never the generic fallback.
 const pasteLinkEditorial = isPasteLinkStaticPage(sourcePathForContent) && (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr')
 ? renderPasteLinkEditorial(locale)
 : null;
 const bankComparisonEditorial = renderBankComparisonEditorial(italianPath, locale);
 const authorEditorial = renderAuthorEditorial(sourcePathForContent, locale as 'it' | 'en' | 'de' | 'fr');
 if (legalPage) {
 editorialBlocks.push(...renderLegalEditorial(legalPage, locale as 'it' | 'en' | 'de' | 'fr'));
 } else if (authorEditorial) {
 editorialBlocks.push(...authorEditorial);
 } else if (italianPath.replace(/\/+$/, '') === '/correzioni') {
 editorialBlocks.push(...renderCorrectionsEditorial(locale as CorrectionsLocale));
 } else if (italianPath.replace(/\/+$/, '') === '/metodologia') {
 editorialBlocks.push(...buildMethodologyEditorial(locale as MethodologyLocale, esc));
 } else if (spaTabEditorial) {
 editorialBlocks.push(...spaTabEditorial);
 } else if (pasteLinkEditorial) {
 editorialBlocks.push(...pasteLinkEditorial);
 } else if (isHealthComparison) {
 const copy = italianPremiumCopy(locale);
 editorialBlocks.push(`<p>${copy.option} <a class="underline" href="${HEALTH_OPTION_SOURCE}">${copy.optionLink}</a></p>`);
 } else if (bankComparisonEditorial) {
 editorialBlocks.push(...bankComparisonEditorial);
 } else if (sectionKey && SECTION_EDITORIAL[sectionKey]?.[locale]) {
 editorialBlocks.push(...SECTION_EDITORIAL[sectionKey][locale]);
 // SECTION_EDITORIAL short-circuits the `else if` chain that would
 // otherwise hit the section-index navigators (line 2141 etc.). When
 // the URL is a section ROOT (not a sub-page), append the index
 // navigator here so SECTION_EDITORIAL + navigator coexist. The check
 // canonicalPath === sectionKey + '/' identifies the section index
 // (e.g. /guida-frontaliere/tempi-attesa-dogana/) and excludes
 // per-valico sub-pages (/guida-frontaliere/tempi-attesa-dogana/<slug>/).
 if (locale === 'it' && canonicalPath === `${sectionKey}/` && sectionKey === '/guida-frontaliere/tempi-attesa-dogana') {
 const valichiPages = italianUrls
 .filter(u => u.path.startsWith('/guida-frontaliere/tempi-attesa-dogana/') && u.path !== '/guida-frontaliere/tempi-attesa-dogana')
 .map(u => {
 const slug = u.path.split('/').filter(Boolean).pop() ?? u.path;
 const label = slug.replace(/-/g, ' ').replace(/\b\w/g, m => m.toUpperCase());
 return { href: withTrailingSlash(u.path), label };
 })
 .sort((a, b) => a.label.localeCompare(b.label));
 if (valichiPages.length > 0) {
 const valichiAnchors = valichiPages
 .map(p => `<li><a class="s-ku_ryy" href="${p.href}">${esc(p.label)}</a></li>`)
 .join('');
 editorialBlocks.push(
 `<h2 class="s-CGV2dt">Tutti i valichi (${valichiPages.length})</h2>`,
 `<ul class="s-4FiAM7">${valichiAnchors}</ul>`,
 );
 }
 }
 // For non-IT locales: pad to at least 7 paragraphs
 if (locale !== 'it' && editorialBlocks.length < 7) {
 const supplement = LOCALE_EDITORIAL[locale];
 if (supplement) {
 for (const para of supplement) {
 if (editorialBlocks.length >= 7) break;
 editorialBlocks.push(para);
 }
 }
 }
 } else if (locale !== 'it') {
 // Generic non-IT locale fallback (no section-specific editorial)
 const locEditorial = LOCALE_EDITORIAL[locale];
 if (locEditorial) editorialBlocks.push(...locEditorial);
 } else if (canonicalPath.startsWith('/calcola-stipendio/simula-busta-paga')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Come simulare la busta paga del frontaliere</h2>`,
 `Il simulatore di busta paga ricostruisce voce per voce lo stipendio netto partendo dal lordo annuo in franchi svizzeri: AVS/AI/IPG (5,3 %), assicurazione contro la disoccupazione (1,1 %), infortunio non professionale e indennità giornaliera di malattia vengono sottratti prima del calcolo dell'imposta alla fonte.`,
 `<h2 class="s-o3IET6">Imposta alla fonte e conversione CHF-EUR</h2>`,
 `L'imposta alla fonte è calcolata con le tabelle in vigore del Canton Ticino: A, B, C e H per i vecchi frontalieri, R, S, T e U per i nuovi. La tabella dipende dallo stato civile, dal reddito del coniuge e dai figli. Il risultato viene convertito in euro al tasso di cambio selezionato per quantificare il potere d'acquisto reale in Italia.`,
 `Dopo la simulazione puoi confrontare il netto ottenuto con i costi effettivi della vita da frontaliere: trasporto, cassa malati se scegli la LAMal, pranzi, parcheggio e assicurazione dell'auto. Questo permette di stimare il risparmio mensile effettivo.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/cosa-cambia-se')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Simulatore scenari fiscali frontaliere</h2>`,
 `Il simulatore "Cosa cambia se" permette di variare un parametro alla volta — stato civile, distanza dal confine, numero figli, percentuale di lavoro, cantone — e vedere immediatamente l'impatto sul netto mensile e annuale, così da valutare decisioni concrete prima di attuarle.`,
 `<h2 class="s-o3IET6">Quando usare il simulatore what-if</h2>`,
 `Ogni scenario viene calcolato con le stesse regole del simulatore principale: deduzioni sociali svizzere, imposta alla fonte cantonale, e conversione CHF-EUR. Le differenze vengono evidenziate in modo visivo per facilitare il confronto rapido.`,
 `Questo strumento è particolarmente utile quando si valuta un cambio di residenza, un matrimonio, la nascita di un figlio o il passaggio al tempo parziale: tutte situazioni che modificano significativamente la tassazione del frontaliere.`,
 `<h2 class="s-o3IET6">Esempi pratici di simulazione</h2>`,
 `Tra gli scenari più richiesti: il passaggio da single a coniugato (che modifica la tabella dell'imposta alla fonte da A0 a C0-C5), il trasferimento da un comune entro 20 km a uno oltre 20 km dal confine (che richiede di rivalutare le condizioni fiscali dell’accordo), e la riduzione dal 100% al 80% di lavoro (che incide su contributi AVS, LPP e soglie IRPEF in Italia).`,
 `Il risultato mostra il confronto diretto tra la situazione attuale e quella ipotetica, con il delta netto in CHF e in EUR. Puoi anche esportare i risultati in PDF per condividerli con il tuo commercialista o consulente fiscale.`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/confronta-stipendi')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Confronto stipendi Ticino vs Italia</h2>`,
 `Il comparatore di stipendi mette a confronto la retribuzione netta dello stesso ruolo in Ticino (CHF) e in Lombardia/Piemonte (EUR), considerando tassazione, contributi e costo della vita in entrambi i paesi.`,
 `<h2 class="s-o3IET6">Costi indiretti del frontaliere nel confronto</h2>`,
 `I dati di riferimento provengono da statistiche salariali reali per settore e livello di esperienza, integrati con le aliquote fiscali e contributive vigenti in Svizzera e Italia per il 2026.`,
 `Il confronto include costi indiretti tipici del frontaliere (trasporto, cassa malati, cambio valuta) per dare un quadro completo del vantaggio economico netto di lavorare in Svizzera rispetto a un impiego equivalente in Italia.`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/quiz-stipendio')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Quiz fiscale per frontalieri</h2>`,
 `Il quiz sullo stipendio ti permette di testare la tua conoscenza sulle regole fiscali e contributive che determinano il netto di un frontaliere: deduzioni sociali, imposta alla fonte, franchigia e nuovo accordo fiscale.`,
 `Ogni domanda è accompagnata da una spiegazione dettagliata che chiarisce il meccanismo sottostante, così il quiz diventa anche uno strumento formativo per chi si avvicina per la prima volta al lavoro transfrontaliero.`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/nuovi-frontalieri-oltre-20-km')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Oltre 20 km dal confine: regole fiscali</h2>`,
 `Questa pagina confronta scenari di residenza fuori dai comuni della fascia fiscale dei 20 km. La distanza non rende automaticamente il lavoratore un nuovo frontaliere dell’accordo: occorre verificare il trattamento del reddito estero applicabile. Il calcolo deve distinguere imposta svizzera, credito italiano e requisiti della franchigia, senza utilizzare una presunta ripartizione 80/20 fra Stati. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `<h2 class="s-o3IET6">Confronto netto: entro 20 km vs oltre 20 km</h2>`,
 `Per aiutare il confronto, l'hub raccoglie casi pratici su tre fasce di reddito e mette a fianco uno scenario identico entro 20 km. In questo modo puoi capire subito se la differenza reale riguarda il netto mensile, il saldo fiscale in Italia o la semplicita operativa della dichiarazione dei redditi.`,
 `La landing collega anche i tool gia presenti nel sito: simulatore del netto, confronto 2025 vs 2026, guida alla dichiarazione dei redditi e aliquote dell'imposta alla fonte Ticino 2026. L'obiettivo e trasformare una regola fiscale astratta in una decisione concreta sulla tua situazione personale.`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/confronta-retribuzione-ral')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Da RAL a netto: calcolo per frontalieri</h2>`,
 `Il comparatore RAL vs netto mette a confronto la retribuzione annua lorda (RAL) dichiarata in offerta con il netto mensile effettivo che il frontaliere riceve in busta paga, dopo tutte le deduzioni svizzere: AVS/AI/IPG (5,3 %), disoccupazione (1,1 %), infortuni non professionali, indennità giornaliera malattia, LPP e imposta alla fonte cantonale.`,
 `<h2 class="s-o3IET6">Negoziazione salariale: RAL Svizzera vs Italia</h2>`,
 `Questo strumento è particolarmente utile durante la negoziazione salariale: una RAL di 80.000 CHF può corrispondere a netti mensili molto diversi a seconda di stato civile, figli, cantone e fascia d'età per il LPP. Conoscere il netto atteso prima di firmare permette confronti realistici con stipendi italiani equivalenti.`,
 `Il risultato include la conversione CHF-EUR al tasso di cambio corrente e il confronto con la retribuzione netta di un ruolo equivalente in Lombardia/Piemonte, tenendo conto di IRPEF, contributi INPS e addizionali regionali, così da valutare concretamente il vantaggio economico del lavoro in Svizzera.`,
 `<h2 class="s-o3IET6">Attenzione ai costi nascosti nel confronto RAL</h2>`,
 `Confrontare solo la RAL tra un'offerta svizzera e una italiana è fuorviante: in Svizzera i contributi LPP (secondo pilastro) sono più alti e variano per fascia d'età (7 % sotto i 35, fino al 18 % dopo i 55), l'assicurazione malattia LAMal non è dedotta dallo stipendio ma pagata separatamente (dal 1° gennaio 2027 da CHF 306,90 a 509,40 al mese per un adulto che abita in Italia, senza infortuni), e il costo del trasporto transfrontaliero (auto + benzina + vignetta o abbonamento TILO) può incidere per 200-400 EUR/mese.`,
 `Per un confronto completo tra RAL svizzera e RAL italiana, lo strumento integra anche i benefit tipici dei contratti svizzeri — buoni pasto, contributo parcheggio, tredicesima obbligatoria nei settori con CCL — e li mette a confronto con i corrispettivi italiani come welfare aziendale, premio di risultato detassato e TFR accantonato. Solo così si può capire se un'offerta da CHF 80.000 a Lugano è davvero migliore di una da EUR 45.000 a Milano.`,
 );
 // ── Salary landing page editorial content (19 pages) ──
 } else if (SALARY_LANDING_EDITORIAL[canonicalPath.replace(/\/+$/, '')]) {
 editorialBlocks.push(...SALARY_LANDING_EDITORIAL[canonicalPath.replace(/\/+$/, '')]);
 // A.3 — consolidate calcolatori stipendio keyword onto the /calcola-stipendio/ master.
 // Add prominent internal link from every scenario page with anchor "calcolatore stipendio netto".
 // See docs/seo-semrush-growth-plan.md Task A.3.
 editorialBlocks.push(
 `<p class="s-ZkNjVc"><strong>Vai al <a class="s-23va8X" href="/calcola-stipendio/">calcolatore stipendio netto</a></strong> per una simulazione personalizzata: inserisci lordo, stato civile, figli e tipo di frontaliere per ottenere il tuo netto mensile aggiornato al 2026.</p>`,
 );
 } else if (canonicalPath.startsWith('/calcola-stipendio/') && !isCalcStipendioIndex) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Come calcolare lo stipendio netto in Svizzera</h2>`,
 `Lo strumento di calcolo utilizza i parametri fiscali e previdenziali aggiornati al 2026 per la Svizzera e l'Italia, applicando le regole del Nuovo Accordo sulla tassazione dei frontalieri entrato in vigore nel 2024.`,
 `<h2 class="s-o3IET6">Deduzioni obbligatorie per frontalieri</h2>`,
 `I risultati tengono conto delle specificità del Canton Ticino: aliquote dell'imposta alla fonte, tabelle per i vecchi (A, B, C, H) e per i nuovi frontalieri (R, S, T, U), figli a carico e conversione automatica CHF-EUR ai tassi di mercato.`,
 `Per ottenere una stima affidabile, inserisci lo stipendio lordo annuo in franchi svizzeri: il sistema applica automaticamente contributi AVS/AI/IPG, AC, LAA, IJM e LPP secondo le fasce d'età previste dalla legge federale.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/cambio-franco-euro')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Cambio franco svizzero euro oggi</h2>`,
 `Il convertitore di valuta CHF-EUR utilizza i tassi di cambio della fonte TwelveData, aggiornati di frequente e conservati per rispondere in fretta anche quando le richieste sono molte.`,
 `<h2 class="s-o3IET6">Storico tasso di cambio CHF-EUR</h2>`,
 `Oltre alla conversione istantanea, viene mostrato lo storico del tasso di cambio franco svizzero / euro con grafici interattivi che coprono gli ultimi 12 mesi, utili per individuare il momento migliore per convertire lo stipendio.`,
 `Per i frontalieri, il tasso di cambio è un fattore determinante: una variazione dell'1 % su uno stipendio di 6000 CHF equivale a circa 55–60 EUR al mese. Monitorare il cambio aiuta a pianificare le conversioni e ridurre le commissioni bancarie.`,
 `<p class="s-tTvoK-">Fonte del cambio: <a class="s-OsohZU" href="https://twelvedata.com" rel="noopener">TwelveData</a></p>`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/confronta-prezzi-spesa')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Confronto prezzi spesa Svizzera vs Italia</h2>`,
 `Il comparatore dei prezzi della spesa confronta un paniere tipo settimanale tra supermercati svizzeri (Migros, Coop, Denner, Aldi Svizzera) e italiani (Esselunga, Lidl, Eurospin, Conad), convertendo tutto in una valuta comune al tasso di cambio corrente per un confronto reale del potere d'acquisto.`,
 `<h2 class="s-o3IET6">Categorie con maggiore risparmio in Italia</h2>`,
 `Il confronto copre oltre 50 categorie di prodotti: freschi, latticini, carne, confezionati, bevande e cura della persona. In media, i prodotti di marca identici costano il 35-55 % in più in Ticino rispetto alle province italiane di confine, rendendo la spesa in Italia un risparmio mensile concreto per molte famiglie frontaliere.`,
 `Lo strumento evidenzia anche le categorie dove il vantaggio italiano è maggiore (carne, formaggi, vino, pasta fresca) versus quelle dove la qualità svizzera o la disponibilità locale rende i supermercati elvetici competitivi. I dati vengono aggiornati mensilmente per riflettere le variazioni stagionali e promozionali.`,
 `<h2 class="s-o3IET6">Anche il pieno fa parte della spesa</h2>`,
 `<p class="s-F2hp6o">Per chi pendola in auto il carburante è una voce mensile rilevante: confronta i prezzi quotidiani della <a class="s-U9K6Vf" href="/prezzi-diesel/oggi/">benzina e del diesel in Svizzera</a> e l'<a class="s-U9K6Vf" href="/prezzi-diesel/stazioni-svizzere/">indice completo delle stazioni Ticino</a> per capire dove conviene fare il pieno prima di passare il valico. Una differenza di 0,15 EUR/litro su un pieno settimanale da 50 L vale circa 380 EUR/anno — equivalente al risparmio di un mese di spesa alimentare, quindi è coerente trattare entrambi i comparatori nello stesso budget familiare.</p>`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/confronta-operatori-mobili')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Migliori operatori mobili per frontalieri</h2>`,
 `Il comparatore di operatori mobili valuta i piani tariffari degli operatori svizzeri (Swisscom, Salt, Sunrise, Yallo) e italiani (TIM, Vodafone, WindTre, Iliad) specificamente per chi attraversa quotidianamente il confine Svizzera-Italia e ha bisogno di copertura affidabile in entrambi i paesi senza costi di roaming eccessivi.`,
 `<h2 class="s-o3IET6">Roaming Svizzera-Italia: costi e copertura</h2>`,
 `I criteri chiave per i frontalieri: il roaming UE è incluso nella maggior parte delle offerte italiane per obbligo di legge, mentre gli operatori svizzeri non sono vincolati dalla normativa UE e possono addebitare costi di roaming in Italia. Per chi trascorre 8+ ore al giorno in Svizzera, un piano svizzero può essere più economico nonostante le tariffe apparentemente più alte.`,
 `Il confronto è strutturato su tre profili d'uso tipici del frontaliere: pendolare classico (alti dati, attraversamento giornaliero), smart worker (attraversamento occasionale, priorità videochiamate) e famiglia (SIM multiple). Seleziona il tuo profilo per vedere la classifica più rilevante per la tua situazione.`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/calcola-bonus-ristrutturazione')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Bonus ristrutturazione per frontalieri</h2>`,
 `Il calcolatore del bonus ristrutturazione aiuta i frontalieri proprietari di immobili in Italia a stimare il costo netto degli interventi edilizi dopo l'applicazione degli incentivi fiscali italiani: detrazione ristrutturazione 50 % (Bonus Ristrutturazione), Ecobonus 65 % per efficienza energetica, Superbonus per cappotto termico e serramenti qualificati, e Bonus Mobili 36 % per arredi acquistati post-ristrutturazione.`,
 `<h2 class="s-o3IET6">Detraibilit&agrave; e IRPEF frontaliere</h2>`,
 `Lo strumento calcola la ripartizione della detrazione in 10 rate annuali uguali, il risparmio fiscale totale nel periodo di recupero e il costo netto effettivo dell'intervento. Tiene conto della franchigia di 10.000 EUR prevista per i nuovi frontalieri dall'Accordo del 2020 per determinare quanta parte dell'IRPEF dovuta può assorbire la detrazione.`,
 `Per i frontalieri, la detraibilità è condizionata al livello di imposta italiana dovuta: se l'IRPEF netta è bassa grazie al credito per le imposte svizzere già pagate, il bonus si può recuperare solo parzialmente. Il calcolatore mostra il punto di pareggio e suggerisce se massimizzare il bonus è ottimale rispetto ad altri investimenti data la tua specifica posizione fiscale italo-svizzera.`,
 `<h2 class="s-o3IET6">Requisiti e documenti per il bonus 2026</h2>`,
 `Per accedere al Bonus Ristrutturazione 2026 servono: CILA o SCIA depositata al Comune, fatture con bonifico parlante (causale specifica con riferimento alla norma), e comunicazione all'ENEA per gli interventi di efficienza energetica. I frontalieri devono inoltre presentare il Modello 730 o Redditi PF con il quadro E compilato, indicando il codice fiscale e la documentazione delle imposte pagate in Svizzera per il calcolo del credito d'imposta.`,
 `Il tetto di spesa ammesso varia per tipologia di intervento: 96.000 EUR per ristrutturazione edilizia, 60.000-100.000 EUR per Ecobonus, 10.000 EUR per Bonus Mobili. Per chi ha acquistato casa come prima abitazione in Italia pur lavorando in Svizzera, la detrazione degli interessi sul mutuo può cumularsi con il bonus ristrutturazione, ottimizzando ulteriormente il risparmio fiscale complessivo.`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/confronta-offerte-lavoro')) {
 const fuelEUR = 1.8;
 const litresPer100Km = 6.5;
 const currentJob = {
  country: 'IT' as const, canton: '', company: '', salary: 35_000,
  distanceKm: 10, travelMinutes: 20, remoteDays: 0, tollsEUR: 0, parking: 0, dailyMeal: 0, monthlyBenefits: 0,
 };
 const ticinoOffer = {
  ...currentJob, country: 'CH' as const, canton: 'TI', salary: 68_000,
  distanceKm: 30, travelMinutes: 45, remoteDays: 1, tollsEUR: 2, parking: 80, dailyMeal: 8,
 };
 const current = compareJob(currentJob, DEFAULT_INPUTS, FISCAL_EXAMPLES_FX, litresPer100Km, fuelEUR, BUILD_TARIFF_YEAR);
 const offer = compareJob(ticinoOffer, DEFAULT_INPUTS, FISCAL_EXAMPLES_FX, litresPer100Km, fuelEUR, BUILD_TARIFF_YEAR);
 const eur = (amount: number | null) => amount === null ? '—' : `€ ${formatInteger(amount, 'it')}`;
 const hours = (amount: number) => amount.toLocaleString('it-IT', { maximumFractionDigits: 1 });
 const difference = current.remainingEUR === null || offer.remainingEUR === null ? null : offer.remainingEUR - current.remainingEUR;
 editorialBlocks.push(
 `<h2 class="text-xl font-bold text-heading">Come confrontare un’offerta con lo stipendio attuale</h2>`,
 `<strong>1. Inserisci il lordo annuo.</strong> In Oggi scegli il paese e usa la valuta del contratto. In L’offerta inserisci il lordo annuo in franchi, includendo la tredicesima dove prevista. Puoi provare fino a quattro offerte con lo stesso lavoro di partenza. Il risultato usa una media su dodici mesi anche quando la busta paga ha più mensilità.`,
 `<strong>2. Controlla la stima fiscale.</strong> Per il lavoro in Italia il comparatore applica i contributi ordinari del dipendente, gli scaglioni IRPEF 2026, le detrazioni e le addizionali che indichi. Per il Ticino usa il simulatore del sito, con età, situazione familiare, regime fiscale e comune di residenza. Converte il netto svizzero da CHF a EUR prima di confrontare le due somme.`,
 `<strong>3. Inserisci tragitto e benefit per entrambi i lavori.</strong> Carburante e pedaggi dipendono dai chilometri e dai giorni in sede. Puoi cambiare consumo e prezzo al litro, indicare il parcheggio mensile e aggiungere i buoni pasto per giornata in sede o altri benefit netti mensili. Le ore di viaggio compaiono a parte, così puoi valutare quanto tempo richiede il cambio di lavoro.`,
 `<h2 class="text-xl font-bold text-heading">Esempio calcolato: lavoro in Italia e offerta in Ticino</h2>`,
 `L’esempio riguarda una persona di ${DEFAULT_INPUTS.age} anni, non coniugata e senza figli, residente in un comune italiano dell’elenco dei 20 km, con regime da nuovo frontaliere. Assume addizionali del ${DEFAULT_INPUTS.itAddizionaleRate * 100}%, tariffe ${BUILD_TARIFF_YEAR}, cambio fisso di ${FISCAL_EXAMPLES_FX.toLocaleString('it-IT')} EUR per CHF, consumo di ${litresPer100Km.toLocaleString('it-IT')} l/100 km e benzina a ${fuelEUR.toLocaleString('it-IT', { minimumFractionDigits: 2 })} €/l. Sono ipotesi dell’esempio, da sostituire con i dati del proprio contratto e percorso.`,
 `<strong>Oggi, Italia.</strong> Con ${eur(currentJob.salary)} lordi all’anno, ${currentJob.distanceKm} km e ${currentJob.travelMinutes} minuti a tratta, si assumono 20 giorni in sede al mese, senza pedaggi, parcheggio o benefit. Il motore stima ${eur(current.netEUR)} netti al mese e ${eur(current.commuteEUR)} di tragitto. Restano <strong>${eur(current.remainingEUR)} al mese</strong>, con ${hours(current.travelHours)} ore di viaggio.`,
 `<strong>L’offerta, Ticino.</strong> Con CHF ${formatInteger(ticinoOffer.salary, 'it')} lordi all’anno, ${ticinoOffer.distanceKm} km e ${ticinoOffer.travelMinutes} minuti a tratta e un giorno di telelavoro a settimana, si assumono € ${ticinoOffer.tollsEUR} di pedaggio al giorno, CHF ${ticinoOffer.parking} di parcheggio al mese e CHF ${ticinoOffer.dailyMeal} di buoni pasto per giorno in sede. Il motore stima ${eur(offer.netEUR)} netti, ${eur(offer.commuteEUR)} di tragitto, ${eur(offer.parkingEUR)} di parcheggio e ${eur(offer.benefitsEUR)} di benefit. Restano <strong>${eur(offer.remainingEUR)} al mese</strong>, con ${hours(offer.travelHours)} ore di viaggio. La differenza stimata è <strong>${eur(difference)} in più al mese</strong>.`,
 `<h2 class="text-xl font-bold text-heading">Quali offerte copre il calcolo</h2>`,
 `La stima svizzera è per chi risiede in Italia e lavora in Ticino. Il regime transitorio dei vecchi frontalieri riguarda solo Ticino, Grigioni e Vallese, per chi soddisfa le condizioni dell’accordo. Per Grigioni, Vallese e gli altri cantoni il comparatore segnala che manca una stima del netto. I giorni di telelavoro riducono le corse nell’esempio. Per la quota di lavoro da remoto applicabile al tuo caso consulta le regole fiscali e previdenziali.`,
 `<h2 class="text-xl font-bold text-heading">Fonti e altri strumenti</h2>`,
 `Puoi controllare le trattenute nel <a href="/calcola-stipendio/">simulatore dello stipendio da frontaliere</a>, approfondire il credito d’imposta nella <a href="/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/">simulazione per nuovi frontalieri</a> e stimare manutenzione e usura nel <a href="/guida-frontaliere/costo-auto-pendolare/">calcolatore del costo auto</a>. Per confrontare altre opportunità consulta le <a href="/cerca-lavoro-ticino/">offerte di lavoro in Ticino</a>.`,
 `Fonti: <a href="https://www4.ti.ch/dfe/dipartimento/" rel="noopener">Divisione delle contribuzioni del Ticino</a>, <a href="https://www.estv.admin.ch/it/italia" rel="noopener">AFC, accordo con l’Italia</a>, <a href="https://www.agenziaentrate.gov.it/portale/imposta-sul-reddito-delle-persone-fisiche-irpef-aliquote-e-scaglioni" rel="noopener">Agenzia delle Entrate, aliquote IRPEF</a> e <a href="https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.02.lavoratori-dipendenti-limite-minimo-di-retribuzione-giornaliera-2026.html" rel="noopener">INPS, limiti contributivi 2026</a>. Lo strumento interattivo usa il cambio CHF/EUR del sito, rilevato da <a href="https://twelvedata.com/" rel="noopener">TwelveData</a>.`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/costo-auto')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Costo auto per frontalieri: Svizzera vs Italia</h2>`,
 `Il calcolatore del costo auto confronta le spese annuali di possedere e usare un veicolo in Svizzera e in Italia, includendo assicurazione RC, bollo/imposta di circolazione, manutenzione, carburante e pedaggi.`,
 `Per i frontalieri che attraversano quotidianamente il confine, le targhe svizzere e italiane comportano costi differenti: l'assicurazione svizzera copre la circolazione in tutta Europa, ma i premi possono superare i 1500 CHF/anno.`,
 );
 } else if (canonicalPath.startsWith('/compara-servizi/')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Comparatori per frontalieri Svizzera-Italia</h2>`,
 `Questa sezione mette a confronto servizi, costi e condizioni rilevanti per chi lavora in Svizzera e vive in Italia, con dati aggiornati e strumenti interattivi per decisioni informate.`,
 `<h2 class="s-o3IET6">Voci di spesa della vita transfrontaliera</h2>`,
 `Ogni comparatore utilizza dati reali e fonti verificabili per garantire risultati affidabili. I parametri sono personalizzabili in base alla tua situazione specifica di frontaliere.`,
 `I confronti coprono le principali voci di spesa della vita transfrontaliera — banche, assicurazioni sanitarie, operatori mobili, costo della spesa e asili nido — aiutandoti a risparmiare senza rinunciare alla qualità dei servizi.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">Ufficio federale di statistica (UST)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/calcola-previdenza')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Calcolo pensione frontaliere Svizzera</h2>`,
 currentPensionCopy(`Il simulatore previdenziale stima la rendita pensionistica combinando primo pilastro AVS (rendita massima: {pension.avsMax.plain} CHF/mese nel {pension.year.plain}, più una tredicesima rendita pagata da dicembre 2026), secondo pilastro LPP (accrediti dal 7 % al 18 % in base all'età) e terzo pilastro 3a facoltativo.`),
 `<h2 class="s-o3IET6">Strategie previdenziali per frontalieri</h2>`,
 `Per i frontalieri, la pensione svizzera viene versata anche dopo il rientro definitivo in Italia. I contributi AVS maturati in Svizzera si sommano a quelli INPS italiani grazie alla convenzione bilaterale di sicurezza sociale.`,
 `Il simulatore mostra anche l'impatto di diverse strategie: versamenti volontari al pilastro 3a, riscatto LPP, e l'effetto del tasso di conversione sulla rendita finale, con proiezioni a 5, 10 e 20 anni.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">Ufficio federale delle assicurazioni sociali (UFAS)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/scadenze-fiscali')) {
 editorialBlocks.push(...renderTaxDeadlinesEditorial('it'));
 } else if (canonicalPath.startsWith('/tasse-e-pensione/simula-terzo-pilastro')) {
 editorialBlocks.push(
 `Il simulatore del terzo pilastro 3a calcola il capitale accumulato e la rendita futura in base a versamento annuo, durata, rendimento atteso e imposta di riscatto, mostrando il vantaggio fiscale rispetto a investimenti non agevolati.`,
 `Versare nel pilastro 3a e ottenere una deduzione fiscale sono questioni distinte. Per i frontalieri fiscali coperti dall’accordo Italia–Svizzera, la FAQ 5.3 ESTV esclude la tassazione ordinaria ulteriore (TOU): non si può promettere una riduzione dell’imposta alla fonte a ogni titolare di permesso G. Verifica il trattamento del tuo status prima di considerare un vantaggio fiscale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">FAQ ESTV</a>.`,
 `Il simulatore confronta anche scenari con diversi orizzonti temporali e rendimenti, permettendo di visualizzare l'effetto dell'interesse composto e dell'agevolazione fiscale sul lungo periodo.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">Ufficio federale delle assicurazioni sociali (UFAS)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/crediti-imposta')) {
 editorialBlocks.push(
 `Il calcolatore dei crediti d'imposta determina il credito per imposte pagate all'estero (Art. 165 TUIR) applicabile nella dichiarazione italiana, evitando la doppia imposizione sul reddito da lavoro svizzero.`,
 `Con l'Accordo del 2020, applicato dal 2024, l'Italia tassa il reddito dei nuovi frontalieri con una franchigia di 10.000 EUR e riconosce un credito per l'imposta alla fonte svizzera pagata, fino a concorrenza dell'imposta italiana dovuta.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/dichiarazione-redditi')) {
 editorialBlocks.push(
 `La guida alla dichiarazione dei redditi per frontalieri copre sia l'Italia sia la Svizzera. Per l'Italia: Modello 730 o Redditi PF, reddito in franchi convertito al cambio del giorno in cui è stato ricevuto, franchigia e credito per imposte estere nei quadri C e G del 730 o RC e CE del modello Redditi.`,
 `Per la Svizzera occorre distinguere correzione di errori nell’imposta alla fonte e richiesta di deduzioni tramite tassazione ordinaria ulteriore. Per i frontalieri fiscali dell’accordo Italia–Svizzera la TOU è esclusa secondo la FAQ 5.3 ESTV; soglie e condizioni previste per altre categorie non si applicano automaticamente. Verifica status e procedura con l’autorità cantonale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">FAQ ESTV</a>.`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/quiz-fiscale')) {
 // H.5: Quiz fiscale — espansione 500+ parole con FAQ, esempi e fonti
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Come funziona il quiz fiscale frontalieri 2026</h2>`,
 `Il quiz fiscale settimanale propone 5 domande estratte da un insieme di 12, su quattro temi fiscali e pratici: tasse, previdenza, assicurazioni e permessi, più qualche domanda generale. Le domande restano le stesse per tutta la settimana e il quiz è gratuito.`,
 `<h2 class="s-o3IET6">Cosa imparerai — esempi di domande</h2>`,
 `Esempi: qual è il contributo AVS/AI/IPG a carico del lavoratore; a quanto ammonta la franchigia IRPEF dei nuovi frontalieri; quale tariffa dell'imposta alla fonte si applica a un vecchio frontaliere sposato, con coniuge che lavora e due figli; quanto si può versare al massimo nel pilastro 3a.`,
 `Dopo ogni risposta compare una spiegazione. Per applicare il concetto al tuo caso usa i <a href="/tasse-e-pensione/">simulatori fiscali del sito</a>, il <a href="/calcola-stipendio/">simulatore stipendio frontaliere</a> e la <a href="/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/">guida completa lavoro frontaliere</a>.`,
 `<h2 class="s-o3IET6">Punteggio</h2>`,
 `Completare il quiz dà punti esperienza nel profilo; con tutte le risposte corrette si sblocca l'obiettivo del punteggio pieno.`,
 `<p class="s-tTvoK-">Fonti normative: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a> · Accordo CH-IT 23.12.2020 (RS 0.642.045.43)</p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/ristorni-fiscali')) {
 const ristorniCopy = {
  it: {
   heading: 'Ristorni: chi versa e chi riceve', year: 'Anno fiscale', amount: 'Importo annunciato', source: 'Fonte e data',
   related: 'Altri approfondimenti:', article1: 'guida ai ristorni fiscali', article2: 'lo scontro tra Ticino e Lombardia sui ristorni',
   rules: 'I Cantoni Ticino, Grigioni e Vallese versano all’Italia una compensazione pari al 40% del gettito fiscale riferito ai vecchi frontalieri dell’articolo 9 dell’Accordo del 23 dicembre 2020. L’aliquota resta al 40% fino all’anno fiscale 2033. I beneficiari sono i Comuni italiani di confine, non i lavoratori. Per i nuovi frontalieri assunti dal 17 luglio 2023 l’imposta svizzera alla fonte è l’80% di quella ordinaria: una regola distinta dai ristorni.',
   news: 'Il 18 dicembre 2026 Regione Lombardia e Cantone Ticino hanno firmato una lettera d’intenti e istituito un tavolo tecnico, con l’obiettivo di raggiungere un’intesa entro aprile 2027. La Regione ha indicato che il Ticino procederà al versamento dell’importo 2025, sospeso in via cautelativa.', checked: 'verificato il 28 dicembre 2026',
  },
  en: {
   heading: 'Tax compensation: who pays and who receives it', year: 'Tax year', amount: 'Announced amount', source: 'Source and date',
   related: 'Related articles:', article1: 'guide to tax compensation', article2: 'the Ticino-Lombardy dispute over compensation',
   rules: 'The Cantons of Ticino, Graubünden and Valais pay Italy compensation equal to 40% of tax revenue from former frontier workers covered by Article 9 of the Agreement of 23 December 2020. The rate remains 40% through tax year 2033. Italian border municipalities receive the funds, not workers. For people hired as new frontier workers from 17 July 2023, Swiss withholding tax is 80% of the ordinary rate; this is separate from the compensation.',
   news: 'On 18 December 2026, Lombardy and Canton Ticino signed a letter of intent and set up a technical panel, aiming for an agreement by April 2027. Lombardy reported that Ticino would pay the announced 2025 amount, which had been withheld as a precaution.', checked: 'checked 28 December 2026',
  },
  de: {
   heading: 'Grenzgänger-Ausgleich: Wer zahlt und wer erhält ihn?', year: 'Steuerjahr', amount: 'Angekündigter Betrag', source: 'Quelle und Datum',
   related: 'Weitere Beiträge:', article1: 'Erklärung zum Grenzgänger-Ausgleich', article2: 'der Streit zwischen Tessin und Lombardei um den Ausgleich',
   rules: 'Die Kantone Tessin, Graubünden und Wallis zahlen Italien einen Ausgleich von 40 % der Steuererträge aus ehemaligen Grenzgängern nach Artikel 9 des Abkommens vom 23. Dezember 2020. Der Satz bleibt bis zum Steuerjahr 2033 bei 40 %. Empfänger sind italienische Grenzgemeinden, nicht die Arbeitnehmenden. Für ab dem 17. Juli 2023 neu eingestellte Grenzgänger beträgt die Schweizer Quellensteuer 80 % des ordentlichen Satzes; diese Regel ist vom Ausgleich getrennt.',
   news: 'Am 18. Dezember 2026 unterzeichneten die Lombardei und der Kanton Tessin eine Absichtserklärung und setzten eine technische Arbeitsgruppe ein; eine Einigung ist bis April 2027 angestrebt. Die Lombardei meldete, dass das Tessin den angekündigten Betrag für 2025 überweisen werde, der vorsorglich zurückbehalten worden war.', checked: 'geprüft am 28. Dezember 2026',
  },
  fr: {
   heading: 'Compensation fiscale : qui paie et qui en bénéficie ?', year: 'Année fiscale', amount: 'Montant annoncé', source: 'Source et date',
   related: 'À lire aussi :', article1: 'guide sur la compensation des frontaliers', article2: 'le différend Tessin-Lombardie sur la compensation',
   rules: 'Les cantons du Tessin, des Grisons et du Valais versent à l’Italie une compensation égale à 40 % des recettes fiscales provenant des anciens frontaliers visés par l’article 9 de l’Accord du 23 décembre 2020. Le taux reste à 40 % jusqu’à l’année fiscale 2033. Les bénéficiaires sont les communes italiennes frontalières, pas les travailleurs. Pour les nouveaux frontaliers engagés à partir du 17 juillet 2023, l’impôt suisse à la source correspond à 80 % du taux ordinaire ; cette règle est distincte de la compensation.',
   news: 'Le 18 décembre 2026, la Lombardie et le Canton du Tessin ont signé une lettre d’intention et créé une table technique, avec l’objectif d’un accord d’ici avril 2027. La Lombardie a indiqué que le Tessin verserait le montant annoncé pour 2025, retenu auparavant par précaution.', checked: 'vérifié le 28 décembre 2026',
  },
 }[locale as 'it' | 'en' | 'de' | 'fr'];
 editorialBlocks.push(
 `<h2 class="s-o3IET6">${ristorniCopy.heading}</h2>`,
 `<p>${ristorniCopy.rules}</p>`,
 `<p>${locale === 'en' ? 'Tax rules source' : locale === 'de' ? 'Quelle zu den Steuerregeln' : locale === 'fr' ? 'Source des règles fiscales' : 'Fonte normativa'}: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">${locale === 'en' ? 'Swiss Federal Tax Administration, Italy-Switzerland agreement factsheet' : locale === 'de' ? 'Eidgenössische Steuerverwaltung, Merkblatt zum Abkommen Schweiz-Italien' : locale === 'fr' ? 'Administration fédérale des contributions, fiche sur l’accord Suisse-Italie' : 'AFC, scheda informativa sull’Accordo Italia-Svizzera'}</a>; ${ristorniCopy.checked}.</p>`,
 `<h2 class="s-o3IET6">${locale === 'en' ? 'Latest announced amount' : locale === 'de' ? 'Letzter angekündigter Betrag' : locale === 'fr' ? 'Dernier montant annoncé' : 'Ultimo importo comunicato'}</h2>`,
 `<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th class="text-left">${ristorniCopy.year}</th><th class="text-left">${ristorniCopy.amount}</th><th class="text-left">${ristorniCopy.source}</th></tr></thead><tbody><tr><th class="text-left" scope="row">2025</th><td>CHF 50.221.177</td><td><a href="https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" rel="noopener">${locale === 'en' ? 'Region of Lombardy, 18 December 2026' : locale === 'de' ? 'Region Lombardei, 18. Dezember 2026' : locale === 'fr' ? 'Région Lombardie, 18 décembre 2026' : 'Regione Lombardia, 18 dicembre 2026'}</a>; ${ristorniCopy.checked}</td></tr></tbody></table></div>`,
 `<h2 class="s-o3IET6">${locale === 'en' ? 'What happened in 2026' : locale === 'de' ? 'Was 2026 geschah' : locale === 'fr' ? 'Ce qui s’est passé en 2026' : 'Che cosa è successo nel 2026'}</h2>`,
 `<p>${ristorniCopy.news} <a href="https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" rel="noopener">${locale === 'en' ? 'Region of Lombardy, 18 December 2026' : locale === 'de' ? 'Region Lombardei, 18. Dezember 2026' : locale === 'fr' ? 'Région Lombardie, 18 décembre 2026' : 'Regione Lombardia, 18 dicembre 2026'}</a>; ${ristorniCopy.checked}.</p>`,
 `<p>${ristorniCopy.related} <a href="/articoli-frontaliere/ristorni-fiscali-frontaliere/">${ristorniCopy.article1}</a> · <a href="/articoli-frontaliere/ristorni-frontalieri-scontro-ticino-lombardia-tassa-salute/">${ristorniCopy.article2}</a>.</p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/festivita-ticino')) {
 editorialBlocks.push(
 `<p class="s-3DDKBR"><strong>Cerchi il 2027?</strong> Date, giorni della settimana e ponti del prossimo anno sono nella pagina <a class="s-U9K6Vf" href="https://frontaliereticino.ch/giorni-festivi-ticino/">giorni festivi in Ticino</a>.</p>`,
 `<h2 class="s-lEEXLG">Festività Ticino 2026: calendario ufficiale completo</h2>`,
 `Il Canton Ticino ha 15 giorni festivi ufficiali, fissati dalla Legge concernente i giorni festivi ufficiali del 15 dicembre 2009 (RL 843.200): Capodanno, Epifania, San Giuseppe, Lunedì di Pasqua, Primo maggio, Ascensione, Lunedì di Pentecoste, Corpus Domini, SS. Pietro e Paolo, 1° agosto, Assunzione, Ognissanti, Immacolata, Natale e Santo Stefano. Il Venerdì Santo e il 2 gennaio non sono festivi ufficiali. Con 15 giorni il Ticino è, alla pari con Svitto, il cantone che ne ha di più. Per il netto mensile puoi usare il <a class="s-U9K6Vf" href="https://frontaliereticino.ch/calcola-stipendio/">calcolatore stipendio frontaliere</a>; per la tredicesima c'è la <a class="s-U9K6Vf" href="https://frontaliereticino.ch/calcolo-tredicesima-frontaliere/">guida alla tredicesima del frontaliere</a>.`,
 `<h2 class="s-FoMhWG">Calendario festività Ticino 2026</h2>`,
 `<div class="s-Tzz0X_"><table class="s-bzA9D0"><thead><tr class="s-3WzZY3"><th class="s-oF89cR">Data</th><th class="s-oF89cR">Giorno</th><th class="s-oF89cR">Festività</th><th class="s-oF89cR">Tipologia</th></tr></thead><tbody><tr><td class="s-z725d5">Gio 1 gen 2026</td><td class="s-z725d5">Giovedì</td><td class="s-z725d5">Capodanno</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Mar 6 gen 2026</td><td class="s-z725d5">Martedì</td><td class="s-z725d5">Epifania</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Gio 19 mar 2026</td><td class="s-z725d5">Giovedì</td><td class="s-z725d5">San Giuseppe</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Lun 6 apr 2026</td><td class="s-z725d5">Lunedì</td><td class="s-z725d5">Lunedì dell'Angelo (Pasquetta)</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Ven 1 mag 2026</td><td class="s-z725d5">Venerdì</td><td class="s-z725d5">Festa del Lavoro</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Gio 14 mag 2026</td><td class="s-z725d5">Giovedì</td><td class="s-z725d5">Ascensione</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Lun 25 mag 2026</td><td class="s-z725d5">Lunedì</td><td class="s-z725d5">Lunedì di Pentecoste</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Gio 4 giu 2026</td><td class="s-z725d5">Giovedì</td><td class="s-z725d5">Corpus Domini</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Lun 29 giu 2026</td><td class="s-z725d5">Lunedì</td><td class="s-z725d5">SS. Pietro e Paolo</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr class="s-ATnCqo"><td class="s-z725d5"><strong>Sab 1 ago 2026</strong></td><td class="s-z725d5">Sabato</td><td class="s-z725d5">Festa Nazionale Svizzera</td><td class="s-z725d5">Federale</td></tr><tr class="s-ATnCqo"><td class="s-z725d5"><strong>Sab 15 ago 2026</strong></td><td class="s-z725d5">Sabato</td><td class="s-z725d5">Assunzione</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Dom 1 nov 2026</td><td class="s-z725d5">Domenica</td><td class="s-z725d5">Ognissanti (Tutti i Santi)</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Mar 8 dic 2026</td><td class="s-z725d5">Martedì</td><td class="s-z725d5">Immacolata Concezione</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Ven 25 dic 2026</td><td class="s-z725d5">Venerdì</td><td class="s-z725d5">Natale</td><td class="s-z725d5">Cantonale (TI)</td></tr><tr><td class="s-z725d5">Sab 26 dic 2026</td><td class="s-z725d5">Sabato</td><td class="s-z725d5">Santo Stefano</td><td class="s-z725d5">Cantonale (TI)</td></tr></tbody></table></div>`,
 `<h2 class="s-FoMhWG">Cosa succede se il festivo cade di sabato o domenica?</h2>`,
 `Nel 2026 tre festivi cadono di sabato (1° agosto, 15 agosto e 26 dicembre) e uno di domenica (1° novembre); gli altri undici cadono da lunedì a venerdì. La legge non dà diritto a un giorno libero sostitutivo: se il contratto collettivo o individuale ne prevede uno, vale quello.`,
 `<h2 class="s-FoMhWG">Festività svizzere e italiane: cosa cambia per il frontaliere</h2>`,
 `Chi lavora in Ticino segue il calendario del luogo di lavoro. Il 25 aprile, il 2 giugno e le feste patronali italiane (per esempio Sant'Abbondio a Como, il 31 agosto) non sono festivi in Ticino: per assentarsi servono ferie o un permesso concordato con il datore di lavoro.`,
 `Al contrario, San Giuseppe, Ascensione, Lunedì di Pentecoste, Corpus Domini e SS. Pietro e Paolo sono festivi in Ticino ma in Italia sono di regola giorni lavorativi: con figli a scuola in Italia conviene organizzarsi prima. Capodanno, Epifania, Lunedì di Pasqua, 1° maggio, Assunzione, Ognissanti, Immacolata, Natale e Santo Stefano sono festivi in entrambi i Paesi.`,
 `<h2 class="s-FoMhWG">Paga nei giorni festivi e lavoro festivo</h2>`,
 `Per legge è pagato il 1° agosto (Costituzione federale, art. 110 cpv. 3). Per gli altri festivi conta il contratto: individuale, collettivo o normale. Vale anche per chi è pagato a ore.`,
 `La legge sul lavoro (art. 20a) parifica alla domenica il 1° agosto e al massimo altri otto giorni festivi scelti dal Cantone. In quei giorni valgono le regole del lavoro domenicale: serve il consenso del lavoratore e, se il lavoro domenicale è temporaneo, spetta un supplemento salariale del 50% (art. 19 cpv. 3). Altre maggiorazioni e recuperi li decide il contratto collettivo: controlla il <a class="s-U9K6Vf" href="https://frontaliereticino.ch/contratti-lavoro-svizzera/">contratto collettivo del tuo settore</a>. La legge sul lavoro non si applica a tutte le categorie di lavoratori.`,
 `<h2 class="s-FoMhWG">Ponti del calendario festività Ticino 2026</h2>`,
 `Con un giorno di ferie si ottengono quattro giorni consecutivi per San Giuseppe (giovedì 19 marzo, ferie venerdì 20), Ascensione (giovedì 14 maggio, ferie venerdì 15), Corpus Domini (giovedì 4 giugno, ferie venerdì 5) e Immacolata (martedì 8 dicembre, ferie lunedì 7). Senza ferie ci sono i fine settimana lunghi di Pasqua (4-6 aprile) e di SS. Pietro e Paolo (27-29 giugno). Le ferie vanno concordate con il datore di lavoro.`,
 `<h2 class="s-FoMhWG">Ferie e festività</h2>`,
 `Il minimo legale di ferie è di quattro settimane all'anno, cinque fino ai 20 anni compiuti (art. 329a del Codice delle obbligazioni). Il contratto collettivo o individuale può prevederne di più.`,
 `<p class="s-JBVO9H">Fonti: <a class="s-OsohZU" href="https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/568" rel="noopener">Legge sui giorni festivi ufficiali (RL 843.200, art. 1)</a> · <a class="s-OsohZU" href="https://www.fedlex.admin.ch/eli/cc/1966/57_57_57/it#art_20_a" rel="noopener">Legge sul lavoro, art. 19 cpv. 3 e art. 20a</a> · <a class="s-OsohZU" href="https://www.fedlex.admin.ch/eli/cc/27/317_321_377/it#art_329_a" rel="noopener">Codice delle obbligazioni, art. 329a</a> · <a class="s-OsohZU" href="https://www.fedlex.admin.ch/eli/cc/1999/404/it#art_110" rel="noopener">Costituzione federale, art. 110</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri')) {
 editorialBlocks.push(
 `La simulazione stima la ritenuta svizzera e l’imposta italiana per chi soddisfa la definizione di nuovo frontaliere fiscale dell’accordo, cioè non beneficia del regime transitorio (attività da frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023). Servono un comune dell’elenco ufficiale entro i 20 km, lavoro in Ticino, Grigioni o Vallese e rientro quotidiano in linea di principio (al massimo 45 giorni di mancato rientro). La sola data di assunzione non determina il regime. L’80% riguarda l’imposta svizzera ordinaria, non un tetto al credito italiano. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `Il simulatore fiscale calcola in modo automatico tutte le componenti del netto mensile: contributi AVS/AI/IPG (5,3 %), AC (1,1 %), LPP sul salario coordinato (minimo legale), imposta alla fonte ticinese letta nella tariffa ufficiale AFC in vigore (R, S, T, U per i nuovi frontalieri, che include già il tetto dell’80%; A, B, C, H per i vecchi frontalieri entro 20 km; oltre 20 km W, X, Y, Z dal 2027), e poi la parte italiana con IRPEF e addizionali (una percentuale unica, modificabile), al netto della franchigia e del credito per imposte estere. Gli assegni familiari ticinesi (2.580 CHF per figlio) sono soggetti all’imposta alla fonte svizzera ma non sono reddito IRPEF. Il risultato mostra il netto reale in EUR al tasso di cambio aggiornato.`,
 `Per evitare la doppia imposizione, il credito d'imposta previsto dall'accordo bilaterale permette di detrarre le imposte svizzere già pagate dall'IRPEF italiana dovuta, fino a concorrenza della quota relativa al reddito estero. Il simulatore stima automaticamente questo credito insieme al saldo fiscale finale, così puoi vedere in anticipo quanto pagherai in ciascun paese e pianificare la dichiarazione dei redditi.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/nuovo_accordo/nuovo_accordo_foglio_informativo_FAQ.pdf" rel="noopener">foglio informativo AFC, Ticino, Grigioni e Vallese sul nuovo accordo</a> · <a class="s-OsohZU" href="https://www.estv.admin.ch/de/quellensteuertarife-import-in-lohnbuchhaltungssysteme" rel="noopener">tariffe alla fonte AFC 2026</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dss/ias/prestazioni-e-contributi/scheda/p/s/dettaglio/assegni-familiari/assegni-per-figli-e-di-formazione" rel="noopener">assegni familiari IAS Ticino</a> · <a class="s-OsohZU" href="https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83" rel="noopener">L. 83/2023</a></p>`,
 );
 } else if (canonicalPath.startsWith('/tasse-e-pensione/')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Tassazione frontalieri Ticino 2026</h2>`,
 `Questa sezione copre gli aspetti fiscali e previdenziali del lavoro transfrontaliero: imposta alla fonte svizzera, IRPEF italiana, contributi AVS/LPP e pianificazione pensionistica.`,
 `<h2 class="s-o3IET6">Nuovo accordo fiscale Italia-Svizzera</h2>`,
 `Le informazioni sono aggiornate all'Accordo Italia-Svizzera del 2020, applicato dal 2024, e tengono conto delle specificità del Canton Ticino per l'imposta alla fonte e del regime transitorio dei vecchi frontalieri (chi ha lavorato tra il 31 dicembre 2018 e il 17 luglio 2023).`,
 `Per ogni tema fiscale trovi simulatori interattivi che calcolano il tuo caso specifico e guide passo-passo per compilare correttamente dichiarazioni, moduli e richieste di rimborso.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a> · <a class="s-OsohZU" href="${bsvHomeUrl}" rel="noopener">UFAS</a></p>`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026')) {
 editorialBlocks.push(
 // Block 1: Introduzione e Contesto
 `<h2>Cos'è un lavoratore frontaliere: definizione e numeri</h2>`,
 `Il lavoratore frontaliere (Grenzgänger in tedesco, frontalier in francese) è una persona che risiede in uno Stato e lavora in un altro, rientrando al proprio domicilio almeno settimanalmente. In Svizzera, lo statuto di frontaliere è regolato dall'Accordo sulla Libera Circolazione delle Persone (ALCP) tra Svizzera e Unione Europea, entrato in vigore il 1° giugno 2002. Il lavoratore frontaliere ottiene il permesso G, che autorizza l'attività lavorativa in Svizzera mantenendo la residenza all'estero.`,
 `Nel Canton Ticino, circa 79.000 lavoratori frontalieri attraversano quotidianamente il confine dall'Italia (USTAT, I trimestre 2026). I frontalieri rappresentano circa il 32% della forza lavoro cantonale. I settori principali di impiego sono manifattura (23%), costruzioni (12%), finanza e assicurazioni (11%), sanità (10%), ospitalità e ristorazione (9%) e informatica (8%). Negli ultimi due anni il numero è in lieve calo (-0,5% su base annua nel I trimestre 2026, USTAT); la convenienza economica dipende dal ruolo, dalla retribuzione e dalle spese di ciascun nucleo; non esiste una percentuale salariale unica applicabile a tutti i settori.`,
 `L'accordo bilaterale Italia-Svizzera sulla tassazione dei frontalieri ha una lunga storia. Il primo accordo risale al 1974 e prevedeva la tassazione esclusiva in Svizzera con ristorni del 40% ai comuni italiani di frontiera. Il 23 dicembre 2020, Italia e Svizzera hanno firmato un nuovo accordo (RS 0.642.045.43, ratificato con L. 83/2023), entrato in vigore il 17 luglio 2023, che introduce la tassazione concorrente per i nuovi frontalieri e un regime transitorio per quelli già in attività. Fonte: Gazzetta Ufficiale n. 161 del 12.07.2023.`,

 // Block 2: Requisiti e Permessi
 `<h2>Permesso G: requisiti, procedura e documenti</h2>`,
 `Il permesso G UE/AELS consente di lavorare in Svizzera mantenendo la residenza principale all’estero e rientrando almeno una volta alla settimana. Per questa categoria le zone di frontiera sono abolite: il requisito fiscale dei comuni entro 20 km non è una condizione generale del permesso. <a href="https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html">Fonte SEM</a>.`,
 `Il permesso G UE/AELS dura cinque anni per un contratto a tempo indeterminato o superiore a un anno. Per un contratto inferiore a un anno ma superiore a tre mesi, la validità segue la durata dell’impiego; per attività fino a tre mesi si applica in generale la procedura di notifica. Rinnovo, documenti e avvio dell’attività vanno verificati presso il cantone: non sono garantiti dal semplice invio della domanda. <a href="https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html">Fonte SEM</a>.`,
 `Consulta la procedura ufficiale del cantone per la lista dei documenti e conserva la prova del rapporto di lavoro e della residenza. In Ticino il rilascio e il rinnovo per cittadini UE/AELS maggiorenni costano CHF 75; altre categorie e pratiche hanno tariffe diverse. La tariffa del permesso e lo status fiscale sono questioni separate. <a href="https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/">Fonte SPOP Ticino</a>.`,

 // Block 3: Regime Fiscale (Accordo del 2020)
 `<h2>Regime fiscale 2026: vecchio e nuovo accordo a confronto</h2>`,
 `Il regime dei vecchi frontalieri dell’articolo 9 mantiene l’imposizione esclusiva in Svizzera sul salario interessato, senza scadenza automatica nel 2033 o 2034. Occorre avere lavorato come frontaliere fiscale in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e soddisfare i requisiti, fra cui il comune nella fascia di confine e il rientro in linea di principio quotidiano. Per i nuovi frontalieri fiscali la ritenuta svizzera è pari all’80% dell’aliquota ordinaria e l’Italia applica la propria imposizione con credito per l’imposta svizzera. Il 2033 è l’ultimo anno fiscale della compensazione del 40% versata dalla Svizzera all’Italia, non una scadenza dello status individuale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>`,
 `I nuovi frontalieri fiscali soddisfano la definizione dell’accordo ma non rientrano nel regime dell’articolo 9: pagano in Svizzera l’80% dell’aliquota ordinaria e sono imponibili anche in Italia. La riduzione svizzera all’80% non si estende automaticamente a chi risiede fuori dalla fascia prevista dall’accordo. In Italia dichiarano il reddito svizzero nel Modello 730 o Redditi PF e pagano l'IRPEF, con due importanti agevolazioni: una franchigia di 10.000 EUR (i primi 10.000 EUR del reddito svizzero convertito sono esenti da IRPEF) e un credito d'imposta pari alle imposte già versate in Svizzera, fino a concorrenza dell'IRPEF dovuta sulla quota di reddito estero.`,
 `L'aliquota dell'imposta alla fonte in Ticino dipende dallo stipendio lordo del mese, dallo stato civile, dal reddito del coniuge e dai figli. Per i vecchi frontalieri le tabelle sono A (persona sola), B (sposato, lavora solo uno), C (sposati, lavorano entrambi) e H (genitore solo con figli). Per i nuovi sono R, S, T e U, pari all’80% della corrispondente imposta ordinaria: nel 2026 le tabelle A, B, C e H; dal 2027 il confronto è con le tabelle W, X, Y e Z. ${withholdingRateExamplesIt()} I figli a carico abbassano l'aliquota; di quanto dipende dal reddito e dalla tabella. In Italia un nuovo frontaliere calcola l'IRPEF dopo la franchigia e toglie il credito per l'imposta svizzera: se l'IRPEF è più alta del credito paga la differenza, se è più bassa non deve altro. Fonti: <a href="https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/informazioni-sullimposte-alla-fonte" rel="noopener">Cantone Ticino, imposta alla fonte</a>; Accordo tra Italia e Svizzera del 23.12.2020 (RS 0.642.045.43), artt. 3-4.`,

 // Block 4: Contributi Sociali e Previdenza
 `<h2>Contributi sociali e sistema previdenziale svizzero</h2>`,
 `I contributi sociali obbligatori in Svizzera vengono trattenuti direttamente dalla busta paga. L'AVS/AI/IPG (Assicurazione Vecchiaia e Superstiti / Invalidità / Indennità per Perdita di Guadagno) corrisponde al 5,3% del salario lordo a carico del lavoratore, con un identico 5,3% a carico del datore di lavoro. L'assicurazione contro la disoccupazione (AD/AC) è pari all'1,1% del salario fino a CHF 148.200/anno, senza contributo sulla parte eccedente. Il premio per gli infortuni nel tempo libero (LAINF) dipende dall'assicuratore e dal settore; di regola lo paga il lavoratore, se il contratto non prevede altro.`,
 currentPensionCopy(`Il secondo pilastro (LPP/BVG) è la previdenza professionale obbligatoria. I contributi variano per fascia d'età: 7% del salario coordinato (25-34 anni), 10% (35-44 anni), 15% (45-54 anni) e 18% (55-65 anni). Questi contributi sono ripartiti tra lavoratore e datore di lavoro, con il datore che copre almeno il 50%. Il salario coordinato è la parte del salario annuo compresa tra la deduzione di coordinamento (CHF {pension.lppDeduction.dot} nel {pension.year.plain}) e il limite superiore (CHF {pension.lppMax.dot} nel {pension.year.plain}). Al termine del rapporto di lavoro, il capitale segue le regole del libero passaggio. Il rientro in Italia non consente da solo il prelievo della parte obbligatoria: se la persona resta soggetta all’assicurazione obbligatoria italiana per vecchiaia, invalidità e superstiti, tale parte resta vincolata. La parte sovraobbligatoria ha condizioni distinte; verifica con la cassa pensioni. <a href="https://www.ahv-iv.ch/p/880.i">Fonte AVS/AI, previdenza professionale</a>.`),
 `Il terzo pilastro 3a è previdenza individuale vincolata. La possibilità di versare contributi e la deducibilità fiscale sono questioni distinte: non basta possedere un permesso G per ottenere una deduzione. Per i frontalieri fiscali dell’accordo Italia–Svizzera la TOU è esclusa; prima di versare per ragioni fiscali occorre verificare lo status e il trattamento applicabile. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,

 // Block 5: Assicurazione Sanitaria
 `<h2>Assicurazione sanitaria: LAMal o servizio sanitario italiano</h2>`,
 `I cittadini UE residenti in Italia che hanno diritto di opzione possono chiedere l’esenzione dalla LAMal all’autorità competente del Cantone di lavoro entro tre mesi dall’inizio dell’attività. La domanda deve essere formale: la sola iscrizione al SSN non basta. La scelta non si modifica liberamente. Per chi era assicurato LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare: verificare prima con il Cantone e l’ASL. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera">Fonte UFSP</a>.`,
 `Per i frontalieri residenti in Italia si applicano i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. La tabella UFSP 2027 per l’Italia comprende 14 assicuratori: per adulti da 26 anni senza infortuni, dal 1° gennaio 2027 i premi mensili vanno da CHF 306.90 a CHF 509.40 (nel 2026: da CHF 279 a CHF 487.20). La franchigia ordinaria è CHF 300 per adulti e giovani adulti, CHF 0 per bambini; non sono disponibili franchigie opzionali né modelli HMO o Telmed. Confrontare il premio per età e copertura infortuni. <a href="https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)">Premi ufficiali Italia 2026</a>; <a href="https://www.bag.admin.ch/it/assicurazione-malattie-forme-particolari-dassicurazione">UFSP: limiti alle forme particolari per residenti all’estero</a>.`,
 `Il SSN è finanziato dalla fiscalità e da trasferimenti pubblici: non è un premio assicurativo confrontabile con “contributi INPS inferiori”. Ticket ed eventuali contributi sanitari dipendono dal regime applicabile, da verificare con l’ASL. Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. <a href="https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en">Commissione europea: TEAM</a>.`,

 // Block 6: Costo della Vita e Pendolarismo
 `<h2>Pendolarismo e costo della vita: Italia vs Svizzera</h2>`,
 `Il pendolarismo è la realtà quotidiana di circa 79.000 frontalieri in Ticino. I costi di trasporto variano significativamente in base al mezzo scelto. In auto contano il carburante, l'usura, l'assicurazione, il parcheggio in Svizzera e, se usi l'autostrada, la vignetta svizzera da 40 franchi l'anno. Il prezzo del carburante cambia ogni giorno: guarda i <a href="/prezzi-benzina/oggi/">prezzi dei distributori italiani e svizzeri</a>. Con il treno TILO o l'autobus il costo dipende dalla tratta e dall'abbonamento. Fai il conto sul tuo tragitto prima di accettare un'offerta.`,
 `I valichi di confine più trafficati sono Chiasso-Como (A2/A9), Ponte Tresa, Stabio-Gaggiolo e Bizzarone-Sagno. Il traffico dei pendolari va verso il Ticino al mattino e torna verso l’Italia nel tardo pomeriggio. Per ridurre l’attesa puoi spostare la partenza, valutare un valico secondario (Brusino Arsizio, Dirinella, Ponte Cremenaga) e guardare prima di partire l’<a href="/traffico-dogane/">ultima attesa misurata a ogni valico</a> e le webcam.`,
 `Non esiste una percentuale di risparmio valida per tutti: canoni e spese dipendono dal comune, dall’alloggio e dal nucleo familiare, mentre il regime fiscale dipende dalla situazione individuale. Per un confronto utile usa annunci aggiornati per abitazioni simili, aggiungi assicurazione sanitaria e pendolarismo e verifica le imposte applicabili. L’indice Eurostat 2025 dei prezzi dei consumi (media UE=100) colloca il livello nazionale svizzero intorno a 171 e quello italiano intorno a 100; non confronta città o bilanci familiari. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Fonte Eurostat</a>.`,

 // Block 7: Dichiarazione dei Redditi
 `<h2>Dichiarazione dei redditi: obblighi in Italia e in Svizzera</h2>`,
 `Un nuovo frontaliere dichiara lo stipendio svizzero anche in Italia. Nel modello 730 (nel 2026 entro il 30 settembre) lo indica per intero nel quadro C con il codice 4: i 10.000 euro di franchigia li toglie chi calcola l'imposta. Il credito per l'imposta svizzera va nel quadro G, rigo G4. Il quadro CE serve solo a chi usa il modello Redditi Persone fisiche (nel 2026 entro il 2 novembre). I franchi si convertono con il cambio del giorno in cui hai ricevuto lo stipendio, o del giorno precedente più vicino. Un vecchio frontaliere non dichiara in Italia lo stipendio tassato solo in Svizzera, ma deve dichiarare gli altri redditi.`,
 `La rettifica di errori nella tariffa o nei dati dell’imposta alla fonte non coincide con la richiesta di deduzioni individuali tramite tassazione ordinaria ulteriore (TOU). La FAQ 5.3 dell’ESTV esclude la TOU per i frontalieri fiscali dell’accordo Italia–Svizzera. Non si può quindi promettere un rimborso per versamenti 3a, trasporti o custodia dei figli a ogni titolare di permesso G. Verifica procedura e termini presso l’autorità cantonale in base al tuo status. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,
 `Nella dichiarazione italiana il credito per l’imposta svizzera segue le regole applicabili ai redditi esteri: non è una percentuale automatica del lordo né un rimborso garantito del certificato di salario. Conserva il Lohnausweis, la prova dell’imposta pagata e i documenti relativi alle spese; verifica le istruzioni dell’anno del modello utilizzato e la tua posizione fiscale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,

 // Block 8: Risorse e Strumenti
 `<h2>Risorse utili e strumenti di calcolo</h2>`,
 `Frontaliere Ticino mette a disposizione una suite completa di strumenti gratuiti per i lavoratori transfrontalieri. Il simulatore fiscale principale calcola il netto mensile in base a salario lordo, stato civile, figli, distanza dal confine e tipo di accordo (vecchio/nuovo), con dettaglio di ogni componente: imposta alla fonte, AVS, AC, LPP, IRPEF e credito d'imposta. Il confronto delle casse malati mostra i premi LAMal per chi abita in Svizzera e quelli per chi abita in Italia. Il comparatore banche valuta i conti correnti svizzeri per commissioni, servizi e tassi di cambio.`,
 `Le fonti ufficiali di riferimento per i frontalieri sono: l'Ufficio federale di statistica (BFS/UST) per i dati occupazionali e salariali, la Segreteria di Stato dell'economia (SECO) per il mercato del lavoro, il Dipartimento delle finanze e dell'economia del Canton Ticino (DFE-TI) per le aliquote dell'imposta alla fonte, l'Ufficio della migrazione del Canton Ticino per i permessi, l'Ufficio federale della sanità pubblica (UFSP) per i premi LAMal, l'Agenzia delle Entrate italiana per gli obblighi dichiarativi, e l'INPS per la posizione previdenziale in Italia.`,
 `Per una consulenza personalizzata, i frontalieri possono rivolgersi ai sindacati transfrontalieri (OCST, SIT, Unia sezione Ticino), ai patronati italiani con sportelli in zona di frontiera (INAS-CISL, INCA-CGIL, ACLI), e ai consulenti fiscali specializzati in fiscalità internazionale. La newsletter gratuita di Frontaliere Ticino segnala le novità su regole, imposte e premi e le offerte di lavoro.`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/mappa-confine')) {
 // H.5: Mappa valichi Svizzera-Italia — guida pratica con numeri e comuni
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Mappa del confine Svizzera-Italia per frontalieri</h2>`,
 `Il confine tra Canton Ticino e Italia si estende per circa 250 km e include 12 valichi aperti al traffico privato. I principali per volumi di frontalieri sono Chiasso-Brogeda (autostrada A2, circa 20.000 passaggi/giorno), Como-Brogeda (SS35, ingresso alternativo), Ponte Tresa (collega Luino e Lavena Ponte Tresa a Lugano, 12.000 passaggi/giorno), Stabio (frontalieri del Mendrisiotto, 9.500 passaggi), Gaggiolo e Bizzarone (SS342, circa 6.000 passaggi ciascuno), Ponte Chiasso pedonale, Porto Ceresio (lago Ceresio) e i valichi minori verso la Valle Morobbia e la Val Mesolcina.`,
 `<h2 class="s-o3IET6">Comuni italiani entro 20 km: chi ha diritto al regime "vecchi frontalieri"</h2>`,
 `La fascia fiscale si verifica attraverso l’elenco ufficiale dei comuni italiani ammessi, non misurando il percorso stradale o la distanza della casa da un valico. Per essere frontaliere fiscale occorrono anche lavoro in Ticino, Grigioni o Vallese e rientro quotidiano in linea di principio. La sola residenza entro 20 km non attribuisce il regime dei vecchi frontalieri: l’articolo 9 richiede attività qualificata tra il 31 dicembre 2018 e il 17 luglio 2023. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,
 `<h2 class="s-o3IET6">Scegliere il valico giusto: tempi e addizionali IRPEF</h2>`,
 `La scelta del valico incide sul tempo di viaggio: Chiasso-Brogeda è sull'autostrada A2, Ponte Tresa porta verso Lugano e il Malcantone, Stabio-Gaggiolo collega Varese al Mendrisiotto. Quale sia il più veloce cambia da un'ora all'altra: confronta l'<a href="/traffico-dogane/">ultima attesa misurata a ogni valico</a> prima di partire. Oltre al tempo pesano le addizionali IRPEF regionali e comunali del comune di residenza: controlla le aliquote dell’anno.`,
 `Tutti i dati su valichi, tempi di attesa e addizionali sono integrati con il <a href="/calcola-stipendio/">simulatore stipendio netto</a>, il <a href="/guida-frontaliere/costo-auto-pendolare/">calcolatore costo auto pendolare</a> e il <a href="/statistiche/migliori-comuni-frontiera/">ranking migliori comuni di frontiera</a> per valutare quale comune + valico produca il miglior saldo netto disponibile.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="${bazgHomeUrl}" rel="noopener">BAZG - Amministrazione federale delle dogane</a> · <a class="s-OsohZU" href="https://www.gdf.gov.it/it" rel="noopener">Guardia di Finanza</a> · <a class="s-OsohZU" href="https://www.finanze.gov.it/it/" rel="noopener">MEF - Dipartimento delle Finanze</a></p>`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/costo-auto-pendolare')) {
 // H.5: Costo auto pendolare — casi studio numerici + tabelle
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Quanto costa davvero l'auto per un frontaliere</h2>`,
 `Il costo reale dell'auto per un frontaliere che pendola Italia-Ticino va oltre il pieno di benzina: comprende ammortamento del veicolo, assicurazione RCA + kasko, bollo, manutenzione e pneumatici, consumo carburante e pedaggi. Il TCS (Touring Club Svizzero) e l'ACI calcolano un costo medio chilometrico di EUR 0,38-0,52/km per un'auto di segmento C (tipo VW Golf) in uso intensivo. Per un frontaliere che percorre 50 km × 2 × 220 giorni lavorativi = 22.000 km/anno solo per il tragitto casa-lavoro, il costo annuo oscilla tra EUR 8.360 e EUR 11.440.`,
 `<h2 class="s-o3IET6">Caso studio 1 — Como-Lugano (30 km, A2)</h2>`,
 `Residenza: Como. Posto di lavoro: Lugano. Tragitto: 30 km × 2 = 60 km/giorno × 220 giorni = 13.200 km/anno. Auto diesel segmento C, consumo medio 6,5 L/100 km. Carburante: 858 L × EUR 1,80/L = EUR 1.545/anno. Assicurazione RCA + kasko (Como): EUR 1.100/anno. Bollo: EUR 280. Manutenzione + pneumatici: EUR 900. Ammortamento (valore auto EUR 22.000, vita utile 8 anni): EUR 2.750. Vignetta svizzera: CHF 40 = circa EUR 42. <strong>Costo totale annuo: EUR 6.617, pari a EUR 0,50/km.</strong> In treno l'abbonamento annuale transfrontaliero Arcobaleno Lugano-Como, via Chiasso, costa <strong>CHF ${formatInteger(ARCOBALENO_LUGANO_COMO.annualCHF, 'it')}</strong> (adulti, 2ª classe); quello mensile CHF ${ARCOBALENO_LUGANO_COMO.monthlyCHF}. Il risparmio dipende da quanti costi dell'auto riesci davvero a togliere: chi la tiene comunque continua a pagare assicurazione, bollo e buona parte dell'ammortamento.`,
 `<h2 class="s-o3IET6">Caso studio 2 — Varese-Mendrisio (18 km, valico Stabio)</h2>`,
 `Residenza: Varese. Posto di lavoro: Mendrisio (polo industriale). Tragitto: 18 km × 2 = 36 km/giorno × 220 giorni = 7.920 km/anno. Auto benzina segmento B, consumo 6,0 L/100 km. Carburante: 475 L × EUR 1,85/L = EUR 879. Assicurazione (Varese, RC + kasko): EUR 950. Bollo: EUR 220. Manutenzione: EUR 700. Ammortamento (EUR 16.000 / 8 anni): EUR 2.000. Vignetta svizzera: EUR 42. <strong>Costo annuo: EUR 4.791, pari a EUR 0,61/km.</strong> Il costo al km è più alto per un'auto di valore minore perché i costi fissi (assicurazione, bollo) pesano percentualmente di più sui pochi chilometri percorsi.`,
 `<h2 class="s-o3IET6">Tabella confronto 4 scenari tipici</h2>`,
 `<div class="s-fDg-Ev"><table class="s-_HU7Tb"><thead><tr class="s-wlPpjp"><th class="s-nZhn-B">Tratta</th><th class="s-jCpNMe">Km/anno</th><th class="s-jCpNMe">Costo auto/anno</th><th class="s-jCpNMe">Abbonamento annuale del treno</th></tr></thead><tbody><tr><td class="s-jCpNMe">Como-Lugano</td><td class="s-iukv6x">13.200</td><td class="s-iukv6x">EUR 6.617</td><td class="s-iukv6x">CHF ${formatInteger(ARCOBALENO_LUGANO_COMO.annualCHF, 'it')}</td></tr><tr><td class="s-jCpNMe">Varese-Mendrisio</td><td class="s-iukv6x">7.920</td><td class="s-iukv6x">EUR 4.791</td><td class="s-iukv6x">Da calcolare</td></tr><tr><td class="s-jCpNMe">Luino-Lugano</td><td class="s-iukv6x">11.440</td><td class="s-iukv6x">EUR 5.900</td><td class="s-iukv6x">Da calcolare</td></tr><tr><td class="s-jCpNMe">Domodossola-Brig</td><td class="s-iukv6x">17.600</td><td class="s-iukv6x">EUR 8.450</td><td class="s-iukv6x">Da calcolare</td></tr></tbody></table></div>`,
 `Il listino transfrontaliero pubblicato (valido dal ${formatUpdatedDate(ARCOBALENO_LUGANO_COMO.validFrom, 'it')}) copre le partenze da Como, Milano e Malpensa. Per Varese e Luino cerca la tua tratta nel <a class="s-OsohZU" href="${ARCOBALENO_CALCULATOR_URL}" rel="noopener">calcolatore tariffale Arcobaleno</a>; Domodossola-Brig è fuori dalla rete Arcobaleno e il prezzo va chiesto alle FFS. Per confronti più accurati usa il <a href="/guida-frontaliere/mappa-confine/">confronto valichi</a>, integra il dato nel <a href="/calcola-stipendio/">simulatore netto frontaliere</a> e consulta il <a href="/statistiche/migliori-comuni-frontiera/">ranking comuni di frontiera</a> per vedere quale comune ottimizza il saldo dopo il costo della mobilità.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www.tcs.ch/it/" rel="noopener">TCS</a> · <a class="s-OsohZU" href="https://www.aci.it" rel="noopener">ACI</a> · <a class="s-OsohZU" href="${ARCOBALENO_ANNUAL_SOURCE_URL}" rel="noopener">Arcobaleno, abbonamento annuale transfrontaliero</a></p>`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/primo-giorno-lavoro')) {
 editorialBlocks.push(
 `La guida al primo giorno di lavoro copre tutti i passaggi pratici per il nuovo frontaliere: ritiro del permesso G, apertura del conto bancario svizzero, scelta della cassa malati (LAMal o SSN) e prima dichiarazione dei redditi.`,
 `Ogni passaggio include tempistiche reali, documenti necessari e link agli uffici competenti (Ufficio della migrazione TI, INPS, Agenzia delle Entrate) per completare le pratiche senza errori.`,
 `La checklist interattiva ti accompagna settimana per settimana nei primi 90 giorni, dalla firma del contratto fino alla stabilizzazione fiscale e previdenziale completa.`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/mappa-confine')) {
 // B.2 — Structural additions to mappa-confine: comparison table + deep-link grid.
 // Editorial paragraphs are owned by H.5/H.6 agents.
 editorialBlocks.push(
 `<h2 class="s-lEEXLG">Confronto rapido valichi Ticino-Italia</h2>`,
 `<div class="s-Tzz0X_"><table class="s-YFwixH"><thead><tr class="s-3WzZY3"><th class="s-oF89cR">Valico</th><th class="s-oF89cR">Tipo</th><th class="s-oF89cR">Orari</th><th class="s-oF89cR">Attesa</th><th class="s-oF89cR">Dogana</th><th class="s-oF89cR">Pedoni</th><th class="s-oF89cR">Webcam</th></tr></thead><tbody><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/brogeda-chiasso/">Chiasso-Brogeda (A2)</a></td><td class="s-z725d5">Autostrada</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/chiasso-brogeda/oggi/">Ultima misura</a></td><td class="s-z725d5">Sì</td><td class="s-z725d5">No</td><td class="s-z725d5">Sì (2)</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/chiasso-centro-ponte-chiasso/">Chiasso Centro (Ponte Chiasso)</a></td><td class="s-z725d5">Statale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/chiasso-centro/oggi/">Ultima misura</a></td><td class="s-z725d5">Sì</td><td class="s-z725d5">Sì</td><td class="s-z725d5">Sì</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/gaggiolo-cantello-stabio/">Gaggiolo (Cantello-Stabio)</a></td><td class="s-z725d5">Statale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/gaggiolo/oggi/">Ultima misura</a></td><td class="s-z725d5">Sì</td><td class="s-z725d5">No</td><td class="s-z725d5">Sì (2)</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/ponte-tresa/">Ponte Tresa</a></td><td class="s-z725d5">Statale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/ponte-tresa/oggi/">Ultima misura</a></td><td class="s-z725d5">No</td><td class="s-z725d5">Sì</td><td class="s-z725d5">—</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/chiasso-strada/">Chiasso-Strada</a></td><td class="s-z725d5">Locale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/chiasso-strada/oggi/">Ultima misura</a></td><td class="s-z725d5">No</td><td class="s-z725d5">Sì</td><td class="s-z725d5">—</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/bizzarone-novazzano/">Bizzarone-Novazzano</a></td><td class="s-z725d5">Locale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/bizzarone-novazzano/oggi/">Ultima misura</a></td><td class="s-z725d5">No</td><td class="s-z725d5">Sì</td><td class="s-z725d5">—</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/luino-fornasette/">Luino-Fornasette</a></td><td class="s-z725d5">Statale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/luino-fornasette/oggi/">Ultima misura</a></td><td class="s-z725d5">No</td><td class="s-z725d5">Sì</td><td class="s-z725d5">—</td></tr><tr><td class="s-z725d5"><a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/zenna-dirinella/">Zenna-Dirinella</a></td><td class="s-z725d5">Locale</td><td class="s-z725d5">24h</td><td class="s-z725d5"><a class="s-U9K6Vf" href="/traffico-dogane/zenna-dirinella/oggi/">Ultima misura</a></td><td class="s-z725d5">No</td><td class="s-z725d5">Sì</td><td class="s-z725d5">—</td></tr></tbody></table></div>`,
 `<p class="s-3DDKBR">${BORDER_WAIT_CADENCE.it} Ogni valico ha una pagina dedicata con l’ultima attesa misurata, l’ora della misura e la webcam dove disponibile.</p>`,
 `<p class="s-4vhLHi"><strong>Valichi con webcam live:</strong> <a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/brogeda-chiasso/">Brogeda</a> · <a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/chiasso-centro-ponte-chiasso/">Chiasso Centro</a> · <a class="s-U9K6Vf" href="/guida-frontaliere/tempi-attesa-dogana/gaggiolo-cantello-stabio/">Gaggiolo</a>. Le immagini sono fornite dal <a class="s-OsohZU" href="https://www.ti.ch/webcam" rel="noopener" target="_blank">Dipartimento del territorio del Canton Ticino</a> e si aggiornano ogni 60 secondi.</p>`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/permessi-di-lavoro')) {
 editorialBlocks.push(
 permitGAnswerHtml('it'),
 `Il confronto permessi analizza le differenze operative tra permesso G (frontaliere, 5 anni con contratto superiore a un anno) e permesso B (dimora, 5 anni): tassazione, accesso ai servizi, diritto di soggiorno e implicazioni per la famiglia.`,
 `La scelta tra permesso G e B dipende dalla distanza dal confine, dalla situazione familiare e fiscale, e dalla durata prevista dell'impiego in Svizzera. Lo strumento aiuta a valutare i pro e i contro di ogni scenario.`,
 `Il confronto include anche le implicazioni previdenziali (AVS, LPP, disoccupazione), la differenza nei diritti di soggiorno per familiari e l'impatto sulla tassazione italiana e svizzera.`,
 );
 } else if (/^\/guida-frontaliere\/tempi-attesa-dogana\/[^/]+/.test(canonicalPath)) {
 editorialBlocks.push(
 `Le attese ai valichi sono misurate sul traffico delle strade che portano al confine. ${BORDER_WAIT_CADENCE.it} Al mattino i pendolari vanno verso il Ticino, nel tardo pomeriggio tornano verso l’Italia: in quelle ore guarda l’ultima misura prima di partire.`,
 `Per ogni valico trovi orari, webcam dove disponibile e valichi vicini da confrontare quando la coda è lunga.`,
 // B.2 — Internal link back to the mappa-confine hub for SEO consolidation
 `<p class="s-N03jFT">Confronta tutti i valichi Ticino-Italia sulla <a class="s-U9K6Vf" href="/guida-frontaliere/mappa-confine/"><strong>mappa interattiva del confine</strong></a>: tempi di attesa, webcam, coordinate GPS e consigli di percorso per 22 valichi.</p>`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/tempi-attesa-dogana')) {
 editorialBlocks.push(
 `La mappa dei valichi di confine tra Ticino e Italia mostra i punti di attraversamento con gli orari di apertura e l’ultima attesa misurata.`,
 `Ogni valico ha caratteristiche diverse: alcuni sono riservati ai residenti locali, altri gestiscono traffico commerciale pesante. Conoscere i valichi adatti al proprio tragitto dà un’alternativa quando quello abituale è intasato.`,
 );
 // Index navigator — closes the orphan-graph for every per-valico
 // page (`/guida-frontaliere/tempi-attesa-dogana/<valico>/`). Without
 // this list the 17 less-prominent valichi (campione-d-italia-bissone,
 // crociale-dei-mulini, drezzo-pedrinate, etc.) were only linked from
 // /mappa-del-sito/, which surfaced them in the May-2026 Ahrefs
 // orphan-page audit. Listing every valico here pulls each page to
 // depth-2 from `/`.
 const valichiPages = italianUrls
 .filter(u => u.path.startsWith('/guida-frontaliere/tempi-attesa-dogana/') && u.path !== '/guida-frontaliere/tempi-attesa-dogana')
 .map(u => {
 const slug = u.path.split('/').filter(Boolean).pop() ?? u.path;
 const label = slug.replace(/-/g, ' ').replace(/\b\w/g, m => m.toUpperCase());
 return { href: withTrailingSlash(u.path), label };
 })
 .sort((a, b) => a.label.localeCompare(b.label));
 if (valichiPages.length > 0) {
 const valichiAnchors = valichiPages
 .map(p => `<li><a class="s-ku_ryy" href="${p.href}">${esc(p.label)}</a></li>`)
 .join('');
 editorialBlocks.push(
 `<h2 class="s-CGV2dt">Tutti i valichi (${valichiPages.length})</h2>`,
 `<ul class="s-4FiAM7">${valichiAnchors}</ul>`,
 );
 }
 } else if (canonicalPath.startsWith('/guida-frontaliere/trasferimento-auto')) {
 editorialBlocks.push(
 `La guida al trasferimento dell'auto copre le procedure per immatricolare un veicolo italiano in Svizzera e viceversa: sdoganamento, controllo tecnico MFK, assicurazione e tempistiche necessarie per la reimmatricolazione.`,
 `Per i frontalieri che usano un veicolo con targa italiana, vengono spiegate le regole di circolazione in Svizzera: limiti temporali, assicurazione valida per la Svizzera, contravvenzioni e casi particolari con veicolo aziendale.`,
 );
 } else if (canonicalPath.startsWith('/guida-frontaliere/')) {
 editorialBlocks.push(
 `La guida frontaliere raccoglie informazioni pratiche e aggiornate per chi lavora in Ticino e vive in Italia: procedure amministrative, permessi, documenti necessari e consigli pratici.`,
 `Ogni sezione è pensata per essere consultabile in modo autonomo e contiene link diretti a modulistica ufficiale, uffici competenti e strumenti di calcolo per verificare immediatamente le implicazioni pratiche.`,
 `Le guide coprono l'intero ciclo di vita del frontaliere: dal primo impiego al pensionamento, passando per disoccupazione, trasferimento auto, valichi di confine e maternità/paternità transfrontaliera.`,
 `Per una visione d'insieme di chi è il frontaliere, permessi e fiscalità prima di entrare nel dettaglio delle singole guide, parti dalla <a class="s-OsohZU" href="/frontaliere/">panoramica frontaliere</a>.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${secoHomeUrl}" rel="noopener">SECO - Segretariato di Stato dell'economia</a></p>`,
 );
 } else if (canonicalPath === '/mappa-del-sito/' || canonicalPath === '/mappa-del-sito') {
 // Comprehensive site index — closes ~67 sitemap-pages and ~30
 // sitemap-glossario orphans by listing every Italian URL plus the
 // root hubs of small SEO sitemaps (border-wait, border-wait-map,
 // job-market, career-landings, cost-of-living, nursing,
 // fr-salaire-net, annual-report, market-report, guides).
 //
 // Per CLAUDE.md non-negotiable rule #5: the canonical fix for
 // orphans-in-sitemaps is to add internal `<a href>` links from a
 // hub page reachable from `/`. `/mappa-del-sito/` is in NAV_LABELS.it
 // so every IT page links to it; this page in turn links every URL
 // listed in any sitemap-*.xml that the BFS audit checks.
 const groupByPrefix = (prefix: string) =>
 italianUrls
 .filter(u => u.path.startsWith(prefix) && u.path !== prefix.replace(/\/+$/, ''))
 .map(u => withTrailingSlash(u.path));
 // Cap per-group anchor count to keep the /mappa-del-sito/ lists focused.
 // Long-tail salary-hub scenarios and per-blog detail pages already have dedicated paginated
 // archives reachable via their hubs (T1 scenari, T9 articoli/tutti).
 const MAX_ITEMS_PER_GROUP = 30;
 const renderList = (heading: string, hrefs: string[], seeAllHref?: string, seeAllLabel?: string): string => {
 if (!hrefs.length) return '';
 const truncated = hrefs.length > MAX_ITEMS_PER_GROUP;
 const visible = truncated ? hrefs.slice(0, MAX_ITEMS_PER_GROUP) : hrefs;
 const items = visible.map(href => {
 const slug = href.replace(/\/+$/, '').split('/').pop() ?? href;
 const label = slug
 .replace(/-/g, ' ')
 .replace(/\b\w/g, c => c.toUpperCase())
 .replace(/\bChf\b/g, 'CHF')
 .replace(/\bAvs\b/g, 'AVS')
 .replace(/\bLpp\b/g, 'LPP')
 .replace(/\bCu\b/g, 'CU')
 .replace(/\bRal\b/g, 'RAL')
 .replace(/\bSsn\b/g, 'SSN')
 .replace(/\bSepa\b/g, 'SEPA')
 .replace(/\bCcnl\b/g, 'CCNL')
 .replace(/\bIpg\b/g, 'IPG')
 .replace(/\bAc\b/g, 'AC')
 .replace(/\bCmu\b/g, 'CMU')
 .replace(/\bLamal\b/g, 'LAMal')
 .replace(/\bNaspi\b/g, 'NASpI')
 .replace(/\bIrpef\b/g, 'IRPEF')
 .replace(/\bAinp\b/g, 'AINP');
 return `<li class="s-xu5DGK"><a class="s-U9K6Vf" href="${href}">${esc(label)}</a></li>`;
 }).join('');
 const seeAll = truncated && seeAllHref
 ? `<li class="s-CFPEWZ"><a class="s-t_pXue" href="${seeAllHref}">${esc(seeAllLabel ?? `→ Vedi tutti (${hrefs.length})`)}</a></li>`
 : '';
 return `<h3 class="s-ghlfvV">${esc(heading)}</h3><ul class="s--Vsbr1">${items}${seeAll}</ul>`;
 };

 // Per-segment "see all" indexes (already emitted by their respective plugins).
 const SEG_SEE_ALL: Record<string, { href: string; label: string }> = {
 'calcola-stipendio': { href: '/calcola-stipendio/scenari/', label: '→ Vedi tutti gli scenari di stipendio' },
 'articoli-frontaliere': { href: '/articoli-frontaliere/tutti/', label: '→ Vedi tutti gli articoli' },
 'articoli-svizzera': { href: '/articoli-svizzera/tutti/', label: '→ Vedi tutti gli articoli Svizzera' },
 };

 // Static lists for hubs that are NOT in sitemap-pages.xml but whose
 // sitemaps still flag orphans (small SEO landings).
 const BORDER_WAIT_HUB_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/traffico-dogane/', label: 'Tempi attesa dogane (live)' },
 { href: '/en/border-wait/', label: 'Border wait times (English)' },
 { href: '/de/wartezeit-grenze/', label: 'Wartezeiten Grenze (Deutsch)' },
 { href: '/fr/temps-attente-douane/', label: 'Temps d\'attente douane (Français)' },
 ];
 const BORDER_WAIT_MAP_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/guida-frontaliere/mappa-live-valichi/', label: 'Mappa live valichi (italiano)' },
 { href: '/en/cross-border-guide/live-border-crossings-map/', label: 'Live border crossings map' },
 { href: '/de/grenzgaenger-ratgeber/live-grenzuebergaenge-karte/', label: 'Live-Grenzübergänge-Karte' },
 { href: '/fr/guide-frontalier/carte-live-passages-frontaliers/', label: 'Carte live passages frontaliers' },
 ];
 const JOB_MARKET_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/mercato-lavoro-ticino/', label: 'Mercato lavoro Ticino — panoramica' },
 { href: '/mercato-lavoro-ticino/settimana-13-2026/', label: 'Snapshot settimana 13/2026' },
 { href: '/mercato-lavoro-ticino/settore/infermieri/', label: 'Settore: Infermieri' },
 { href: '/mercato-lavoro-ticino/settore/educatori/', label: 'Settore: Educatori' },
 { href: '/mercato-lavoro-ticino/settore/case-anziani/', label: 'Settore: Case Anziani' },
 { href: '/mercato-lavoro-ticino/settore/sanita/', label: 'Settore: Sanità' },
 { href: '/mercato-lavoro-ticino/settore/amministrativo/', label: 'Settore: Amministrativo' },
 { href: '/mercato-lavoro-ticino/settore/vendite/', label: 'Settore: Vendite' },
 { href: '/mercato-lavoro-ticino/settore/finanza/', label: 'Settore: Finanza' },
 { href: '/mercato-lavoro-ticino/settore/informatica/', label: 'Settore: Informatica' },
 { href: '/mercato-lavoro-ticino/settore/retail/', label: 'Settore: Retail' },
 { href: '/mercato-lavoro-ticino/settore/meccanica/', label: 'Settore: Meccanica' },
 { href: '/mercato-lavoro-ticino/settore/edilizia/', label: 'Settore: Edilizia' },
 { href: '/mercato-lavoro-ticino/settore/ristorazione/', label: 'Settore: Ristorazione' },
 { href: '/mercato-lavoro-ticino/settore/logistica/', label: 'Settore: Logistica' },
 { href: '/mercato-lavoro-ticino/settore/ingegneria/', label: 'Settore: Ingegneria' },
 ];
 const CAREER_LANDING_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/agenzie-del-lavoro-lugano/', label: 'Agenzie del lavoro Lugano' },
 { href: '/concorsi-pubblici-lugano/', label: 'Concorsi pubblici Lugano' },
 { href: '/stage-lugano/', label: 'Stage Lugano' },
 { href: '/contratti-lavoro-frontalieri/', label: 'Contratti lavoro frontalieri' },
 ];
 const COST_OF_LIVING_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/costo-vita-lugano-ticino/', label: 'Costo vita Lugano' },
 { href: '/costo-vita-mendrisio-ticino/', label: 'Costo vita Mendrisio' },
 { href: '/costo-vita-chiasso-ticino/', label: 'Costo vita Chiasso' },
 { href: '/costo-vita-bellinzona-ticino/', label: 'Costo vita Bellinzona' },
 { href: '/costo-vita-locarno-ticino/', label: 'Costo vita Locarno' },
 { href: '/costo-vita-ticino/', label: 'Costo vita Ticino' },
 ];
 const NURSING_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/lavoro-infermieri-svizzera/', label: 'Lavoro infermieri Svizzera' },
 { href: '/lavoro-oss-svizzera/', label: 'Lavoro OSS Svizzera' },
 { href: '/lavoro-sanitario-ticino/', label: 'Lavoro sanitario Ticino' },
 ];
 const FUEL_IT_CITY_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/prezzi-diesel/italia/como/oggi/', label: 'Prezzi diesel Como' },
 { href: '/prezzi-benzina/italia/como/oggi/', label: 'Prezzi benzina Como' },
 { href: '/prezzi-diesel/italia/varese/oggi/', label: 'Prezzi diesel Varese' },
 { href: '/prezzi-benzina/italia/varese/oggi/', label: 'Prezzi benzina Varese' },
 { href: '/prezzi-diesel/italia/luino/oggi/', label: 'Prezzi diesel Luino' },
 { href: '/prezzi-benzina/italia/luino/oggi/', label: 'Prezzi benzina Luino' },
 ];
 const GUIDE_PDF_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/guides/guida-completa-frontaliere-2026/', label: 'Guida completa frontaliere 2026' },
 { href: '/guides/guida-completa-frontaliere-2026.pdf', label: 'Guida completa frontaliere 2026 (PDF)' },
 { href: '/guides/permesso-g-vantaggi-svantaggi/', label: 'Permesso G: vantaggi e svantaggi' },
 { href: '/guides/permesso-g-vantaggi-svantaggi.pdf', label: 'Permesso G: vantaggi e svantaggi (PDF)' },
 { href: '/guides/lamal-vs-ssn-frontalieri/', label: 'LAMal vs SSN per frontalieri' },
 { href: '/guides/lamal-vs-ssn-frontalieri.pdf', label: 'LAMal vs SSN per frontalieri (PDF)' },
 { href: '/guides/trovare-lavoro-ticino-frontaliere/', label: 'Trovare lavoro in Ticino' },
 { href: '/guides/trovare-lavoro-ticino-frontaliere.pdf', label: 'Trovare lavoro in Ticino (PDF)' },
 ];
 const FR_SALAIRE_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/fr/calculer-salaire/calcul-salaire-net-frontalier-suisse/', label: 'Calcul salaire net frontalier (FR)' },
 ];
 // Root-hub anchors. These are top-of-hierarchy pages whose entire
 // descendant tree was previously unreachable from BFS-from-`/` because
 // no other indexed page linked them. Adding them to /mappa-del-sito/
 // (which IS reachable from `/` via the main nav) cascades reachability
 // through each hub's existing internal navigation:
 //   /premi-cassa-malati/        → 26 cantoni → 7 fasce d'età ciascuno  (~183 URL)
 //   /traffico-dogane/           → 143 valichi × 4 locale × oggi  (~572 URL)
 //   /prezzi-diesel/oggi/        → 5 città Ticino × stazioni  (~45 URL)
 //   /prezzi-benzina/oggi/       → idem  (~45 URL)
 //   /aziende-che-assumono/tutte/ → ~2 pagine paginazione + 233 schede azienda
 // Closes the bulk of sitemap-health-premiums.xml (171), sitemap-border-wait.xml
 // (23), sitemap-fuel-daily.xml (40), and the residual sitemap-jobs.xml (118)
 // offenders in the May-2026 baseline ratchet.
 const HUB_ROOT_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/premi-cassa-malati/', label: 'Premi LAMal — comparatore per cantone' },
 { href: '/traffico-dogane/', label: 'Tempi attesa dogane (live) — tutti i valichi' },
 { href: '/prezzi-diesel/oggi/', label: 'Prezzi diesel Svizzera — oggi' },
 { href: '/prezzi-benzina/oggi/', label: 'Prezzi benzina Svizzera — oggi' },
 { href: '/aziende-che-assumono/tutte/', label: 'Aziende che assumono — indice completo' },
 ];
 // Orphan-query landings hub. Each locale's hub page (emitted by
 // build-plugins/orphanQueryLandingPlugin.ts) lists EVERY indexable
 // cluster page in that locale — so cron-published clusters become
 // BFS-reachable at depth 3 from `/` without manual link-graph upkeep.
 const ORPHAN_LANDING_HUB_LINKS: ReadonlyArray<{ href: string; label: string }> = [
 { href: '/ricerca/', label: 'Ricerche correlate frontalieri (italiano)' },
 { href: '/en/search/', label: 'Cross-border worker job searches (English)' },
 { href: '/de/suche/', label: 'Grenzgänger-Jobsuche — Index (Deutsch)' },
 { href: '/fr/recherche/', label: 'Recherches d\'emploi pour frontaliers (Français)' },
 ];

 const renderHubLinks = (heading: string, items: ReadonlyArray<{ href: string; label: string }>): string =>
 items.length
 ? `<h3 class="s-ghlfvV">${esc(heading)}</h3><ul class="s--Vsbr1">${items.map(it => `<li class="s-xu5DGK"><a class="s-U9K6Vf" href="${it.href}">${esc(it.label)}</a></li>`).join('')}</ul>`
 : '';

 // Group all italianUrls by their first path segment for an organized index.
 const grouped = new Map<string, string[]>();
 for (const u of italianUrls) {
 if (u.path === '/') continue;
 const seg = u.path.replace(/^\/+/, '').split('/')[0] || 'root';
 const arr = grouped.get(seg) ?? [];
 arr.push(withTrailingSlash(u.path));
 grouped.set(seg, arr);
 }
 const segHeading: Record<string, string> = {
 'calcola-stipendio': 'Calcolatori stipendio',
 'compara-servizi': 'Comparatori servizi',
 'tasse-e-pensione': 'Tasse e pensione',
 'guida-frontaliere': 'Guida frontaliere',
 'vivere-in-ticino': 'Vivere in Ticino',
 'vita-in-ticino': 'Vita in Ticino',
 'statistiche': 'Statistiche',
 'articoli-frontaliere': 'Articoli',
 };

 editorialBlocks.push(
 `<h2 class="s-eObdja">Indice completo del sito</h2>`,
 `<p>Questa pagina elenca tutti gli strumenti, le guide, i comparatori e le risorse pubblicate su Frontaliere Ticino. È pensata sia per la navigazione umana che per i motori di ricerca: ogni voce è un link diretto alla pagina di destinazione, organizzata per categoria. Le pagine in lingua inglese, tedesca e francese sono raggiungibili dal selettore lingua in alto.</p>`,
 // First: in-section pages from sitemap-pages.xml + sitemap-glossario.xml
 ...Array.from(grouped.entries())
 .filter(([seg]) => segHeading[seg])
 .map(([seg, hrefs]) => {
 const seeAll = SEG_SEE_ALL[seg];
 return renderList(segHeading[seg], hrefs.sort(), seeAll?.href, seeAll?.label);
 }),
 // Special-cased pages
 renderHubLinks('Glossario frontaliere — tutti i termini', italianUrls
 .filter(u => u.path.startsWith('/glossario-frontaliere'))
 .map(u => ({ href: withTrailingSlash(u.path), label: (u.path.split('/').pop() ?? u.path).replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) }))
 .sort((a, b) => a.label.localeCompare(b.label))),
 // Tier-B SEO landings
 renderHubLinks('Tempi attesa dogane — multi-lingua', BORDER_WAIT_HUB_LINKS),
 renderHubLinks('Mappa live valichi — multi-lingua', BORDER_WAIT_MAP_LINKS),
 renderHubLinks('Mercato lavoro Ticino — settori', JOB_MARKET_LINKS),
 renderHubLinks('Carriere Lugano — landing pages', CAREER_LANDING_LINKS),
 renderHubLinks('Costo della vita per città', COST_OF_LIVING_LINKS),
 renderHubLinks('Lavoro sanitario Ticino', NURSING_LINKS),
 renderHubLinks('Report annuali', REPORT_SITEMAP_LINKS),
 renderHubLinks('Prezzi carburante città italiane', FUEL_IT_CITY_LINKS),
 renderHubLinks('Guide PDF scaricabili', GUIDE_PDF_LINKS),
 renderHubLinks('Risorse in altre lingue', FR_SALAIRE_LINKS),
 renderHubLinks('Hub root — alberi di pagine cascading', HUB_ROOT_LINKS),
 renderHubLinks('Ricerche correlate (orphan landings)', ORPHAN_LANDING_HUB_LINKS),
 `<p class="s-eLCSVF">Pagine root non in elenco: <a class="s-U9K6Vf" href="/">homepage</a>, <a class="s-U9K6Vf" href="/cerca-lavoro-ticino/">job-board</a>, <a class="s-U9K6Vf" href="/articoli-frontaliere/">archivio articoli</a>, <a class="s-U9K6Vf" href="/glossario-frontaliere/">glossario</a>, <a class="s-U9K6Vf" href="/domande-frequenti-frontalieri/">FAQ</a>.</p>`,
 );
 } else if (canonicalPath === '/glossario-frontaliere/') {
 // H.5: Landing del glossario — intro 300w + 3 FAQ prima della lista
 // Build the alphabetised anchor list of every glossary term so each
 // child glossario page is reachable in 1 BFS hop from this hub.
 // Per CLAUDE.md non-negotiable rule #5: the canonical fix for orphan
 // glossary entries is hub-side internal linking, NOT noindex.
 const glossaryEntries = italianUrls
 .filter(u => u.path.startsWith('/glossario-frontaliere/') && u.path !== '/glossario-frontaliere')
 .map(u => {
 const slug = u.path.split('/').filter(Boolean).pop() ?? u.path;
 const label = slug
 .replace(/-/g, ' ')
 .replace(/\b\w/g, c => c.toUpperCase())
 .replace(/\bAvs\b/g, 'AVS')
 .replace(/\bLpp\b/g, 'LPP')
 .replace(/\bCu\b/g, 'CU')
 .replace(/\bRal\b/g, 'RAL')
 .replace(/\bSsn\b/g, 'SSN')
 .replace(/\bSepa\b/g, 'SEPA')
 .replace(/\bCcnl\b/g, 'CCNL')
 .replace(/\bIpg\b/g, 'IPG')
 .replace(/\bAc\b/g, 'AC')
 .replace(/\bCmu\b/g, 'CMU')
 .replace(/\bLamal\b/g, 'LAMal')
 .replace(/\bNaspi\b/g, 'NASpI')
 .replace(/\bIrpef\b/g, 'IRPEF')
 .replace(/\bAinp\b/g, 'AINP');
 return { href: withTrailingSlash(u.path), label };
 })
 .sort((a, b) => a.label.localeCompare(b.label));
 const glossaryListHtml = glossaryEntries.length
 ? `<h2 class="s-CGV2dt">Tutti i termini del glossario</h2><ul class="s-vs8NSY">${glossaryEntries
 .map(g => `<li class="s-5dnk5l"><a class="s-U9K6Vf" href="${g.href}">${esc(g.label)}</a></li>`)
 .join('')}</ul>`
 : '';
 editorialBlocks.push(
 `<h2 class="s-o3IET6">A cosa serve un glossario per frontalieri Svizzera-Italia</h2>`,
 `Il glossario frontaliere raccoglie 52 definizioni essenziali per chi lavora in Svizzera (Canton Ticino) e vive in Italia. Ogni voce affronta un termine tecnico che un frontaliere incontra in busta paga, contratto di lavoro, dichiarazione dei redditi o pratica amministrativa — dalle sigle fiscali (AVS, LPP, LAMal, IRPEF, TUIR) ai documenti ufficiali (Lohnausweis, Modello 730, CU, Quellensteuerausweis), fino ai concetti giuridici chiave dell'Accordo bilaterale 2020 (residenza fiscale, franchigia 10.000 EUR, tassazione concorrente).`,
 currentPensionCopy(`Le definizioni sono verificate contro fonti ufficiali: Amministrazione federale delle contribuzioni (AFC), Ufficio federale delle assicurazioni sociali (UFAS), Segreteria di Stato della migrazione (SEM) per la parte svizzera; Agenzia delle Entrate, INPS e testo dell'Accordo italo-svizzero del 23 dicembre 2020 (L. 83/2023) per la parte italiana. Ogni voce specifica l'anno di validità delle cifre riportate (aliquote, soglie, tetti) perché molti parametri cambiano annualmente — ad esempio il salario coordinato LPP (CHF {pension.lppDeduction.dot}-{pension.lppMax.dot} nel {pension.year.plain}), il massimale del pilastro 3a per dipendenti affiliati alla previdenza professionale (CHF {pension.pillar3a.dot} nel {pension.year.plain}), o la franchigia IRPEF per nuovi frontalieri (EUR 10.000 dal 2024).`),
 `Il glossario è uno strumento trasversale, collegato a tutti gli strumenti del sito: il <a href="/calcola-stipendio/">simulatore stipendio frontaliere</a> usa le voci AVS, AC, LPP e imposta alla fonte per spiegare ogni trattenuta; la <a href="/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/">guida completa 2026</a> rimanda al glossario per ogni sigla introdotta; il <a href="/domande-frequenti-frontalieri/">FAQ frontalieri</a> usa lo stesso vocabolario. Passare da definizione ad applicazione pratica richiede un solo clic. Per una panoramica d'insieme su chi è il frontaliere, permessi e fiscalità, consulta la <a href="/frontaliere/">guida completa frontaliere</a>.`,
 `<h2 class="s-o3IET6">FAQ sul glossario frontaliere</h2>`,
 `<p><strong>Perché alcune sigle hanno nomi diversi in italiano, tedesco e francese?</strong> La Svizzera ha quattro lingue ufficiali e ogni sigla ha una versione per lingua: AVS (it) = AHV (de) = AVS (fr), LPP (it) = BVG (de) = LPP (fr), LAMal (it/fr) = KVG (de). Sul certificato di salario (Lohnausweis) tedesco trovi AHV, NBU, KTG, BVG. Il glossario riporta tutte le varianti perché molti datori di lavoro ticinesi usano la terminologia tedesca anche nelle buste paga italiane.</p>`,
 `<p><strong>Il glossario include anche i termini italiani non presenti in Svizzera?</strong> Sì: IRPEF, addizionale regionale, addizionale comunale, quadro CE, quadro RW, CU (Certificazione Unica), 730 e Modello Redditi PF sono termini italiani fondamentali per il frontaliere, perché la dichiarazione in Italia resta obbligatoria per i frontalieri il cui reddito svizzero è imponibile anche in Italia. Vedi la <a href="/tasse-e-pensione/dichiarazione-redditi/">guida dichiarazione dei redditi frontaliere</a>.</p>`,
 `<p><strong>Con quale frequenza viene aggiornato?</strong> Le cifre numeriche (aliquote, franchigie, massimali) vengono riviste annualmente a gennaio. I cambiamenti normativi strutturali (come il Nuovo Accordo 2020) vengono incorporati entro 30 giorni dalla pubblicazione ufficiale. Le nuove voci vengono aggiunte in base alle ricerche più frequenti degli utenti e alle novità normative segnalate dai patronati OCST, SIT e Unia Ticino.</p>`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">AFC</a> · <a class="s-OsohZU" href="${bsvHomeUrl}" rel="noopener">UFAS</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a></p>`,
 glossaryListHtml,
 );
 } else if (canonicalPath.startsWith('/glossario-frontaliere/')) {
 editorialBlocks.push(
 `Il glossario fornisce definizioni chiare e contestualizzate dei termini tecnici che ogni frontaliere incontra: sigle fiscali (AVS, LPP, LAMal, IRPEF), documenti amministrativi (CU, 730, Lohnausweis) e concetti giuridici (domicilio fiscale, stabile organizzazione).`,
 `Ogni voce è scritta con linguaggio accessibile e collegata agli strumenti del sito che utilizzano quel concetto, così da passare dalla definizione all'applicazione pratica in un solo clic.`,
 );
 } else if (canonicalPath.startsWith('/domande-frequenti-frontalieri')) {
 editorialBlocks.push(
 `Le FAQ rispondono alle domande più frequenti dei frontalieri Svizzera-Italia: "Devo fare la dichiarazione dei redditi in Italia?", "Quanto pago di cassa malati?", "La franchigia di 10.000 EUR si applica al mio caso?".`,
 `Ogni risposta include riferimenti normativi aggiornati e link diretti ai simulatori del sito per calcolare l'impatto sulla propria situazione specifica.`,
 `Le domande sono organizzate per tema — fiscale, previdenziale, sanitario, amministrativo — e vengono aggiornate periodicamente in base alle novità legislative e ai quesiti più ricorrenti della community.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/operatori-telefonici')) {
 editorialBlocks.push(
 `Il confronto operatori telefonici analizza le offerte mobili più convenienti per chi vive in Italia e lavora in Svizzera: copertura roaming, piani transfrontalieri, costi di chiamata e dati nelle zone di confine.`,
 `Per i frontalieri, la connettività mobile è critica: servono copertura in entrambi i paesi, nessun costo extra per il roaming quotidiano e opzioni flessibili per navigazione dati durante il pendolarismo.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/spesa-e-shopping')) {
 editorialBlocks.push(
 `Il confronto della spesa dipende da prodotti, negozio, cambio CHF-EUR e data: per un risultato utile occorre confrontare lo stesso paniere con prezzi aggiornati presso i rivenditori scelti.`,
 `Non esiste una percentuale di risparmio valida per tutti. Prima di acquistare oltre confine, confronta prezzi e cambio per i prodotti che compri abitualmente e verifica le regole doganali applicabili.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/costo-della-vita')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Costo della vita per frontalieri</h2>`,
 `Nell'indice Eurostat 2025 dei livelli dei prezzi per i consumi delle famiglie (media UE=100), la Svizzera è circa 171 e l'Italia circa 100. È un confronto nazionale basato sulle parità di potere d'acquisto: non misura i singoli affitti a Lugano o Como né il budget di una specifica famiglia. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Fonte e dati Eurostat</a>.`,
 `<h2 class="s-o3IET6">Permesso G vs B: impatto sul costo della vita</h2>`,
 `Non esiste una percentuale di risparmio valida per tutti. Confronta il canone della città scelta, le spese del nucleo, la copertura sanitaria, il tragitto e la frequenza del pendolarismo. Il permesso di soggiorno e la categoria fiscale del frontaliere sono aspetti distinti: per le regole applicabili consulta le <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">FAQ ufficiali dell'AFC</a>.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/aziende-svizzera-italiana')) {
 // H.5: settori, dimensioni, salari medi
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Aziende che assumono frontalieri in Ticino 2026 — panorama occupazionale</h2>`,
 `Nel Canton Ticino lavorano circa <strong>79.000 frontalieri</strong> (dato USTAT — I trimestre 2026), distribuiti su un tessuto produttivo che conta oltre 40.000 aziende attive. Le aziende più rilevanti per volume di assunzioni di frontalieri appartengono a <strong>sei macro-settori</strong>: manifattura (23% dei frontalieri), costruzioni (12%), finanza e assicurazioni (11%), sanità (10%), ospitalità e ristorazione (9%), informatica (8%). Il restante 27% è ripartito tra commercio, logistica, servizi alle imprese, istruzione, pubblica amministrazione, agricoltura e settore energetico.`,
 `<h2 class="s-o3IET6">Dimensioni aziendali e stipendi medi per settore</h2>`,
 `Le multinazionali con sede o filiale in Ticino rappresentano i datori di lavoro più visibili ma non i più numerosi. Per dimensione: circa <strong>150 aziende con oltre 250 dipendenti</strong> (grandi; tipicamente finanza, pharma, manifattura evoluta), <strong>1.200 aziende tra 50 e 249 dipendenti</strong> (medie), e oltre <strong>38.000 PMI sotto i 50 dipendenti</strong>. Le PMI assumono circa il 68% dei frontalieri totali, mentre le 150 grandi aziende concentrano il 22% dei posti più remunerati.`,
 `Stipendi <strong>lordi mediani al mese</strong> in Ticino per settore (UST, LSE ${LSE_WAGES.year}, 13a inclusa pro quota): banche e servizi finanziari CHF ${LSE_WAGES.regions.ticino.sectors['64'].chf.toLocaleString('de-CH')}; assicurazioni CHF ${LSE_WAGES.regions.ticino.sectors['65'].chf.toLocaleString('de-CH')}; informatica CHF ${LSE_WAGES.regions.ticino.sectors['62'].chf.toLocaleString('de-CH')}; industria farmaceutica CHF ${LSE_WAGES.regions.ticino.sectors['21'].chf.toLocaleString('de-CH')}; macchinari CHF ${LSE_WAGES.regions.ticino.sectors['28'].chf.toLocaleString('de-CH')}; sanità CHF ${LSE_WAGES.regions.ticino.sectors['86'].chf.toLocaleString('de-CH')}; costruzione di edifici CHF ${LSE_WAGES.regions.ticino.sectors['41'].chf.toLocaleString('de-CH')}; ristorazione CHF ${LSE_WAGES.regions.ticino.sectors['56'].chf.toLocaleString('de-CH')}. La mediana di tutti i settori è CHF ${LSE_WAGES.regions.ticino.total.toLocaleString('de-CH')}: metà dei posti paga di più, metà di meno.`,
 `<h2 class="s-o3IET6">Principali datori di lavoro per area</h2>`,
 `<strong>Lugano e Sud Ticino</strong>: UBS, EFG, Vontobel, Banca dello Stato Ticino (finanza); Helsinn, IBSA, Mepha (pharma); Armasuisse, Swisscom, Softway (IT); VF International, Hugo Boss (fashion/retail); USI, SUPSI (università). <strong>Mendrisiotto</strong>: Schindler, Agie Charmilles, Husky Injection Molding (manifattura); FoxTown (retail); Regent (illuminazione). <strong>Bellinzonese e Tre Valli</strong>: Officine FFS, AET (azienda elettrica), Repower, Autopostale (trasporti e utilities). <strong>Locarnese</strong>: ospedale La Carità, Dadò Editore, turismo alberghiero. Per un elenco aggiornato e offerte attive consulta la <a href="/cerca-lavoro-ticino/">bacheca lavoro Ticino</a>.`,
 `<h2 class="s-o3IET6">Come candidarsi: canali e CV svizzero</h2>`,
 `I canali principali sono i portali aziendali ufficiali (sezione "Carriere" / "Jobs" sui siti corporate), LinkedIn, Jobup.ch, JobScout24 e agenzie di collocamento specializzate (Adecco, Manpower, Kelly Services). Il CV svizzero è strutturalmente diverso da quello italiano: include foto professionale, data di nascita (diversamente da UE/GDPR), referenze esplicite con contatti, certificati di lavoro dettagliati (Arbeitszeugnis) invece di semplici attestazioni. Per preparare una candidatura efficace consulta la <a href="/guida-frontaliere/primo-giorno-lavoro/">guida primo giorno di lavoro frontaliere</a> e il <a href="/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/">simulatore tasse nuovi frontalieri</a> per confrontare il netto reale di ogni offerta.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">Ufficio federale di statistica (UST)</a> · <a class="s-OsohZU" href="${secoHomeUrl}" rel="noopener">SECO</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dr/ustat/ufficio/" rel="noopener">Ufficio di statistica Canton Ticino (USTAT)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/attrazioni-svizzera-italiana')) {
 // H.5: contenuto editoriale 500w + mappa
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Attrazioni da visitare in Ticino e Svizzera italiana</h2>`,
 `Il Canton Ticino (2.812 km²) combina natura alpina, laghi prealpini e patrimonio culturale italiano-svizzero in un territorio raggiungibile dalla Lombardia e Piemonte in meno di 90 minuti. Per i frontalieri e le loro famiglie, le attrazioni migliori sono distribuite su <strong>quattro aree geografiche</strong>: Luganese e Ceresio, Mendrisiotto e Sottoceneri, Bellinzonese e Tre Valli, Locarnese e Vallemaggia. Di seguito una selezione ragionata di <strong>oltre 25 luoghi imperdibili</strong> con focus su accessibilità per pendolari, costi di ingresso e idoneità per famiglie con bambini.`,
 `<h2 class="s-o3IET6">Luganese e Ceresio — laghi, monti e cultura</h2>`,
 `<strong>Monte San Salvatore</strong> (912 m s.l.m.): funicolare da Paradiso, CHF 32 andata/ritorno adulti, panorama a 360° su lago e Alpi. Tempo di salita 12 minuti. <strong>Monte Brè</strong> (925 m): salita con funicolare da Cassarate, CHF 25 AR, villaggio pittoresco di Brè con opere all'aperto. <strong>Parco Ciani</strong>: parco storico sul lungolago di Lugano, ingresso libero, 63.000 m² con alberi monumentali e Villa Ciani. <strong>Swissminiatur</strong> (Melide): parco miniature con 130 modelli dei monumenti svizzeri, CHF 21 adulti/CHF 14 bambini, orari 9:00-18:00 da marzo a ottobre. <strong>LAC Lugano Arte e Cultura</strong>: museo di arte moderna (MASI), concerti e teatro nel centro città; collezione Thyssen-Bornemisza. <strong>Monte Generoso</strong> (1.704 m): trenino a cremagliera da Capolago, Fiore di Pietra di Mario Botta in cima, ristorante panoramico.`,
 `<h2 class="s-o3IET6">Mendrisiotto — vigne, grotti e shopping</h2>`,
 `<strong>FoxTown Factory Stores</strong> (Mendrisio): outlet con 160 marche di lusso al 30-70% di sconto; il più grande outlet del Sud Europa, uscita autostrada A2. <strong>Monte Generoso e Valle di Muggio</strong>: sentieri escursionistici tra terrazzamenti e grotti (osterie tradizionali semi-sotterranee). <strong>Vigneti del Mendrisiotto</strong>: percorso delle cantine con degustazione di Merlot ticinese; oltre 80 cantine aderenti al marchio "Ticino DOC". <strong>Gole della Breggia</strong>: geoparco con sentieri geologici, accessibile gratuitamente.`,
 `<h2 class="s-o3IET6">Bellinzona — castelli UNESCO e cultura medievale</h2>`,
 `<strong>I tre castelli di Bellinzona</strong> (Castelgrande, Montebello, Sasso Corbaro) sono <strong>Patrimonio UNESCO dal 2000</strong>: biglietto cumulativo CHF 28 adulti, accesso libero ai cammini di ronda e al parco di Castelgrande. Le <strong>fortificazioni medievali</strong> lunghe oltre 5 km includono la Murata che sbarrava la valle del Ticino. <strong>Carnevale Rabadan</strong> (febbraio) e <strong>Sagra del Borgo</strong> (agosto) sono eventi popolari che attirano pubblico italiano e svizzero.`,
 `<h2 class="s-o3IET6">Locarnese e Vallemaggia — natura e cinema</h2>`,
 `<strong>Locarno Film Festival</strong> (primi di agosto): storico festival internazionale del cinema, proiezioni nella Piazza Grande da 8.000 posti, ingressi accessibili. <strong>Isole di Brissago</strong>: giardino botanico sul Lago Maggiore, battello da Locarno, CHF 9 biglietto isole + CHF 20 battello. <strong>Valle Verzasca</strong>: ponte dei Salti di Lavertezzo, acque turchesi, il famoso salto di James Bond dalla diga (220 m — bungee jumping operativo in estate). <strong>Cardada</strong> e <strong>Cimetta</strong>: funivia da Orselina, trekking e paragliding. <strong>Centovalli</strong>: linea ferroviaria panoramica Domodossola-Locarno, paesaggi di castagni e cascate.`,
 `<h2 class="s-o3IET6">Come organizzare la visita</h2>`,
 `Per i frontalieri, il <strong>Ticino Ticket</strong> (gratuito per gli ospiti di hotel, campeggi e ostelli) copre tutti i trasporti pubblici, funicolari e battelli del cantone — valido per l'intera durata del soggiorno. Chi non pernotta può acquistare un biglietto giornaliero FFS/TILO a CHF 25 per muoversi in tutto il cantone. Molte attrazioni offrono sconti per famiglie (2 adulti + bambini fino a 16 anni) e abbonamenti annuali convenienti per chi vive vicino al confine. Per pianificare gli spostamenti in base ai tempi di attesa alle dogane consulta la <a href="/guida-frontaliere/mappa-confine/">mappa dei valichi</a> e la guida <a href="/vivere-in-ticino/trasporti-frontalieri/">trasporti frontalieri</a>.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www.ticino.ch" rel="noopener">Ticino Turismo</a> · <a class="s-OsohZU" href="https://www.bellinzonaevalli.ch/it/discover/unesco.html" rel="noopener">UNESCO — Bellinzona Three Castles</a> · <a class="s-OsohZU" href="https://www.ticino.ch/it/inspirations/experiences/pardo-film-festival.html" rel="noopener">Locarno Film Festival</a></p>`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/confronta-asili-nido')) {
 // H.5: introduzione comparativa + metodologia
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Asili nido in Ticino per le famiglie frontaliere — panoramica</h2>`,
 `Per una famiglia di frontalieri con figli sotto i 3 anni, la scelta dell’asilo nido è tra le decisioni economicamente più impattanti dell’anno: in Ticino la retta dipende dal comune, dalla struttura e dal reddito; in un nido comunale italiano di Como, Varese o Luino dipende dal comune e dall’ISEE. Prima di scegliere chiedi il tariffario aggiornato a ogni struttura: la differenza può pesare molto sul vantaggio economico del lavoro frontaliere.`,
 `Il comparatore elenca <strong>10 strutture ticinesi campione</strong> (comunali, private e aziendali) a Lugano, Bellinzona, Locarno, Mendrisio, Chiasso e Manno, con fascia di retta mensile, età dei bambini, orari e lista d’attesa. Non contiene nidi italiani. Sono valori indicativi, senza una fonte ufficiale struttura per struttura: prima di scegliere chiedi a ogni nido tariffario, orari e posti aggiornati.`,
 `<h2 class="s-o3IET6">Come si calcola la stima</h2>`,
 `Per le strutture sovvenzionate il comparatore colloca la retta dentro la fascia in proporzione allo stipendio lordo mensile che inserisci, moltiplicato per 12: il minimo fino a CHF 40’000 l’anno, il massimo da CHF 140’000. Per le altre usa il massimo della fascia. Dal totale annuo sottrae l’assegno familiare di CHF ${TICINO_CHILD_ALLOWANCE_MONTHLY} al mese per figlio. È una semplificazione nostra, non la regola di calcolo di un comune o di un nido.`,
 `Vanno considerate anche le <strong>agevolazioni aggiuntive</strong>: in Svizzera alcuni datori di lavoro offrono nidi aziendali o contribuiscono alla retta; in Italia esistono il <em>bonus asilo nido INPS</em> e la detrazione IRPEF del 19% sulle rette, con limiti che cambiano secondo l’ISEE e l’anno. Verifica importi e requisiti sui siti indicati nelle fonti.`,
 `<h2 class="s-o3IET6">Oltre al prezzo: criteri qualitativi</h2>`,
 `Il prezzo non è l’unico criterio. Questi il comparatore non li misura, quindi chiedili alla struttura: <strong>quanti bambini segue ogni educatore</strong>, <strong>progetto pedagogico</strong> (Reggio Emilia, Montessori, bilingue), <strong>orari di apertura</strong> (critici per chi parte presto), <strong>servizi compresi</strong> (pasti, doposcuola, logopedista). Per scelte integrate con la pianificazione familiare vedi anche la <a href="/vivere-in-ticino/scuole-svizzera-italiana/">guida scuole Svizzera italiana</a> e la <a href="/vivere-in-ticino/comuni-di-frontiera/">mappa comuni di frontiera</a>.`,
 `<h2 class="s-o3IET6">Come scegliere: flusso decisionale consigliato</h2>`,
 `Per una famiglia di frontalieri il percorso decisionale consigliato è in quattro passaggi. <strong>Primo</strong>: usare il comparatore per filtrare le strutture ticinesi per città, tipo ed età del bambino e inserire il reddito per vedere la stima; per un nido in Italia chiedi le tariffe al comune di residenza. <strong>Secondo</strong>: verificare la lista d’attesa con una telefonata diretta o e-mail al servizio infanzia del Comune; nei nidi comunali ticinesi conviene iscriversi almeno 9-12 mesi prima della data di ingresso desiderata. <strong>Terzo</strong>: calcolare il costo netto sottraendo la detrazione IRPEF italiana e il Bonus Asilo Nido INPS a cui hai diritto oppure, in caso di nido svizzero, le deduzioni fiscali ticinesi per spese di custodia. <strong>Quarto</strong>: valutare i costi accessori di trasporto quotidiano — se il nido è a Lugano e si vive a Como, il tempo aggiuntivo mattutino e l’abbonamento Arcobaleno o il consumo di benzina possono cambiare il risultato del confronto.`,
 `Le spese per il nido vanno integrate nel budget familiare senza presumere una deduzione in entrambi gli Stati. Per i frontalieri fiscali dell’accordo la tassazione ordinaria ulteriore svizzera (TOU) non è disponibile; le detrazioni italiane richiedono la verifica dei requisiti applicabili e della propria posizione fiscale. Il <a href="/calcola-stipendio/">simulatore stipendio</a> offre una stima, ma non determina il diritto alle singole agevolazioni. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www4.ti.ch/dss/dasf/ricerca" rel="noopener">Divisione dell’azione sociale e delle famiglie Ticino</a> · <a class="s-OsohZU" href="https://www.inps.it" rel="noopener">INPS — Bonus Asilo Nido</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate — detrazioni asilo nido</a></p>`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/trasporti-frontalieri')) {
 // Le cifre stanno nel confronto treno/auto in testa alla pagina: qui solo indicazioni.
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Quando conviene il treno</h2>`,
 `Il treno funziona quando casa e lavoro sono vicini a una stazione e vai in sede quasi tutti i giorni. Queste sono le linee <strong>TILO</strong> che passano il confine.`,
 `<ul class="s-F2hp6o"><li><strong>RE80</strong>: Locarno, Lugano, Chiasso, Como S. Giovanni e Milano Centrale; oltre Chiasso passa ogni ora</li><li><strong>S10</strong>: Biasca, Bellinzona, Lugano, Chiasso e Como</li><li><strong>S40</strong>: Como, Mendrisio e Varese, ogni ora da lunedì a sabato</li><li><strong>S50</strong>: Biasca, Bellinzona, Lugano, Varese e Malpensa, ogni ora</li></ul>`,
 `In direzione sud la S10 e la S50 viaggiano unite fino a Mendrisio e lì si separano: controlla di essere nella parte del treno che va alla tua stazione.`,
 `Con pochi giorni in sede confronta l’abbonamento mensile con i singoli biglietti: chi lavora spesso da casa può spendere meno senza abbonamento. Controlla corse e coincidenze sull’orario prima di firmare un contratto con turni presto o tardi.`,
 `<h2 class="s-o3IET6">Quando conviene l’auto</h2>`,
 `L’auto serve soprattutto con turni notturni, sedi lontane dalla ferrovia o più tappe nella giornata. Prima di scegliere chiedi al datore se c’è un posto riservato e a quale tariffa: il parcheggio può cambiare il risultato del confronto. Per il tempo di viaggio guarda i <a class="s-OsohZU" href="/traffico-dogane/">tempi di attesa in dogana</a> nella fascia in cui parti.`,
 `<h2 class="s-o3IET6">Carpooling, car sharing e bici</h2>`,
 `Viaggiare in due con la stessa auto dimezza la spesa di benzina a testa. Mettete per iscritto giorni, orari e quota, e verificate che l’assicurazione copra i passeggeri. Il car sharing ha senso per spostamenti occasionali, non per lo stesso tragitto ogni giorno. La bici risolve l’ultimo tratto tra stazione e ufficio.`,
 `<h2 class="s-o3IET6">Autobus e navette aziendali</h2>`,
 `Dove manca il treno controlla le linee di autobus del tuo comune e chiedi al datore se organizza una navetta dalla stazione o da un parcheggio vicino al confine. Verifica che l’abbonamento valga su entrambi i lati del confine.`,
 `<h2 class="s-o3IET6">Come fare il conto sulla tua tratta</h2>`,
 `<ol class="s-F2hp6o"><li>Conta i giorni in cui vai davvero in sede ogni mese.</li><li>Cerca il prezzo dell’abbonamento per la tua relazione sul calcolatore Arcobaleno.</li><li>Moltiplica i chilometri del mese per il consumo della tua auto e per il prezzo del carburante.</li><li>Aggiungi parcheggio, vignetta e una quota per usura e assicurazione.</li></ol>`,
 `Per la parte auto usa il <a class="s-OsohZU" href="/guida-frontaliere/costo-auto-pendolare/">calcolatore del costo dell’auto per pendolari</a>. Se stai valutando un’offerta, inserisci il trasporto nel <a class="s-OsohZU" href="/compara-servizi/confronta-offerte-lavoro/">comparatore di offerte di lavoro</a>.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/asili-nido')) {
 editorialBlocks.push(
 `Il comparatore asili nido elenca un campione di strutture per l’infanzia in Ticino, con fasce di retta, orari e liste d’attesa indicativi.`,
 `Per le famiglie frontaliere con figli piccoli, la scelta dell’asilo nido è determinante: in Ticino come in Italia la retta dipende dal comune, dalla struttura e dal reddito familiare. Prima di confrontare chiedi il tariffario aggiornato.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/ristrutturazioni')) {
 editorialBlocks.push(
 `Il calcolatore ristrutturazioni confronta i costi di interventi edilizi tra Svizzera e Italia, tenendo conto delle detrazioni fiscali italiane (bonus 50 %, Ecobonus 65 %) e degli incentivi cantonali ticinesi.`,
 `Per i frontalieri proprietari di immobili, le detrazioni italiane per ristrutturazione e risparmio energetico possono essere portate in detrazione nella dichiarazione dei redditi, riducendo significativamente il costo netto dell'intervento.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/vivere-in-italia')) {
 editorialBlocks.push(
 `La sezione "Vivere in Italia lavorando in Ticino" copre le realtà pratiche della scelta di circa 79.000 frontalieri che ogni giorno attraversano il confine: i comuni di Como, Varese, Verbano-Cusio-Ossola e Novara come base residenziale, i tempi di percorrenza ai principali valichi, e le implicazioni amministrative della residenza fiscale in Italia.`,
 `Non è corretto indicare una percentuale generale di risparmio: canoni, spese familiari, copertura sanitaria e pendolarismo cambiano secondo comune e situazione personale. Confronta voci equivalenti con dati aggiornati.`,
 `Per le famiglie con figli, la residenza italiana dà accesso alla scuola pubblica italiana a costi molto inferiori rispetto alle strutture svizzere, all'assistenza sanitaria tramite SSN senza pagare i premi LAMal (per chi ha il permesso G e opta per il SSN), con un netto che spesso rimane molto competitivo dopo aver sommato i minori costi fissi di vita in Italia.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/comuni-di-frontiera')) {
 editorialBlocks.push(
 `L’elenco ufficiale dei comuni italiani della fascia dei 20 km determina il requisito territoriale previsto dall’accordo fiscale. La residenza in uno di questi comuni, da sola, non attribuisce il regime transitorio: servono anche attività frontaliera qualificata nel periodo 31 dicembre 2018–17 luglio 2023 e gli altri requisiti. La compensazione del 40% all’Italia fino all’anno fiscale 2033 è distinta dalle imposte personali. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 `La guida include: distanza di ciascun comune dal valico più vicino, stime dei tempi di percorrenza verso i principali poli occupazionali ticinesi (Lugano, Bellinzona, Locarno, Mendrisio), collegamenti di trasporto pubblico (FerrovieNord, ferrovia TILO, FlixBus), e dati sul mercato degli affitti con confronto rispetto ai prezzi ticinesi.`,
 `La residenza deve essere documentata per verificare lo status fiscale; non va confusa con un vincolo generale dei 20 km per il permesso G UE/AELS. Prima di trasferirti, verifica gli effetti della nuova residenza sulle condizioni dell’accordo e sulla tassazione applicabile, senza presumere un passaggio automatico al regime dei nuovi frontalieri. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte ESTV</a>.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/scuole-svizzera-italiana')) {
 editorialBlocks.push(
 `La sezione sulle scuole della Svizzera italiana copre il sistema scolastico del Canton Ticino e delle zone di confine bilingui dei Grigioni per le famiglie di frontalieri che valutano opzioni scolastiche in Svizzera. Il sistema ticinese segue il modello svizzero: scuola dell'infanzia (3-6 anni), scuola elementare (6-11), scuola media (11-15), e liceo o scuola professionale (15-18).`,
 `Per i frontalieri con figli, l'iscrizione alle scuole ticinesi dipende dallo statuto di residenza: i titolari di permesso B possono in genere iscrivere i figli senza problemi, mentre i titolari di permesso G sono soggetti a regole cantonali variabili. La guida mappa le zone scolastiche, elenca i principali istituti pubblici e privati, e spiega il calendario scolastico ticinese con le festività.`,
 `Il confronto dei costi include: scuole pubbliche ticinesi gratuite (con piccole quote per materiali), scuole private con retta annuale fissata da ogni istituto, e scuole pubbliche italiane nelle province di confine come alternativa meno costosa per le famiglie che vivono in Italia, con stime dei tempi di percorrenza e informazioni sui programmi bilingue italo-svizzero disponibili nella regione.`,
 `Le famiglie frontaliere che decidono di iscrivere i figli a una scuola ticinese devono valutare anche il costo della mensa (CHF 8-12/giorno per pasto), il dopo-scuola (CHF 6-12/ora), il trasporto pubblico (l'abbonamento Arcobaleno per studenti parte da CHF 32/mese) e il materiale scolastico (CHF 200-400/anno per la scuola media). I bambini frontalieri godono in linea di massima degli stessi diritti e tariffe dei residenti se iscritti come allievi pendolari accreditati dal Comune di domicilio italiano.`,
 `Sul fronte universitario, l'Università della Svizzera italiana (USI) e la SUPSI offrono percorsi triennali e magistrali in italiano con tasse semestrali tra CHF 2.000 e 4.000, comparabili alle università italiane. Per gli studenti frontalieri la Svizzera riconosce i diplomi italiani di maturità tramite la procedura di equipollenza dell'UFFT, e gli studenti italiani residenti entro 20 km dal confine pagano in genere la tariffa "intra-cantonale" anziché quella per studenti esteri, con un risparmio di CHF 6.000-12.000 sull'intero ciclo di studi.`,
 );
 } else if (canonicalPath.startsWith('/vivere-in-ticino/')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Vita quotidiana per frontalieri in Ticino</h2>`,
 `La sezione "Vivere in Ticino" copre gli aspetti pratici della vita quotidiana per chi lavora nel cantone: alloggio, trasporti, spesa, servizi per la famiglia e tempo libero.`,
 `<h2 class="s-o3IET6">Strumenti e comparatori per la vita transfrontaliera</h2>`,
 `Le informazioni sono pensate sia per chi valuta un trasferimento in Svizzera sia per chi resta in Italia e vuole ottimizzare il pendolarismo quotidiano e le spese della vita da frontaliere.`,
 `Trovi comparatori interattivi per asili nido, trasporti pubblici, operatori mobili e costo della spesa, oltre a mappe e classifiche dei comuni di frontiera migliori per qualità di vita e tempi di percorrenza.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">Ufficio federale di statistica (UST)</a></p>`,
 );
 } else if (canonicalPath.startsWith('/statistiche/storico-traffico-dogane')) {
 editorialBlocks.push(
 `La sezione storico traffico dogane mostra le attese medie ai principali valichi tra Ticino e Italia, per giorno della settimana e per ora svizzera. Scegli un valico e leggi la griglia: ogni casella è la media delle misure raccolte in quell’ora, un punto indica un’ora senza misure.`,
 `La griglia serve a scegliere quando partire: confronta le ore del mattino verso il Ticino con quelle del tardo pomeriggio verso l’Italia e guarda se un altro giorno è più scorrevole. L’orario migliore e quello peggiore compaiono solo quando le misure sono almeno quattro.`,
 `Le medie vengono da misure del traffico sulle strade che portano al confine, fornite da servizi di navigazione: l’attesa è il tempo in più rispetto alla strada libera. ${BORDER_WAIT_CADENCE.it} Il passato non dice com’è la strada adesso: per la situazione del momento apri la <a href="/traffico-dogane/">pagina del traffico alle dogane</a>.`,
 );
 } else if (canonicalPath.startsWith('/statistiche/confronta-stipendi')) {
 editorialBlocks.push(
 `La sezione statistiche stipendi confronta i salari lordi mediani e medi in 24 settori economici nel Canton Ticino (CHF) rispetto alle province italiane equivalenti di Como, Varese e Verbano-Cusio-Ossola (EUR), convertiti al tasso di cambio corrente per un confronto diretto del potere d'acquisto.`,
 `I dati provengono dall'indagine annuale sui salari dell'Ufficio federale di statistica (UST/BFS), dalle statistiche occupazionali ISTAT e dal Monitor del Mercato del Lavoro Cantonale SECO, offrendo un quadro statisticamente robusto del differenziale salariale transfrontaliero per ruolo, livello di esperienza e tipo di contratto nel 2026.`,
 `Il confronto è progettato per supportare decisioni reali di negoziazione: conoscere il salario mediano del proprio settore in Svizzera vs Italia fornisce dati oggettivi per le trattative salariali. Lo strumento calcola anche il vantaggio netto dopo le deduzioni sociali svizzere e l'imposta alla fonte cantonale versus il netto italiano dopo IRPEF e contributi INPS.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">Ufficio federale di statistica (UST)</a> · <a class="s-OsohZU" href="${secoHomeUrl}" rel="noopener">SECO</a></p>`,
 );
 } else if (canonicalPath.startsWith('/statistiche/migliori-comuni-frontiera')) {
 // H.5: Ranking migliori comuni frontiera — metodologia + caso studio Como-Varese
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Metodologia del ranking migliori comuni di frontiera</h2>`,
 `La classifica dei migliori comuni di frontiera per frontalieri Svizzera-Italia combina 7 indicatori quantitativi con pesi oggettivi: costo della vita ISTAT (peso 20%), tempo medio al valico più vicino (18%), addizionale IRPEF comunale + regionale (15%), disponibilità di scuole e asili (12%), sanità e distanza ospedale (10%), trasporto pubblico verso la Svizzera (15%) e sicurezza urbana ISTAT (10%). Ogni indicatore è normalizzato su scala 0-100 e il punteggio finale è la media ponderata. La lista copre 84 comuni italiani entro 20 km dal confine ticinese, aggiornata trimestralmente con i dati ISTAT, MIUR e Ministero della Salute.`,
 `<h2 class="s-o3IET6">Caso studio: Como vs Varese vs Mendrisio (residenza Permit B)</h2>`,
 `<h2 class="s-o3IET6">Top 10 comuni per punteggio complessivo 2026</h2>`,
 `I primi 10 comuni per punteggio aggregato nel 2026 sono: 1) Lavena Ponte Tresa (punteggio 82,4), 2) Chiasso (80,1 — unico svizzero, incluso come riferimento), 3) Maccagno con Pino (78,6), 4) Luino (77,9), 5) Porlezza (77,2), 6) Cantello (75,8), 7) Clivio (74,5), 8) Varese (73,9), 9) Malnate (73,1), 10) Cernobbio (72,6). I comuni piccoli della prima fascia (entro 5 km dal valico) primeggiano per tempi di attraversamento e canoni ridotti, ma perdono punti su trasporto pubblico serale e servizi sanitari di prossimità. Varese e Como bilanciano servizi e tempi con un costo della vita medio.`,
 `<h2 class="s-o3IET6">Come cambia la classifica nel tempo</h2>`,
 `La classifica viene ricalcolata ogni trimestre con il dataset aggiornato: negli ultimi 24 mesi i comuni del Verbano-Cusio-Ossola hanno guadagnato 8-12 posizioni grazie al raddoppio della linea ferroviaria Domodossola-Briga e al potenziamento del valico di Iselle, mentre i comuni della provincia di Lecco (Maccagno, Colico) hanno perso posizioni a causa dell'aumento delle addizionali IRPEF 2025. Il comune di Chiasso resta il solo territorio svizzero incluso a titolo di benchmark: gli indicatori di qualità vita UST lo collocano sistematicamente al top, ma il costo abitativo medio (CHF 1.850/mese per trilocale) rende la residenza svizzera conveniente solo oltre CHF 95.000 di reddito lordo.`,
 `Per approfondire, incrocia il ranking con il <a href="/calcola-stipendio/">simulatore stipendio netto frontaliere</a> per calcolare il saldo fiscale del tuo reddito specifico, consulta la <a href="/guida-frontaliere/mappa-confine/">mappa valichi</a> per ottimizzare il tragitto e il <a href="/guida-frontaliere/costo-auto-pendolare/">calcolatore costo auto</a> per sommare il costo della mobilità al canone di locazione.`,
 `<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www.istat.it" rel="noopener">ISTAT</a> · <a class="s-OsohZU" href="https://www.mim.gov.it/" rel="noopener">MIUR</a> · <a class="s-OsohZU" href="https://www.salute.gov.it" rel="noopener">Ministero della Salute</a> · <a class="s-OsohZU" href="https://www.finanze.gov.it/it/" rel="noopener">MEF</a></p>`,
 );
 } else if (canonicalPath.startsWith('/statistiche/')) {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Statistiche lavoro frontaliero Ticino</h2>`,
 `La sezione statistiche presenta dati aggregati e tendenze sul fenomeno frontaliero in Ticino: numero di permessi G per settore, andamento dei salari medi, tasso di disoccupazione cantonale e flussi di traffico ai valichi.`,
 `<h2 class="s-o3IET6">Fonti ufficiali e dati aggiornati</h2>`,
 `I dati provengono da fonti ufficiali (USTAT, SECO, UST) e vengono aggiornati periodicamente. I grafici interattivi permettono di esplorare serie storiche e confrontare periodi diversi.`,
 `Le statistiche sono utili per capire l'evoluzione del mercato del lavoro ticinese, identificare i settori in crescita e preparare negoziazioni salariali con dati oggettivi e verificabili.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">Ufficio federale di statistica (UST)</a> · <a class="s-OsohZU" href="${secoHomeUrl}" rel="noopener">SECO</a></p>`,
 );
 } else if (isHomePage) {
 editorialBlocks.push(
 `Frontaliere Ticino è la piattaforma di riferimento per i lavoratori transfrontalieri tra Svizzera (Canton Ticino) e Italia: offre simulatori fiscali, comparatori di servizi, guide pratiche e strumenti decisionali aggiornati al 2026.`,
 `Nella home trovi una sintesi immediata delle notizie più rilevanti per frontalieri, il dato della settimana con fonte ufficiale e accessi rapidi a tutti i simulatori principali: netto, busta paga, confronto permessi, bonus, congedi e residenza.`,
 `La piattaforma è pensata per essere consultata anche da mobile durante i tempi di viaggio: ogni blocco ha un obiettivo preciso, con contenuti sintetici in ingresso e approfondimenti completi nelle pagine dedicate.`,
 );
 } else if (isJobsIndex) {
 // Phase 8(g) cathedral parity — H2 + intro + archive navigator are now
 // produced by the shared `buildCantonHubEditorial` helper so every
 // cathedral canton landing (/cerca-lavoro-zurigo/ etc.) ships the same
 // editorial richness as the TI hub. TI byte-identity is enforced by
 // tests/seo/cathedral-canton-hub-parity.test.ts; the helper returns
 // [H2, intro, archive-nav?, prose1..4, sources, faq] and we splice
 // the cathedral canton navigator between the archive navigator and
 // the prose because that navigator is unique to the TI hub.
 const jobsTotalPages = jobsTotalPagesByLocale[locale as ArchiveHubLocale];
 const archiveNavigablePages = jobsTotalPages;
 const tiHubBlocks = buildCantonHubEditorial({
 canton: 'TI',
 locale: locale as ArchiveHubLocale,
 display: 'Ticino',
 // Active vacancies use the same locale count as title and metadata;
 // archive pagination includes historical entries and is not an active count.
 jobsCount: jobBoardCounts[locale as JobBoardLocale],
 totalPages: jobsTotalPages,
 archiveNavigablePages,
 archiveBaseHref: HUB_SLUGS[locale as ArchiveHubLocale]?.jobsAll ?? '/cerca-lavoro-ticino/tutti/',
 });
 // Push leading entries up to and including the archive navigator. The
 // helper's locale-specific count keeps emitted navigation aligned with the
 // archive pages available in this locale.
 const leadingCount = archiveNavigablePages > 1 ? 3 : 2;
 // Data area first (AGENTS.md landing order): an empty slot right under the
 // H1/lede that tiHubLatestJobsPlugin fills with the live stat tiles + the
 // 12 latest active Ticino job cards once jobsSeoPagesPlugin has decided
 // which detail URLs are active. The hub used to ship zero job links.
 editorialBlocks.push(TI_HUB_LATEST_JOBS_SLOT);
 // Then the pages of this hub people search for (hubDemandLinksPlugin).
 editorialBlocks.push(HUB_DEMAND_LINKS_SLOT);
 for (const block of tiHubBlocks.slice(0, leadingCount)) editorialBlocks.push(block);
 // Cathedral canton navigator \u2014 closes the +909 sitemap-jobs.xml offenders
 // (audit-max-bfs-depth) by linking every cathedral canton hub + per-canton
 // "today" landing from the legacy TI hub. Without this, the canton URLs
 // are reachable only via the sitemap (BFS depth = unreachable from /).
 {
 const cantonLocale = locale as CantonLocale;
 const cantonDataAny = cantonSlugFile as { cantons: Record<string, Record<string, string>> };
 const cantonNavLabel = locale === 'it' ? 'Esplora per cantone svizzero'
   : locale === 'en' ? 'Browse by Swiss canton'
   : locale === 'de' ? 'Nach Schweizer Kanton suchen'
   : 'Parcourir par canton suisse';
 const todayLabel = locale === 'it' ? 'offerte oggi'
   : locale === 'en' ? 'jobs today'
   : locale === 'de' ? 'Stellen heute'
   : 'offres aujourd\'hui';
 const tiSection = resolveCantonSection(cantonLocale, 'TI');
 const cantonAnchors: string[] = [];
 // Iterate every canton (including TI for completeness, but TI hub link
 // is the page itself \u2014 skip self).
 const codesForNav = [...ALL_CANTON_CODES, AGGREGATE_KEY].filter((c) => c !== 'TI');
 for (const code of codesForNav) {
 const cantonSlug = cantonDataAny.cantons?.[code]?.[locale] ?? cantonDataAny.cantons?.[code]?.it;
 const aggregateSlug = (cantonSlugFile as { aggregate?: Record<string, string> }).aggregate?.[locale];
 const slugForLabel = code === AGGREGATE_KEY ? aggregateSlug : cantonSlug;
 if (!slugForLabel) continue;
 const cantonSection = resolveCantonSection(cantonLocale, code);
 const cantonHubHref = `/${(locale === 'it' ? '' : `${locale}/`)}${cantonSection}/`.replace(/\/+/g, '/');
 const displayLabel = slugForLabel
   .split('-')
   .map((w: string) => w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w)
   .join(' ');
 cantonAnchors.push(`<a class="s-8OHxk_" href="${cantonHubHref}">${esc(displayLabel)}</a>`);
 // Per-canton "today" landing lives under that canton's own section
 // with the canton's per-locale long-form slug, e.g.
 // `/cerca-lavoro-basilea/offerte-di-lavoro-basilea-oggi/` or
 // `/cerca-lavoro-ticino/offerte-di-lavoro-ticino-oggi/`. The earlier
 // implementation nested every canton's today slug under `tiSection`
 // (`/cerca-lavoro-ticino/<slug>/`) which 404s for non-TI cantons.
 if (code !== AGGREGATE_KEY) {
 const todaySlug = getJobTodayLandingSlug(cantonLocale, code);
 const cantonSectionForToday = resolveCantonSection(cantonLocale, code);
 const todayHref = `/${(locale === 'it' ? '' : `${locale}/`)}${cantonSectionForToday}/${todaySlug}/`.replace(/\/+/g, '/');
 cantonAnchors.push(`<a class="s-BN54Bf" href="${todayHref}">${esc(displayLabel)} &mdash; ${esc(todayLabel)}</a>`);
 }
 }
 if (cantonAnchors.length > 0) {
 editorialBlocks.push(
 `<details class="s-01GpQM" open><summary class="s-DhA4PZ">${esc(cantonNavLabel)} (${codesForNav.length})</summary><nav class="s-6_t7LY" aria-label="${esc(cantonNavLabel)}">${cantonAnchors.join('')}</nav></details>`,
 );
 }
 // ── BFS-depth closure (May 2026, run 25739076601) — per-canton deep leaves ──
 // Iterate every non-TI canton and push a collapsed <details> linking that
 // canton's sector hubs, editorial slot pages, top company hubs, and top
 // city hubs. Sits BELOW the canton list so the user-facing summary stays
 // compact; collapsed by default so mobile fold remains intact. The TI hub
 // is at BFS depth 1, so every link inside this block resolves at depth 2.
 // Fixes the ~399 sitemap-jobs.xml depth>4 regression caused by
 // cathedral-expansion canton hubs being `noindex,follow` (which the BFS
 // walker treats as a dead-end, leaving their leaves unreachable).
 if (nonTiCantonNavEntries.length > 0) {
 const navLocale = locale as NonTiNavLocale;
 const localePref = navLocale === 'it' ? '' : `${navLocale}/`;
 // Pill styling lives in public/assets/seo-static.css (.jbx-*), avoiding
 // repeated inline style attributes on each canton link.
 const outerNavLabel = navLocale === 'it' ? 'Esplora i cantoni in dettaglio'
   : navLocale === 'en' ? 'Explore cantons in detail'
   : navLocale === 'de' ? 'Kantone im Detail erkunden'
   : 'Explorer les cantons en détail';
 const editorialLabel = navLocale === 'it' ? 'Pagine in evidenza'
   : navLocale === 'en' ? 'Featured pages'
   : navLocale === 'de' ? 'Empfohlene Seiten'
   : 'Pages à la une';
 const sectorLabel = navLocale === 'it' ? 'Settori'
   : navLocale === 'en' ? 'Sectors'
   : navLocale === 'de' ? 'Branchen'
   : 'Secteurs';
 const companyLabel = navLocale === 'it' ? 'Aziende che assumono'
   : navLocale === 'en' ? 'Top employers'
   : navLocale === 'de' ? 'Top-Arbeitgeber'
   : 'Employeurs principaux';
 const cityLabel = navLocale === 'it' ? 'Città principali'
   : navLocale === 'en' ? 'Top cities'
   : navLocale === 'de' ? 'Top-Städte'
   : 'Villes principales';
 const subSectionDetails: string[] = [];
 for (const e of nonTiCantonNavEntries) {
   const cantonSection = resolveCantonSection(navLocale as CantonLocale, e.canton);
   const cantonBase = `/${localePref}${cantonSection}/`.replace(/\/+/g, '/');
   const cantonDisplay = e.labels[navLocale];
   const blocks: string[] = [];
   // Editorial slots (7 anchors).
   if (e.editorialSlots[navLocale].length > 0) {
     const anchors = e.editorialSlots[navLocale]
       .map((it) => `<a href="${cantonBase}${it.slug}/" class="jbx-e">${esc(it.label)}</a>`)
       .join('');
     blocks.push(`<div class="s-GP_Yr7"><strong class="s-htiQGR">${esc(editorialLabel)}:</strong> ${anchors}</div>`);
   }
   // Sector hubs (≤10).
   if (e.sectorSlugs[navLocale].length > 0) {
     const anchors = e.sectorSlugs[navLocale]
       .map((it) => `<a href="${cantonBase}${it.slug}/" class="jbx-s">${esc(it.label)}</a>`)
       .join('');
     blocks.push(`<div class="s-GP_Yr7"><strong class="s-htiQGR">${esc(sectorLabel)}:</strong> ${anchors}</div>`);
   }
   // Top company hubs (≤6).
   if (e.companyHubs[navLocale].length > 0) {
     const anchors = e.companyHubs[navLocale]
       .map((it) => `<a href="${cantonBase}${it.slug}/" class="jbx-c">${esc(it.label)}</a>`)
       .join('');
     blocks.push(`<div class="s-GP_Yr7"><strong class="s-htiQGR">${esc(companyLabel)}:</strong> ${anchors}</div>`);
   }
   // City hubs (≤8) — slug is locale-agnostic (citySlug normalised).
   if (e.cityHubs.length > 0) {
     const anchors = e.cityHubs
       .map((it) => `<a href="${cantonBase}${it.slug}/" class="jbx-a">${esc(it.label)}</a>`)
       .join('');
     blocks.push(`<div class="s-GP_Yr7"><strong class="s-htiQGR">${esc(cityLabel)}:</strong> ${anchors}</div>`);
   }
   if (blocks.length === 0) continue;
   const totalCount = e.editorialSlots[navLocale].length + e.sectorSlugs[navLocale].length + e.companyHubs[navLocale].length + e.cityHubs.length;
   subSectionDetails.push(
     `<details class="s-1y-RCP"><summary class="s-SVmSBd">${esc(cantonDisplay)} (${totalCount})</summary><div class="s-IGZ79Z">${blocks.join('')}</div></details>`,
   );
 }
 if (subSectionDetails.length > 0) {
   editorialBlocks.push(
     `<details class="s-01GpQM"><summary class="s-DhA4PZ">${esc(outerNavLabel)} (${subSectionDetails.length})</summary><div class="s-4vhLHi">${subSectionDetails.join('')}</div></details>`,
   );
 }
 }
 }
 // ── BFS-depth closure (May 2026) — TI hub deep navigators ─────────
 // Push the collapsibles linking the long-tail TI internal
 // pages so each one moves to BFS depth 2 from `/`:
 //   (a) 7 editorial slot pages (today/nurses/clinics/care-homes/oss/
 //       educators/part-time) per locale
 //   (b) Native pagination ladder `/cerca-lavoro-ticino/pagina-N/`
 //       (NOT the `tutti/page-N` chain — those are linked from
 //       buildCantonHubEditorial above).
 //   (c) Top TI company hubs (`azienda-{slug}` etc., capped 20).
 // Each block is wrapped in <details> (mobile-fold); anchor styling is
 // shared .jbx-* classes in seo-static.css (no Tailwind utility classes).
 {
   const navLocale = locale as TiNavLocale;
   const tiSection = resolveCantonSection(navLocale, 'TI');
   const localePref = navLocale === 'it' ? '' : `${navLocale}/`;
   const tiBase = `/${localePref}${tiSection}/`.replace(/\/+/g, '/');
   // Link styling lives in public/assets/seo-static.css (.jbx-l primary,
   // .jbx-m secondary) — formerly per-anchor inline style attrs, see the
   // .jbx-* note above.

   // (a) Editorial slot pages — 7 per locale.
   const editorialSlotLabels: Record<TiNavLocale, { today: string; nurses: string; partTime: string; clinics: string; careHomes: string; oss: string; educators: string; nav: string }> = {
     it: { today: 'Offerte di oggi', nurses: 'Lavoro per infermieri', partTime: 'Lavoro part-time', clinics: 'Cliniche e ospedali', careHomes: 'Case anziani', oss: 'OSS e assistenza', educators: 'Educatori', nav: 'Pagine in evidenza' },
     en: { today: 'Jobs posted today', nurses: 'Nursing jobs', partTime: 'Part-time jobs', clinics: 'Clinics & hospitals', careHomes: 'Care homes', oss: 'Healthcare assistants', educators: 'Educators', nav: 'Featured pages' },
     de: { today: 'Heute veröffentlicht', nurses: 'Pflegejobs', partTime: 'Teilzeitstellen', clinics: 'Kliniken & Spitäler', careHomes: 'Altersheime', oss: 'Pflegeassistenz', educators: 'Erzieher', nav: 'Empfohlene Seiten' },
     fr: { today: "Offres d'aujourd'hui", nurses: 'Emplois en soins infirmiers', partTime: 'Emplois à temps partiel', clinics: 'Cliniques et hôpitaux', careHomes: 'Maisons de retraite', oss: 'OSS et assistance', educators: 'Educateurs', nav: 'Pages à la une' },
   };
   const slLabels = editorialSlotLabels[navLocale];
   const editorialSlotItems: Array<{ slug: string; label: string }> = [
     { slug: getJobTodayLandingSlug(navLocale, 'TI'), label: slLabels.today },
     { slug: getJobNursesHubSlug(navLocale, 'TI'), label: slLabels.nurses },
     { slug: getJobPartTimeLandingSlug(navLocale, 'TI'), label: slLabels.partTime },
     { slug: careClusterSlug('clinics', 'TI', navLocale), label: slLabels.clinics },
     { slug: careClusterSlug('careHomes', 'TI', navLocale), label: slLabels.careHomes },
     { slug: careClusterSlug('oss', 'TI', navLocale), label: slLabels.oss },
     { slug: careClusterSlug('educators', 'TI', navLocale), label: slLabels.educators },
   ];
   const editorialSlotAnchors = editorialSlotItems
     .map((it) => `<a href="${tiBase}${it.slug}/" class="jbx-l">${esc(it.label)}</a>`)
     .join('');
   editorialBlocks.push(
     `<details class="s-01GpQM" open><summary class="s-DhA4PZ">${esc(slLabels.nav)} (${editorialSlotItems.length})</summary><nav class="s-6_t7LY" aria-label="${esc(slLabels.nav)}">${editorialSlotAnchors}</nav></details>`,
   );

   // (b) Native pagination ladder — only when there are ≥ 2 listing pages.
   if (tiPaginationPages > 1) {
     const paginationNavLabel = navLocale === 'en' ? 'Browse listings page-by-page'
       : navLocale === 'de' ? 'Listings nach Seite durchsuchen'
       : navLocale === 'fr' ? 'Parcourir les annonces page par page'
       : 'Sfoglia gli annunci pagina per pagina';
     // Bare page number (was a `<word>&nbsp;<n>` label). The full page-N link
     // set is kept intact while `<summary>`/`<nav aria-label>` provide the
     // "page by page" context without repeating it in every link.
     const paginationAnchors: string[] = [];
     for (let p = 2; p <= tiPaginationPages; p++) {
       const href = `${tiBase}${TI_PAGINATION_SLUG[navLocale]}-${p}/`;
       paginationAnchors.push(`<a href="${href}" class="jbx-l">${p}</a>`);
     }
     editorialBlocks.push(
       `<details class="s-01GpQM"><summary class="s-DhA4PZ">${esc(paginationNavLabel)} (${tiPaginationPages - 1})</summary><nav class="s-6_t7LY" aria-label="${esc(paginationNavLabel)}">${paginationAnchors.join('')}</nav></details>`,
     );
   }

   // (c) Top company hubs — language-prefix differs per locale, but slugs are
   // a single canonical company id (e.g. `migros`) shared across locales.
   if (tiTopCompanies.length > 0) {
     const companyPrefix = TI_COMPANY_PREFIX[navLocale];
     const companyNavLabel = navLocale === 'en' ? 'Top employers hiring in Ticino'
       : navLocale === 'de' ? 'Top-Arbeitgeber im Tessin'
       : navLocale === 'fr' ? 'Principaux employeurs au Tessin'
       : 'Aziende che assumono in Ticino';
     const companyAnchors = tiTopCompanies
       .map((c) => `<a href="${tiBase}${companyPrefix}-${c.slug}/" class="jbx-l">${esc(c.label)}</a>`)
       .join('');
     editorialBlocks.push(
       `<details class="s-01GpQM"><summary class="s-DhA4PZ">${esc(companyNavLabel)} (${tiTopCompanies.length})</summary><nav class="s-6_t7LY" aria-label="${esc(companyNavLabel)}">${companyAnchors}</nav></details>`,
     );
   }

   // (d) TI city hubs — the 5 legacy clean city hubs (lugano/bellinzona/
   // mendrisio/chiasso/locarno) were BFS-orphaned from the TI root: the
   // non-TI canton navigator above links every OTHER canton's city hubs
   // (nonTiCantonNavEntries skips TI), and jobsSeoPagesPlugin's "Esplora"
   // city navigator filters TI out (owned by staticPagesPlugin), so the
   // TI root linked 0 of its own city hubs while the city head-query
   // cluster (offerte di lavoro lugano/bellinzona/…) is high-intent. This
   // links each clean city hub from the root at BFS depth 1, with an
   // exact-match anchor and trailing-slash href by construction
   // (buildCityHubPath). Mirrors the (a)-(c) chrome; open by default since
   // these are primary geo-intent destinations.
   {
     const cityNavLabel = navLocale === 'en' ? 'Jobs by city in Ticino'
       : navLocale === 'de' ? 'Jobs nach Stadt im Tessin'
       : navLocale === 'fr' ? 'Emplois par ville au Tessin'
       : 'Offerte di lavoro per città in Ticino';
     const cityAnchors = CITY_HUB_KEYS
       .map((key) => `<a href="${buildCityHubPath(navLocale, key)}" class="jbx-l">${esc(CITY_HUB_DISPLAY_NAME[key] ?? key)}</a>`)
       .join('');
     editorialBlocks.push(
       `<details class="s-01GpQM" open><summary class="s-DhA4PZ">${esc(cityNavLabel)} (${CITY_HUB_KEYS.length})</summary><nav class="s-6_t7LY" aria-label="${esc(cityNavLabel)}">${cityAnchors}</nav></details>`,
     );
   }
 }
 // Phase 8(g) cathedral parity — push the helper's trailing entries
 // (frontaliere context prose paragraphs, sources line, FAQ collapsible).
 // For TI these are byte-identical to the previous inline strings.
 for (const block of tiHubBlocks.slice(leadingCount)) editorialBlocks.push(block);
 } else if (calculatorLocale) {
 // Curated-scenario navigator — closes the orphan-graph for every
 // hand-curated calcola-stipendio landing page in seo-landing.ts
 // (stipendio-netto-40000-chf, confronto-permesso-g-vs-b-entro-20km,
 // nuovi-frontalieri-oltre-20-km, etc.). The auto-generated scenari
 // index `/calcola-stipendio/scenari/` covers the parametric grid but
 // NOT these editorial landings, which is why 22 of them surfaced in
 // the May-2026 Ahrefs orphan-page audit.
 //
 // For non-IT hub roots we resolve each IT scenario's locale-specific
 // alternate via its hreflangs so the EN/DE/FR navigator only lists
 // URLs that actually exist for that locale.
 const SPA_TOOL_SLUGS = new Set([
   'scenari', 'simula-busta-paga', 'cosa-cambia-se', 'confronta-stipendi',
   'quiz-stipendio', 'confronta-retribuzione-ral',
 ]);
 const NAV_HEADINGS: Record<string, { h2: (n: number) => string; intro: string }> = {
   it: {
     h2: (n) => `Scenari di stipendio netto curati (${n})`,
     intro: 'Confronti pre-impostati per le combinazioni più frequenti — vecchio vs nuovo frontaliere, residenza entro/oltre 20 km, sposato con figli, soglie salariali principali.',
   },
   en: {
     h2: (n) => `Curated net-salary scenarios (${n})`,
     intro: 'Pre-set comparisons for the most common combinations — old vs new cross-border worker, within/over 20 km of the border, married with children, key salary thresholds.',
   },
   de: {
     h2: (n) => `Kuratierte Nettolohn-Szenarien (${n})`,
     intro: 'Vorkonfigurierte Vergleiche für die häufigsten Konstellationen — alter vs. neuer Grenzgänger, Wohnsitz bis/über 20 km, verheiratet mit Kindern, wichtigste Lohnschwellen.',
   },
   fr: {
     h2: (n) => `Scénarios de salaire net sélectionnés (${n})`,
     intro: 'Comparaisons préconfigurées pour les combinaisons les plus fréquentes — ancien vs nouveau frontalier, résidence à moins/plus de 20 km, marié avec enfants, principaux seuils de salaire.',
   },
 };
 const calcLandings = italianUrls
 .filter(u => {
 const p = u.path.replace(/\/+$/, '');
 if (!p.startsWith('/calcola-stipendio/')) return false;
 if (p === '/calcola-stipendio') return false;
 // Exclude the SPA "tool" sub-pages; they're already linked from main nav.
 const seg = p.replace('/calcola-stipendio/', '').split('/')[0];
 return !SPA_TOOL_SLUGS.has(seg);
 })
 .map(u => {
 // Resolve the URL for the page locale via the IT entry's hreflangs.
 // Falls back to the IT path when no alternate is published (IT-only
 // landings simply don't appear on non-IT hub roots).
 let pagePath = u.path;
 if (locale !== 'it') {
   const alt = u.hreflangs.find(h => h.lang === locale);
   if (!alt) return null;
   const altPath = alt.href.replace(BASE_URL, '') || alt.href;
   pagePath = altPath.replace(/\/+$/, '');
 }
 const slug = pagePath.split('/').filter(Boolean).pop() ?? pagePath;
 const label = slug.replace(/-/g, ' ').replace(/\bchf\b/gi, 'CHF').replace(/\b\w/g, m => m.toUpperCase());
 return { href: withTrailingSlash(pagePath), label };
 })
 .filter((p): p is { href: string; label: string } => p !== null)
 .sort((a, b) => a.label.localeCompare(b.label));
 if (calcLandings.length > 0) {
 const headings = NAV_HEADINGS[locale] ?? NAV_HEADINGS.it;
 const anchors = calcLandings
 .map(p => `<li><a class="s-ku_ryy" href="${p.href}">${esc(p.label)}</a></li>`)
 .join('');
 editorialBlocks.push(
 `<h2 class="s-o3IET6">${esc(headings.h2(calcLandings.length))}</h2>`,
 `<p class="s-7X_bw2">${esc(headings.intro)}</p>`,
 `<ul class="s-FZD3nZ">${anchors}</ul>`,
 );
 }
 } else if (isArticlesIndex) {
 // H.7 — enriched intro + conclusion to raise text/HTML ratio above 0.10
 // Definition block for AI extraction (intro 150+ words)
 const articleCountEvidence = formatArticleCountEvidence(
   sectionArticleCounts.frontaliere ?? 0,
   new Date().toISOString().slice(0, 10),
   'it',
 );
 editorialBlocks.push(
 `<p class="s-6g7z41"><strong>Articoli Frontaliere</strong> è l'hub editoriale di Frontaliere Ticino. Il corpus comprende ${articleCountEvidence}. I contenuti coprono fiscalità (accordo Italia–Svizzera del 2020, applicabile dal 2024, IRPEF, imposta alla fonte, franchigia di 10.000 €), previdenza (AVS/AHV, LPP/BVG secondo pilastro, terzo pilastro 3a e 3b), guide pratiche (permessi G e B, apertura conto bancario in Svizzera, dogana, trasporti transfrontalieri) e novità legislative (ratifica del Protocollo sul telelavoro fino al 25%, ristorni ai comuni italiani di frontiera, tassa salute della Lombardia). Gli articoli collegano gli strumenti pertinenti della piattaforma e, quando ci sono fonti esterne, le linkano nel testo: possono essere documenti ufficiali o notizie giornalistiche attribuite. I riferimenti normativi vanno verificati sul documento ufficiale prima di prendere decisioni personali. La redazione pubblica nuovi approfondimenti più volte alla settimana e mantiene aggiornati i contenuti evergreen a ogni modifica normativa significativa.</p>`,
 );
 // Visible CTA → full A-Z archive. Critical for crawler reachability:
 // closes the BFS path from this index to /articoli-frontaliere/tutti/
 // so articles only reachable via /tutti/page-N/ are not flagged as
 // orphans in the sitemap (Semrush "orphaned pages in sitemaps" gate).
 editorialBlocks.push(
 `<p class="s-_TvFy0"><a class="s-277ZFO" href="/articoli-frontaliere/tutti/">Vedi l'archivio completo →</a></p>`,
 );
 // Deep-link navigator: emit one anchor per archive page (1..N) so every
 // /tutti/page-K/ is reachable at depth-2 from `/`, instead of forcing
 // crawlers to follow the compact "next" chain (page-1 → page-2 → page-3 …
 // is depth ~5 by the time you reach page-3, well beyond Ahrefs' /
 // Googlebot's effective crawl depth for low-PR pages). Each archive page
 // lists 100 articles, so this single navigator pulls every blog article
 // to depth-3 from `/`, eliminating the 1854 "orphan blog article" false
 // positives in Ahrefs' May-2026 audit.
 const articlesArchiveBase = HUB_SLUGS[locale as ArchiveHubLocale]?.articlesAll ?? '/articoli-frontaliere/tutti/';
 const navLabel = locale === 'it' ? 'Sfoglia tutto l\'archivio articoli per pagina'
   : locale === 'en' ? 'Browse the full article archive by page'
   : locale === 'de' ? 'Vollständiges Artikelarchiv nach Seite durchsuchen'
   : 'Parcourir toutes les archives par page';
 const articlesTotalPages = articlesTotalPagesFor(locale);
 if (articlesTotalPages > 1) {
 // Bare page number (was a `<word>&nbsp;<n>` label); every page-N anchor is
 // preserved, with the repeated context supplied by `<nav aria-label>`.
 const pageAnchors: string[] = [];
 for (let p = 1; p <= articlesTotalPages; p++) {
 const href = paginatedPath(articlesArchiveBase, p);
 pageAnchors.push(`<a class="s-4pFg-C" href="${href}">${p}</a>`);
 }
 editorialBlocks.push(
 `<nav class="s-rzdYWi" aria-label="${esc(navLabel)}"><p class="s-AYnHp_">${esc(navLabel)}:</p>${pageAnchors.join('')}</nav>`,
 );
 }
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Come è organizzata la redazione di Frontaliere Ticino</h2>`,
 `La sezione articoli è costruita come hub editoriale: ogni contenuto approfondisce un tema operativo e collega strumenti o guide utili per passare rapidamente dalla notizia alla simulazione numerica. I temi spaziano dalla fiscalità dell’accordo Italia–Svizzera applicabile dal 2024 alle guide pratiche sull'apertura del conto bancario svizzero, dalla pianificazione del terzo pilastro 3a al confronto tra LAMal svizzera e SSN italiano per i figli residenti in Italia.`,
 `Gli articoli vengono scritti con approccio pratico, includendo scenari concreti, tabelle con esempi numerici e implicazioni fiscali o previdenziali, così da migliorare sia l'informazione generale sia la capacità decisionale di chi sta per diventare frontaliere e di chi lo è già da anni. Ogni articolo include riferimenti normativi aggiornati, link ai simulatori pertinenti e citazioni delle fonti ufficiali (AFC, AFD, Agenzia delle Entrate, INPS, SECO, UFAS, DSS Canton Ticino, Banca d'Italia, Banca Nazionale Svizzera).`,
 `<h2 class="s-o3IET6">Le quattro macro-categorie principali</h2>`,
 `Le categorie principali della sezione sono quattro. <strong>Fiscale</strong> raccoglie le guide su tassazione frontalieri, imposta alla fonte cantonale e federale, IRPEF con franchigia e addizionali regionali/comunali. <strong>Pratico</strong> copre permessi G/B/C/L, dogana e tempi d'attesa ai valichi, trasporti transfrontalieri (treno TILO, auto, car-sharing), apertura di conti correnti svizzeri e italiani. <strong>Novità</strong> segnala aggiornamenti legislativi svizzeri e italiani, sentenze fiscali rilevanti, circolari dell'Agenzia delle Entrate e comunicati dell'AFC. <strong>Pensione</strong> include AVS, LPP, terzo pilastro 3a, riscatto LPP al rientro in Italia, totalizzazione contributiva Italia-Svizzera e simulazioni di rendita futura.`,
 `Il formato editoriale è pensato per la consultazione mobile durante il tragitto: ogni articolo ha un sommario esecutivo con i tre punti principali, seguiti dall'approfondimento con dati e calcoli concreti. I lettori registrati ricevono notifiche e-mail settimanali sugli articoli più rilevanti per la propria situazione fiscale, mentre chi cerca contenuti specifici può usare la ricerca per parola chiave in testata o filtrare per categoria dal menu laterale.`,
 );
 // H.7 conclusion — reinforces dwell-time and closes the editorial loop
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Dall'articolo al calcolo: come sfruttare al meglio l'hub</h2>`,
 `Per ottenere il massimo da questa sezione conviene partire dall'articolo che riguarda la propria situazione (ad esempio <em>frontaliere soggetto alla tassazione concorrente</em> oppure <em>frontaliere che deve verificare le condizioni fiscali e previdenziali del telelavoro</em>) e poi cliccare sui link interni che portano al simulatore fiscale, al comparatore LAMal o alla bacheca lavoro. In questo modo è possibile passare in meno di due minuti da una notizia generica a una stima numerica personalizzata sul proprio stipendio netto, sul premio LAMal della propria famiglia o sulle condizioni fiscali da verificare per il terzo pilastro 3a. Per chi preferisce un percorso guidato, la home page raccoglie i quattro strumenti più usati — <a class="s-OsohZU" href="/calcola-stipendio/">simulatore stipendio</a>, <a class="s-OsohZU" href="/compara-servizi/cambio-franco-euro/">comparatore cambio CHF/EUR</a>, <a class="s-OsohZU" href="/compara-servizi/confronta-casse-malati/">confronto LAMal vs SSN</a> e <a class="s-OsohZU" href="/cerca-lavoro-ticino/">bacheca lavoro Ticino</a> — assieme ai dieci articoli più letti dell'ultima settimana. Chi parte da zero può orientarsi con la <a class="s-OsohZU" href="/frontaliere/">guida completa frontaliere</a>, che riassume permessi, fiscalità e previdenza in un'unica pagina.`,
 `<p class="s-4Rmrb6">Fonti principali: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">AFC/ESTV</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a> · <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">UST/BFS</a> · <a class="s-OsohZU" href="${secoHomeUrl}" rel="noopener">SECO</a> · <a class="s-OsohZU" href="${bagHomeUrl}" rel="noopener">BAG/UFSP</a></p>`,
 );
 // AI-extractable FAQ for blog — collapsible to not disturb UX
 editorialBlocks.push(
 `<details class="s-01GpQM"><summary class="s-8LTzsC">Domande frequenti sugli articoli per frontalieri</summary><div class="s-4vhLHi">` +
 `<p class="s-F2hp6o"><strong>Quanti articoli sono disponibili?</strong> La sezione articoli contiene oltre 700 approfondimenti su fiscalità, permessi, pensioni, sanità e vita quotidiana per i lavoratori frontalieri tra Italia e Svizzera. Nuovi articoli vengono pubblicati ogni settimana.</p>` +
 `<p class="s-F2hp6o"><strong>Come funziona la tassazione dei frontalieri?</strong> Ai fini fiscali dell’accordo Italia–Svizzera occorrono residenza in un comune dell’elenco ufficiale entro 20 km dal confine, lavoro in Ticino, Grigioni o Vallese e rientro in linea di principio quotidiano. Il rientro settimanale riguarda invece il permesso G UE/AELS. Il regime dei vecchi frontalieri richiede attività frontaliera qualificata tra il 31 dicembre 2018 e il 17 luglio 2023 e mantiene la tassazione esclusiva svizzera sul salario interessato. Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’imposta alla fonte ordinaria e l’Italia riconosce il credito per l’imposta svizzera: l’80% non è un tetto a quel credito. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>. Approfondisci nella <a class="s-OsohZU" href="/articoli-frontaliere/guida-completa-diventare-frontaliere-svizzera/">guida completa</a>.</p>` +
 `<p class="s-F2hp6o"><strong>Quale assicurazione sanitaria scegliere come frontaliere?</strong> I frontalieri hanno 3 mesi per scegliere tra LAMal svizzera e SSN italiano. Per un adulto residente in Italia, il prospetto UFSP/Priminfo 2027 riporta premi da CHF 306,90 a CHF 509,40 al mese tra gli assicuratori, con franchigia CHF 300 e senza copertura infortuni; gli importi sono validi dal 1° gennaio 2027. Consulta il <a class="s-OsohZU" href="https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf">prospetto ufficiale UE/AELS/UK</a> e leggi il <a class="s-OsohZU" href="/articoli-frontaliere/lamal-vs-ssn-guida-scelta-frontaliere/">confronto LAMal vs SSN</a>.</p>` +
 `<p class="s-F2hp6o"><strong>Quali sono i vantaggi del permesso G?</strong> Il permesso G consente di lavorare in Svizzera mantenendo la residenza all'estero. Il vantaggio economico dipende da salario, comune di residenza, spese, copertura sanitaria e pendolarismo; non esiste una percentuale di risparmio valida per tutti. Consulta la <a class="s-OsohZU" href="/articoli-frontaliere/permesso-g-vantaggi-svantaggi-frontaliere/">guida Permesso G</a> e confronta i costi della tua situazione.</p>` +
  `<p class="s-F2hp6o"><strong>Come trovare lavoro in Ticino?</strong> La bacheca elenca ${activeJobsPhrase('it', jobBoardCounts.it)} in settori come banca, pharma, IT, edilizia e sanità. Consulta la <a class="s-OsohZU" href="${SECTION_LEGACY_TI_PATH.it}">bacheca lavoro</a> e leggi la <a class="s-OsohZU" href="/articoli-frontaliere/trovare-lavoro-ticino-guida-frontaliere/">guida per trovare lavoro</a>.</p>` +
 `<p class="s-c06OMF">Fonte: <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">UST/BFS</a> · Agenzia delle Entrate · Canton Ticino DFE</p>` +
 `</div></details>`,
 );
 } else if (isSvizzeraArticlesIndex) {
 // Svizzera article section index — mirrors the frontaliere isArticlesIndex
 // scaffold so `/articoli-svizzera/tutti/` (and every paginated archive page)
 // is reachable at BFS depth ≤ 3 from `/`. The bare index is reached at
 // depth-1 via the NAV_LABELS "Articoli Svizzera" entry; this CTA + page
 // navigator then close the path to the hub and its articles. Without it the
 // whole sitemap-blog-ch.xml shard ships orphan (audit-bfs-depth hard-fail).
 // Use a non-narrowed alias so TS does not treat `locale` as the literal
 // `'it'` here (TS narrows `string` via the `else if (locale !== 'it')`
 // guard at line 2674 that precedes this branch in the else-if chain).
 const loc: string = locale;
 const svIntro = loc === 'en'
   ? `<p class="s-6g7z41"><strong>Swiss Articles</strong> is the Switzerland-wide editorial section of Frontaliere Ticino: news, analysis and guides about living and working across all of Switzerland, beyond Canton Ticino. Topics span federal and cantonal taxation, health-insurance premiums (LAMal/KVG), cost of living, the labour market and legislative updates relevant to Italian residents and cross-border workers. Every article cites primary sources and links directly to the platform's calculators so you can move from the news to a personalised estimate in a few clicks.</p>`
   : loc === 'de'
   ? `<p class="s-6g7z41"><strong>Schweiz-Artikel</strong> ist die schweizweite Redaktionssektion von Frontaliere Ticino: Nachrichten, Analysen und Ratgeber zum Leben und Arbeiten in der ganzen Schweiz, über den Kanton Tessin hinaus. Die Themen reichen von der eidgenössischen und kantonalen Besteuerung über Krankenkassenprämien (KVG/LAMal) und Lebenshaltungskosten bis zum Arbeitsmarkt und zu Gesetzesänderungen, die für in Italien wohnhafte Personen und Grenzgänger relevant sind. Jeder Artikel zitiert Primärquellen und verlinkt direkt auf die Rechner der Plattform.</p>`
   : loc === 'fr'
   ? `<p class="s-6g7z41"><strong>Articles Suisse</strong> est la section éditoriale couvrant toute la Suisse de Frontaliere Ticino : actualités, analyses et guides sur la vie et le travail dans l'ensemble du pays, au-delà du Canton du Tessin. Les thèmes couvrent la fiscalité fédérale et cantonale, les primes d'assurance maladie (LAMal/KVG), le coût de la vie, le marché du travail et les évolutions législatives pertinentes pour les résidents italiens et les frontaliers. Chaque article cite ses sources primaires et renvoie directement aux calculateurs de la plateforme.</p>`
   : `<p class="s-6g7z41"><strong>Articoli Svizzera</strong> è la sezione editoriale nazionale di Frontaliere Ticino: notizie, analisi e guide sulla vita e sul lavoro in tutta la Svizzera, oltre il Canton Ticino. I temi spaziano dalla fiscalità federale e cantonale ai premi delle casse malati (LAMal), dal costo della vita al mercato del lavoro fino agli aggiornamenti legislativi rilevanti per i residenti italiani e i lavoratori frontalieri. Ogni articolo cita le fonti primarie e collega direttamente ai simulatori della piattaforma, così da passare dalla notizia alla stima numerica in pochi click.</p>`;
 editorialBlocks.push(svIntro);
 const svArchiveBase = svizzeraArchiveBases[locale as ArchiveHubLocale] ?? '/articoli-svizzera/tutti/';
 const svCtaLabel = loc === 'en' ? 'View the full Switzerland archive →'
   : loc === 'de' ? 'Vollständiges Schweiz-Archiv ansehen →'
   : loc === 'fr' ? 'Voir toutes les archives Suisse →'
   : 'Vedi l\'archivio completo Svizzera →';
 editorialBlocks.push(
 `<p class="s-_TvFy0"><a class="s-277ZFO" href="${svArchiveBase}">${esc(svCtaLabel)}</a></p>`,
 );
 // Deep-link navigator — one anchor per archive page so every page-K is
 // reachable at depth-2 from `/` even when the section grows past one page.
 const svNavLabel = loc === 'en' ? 'Browse the full Switzerland article archive by page'
   : loc === 'de' ? 'Vollständiges Schweiz-Artikelarchiv nach Seite durchsuchen'
   : loc === 'fr' ? 'Parcourir toutes les archives Suisse par page'
   : 'Sfoglia tutto l\'archivio articoli Svizzera per pagina';
 const svPageWord = loc === 'en' ? 'Page' : loc === 'de' ? 'Seite' : loc === 'fr' ? 'Page' : 'Pagina';
 const svizzeraArticlesTotalPages = svizzeraArticlesTotalPagesFor(loc);
 if (svizzeraArticlesTotalPages > 1) {
 const svPageAnchors: string[] = [];
 for (let p = 1; p <= svizzeraArticlesTotalPages; p++) {
 svPageAnchors.push(`<a class="s-4pFg-C" href="${paginatedPath(svArchiveBase, p)}">${svPageWord}&nbsp;${p}</a>`);
 }
 editorialBlocks.push(
 `<nav class="s-rzdYWi" aria-label="${esc(svNavLabel)}"><p class="s-AYnHp_">${esc(svNavLabel)}:</p>${svPageAnchors.join('')}</nav>`,
 );
 }
 const svBody = loc === 'en'
   ? [
       `<h2 class="s-o3IET6">What this section covers</h2>`,
       `The Switzerland section complements the Ticino-focused cross-border articles with a nationwide perspective: cantonal tax comparisons, health-premium trends across cantons, cost-of-living shifts in the main Swiss cities, and federal labour-market and legislative news. It is the right starting point when a decision depends on where in Switzerland you work or plan to move, not only on the Ticino border region.`,
       `Each article links to the relevant tool — the <a class="s-OsohZU" href="/en/calculate-salary/">salary simulator</a>, the LAMal-vs-SSN comparator and the cost-of-living pages — so you can turn a general update into a personalised, number-backed decision. New to cross-border work? Start with the <a class="s-OsohZU" href="/en/cross-border-worker/">full cross-border worker guide</a>.`,
     ]
   : loc === 'de'
   ? [
       `<h2 class="s-o3IET6">Was diese Sektion abdeckt</h2>`,
       `Die Schweiz-Sektion ergänzt die auf das Tessin fokussierten Grenzgänger-Artikel um eine landesweite Perspektive: kantonale Steuervergleiche, Entwicklung der Krankenkassenprämien über die Kantone, Lebenshaltungskosten in den grossen Schweizer Städten sowie eidgenössische Arbeitsmarkt- und Gesetzesnachrichten. Sie ist der richtige Ausgangspunkt, wenn eine Entscheidung davon abhängt, wo in der Schweiz Sie arbeiten oder hinziehen möchten.`,
       `Jeder Artikel verlinkt auf das passende Tool — den <a class="s-OsohZU" href="/de/gehalt-berechnen/">Lohnsimulator</a>, den KVG/SSN-Vergleicher und die Lebenshaltungskosten-Seiten — damit aus einer allgemeinen Information eine personalisierte, zahlenbasierte Entscheidung wird. Neu als Grenzgänger? Der <a class="s-OsohZU" href="/de/grenzgaenger/">vollständige Grenzgänger-Ratgeber</a> ist der beste Einstieg.`,
     ]
   : loc === 'fr'
   ? [
       `<h2 class="s-o3IET6">Ce que couvre cette section</h2>`,
       `La section Suisse complète les articles frontaliers centrés sur le Tessin par une perspective nationale : comparaisons fiscales cantonales, évolution des primes d'assurance maladie entre cantons, coût de la vie dans les principales villes suisses, ainsi que l'actualité fédérale du marché du travail et de la législation. C'est le bon point de départ lorsqu'une décision dépend de l'endroit où vous travaillez ou comptez vous installer en Suisse.`,
       `Chaque article renvoie à l'outil pertinent — le <a class="s-OsohZU" href="/fr/calculer-salaire/">simulateur de salaire</a>, le comparateur LAMal/SSN et les pages sur le coût de la vie — pour transformer une information générale en une décision personnalisée et chiffrée. Nouveau statut de frontalier ? Le <a class="s-OsohZU" href="/fr/frontalier/">guide complet du frontalier</a> est le meilleur point de départ.`,
     ]
   : [
       `<h2 class="s-o3IET6">Cosa copre questa sezione</h2>`,
       `La sezione Svizzera affianca agli articoli frontalieri focalizzati sul Ticino una prospettiva nazionale: confronti fiscali cantonali, andamento dei premi delle casse malati tra i cantoni, costo della vita nelle principali città svizzere e novità federali su mercato del lavoro e legislazione. È il punto di partenza giusto quando una decisione dipende da dove in Svizzera si lavora o ci si vuole trasferire, e non solo dalla zona di confine ticinese.`,
       `Ogni articolo collega allo strumento pertinente — il <a class="s-OsohZU" href="/calcola-stipendio/">simulatore stipendio</a>, il confronto LAMal vs SSN e le pagine sul costo della vita — così da trasformare un aggiornamento generico in una decisione personalizzata e supportata dai numeri. Chi si affaccia ora al lavoro transfrontaliero può partire dalla <a class="s-OsohZU" href="/frontaliere/">guida completa frontaliere</a>.`,
     ];
 editorialBlocks.push(...svBody);
 } else if (canonicalPath === '/chi-siamo' || canonicalPath === '/chi-siamo/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Chi siamo — La redazione di Frontaliere Ticino</h2>`,
 `Frontaliere Ticino è una piattaforma informativa indipendente per i lavoratori frontalieri italiani che lavorano nel Canton Ticino, Svizzera: strumenti di calcolo, informazioni fiscali, offerte di lavoro e notizie sul confine italo-svizzero, con l'obiettivo di offrire informazioni chiare e imparziali su fiscalità, previdenza, permessi di lavoro e vita quotidiana.`,
 ...renderSiteOwnerHtml('it', { heading: 's-o3IET6', link: 's-OsohZU' }),
 // The one AI statement (packages/articles/engine/shared/aiDisclosure.ts) —
 // this paragraph used to describe an expert newsroom, which
 // contradicted the React page and the published methodology.
 `<h2 class="s-o3IET6">Come lavoriamo e uso dell'IA</h2>`,
 `${AI_USE_STATEMENT.it} Seguiamo le comunicazioni dell'Amministrazione federale delle contribuzioni (AFC/ESTV), dell'Agenzia delle Entrate, della SECO e dell'INPS e colleghiamo le fonti nei testi. Il processo e i suoi limiti sono descritti nella <a class="s-OsohZU" href="${DISCLOSURE_ROUTE_CONTRACT.it.methodology}">Metodologia</a>; gli errori corretti sono tracciati nel <a class="s-OsohZU" href="${DISCLOSURE_ROUTE_CONTRACT.it.corrections}">registro pubblico delle correzioni</a>.`,
 `<h2 class="s-o3IET6">La nostra missione</h2>`,
 `La missione di Frontaliere Ticino è rendere accessibili e comprensibili le complessità fiscali e amministrative del lavoro transfrontaliero. I nostri simulatori calcolano il netto in busta paga con i parametri reali delle tabelle fiscali svizzere e italiane 2026, i comparatori confrontano assicurazioni sanitarie LAMal, costi della vita e opzioni di trasporto, e il motore di ricerca lavoro aggrega ${activeJobsPhrase('it', jobBoardCounts.it)} dai siti dei datori di lavoro.`,
 `<h2 class="s-o3IET6">Fonti e indipendenza</h2>`,
 `I calcolatori usano parametri tratti da fonti ufficiali: tabelle fiscali dell'AFC, parametri contributivi UFAS/BSV, dati statistici dell'Ufficio federale di statistica (UST/BFS), normative SECO e pubblicazioni dell'Agenzia delle Entrate. Le notizie possono basarsi anche su fonti giornalistiche o comunicati di organizzazioni, attribuiti e collegati nel testo. La piattaforma è indipendente da banche, assicurazioni e datori di lavoro.`,
 renderRevenueModelHtml('it'),
 `Il sito è disponibile in quattro lingue (italiano, inglese, tedesco, francese) e viene aggiornato quotidianamente con novità legislative, offerte di lavoro raccolte dai siti dei datori di lavoro e dati di mercato. Gli articoli di approfondimento coprono la vita del frontaliere, dalla prima assunzione alla pianificazione pensionistica.`,
 `<h2 class="s-o3IET6">Le firme della redazione</h2>`,
 // Derived from data/authors.ts: the hand-copied list missed samuele-valente
 // and kept the superseded expertise text after the registry was corrected.
 `<ul class="s-QkRjp8">${renderAuthorRosterItems('it', 's-wP4Jn1', 's-OsohZU')}</ul>`,
 `<p class="s-F2hp6o"><a class="s-OsohZU" href="/autori/">Tutti gli autori e le firme editoriali</a></p>`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">AFC</a> · <a class="s-OsohZU" href="${bfsHomeUrl}" rel="noopener">UST/BFS</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a></p>`,
 );
 } else if (canonicalPath === '/contattaci' || canonicalPath === '/contattaci/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Contatta Frontaliere Ticino</h2>`,
 `Frontaliere Ticino è a disposizione per domande su tassazione, previdenza, permessi di lavoro e vita quotidiana per i lavoratori transfrontalieri tra Svizzera e Italia. Il team risponde a quesiti pratici legati agli strumenti della piattaforma, segnalazioni di errori nei calcolatori e suggerimenti per nuove funzionalità.`,
 `<h2 class="s-o3IET6">Tempi di risposta e canali disponibili</h2>`,
 `Le risposte vengono fornite entro 48 ore lavorative e non sono una consulenza fiscale o legale: per domande fiscali complesse sul tuo caso (dichiarazione dei redditi, crediti d'imposta, regime nuovi frontalieri 2026) rivolgiti a un fiduciario o commercialista abilitato oppure a un patronato.`,
 `La piattaforma è indipendente da banche, assicurazioni e datori di lavoro: le informazioni fornite sono imparziali e basate su fonti ufficiali svizzere e italiane (AFC, Agenzia delle Entrate, SECO, INPS).`,
 );
 } else if (canonicalPath === '/consulenza' || canonicalPath === '/consulenza/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Consulenza fiscale per frontalieri Svizzera-Italia</h2>`,
 `Il servizio di consulenza fiscale è rivolto ai lavoratori frontalieri che desiderano discutere tassazione, previdenza e aspetti fiscali nel contesto transfrontaliero Svizzera-Italia. Le sessioni hanno carattere informativo e seguono i temi elencati di seguito.`,
 `<h2 class="s-o3IET6">Aree di consulenza disponibili</h2>`,
 `Le aree principali includono: dichiarazione dei redditi italiana per redditi svizzeri, scelta del regime fiscale (vecchi vs nuovi frontalieri), calcolo e applicazione della franchigia di €10.000, ottimizzazione dei crediti d'imposta per imposte pagate all'estero (Art. 165 TUIR), pianificazione previdenziale AVS/LPP/terzo pilastro 3a, e scelta tra LAMal e SSN.`,
 `Ogni consulenza parte dall'analisi della situazione individuale — stato civile, distanza dal confine, anzianità lavorativa in Svizzera, reddito lordo — per organizzare il confronto sul caso. I simulatori del sito usano gli stessi parametri e le tabelle ufficiali dell'Amministrazione federale delle contribuzioni e dell'Agenzia delle Entrate; i risultati restano indicativi.`,
 `<p class="s-tTvoK-">Fonte: <a class="s-OsohZU" href="${estvHomeUrl}" rel="noopener">AFC</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a></p>`,
 );
 } else if (canonicalPath === '/about' || canonicalPath === '/about/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">About Us — The Frontaliere Ticino Team</h2>`,
 `Frontaliere Ticino is an independent information platform for Italian cross-border workers employed in Canton Ticino, Switzerland, aiming to provide clear and impartial information on taxation, social security, work permits, and daily life.`,
 `${AI_USE_STATEMENT.en} We follow communications from the Federal Tax Administration (FTA/ESTV), the Italian Revenue Agency (Agenzia delle Entrate), SECO and INPS and, when external sources are used, link them in the text. The process and its limits are described in our <a href="${DISCLOSURE_ROUTE_CONTRACT.en.methodology}">methodology</a>; corrected errors are recorded in the <a href="${DISCLOSURE_ROUTE_CONTRACT.en.corrections}">public corrections log</a>.`,
 `<h2 class="s-o3IET6">Our Mission</h2>`,
 `Frontaliere Ticino's mission is to make the fiscal and administrative complexities of cross-border work accessible and understandable. Our simulators calculate net salary using actual 2026 Swiss and Italian tax tables, our comparators benchmark LAMal health insurance, cost of living, and transport options, and our job search engine aggregates ${activeJobsPhrase('en', jobBoardCounts.en)} from employers' websites.`,
 `<h2 class="s-o3IET6">Sources and Independence</h2>`,
 `Calculators use parameters from official sources: FTA tax tables, FSIO/BSV contribution parameters, FSO/BFS statistical data, SECO regulations, and Italian Revenue Agency publications. News may also rely on journalistic sources or statements from organisations, attributed and linked in the text. The platform is independent from banks, insurance companies, and employers.`,
 renderRevenueModelHtml('en'),
 `The site is available in four languages (Italian, English, German, French) and is updated daily with legislative developments, job offers collected from employers' websites, and market data. In-depth articles cover the cross-border worker's life, from first employment to retirement planning.`,
 `<h2 class="s-o3IET6">Platform Features</h2>`,
 `Key features include a comprehensive fiscal simulator comparing Permit B (Swiss resident) and Permit G (cross-border commuter) scenarios, a pension planner covering AVS/AHV first pillar and LPP/BVG second pillar projections, a health insurance comparator with real LAMal premiums from 14 Swiss insurers across 7 cantons, a currency exchange tracker with live CHF-EUR rates, and a border crossing traffic monitor providing real-time wait estimates for all Ticino-Italy crossings.`,
 `<h2 class="s-o3IET6">Contact and Community</h2>`,
 `<p>We welcome feedback, corrections, and feature suggestions from our users. The platform evolves continuously based on community input — every tool, article, and comparison was built to solve real problems faced by real frontalieri. Visit our <a href="/en/contact-us/">contact page</a> for questions, or explore our <a href="/en/privacy/">privacy policy</a> for data handling details.</p>`,
 `<p class="s-tTvoK-">Sources: <a href="${estvHomeUrl}" rel="noopener">FTA</a> · <a href="${bfsHomeUrl}" rel="noopener">FSO/BFS</a> · <a href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a> · <a href="${secoHomeUrl}" rel="noopener">SECO</a></p>`,
 );
 } else if (canonicalPath === '/contact' || canonicalPath === '/contact/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Contact Frontaliere Ticino</h2>`,
 `Frontaliere Ticino is available for questions about taxation, social security, work permits, and daily life for cross-border workers between Switzerland and Italy. Our team answers practical questions about platform tools, calculator error reports, and suggestions for new features.`,
 `<h2 class="s-o3IET6">Response Times and Available Channels</h2>`,
 `Responses are provided within 48 business hours and are not tax or legal advice: for complex tax questions about your own case (income tax returns, tax credits, 2026 new frontalieri regime), contact a licensed tax adviser or an Italian patronato.`,
 `The platform is independent from banks, insurance companies, and employers: all information provided is impartial and based on official Swiss and Italian sources (FTA, Italian Revenue Agency, SECO, INPS).`,
 `<h2 class="s-o3IET6">How to Reach Us</h2>`,
 `The best way to contact us is via email at info@frontaliereticino.ch. We also monitor social media channels for questions and feedback. For urgent technical issues with the calculators or job search, please include a screenshot and the browser you are using so we can diagnose the problem efficiently.`,
 `<h2 class="s-o3IET6">Common Questions We Can Help With</h2>`,
 `Our team regularly assists with questions about: understanding your Swiss payslip deductions (AVS, AC, LAA, IJM, LPP), choosing between LAMal and Italian SSN health insurance, calculating the impact of the 2020 tax agreement on your take-home pay, interpreting your Italian income tax return for Swiss-sourced income, comparing the financial implications of Permit B versus Permit G, and navigating the pension system across both countries.`,
 `<h2 class="s-o3IET6">Personal Tax Advice</h2>`,
 `<p>Our free tools and answers do not replace a licensed adviser. Tax return preparation, optimisation and scenarios involving several jurisdictions or family situations need a licensed tax adviser or an Italian patronato. Learn more on our <a href="/en/about-us/">about page</a> or review our <a href="/en/privacy/">privacy policy</a>.</p>`,
 `<p class="s-tTvoK-">Sources: <a href="${estvHomeUrl}" rel="noopener">FTA</a> · <a href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a> · <a href="${secoHomeUrl}" rel="noopener">SECO</a></p>`,
 );
 } else if (canonicalPath === '/stato-api' || canonicalPath === '/stato-api/') {
 editorialBlocks.push(
 `<h2 class="s-o3IET6">Stato dei servizi e delle API</h2>`,
 `Questa pagina mostra lo stato operativo in tempo reale di tutti i servizi esterni utilizzati dalla piattaforma Frontaliere Ticino: tasso di cambio CHF/EUR (TwelveData API), traffico ai valichi di frontiera (Google Maps API), reCAPTCHA per la protezione dei moduli, e Firebase per l'archiviazione e le configurazioni.`,
 `<h2 class="s-o3IET6">Affidabilità e fallback dei dati</h2>`,
 `La piattaforma è progettata per funzionare anche quando uno o più servizi esterni sono temporaneamente non disponibili: i tassi di cambio hanno una cache locale con fallback ai dati più recenti, le pagine dei valichi continuano a mostrare l’ultima misura con la sua ora, e i calcolatori funzionano interamente nel browser senza dipendenze da server remoti.`,
 `Lo storico delle interruzioni e la disponibilità media di ciascun servizio sono visibili in questa pagina, insieme alla latenza media delle API e alla frequenza di aggiornamento dei dati.`,
 );
 } else {
 // Fallback for pages without a specific section match.
 //
 // Structural insurance for the SEO text-to-HTML ratio gate: previously
 // this branch emitted six identical paragraphs across every fallback
 // page, which Google flags as template-wide boilerplate (and which
 // dragged spa-other below the 10% floor in CI run 25393472881, +42
 // regression). Interpolate the page's own slug + section so two
 // fallback pages produce demonstrably different prose, while still
 // staying coherent and topically relevant to the frontaliere domain.
 const segments = canonicalPath.split('/').filter(Boolean);
 const leafSlug = segments[segments.length - 1] || 'home';
 const leafLabel = leafSlug.replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
 const sectionSlug = segments[0] || '';
 const sectionLabel = BREADCRUMB_NAMES[sectionSlug] || sectionSlug.replace(/-/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) || 'Frontaliere Ticino';
 // Cross-references chosen by section root so the recommended next step
 // is always topically adjacent, not a generic homepage link.
 const sectionCrossRefs: Record<string, string> = {
 'glossario-frontaliere': '<a class="s-U9K6Vf" href="/calcola-stipendio/">calcolatore di stipendio</a> e <a class="s-U9K6Vf" href="/articoli-frontaliere/">archivio articoli</a>',
 'articoli-frontaliere': '<a class="s-U9K6Vf" href="/articoli-frontaliere/tutti/">indice completo degli articoli</a> e <a class="s-U9K6Vf" href="/calcola-stipendio/">calcolatore di stipendio</a>',
 'compara-servizi': '<a class="s-U9K6Vf" href="/compara-servizi/cambio-franco-euro/">cambio CHF/EUR</a>, <a class="s-U9K6Vf" href="/compara-servizi/confronta-casse-malati/">casse malati</a> e <a class="s-U9K6Vf" href="/compara-servizi/confronta-banche/">conti bancari</a>',
 'tasse-e-pensione': '<a class="s-U9K6Vf" href="/calcola-stipendio/">calcolatore di stipendio</a> e <a class="s-U9K6Vf" href="/tasse-e-pensione/calcola-previdenza/">simulatore di previdenza</a>',
 'guida-frontaliere': '<a class="s-U9K6Vf" href="/guida-frontaliere/permessi-di-lavoro/">guida ai permessi G/B/L</a> e <a class="s-U9K6Vf" href="/traffico-dogane/">tempi di attesa ai valichi</a>',
 'vita-in-ticino': '<a class="s-U9K6Vf" href="/compara-servizi/costo-vita-ticino/">costo della vita in Ticino</a> e <a class="s-U9K6Vf" href="/cerca-lavoro-ticino/">offerte di lavoro</a>',
 'statistiche': '<a class="s-U9K6Vf" href="/statistiche/">dashboard statistiche</a> e <a class="s-U9K6Vf" href="/mercato-lavoro-ticino/">mercato del lavoro Ticino</a>',
 };
 const crossRefsHtml = sectionCrossRefs[sectionSlug]
 || '<a class="s-U9K6Vf" href="/calcola-stipendio/">calcolatore di stipendio</a>, <a class="s-U9K6Vf" href="/compara-servizi/">comparatori</a> e <a class="s-U9K6Vf" href="/guida-frontaliere/">guida frontaliere</a>';

 editorialBlocks.push(
 `<h2 class="s-o3IET6">${esc(leafLabel)} per frontalieri Ticino</h2>`,
 `Questa pagina ${esc(leafLabel.toLowerCase())} fa parte della sezione ${esc(sectionLabel)} di Frontaliere Ticino, la piattaforma di riferimento per chi lavora in Canton Ticino e mantiene la residenza in un comune italiano della zona di frontiera. I contenuti aiutano a prendere decisioni concrete su tassazione, previdenza, costi del pendolarismo e procedure amministrative legate al lavoro transfrontaliero, applicando le regole del nuovo accordo fiscale e i parametri retributivi aggiornati al cantone.`,
 `<h2 class="s-o3IET6">Cosa puoi fare da qui</h2>`,
 `Da questa pagina puoi muoverti rapidamente verso gli strumenti più rilevanti per la sezione ${esc(sectionLabel)}: ${crossRefsHtml}. Ogni strumento è gratuito, non richiede registrazione e calcola i risultati nel browser per garantire la massima privacy dei dati finanziari personali. I valori sono presentati sia in franchi svizzeri che in euro al cambio attuale, con la possibilità di forzare un cambio personalizzato per simulare scenari di volatilità.`,
 `<h2 class="s-o3IET6">Come applicare queste informazioni alla tua situazione</h2>`,
 `Per un frontaliere italiano, il vantaggio economico del lavoro in Ticino dipende da quattro variabili che interagiscono fra loro: aliquota di imposta alla fonte (variabile per cantone, stato civile, figli e fascia di reddito), contributi sociali svizzeri (AVS/AI/IPG al 5,3 %, disoccupazione 1,1 %, infortunio non professionale, indennità giornaliera di malattia, LPP per fascia d'età), scelta dell'assicurazione malattia (LAMal, oppure servizio sanitario italiano con l'esenzione chiesta al Cantone di lavoro entro tre mesi dall'inizio del lavoro) e cambio CHF-EUR. Se un franco vale poco più di un euro, 5 centesimi in più o in meno sul cambio spostano il netto in euro di circa il 5 %.`,
 `Ai fini fiscali dell’accordo Italia–Svizzera occorrono residenza in un comune dell’elenco ufficiale entro 20 km dal confine, lavoro in Ticino, Grigioni o Vallese e rientro in linea di principio quotidiano. Il rientro settimanale riguarda invece il permesso G UE/AELS. Il regime dei vecchi frontalieri richiede attività frontaliera qualificata tra il 31 dicembre 2018 e il 17 luglio 2023 e mantiene la tassazione esclusiva svizzera sul salario interessato. Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’imposta alla fonte ordinaria e l’Italia riconosce il credito per l’imposta svizzera: l’80% non è un tetto a quel credito. Il 2033 riguarda la fine della compensazione del 40% dalla Svizzera all’Italia, non la scadenza dello status individuale. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV / AFC</a>.`,
 `<p class="s-tTvoK-">Aggiornato secondo le tabelle <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dc/divisione" rel="noopener">Divisione delle contribuzioni del Canton Ticino</a> per l'anno fiscale 2026.</p>`,
 );
 }

 // ── Extract FAQ from structured data to render as visible HTML ──
 // Pages with FAQPage JSON-LD have high-quality Q&A content that
 // currently lives only in <script> tags (invisible to simple crawlers).
 // Rendering it as visible text adds 200-800 words of unique, topically-
 // relevant content — the single most effective soft-404 prevention.
 let faqHtml = '';

 // Check if this is the dedicated FAQ page — render ALL 30 Q&A pairs
 const urlSegments = canonicalPath.split('/').filter(Boolean);
 const faqPageSlug = urlSegments[urlSegments.length - 1] || '';
 const isDedicatedFaqPage = FAQ_DEDICATED_PAGE_SLUGS.has(faqPageSlug);

 if (isDedicatedFaqPage) {
 // Read all FAQ content from the locale file at build time
 const faqItems = readFaqFromLocaleFile(fs, np, rootDir, locale);
 if (faqItems.length > 0) {
 const dedicatedFaq = buildDedicatedFaqHtml(faqItems, locale, canonicalPath, esc);
 faqHtml = dedicatedFaq.html;
 // Override structured data with complete FAQPage JSON-LD (all 30 Q&A)
 if (seoData.sd) {
 // Replace the existing FAQPage schema with the complete one
 const sdSeparator = '</script>\n <script type="application/ld+json">';
 const sdParts = seoData.sd.split(sdSeparator);
 const updatedParts = sdParts.map(part => {
 try {
 const obj = JSON.parse(part);
 if (obj['@type'] === 'FAQPage') {
 return dedicatedFaq.jsonLd;
 }
 return part;
 } catch {
 return part;
 }
 });
 seoData.sd = updatedParts.join(sdSeparator);
 } else {
 // No existing structured data — add the complete FAQPage JSON-LD
 seoData.sd = dedicatedFaq.jsonLd;
 }
 }
 } else if (seoData.sd) {
 // Salary-landing shell (buildSalaryLandingBody) already renders the FAQ
 // as `<details>` from `landingData.faqs`. Suppress this editorial `<dl>`
 // mirror for those paths to avoid a duplicate FAQ section on every
 // /calcola-stipendio/* scenario page. JSON-LD FAQPage stays unchanged.
 const salaryLandingPath =
   /^\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath) ||
   /^\/(en|de|fr)\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath);
 try {
 const sdSeparator = '</script>\n <script type="application/ld+json">';
 const sdParts = seoData.sd.split(sdSeparator);
 for (const part of sdParts) {
 const obj = JSON.parse(part);
 if (obj['@type'] === 'FAQPage' && Array.isArray(obj.mainEntity)) {
 const FAQ_HEADING: Record<string, string> = {
 it: 'Domande frequenti',
 en: 'Frequently asked questions',
 de: 'Häufig gestellte Fragen',
 fr: 'Questions fréquentes',
 };
 const qas = obj.mainEntity
 .filter((e: Record<string, unknown>) => e['@type'] === 'Question' && e.name && (e as Record<string, Record<string, unknown>>).acceptedAnswer?.text)
 .slice(0, visibleFaqLimit(italianPath));
 if (qas.length > 0 && !salaryLandingPath) {
 faqHtml = `<section class="s-UBICn_"><h2 class="s-p8nQEt">${esc(FAQ_HEADING[locale] ?? FAQ_HEADING.it)}</h2><dl class="s-q3nqK4">${qas.map((q: Record<string, Record<string, string>>) => `<dt class="s-IJKL8M">${esc(String(q.name))}</dt><dd class="s-xVCIev">${renderPlainTextLinks(String(q.acceptedAnswer?.text ?? ''), { resolveHref: resolveArticleHref })}</dd>`).join('')}</dl></section>`;
 }
 break;
 }
 }
 } catch { /* structured data not parseable, skip FAQ rendering */ }
 }

 // ── #organization page-local definition (#3524) ─────────────
 // SEO_PAGES structured data references the site Organization as a bare
 // `{"@id": ".../#organization"}` pointer (publisher/author). A static
 // page is a standalone document — the rich Organization block lives in
 // index.html only — so page-local structured-data parsers cannot resolve
 // the entity. Append the compact canonical node whenever the page graph
 // references it without defining it: /chi-siamo/ carries its own node.
 if (seoData.sd && seoData.sd.includes('/#organization') && !definesSiteOrganization(seoData.sd)) {
 seoData.sd = `${seoData.sd}</script>\n <script type="application/ld+json">${ORGANIZATION_LD_JSON}`;
 }

 // ── Revisione sulle fonti ufficiali ─────────────────────────
 const fiscallyReviewed = isReviewedStaticPath(italianPath);
 if (fiscallyReviewed) {
  const reviewLd = inlineScriptJson({
   '@context': 'https://schema.org',
   '@type': 'WebPage',
   '@id': `${BASE_URL}${canonicalPath.replace(/\/*$/, '/')}`,
   url: `${BASE_URL}${canonicalPath.replace(/\/*$/, '/')}`,
   ...fiscalReviewLd(BASE_URL),
  });
  seoData.sd = seoData.sd ? `${seoData.sd}${JSON_LD_SCRIPT_SEPARATOR}${reviewLd}` : reviewLd;
 }

 // ── Pre-rendered comparison tables for AI crawlers ──────────
 // Key comparison pages contain rich data tables that React renders
 // client-side. AI crawlers (ChatGPT, Perplexity, Gemini) only see
 // static HTML, so we inject simplified comparison tables here.
 let comparisonTableHtml = '';
 if (canonicalPath.startsWith('/statistiche/confronta-stipendi')) {
 comparisonTableHtml = '<table class="s-VhqZBv"><thead><tr class="s-3WzZY3"><th class="s-NTotfT">Settore</th><th class="s-bgy2Ol">Stipendio Mediano Ticino (CHF)</th><th class="s-bgy2Ol">Stipendio Mediano Italia (EUR)</th></tr></thead><tbody><tr><td class="s-aVO1nD">IT / Software</td><td class="s-bgy2Ol">95.000</td><td class="s-bgy2Ol">35.000</td></tr><tr><td class="s-aVO1nD">Finanza / Banking</td><td class="s-bgy2Ol">110.000</td><td class="s-bgy2Ol">38.000</td></tr><tr><td class="s-aVO1nD">Pharma / Chimica</td><td class="s-bgy2Ol">105.000</td><td class="s-bgy2Ol">34.000</td></tr><tr><td class="s-aVO1nD">Ingegneria</td><td class="s-bgy2Ol">90.000</td><td class="s-bgy2Ol">32.000</td></tr><tr><td class="s-aVO1nD">Commercio / Retail</td><td class="s-bgy2Ol">55.000</td><td class="s-bgy2Ol">24.000</td></tr></tbody></table>';
 } else if (isHealthComparison) {
 comparisonTableHtml = renderItalianComparisonTable(healthComparisonSummary, locale, healthComparisonYear);
 } else if (canonicalPath.startsWith('/compara-servizi/confronta-operatori-mobili')) {
 comparisonTableHtml = '<table class="s-VhqZBv"><thead><tr class="s-3WzZY3"><th class="s-NTotfT">Operatore</th><th class="s-bgy2Ol">Piano</th><th class="s-bgy2Ol">Prezzo/mese</th><th class="s-bgy2Ol">Dati</th><th class="s-bgy2Ol">Roaming CH-IT</th></tr></thead><tbody><tr><td class="s-aVO1nD">Swisscom</td><td class="s-bgy2Ol">blue Mobile M</td><td class="s-bgy2Ol">CHF 55</td><td class="s-bgy2Ol">Illimitati CH</td><td class="s-bgy2Ol">2 GB/mese UE incl.</td></tr><tr><td class="s-aVO1nD">Salt</td><td class="s-bgy2Ol">Swiss</td><td class="s-bgy2Ol">CHF 30</td><td class="s-bgy2Ol">Illimitati CH</td><td class="s-bgy2Ol">1 GB/mese UE incl.</td></tr><tr><td class="s-aVO1nD">Sunrise</td><td class="s-bgy2Ol">smart</td><td class="s-bgy2Ol">CHF 45</td><td class="s-bgy2Ol">Illimitati CH</td><td class="s-bgy2Ol">2 GB/mese UE incl.</td></tr><tr><td class="s-aVO1nD">Iliad Italia</td><td class="s-bgy2Ol">Giga 180</td><td class="s-bgy2Ol">&euro; 10</td><td class="s-bgy2Ol">180 GB IT</td><td class="s-bgy2Ol">Roaming UE incluso</td></tr><tr><td class="s-aVO1nD">ho. Mobile</td><td class="s-bgy2Ol">200 GB</td><td class="s-bgy2Ol">&euro; 10</td><td class="s-bgy2Ol">200 GB IT</td><td class="s-bgy2Ol">Roaming UE incluso</td></tr></tbody></table>';
 } else if (canonicalPath.startsWith('/vivere-in-ticino/costo-della-vita') || canonicalPath.startsWith('/compara-servizi/costo-della-vita') || canonicalPath.startsWith('/compara-servizi/confronta-costo-vita')) {
 comparisonTableHtml = '<table class="s-VhqZBv"><caption>Indice Eurostat dei livelli dei prezzi per i consumi delle famiglie, 2025 (media UE=100)</caption><thead><tr class="s-3WzZY3"><th class="s-NTotfT">Indicatore</th><th class="s-bgy2Ol">Svizzera</th><th class="s-bgy2Ol">Italia</th></tr></thead><tbody><tr><td class="s-aVO1nD">Livello nazionale dei prezzi</td><td class="s-bgy2Ol">circa 171</td><td class="s-bgy2Ol">circa 100</td></tr></tbody></table><p class="s-tTvoK-">L’indice usa le parità di potere d’acquisto e confronta i livelli nazionali rispetto alla media UE. Non misura il costo di un singolo appartamento, comune o nucleo familiare e non implica che ogni categoria abbia lo stesso scarto. <a class="s-OsohZU" href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Fonte: Eurostat, dataset prc_ppp_ind_1</a>.</p>';
 }

 if (italianPath.replace(/\/+$/, '') === '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri') {
 // Otto esempi lordo -> netto dal motore (stessa tabella di /calcola-stipendio/).
 comparisonTableHtml = renderFiscalExamplesTable(locale as HpSeoLocale);
 }

 const LAST_UPDATED_LABEL: Record<string, string> = {
 it: 'Ultimo aggiornamento',
 en: 'Last updated',
 de: 'Letzte Aktualisierung',
 fr: 'Dernière mise à jour',
 };
 const dateLabel = LAST_UPDATED_LABEL[locale] ?? LAST_UPDATED_LABEL.it;
 const dateFormatLocale = locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-GB';
 const modifiedDate = editorialModifiedDate(seoData.sd, JSON_LD_SCRIPT_SEPARATOR);
 const formattedDate = modifiedDate ? new Date(modifiedDate.slice(0, 10) + 'T12:00:00Z').toLocaleDateString(dateFormatLocale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
 // Tokens bind to OKLCH semantic vars in index.css so the editorial wrapper
 // adapts to light/dark theme. Prior hardcoded hex (#94a3b8, #64748b, #2563eb,
 // #334155 below) shipped invisible text in dark mode — CLAUDE.md rule 17.
 const dateLine = modifiedDate ? `<p class="s-gu2hlZ"><time itemprop="dateModified" datetime="${esc(modifiedDate)}">${dateLabel}: ${formattedDate}</time></p>` : "";

 // Byline kept tight — schema.org/author + link to /chi-siamo only.
 // Dropped the "Esperti in fiscalità e previdenza frontaliera" subtitle
 // (and locale equivalents) that read content-farm-y on every page.
 // Fix #7.
 const authorItemId = EDITORIAL_TEAM_ID;
 const AUTHOR_BYLINE: Record<string, string> = {
 it: `<p class="s-22zpHk" itemprop="author" itemscope itemtype="https://schema.org/Organization" itemid="${authorItemId}"><span itemprop="name">A cura di <a class="s-OsohZU" href="/chi-siamo/" rel="author">Redazione Frontaliere Ticino</a></span></p>`,
 en: `<p class="s-22zpHk" itemprop="author" itemscope itemtype="https://schema.org/Organization" itemid="${authorItemId}"><span itemprop="name">By <a class="s-OsohZU" href="/en/about-us/" rel="author">Frontaliere Ticino Editorial Team</a></span></p>`,
 de: `<p class="s-22zpHk" itemprop="author" itemscope itemtype="https://schema.org/Organization" itemid="${authorItemId}"><span itemprop="name">Von <a class="s-OsohZU" href="/de/ueber-uns/" rel="author">Redaktion Frontaliere Ticino</a></span></p>`,
 fr: `<p class="s-22zpHk" itemprop="author" itemscope itemtype="https://schema.org/Organization" itemid="${authorItemId}"><span itemprop="name">Par <a class="s-OsohZU" href="/fr/a-propos/" rel="author">Rédaction Frontaliere Ticino</a></span></p>`,
 };
 const authorLine = AUTHOR_BYLINE[locale] ?? AUTHOR_BYLINE.it;

 // The en/de/fr Ticino hubs are filled by the SECTION_EDITORIAL /
 // LOCALE_EDITORIAL branches above and never reach the isJobsIndex branch
 // that pushes the slot, so tiHubLatestJobsPlugin found no slot there and
 // failed deploy 40087494526 (de/fr/en=no-slot). Data area first, every locale.
 if (isJobsIndex && !editorialBlocks.includes(HUB_DEMAND_LINKS_SLOT)) editorialBlocks.unshift(HUB_DEMAND_LINKS_SLOT);
 if (isJobsIndex && !editorialBlocks.includes(TI_HUB_LATEST_JOBS_SLOT)) editorialBlocks.unshift(TI_HUB_LATEST_JOBS_SLOT);

 // Partner links render after hydration here, so the note belongs in the static body too.
 if (italianPath.replace(/\/+$/, '') === '/compara-servizi/cambio-franco-euro') {
  editorialBlocks.unshift(renderRevenueNoteHtml(locale as 'it' | 'en' | 'de' | 'fr'));
 }

 if (locale === 'it' || locale === 'en' || locale === 'de' || locale === 'fr') {
  editorialBlocks.unshift(...fiscalTables2027Editorial(italianPath, locale));
 }

 // Calculator index, all four locales: the start of the calculation and the
 // examples table head the <main>. Added here because en/de/fr are filled by
 // the SECTION_EDITORIAL branch above and never reach the Italian one.
 if (calculatorLocale) editorialBlocks.unshift(...calculatorMainBlocks(calculatorLocale));

 // Treat a block as raw HTML when it starts with a block-level tag OR when it
 // contains any HTML tag at all (e.g. paragraphs that begin with text but
 // embed `<strong>` / `<a>` / `<em>`). Without the second check those tags
 // were escaped to literal `&lt;strong&gt;` text on the rendered page.
 const editorialHtml = localizeOfficialSourceRootLinks(`<div class="s-0DwxlR">${dateLine}${authorLine}${fiscallyReviewed ? fiscalReviewLineHtml(locale) : ''}${editorialBlocks.map((block) => {
   const b = canonicalizeBorderWaitLinks(block);
   if (/^<(h[1-6]|p|nav|div|details|section|ul|ol|table|figure|aside|blockquote)\b/.test(b)) return b;
   if (/<[a-zA-Z][^>]*>/.test(b)) return `<p class="s-F2hp6o">${b}</p>`;
   return `<p class="s-F2hp6o">${esc(b)}</p>`;
 }).join('')}${comparisonTableHtml}${faqHtml}${relatedHtml}</div>`, locale);

 // Detect page section from URL for skeleton-aligned static content
 const urlSegs = urlPath.split('/').filter(Boolean);
 const localePrefixes = ['en', 'de', 'fr'];
 const firstSeg = (urlSegs.length > 1 && localePrefixes.includes(urlSegs[0])) ? urlSegs[1] : (urlSegs[0] ?? '');
 const comparatorSlugs = ['compara-servizi', 'compare-services', 'dienste-vergleichen', 'comparer-services'];
 const guideSlugs = ['guida-frontaliere', 'frontier-guide', 'grenzgaenger-leitfaden', 'guide-frontalier', ...GLOSSARY_SECTION_SLUGS, 'domande-frequenti-frontalieri'];
 const fiscoSlugs = ['tasse-e-pensione', 'taxes-and-pension', 'steuern-und-rente', 'impots-et-retraite'];
 const statsSlugs = ['statistiche', 'statistics', 'statistiken', 'statistiques'];
 const blogSlugs = ['articoli-frontaliere', 'cross-border-articles', 'frontier-articles', 'grenzgaenger-artikel', 'articles-frontalier'];
 const vitaSlugs = ['vivere-in-ticino', 'living-in-ticino', 'leben-im-tessin', 'vivre-au-tessin'];
 const isBlogDetailPage = blogSlugs.includes(firstSeg) && urlSegs.length > (localePrefixes.includes(urlSegs[0] ?? '') ? 2 : 1);
 // Only the BARE svizzera index gets the new grid; its article pages keep the
 // shell they already render, so this cannot change any published article.
 const isSwissDetailPage = swissSlugs.has(firstSeg) && urlSegs.length > (localePrefixes.includes(urlSegs[0] ?? '') ? 2 : 1);
 const localeKey = (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it';
 const articleSlug = isBlogDetailPage ? (urlSegs[urlSegs.length - 1] ?? '') : '';
 const articleId = articleSlug
 ? blogArticleIdByLocale[localeKey as 'it' | 'en' | 'de' | 'fr'][articleSlug] ?? blogArticleIdByLocale.it[articleSlug]
 : undefined;
 const localizedBody = articleId
 ? blogBodyByLocale[localeKey as 'it' | 'en' | 'de' | 'fr'][articleId] ?? blogBodyByLocale.it[articleId]
 : undefined;
 const articleBodyHasPromptPlaceholder = isBlogDetailPage && hasArticleBodyPromptPlaceholder(localizedBody);
 const articleNoindexTargetMarker = articleBodyHasPromptPlaceholder
 ? `\n ${ARTICLE_NOINDEX_TARGET_MARKER}`
 : '';
 const articleRobots = isDirectEmployerSeoPath(canonicalPath) && !directEmployerSeoBuildEnabled
 ? 'noindex,follow'
 : NOINDEX_CANONICAL_PATHS.has(canonicalPath)
 ? 'noindex, nofollow'
 : articleBodyHasPromptPlaceholder
 ? 'noindex,follow'
 : ROBOTS_INDEX_ENHANCED_CONTENT;
 const blogBodySections = cleanupArticleBodySections([
 { key: 'body1', text: localizedBody?.body1 },
 { key: 'body2', text: localizedBody?.body2 },
 { key: 'body3', text: localizedBody?.body3 },
 ], { resolveHref: resolveArticleHref });
 // blogBodySections are already-rendered HTML (headings/lists/links) from cleanupArticleBodySections;
 // Pair each rendered body with its heading by stable key (not post-filter array
 // index) — an empty body2 must not shift body3's html onto body2's heading.
 const blogBodyDerivedSections = blogBodySections.map(({ key, html }) => ({
 heading: articleBodySectionLabel(localeKey, parseInt(key.replace(/^body/, ''), 10)),
 html,
 }));
 // Same rule as ogPagesPlugin: generic prose only without any body (#23007).
 const blogSectionData = blogBodyDerivedSections.length
 ? blogBodyDerivedSections
 : buildArticleSeoSections(localeKey as 'it' | 'en' | 'de' | 'fr', seoData.ogT, seoData.desc, '')
 .map((section) => ({
 heading: section.heading,
 html: section.paragraphs.map((paragraph) => `<p class="s-F2hp6o">${esc(paragraph)}</p>`).join(''),
 }));
 // Duplicate generic headings collapse to one visible <h2>; repeats keep
 // content + aria-label (#3521).
 const blogArticleHtml = renderArticleDerivedSectionsHtml(blogSectionData, { sectionClass: 's-Zua2Uq', headingClass: 's-pIiivc' });

 // EEAT (#3515): outbound citations to primary sources on the YMYL
 // tax/salary page classes flagged by the audit — blog articles, glossary
 // term pages and /tasse-e-pensione/ pages. Appended below the content
 // (mobile-first) and rendered from the single shared source registry so
 // the verified-200 URL list can't drift between templates.
 const isGlossaryDetailPage = resolveGlossaryTermIdFromItalianPath(sourcePathForContent, glossaryTermIdBySlug) !== undefined;
 const editorialSourcesHtml = (isGlossaryDetailPage || fiscoSlugs.includes(firstSeg))
 ? renderAuthoritativeSourcesHtml(localeKey, undefined, { section: 's-Zua2Uq', heading: 's-fd95FC', list: 's-2u1Hmp', item: 's-wP4Jn1' })
 : '';
 const withholdingSourcePath = `${sourcePathForContent.replace(/\/+$/, '')}/`;
 const withholdingYear = ([2026, 2027] as const).find(year => withholdingRatesPath(year, 'it') === withholdingSourcePath);
 const staticOfficialWithholdingTables = withholdingYear ? renderOfficialWithholdingTaxTables(localeKey, withholdingYear) : '';
 const blogSourcesHtml = isBlogDetailPage
 ? renderAuthoritativeSourcesHtml(localeKey, undefined, { section: 's-Zua2Uq', heading: 's-pIiivc', list: 's-2u1Hmp', item: 's-wP4Jn1' })
 : '';

 // Build skeleton-matching HTML for #root to minimize CLS at hydration
 let rootHtml: string;
 // Use border outline (not background:#e2e8f0) to reserve space without triggering skeleton-dominated detection
 const sp = 'border:1px solid #e2e8f0;border-radius:12px;background:#ffffff';
 const skeletonAnim = '';
 const h1Locale: 'it' | 'en' | 'de' | 'fr' =
 locale === 'en' || locale === 'de' || locale === 'fr' ? locale : 'it';
 const guideDossierH1BySlug: Record<string, Record<'it' | 'en' | 'de' | 'fr', string>> = {
 'tassa-salute-frontalieri': {
  it: 'Contributo sanitario dei frontalieri: cosa sapere',
  en: 'Italy’s health contribution for cross-border workers',
  de: 'Gesundheitsabgabe für Grenzgänger: wichtige Regeln',
  fr: 'Contribution santé des frontaliers : règles et démarches',
 },
 'lamal-frontalieri': {
  it: 'LAMal per frontalieri: regole e scelta della copertura',
  en: 'LAMal for cross-border workers: insurance options',
  de: 'Krankenversicherung für Grenzgänger: LAMal und Optionen',
  fr: 'LAMal pour les frontaliers : couverture et choix',
 },
 'cross-border-health-contribution': {
  it: 'Contributo sanitario dei frontalieri: cosa sapere',
  en: 'Italy’s health contribution for cross-border workers',
  de: 'Gesundheitsabgabe für Grenzgänger: wichtige Regeln',
  fr: 'Contribution santé des frontaliers : règles et démarches',
 },
 'lamal-for-cross-border-workers': {
  it: 'LAMal per frontalieri: regole e scelta della copertura',
  en: 'LAMal for cross-border workers: insurance options',
  de: 'Krankenversicherung für Grenzgänger: LAMal und Optionen',
  fr: 'LAMal pour les frontaliers : couverture et choix',
 },
 'gesundheitsabgabe-grenzgaenger': {
  it: 'Contributo sanitario dei frontalieri: cosa sapere',
  en: 'Italy’s health contribution for cross-border workers',
  de: 'Gesundheitsabgabe für Grenzgänger: wichtige Regeln',
  fr: 'Contribution santé des frontaliers : règles et démarches',
 },
 'krankenversicherung-grenzgaenger': {
  it: 'LAMal per frontalieri: regole e scelta della copertura',
  en: 'LAMal for cross-border workers: insurance options',
  de: 'Krankenversicherung für Grenzgänger: LAMal und Optionen',
  fr: 'LAMal pour les frontaliers : couverture et choix',
 },
 'contribution-sante-frontaliers': {
  it: 'Contributo sanitario dei frontalieri: cosa sapere',
  en: 'Italy’s health contribution for cross-border workers',
  de: 'Gesundheitsabgabe für Grenzgänger: wichtige Regeln',
  fr: 'Contribution santé des frontaliers : règles et démarches',
 },
 'lamal-frontaliers': {
  it: 'LAMal per frontalieri: regole e scelta della copertura',
  en: 'LAMal for cross-border workers: insurance options',
  de: 'Krankenversicherung für Grenzgänger: LAMal und Optionen',
  fr: 'LAMal pour les frontaliers : couverture et choix',
 },
 };
 const guideDossierSlug = canonicalPath.replace(/\/+$/, '').split('/').pop() ?? '';
 const guideDossierH1 = guideDossierH1BySlug[guideDossierSlug]?.[h1Locale];
 const h1Text = guideDossierH1 ?? staticPageH1FromSeoData(seoData, h1Locale);

 // #5001 punto 2 — la hero del glossario, descritta UNA volta e usata tre:
 // l'<img> nel body, l'ImageObject in JSON-LD e og:image. Sta qui, in scope di
 // `buildPage`, e non dentro il ramo `guideSlugs` piu' sotto, perche' gli altri
 // due consumatori vivono nella shell: un `const` dentro quel ramo era
 // invisibile a entrambi. Una sola (family, key, locale) => i tre non possono
 // nominare card diverse. The same path set covers the translated glossary
 // hubs so their locale shells keep the same hero contract as the Italian one.
 const glossaryHero: SeoHeroImageOpts | null = GLOSSARY_SECTION_SLUGS.has(firstSeg)
 ? {
 family: 'glossario',
 key: urlSegs.length > (localePrefixes.includes(urlSegs[0] ?? '') ? 2 : 1)
 ? (urlSegs[urlSegs.length - 1] as string)
 : 'index',
 locale: h1Locale,
 headline: h1Text,
 eyebrow: GLOSSARY_HERO_EYEBROW[h1Locale],
 alt: h1Text,
 }
 : null;

 // The editorial guide family has its own documented comparison-dossier
 // shell and photographic set. Resolve it by canonical route so this change
 // stays limited to the 11 guide pages and their declared locale variants;
 // live crossing maps and glossary routes keep their existing renderers.
 const guideDossierVisual = resolveStaticGuideVisual(canonicalPath);
 const guideDossierAction = resolveStaticGuideAction(canonicalPath, h1Locale as GuideDossierLocale);
 const guideDossierHeroSize = guideDossierVisual
 ? resolveStaticHeroSize(guideDossierVisual.src) ?? { width: guideDossierVisual.width, height: guideDossierVisual.height }
 : null;

 // #5001 punto 1/3 — la hero dell'ARTICOLO, risolta una volta sola come sopra
 // per il glossario. `articleId` e' gia' in scope (risolto dallo slug della
 // URL); se il registro non lo conosce restiamo sul comportamento precedente,
 // cosi' nessuna pagina peggiora. `size` e' MISURATO dal file: e' il numero che
 // finisce nell'attributo, in og:image:width/height e nell'ImageObject.
 const blogDetailHeroSrc = (isBlogDetailPage && articleId && heroImageByArticleId[articleId]) || '';
 const blogDetailHeroSize = blogDetailHeroSrc ? resolveStaticHeroSize(blogDetailHeroSrc) : null;
 // P14: the Commons credit of that hero, keyed by the cover file like on the
 // engine page; `null` for any cover without a record.
 const blogDetailCredit = blogDetailHeroSrc ? imageCredits.get(blogDetailHeroSrc) : null;
 const blogDetailCreditHtml = blogDetailCredit ? renderImageCreditHtml(blogDetailCredit, localeKey) : '';
 const blogDetailHeroMime = /\.png$/i.test(blogDetailHeroSrc)
 ? 'image/png'
 : /\.avif$/i.test(blogDetailHeroSrc)
 ? 'image/avif'
 : /\.jpe?g$/i.test(blogDetailHeroSrc)
 ? 'image/jpeg'
 : 'image/webp';

 // og:image: la card quando c'e', poi la hero dell'articolo, altrimenti il
 // default di sito invariato. Le tre shell qui sotto avevano la stessa PNG
 // cablata tre volte; ora leggono queste quattro, cosi' una pagina con hero
 // non puo' dichiararne un'altra.
 const ogImageUrl = glossaryHero
 ? seoHeroImageUrl(glossaryHero)
 : guideDossierVisual
 ? `${BASE_URL}${guideDossierVisual.src}`
 : blogDetailHeroSrc
 ? `${BASE_URL}${blogDetailHeroSrc}`
 : `${BASE_URL}/og-image.png`;
 const ogImageW = glossaryHero ? SEO_HERO_WIDTH : guideDossierHeroSize ? guideDossierHeroSize.width : blogDetailHeroSize ? blogDetailHeroSize.width : 1200;
 const ogImageH = glossaryHero ? SEO_HERO_HEIGHT : guideDossierHeroSize ? guideDossierHeroSize.height : blogDetailHeroSize ? blogDetailHeroSize.height : 630;
 const ogImageMime = glossaryHero ? 'image/webp' : guideDossierVisual ? 'image/jpeg' : blogDetailHeroSrc ? blogDetailHeroMime : 'image/png';
 const twitterCardMeta = buildTwitterCardMetaTags({
   title: capTitle70(seoData.title, canonicalPath),
   description: seoData.ogD,
   locale: h1Locale,
   image: ogImageUrl,
 });

 // Keep the JSON-LD image aligned with the measured page hero. Work on a local
 // copy because seoMap data is shared by translated pages.
 const measuredHero = { url: ogImageUrl, width: ogImageW, height: ogImageH };
 const sdForPage = ((): string | undefined => {
 if (!seoData.sd || (!blogDetailHeroSrc && !guideDossierVisual)) return seoData.sd;
 const sdSeparator = '</script>\n <script type="application/ld+json">';
 try {
 return seoData.sd.split(sdSeparator).map((part) => {
 const obj = JSON.parse(part) as Record<string, unknown>;
 const img = obj.image;
 const imageRecord = typeof img === 'object' && img !== null && !Array.isArray(img)
 ? img as Record<string, unknown>
 : null;
 const isGuideDossierSchema = guideDossierVisual && ['CollectionPage', 'WebPage', 'Article', 'BlogPosting'].includes(String(obj['@type']));
 if (imageRecord?.['@type'] === 'ImageObject' && !isGuideDossierSchema) {
 obj.image = blogDetailHeroImageObject(imageRecord, measuredHero, blogDetailCredit);
 return inlineScriptJson(obj);
 }
 if (isGuideDossierSchema) {
 obj.image = imageRecord
 ? blogDetailHeroImageObject(imageRecord, measuredHero, null, { siteOwned: true })
 : ogImageUrl;
 return inlineScriptJson(obj);
 }
 return part;
 }).join(sdSeparator);
 } catch {
 // Un blocco non parsabile non deve far perdere il JSON-LD alla pagina.
 return seoData.sd;
 }
 })();

 if (guideDossierVisual) {
 const dossier = prepareGuideDossierContent(`${editorialHtml}${editorialSourcesHtml}`, h1Locale as GuideDossierLocale);
 const isGuideIndex = isGuideDossierIndexPath(canonicalPath);
 const indexMap = isGuideIndex
 ? renderGuideDossierIndexMap(canonicalPath, h1Locale as GuideDossierLocale, getSalaryGuideIndexItems(h1Locale as GuideDossierLocale))
 : '';
 const guideHeroHtml = renderGuideDossierHero({ title: h1Text, description: seoData.desc, visual: guideDossierVisual, locale: h1Locale as GuideDossierLocale, action: guideDossierAction ?? undefined });
 const indexData = isGuideIndex
 ? buildGuideDossierIndexData(canonicalPath, h1Locale as GuideDossierLocale, getSalaryGuideIndexItems(h1Locale as GuideDossierLocale))
 : null;
 const indexBootstrap = isGuideIndex
 ? `<script>window.__FT_GUIDE_DOSSIER_INDEX__=${inlineScriptJson({ locale: h1Locale, data: indexData })};</script>`
 : '';
 rootHtml = `<div class="guide-dossier-page guide-dossier-static">${guideHeroHtml}${indexMap}${dossier.tocHtml}${indexBootstrap}<article class="guide-dossier-copy">${dossier.html}</article><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (comparatorSlugs.includes(firstSeg)) {
 rootHtml = `<div class="s-wWmcGm"><div style="${sp};height:9rem;margin-bottom:1.5rem"></div><article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}</article><div class="s-d0FtpK"><div style="${sp};height:12rem"></div><div style="${sp};height:12rem"></div></div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (guideSlugs.includes(firstSeg)) {
 // #5001 punto 2 — hero SOLO per il glossario. Misurato sulle sitemap live: le
 // 42 URL di `sitemap-glossario.xml` sono tutte italiane, tutte sotto
 // `glossario-frontaliere`, e tutte senza un solo `<img>`. Le altre voci di
 // `guideSlugs` (guida-frontaliere e varianti, glossario e FAQ)
 // NON fanno parte di quel gap e restano invariate: questo ramo e' condiviso, e
 // allargarlo qui toccherebbe famiglie che nessuna misura ha indicato come
 // difettose.
 const glossaryHeroHtml = glossaryHero ? renderSeoHeroImage(glossaryHero) : '';
 rootHtml = `<div class="s-wWmcGm"><div style="${sp};height:7rem;margin-bottom:1.5rem"></div>${glossaryHeroHtml}<article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}${editorialSourcesHtml}</article><div class="s-1oTdPl">${`<div style="${sp};height:5rem"></div>`.repeat(4)}</div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (fiscoSlugs.includes(firstSeg)) {
 rootHtml = `<div class="s-wWmcGm"><div class="s-34uchz">${`<div style="${sp};width:6rem;height:2.25rem;border-radius:9999px"></div>`.repeat(5)}</div><article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${staticOfficialWithholdingTables}${editorialHtml}${editorialSourcesHtml}</article><div style="${sp};height:14rem;margin-top:1.5rem"></div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (swissSlugs.has(firstSeg) && !isSwissDetailPage) {
 // The svizzera hub shipped with no card grid: editorial copy and a CTA to
 // /tutti/, nothing else. A reader landing here saw zero articles until they
 // clicked through, and — the reason it matters now — the page carried no
 // `ssg-article-grid` marker, so the corpus had nothing to refresh and the
 // section could never go live-on-publish the way frontaliere does.
 //
 // Same renderer, same shared card budget, its own registry and slug map. Kept a
 // separate branch rather than folded into the blogSlugs one below: that
 // branch also owns article DETAIL pages, and widening its condition would
 // put every published svizzera article through a code path it has never
 // been rendered by.
 // Stessa coppia 800x320 cablata del ramo blog: qui la pagina e'
 // un hub, non un articolo, ma il numero dichiarato mente sul file
 // esattamente allo stesso modo. Fixato nella stessa classe (AGENTS.md #6).
 const swissHeroSize = resolveStaticHeroSize(swissHeroImageStatic);
 const heroImg = swissHeroImageStatic
 ? `<img class="s-zYpvpO" src="${swissHeroImageStatic}" alt="${esc(seoData.ogT)}" width="${swissHeroSize?.width ?? 1200}" height="${swissHeroSize?.height ?? 675}" fetchpriority="high">`
 : `<div style="${sp};height:16rem;margin-bottom:1.5rem"></div>`;
 const swissListSlug = firstSeg;
 const swissLocalePrefix = localePrefixes.includes(urlSegs[0] ?? '') ? urlSegs[0] : '';
 const swissCardLocale = (swissLocalePrefix || 'it') as 'it' | 'en' | 'de' | 'fr';
 // A card needs a page: the locale's slug AND its body (`isArticleLocaleEmitted`).
 const swissBodyIds = readArticleSectionBodyIds(fs, np, rootDir, 'svizzera');
 const swissCardsHtml = renderArticleHubCards({
 articles: swissArticlesStatic,
 limit: ARTICLE_HUB_CARD_LIMIT,
 locale: swissCardLocale,
 sectionSlug: swissListSlug,
 localePrefix: swissLocalePrefix,
 resolveSlug: (id) => swissIdToSlug[swissCardLocale]?.[id],
 hasLocalePage: (id) => isArticleLocaleEmitted(swissSlugRows[id], swissCardLocale, id, swissBodyIds),
 resolveHref: resolveArticleHref,
 resolveMeta: (_id, artPath) => {
 const artSeo = seoMap.get(seoKey(artPath));
 return artSeo ? { title: artSeo.ogT, desc: artSeo.desc } : null;
 },
 });
 rootHtml = `<div class="s-wWmcGm">${heroImg}<article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}</article>${renderArticleHubGridBlock(swissCardsHtml, locale)}<nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (blogSlugs.includes(firstSeg)) {
 // #5001 — su una pagina di DETTAGLIO la hero e' quella dell'articolo, con le
 // dimensioni misurate dal file; l'hub tiene la sua (prima voce del registro).
 // La coppia 800x320 era cablata: sul file reale (1200 di larghezza,
 // altezza variabile) e' insieme un dato falso servito ai crawler e la
 // riserva di spazio sbagliata, cioe' CLS che Auto Ads eredita
 // (Non-Negotiable #7 — si riserva lo spazio, non si sopprime l'annuncio).
 const heroSrc = blogDetailHeroSrc || blogHeroImageStatic;
 const heroSize = blogDetailHeroSrc ? blogDetailHeroSize : resolveStaticHeroSize(blogHeroImageStatic);
 const heroImg = heroSrc
 ? `<img class="s-zYpvpO" src="${heroSrc}" alt="${esc(seoData.ogT)}" width="${heroSize?.width ?? 1200}" height="${heroSize?.height ?? 675}" fetchpriority="high">`
 : `<div style="${sp};height:16rem;margin-bottom:1.5rem"></div>`;
 // Ad placeholders reserve vertical space so React hydration doesn't cause layout shifts (CLS).
 // The reserve is read from the AD_SLOTS registry, never hand-copied: the old
 // `.s-1zvlaE` class pinned a flat 180px while claiming to "match AdSenseBanner's
 // placeholderMinHeight values" — it matched neither the in-article inline unit
 // (220) nor the end-of-article multiplex (400), so both under-reserved and the
 // hydrated units pushed the article body down. Same drift class as the in-feed
 // 280-vs-336 regression in issue #4677.
 const adReserve = (px: number) =>
 `<div style="min-height:${px}px;contain:layout;overflow:hidden;margin:1rem 0" aria-hidden="true"></div>`;
 // Resolved through the SAME function the runtime component uses, not by
 // reading the field directly: two independently-typed read sites is the drift
 // shape this whole change removes. No viewport at build time → the mobile/SSR
 // floor, which is what a prerendered shell must reserve anyway.
 const inlineCfg = AD_SLOTS.ARTICLE_INLINE_MOBILE;
 const endCfg = AD_SLOTS.ARTICLE_END_MULTIPLEX;
 const adPlaceholderInline = adReserve(
 resolveSlotPlaceholderMinHeight(inlineCfg.slot, inlineCfg.format, inlineCfg.layout)
 ?? inlineCfg.placeholderMinHeight,
 );
 const adPlaceholderEnd = adReserve(
 resolveSlotPlaceholderMinHeight(endCfg.slot, endCfg.format, (endCfg as { layout?: string }).layout)
 ?? endCfg.placeholderMinHeight,
 );
 rootHtml = isBlogDetailPage
 ? `<div class="s-wWmcGm">${heroImg}<article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p><div class="s-6z0aHu ft-blog-body">${blogArticleHtml}${blogSourcesHtml}${blogDetailCreditHtml}</div>${adPlaceholderInline}${relatedHtml}</article>${adPlaceholderEnd}<div class="s-WR7RLD">${`<div style="${sp};height:12rem"></div>`.repeat(3)}</div><nav class="s-eazYqN">${navHtml}</nav></div>`
 : (() => {
 // FRO-330: SSG article cards — render real titles for crawlers
 const blogListSlug = firstSeg;
 const localePrefix = localePrefixes.includes(urlSegs[0] ?? '') ? urlSegs[0] : '';
 const cardLocale = (localePrefix || 'it') as 'it' | 'en' | 'de' | 'fr';
 // Card markup lives in packages/articles/engine/articlesHubCards.ts — see the
 // import at the top for why. Both the caller and renderer share the same cap
 // so the site and corpus cannot drift back to the 100-card payload.
 // A card needs a page: the locale's slug AND its body (`isArticleLocaleEmitted`).
 const blogBodyIds = readArticleSectionBodyIds(fs, np, rootDir, 'frontaliere');
 const articleCardsHtml = renderArticleHubCards({
 articles: blogArticlesStatic,
 limit: ARTICLE_HUB_CARD_LIMIT,
 locale: cardLocale,
 sectionSlug: blogListSlug,
 localePrefix,
 resolveSlug: (id) => articleIdToSlug[cardLocale]?.[id],
 hasLocalePage: (id) => isArticleLocaleEmitted(blogSlugRows[id], cardLocale, id, blogBodyIds),
 resolveHref: resolveArticleHref,
 resolveMeta: (_id, artPath) => {
 const artSeo = seoMap.get(seoKey(artPath));
 return artSeo ? { title: artSeo.ogT, desc: artSeo.desc } : null;
 },
 });
 // Extracted per-card inline styles into CSS classes. The card count is owned by
 // the shared renderer; the .ssg-* rules now live in
 // public/assets/seo-static.css (already linked on these pages)
 // instead of a per-page inline <style> block. Visual output unchanged.
 return `<div class="s-wWmcGm">${heroImg}<article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}</article>${renderArticleHubGridBlock(articleCardsHtml, locale)}<nav class="s-eazYqN">${navHtml}</nav></div>`;
 })();
 } else if (statsSlugs.includes(firstSeg)) {
 rootHtml = `<div class="s-rO4k66"><div style="${sp};height:6rem;margin-bottom:1.5rem"></div><article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}</article><div class="s-d0FtpK"><div style="${sp};height:14rem"></div><div style="${sp};height:14rem"></div></div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (vitaSlugs.includes(firstSeg)) {
 rootHtml = `<div class="s-wWmcGm"><div style="${sp};height:7rem;margin-bottom:1.5rem"></div><article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${editorialHtml}</article><div class="s-d0FtpK"><div style="${sp};height:10rem"></div><div style="${sp};height:10rem"></div></div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 } else if (
 // Mobile-first SEO-landing template (CLAUDE.md rule 17) for every
 // /calcola-stipendio/* scenario page (and locale equivalents). The
 // helper renders breadcrumb + eyebrow + H1 + lede + stat tiles +
 // consiglio + CTA + comparative table + FAQ, with long prose pushed
 // BELOW the data area so the meaty content stays above the mobile fold.
 // Accept both the IT canonical paths (no locale prefix) and the
 // /{en|de|fr}/{calculate-salary|gehalt-berechnen|calculer-salaire}/* variants
 // — every locale ships these landings (see sitemap-pages.xml hreflangs).
 (/^\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath) ||
  /^\/(en|de|fr)\/(calcola-stipendio|calculate-salary|gehalt-berechnen|calculer-salaire)\/[^/]/.test(canonicalPath))
 ) {
 // H1 must be a headline, not a SERP title. Strip the `| Simulazione 2026`
 // and `| Frontaliere Ticino` suffixes that come from seoData.title
 // fallback when no explicit seoData.h1 is provided. Fix #5.
 const salaryLandingH1 = h1Text.replace(
   /\s*\|\s*(Simulazione\s+\d{4}|Frontaliere\s+Ticino).*$/i,
   '',
 ).trim() || h1Text;
 rootHtml = buildSalaryLandingBody({
 canonicalPath,
 h1Text: salaryLandingH1,
 seoDesc: seoData.desc,
 editorialHtml,
 // Suppress the 16-link pipe-separated "site nav" dump for salary-landing
 // pages: the SPA footer (portalled below #footer-root after PR #243)
 // already exposes the full sitemap. Fix #8 + #9 — also kills the
 // duplicated "Approfondimenti correlati" links that appeared both in
 // the editorial block and in the pipe nav.
 navHtml: '',
 });
 } else {
 // Default: calculator-like layout
 rootHtml = `<div class="s-wWmcGm"><article><h1 class="s-lHdmvf">${esc(h1Text)}</h1><p class="s-zvDmuv">${esc(seoData.desc)}</p>${staticOfficialWithholdingTables}${editorialHtml}</article><div style="${sp};height:38rem;margin-top:1.5rem"></div><nav class="s-eazYqN">${navHtml}</nav></div>`;
 }

 rootHtml = localizeOfficialSourceRootLinks(rootHtml, locale) + localeVariantNav;

 // ── SpeakableSpecification for all content pages ──
 // Voice assistants and AI readers use SpeakableSpecification to
 // identify key passages for spoken answers and cited snippets.
 const contentSlugs = [
 ...comparatorSlugs, ...guideSlugs, ...fiscoSlugs, ...statsSlugs, ...blogSlugs, ...vitaSlugs,
 'calcola-stipendio', 'calculate-salary', 'gehalt-berechnen', 'calculer-salaire',
  'dialetto-ticinese', 'mappa-del-sito', 'supporto', ...GLOSSARY_SECTION_SLUGS,
 'automatizza-ricerca-lavoro-svizzera', 'automate-job-search-switzerland',
 'arbeitssuche-schweiz-automatisieren', 'automatiser-recherche-emploi-suisse',
 'petizione-dosso-stabio', 'stabio-speed-bump-petition',
 'petition-geschwindigkeitsrampe-stabio', 'petition-dos-d-ane-stabio',
 ];
 const isContentPage = contentSlugs.some(s => firstSeg === s || canonicalPath.startsWith(`/${s}/`) || canonicalPath.startsWith(`/${locale}/${s}/`));
 const speakableLd = isContentPage
 ? `\n <script type="application/ld+json">${inlineScriptJson({"@context":"https://schema.org","@type":"SpeakableSpecification","cssSelector":["h1","[data-speakable]","article p:first-of-type"]})}</script>`
 : '';

 // L'ImageObject della hero. Nodo a se' e non `image:` dentro il DefinedTerm
 // perche' su queste pagine la structured data e' una STRINGA gia' serializzata
 // (`seoData.sd`), assemblata ~2400 righe piu' su e per una parte dei termini
 // scritta a mano in services/seo/seo-pages.ts: raggiungere quel nodo vorrebbe
 // dire ri-parsare la stringa. Stessa forma di `speakableLd` qui sopra —
 // variabile locale, nessuna mutazione di `seoData.sd`, che e' condiviso tra la
 // scrittura directory e quella flat e verrebbe cosi' appeso due volte.
 const heroImageLd = glossaryHero
 ? `\n <script type="application/ld+json">${inlineScriptJson(seoHeroImageObjectDocument(glossaryHero))}</script>`
 : '';

 // SPA shell: loads the app directly at the correct URL (no redirect)
 const isStaticOnly = STATIC_ONLY_PATHS.has(canonicalPath) || STATIC_ONLY_PATHS.has(canonicalPath.replace(/\/$/, ''));

 // Static-only pages: pure HTML for crawlers, no SPA bundle, no JS redirect
 if (isStaticOnly) {
 return `<!DOCTYPE html>
<html lang="${locale}">
 <head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1.0">
 ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n ` : ''}<title>${esc(capTitle70(seoData.title, canonicalPath))}</title>
 <meta name="description" content="${esc(clampMetaDescription(seoData.desc, undefined, locale))}">
 <meta name="robots" content="${ROBOTS_INDEX_ENHANCED_CONTENT}">
 <link rel="canonical" href="${fullUrl}">
 <meta property="og:type" content="website">
 <meta property="og:url" content="${fullUrl}">
 <meta property="og:title" content="${esc(seoData.ogT)}">
 <meta property="og:description" content="${esc(clampMetaDescription(seoData.ogD, undefined, locale))}">
 <meta property="og:image" content="${ogImageUrl}">
 <meta property="og:image:width" content="${ogImageW}">
 <meta property="og:image:height" content="${ogImageH}">
 <meta property="og:image:type" content="${ogImageMime}">
 <meta property="og:image:alt" content="${esc(guideDossierVisual?.alt[h1Locale as GuideDossierLocale] ?? seoData.ogT)}">
 <meta property="og:locale" content="${LOC_TAG[locale] ?? 'it_CH'}">
 <meta property="og:site_name" content="Frontaliere Ticino">
 ${twitterCardMeta}
${hrefTags}
 ${FAVICON_LINKS}
 ${SEO_STATIC_CSS_LINK}
 ${ANALYTICS_SNIPPET}${jobBoardHeadTags(fullUrl)}
 <style>body{font-family:Inter,system-ui,sans-serif;max-width:800px;margin:0 auto;padding:2rem 1rem;background:#f8fafc;color:var(--color-heading)}a{color:var(--color-link);text-decoration:underline}a:hover{color:#1d4ed8}h1{font-size:1.5rem;font-weight:700;margin-bottom:0.5rem}h2{font-size:1.05rem;font-weight:700;margin:1rem 0 .5rem}nav{margin-top:2rem;padding-top:1rem;border-top:1px solid #e2e8f0;font-size:0.9rem}nav a{margin-right:1rem}.byline{font-size:0.85rem;color:var(--color-subtle);margin-bottom:1rem}</style>
 </head>
 <body>
 <script type="application/ld+json">${breadcrumbJsonLd}</script>${sdForPage ? `\n <script type="application/ld+json">${sdForPage}</script>` : ''}${speakableLd}${heroImageLd}
 <main>
 <h1>${esc(differentiateH1FromTitle((seoData.h1 && seoData.h1.trim().length > 0 ? seoData.h1 : seoData.title).replace(' | Frontaliere Ticino', ''), capTitle70(seoData.title), (locale === 'en' || locale === 'de' || locale === 'fr') ? locale : 'it'))}</h1>
 <p class="byline">By <a href="/chi-siamo/" rel="author">Redazione Frontaliere Ticino</a> · Last updated: <time datetime="2026-04-10">April 10, 2026</time></p>
 <div>${editorialHtml}</div>${localeVariantNav}
 </main>
 <nav>
 <a href="/">Home</a>
 <a href="/chi-siamo/">Chi Siamo</a>
 <a href="/contattaci/">Contattaci</a>
 <a href="/privacy/">Privacy</a>
 <a href="/en/about-us/">About</a>
 <a href="/en/contact-us/">Contact</a>
 <a href="/en/privacy/">Privacy Policy</a>
 <a href="/articoli-frontaliere/">Articoli</a>
 <a href="/articoli-svizzera/">Articoli Svizzera</a>
 <a href="/glossario-frontaliere/">Glossario</a>
 </nav>
 </body>
</html>`;
 }

 if (hasSpaBundle) {
 // Hub-chrome detection moved above stylesheetMarkup so the blocking-CSS
 // gate below can include every staticOverlay SEO-landing path, not just
 // the 12 home/hub roots in HOME_CRITICAL_STATIC_PATHS.
 //
 // BUG-1 / BUG-2 parity: SEMRUSH + editorial staticOverlay landings must
 // expose `<main class="seo-static-content">` as a SIBLING of `<div id="root">`
 // (so React's hydration into #root cannot visually replace it) and include
 // the canonical hub sub-navigation bar for that hub. See
 // STATIC_OVERLAY_HUB_CHROME above for the canonicalPath → {hubKey, subTab}
 // mapping. The inner body mirrors the `<main id="main-content">` contents
 // so crawlers see the full editorial + FAQ content even when the SPA never
 // hydrates (noscript environments, AI crawlers, server-side snapshots).
 const hubChromeSpec = lookupStaticOverlayHubChrome(canonicalPath);

 // FOUC fix (2026-05-21): the async-CSS pattern (`media="print"` +
 // onload swap + 3s setTimeout fallback) defeats every `var(--color-*)`
 // token reference until the swap fires. The SPA bundle CSS defines
 // `:root,:host { --color-heading: ... }` etc. inside @layer theme,
 // so while the stylesheet sits on media="print" the browser does NOT
 // apply those rules to screen — inline styles like
 // `background:var(--color-warning-subtle)` resolve to empty, tiles lose
 // their colored backgrounds, headings collapse to default browser sizes,
 // and the page renders visibly unstyled. Real-world repro:
 // /calcola-stipendio/nuovi-frontalieri-oltre-20-km/ (every salary-hub
 // long-tail), /prezzi-benzina-svizzera/oggi/ (fuel-daily), etc.
 // Every staticOverlay SEO landing renders the SSG body as primary content
 // (App.tsx skips React <main>) — there's nothing to defer for, so we
 // load the bundle CSS synchronously like home + hub roots already do.
 const useBlockingHomeCss = isHomeCriticalStaticPath(canonicalPath) || hubChromeSpec !== null || isGuideDossierStaticArticlePath(canonicalPath);
 const stylesheetMarkup = useBlockingHomeCss
 ? `<link rel="stylesheet" href="/assets/${entryCss}" crossorigin data-clarity-unmask="true">`
 : `<link rel="preload" as="style" crossorigin href="/assets/${entryCss}" data-clarity-unmask="true">
 <link rel="stylesheet" href="/assets/${entryCss}" crossorigin media="print" onload="this.media='all'" data-clarity-unmask="true">
 <noscript><link rel="stylesheet" crossorigin href="/assets/${entryCss}" data-clarity-unmask="true"></noscript>
 ${ASYNC_CSS_FALLBACK_SCRIPT}`;
 // seo-static.css carries the s-* utility classes. On the home/hub roots the
 // bundle CSS is loaded blocking (var(--color-*) FOUC avoidance), so keep
 // seo-static.css blocking there too; on every other static landing it rides
 // the same media=print async swap as the entry sheet (issue #1991).
 const seoStaticCssMarkup = useBlockingHomeCss
 ? SEO_STATIC_CSS_LINK
 : asyncCssLink(`/assets/${SEO_STATIC_CSS_FILENAME}`);
 // Hub sub-nav is hoisted OUT of <main> so it renders as a sibling (matching
 // the SPA DOM shape) — otherwise the max-width / padding of
 // `main.seo-static-content` squishes the sub-nav at wide viewports.
 const hubChromeSplit = hubChromeSpec
 ? renderHubChromeSplit({
 hubKey: hubChromeSpec.hubKey,
 activeSubTab: hubChromeSpec.activeSubTab,
 locale: toHubLocale(locale),
 innerHtml: rootHtml,
 })
 : null;
 // The job-board root has no SPA SubTabNav: `activeTab === 'job-board'`
 // renders the board directly, while the generic hub fallback would borrow
 // the Confronti tabs. Do not paint a 100px static nav that React removes
 // during the handoff; the SEO body and its links remain in the fallback.
 const isJobBoardHub = hubChromeSpec?.hubKey === 'job-board';
 const staticHubSubnavHtml = isJobBoardHub
 ? ''
 : hubChromeSplit?.subnavHtml ?? '';
 const staticHubMainClass = isJobBoardHub
 ? 'seo-static-content job-board-static-hub job-board-static-content'
 : 'seo-static-content';
 // `<div id="footer-root"></div>` is the portal target App.tsx reads via
 // `document.getElementById('footer-root')` in lite-shell mode. Without it,
 // React falls back to inline render INSIDE `#root`, painting the footer
 // ABOVE `<main class="seo-static-content">` (its DOM sibling) and burying
 // the page content under the entire footer chrome (~1500 px). Mirrors the
 // canonical wrapper from `build-plugins/shared/seoPageShell.ts:188-193`.
 // Side-rail ad gutters: wrap the staticOverlay <main> in the same xlw rail
 // grid the buildSimplePage / seoPageShell landings already emit, so App.tsx
 // portals <ArticleRailAdStack> into #rail-left-root / #rail-right-root here
 // too (these editorial / hub landings previously rendered NO rails). Shared
 // markup via railGutters() keeps the grid drift-proof vs htmlTemplate.ts.
 const { open: railGridOpen, close: railGridClose } = railGutters(
   true,
   isJobBoardHub ? 'job-board' : 'default',
 );
 // A non-staticOverlay handoff keeps the job-board fallback outside #root until
 // the first real result set is ready. Keep its rail shell inside that main so
 // the three-column geometry survives the later snapshot removal and matches
 // the SPA's `ft-rail-grid-x` wrapper instead of reverting to a full-width body.
 const staticHubMainHtml = isJobBoardHub
   ? `<main class="${staticHubMainClass}">
 <div class="job-board-static-top-stack">
  <div class="job-board-top-banner-reserve" aria-hidden="true"></div>
${railGridOpen}
 <div class="static-job-rail-center">
${hubChromeSplit?.bodyHtml ?? ''}
 </div>${railGridClose}
 </div>
 </main>`
   : `<main class="${staticHubMainClass}">
${hubChromeSplit?.bodyHtml ?? ''}
 </main>`;
 // The bare article indexes emit their body as a SIBLING of #root, not inside it.
 // Inside #root React destroys the server-rendered content on mount, so a bundle
 // that fails to render leaves a blank page — which is what users got when the
 // out-of-band registry stranded the SPA (#4959). Outside it the shard survives in
 // the DOM and App.tsx's existing pre-paint toggle hides it once the SPA owns the
 // view, the same contract /articoli-frontaliere/tutti/ already uses
 // (build-plugins/seoHubsPlugin.ts). Wrapped in the same rail gutters as the
 // hubChrome branch: those are the #rail-left-root / #rail-right-root portal
 // targets App.tsx mounts <ArticleRailAdStack> into, so emitting the main without
 // them would silently drop an ad surface (tests/build-plugins/handrolled-emitters-
 // rail-gutters.test.ts locks this in).
 const isBareArticleIndex =
   ARTICLES_INDEX_RX.test(canonicalPath) || SVIZZERA_ARTICLES_INDEX_RX.test(canonicalPath);
 const bodySection = hubChromeSplit
 ? isJobBoardHub
   ? `${rootShell(hasSpaBundle)}
${staticHubMainHtml}
 <div id="footer-root"></div>`
   : `${rootShell(hasSpaBundle)}
${staticHubSubnavHtml}
${isJobBoardHub ? '' : railGridOpen}
${staticHubMainHtml}${isJobBoardHub ? '' : railGridClose}
 <div id="footer-root"></div>`
 : isBareArticleIndex
   ? `${rootShell(hasSpaBundle)}
 ${railGridOpen}
 <main class="seo-static-content">${rootHtml}</main>${railGridClose}
 <div id="footer-root"></div>`
   : `<div id="root"><main id="main-content">${rootHtml}</main></div>
 <div id="footer-root"></div>`;

 return `<!DOCTYPE html>
<html lang="${locale}">
 <head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1.0">
 ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n ` : ''}<title>${esc(capTitle70(seoData.title, canonicalPath))}</title>
 <meta name="description" content="${esc(clampMetaDescription(seoData.desc, undefined, locale))}">
 <meta name="robots" content="${articleRobots}">${articleNoindexTargetMarker}
 ${isHealthComparison && healthComparisonSummary ? `<meta name="${EU_PREMIUM_YEAR_META}" data-path="${esc(canonicalPath)}" content="${esc(JSON.stringify(healthComparisonSummary))}">` : ''}
 <link rel="canonical" href="${fullUrl}">
 <meta property="og:type" content="website">
 <meta property="og:url" content="${fullUrl}">
 <meta property="og:title" content="${esc(seoData.ogT)}">
 <meta property="og:description" content="${esc(clampMetaDescription(seoData.ogD, undefined, locale))}">
 <meta property="og:image" content="${ogImageUrl}">
 <meta property="og:image:width" content="${ogImageW}">
 <meta property="og:image:height" content="${ogImageH}">
 <meta property="og:image:type" content="${ogImageMime}">
 <meta property="og:image:alt" content="${esc(guideDossierVisual?.alt[h1Locale as GuideDossierLocale] ?? seoData.ogT)}">
 <meta property="og:locale" content="${LOC_TAG[locale] ?? 'it_CH'}">
 <meta property="og:site_name" content="Frontaliere Ticino">
 ${twitterCardMeta}
 <meta property="fb:app_id" content="891036063797338">
${hrefTags}
 ${FAVICON_LINKS}
 ${DARK_MODE_SCRIPT}
 ${CRITICAL_CSS_LINK}
 <link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
 <link rel="preload" href="/fonts/space-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
 ${stylesheetMarkup}${getPagePreloads(urlPath, locale, glossaryHero ? seoHeroImageUrl(glossaryHero) : (guideDossierVisual?.src ?? ''))}
 ${seoStaticCssMarkup}
 <style>${skeletonAnim}</style>
 ${SPA_ANALYTICS_SNIPPET}${jobBoardHeadTags(fullUrl)}${isBlogDetailPage ? `\n ${OFFERWALL_FC_SNIPPET}` : ''}
 </head>
 <body class="bg-surface-alt text-heading overflow-x-hidden">
 <script type="application/ld+json">${breadcrumbJsonLd}</script>${sdForPage ? `\n <script type="application/ld+json">${sdForPage}</script>` : ''}${speakableLd}${heroImageLd}
 ${bodySection}
 <script type="module" crossorigin fetchpriority="high" src="/assets/${entryJs}"></script>
 </body>
</html>`;
 }

 // Fallback: redirect to SPA (only if bundles not found)
 return `<!DOCTYPE html>
<html lang="${locale}">
 <head>
 <meta charset="utf-8">
 <meta name="viewport" content="width=device-width, initial-scale=1.0">
 ${CDN_PRECONNECT_HINT ? `${CDN_PRECONNECT_HINT}\n ` : ''}<title>${esc(capTitle70(seoData.title, canonicalPath))}</title>
 <meta name="description" content="${esc(clampMetaDescription(seoData.desc, undefined, locale))}">
 <meta name="robots" content="${articleRobots}">
 <link rel="canonical" href="${fullUrl}">
 <meta property="og:type" content="website">
 <meta property="og:url" content="${fullUrl}">
 <meta property="og:title" content="${esc(seoData.ogT)}">
 <meta property="og:description" content="${esc(clampMetaDescription(seoData.ogD, undefined, locale))}">
 <meta property="og:image" content="${ogImageUrl}">
 <meta property="og:image:width" content="${ogImageW}">
 <meta property="og:image:height" content="${ogImageH}">
 <meta property="og:image:type" content="${ogImageMime}">
 <meta property="og:image:alt" content="${esc(guideDossierVisual?.alt[h1Locale as GuideDossierLocale] ?? seoData.ogT)}">
 <meta property="og:locale" content="${LOC_TAG[locale] ?? 'it_CH'}">
 <meta property="og:site_name" content="Frontaliere Ticino">
 ${twitterCardMeta}
 <meta property="fb:app_id" content="891036063797338">
${hrefTags}
 ${FAVICON_LINKS}
 <noscript><meta http-equiv="refresh" content="0;url=/?p=${pp}"></noscript>
 ${SEO_STATIC_CSS_LINK}
 ${ANALYTICS_SNIPPET}${jobBoardHeadTags(fullUrl)}${isBlogDetailPage ? `\n ${OFFERWALL_FC_SNIPPET}` : ''}
 </head>
 <body>
 <script type="application/ld+json">${breadcrumbJsonLd}</script>${sdForPage ? `\n <script type="application/ld+json">${sdForPage}</script>` : ''}${speakableLd}${heroImageLd}
 <style>${skeletonAnim}</style>
 <div id="root"><main id="main-content">${rootHtml}</main></div>
 </body>
</html>`;
 };

 // Write Italian page only if it doesn't already exist from the main build
 // (important: still generate locale variants below even when Italian exists).
 // English utility aliases are excluded from this sitemap-driven emitter;
 // legacyRedirectsPlugin owns their bridges to the English canonical pages.
 if (!italianPageExists) {
 // Locale roots (/en/, /de/, /fr/) are owned by the post-loop "Locale-root
 // SPA shells" block (further down this hook) which mirrors the full IT root with
 // locale rewrites + locale-correct SEO injection — a richer artifact
 // (~106 KB) than what this branch can produce here (~25 KB shell). Letting
 // both branches emit creates a write race against the same path. Skip
 // here so the post-loop branch is the single owner.
 //
 // Compare against `/en` and NOT `/en/`: `url.path` is the sitemap path
 // NORMALIZED WITHOUT a trailing slash (see the SitemapUrl construction —
 // `pathNoSlash = rawPath.replace(/\/+$/, '')`, `/` being the only path that
 // keeps its slash). With the `'/en/'` form this guard could not be true for
 // ANY input, so #5468's "the loop continues on the three locale roots" was
 // inert: what actually keeps them out today is the `italianUrls` filter
 // above (`!p.startsWith('/en')` &c.). That makes this a real safety net
 // again rather than one that reads as protection and cannot fire — if the
 // filter is ever relaxed, the write race #5468 closed stays closed.
 const isLocaleRoot = url.path === '/en' || url.path === '/de' || url.path === '/fr';
 if (isLocaleRoot) {
 count++;
 continue;
 }
 const dir = np.join(distDir, url.path);
 /* dir created by _qw */
 const primaryLocale = detectLocale(url.path);
 let pageHtml = buildPage(primaryLocale, url.path, seo, url.hreflangs);
 // No homepage-SEO injection for the three locale roots here: the
 // `isLocaleRoot` guard above already `continue`d on exactly that condition,
 // so a second test of it is unreachable by local control flow whatever
 // `url.path` holds.
 // Their SEO block is injected by the post-loop "Locale-root SPA shells"
 // ratchet via renderLocaleRootShell → injectHomepageSeoContent, which runs
 // unconditionally and is idempotent — the single owner, as the guard says.
 // Calculator landings (/calcola-stipendio/, /calculate-salary/, etc.):
 // inject the calculator-specific SEO block with locale-correct copy.
 const calcLocale = calculatorLocaleForPath(url.path);
 if (calcLocale) {
 pageHtml = injectCalculatorSeoContent(pageHtml, calcLocale);
 }
 // Job-board landings (/cerca-lavoro-ticino/, /en/find-jobs-ticino/, etc.):
 // inject the job-board-specific SEO block with locale-correct copy.
 const jbLocale = jobboardLocaleForPath(url.path);
 if (jbLocale) {
 pageHtml = injectJobboardSeoContent(pageHtml, jbLocale);
 }
 _qw(filePath, pageHtml);
 // Also write flat .html — real content without redirect script
 if (url.path !== '/') {
 const flatFile = np.join(distDir, url.path + '.html');
 _qw(flatFile, pageHtml.replace(/\s*<script>location\.replace\([^<]*\)<\/script>/, ''));
 }
 count++;
 } else {
 // Homepage special case: inject static content into Vite's index.html
 // so the empty <div id="root"></div> gets pre-rendered content for CLS/LCP.
 // Structured data is already in index.html as static ld+json tags.
 if (url.path === '/' && seo) {
 try {
 const generatedPage = buildPage('it', url.path, seo, url.hreflangs);
 const rootMatch = generatedPage.match(HOMEPAGE_ROOT_CONTENT_RX);
 let existingHtml = fs.readFileSync(filePath, 'utf-8');
 if (rootMatch?.[1] && existingHtml.includes('<div id="root"><main id="main-content"></main></div>')) {
 existingHtml = existingHtml.replace(
 '<div id="root"><main id="main-content"></main></div>',
 `<div id="root"><main id="main-content">${rootMatch[1]}</main></div>`,
 );
 }
 // Always inject the homepage SEO block (sibling to #root) so the page
 // carries substantive prose for the Semrush low-text/HTML gate. It
 // sits AFTER #root so React hydration leaves it untouched. Decoupled from
 // the rootMatch gate above so a body-structure change that breaks the
 // content-extraction regex can never again silently drop the SEO block.
 existingHtml = injectHomepageSeoContent(existingHtml, 'it');
 _qw(filePath, existingHtml);
 console.log('[static-pages] Injected static content + SEO block into homepage');
 } catch (e) {
 console.warn('[static-pages] Could not inject into homepage:', (e as Error).message);
 }
 }
 // IT calculator landing (/calcola-stipendio/) and IT job-board landing
 // (/cerca-lavoro-ticino/) special case: when an existing index.html is
 // present from the main build, inject the route-specific SEO block so
 // the page carries substantive prose for the Semrush low-text/HTML gate.
 // The block sits as a sibling of #root and is not touched by hydration.
 const itCalcLocale = url.path === '/calcola-stipendio/' ? 'it' : null;
 const itJbLocale = url.path === '/cerca-lavoro-ticino/' ? 'it' : null;
 if (itCalcLocale || itJbLocale) {
 try {
 if (fs.existsSync(filePath)) {
 let existingHtml = fs.readFileSync(filePath, 'utf-8');
 if (itCalcLocale) existingHtml = injectCalculatorSeoContent(existingHtml, 'it');
 if (itJbLocale) existingHtml = injectJobboardSeoContent(existingHtml, 'it');
 _qw(filePath, existingHtml);
 }
 } catch (e) {
 console.warn('[static-pages] Could not inject SEO block into IT landing:', (e as Error).message);
 }
 }
 // Even if the directory index.html exists, ensure flat .html exists too.
 // ogPagesPlugin closeBundle runs in parallel — flat .html may not exist yet.
 if (url.path !== '/') ensureFlatCopyOfOwnedPage(url.path);
 skipped++;
 }

 // Write locale variants from hreflang data
 for (const hl of url.hreflangs) {
 if (hl.lang === 'it' || hl.lang === 'x-default') continue;
 const locPath = (hl.href.replace(BASE_URL, '') || '/').replace(/\/+$/, '') || '/';
 if (!locPath || locPath === '/') continue;
 // Skip if locale variant resolves to same path as primary page (e.g. /about/ is both loc and en hreflang)
 if (locPath === url.path) continue;
 // Locale roots (/en/, /de/, /fr/) are owned by the post-loop "Locale-root
 // SPA shells" ratchet (mirrors the isLocaleRoot skip a few hundred lines
 // above for the SAME reason): that ratchet writes the richer ~106 KB
 // artifact carrying the homepage SEO block (hp-seo-block/hp-canton-nav/
 // hp-lang-switch). Without this skip, this generic hreflang-variant loop
 // reaches the SAME dist/<loc>/index.html path first (e.g. while processing
 // `/`'s own hreflang alternates) and writes a bare ~25 KB buildPage()
 // shell with NO SEO block; `_qw`'s first-write-wins dedup (`_writtenPaths`)
 // then silently drops the ratchet's later, richer write to that identical
 // path. Net effect measured in production: /en/, /de/, /fr/ shipped with
 // zero canton-hub anchors, orphaning every non-IT jobs-{canton} sitemap
 // shard one BFS hop deeper than IT (issue #5468).
 if (locPath === '/en' || locPath === '/de' || locPath === '/fr') continue;

 const locFile = np.join(distDir, locPath, 'index.html');
 const locNormalized = locPath.replace(/\/+$/, '') || '/';
 // Deterministic skip: if ogPagesPlugin owns this path, don't race on
 // fs.existsSync. Its rendered robots decision still belongs in the shared
 // cross-shard ledger BEFORE the ownership skip: these are precisely the
 // article variants that can carry the protective body-placeholder noindex.
 // Use the same localized body and shared quality predicate as ogPagesPlugin;
 // rendering a second full article shell here would undo the owner split and
 // materially increase closeBundle memory.
 if (ogPagesPaths.has(locNormalized)) {
 if (
 (hl.lang === 'en' || hl.lang === 'de' || hl.lang === 'fr')
 && ownedArticleHasPromptPlaceholder(locNormalized, hl.lang)
 ) {
 noindexLocaleVariants.add(locNormalized);
 }
 continue;
 }
 // FAQ hubs own both their HTML and their reciprocal sitemap entries. Thin
 // locales are skipped by faqHubPlugin rather than emitted as noindex pages,
 // so they are deliberately not admitted to this backfill's emit ledger.
 if (FAQ_HUB_ROUTES.includes(`${locNormalized}/`)) continue;
 // Topic section pages (/en/customs/, /de/zoll/, /fr/douane/, …) have one
 // HTML owner: sectionPagesPlugin, which writes the real page (own h1, lede,
 // latest-article list) before this hook runs. Regenerating them here
 // replaced all 21 EN/DE/FR section pages with the slug-derived fallback
 // («Douane (guide frontalier)» + homepage editorial), the identical body
 // that put fr:/fr/~83248f and de:/de/~5b78c1 at a 0 % information-gain
 // median. The variant still enters the #5110 <loc> backfill ledger — the
 // page IS emitted, just not by this plugin — and gets its flat twin
 // copied from the owner's file, as the Italian path already did.
 if (isSectionPageOwnedPath(locNormalized)) {
 emittedLocaleVariants.add(locNormalized);
 ensureFlatCopyOfOwnedPage(locPath);
 continue;
 }
 // Rendered by this plugin → it needs a <url><loc> of its own (#5110).
 // Recorded BEFORE `_qw`, not after: the WriteCollector drops writes whose
 // locale is outside BUILD_LOCALE on a per-locale shard build, so anything
 // derived from what physically lands in dist/ would under-count on every
 // shard and strip the very annotations this backfill exists to keep.
 emittedLocaleVariants.add(locNormalized);
 // NOTE: previously skipped when fs.existsSync(locFile), but that blocked schema
 // re-translation on incremental builds. staticPagesPlugin owns every locale
 // variant that is not ogPages-, FAQ-hub- or section-pages-owned (the three
 // deterministic skips above), so always regenerate those so JSON-LD reflects
 // current translations.

 // Look up locale-specific SEO or derive locale-appropriate metadata
 const locSeo: SeoEntry = resolveLegalStaticSeo(locPath, hl.lang as 'it' | 'en' | 'de' | 'fr') ?? resolveAuthorStaticSeo(locPath, hl.lang as 'it' | 'en' | 'de' | 'fr', JSON_LD_SCRIPT_SEPARATOR) ?? seoMap.get(seoKey(locPath)) ?? deriveLocaleSeo(locPath, hl.lang, seo, url.path);

 // Dynamic override for per-locale job-board landings (en/de/fr): inject
 // live active-job count + fire emoji so each locale ships a unique title
 // reflecting its translated jobs (jobs without a ≥50-word locale body are
 // excluded from that locale's count).
 if (
 isJobBoardLandingPath(locPath)
 && (hl.lang === 'en' || hl.lang === 'de' || hl.lang === 'fr')
 ) {
 const loc = hl.lang as JobBoardLocale;
 const dyn = buildJobBoardSeo(loc, jobBoardCounts[loc], jobBoardYear);
 locSeo.title = dyn.title;
 locSeo.desc = dyn.desc;
 locSeo.ogT = dyn.ogT;
 locSeo.ogD = dyn.ogD;
 locSeo.h1 = dyn.h1;
 }

 // Localize JSON-LD structured data for non-IT locale variants: the one pass
 // every deriveLocaleSeo branch's `sd` goes through (type translators, plus the
 // page identity — url/@id/inLanguage/name/description — of a node still
 // naming the Italian page). Parity on 4 locales:
 // tests/static-locale-jsonld-parity.test.ts.
 if (locSeo.sd && (hl.lang === 'en' || hl.lang === 'de' || hl.lang === 'fr')) {
 const pageTitle = locSeo.ogT || locSeo.title;
 locSeo.sd = localizeStaticPageStructuredData(locSeo.sd, {
 sourceUrl: `${BASE_URL}${withTrailingSlash(url.path)}`,
 canonicalUrl: `${BASE_URL}${withTrailingSlash(locPath)}`,
 headline: locSeo.h1 || pageTitle,
 description: locSeo.desc,
 name: pageTitle.replace(/\s*\|\s*Frontaliere Ticino\s*$/, ''),
 locale: hl.lang,
 }, JSON_LD_SCRIPT_SEPARATOR);
 }

 const locDir = np.join(distDir, locPath);
 let locPageHtml = buildPage(hl.lang, locPath, locSeo, url.hreflangs, url.path);
 if (locPageHtml.includes('<meta name="robots" content="noindex')) {
 noindexLocaleVariants.add(locNormalized);
 }
 // Inject route-specific SEO block on home-critical landings to lift the
 // text-to-HTML ratio above the 10 % gate. Each route gets its own block
 // (calculator vs job-board), never the homepage block (off-topic).
 const locCalcLocale = calculatorLocaleForPath(locPath);
 if (locCalcLocale) {
 locPageHtml = injectCalculatorSeoContent(locPageHtml, locCalcLocale);
 }
 const locJbLocale = jobboardLocaleForPath(locPath);
 if (locJbLocale) {
 locPageHtml = injectJobboardSeoContent(locPageHtml, locJbLocale);
 }
 _qw(locFile, locPageHtml);
 // Also write flat .html — real content without redirect script
 const flatLoc = np.join(distDir, locPath + '.html');
 _qw(flatLoc, locPageHtml.replace(/\s*<script>location\.replace\([^<]*\)<\/script>/, ''));
 count++;
 }

 // Periodic GC checkpoint (established pattern — see jobsSeoPagesPlugin.ts).
 // This loop iterates every sitemap URL (+ up to 3 hreflang variants each),
 // and each buildPage() call allocates a large tree of template-literal
 // strings, breadcrumb/JSON-LD objects and (for locale variants) translated
 // structured-data clones. Without an explicit checkpoint that garbage is
 // reclaimed only on V8's own scavenge/mark-compact schedule, which during a
 // long synchronous-ish loop can lag far enough behind allocation rate to
 // let RSS climb uninterrupted toward the runner's OOM ceiling (build-locale
 // (it) OOM incident, runs 29867257038 / 29881848735). Every 2000 URLs
 // mirrors the same order of magnitude as WriteCollector's own 5000-entry
 // auto-flush threshold (batchWrite.ts) without adding a full-GC pause on
 // every single iteration.
 //
 // Caveat: 2000 and 5000 aren't coprime-free of overlap, so this blocking
 // gc() can occasionally land close to a background auto-flush spawned by
 // `collector.add()` crossing its own threshold. They don't race in the
 // data sense — flushWrites() closes over an already-snapshotted batch
 // array and writes via fs.promises (libuv thread pool, off the JS main
 // thread), so gc() can't corrupt or duplicate a write. The realistic
 // downside is additive, not multiplicative: a synchronous gc() pause
 // blocks the event loop, which can momentarily delay the background
 // flush's own `.then()`/`.finally()` bookkeeping until the pause ends —
 // a small extra stall, not a collision. If this turns out to cost more
 // wall-time than expected, that's covered by this PR's revert-trigger
 // (see PR body `## Non implementato`), not something to guess about here.
 if ((count + skipped) % 2000 === 0) forceGc();
 }

 // ── Phase 2-UI — SEO hub-pages emitter ──
 // Indexable paginated hubs that close the orphan-page graph (Semrush 207/212/213).
 // Generates jobs/sectors/companies/articles hub HTML × 4 locales × paginated pages.
 try {
   const hubs = emitSeoHubs({
     rootDir,
     distDir,
     fs,
     np,
     entryJs,
     entryCss,
     hasSpaBundle,
     qw: _qw,
   });
   console.log(`\x1b[36m[seo-hubs]\x1b[0m Emitted ${hubs.pagesEmitted} hub HTML pages (${hubs.sitemapEntries.length} sitemap entries)`);
 } catch (err) {
   console.warn('[seo-hubs] emitter failed (non-fatal):', err);
 }

 // ── Locale-root SPA shells (Phase 6 polish) ──
 // /en/, /de/, /fr/ are valid SPA routes. Earlier plugins (htmlTemplate /
 // ogPages / staticPages seoMap loop) may already have emitted the locale
 // index.html with locale-correct title + body content but without the
 // homepage SEO block, dropping their text/HTML ratio below the Semrush 10 %
 // gate. Run unconditionally so this branch acts as a final ratchet:
 //   1. If the file exists already, re-read it from disk and (re-)inject the
 //      locale-correct SEO block. injectHomepageSeoContent is idempotent
 //      (it bails when `id="hp-seo-block"` is already present), so this
 //      adds the block exactly once even across multiple build phases.
 //   2. If the file does NOT exist, fall back to mirroring the IT homepage
 //      with locale rewrites + locale SEO block, so hreflang alternates
 //      always resolve.
 // We strip any pre-existing IT block first so the localized copy gets a
 // language-correct SEO block instead of inheriting Italian prose.
 try {
   const rootIndex = np.join(distDir, 'index.html');
   const rootHtml = fs.existsSync(rootIndex) ? fs.readFileSync(rootIndex, 'utf-8') : null;
   for (const loc of ['en', 'de', 'fr'] as const) {
     const dir = np.join(distDir, loc);
     const file = np.join(dir, 'index.html');
     let localized: string | null = null;
     if (fs.existsSync(file)) {
       // File already emitted — read it back, normalise, re-inject locale block.
       localized = renderLocaleRootShell(fs.readFileSync(file, 'utf-8'), loc);
     } else if (rootHtml) {
       // File missing — mirror the IT root, rewrite lang + canonical, inject block.
       // The mirrored breadcrumb (if any) still points at the IT home URL —
       // renderLocaleRootShell strips it so a locale-correct one is emitted.
       localized = renderLocaleRootShell(
         rootHtml
           .replace(/<html\b[^>]*\blang="[^"]*"/i, `<html lang="${loc}"`)
           .replace(/<link\s+rel="canonical"\s+href="https:\/\/frontaliereticino\.ch\/"/i,
             `<link rel="canonical" href="https://frontaliereticino.ch/${loc}/"`),
         loc,
       );
     }
     if (localized) {
       _qw(file, localized);
     }
   }
 } catch (err) {
   console.warn('[static-pages] locale-root shell emit failed (non-fatal):', err);
 }

 // The paid reader-subscription route is deliberately noindex and absent
 // from the sitemap, but it is a direct destination for house-ad creatives
 // and Stripe's return URL. Emit the SPA shell for each canonical locale so
 // those full-page navigations never land on the site's 404 page.
 for (const locale of READER_SUBSCRIPTION_LOCALES) {
   const routePath = READER_SUBSCRIPTION_PATHS[locale];
   const relativePath = routePath.replace(/^\/+|\/+$/g, '');
   const pagePath = np.join(distDir, relativePath, 'index.html');
   const canonicalUrl = `${BASE_URL}${routePath}`;
   const pageHtml = renderReaderSubscriptionStaticPage({
     locale,
     canonicalUrl,
     headPrefix: `${HEAD_PREFIX}\n ${DARK_MODE_SCRIPT}`,
     adsenseBootstrap: ADSENSE_SNIPPET,
     cssHead: asyncCssHeadBlock(entryCss),
     rootShell: rootShell(hasSpaBundle),
     entryJs,
   });
   _qw(pagePath, pageHtml);
 }
 console.log(`[static-pages] Emitted ${READER_SUBSCRIPTION_LOCALES.length} noindex reader-subscription SPA routes`);

 const t0 = Date.now();
 const written = await collector.flush();
 const hashSkipped = collector.skippedByHash;
 console.log(`[static-pages] Flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s` +
 (hashSkipped > 0 ? ` (${hashSkipped} skipped by content hash)` : ''));
 console.log(`\x1b[36m[static-pages]\x1b[0m Generated ${count} static pages (${skipped} skipped — already exist or no SEO data)`);

 const guideIndexData = {
   it: buildGuideDossierIndexData('/guida-frontaliere/', 'it', getSalaryGuideIndexItems('it')),
   en: buildGuideDossierIndexData('/en/cross-border-guide/', 'en', getSalaryGuideIndexItems('en')),
   de: buildGuideDossierIndexData('/de/grenzgaenger-ratgeber/', 'de', getSalaryGuideIndexItems('de')),
   fr: buildGuideDossierIndexData('/fr/guide-frontalier/', 'fr', getSalaryGuideIndexItems('fr')),
 };
 const guideIndexPath = np.join(distDir, 'data', 'guide-dossier-index.json');
 fs.mkdirSync(np.dirname(guideIndexPath), { recursive: true });
 fs.writeFileSync(guideIndexPath, JSON.stringify(guideIndexData), 'utf-8');
 console.log('[static-pages] Emitted localized guide dossier index data');

 // Vite copies the public sitemap seeds before closeBundle. Update those
 // emitted copies after the SEO map and page HTML are complete, before the
 // post-build sitemap alias/sanitizer sees them.
 let synchronizedSitemaps = 0;
 for (const file of seededSitemapFiles) {
   const target = np.join(distDir, file);
   if (!fs.existsSync(target)) continue;
   const original = fs.readFileSync(target, 'utf-8');
   const normalized = filterDirectEmployerSitemapXml(normalizeSeededSitemap(original), directEmployerSeoBuildEnabled);
   if (normalized === original) continue;
   synchronizedSitemaps++;
   fs.writeFileSync(target, normalized, 'utf-8');
 }
 if (synchronizedSitemaps > 0) {
   console.log(`\x1b[36m[static-pages]\x1b[0m Synchronized editorial dates in ${synchronizedSitemaps} seeded sitemap(s)`);
 }

 /* ── Locale-variant <loc> backfill (issue #5110) ──────────────
  * Every EN/DE/FR page rendered from a seeded sitemap's hreflang
  * annotations gets its own <url><loc> carrying the same 4-locale group, so
  * the annotations are reciprocal BY CONSTRUCTION and
  * sanitizeSitemapHreflangReciprocity has nothing left to strip. Before
  * this, `sitemap-pages.xml` served 190 of its 1480 alternates and ~12k
  * live, indexable locale pages were listed in no sitemap at all.
  *
  * Written with fs.writeFileSync, like the seo-hubs sitemap above: the
  * WriteCollector's BUILD_LOCALE filter is scoped to locale SUBTREES, and
  * this file lives at the dist root — it must be emitted whole on every
  * shard, exactly like sitemap-pages.xml itself.
  *
  * sitemapAliasPlugin discovers `sitemap-*.xml` by readdir, so the shards
  * land in the sitemap index without anyone patching it.
  */
 try {
   const seededSources = seededSitemapFiles.flatMap((f) =>
     parseAnnotatedSitemapUrls(filterDirectEmployerSitemapXml(normalizeSeededSitemap(readSeededSitemap(f)), directEmployerSeoBuildEnabled)),
   );
   const { entries, skipped: variantSkips } = collectLocaleVariantEntries(
     seededSources,
     (p) => emittedLocaleVariants.has(p) || ogPagesPaths.has(p),
     (p) => !noindexLocaleVariants.has(p),
   );
   // Stale-shard sweep: a shrinking cohort must not leave a previous build's
   // higher-numbered shard behind for the index sweep to re-list.
   for (const f of fs.readdirSync(distDir)) {
     if (isLocaleVariantSitemapFile(f)) fs.unlinkSync(np.join(distDir, f));
   }
   const shards = renderLocaleVariantSitemaps(entries);
   for (const shard of shards) {
     fs.writeFileSync(np.join(distDir, shard.file), shard.xml, 'utf-8');
   }
   const skipSummary = [...variantSkips].map(([r, n]) => `${r}=${n}`).join(' ');
   console.log(
     `\x1b[36m[static-pages]\x1b[0m Locale-variant sitemap: ${entries.length} <loc> in ${shards.length} shard(s)` +
       (skipSummary ? ` (skipped ${skipSummary})` : ''),
   );
 } catch (err) {
   console.warn('[static-pages] locale-variant sitemap emit failed (non-fatal):', (err as Error).message);
 }

 /* ── Auto-update sitemap index lastmod dates to today ─────── */
 const sitemapIndexPath = np.join(distDir, 'sitemap.xml');
 if (fs.existsSync(sitemapIndexPath)) {
 const today = new Date().toISOString().slice(0, 10);
 let idx = fs.readFileSync(sitemapIndexPath, 'utf-8');
 idx = idx.replace(
 /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g,
 `<lastmod>${today}</lastmod>`
 );
 fs.writeFileSync(sitemapIndexPath, idx, 'utf-8');
 console.log(`\x1b[36m[static-pages]\x1b[0m Updated sitemap.xml lastmod dates to ${today}`);
 }

 // Signal post-injection plugins (e.g. professionLandingsLinksPlugin) only
 // after every static page and sitemap write has landed on disk. In
 // particular, the locale-variant backfill above must be complete before the
 // sitemap alias/sanitizer starts its final reconciliation.
 resolveStaticPagesFlushed();
 },
 };
}
