/**
 * Homepage "just added" block — splice the per-locale block rendered by
 * jobsSeoPagesPlugin into the four homepage roots (`/`, `/en/`, `/de/`,
 * `/fr/`). Sibling of {@link tiHubLatestJobsPlugin}: it waits for the two
 * producers' explicit signals (closeBundle hooks run in parallel), then does a
 * synchronous read+write per file so it cannot interleave with the other
 * homepage patchers. See build-plugins/shared/homeNewJobs.ts.
 *
 * No producer block (FAST_BUILD omits jobsSeoPagesPlugin, or no jobs.json)
 * means NO block: the homepage never links a posting that was not checked
 * against the active-detail registry. A homepage root that lacks the
 * `#homepage-discovery` section fails the build, like the Ticino hub does for
 * its slot: silently shipping the homepage without its job links would bring
 * back the problem this block exists to fix.
 */

import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import {
  getExpiredArchiveRows,
  getHomeNewJobsBlocks,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  staticPagesFlushed,
} from './shared/buildSignals';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import {
  applyHomeExpiredArchiveLink,
  applyHomeNewJobsBlock,
  renderHomeExpiredArchiveLink,
  type HomeNewJobsOutcome,
} from './shared/homeNewJobs';
import {
  applyHomeLatestArticlesBlock,
  renderHomeLatestArticlesBlock,
  selectHomeLatestArticles,
} from './shared/homeLatestArticles';
import { loadArticleLinkIndex } from './shared/publishedArticleLinkIndex';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

/** `dist/index.html` for Italian, `dist/<locale>/index.html` for the others. */
export function homeIndexPath(distDir: string, locale: (typeof LOCALES)[number]): string {
  return locale === 'it' ? np.join(distDir, 'index.html') : np.join(distDir, locale, 'index.html');
}

/** Patch one homepage root. Exported for tests. */
export function patchHomeFile(
  indexPath: string,
  block: string | undefined,
  latestArticlesBlock?: string,
): HomeNewJobsOutcome | 'missing-file' {
  if (!fs.existsSync(indexPath)) return 'missing-file';
  const html = fs.readFileSync(indexPath, 'utf-8');
  let next = html;
  let outcome: HomeNewJobsOutcome = 'unchanged';
  if (block !== undefined) {
    const jobs = applyHomeNewJobsBlock(next, block);
    next = jobs.html;
    outcome = jobs.outcome;
  }
  if (latestArticlesBlock !== undefined) {
    const latestArticles = applyHomeLatestArticlesBlock(next, latestArticlesBlock);
    next = latestArticles.html;
    outcome = latestArticles.outcome === 'unchanged' ? outcome : latestArticles.outcome;
  }
  if (next !== html) fs.writeFileSync(indexPath, next, 'utf-8');
  return outcome;
}

/**
 * Patch one homepage root with the expired-archive link (or remove a stale one
 * when `link` is ''). Exported for tests.
 */
export function patchHomeArchiveLink(indexPath: string, link: string): HomeNewJobsOutcome | 'missing-file' {
  if (!fs.existsSync(indexPath)) return 'missing-file';
  const html = fs.readFileSync(indexPath, 'utf-8');
  const { html: next, outcome } = applyHomeExpiredArchiveLink(html, link);
  if (next !== html) fs.writeFileSync(indexPath, next, 'utf-8');
  return outcome;
}

export function homeNewJobsPlugin(rootDir: string): Plugin {
  return {
    name: 'home-new-jobs',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      const distDir = np.resolve(rootDir, 'dist');
      await (shouldAwaitJobsSeoPagesFlushed()
        ? Promise.all([staticPagesFlushed, jobsSeoPagesFlushed])
        : staticPagesFlushed);
      if (!fs.existsSync(distDir)) return;
      const blocks = getHomeNewJobsBlocks();
      const articleIndex = await loadArticleLinkIndex();
      const latestArticleBlocks = articleIndex
        ? Object.fromEntries(LOCALES.map((locale) => [
          locale,
          renderHomeLatestArticlesBlock({
            locale,
            articles: selectHomeLatestArticles(articleIndex.byLocale[locale]),
          }),
        ]))
        : null;
      if (!blocks && !latestArticleBlocks) {
        console.log('\x1b[36m[home-new-jobs]\x1b[0m no producer blocks: homepage left unchanged');
        return;
      }
      const results = LOCALES.filter((locale) => shouldEmitLocale(locale)).map((locale) => ({
        locale,
        outcome: patchHomeFile(
          homeIndexPath(distDir, locale),
          blocks?.[locale],
          latestArticleBlocks?.[locale],
        ),
      }));
      console.log(`\x1b[36m[home-new-jobs]\x1b[0m ${results.map((r) => `${r.locale}=${r.outcome}`).join(' ')}`);
      // BFS-1: the language homes (EN/DE/FR) link the expired-jobs archive index
      // when that language has an archive. The IT home never does (no archive is
      // emitted for IT); a language without rows has no index, so no link.
      const archiveRows = getExpiredArchiveRows();
      const archiveResults = (['en', 'de', 'fr'] as const)
        .filter((locale) => shouldEmitLocale(locale) && archiveRows !== null)
        .map((locale) => ({
          locale,
          outcome: patchHomeArchiveLink(
            homeIndexPath(distDir, locale),
            (archiveRows?.[locale]?.length ?? 0) > 0 ? renderHomeExpiredArchiveLink(locale) : '',
          ),
        }));
      if (archiveResults.length > 0) {
        console.log(`\x1b[36m[home-new-jobs]\x1b[0m archive link ${archiveResults.map((r) => `${r.locale}=${r.outcome}`).join(' ')}`);
      }
      const failures = [...results, ...archiveResults].filter((r) => r.outcome === 'missing-file' || r.outcome === 'no-anchor');
      if (failures.length > 0) {
        throw new Error(
          `[home-new-jobs] ${failures.map((r) => `${r.locale}=${r.outcome}`).join(', ')}: ` +
            'staticPagesPlugin must write each emitted homepage root with the #homepage-discovery section ' +
            'before resolving staticPagesFlushed (build-plugins/shared/homeNewJobs.ts).',
        );
      }
    },
  };
}
