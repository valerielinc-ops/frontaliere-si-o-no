/**
 * «Public administration» page of each canton, Ticino excluded:
 * `/{canton section}/{amministrazione-pubblica|…}/` in the four languages.
 *
 * The open listings of the cantonal, communal and federal administrations in
 * the canton, grouped by employer. Which cantons get the page is decided in
 * `shared/publicAdminCantons`; every other address of the family gets a
 * `noindex,follow` bridge to the canton job board, so none answers 404.
 *
 * Rows, ad units and in-feed positions are those of the profession × city
 * landings (`professionCityInsights`).
 */
import type { Plugin } from 'vite';
import fs from 'node:fs';
import np from 'node:path';

import {
  BASE_URL,
  DRIVEBY_AD_SNIPPET,
  MIN_INDEXABLE_WORDS,
  buildCanonicalBridgePage,
  countHtmlBodyWords,
} from './constants';
import { WriteCollector } from './batchWrite';
import { buildCantonSectorHubPath, SECTOR_HUB_DISPLAY } from './jobSectorLanding';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import { cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { resolveCantonSection, resolveJobCanton, type CantonLocale } from './shared/cantonSection';
import { getCantonDisplayName } from './shared/cantonDisplay';
import { readJobsArrayStrict } from './shared/readJobsDatasetStrict';
import { getTrafficEvidenceFilter } from './shared/trafficEvidenceFilter';
import { escHtml as esc } from './shared/htmlEscape';
import { declaredWorkload, localizedContract, titleCaseLocalityIfLowercase } from './shared/jobCardHtml';
import { adSlotHtml, endOfContentMultiplexHtml, infeedAdListItemHtml } from './lib/adSlotHtml';
import { isInfeedAdExperimentActiveFromEnv, shouldSuppressManualInfeedAd } from '../services/adExperiment';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { formatDeadlineSentence, formatPostingDay, renderPostedDateTime } from './shared/jobPostedDate';
import { sanitizeJobTitleForDisplay, stripLiteralMarkdown } from './shared/stripLiteralMarkdown';
import {
  BREADCRUMB_CLASS,
  BREADCRUMB_LINK_CLASS,
  CTA_PRIMARY_CLASS,
} from './shared/seoContentTokens';
import {
  buildPublicAdminPath,
  PUBLIC_ADMIN_CANTONS,
  PUBLIC_ADMIN_LOCALES,
} from './shared/publicAdminPaths';
import {
  planPublicAdminCantons,
  type PublicAdminCanton,
  type PublicAdminListing,
} from './shared/publicAdminCantons';
import {
  PUBLIC_ADMIN_COPY,
  publicAdminCantonPhrase,
  publicAdminDescription,
  publicAdminHeadlines,
} from './shared/publicAdminCopy';
import { companyHubSegment } from './shared/publicAdminLinks';
import { localizedJobDisplayTitle } from '../scripts/lib/job-title-identity.mjs';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';
import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { PART_TIME_MAX_WORKLOAD, workloadPercent } from '../scripts/lib/employment-workload.mjs';

export const PUBLIC_ADMIN_SITEMAP_FILE = 'sitemap-public-admin.xml';
/** Rows per employer: the employer page is one click away and the page stays light. */
export const PUBLIC_ADMIN_MAX_ROWS_PER_EMPLOYER = 30;
const MAX_DEADLINE_ROWS = 5;
/** In-feed ads of a list longer than INFEED_AD_ABOVE_ROWS, after these rows. */
const INFEED_AD_ABOVE_ROWS = 4;
const INFEED_AD_ROWS: ReadonlySet<number> = new Set([3, 12, 21]);

const OG_LOCALE: Record<CantonLocale, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };

const sectionRoot = (locale: CantonLocale, canton: string): string =>
  `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, canton)}/`;

function jobHref(listing: PublicAdminListing, locale: CantonLocale): string {
  const { job } = listing;
  return buildCanonicalJobDetailPath(
    locale,
    { canton: job.canton, location: job.location },
    activeJobPersistedSlugForLocale(job, locale),
    resolveJobCanton(job),
  );
}

const jobTitle = (listing: PublicAdminListing, locale: CantonLocale): string =>
  sanitizeJobTitleForDisplay(String(localizedJobDisplayTitle(listing.job, locale)).replace(/\s+/g, ' ').trim());

const offerRow = (href: string, title: string, meta: readonly string[]): string =>
  `<li class="border-b border-edge"><a class="block py-3" href="${esc(href)}"><span class="block font-semibold text-heading">${esc(title)}</span><span class="block text-sm text-muted">${meta.filter(Boolean).join(' · ')}</span></a></li>`;

/** Place, declared workload and contract, then only the dates the source states. */
function listingMeta(listing: PublicAdminListing, locale: CantonLocale, title: string): string[] {
  const { job, deadline } = listing;
  const { pensum, contract } = declaredWorkload(job, title);
  const place = titleCaseLocalityIfLowercase(stripLiteralMarkdown(String(job.addressLocality || job.location || '').trim()));
  // A «40 %» title must not sit next to a guessed «full-time».
  const type = contract === 'full-time' && workloadPercent(title) < PART_TIME_MAX_WORKLOAD ? 'part-time' : contract;
  const posted = resolveReportedPostingDate(job);
  return [
    esc(place),
    /\d\s*%/.test(title) ? '' : pensum,
    type === 'other' ? '' : esc(localizedContract(type, locale)),
    posted ? renderPostedDateTime(posted, locale, { sentence: true }) : '',
    deadline ? `<time datetime="${deadline}">${esc(formatDeadlineSentence(deadline, locale))}</time>` : '',
  ];
}

function hreflangPathsOf(canton: string): HreflangPaths {
  return Object.fromEntries(
    PUBLIC_ADMIN_LOCALES.map((locale) => [locale, buildPublicAdminPath(locale, canton)]),
  ) as unknown as HreflangPaths;
}

/** Applicant tracking hosts are not the administration's own site. */
const HOSTED_PORTAL_DOMAIN = /(?:^|\.)(?:umantis|prospective|refline|solique)\./;

export function renderPublicAdminCantonPage(opts: {
  locale: CantonLocale;
  data: PublicAdminCanton;
  distDir?: string;
}): { html: string; words: number } {
  const { locale, data, distDir } = opts;
  const { canton, total } = data;
  const copy = PUBLIC_ADMIN_COPY[locale];
  const at = publicAdminCantonPhrase(locale, canton);
  const { title, h1 } = publicAdminHeadlines(locale, canton, total);
  const canonicalPath = buildPublicAdminPath(locale, canton);
  const homeHref = locale === 'it' ? '/' : `/${locale}/`;
  const cantonHref = sectionRoot(locale, canton);

  const employers = data.employers.map((entry) => ({
    ...entry,
    name: entry.employer.names[locale],
    shown: entry.listings.slice(0, PUBLIC_ADMIN_MAX_ROWS_PER_EMPLOYER),
  }));

  const withDeadline = employers
    .flatMap(({ name, listings }) => listings.filter((l) => l.deadline).map((listing) => ({ name, listing })))
    .sort((a, b) => a.listing.deadline.localeCompare(b.listing.deadline)
      || String(a.listing.job.slug).localeCompare(String(b.listing.job.slug)));

  const breadcrumb = `<nav aria-label="breadcrumb" class="${BREADCRUMB_CLASS}">
<a href="${homeHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(copy.home)}</a>
<span aria-hidden="true">›</span>
<a href="${cantonHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(copy.cantonCrumb(at))}</a>
<span aria-hidden="true">›</span>
<span aria-current="page">${esc(copy.crumb)}</span>
</nav>`;

  const readOn = data.readOn
    ? `<p class="text-sm text-muted mt-2"><time datetime="${data.readOn}">${esc(copy.readOn(formatPostingDay(data.readOn, locale), employers.length))}</time></p>`
    : '';
  const header = `<header class="sx-hero"><h1 class="text-2xl sm:text-3xl font-display font-bold text-heading mt-2">${esc(h1)}</h1>${readOn}</header>`;

  const deadlines = withDeadline.length > 0
    ? `<section data-public-admin-deadlines class="mt-4"><h2 class="s-h2">${esc(copy.deadlines)}</h2><ul role="list" class="list-none p-0 m-0">${withDeadline
      .slice(0, MAX_DEADLINE_ROWS)
      .map(({ name, listing }) => offerRow(jobHref(listing, locale), jobTitle(listing, locale), [
        esc(name),
        `<time datetime="${listing.deadline}">${esc(formatDeadlineSentence(listing.deadline, locale))}</time>`,
      ]))
      .join('')}</ul></section>`
    : '';

  // One running position across the blocks, so the in-feed rows are those of a
  // single list, never after its last row.
  const shownTotal = employers.reduce((sum, e) => sum + e.shown.length, 0);
  const adsAllowed = shownTotal > INFEED_AD_ABOVE_ROWS
    && !shouldSuppressManualInfeedAd(canton, { active: isInfeedAdExperimentActiveFromEnv(process.env) });
  let position = 0;
  const itemList: string[] = [];
  const blocks = employers.map((entry) => {
    const rows = entry.shown.map((listing) => {
      const href = jobHref(listing, locale);
      const title = jobTitle(listing, locale);
      itemList.push(`${BASE_URL}${href}`);
      position += 1;
      const ad = adsAllowed && INFEED_AD_ROWS.has(position) && position < shownTotal ? infeedAdListItemHtml() : '';
      return offerRow(href, title, listingMeta(listing, locale, title)) + ad;
    }).join('');
    const official = entry.domain && !HOSTED_PORTAL_DOMAIN.test(entry.domain)
      ? ` · <a class="text-accent hover:underline" href="https://${esc(entry.domain)}/" rel="noopener">${esc(copy.officialSite(entry.domain))}</a>`
      : '';
    const capped = entry.listings.length > entry.shown.length ? ` ${esc(copy.newestOnly(entry.shown.length))}` : '';
    return `<section data-public-admin-employer="${esc(entry.hubSlug)}" class="mt-6"><h2 class="s-h2">${esc(entry.name)}: ${esc(copy.openings(entry.listings.length))}</h2>
<p class="my-2 text-sm"><a class="text-accent hover:underline" href="${sectionRoot(locale, canton)}${companyHubSegment(locale, entry.hubSlug)}/">${esc(copy.employerPage(entry.name))}</a>${official}${capped}</p>
<ul role="list" class="list-none p-0 m-0">${rows}</ul></section>`;
  }).join('\n');

  const sectorLinks = (['scuola', 'infermieri'] as const)
    .map((sector) => `<li><a class="inline-block py-3 text-accent hover:underline" href="${buildCantonSectorHubPath(locale, canton, sector)}">${esc(SECTOR_HUB_DISPLAY[locale][sector])} · ${esc(getCantonDisplayName(canton, locale))}</a></li>`)
    .join('');
  const notCounted = `<section class="mt-6"><h2 class="s-h2">${esc(copy.notCounted)}</h2><ul class="list-none p-0 m-0">${sectorLinks}</ul></section>`;

  const content = `<div class="cl-fun">${breadcrumb}
${header}
${deadlines}
${blocks}
${DRIVEBY_AD_SNIPPET}
${notCounted}
<p class="my-4"><a href="${cantonHref}" class="${CTA_PRIMARY_CLASS}">${esc(copy.allJobs(at))} →</a></p>
${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`;
  // The end multiplex is gated without the in-feed items, so they never displace it.
  const gateContent = content.replace(/<li class="ft-infeed-ad\b[\s\S]*?<\/li>/g, '');
  const bodyHtml = content.replace(
    /<\/div>$/,
    `${endOfContentMultiplexHtml({ indexable: true, contentHtml: gateContent })}</div>`,
  );

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.home, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 2, name: copy.cantonCrumb(at), item: `${BASE_URL}${cantonHref}` },
      { '@type': 'ListItem', position: 3, name: copy.crumb, item: `${BASE_URL}${canonicalPath}` },
    ],
  };
  // Links to the job details, never a nested JobPosting: this is a list page.
  const itemListLd = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: h1,
    numberOfItems: itemList.length,
    itemListElement: itemList.map((url, i) => ({ '@type': 'ListItem', position: i + 1, url })),
  };

  const html = buildSeoPageHtml({
    locale,
    title,
    description: publicAdminDescription({
      locale,
      canton,
      total,
      employers: employers.map((e) => ({ name: e.name, count: e.listings.length })),
      nextDeadline: withDeadline[0]?.listing.deadline ?? '',
      readOn: data.readOn,
    }),
    canonicalUrl: `${BASE_URL}${canonicalPath}`,
    hreflangHtml: renderHreflangTags(hreflangPathsOf(canton)),
    bodyHtml,
    jsonLdScripts: [breadcrumbLd, itemListLd].map((ld) => JSON.stringify(ld).replace(/</g, '\\u003c')),
    ogLocale: OG_LOCALE[locale],
    robots: 'index,follow',
    distDir,
  });
  return { html, words: countHtmlBodyWords(html) };
}

function renderBridge(locale: CantonLocale, canton: string): string {
  const copy = PUBLIC_ADMIN_COPY[locale];
  const at = publicAdminCantonPhrase(locale, canton);
  const targetPath = sectionRoot(locale, canton);
  const targetUrl = `${BASE_URL}${targetPath}`;
  const hreflangEntries = PUBLIC_ADMIN_LOCALES.map((l) => ({ hreflang: l as string, href: `${BASE_URL}${sectionRoot(l, canton)}` }));
  hreflangEntries.push({ hreflang: 'x-default', href: `${BASE_URL}${sectionRoot('it', canton)}` });
  return buildCanonicalBridgePage({
    canonicalUrl: targetUrl,
    pathLabel: targetPath,
    title: `${copy.crumb} ${at}`,
    description: copy.bridgeBody(at),
    body: copy.bridgeBody(at),
    ctaLabel: copy.allJobs(at),
    lang: locale,
    noindex: true,
    hreflangEntries,
  }).replace('</head>', `    <meta http-equiv="refresh" content="0; url=${targetUrl}">\n  </head>`);
}

function buildSitemap(paths: readonly string[]): string {
  const entries = paths
    .map((p) => `  <url>\n    <loc>${BASE_URL}${p}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.6</priority>\n  </url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export interface PublicAdminEmitResult {
  readonly pagePaths: string[];
  readonly bridgePaths: string[];
}

export async function emitPublicAdminCantonPages(opts: {
  rootDir: string;
  distDir: string;
  now?: number;
}): Promise<PublicAdminEmitResult> {
  const { rootDir, distDir, now = Date.now() } = opts;
  const result: PublicAdminEmitResult = { pagePaths: [], bridgePaths: [] };
  // Read from the shared ledger before the first await: the post-walk barrier releases it.
  const traffic = getTrafficEvidenceFilter(rootDir);
  const jobs = readJobsArrayStrict<object>(rootDir, 'public-admin-cantons');
  // A checkout without the dataset emits no job pages either.
  if (jobs.length === 0) return result;
  const plan = planPublicAdminCantons(jobs, { now, isPublished: (paths) => traffic.isPublished(paths) });

  const collector = new WriteCollector({ distDir, pluginName: 'publicAdminCantonPages' });
  const fileOf = (urlPath: string): string => np.join(distDir, urlPath.replace(/^\/+/, ''), 'index.html');
  for (const canton of PUBLIC_ADMIN_CANTONS) {
    const data = plan.get(canton);
    // All four languages or none, so no hreflang points at a bridge.
    const rendered = data?.hasPage
      ? PUBLIC_ADMIN_LOCALES.map((locale) => ({ locale, ...renderPublicAdminCantonPage({ locale, data, distDir }) }))
      : [];
    const isPage = rendered.length > 0 && rendered.every((r) => r.words >= MIN_INDEXABLE_WORDS);
    for (const locale of PUBLIC_ADMIN_LOCALES) {
      const path = buildPublicAdminPath(locale, canton);
      (isPage ? result.pagePaths : result.bridgePaths).push(path);
      if (!shouldEmitLocale(locale)) continue;
      collector.add(fileOf(path), isPage ? rendered.find((r) => r.locale === locale)!.html : renderBridge(locale, canton));
    }
  }

  // Written before any await, so the sitemap index finds it.
  cleanSitemapFiles(distDir, [PUBLIC_ADMIN_SITEMAP_FILE]);
  if (result.pagePaths.length > 0) {
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(np.join(distDir, PUBLIC_ADMIN_SITEMAP_FILE), buildSitemap(result.pagePaths), 'utf-8');
  }
  await collector.flush();
  return result;
}

export function publicAdminCantonPages(rootDir: string): Plugin {
  return {
    name: 'public-admin-canton-pages',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      const started = Date.now();
      const res = await emitPublicAdminCantonPages({ rootDir, distDir: np.resolve(rootDir, 'dist') });
      // eslint-disable-next-line no-console
      console.log(`[public-admin] emitted ${res.pagePaths.length} pages, ${res.bridgePaths.length} bridges in ${Date.now() - started} ms`);
    },
  };
}
