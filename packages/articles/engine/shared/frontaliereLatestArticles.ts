/**
 * The localized ten-article discovery block used on the Swiss archive and
 * Ticino landing. Only articles with a title, localized URL and body in the
 * requested locale are eligible.
 */

import type fsT from 'node:fs';
import type npT from 'node:path';
import type { ArticleLocale } from '../siteShell';
import { ARTICLE_SECTIONS } from '../../articleSections';
import { isArticleLocaleEmitted } from './articleReaderSource.mjs';
import { readArticleSectionBodyIds } from './articleArchiveUnion';
import { readArticleDates, readArticleMetadata, readBlogUrlSlugs } from './articleReaders';
import { CANONICAL_OVERRIDE_FILES } from './canonicalOverrideFiles.mjs';
import { loadArticleRouteRedirects, resolveArticleRoutePath } from './articleRouteOwnership.mjs';
import { loadSwissArticleCanonicalOverrides } from './swissArticleCanonicalOverrides';

export const FRONTALIERE_LATEST_ARTICLES_LIMIT = 10;
export const FRONTALIERE_LATEST_ARTICLES_ID = 'hp-latest-articles';

export interface FrontaliereLatestArticle {
  readonly id: string;
  readonly title: string;
  readonly href: string;
}

const COPY: Record<ArticleLocale, { heading: string; lede: string }> = {
  it: {
    heading: 'Ultime dal confine',
    lede: 'Gli articoli più recenti per chi lavora oltre confine.',
  },
  en: {
    heading: 'Latest from the border',
    lede: 'The newest articles for people working across the border.',
  },
  de: {
    heading: 'Aktuelles für Grenzgänger',
    lede: 'Die neuesten Artikel rund um das Arbeiten über die Grenze.',
  },
  fr: {
    heading: 'Actualités frontalières',
    lede: 'Les articles les plus récents sur le travail au-delà de la frontière.',
  },
};

function esc(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\"/g, '&quot;');
}

/** Use the frontaliere archive's redirect and canonical ownership rules. */
export function createFrontaliereArticleRouteResolver(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
): (href: string) => string {
  const maps = {
    redirects: loadArticleRouteRedirects(
      fs,
      np.resolve(rootDir, 'data/article-redirects.json'),
      np.resolve(rootDir, 'build-plugins/legacyRedirectsPlugin.ts'),
    ),
    canonicalOverrides: loadSwissArticleCanonicalOverrides(
      fs,
      CANONICAL_OVERRIDE_FILES.frontaliere.map((candidate) => np.resolve(rootDir, candidate)),
    ),
  };
  return (href) => resolveArticleRoutePath(href, maps);
}

/** Read the newest localized frontaliere articles and resolve their routes. */
export function readLatestFrontaliereArticles(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  locale: ArticleLocale,
  resolveRoute: (href: string) => string,
  limit = FRONTALIERE_LATEST_ARTICLES_LIMIT,
): FrontaliereLatestArticle[] {
  const safeLimit = Number.isSafeInteger(limit) ? Math.max(0, limit) : FRONTALIERE_LATEST_ARTICLES_LIMIT;
  if (safeLimit === 0) return [];

  const cfg = ARTICLE_SECTIONS.frontaliere;
  const metadata = readArticleMetadata(fs, np, rootDir, locale, cfg.metaPrefix);
  const urlSlugs = readBlogUrlSlugs(fs, np, rootDir, cfg.slugDataFile, cfg.slugConst);
  const bodyIds = readArticleSectionBodyIds(fs, np, rootDir, 'frontaliere');
  const dates = readArticleDates(fs, np, rootDir, cfg.registryFile);
  const localeBodyIds = bodyIds[locale];

  return metadata.articles
    .map((article, index) => {
      const title = article.title.replace(/\s+/g, ' ').trim();
      const urlSlug = urlSlugs[article.slug]?.[locale];
      return { id: article.slug, title, urlSlug, index, date: dates.get(article.slug) };
    })
    .filter((article) => article.title.length > 0
      && Boolean(article.urlSlug)
      && localeBodyIds.has(article.id)
      && isArticleLocaleEmitted(urlSlugs[article.id], locale, article.id, bodyIds))
    .sort((a, b) => {
      if (a.date && b.date && a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.date && !b.date) return -1;
      if (!a.date && b.date) return 1;
      return a.index - b.index;
    })
    .slice(0, safeLimit)
    .map((article) => ({
      id: article.id,
      title: article.title,
      href: resolveRoute(`${locale === 'it' ? '' : `/${locale}`}/${cfg.indexSlug[locale]}/${article.urlSlug}/`),
    }));
}

/** Render the shared homepage discovery contract without images. */
export function renderFrontaliereLatestArticlesBlock(
  locale: ArticleLocale,
  articles: readonly FrontaliereLatestArticle[],
): string {
  if (articles.length === 0) return '';
  const copy = COPY[locale];
  const rows = articles.map((article) =>
    '<a class="hp-discovery-pill hp-discovery-pill--job" href="' + esc(article.href) + '">'
      + '<span class="hp-new-job-title">' + esc(article.title) + '</span>'
      + '</a>',
  ).join('');
  return '<aside class="hp-discovery-block hp-discovery-block--new-jobs" id="' + FRONTALIERE_LATEST_ARTICLES_ID + '" aria-labelledby="hpLatestArticlesTitle">'
    + '<h2 class="hp-discovery-heading" id="hpLatestArticlesTitle">' + esc(copy.heading) + '</h2>'
    + '<p class="hp-new-jobs-lede">' + esc(copy.lede) + '</p>'
    + '<nav class="hp-discovery-links hp-new-jobs-links" aria-label="' + esc(copy.heading) + '">' + rows + '</nav>'
    + '</aside>';
}
