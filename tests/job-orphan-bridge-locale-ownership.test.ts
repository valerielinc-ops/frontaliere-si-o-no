/**
 * Regression test for jobOrphanBridgePlugin locale ownership and active-route
 * protection (PR #21947).
 *
 * When `data/gsc-job-orphans.json` carries a `matched` entry whose legacy URL
 * coincides with an active job's localized URL in another canton (e.g. a `de`
 * URL under `/de/jobs-in-basel/...`), an un-gated `BUILD_LOCALE=it` leg used to
 * emit a `noindex,follow` bridge at that foreign path because the active `de`
 * page is absent from the `it` dist. `reconcileSitemapJobsWithDist` (with
 * `inspectForeignPresent: true`) then dropped that `de` URL from
 * `sitemap-jobs-basilea-de.xml`, causing `publisher-fast-gate` to reject `de`'s
 * page manifest.
 *
 * All fixtures are invented.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = 'https://frontaliereticino.ch';
const ORPHAN_DE_PATH = '/de/jobs-in-basel/example-nurse-dementia-care-nordklinik/';
const OTHER_ORPHAN_DE_PATH = '/de/jobs-in-basel/example-physio-legacy-nordklinik/';
const ORPHAN_IT_PATH = '/cerca-lavoro-basilea/example-infermiere-demenza-nordklinik/';
const CURRENT_IT_PATH = '/cerca-lavoro-basilea/example-infermiere-attuale-nordklinik/';
const ORPHAN_DE_URL = `${BASE}${ORPHAN_DE_PATH}`;
const OTHER_ORPHAN_DE_URL = `${BASE}${OTHER_ORPHAN_DE_PATH}`;
const ORPHAN_IT_URL = `${BASE}${ORPHAN_IT_PATH}`;

let tmpDir: string;
let distDir: string;
const prevBuildLocale = process.env.BUILD_LOCALE;
const prevAllowEmpty = process.env.ALLOW_EMPTY_BUILD_LOCALE;

function writeSelfCanonicalPage(relUrlPath: string): void {
  const rel = relUrlPath.replace(/^\/+|\/+$/g, '');
  const dir = path.join(distDir, rel);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html><html><head><link rel="canonical" href="${BASE}${relUrlPath}"></head><body>ok</body></html>`,
    'utf-8',
  );
}

function writeSitemap(filename: string, urls: string[]): void {
  const blocks = urls
    .map((u) => `  <url>\n    <loc>${u}</loc>\n  </url>`)
    .join('\n');
  fs.writeFileSync(
    path.join(distDir, filename),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${blocks}\n</urlset>\n`,
    'utf-8',
  );
}

async function runOrphanPlugin(
  buildLocale: string | undefined,
  allowlistUrls?: string[],
): Promise<void> {
  if (buildLocale === undefined) delete process.env.BUILD_LOCALE;
  else process.env.BUILD_LOCALE = buildLocale;
  vi.resetModules();
  const { setJobSitemapAllowlist } = await import('../build-plugins/shared/buildSignals');
  setJobSitemapAllowlist(allowlistUrls ? new Set(allowlistUrls) : null);
  const { jobOrphanBridgePlugin } = await import('../build-plugins/jobOrphanBridgePlugin');
  const plugin = jobOrphanBridgePlugin(tmpDir, { resolveCantonForSlug: () => 'BL' });
  const hook = typeof plugin.closeBundle === 'function' ? plugin.closeBundle : plugin.closeBundle?.handler;
  await (hook as (() => Promise<void>)).call({});
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-orphan-ownership-'));
  distDir = path.join(tmpDir, 'dist');
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'gsc-job-orphans.json'),
    JSON.stringify({
      orphans: [
        {
          locale: 'de',
          slug: 'example-nurse-dementia-care-nordklinik',
          url: ORPHAN_DE_URL,
          kind: 'matched',
          currentSlug: 'example-nurse-current-nordklinik',
        },
        {
          locale: 'de',
          slug: 'example-physio-legacy-nordklinik',
          url: OTHER_ORPHAN_DE_URL,
          kind: 'matched',
          currentSlug: 'example-physio-current-nordklinik',
        },
        {
          locale: 'it',
          slug: 'example-infermiere-demenza-nordklinik',
          url: ORPHAN_IT_URL,
          kind: 'matched',
          currentSlug: 'example-infermiere-attuale-nordklinik',
        },
      ],
    }),
    'utf-8',
  );
});

afterEach(async () => {
  if (prevBuildLocale === undefined) delete process.env.BUILD_LOCALE;
  else process.env.BUILD_LOCALE = prevBuildLocale;
  if (prevAllowEmpty === undefined) delete process.env.ALLOW_EMPTY_BUILD_LOCALE;
  else process.env.ALLOW_EMPTY_BUILD_LOCALE = prevAllowEmpty;
  const { setJobSitemapAllowlist } = await import('../build-plugins/shared/buildSignals');
  setJobSitemapAllowlist(null);
  vi.resetModules();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('jobOrphanBridgePlugin as the last reader of the corpus', () => {
  it.each([
    ['after writing the bridges', () => undefined],
    ['when it has nothing to do', () => fs.rmSync(path.join(tmpDir, 'data', 'gsc-job-orphans.json'))],
  ])('releases the cached jobs %s', async (_when, arrange) => {
    arrange();
    fs.writeFileSync(path.join(tmpDir, 'data', 'jobs.json'), '[]');
    process.env.BUILD_LOCALE = 'it';
    vi.resetModules();
    const { loadJobsJson, releaseJobsJson } = await import('../build-plugins/shared/loadJobsJson');
    const { jobOrphanBridgePlugin } = await import('../build-plugins/jobOrphanBridgePlugin');
    // What legacy-redirects leaves behind.
    loadJobsJson(tmpDir);
    const hook = jobOrphanBridgePlugin(tmpDir, { resolveCantonForSlug: () => 'BL' }).closeBundle as { handler: () => Promise<void> };
    await hook.handler.call({});
    expect(releaseJobsJson(tmpDir)).toBe(false);
  });
});

describe('jobOrphanBridgePlugin locale ownership and sitemap allowlist', () => {
  it('IT shard skips foreign DE matched orphan so reconcileSitemapJobsWithDist keeps it in sitemap-jobs-basilea-de.xml', async () => {
    writeSelfCanonicalPage(CURRENT_IT_PATH);
    writeSitemap('sitemap-jobs.xml', [`${BASE}${CURRENT_IT_PATH}`]);
    writeSitemap('sitemap-jobs-basilea-de.xml', [ORPHAN_DE_URL]);

    await runOrphanPlugin('it');

    // Foreign DE files must not exist in an IT build.
    expect(fs.existsSync(path.join(distDir, ORPHAN_DE_PATH.slice(1), 'index.html'))).toBe(false);
    expect(fs.existsSync(path.join(distDir, `${ORPHAN_DE_PATH.replace(/^\/|\/$/g, '')}.html`))).toBe(false);
    // Owned IT orphan bridge is still written when not in active allowlist.
    expect(fs.existsSync(path.join(distDir, ORPHAN_IT_PATH.slice(1), 'index.html'))).toBe(true);

    vi.resetModules();
    process.env.BUILD_LOCALE = 'it';
    const { reconcileSitemapJobsWithDist } = await import(
      '../build-plugins/relatedSearchClustersPlugin'
    );
    await reconcileSitemapJobsWithDist(distDir, new Set<string>(), {
      keepMissing: false,
    });

    const reconciledBasileaDe = fs.readFileSync(path.join(distDir, 'sitemap-jobs-basilea-de.xml'), 'utf-8');
    expect(reconciledBasileaDe).toContain(ORPHAN_DE_URL);
  });

  it('skips emitting a bridge in the owning locale when the exact path is in getJobSitemapAllowlist()', async () => {
    await runOrphanPlugin('de', [ORPHAN_DE_URL]);

    // Active allowlisted DE route is skipped; non-allowlisted DE orphan is emitted; IT orphan is skipped.
    expect(fs.existsSync(path.join(distDir, ORPHAN_DE_PATH.slice(1), 'index.html'))).toBe(false);
    expect(fs.existsSync(path.join(distDir, `${ORPHAN_DE_PATH.replace(/^\/|\/$/g, '')}.html`))).toBe(false);
    expect(fs.existsSync(path.join(distDir, OTHER_ORPHAN_DE_PATH.slice(1), 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(distDir, ORPHAN_IT_PATH.slice(1), 'index.html'))).toBe(false);
  });
});
