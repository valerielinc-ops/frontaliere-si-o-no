/**
 * The sitemap index lists the article sitemaps the corpus publishes to R2.
 *
 * The regression this pins (build-locale(it), deploy run 50744044286): the
 * final dist-truth pass removed the 7371 article URLs of sitemap-blog.xml and
 * sitemap-blog-ch.xml, because those pages are served by the corpus and never
 * exist in this build's dist/. Both emptied files were deleted, and
 * `discoverSitemapFiles` then regenerated /sitemap.xml with 167 children and
 * neither of them, although the apex Worker serves both from R2.
 *
 * Fixed in two halves, both pinned here:
 *   - the index writers add the corpus-published sitemaps (`producer: 'corpus'`
 *     in EDGE_PUSHED_FILES) that dist/ has no copy of;
 *   - the three audits that open index children in a local dist skip those
 *     files when absent, while any other absent child stays INCONCLUSIVE.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildSitemapIndexXml,
  discoverSitemapFiles,
  discoverSitemapIndexEntries,
  reconcileFinalSitemapsWithDist,
} from '../build-plugins/sitemapAliasPlugin';
import {
  EXTERNALLY_SERVED_SITEMAP_FILES,
  isExternallyServedSitemapFile,
  isExternallyServedUrl,
} from '../scripts/lib/externally-served-paths.mjs';
import { EDGE_PUSHED_FILES } from '../infra/cloudflare-worker/locale-router.js';

const BASE = 'https://frontaliereticino.ch';
const REPO_ROOT = path.resolve(__dirname, '..');

const urlset = (locs: string[], lastmod?: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  locs
    .map((loc) => `  <url>\n    <loc>${loc}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}  </url>`)
    .join('\n') +
  '\n</urlset>\n';

const sitemapIndex = (files: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  files.map((file) => `  <sitemap><loc>${BASE}/${file}</loc></sitemap>`).join('\n') +
  '\n</sitemapindex>\n';

let dist: string;

function writePage(pathname: string, body = 'ok'): void {
  const dir = path.join(dist, pathname.replace(/^\/+|\/+$/g, ''));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html><html><head><link rel="canonical" href="${BASE}${pathname}"></head><body>${body}</body></html>`,
    'utf8',
  );
}

beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-index-externally-served-'));
});

afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true });
});

describe('EXTERNALLY_SERVED_SITEMAP_FILES', () => {
  it('names both article sitemaps the corpus publishes', () => {
    expect(EXTERNALLY_SERVED_SITEMAP_FILES).toContain('sitemap-blog.xml');
    expect(EXTERNALLY_SERVED_SITEMAP_FILES).toContain('sitemap-blog-ch.xml');
    expect(isExternallyServedSitemapFile('sitemap-blog.xml')).toBe(true);
    expect(isExternallyServedSitemapFile('sitemap-jobs.xml')).toBe(false);
    expect(isExternallyServedSitemapFile(undefined)).toBe(false);
  });

  it('is exactly the producer:corpus sitemaps of the Worker table', () => {
    const fromWorker = Object.entries(EDGE_PUSHED_FILES as Record<string, { producer?: string }>)
      .filter(([pathname, entry]) => entry.producer === 'corpus' && /^\/sitemap-[a-z0-9-]+\.xml$/.test(pathname))
      .map(([pathname]) => pathname.slice(1))
      .sort();
    expect([...EXTERNALLY_SERVED_SITEMAP_FILES]).toEqual(fromWorker);
  });
});

describe('discoverSitemapIndexEntries', () => {
  it('adds an absent corpus sitemap undated, once, in alphabetical order', async () => {
    fs.writeFileSync(path.join(dist, 'sitemap-pages.xml'), urlset([`${BASE}/`], '2026-12-20'), 'utf8');
    fs.writeFileSync(path.join(dist, 'sitemap-zz.xml'), urlset([`${BASE}/zz/`]), 'utf8');

    const entries = await discoverSitemapIndexEntries(dist, ['sitemap-blog.xml', 'sitemap-blog-ch.xml']);

    expect(entries).toEqual([
      { file: 'sitemap-blog-ch.xml' },
      { file: 'sitemap-blog.xml' },
      { file: 'sitemap-pages.xml', lastmod: '2026-12-20' },
      { file: 'sitemap-zz.xml', lastmod: undefined },
    ]);
  });

  it('keeps the content lastmod of a copy still present in dist/', async () => {
    fs.writeFileSync(path.join(dist, 'sitemap-blog.xml'), urlset([`${BASE}/x/`], '2026-12-19'), 'utf8');

    const entries = await discoverSitemapIndexEntries(dist, ['sitemap-blog.xml']);

    expect(entries).toEqual([{ file: 'sitemap-blog.xml', lastmod: '2026-12-19' }]);
  });

  it('never adds the index itself or a name outside the sitemap-*.xml pattern', async () => {
    const entries = await discoverSitemapIndexEntries(dist, ['sitemap.xml', 'sitemap-index.xml', 'rss.xml']);
    expect(entries).toEqual([]);
  });

  it('defaults to the Worker-derived list', async () => {
    const entries = await discoverSitemapIndexEntries(dist);
    expect(entries.map((entry) => entry.file)).toEqual([...EXTERNALLY_SERVED_SITEMAP_FILES]);
  });

  it('reproduces the regression: the emptied article sitemap is deleted but still indexed', async () => {
    writePage('/chi-siamo/');
    fs.writeFileSync(path.join(dist, 'sitemap-pages.xml'), urlset([`${BASE}/chi-siamo/`]), 'utf8');
    // An article page the corpus serves: no HTML for it in this dist.
    fs.writeFileSync(
      path.join(dist, 'sitemap-blog.xml'),
      urlset([`${BASE}/articoli-frontaliere/permesso-g-guida/`], '2026-12-21'),
      'utf8',
    );

    await reconcileFinalSitemapsWithDist(dist, [], { keepMissing: false });

    // The final dist-truth pass still empties and deletes the local copy ...
    expect(fs.existsSync(path.join(dist, 'sitemap-blog.xml'))).toBe(false);
    expect((await discoverSitemapFiles(dist)).map((entry) => entry.file)).toEqual(['sitemap-pages.xml']);
    // ... and the index lists it all the same, because the Worker serves it from R2.
    const xml = buildSitemapIndexXml(await discoverSitemapIndexEntries(dist, ['sitemap-blog.xml']), BASE);
    expect(xml).toContain(`<loc>${BASE}/sitemap-blog.xml</loc>`);
    expect(xml).toContain(`<loc>${BASE}/sitemap-pages.xml</loc>`);
  });

  it('is what every index writer calls', () => {
    const writers = [
      'build-plugins/sitemapAliasPlugin.ts',
      'build-plugins/plateAuctionsPagesPlugin.ts',
      'scripts/ci/reconcile-rehydrated-sitemaps.ts',
    ];
    for (const writer of writers) {
      const source = fs.readFileSync(path.join(REPO_ROOT, writer), 'latin1');
      expect(source, writer).toContain('const discovered = await discoverSitemapIndexEntries(distDir);');
      // The alias plugin defines discoverSitemapIndexEntries on top of
      // discoverSitemapFiles; every other writer must not bypass it.
      if (writer !== 'build-plugins/sitemapAliasPlugin.ts') {
        expect(source, writer).not.toContain('discoverSitemapFiles(');
      }
    }
  });
});

describe('audits that open index children in a local dist', () => {
  const AUDITS = [
    { script: 'scripts/ci/assert-dist-complete.mjs', out: (dir: string) => `--report=${path.join(dir, 'missing.json')}` },
    { script: 'scripts/audit-orphan-pages-in-sitemaps.mjs', out: (dir: string) => `--out=${path.join(dir, 'orphan.json')}` },
    { script: 'scripts/audit-bfs-depth.mjs', out: (dir: string) => `--out=${path.join(dir, 'bfs.json')}` },
  ];

  function seedDist(absentChild: string): void {
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      `<!doctype html><html><head><link rel="canonical" href="${BASE}/"></head><body><a href="/chi-siamo/">x</a></body></html>`,
      'utf8',
    );
    writePage('/chi-siamo/');
    fs.writeFileSync(path.join(dist, 'sitemap-pages.xml'), urlset([`${BASE}/`, `${BASE}/chi-siamo/`]), 'utf8');
    fs.writeFileSync(path.join(dist, 'sitemap.xml'), sitemapIndex(['sitemap-pages.xml', absentChild]), 'utf8');
  }

  function run(script: string, outArg: string) {
    const result = spawnSync(process.execPath, [script, `--dist=${dist}`, outArg], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
      // The audits always write a report, by default to <repo>/dist/audit-reports.
      // A dist/ created there makes the dist-scanning SEO gates (which skip
      // when dist/ is absent) run against an empty tree and fail.
      env: { ...process.env, AUDIT_REPORTS_DIR: path.join(dist, '.audit-reports') },
    });
    return { status: result.status, log: `${result.stdout}\n${result.stderr}` };
  }

  it('treats a URL as R2-served only on the origin the Worker answers for', () => {
    expect(isExternallyServedUrl(`${BASE}/articoli-frontaliere/x/`)).toBe(true);
    expect(isExternallyServedUrl('/articoli-frontaliere/x/')).toBe(true);
    for (const origin of ['https://outside.invalid', 'http://frontaliereticino.ch', 'https://frontaliereticino.ch.outside.invalid', '//outside.invalid']) {
      expect(isExternallyServedUrl(`${origin}/articoli-frontaliere/x/`), origin).toBe(false);
    }
    expect(isExternallyServedUrl(`${BASE}/cerca-lavoro-ticino/x/`)).toBe(false);
  });

  it('still reports a page of this build that is missing next to R2-served ones', () => {
    seedDist('sitemap-mixed.xml');
    const own = Array.from({ length: 25 }, (_, n) => `${BASE}/cerca-lavoro-ticino/annuncio-${n}/`);
    const articles = Array.from({ length: 25 }, (_, n) => `${BASE}/en/cross-border-articles/story-${n}/`);
    fs.writeFileSync(path.join(dist, 'sitemap-mixed.xml'), urlset([...own, ...articles]), 'utf8');
    const { status, log } = run('scripts/ci/assert-dist-complete.mjs', `--report=${path.join(dist, 'missing.json')}`);
    expect(status).toBe(2);
    const report = JSON.parse(fs.readFileSync(path.join(dist, 'missing.json'), 'utf8'));
    expect(report.missingBySitemap['sitemap-mixed.xml'].urls, log).toHaveLength(25);
    expect(report.missingBySitemap['sitemap-mixed.xml'].urls.every((u: string) => u.includes('/cerca-lavoro-ticino/'))).toBe(true);
  });

  it('leaves no dist/ behind in the repository', () => {
    const repoDist = path.join(REPO_ROOT, 'dist');
    const existedBefore = fs.existsSync(repoDist);
    seedDist('sitemap-blog.xml');
    for (const audit of AUDITS) run(audit.script, audit.out(dist));
    expect(fs.existsSync(repoDist)).toBe(existedBefore);
  });

  for (const audit of AUDITS) {
    it(`${audit.script} skips an absent corpus sitemap`, () => {
      seedDist('sitemap-blog.xml');
      const { status, log } = run(audit.script, audit.out(dist));
      expect(log).toContain('sitemap-blog.xml: served by the edge from R2 for the corpus, absent from dist by design, skipped');
      expect(log).not.toContain('INCONCLUSIVE');
      expect(status).toBe(0);
    });

    it(`${audit.script} leaves R2-served article URLs of a local sitemap out of the measure`, () => {
      // sitemap-topics-*.xml is written by this build but lists corpus pages:
      // 100% of it "missing from dist" stopped every replay before its audits.
      seedDist('sitemap-topics-frontaliere.xml');
      const topics = Array.from({ length: 40 }, (_, n) => `${BASE}/articoli-frontaliere/argomenti/tema-${n}/`);
      fs.writeFileSync(path.join(dist, 'sitemap-topics-frontaliere.xml'), urlset(topics), 'utf8');
      const { status, log } = run(audit.script, audit.out(dist));
      expect(log).toContain('sitemap-topics-frontaliere.xml: 40/40 URL(s) served by the edge from R2');
      expect(log).not.toContain('INCONCLUSIVE');
      expect(status).toBe(0);
    });

    it(`${audit.script} keeps an off-site URL on an article path in the measure`, () => {
      seedDist('sitemap-topics-frontaliere.xml');
      const topics = Array.from({ length: 3 }, (_, n) => `${BASE}/articoli-frontaliere/argomenti/tema-${n}/`);
      fs.writeFileSync(path.join(dist, 'sitemap-topics-frontaliere.xml'), urlset([...topics, 'https://outside.invalid/articoli-frontaliere/x/']), 'utf8');
      const { log } = run(audit.script, audit.out(dist));
      expect(log).toContain('sitemap-topics-frontaliere.xml: 3/4 URL(s) served by the edge from R2');
    });

    it(`${audit.script} still calls any other absent child INCONCLUSIVE`, () => {
      seedDist('sitemap-ghost.xml');
      const { status, log } = run(audit.script, audit.out(dist));
      expect(log).toContain('INCONCLUSIVE');
      expect(status).toBe(2);
    });
  }
});
