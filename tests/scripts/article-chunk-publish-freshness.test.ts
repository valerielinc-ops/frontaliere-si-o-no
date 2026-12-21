import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  ARTICLE_PUBLISHER_WORKFLOW_PATH,
  ARTICLE_PUBLISHER_CODE_PATHS,
  classifyPublishSource,
  isArticlePublishInputPath,
  isArticleSurfacePath,
  isCurrentPublishSource,
} from '../../scripts/lib/article-chunk-publish-freshness.mjs';
import { COMPANION_CHUNKS, REGISTRIES } from '../../scripts/publish-article-chunks.mjs';
import { SKIP_LIVE_DATA } from '../helpers/live-data';

const OLD_SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const FRESHNESS_CLI = path.join(ROOT_DIR, 'scripts/lib/article-chunk-publish-freshness.mjs');

// Code the replay reaches without it deciding a single written byte. The walk
// below stops at each entry, has to reach every one of them, and each carries
// the reason it is safe to leave out of the list.
const REPLAY_CODE_THAT_WRITES_NOTHING: Record<string, string> = {
  // Evicts edge keys and stores nothing, so an older copy of it cannot put
  // older bytes at the edge. It is also the one script no other script may
  // name without the targeted flag (tests/cf-zone-purge-blast-radius.test.ts).
  'scripts/cf-purge-cache.mjs': 'cache purge',
  'scripts/lib/cf-analytics.mjs': 'zone lookup for the cache purge',
  'scripts/lib/cf-purge-variants.mjs': 'request bodies of the cache purge',
  // Only the per-call URL cap publish-edge-files splits its purge by.
  'scripts/lib/cf-purge-limits.mjs': 'URL cap per cache-purge call',
  // The replay runs the generator with --no-ticker and uploads the committed
  // ticker file, which is an article surface of its own.
  'build-plugins/newsTickerDataPlugin.ts': 'ticker computation, skipped by --no-ticker',
  // Renders the llms.txt family for `generated` entries only; the replay
  // asks for committed files.
  'scripts/generate-llms-txt.mjs': 'llms.txt generator, never requested by the replay',
  // The Worker imports these values for the independent public-config route.
  // Article replay reads the Worker route table, but these do not affect the
  // article chunks or URLs published by that replay.
  'services/publicConfigConstants.mjs': 'public-config Worker route, unrelated to article replay outputs',
  // The Worker also imports this renderer for expired-job landings. Article
  // replay reads the Worker route table but neither runs this renderer nor
  // publishes its dataset, so these bytes do not change article replay output.
  'scripts/lib/expired-job-edge-dataset.mjs': 'expired-job Worker renderer, unrelated to article replay outputs',
  // The Worker imports the retired-job 410 table for job landings. Article
  // replay reads the Worker route table without deploying retired job routes,
  // so this module cannot change article replay outputs.
  'scripts/lib/retired-job-postings.mjs': 'retired-job Worker routes, unrelated to article replay outputs',
  // The Worker imports the weekly-employer 301 redirect table for legacy job
  // landing redirects; article replay does not deploy the Worker or read it.
  'build-plugins/shared/weeklyEmployersRoutes.mjs': 'weekly-employer Worker redirects, unrelated to article replay outputs',
};

const SURFACE_PATHS = [
  ['article content glob', 'packages/articles/content/blog-body/it/x.ts'],
  ['blog sitemap', 'public/sitemap-blog.xml'],
  ['Swiss blog sitemap', 'public/sitemap-blog-ch.xml'],
  ['article archive sitemap', 'public/sitemap-articles-archive.xml'],
  ['news sitemap', 'public/sitemap-news.xml'],
  ['root sitemap', 'public/sitemap.xml'],
  ['RSS glob', 'public/rss-it.xml'],
  ['news ticker', 'public/news-ticker-live.json'],
  ['workflow trigger', ARTICLE_PUBLISHER_WORKFLOW_PATH],
] as const;

describe('article chunk publish freshness fence', () => {
  it('allows the checkout at the current main tip', () => {
    expect(isCurrentPublishSource(NEW_SHA, NEW_SHA)).toBe(true);
    expect(isCurrentPublishSource(NEW_SHA.toUpperCase(), NEW_SHA)).toBe(true);
  });

  it('flags an older checkout for refresh after main moves', () => {
    // This is the ordering the section lease alone cannot prevent: the new run
    // wins the lease first, then the old queued run acquires it afterwards.
    // The workflows use false as a signal to re-render origin/main, not to
    // silently skip the publish.
    expect(isCurrentPublishSource(OLD_SHA, NEW_SHA)).toBe(false);
  });

  it('classifies an unchanged tip as current', () => {
    expect(classifyPublishSource(NEW_SHA, NEW_SHA, [])).toBe('current');
  });

  it('classifies an advance with no article-surface changes as unrelated', () => {
    expect(classifyPublishSource(OLD_SHA, NEW_SHA, [])).toBe('unrelated-advance');
    expect(classifyPublishSource(OLD_SHA, NEW_SHA, [
      'README.md',
      'scripts/lib/example.mjs',
      'public/data/discovery-articles.json',
      'public/data/discovery-articles-manifest.json',
    ])).toBe(
      'unrelated-advance',
    );
  });

  for (const [label, changedPath] of SURFACE_PATHS) {
    it(`classifies ${label} changes as superseded`, () => {
      expect(classifyPublishSource(OLD_SHA, NEW_SHA, [changedPath])).toBe('superseded');
    });
  }

  it('matches article surface paths and their glob families', () => {
    expect(isArticleSurfacePath('public/rss-it.xml')).toBe(true);
    expect(isArticleSurfacePath('public/data/discovery-articles.json')).toBe(false);
    expect(isArticleSurfacePath('public/data/discovery-articles-manifest.json')).toBe(false);
    expect(isArticleSurfacePath('packages/articles/content/blog-body/it/x.ts')).toBe(true);
    expect(isArticleSurfacePath('public/rss-it.txt')).toBe(false);
    expect(isArticleSurfacePath('packages/articles/engine/index.mjs')).toBe(false);
  });

  for (const publisherPath of ARTICLE_PUBLISHER_CODE_PATHS) {
    it(`classifies a change to ${publisherPath} as superseded`, () => {
      expect(classifyPublishSource(OLD_SHA, NEW_SHA, [publisherPath])).toBe('superseded');
      expect(classifyPublishSource(OLD_SHA, NEW_SHA, ['README.md', publisherPath])).toBe('superseded');
    });
  }

  it('answers superseded from the CLI when only the chunk generator changed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'article-chunk-freshness-'));
    try {
      const changed = path.join(dir, 'changed-paths.txt');
      fs.writeFileSync(changed, 'scripts/publish-article-chunks.mjs\n', 'utf8');
      const result = spawnSync(process.execPath, [
        FRESHNESS_CLI,
        '--source-sha', '1'.repeat(40),
        '--main-sha', '2'.repeat(40),
        '--changed-paths-file', changed,
      ], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('superseded\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the publisher code out of the replay trigger and pointing at real files', () => {
    for (const publisherPath of ARTICLE_PUBLISHER_CODE_PATHS) {
      // A publisher change makes a replay in flight stale; it does not by
      // itself schedule one, so it must not leak into the push path filter.
      expect(isArticleSurfacePath(publisherPath), publisherPath).toBe(false);
      expect(isArticlePublishInputPath(publisherPath), publisherPath).toBe(true);
      expect(fs.existsSync(path.join(ROOT_DIR, publisherPath)), publisherPath).toBe(true);
    }
    expect(isArticlePublishInputPath('scripts/lib/example.mjs')).toBe(false);
    expect(isArticlePublishInputPath(undefined)).toBe(false);
  });

  it('does not make a replay stale for a change to code that writes nothing in it', () => {
    for (const excluded of Object.keys(REPLAY_CODE_THAT_WRITES_NOTHING)) {
      expect(fs.existsSync(path.join(ROOT_DIR, excluded)), excluded).toBe(true);
      expect(isArticlePublishInputPath(excluded), excluded).toBe(false);
      expect(classifyPublishSource(OLD_SHA, NEW_SHA, [excluded])).toBe('unrelated-advance');
    }
  });

  // The one case here that reads the synced corpus: esbuild bundles the
  // published registries. Everything else in this file reads code, and
  // runs on the pull requests that change it.
  it.skipIf(SKIP_LIVE_DATA)('covers every file esbuild reads for a published chunk', async () => {
    const uncovered: string[] = [];
    let bundledInputs = 0;
    for (const { source } of [...REGISTRIES, ...COMPANION_CHUNKS]) {
      const result = await build({
        entryPoints: [path.join(ROOT_DIR, source)],
        bundle: true,
        format: 'esm',
        write: false,
        metafile: true,
        alias: { '@': ROOT_DIR },
        absWorkingDir: ROOT_DIR,
        logLevel: 'silent',
      });
      for (const input of Object.keys(result.metafile.inputs)) {
        bundledInputs += 1;
        const relative = path.relative(ROOT_DIR, path.resolve(ROOT_DIR, input)).split(path.sep).join('/');
        if (!isArticlePublishInputPath(relative)) uncovered.push(`${source} <- ${relative}`);
      }
    }

    // Each published source resolves (through its symlink) into the article
    // content tree. A runtime import from anywhere else would change the
    // published bytes without making an in-flight replay stale.
    expect(bundledInputs).toBeGreaterThanOrEqual(REGISTRIES.length + COMPANION_CHUNKS.length);
    expect(uncovered).toEqual([]);
  });

  it('fails closed when the changed path list is not available', () => {
    expect(() => classifyPublishSource(OLD_SHA, NEW_SHA, undefined)).toThrow(/changed paths/);
  });

  it('fails closed for malformed source or main SHAs', () => {
    expect(() => isCurrentPublishSource('old', NEW_SHA)).toThrow(/source SHA/);
    expect(() => isCurrentPublishSource(OLD_SHA, 'new')).toThrow(/main SHA/);
    expect(() => classifyPublishSource('old', NEW_SHA, [])).toThrow(/source SHA/);
    expect(() => classifyPublishSource(OLD_SHA, 'new', [])).toThrow(/main SHA/);
  });
});
