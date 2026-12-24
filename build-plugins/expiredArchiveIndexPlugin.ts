/**
 * Vite build plugin that emits the expired-jobs archive (BFS-1, issues #20660
 * and #20953): per language (EN/DE/FR) an index, one page per canton x expiry
 * month (`page-N` only above 250 links) and a `noindex,follow` bridge at the
 * URL of every window group that is empty today. Also writes one small sitemap
 * per language, which sitemapAliasPlugin lists in the index of sitemaps.
 *
 * The population is the one `sitemap-jobs-expired-*` lists for that language,
 * plus the former addresses of closed jobs, which left the sitemap only
 * (2026-12-24): jobsSeoPagesPlugin collects the rows where it decides the sitemap
 * `<loc>` (same predicate, same Search Console evidence, inside the build of
 * each language) and hands them over through buildSignals. Nothing travels
 * between builds. See build-plugins/shared/expiredArchiveIndex.ts for the plan.
 *
 * Standalone, modelled on jobRecencyPagesPlugin: the much larger
 * jobsSeoPagesPlugin stays untouched except for the hand-off.
 */

import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import { BASE_URL } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { clampMetaDescription } from './shared/titleSuffix';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { getCantonDisplayName } from './shared/cantonDisplay';
import { ALL_CANTON_CODES, SECTION_LEGACY_TI_PATH } from './shared/cantonSection';
import { getExpiredArchiveRows, jobsSeoPagesFlushed, shouldAwaitJobsSeoPagesFlushed } from './shared/buildSignals';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { dropOverwrittenLocs } from './relatedSearchClustersPlugin';
import {
  EXPIRED_ARCHIVE_LOCALES,
  expiredArchiveEmittedPaths,
  expiredArchiveGuaranteedDomain,
  expiredArchiveHandoffGaps,
  planExpiredArchiveServed,
  type ExpiredArchiveRow,
  expiredArchiveSitemapFile,
  expiredArchiveSitemapPaths,
  planExpiredArchive,
  renderExpiredArchiveBridge,
  renderExpiredArchiveGroupPage,
  renderExpiredArchiveIndex,
  renderExpiredArchiveSitemap,
  type ExpiredArchiveCantonLabel,
  type ExpiredArchiveLocale,
  type ExpiredArchivePageMeta,
  type ExpiredArchivePlan,
} from './shared/expiredArchiveIndex';

const OG_LOCALE: Record<ExpiredArchiveLocale, string> = {
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const cantonLabel: ExpiredArchiveCantonLabel = (key, locale) => getCantonDisplayName(key.toUpperCase(), locale);

/** Canton URL keys that can own a bridge: the URL groups of the canton table, lower-case. */
const BRIDGE_CANTON_KEYS: readonly string[] = ALL_CANTON_CODES.map((code) => code.toLowerCase());

/** `sitemap-jobs-expired.xml` and its numbered shards, the sitemap the archive mirrors. */
const EXPIRED_SITEMAP_FILE_RX = /^sitemap-jobs-expired(?:-\d+)?\.xml$/u;

/** Every `<loc>` of the expired job sitemaps written into `distDir` by this build. */
export function readExpiredSitemapLocs(distDir: string): string[] {
  if (!fs.existsSync(distDir)) return [];
  const locs: string[] = [];
  for (const file of fs.readdirSync(distDir)) {
    if (!EXPIRED_SITEMAP_FILE_RX.test(file)) continue;
    const xml = fs.readFileSync(np.join(distDir, file), 'utf-8');
    for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/gu)) locs.push(match[1].trim());
  }
  return locs;
}

/**
 * Paths of the rows whose page THIS build serves as an indexable, self-canonical
 * document: the check the job sitemaps go through (`dropOverwrittenLocs`, the one
 * related-search-clusters applies to `sitemap-jobs*.xml`), with a missing file
 * counting as not served. Exported for tests.
 */
export async function servedArchivePaths(
  rows: readonly ExpiredArchiveRow[],
  distDir: string,
): Promise<Set<string>> {
  const kept = await dropOverwrittenLocs(distDir, rows.map((row) => `${BASE_URL}${row.path}`), {
    inspectForeignPresent: true,
    keepMissing: false,
    preserveCanonicalExemptions: true,
    label: 'expired-archive',
  });
  const served = new Set<string>();
  for (const loc of kept) served.add(new URL(loc).pathname);
  return served;
}

/** One complete HTML document of the archive. Exported for tests. */
export function renderExpiredArchiveDocument(
  locale: ExpiredArchiveLocale,
  page: ExpiredArchivePageMeta,
  distDir: string,
): string {
  const canonicalUrl = `${BASE_URL}${page.path}`;
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: page.breadcrumb.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: `${BASE_URL}${item.path}`,
    })),
  });
  const collectionLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: page.h1,
    url: canonicalUrl,
    inLanguage: locale,
  });
  return buildSeoPageHtml({
    locale,
    title: page.title,
    description: clampMetaDescription(page.description, undefined, locale),
    canonicalUrl,
    robots: page.robots,
    ogLocale: OG_LOCALE[locale],
    jsonLdScripts: page.robots === 'index,follow' ? [breadcrumbLd, collectionLd] : [breadcrumbLd],
    bodyHtml: page.bodyHtml,
    distDir,
    skipMainWrap: true,
  });
}

/** Every document of one language's plan, as `[urlPath, html]`. Exported for tests. */
export function renderExpiredArchivePlan(
  plan: ExpiredArchivePlan,
  distDir: string,
): Array<{ path: string; html: string; robots: string }> {
  const liveJobsPath = SECTION_LEGACY_TI_PATH[plan.locale];
  const documents: ExpiredArchivePageMeta[] = [];
  // Always: the index URL is linked (home, sitemap) and self-mapped (compat) whenever the language has an archive.
  documents.push(renderExpiredArchiveIndex(plan, cantonLabel, liveJobsPath));
  for (const group of plan.groups) {
    for (const page of group.pages) {
      documents.push(renderExpiredArchiveGroupPage(plan, group, page, cantonLabel, liveJobsPath));
    }
  }
  for (const bridge of plan.bridges) documents.push(renderExpiredArchiveBridge(plan, bridge, cantonLabel));
  return documents.map((document) => ({
    path: document.path,
    robots: document.robots,
    html: renderExpiredArchiveDocument(plan.locale, document, distDir),
  }));
}

export function expiredArchiveIndexPlugin(rootDir: string): Plugin {
  return {
    name: 'expired-archive-index',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      const distDir = np.resolve(rootDir, 'dist');
      // The producer owns the rows and publishes them when its expired sweep
      // ends. FAST_BUILD omits it: then there are no rows and nothing is emitted.
      if (shouldAwaitJobsSeoPagesFlushed()) await jobsSeoPagesFlushed;
      const rowsByLocale = getExpiredArchiveRows();
      // Fail closed on a lost handoff. The producer and this plugin run in the
      // same stage of the staged build (ssg), so the rows cross in memory; if
      // they ever stop doing so the archive would silently come out empty while
      // the expired sitemap still lists the language. Only the build that owns
      // the sitemap (IT) can see it, and it must not publish that.
      if (shouldEmitLocale('it')) {
        const gaps = expiredArchiveHandoffGaps(readExpiredSitemapLocs(distDir), rowsByLocale);
        if (gaps.length > 0) {
          throw new Error(
            `[expired-archive] sitemap-jobs-expired lists ${gaps.join(', ')} but the archive rows handed off by jobs-seo-pages are `
            + `${rowsByLocale === null ? 'missing' : 'empty'} for it: the producer and this plugin must run in the same build stage`,
          );
        }
      }
      if (!rowsByLocale) {
        console.log('\x1b[36m[expired-archive]\x1b[0m no producer rows: archive not emitted');
        return;
      }
      if (!fs.existsSync(distDir)) return;

      const t0 = Date.now();
      const nowMs = Date.now();
      const lastmod = new Date(nowMs).toISOString().slice(0, 10);
      const collector = new WriteCollector({ distDir, pluginName: 'expiredArchiveIndexPlugin' });
      const summary: string[] = [];
      for (const locale of EXPIRED_ARCHIVE_LOCALES) {
        const rows = rowsByLocale[locale] ?? [];
        const options = { cantonKeys: BRIDGE_CANTON_KEYS, nowMs };
        const full = planExpiredArchive(locale, rows, options);
        // Pages: only the language this build owns, and only the jobs whose page
        // this build serves self-canonical (the archive never links a redirect
        // or an alias). The main build cannot see those pages: its sitemap lists
        // the URLs of the full plan, and the owning build keeps each of them
        // alive as a `noindex,follow` bridge when no real page is left on it.
        // The owning build ALWAYS emits the index (a bridge-style one when no job
        // is served) plus the bridge of every window group, even for a language
        // with no row at all: that is the domain the Search Console compat
        // self-maps. A shard also writes its own sitemap so that its sitemap
        // check sees the pages it published; the main build (which owns IT)
        // writes the three.
        let plan = full;
        let lost = 0;
        if (shouldEmitLocale(locale)) {
          const served = await servedArchivePaths(rows, distDir);
          const result = planExpiredArchiveServed(locale, rows, served, options);
          plan = result.plan;
          lost = result.lostPaths.length;
          const emitted = new Set(expiredArchiveEmittedPaths(plan));
          const unemitted = expiredArchiveGuaranteedDomain(locale, BRIDGE_CANTON_KEYS, nowMs).filter((url) => !emitted.has(url));
          if (unemitted.length > 0) {
            throw new Error(`[expired-archive] ${locale}: ${unemitted.length} guaranteed URL(s) have no page, e.g. ${unemitted[0]}`);
          }
          // The sitemap and the home link of the main build promise the full plan.
          for (const url of expiredArchiveSitemapPaths(full)) {
            if (!emitted.has(url)) throw new Error(`[expired-archive] ${locale}: ${url} is in the sitemap but has no page`);
          }
          for (const document of renderExpiredArchivePlan(plan, distDir)) {
            collector.add(np.join(distDir, document.path, 'index.html'), document.html);
            collector.add(np.join(distDir, `${document.path.replace(/\/+$/u, '')}.html`), document.html);
          }
        }
        if (full.pageCount > 0 && (shouldEmitLocale(locale) || shouldEmitLocale('it'))) {
          const listed = shouldEmitLocale('it') ? full : plan;
          fs.writeFileSync(
            np.join(distDir, expiredArchiveSitemapFile(locale)),
            renderExpiredArchiveSitemap(expiredArchiveSitemapPaths(listed), BASE_URL, lastmod),
            'utf-8',
          );
        }
        summary.push(`${locale}=${plan.rowCount}/${rows.length} jobs/${plan.pageCount} pages/${plan.bridges.length} bridges (${lost} kept as bridge)`);
      }
      await collector.flush();
      console.log(`\x1b[36m[expired-archive]\x1b[0m ${summary.join(' ')} in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
    },
  };
}
