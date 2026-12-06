/**
 * Single source of truth for an article archive's paginated page count,
 * parameterized by {@link ArticleSection}. Covers BOTH article hubs:
 *
 *  - `frontaliere` (master / cross-border): `blog-meta-it.ts` ∪ `BLOG_SLUGS`
 *    (`services/routerBlogData.ts`) → `/articoli-frontaliere/tutti/page-N/`.
 *  - `svizzera` (Switzerland-wide mirror): `blog-meta-ch-it.ts` ∪ `SWISS_SLUGS`
 *    (`services/routerSwissData.ts`) → `/articoli-svizzera/tutti/page-N/`.
 *
 * **Why this module exists.** For each section, two build plugins must agree on
 * how many paginated archive pages exist:
 *
 *  1. `seoHubsPlugin.ts` EMITS the pages, paginating the UNION of the section's
 *     meta title-keys and its slug-map keys (`renderArticleHubPagesCore`, one
 *     call per section — #4881 consolidated the former separate `emitHub`
 *     `articles` branch for frontaliere and standalone `emitSvizzeraArticlesHub`
 *     for svizzera into this single parameterized function).
 *  2. `staticPagesPlugin.ts` renders the deep-link NAVIGATOR that links
 *     page-1..page-N so crawlers reach every archive page at BFS depth ≤ 2
 *     (closes the Ahrefs "orphan page" report; CLAUDE.md SEO non-negotiable #5).
 *
 * If the navigator under-counts the emitter, the trailing `/tutti/page-N/`
 * pages ship with NO incoming internal link → orphaned at BFS depth > 4, out of
 * crawl reach — exactly the regression PR #1486 fixed for the frontaliere hub
 * and #1497 fixed for svizzera. The navigator used to derive its count from the
 * META file alone (title-keys), while the emitter paginates the union; the
 * frontaliere hub ALREADY diverges today (`BLOG_SLUGS` carries entries with no
 * meta title, e.g. `iniziativa-salari-ticino`, `cantieri-traffico-a9-ticino`),
 * so its meta-only navigator can silently under-count the emitter's union and
 * orphan the final pages once the excess crosses a 100-article boundary.
 *
 * This helper computes the union slug set ONCE, exactly as each section's
 * emitter does, so both call sites cannot drift — and the two SECTIONS share
 * one parameterized code path so they can't drift from each other either
 * (AGENTS.md #6: a construct duplicated across ≥2 files → extract a shared
 * module so drift is impossible by construction).
 *
 * Both readers degrade to empty on missing/unparseable sources (preserving the
 * "emit a single empty archive page" contract: `totalPages = max(1, …)`).
 *
 * The parameterized path is table-driven: any ACTIVE section of
 * `ARTICLE_SECTIONS` (a canton section included, once activated) reads its
 * own `metaPrefix`/`slugDataFile`/`slugConst`; nothing here branches on the
 * section name. The per-section wrappers at the bottom are call-site sugar for
 * the two historical sections only. An id that is not active fails loudly —
 * the open `ArticleSection` type admits every `canton-*` id, the data does not.
 */

import type fsT from 'node:fs';
import type npT from 'node:path';
import { getSiteShell, type ArticleLocale } from '../siteShell';
import { readArticleSlugs, readBlogUrlSlugs } from './articleReaders';
// @ts-ignore The site symlink can make tsc resolve this shared source from
// build-plugins/shared, where this engine-local sibling is not visible at the
// link path; Node/Vite resolve the realpath correctly at runtime.
import { isArticleLocaleEmitted, readArticleBodyIds, type ArticleBodyIds } from './articleReaderSource.mjs';
import {
  activeArticleSection,
  type ArticleSection,
} from '../../articleSections';

/**
 * Read an article section's canonical id set: the UNION of its meta title-keys
 * (`blog.article.<slug>.title` in `{metaPrefix}-it.ts`) and its slug-map keys
 * (the `{slugConst}` block in `{slugDataFile}`). Mirrors the `masterSlugs`
 * built by the section's emitter exactly.
 *
 * Both halves of the union come from the SAME readers the emitter uses
 * ({@link readArticleSlugs} + {@link readBlogUrlSlugs} in
 * `shared/articleReaders.ts`) — not a re-inlined copy of their regexes — so the
 * navigator and the emitter cannot drift on the registry parse (the #1486/#1497
 * class). The IT locale carries the canonical `BlogArticleId` key set for both.
 *
 * With `locale`, the set is the archive of THAT locale: an article whose slug
 * row lacks the locale (translation not published yet) has no page there and
 * is left out, so the emitter and the page-N navigator still agree on N for
 * every locale. Without `locale`, or for an article without a slug row, the
 * set is unchanged.
 */
export function readArticleArchiveUnionSlugs(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  section: ArticleSection,
  locale?: ArticleLocale,
): Set<string> {
  const cfg = activeArticleSection(section);
  const slugs = new Set<string>();

  // 1. Meta title-keys from `{metaPrefix}-it.ts`.
  for (const { slug } of readArticleSlugs(fs, np, rootDir, 'it', cfg.metaPrefix)) {
    slugs.add(slug);
  }

  // 2. Slug-map keys (`{slugConst}` block in `{slugDataFile}`).
  const urlSlugs = readBlogUrlSlugs(fs, np, rootDir, cfg.slugDataFile, cfg.slugConst);
  for (const slug of Object.keys(urlSlugs)) {
    slugs.add(slug);
  }

  return locale
    ? articleArchiveSlugsForLocale(slugs, urlSlugs, locale, readArticleSectionBodyIds(fs, np, rootDir, section))
    : slugs;
}

/**
 * Which locales own a body file, for the article ids of `section`
 * (`services/locales/<bodyDir>/<locale>/<id>.ts`, directory listing only).
 * Read it once per section render and hand it to
 * {@link articleArchiveSlugsForLocale} / {@link articleArchivePageCount}.
 */
export function readArticleSectionBodyIds(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  section: ArticleSection,
): ArticleBodyIds {
  const cfg = activeArticleSection(section);
  return readArticleBodyIds(fs, np, np.resolve(rootDir, 'services', 'locales', cfg.bodyDir));
}

/**
 * The part of an archive union that has a page in `locale`: the ids whose page
 * is emitted there (slug AND, outside Italian, body: `isArticleLocaleEmitted`),
 * plus the ids with no row at all (unchanged behaviour). Pure, so an emitter
 * that already holds the slug map and the body availability can derive the same
 * per-locale set the navigator counts.
 */
export function articleArchiveSlugsForLocale(
  union: ReadonlySet<string>,
  urlSlugs: Readonly<Record<string, Partial<Record<ArticleLocale, string>>>>,
  locale: ArticleLocale,
  bodyIds: ArticleBodyIds,
): Set<string> {
  const out = new Set<string>();
  for (const slug of union) {
    if (isArticleLocaleEmitted(urlSlugs[slug], locale, slug, bodyIds)) out.add(slug);
  }
  return out;
}

/**
 * Number of archive pages (`/<section>/tutti/page-N/`) of one locale: the size
 * of that locale's archive ({@link articleArchiveSlugsForLocale}) over the page
 * size, never below 1 (an empty archive still emits page 1). This is THE count
 * the archive emitter uses for `totalPages`, exported pure so any producer that
 * counts those pages (the corpus sitemap, the navigator) derives the number
 * from the same rule instead of counting the unfiltered union.
 */
export function articleArchivePageCount(
  union: ReadonlySet<string>,
  urlSlugs: Readonly<Record<string, Partial<Record<ArticleLocale, string>>>>,
  locale: ArticleLocale,
  bodyIds: ArticleBodyIds,
  pageSize: number,
): number {
  return Math.max(
    1,
    Math.ceil(articleArchiveSlugsForLocale(union, urlSlugs, locale, bodyIds).size / pageSize),
  );
}

/**
 * Page count for an article section's archive, derived from the union slug set.
 * Always ≥ 1 (a single empty archive page is emitted when the registry is
 * empty, matching the section emitter).
 */
export function countArticleArchivePages(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  section: ArticleSection,
  locale?: ArticleLocale,
): number {
  const total = readArticleArchiveUnionSlugs(fs, np, rootDir, section, locale).size;
  return Math.max(1, Math.ceil(total / getSiteShell().articlesPageSize));
}

// ── Section-specific convenience wrappers (call-site readability) ─────────────

/** Svizzera union slugs (`blog-meta-ch-it.ts` ∪ `SWISS_SLUGS`). */
export function readSvizzeraArticleUnionSlugs(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
): Set<string> {
  return readArticleArchiveUnionSlugs(fs, np, rootDir, 'svizzera');
}

/** Svizzera archive page count. */
export function countSvizzeraArticleArchivePages(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  locale?: ArticleLocale,
): number {
  return countArticleArchivePages(fs, np, rootDir, 'svizzera', locale);
}

/** Frontaliere (master) union slugs (`blog-meta-it.ts` ∪ `BLOG_SLUGS`). */
export function readFrontaliereArticleUnionSlugs(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
): Set<string> {
  return readArticleArchiveUnionSlugs(fs, np, rootDir, 'frontaliere');
}

/** Frontaliere (master) archive page count. */
export function countFrontaliereArticleArchivePages(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
  locale?: ArticleLocale,
): number {
  return countArticleArchivePages(fs, np, rootDir, 'frontaliere', locale);
}
