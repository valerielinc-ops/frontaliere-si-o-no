// Refresh the eight article-section landing pages from the live shell.
//
// The archive and topic-hub renderers already have a writer on the serving
// path. The root landing pages are different: their editorial shell is owned
// by the site, while the article grid is owned by the corpus. Keeping those
// responsibilities separate lets this repair preserve the shell and replace
// only the data-dependent grid, plus the title, H1 and descriptions: those come
// from the shared copy, because a shell that is only ever copied from itself
// keeps an old headline forever.

import fs from 'node:fs';
import path from 'node:path';

// This script preserves the live site shell rather than rebuilding it. Import
// the host wiring explicitly so the engine's shared X-card emitter can still
// be used for the head-only patch below.
import '../../build-plugins/articlesSiteShellBootstrap.ts';
import { ARTICLE_SECTION_CORE } from '../../build-plugins/shared/articleSectionCore.mjs';
import {
  readArticleExcerpts,
  readArticleSlugs,
  readBlogUrlSlugs,
} from '../../packages/articles/engine/shared/articleReaders.ts';
import { parseArticleRegistryEntries } from '../../packages/articles/engine/shared/articleRegistryEntries.ts';
import {
  ARTICLE_HUB_CARD_LIMIT,
  ensureArticleHubCards,
  renderArticleHubCards,
} from '../../packages/articles/engine/articlesHubCards.ts';
import { CANONICAL_OVERRIDE_FILES } from '../../packages/articles/engine/shared/canonicalOverrideFiles.mjs';
import { loadArticleRouteRedirects, resolveArticleRoutePath } from '../../packages/articles/engine/shared/articleRouteOwnership.mjs';
import { loadSwissArticleCanonicalOverrides } from '../../packages/articles/engine/shared/swissArticleCanonicalOverrides.ts';
import { isArticleLocaleEmitted, readArticleBodyIds } from '../../packages/articles/engine/shared/articleReaderSource.mjs';
import {
  hasBlogImageLeak,
  rewriteBlogImageRefs,
} from '../../packages/articles/engine/blogImageCdnFinalize.ts';
import { applyArticleHubLandingHead } from '../../packages/articles/engine/shared/articleHubLandingHead.ts';
import { buildTwitterCardMetaTags } from '../../packages/articles/engine/shared/twitterCardMeta.ts';
import { compareArticleSourceDates } from '../../services/articleSourceDates.ts';
import { localizeOfficialSourceRootLinks } from '../../build-plugins/shared/officialSourceRootLinks.ts';
import {
  articleCountMeasurement,
  formatArticleCountEvidence,
} from '../../build-plugins/shared/publishedMeasurements.mjs';
import { httpFetchAndReadWithRetry } from './transient-fetch.mjs';
import { readMetaContent as readSharedMetaContent } from './html-attr.mjs';

export const ARTICLE_HUB_LANDING_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
export const ARTICLE_HUB_LANDING_TIMEOUT_MS = 20_000;
const ARTICLE_HUB_LANDING_FETCH_RETRIES = 2;
const ARTICLE_HUB_LANDING_RETRY_BASE_MS = 1_000;
const FETCH_HEADERS = Object.freeze({
  'User-Agent': 'frontaliere-article-hub-refresh/1.0',
});

function landingPath(cfg, locale) {
  const prefix = locale === 'it' ? '' : `/${locale}`;
  return `${prefix}/${cfg.indexSlug[locale]}/`;
}

function relativeLandingPath(cfg, locale) {
  return path.posix.join(landingPath(cfg, locale).replace(/^\/+/, ''), 'index.html');
}

function sampleIds(ids) {
  const shown = ids.slice(0, 5).join(', ');
  return ids.length > 5 ? `${shown} (+${ids.length - 5} altri)` : shown;
}

function emptyResult(locales) {
  return {
    written: 0,
    pathsByLocale: Object.fromEntries(locales.map((locale) => [locale, []])),
    cardsByLocale: Object.fromEntries(locales.map((locale) => [locale, 0])),
    errors: [],
  };
}

function decodeBasicEntities(value) {
  return String(value ?? '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function readMetaContent(html, key) {
  return decodeBasicEntities(readSharedMetaContent(html, key));
}

const CLOUDFLARE_JS_DETECTION_RX =
  /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?__CF\$cv\$params(?:(?!<\/script>)[\s\S])*?<\/script>/g;

/**
 * Remove the JS-detection snippet Cloudflare injects into every HTML response.
 *
 * The shell this helper starts from is fetched through the public zone, so it
 * carries that snippet, and writing it back turned one response-time injection
 * into stored page content. Each refresh added a copy with a new ray id:
 * `/articoli-frontaliere/` reached 327 KB with 293 copies, 304 KB of its inline
 * script (GEO audit 2026-10-31). Cloudflare adds its own copy when it serves the
 * page, so removing all of them here also heals the hubs already affected.
 */
export function stripCloudflareJsDetection(html) {
  return String(html ?? '').replace(CLOUDFLARE_JS_DETECTION_RX, '');
}

function refreshFrontaliereEditorialClaims(html, measurement, locale) {
  if (locale !== 'it') return html;
  const evidence = formatArticleCountEvidence(measurement.count, measurement.date, locale);
  return String(html).replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, (paragraph) => {
    if (!paragraph.includes('<strong>Articoli Frontaliere</strong>')) return paragraph;
    return paragraph
      .replace(
        /con oltre\s+[\d.,]+\s+articoli di approfondimento dedicati ai lavoratori transfrontalieri tra Italia e Svizzera\./i,
        `con un corpus di ${evidence}.`,
      )
      .replace(
        /ratifica definitiva del telelavoro fino a 45 giorni/i,
        'ratifica del Protocollo sul telelavoro fino al 25%; i 45 giorni previsti dall’Accordo riguardano i mancati rientri per motivi professionali',
      );
  });
}

/**
 * Add the four X-card tags to a landing whose editorial shell is preserved
 * from the live shard. The normal hub renderer owns archive/topic heads, but
 * this landing helper intentionally starts from live HTML, so it needs the
 * same shared emitter at the final shell-preservation boundary.
 */
export function ensureTwitterCardMeta(html, { locale, siteBase }) {
  if (/name\s*=\s*["']?twitter:card\b/i.test(String(html ?? ''))) return html;
  const titleMatch = String(html ?? '').match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeBasicEntities(titleMatch?.[1] ?? readMetaContent(html, 'og:title'));
  const description = readMetaContent(html, 'description') || readMetaContent(html, 'og:description') || title;
  const image = readMetaContent(html, 'og:image') || `${String(siteBase).replace(/\/$/, '')}/og-image.png`;
  if (!title) return html;
  const tags = buildTwitterCardMetaTags({ title, description, image, locale });
  return String(html).replace(/<\/head>/i, `    ${tags}\n  </head>`);
}

/**
 * Refresh the root landing for each requested locale.
 *
 * A live shell is required because the landing's editorial copy, navigation,
 * metadata and ad reservations belong to the site shard. Every source needed
 * for the replacement grid is checked before a locale is written. Missing
 * localized metadata, missing localized URL slugs, an unreachable shell, an
 * unbalanced grid, or a missing shell anchor all refuse that page rather than
 * inventing a title/slug or publishing a partial landing.
 *
 * @param {{rootDir: string, distDir: string, section: string,
 *          locales?: readonly string[], siteBase?: string,
 *          fetchImpl?: Function, timeoutMs?: number, logPrefix?: string,
 *          now?: Date}} opts
 */
export async function refreshArticleHubLandings(opts) {
  const {
    rootDir,
    distDir,
    section,
    locales = ARTICLE_HUB_LANDING_LOCALES,
    siteBase = process.env.ARTICLE_HUB_SITE_BASE ?? 'https://frontaliereticino.ch',
    fetchImpl = globalThis.fetch,
    timeoutMs = ARTICLE_HUB_LANDING_TIMEOUT_MS,
    logPrefix = '[article-hub-landings]',
    now = new Date(),
  } = opts;
  const result = emptyResult(locales);
  const cfg = ARTICLE_SECTION_CORE[section];

  if (!cfg) {
    result.errors.push(`${section}: unknown article section`);
    return result;
  }
  if (typeof fetchImpl !== 'function') {
    result.errors.push(`${section}: live landing fetch is unavailable`);
    return result;
  }

  let source;
  try {
    source = fs.readFileSync(path.resolve(rootDir, cfg.registryFile), 'utf-8');
  } catch (err) {
    result.errors.push(`${section}: article registry unreadable (${err.message})`);
    return result;
  }

  const articles = parseArticleRegistryEntries(source)
    .map(({ id, category, date, image }) => ({ id, category, date, image }))
    .sort(compareArticleSourceDates);
  if (articles.length === 0) {
    result.errors.push(`${section}: article registry has no renderable entries`);
    return result;
  }

  let frontaliereMeasurement = null;
  if (section === 'frontaliere') {
    try {
      const sitemap = fs.readFileSync(path.resolve(rootDir, 'public/sitemap-blog.xml'), 'utf-8');
      const urls = [...sitemap.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((match) => match[1]);
      frontaliereMeasurement = articleCountMeasurement(urls, now);
      if (frontaliereMeasurement.count === 0) throw new Error('no canonical Frontaliere article detail URLs');
    } catch (err) {
      result.errors.push(`${section}: article-count source unavailable (${err.message})`);
      return result;
    }
  }

  const urlSlugs = readBlogUrlSlugs(
    fs,
    path,
    rootDir,
    cfg.slugDataFile,
    cfg.slugConst,
  );
  // Which locales own a body file: a page exists only with its slug AND its
  // body, so a slug without a body must not get a card either.
  const bodyIds = readArticleBodyIds(fs, path, path.resolve(rootDir, 'services', 'locales', cfg.bodyDir));
  const normalizedSiteBase = String(siteBase).replace(/\/$/, '');
  const articleRouteMaps = {
    redirects: loadArticleRouteRedirects(
      fs,
      path.resolve(rootDir, 'data/article-redirects.json'),
      path.resolve(rootDir, 'build-plugins/legacyRedirectsPlugin.ts'),
    ),
    canonicalOverrides: {
      ...loadSwissArticleCanonicalOverrides(
        fs,
        CANONICAL_OVERRIDE_FILES.frontaliere.map((candidate) => path.resolve(rootDir, candidate)),
      ),
      ...loadSwissArticleCanonicalOverrides(
        fs,
        CANONICAL_OVERRIDE_FILES.svizzera.map((candidate) => path.resolve(rootDir, candidate)),
      ),
    },
  };

  for (const locale of locales) {
    const localeLanding = `${section}/${locale}`;
    // An article whose translation is not published yet (no slug, or a slug
    // without its body) has no page in this locale: it gets no card and the
    // next one takes its place. An article with no slug row at all is NOT
    // skipped; it still fails the slug check below, as before.
    const cards = articles
      .filter((article) => isArticleLocaleEmitted(urlSlugs[article.id], locale, article.id, bodyIds))
      .slice(0, ARTICLE_HUB_CARD_LIMIT);
    const titleById = new Map(
      readArticleSlugs(fs, path, rootDir, locale, cfg.metaPrefix).map(({ slug, title }) => [slug, title]),
    );
    const excerptById = readArticleExcerpts(fs, path, rootDir, locale, cfg.metaPrefix);
    const missingMeta = cards
      .filter((article) => !titleById.get(article.id) || !excerptById.has(article.id))
      .map((article) => article.id);
    if (missingMeta.length > 0) {
      result.errors.push(
        `${localeLanding}: metadata coverage is incomplete for ${sampleIds(missingMeta)}`,
      );
      continue;
    }

    const missingSlugs = cards
      .filter((article) => !urlSlugs[article.id]?.[locale])
      .map((article) => article.id);
    if (missingSlugs.length > 0) {
      result.errors.push(
        `${localeLanding}: localized URL slugs are incomplete for ${sampleIds(missingSlugs)}`,
      );
      continue;
    }

    const sectionSlug = cfg.indexSlug[locale];
    if (!sectionSlug) {
      result.errors.push(`${localeLanding}: section landing slug is missing`);
      continue;
    }

    const localePrefix = locale === 'it' ? '' : locale;
    const cardsHtml = renderArticleHubCards({
      articles: cards,
      locale,
      sectionSlug,
      localePrefix,
      resolveSlug: (id) => urlSlugs[id]?.[locale],
      resolveHref: (href) => resolveArticleRoutePath(href, articleRouteMaps),
      resolveMeta: (id) => ({
        title: titleById.get(id),
        desc: excerptById.get(id),
      }),
    });

    const urlPath = landingPath(cfg, locale);
    const url = `${normalizedSiteBase}${urlPath}`;
    let liveHtml;
    try {
      liveHtml = stripCloudflareJsDetection(await httpFetchAndReadWithRetry(url, { headers: FETCH_HEADERS }, {
        timeout: timeoutMs,
        retries: ARTICLE_HUB_LANDING_FETCH_RETRIES,
        retryBaseMs: ARTICLE_HUB_LANDING_RETRY_BASE_MS,
        label: `${localeLanding} live shell ${url}`,
        fetchImpl,
        readResponse: (response) => response.text(),
      }));
    } catch (err) {
      result.errors.push(`${localeLanding}: live shell unavailable (${err.message})`);
      continue;
    }

    let refreshed = ensureArticleHubCards(liveHtml, cardsHtml, locale);
    if (refreshed === null) {
      result.errors.push(
        `${localeLanding}: live shell has no balanced article grid or safe shell navigation anchor`,
      );
      continue;
    }
    if (frontaliereMeasurement) {
      refreshed = refreshFrontaliereEditorialClaims(refreshed, frontaliereMeasurement, locale);
    }

    // The fetched shell can predate the full-build root-link rewrite because
    // this shard landing deliberately preserves its editorial HTML. Apply the
    // same final-URL normalization at this boundary so a fast refresh cannot
    // re-publish known official-source redirects from the preserved shell.
    const localized = localizeOfficialSourceRootLinks(refreshed, locale);
    const withTwitterCard = ensureTwitterCardMeta(localized, {
      locale,
      siteBase: normalizedSiteBase,
    });
    // After the Twitter card, so a shell that had none does not count as missing it.
    // A missing tag is reported and the page is still published with the rest.
    const withHead = applyArticleHubLandingHead(withTwitterCard, section, locale, (tag) => console.error(
      `::error title=Titoli delle pagine articoli::${localeLanding}: ${tag} assente nella copia online di ${url}, resta il testo vecchio`,
    ));
    const finalHtml = rewriteBlogImageRefs(withHead);
    if (hasBlogImageLeak(finalHtml)) {
      result.errors.push(`${localeLanding}: rendered cards still contain a same-origin blog image`);
      continue;
    }

    const relPath = relativeLandingPath(cfg, locale);
    const absPath = path.join(distDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, finalHtml, 'utf-8');
    result.pathsByLocale[locale].push(relPath);
    result.cardsByLocale[locale] = cards.length;
    result.written += 1;
    console.log(`${logPrefix} ${localeLanding}: landing refreshed (${cards.length} cards)`);
  }

  return result;
}
