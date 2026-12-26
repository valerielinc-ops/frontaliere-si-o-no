import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JOBS_PAGE_SIZE } from '../../build-plugins/seoHubsData';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

describe('job archive pagination in locale-shard builds', () => {
  it('counts foreign-locale fallback details the renderer preserves', async () => {
    const previousBuildLocale = process.env.BUILD_LOCALE;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-archive-locale-shard-'));
    try {
      process.env.BUILD_LOCALE = 'en';
      vi.resetModules();
      const { countEmittedJobArchivePagesByLocale } = await import('../../build-plugins/seoHubsPlugin');
      const distDir = path.join(root, 'dist');
      fs.mkdirSync(distDir, { recursive: true });

      const itPages = Object.fromEntries(Array.from({ length: JOBS_PAGE_SIZE + 1 }, (_, index) => {
        const slug = `foreign-fallback-${index}`;
        return [slug, `/cerca-lavoro-ticino/${slug}/`];
      }));
      const registry = Object.fromEntries(Object.entries(itPages).map(([slug, href]) => [slug, { it: href }]));
      writeAllKnownJobSlugs(registry, root);

      const pagesByLocale = await countEmittedJobArchivePagesByLocale(fs, path, root, distDir);

      // The renderer has the same 101 fallback items: its shared inventory
      // treats `/it/...` as owned by the IT shard, even though this EN dist
      // correctly contains no corresponding files.
      expect(pagesByLocale.en).toBe(Math.ceil(Object.keys(itPages).length / JOBS_PAGE_SIZE));
      expect(pagesByLocale.en).toBe(2);
    } finally {
      if (previousBuildLocale === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = previousBuildLocale;
      vi.resetModules();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(['1', '0'])('lists the archive pages left to their published copy (MID_PLUGINS_FAST=%s)', async (fast) => {
    vi.stubEnv('BUILD_LOCALE', 'it');
    vi.stubEnv('MID_PLUGINS_FAST', fast);
    vi.resetModules();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-archive-kept-'));
    try {
      const { beginJobDetailExistenceMemo, countEmittedJobArchivePagesByLocale, endJobDetailExistenceMemo, hasEmittedJobDetailPage } = await import('../../build-plugins/seoHubsPlugin');
      const { reserveArchivedPageOutput } = await import('../../build-plugins/sharedWriteRegistry');
      const distDir = path.join(root, 'dist');
      const slugs = Array.from({ length: JOBS_PAGE_SIZE * 3 }, (_, index) => `annuncio-${index}`);
      writeAllKnownJobSlugs(Object.fromEntries(slugs.map((slug) => [slug, { it: `/cerca-lavoro-ticino/${slug}/` }])), root);
      const file = (slug: string) => path.join(distDir, 'cerca-lavoro-ticino', slug, 'index.html');
      const count = async (): Promise<number> => {
        beginJobDetailExistenceMemo();
        try {
          return (await countEmittedJobArchivePagesByLocale(fs, path, root, distDir)).it;
        } finally {
          endJobDetailExistenceMemo();
        }
      };
      for (const slug of slugs.slice(0, JOBS_PAGE_SIZE)) {
        fs.mkdirSync(path.dirname(file(slug)), { recursive: true });
        fs.writeFileSync(file(slug), 'x');
      }
      expect(await count()).toBe(1);
      for (const slug of slugs.slice(JOBS_PAGE_SIZE, JOBS_PAGE_SIZE * 2)) reserveArchivedPageOutput(file(slug));
      // The last third is neither written nor kept: still left out.
      expect(await count()).toBe(2);
      const online = (slug: string) => hasEmittedJobDetailPage(fs, path, distDir, `/cerca-lavoro-ticino/${slug}/`);
      expect([slugs[0], slugs[JOBS_PAGE_SIZE], slugs.at(-1)!].map(online)).toEqual([true, true, false]);
      // An address that is not plain ASCII takes the other branch.
      reserveArchivedPageOutput(path.join(distDir, 'cerca-lavoro-ticino', 'caffè', 'index.html'));
      expect([online('caff%C3%A8'), online('t%C3%A8')]).toEqual([true, false]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
