/**
 * Expired-jobs archive (BFS-1): the archive of a language is the sitemap of
 * that language, every job sits on exactly one page of at most 250 links, the
 * chain `/` -> `/en/` -> index -> page -> job is 4 hops, URLs are stable, and an
 * emptied group keeps a noindex,follow page at the same URL.
 *
 * Fixtures are invented and dated relative to NOW (never absolute dates).
 */

import fs from 'node:fs';
import os from 'node:os';
import np from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ALTERNATE_LOCALES,
  buildExpiredSitemapClusterEntries,
  localePathClaimKey,
  resolveLocaleClusterClaim,
  type AlternateLocale,
} from '../build-plugins/shared/localeAlternateBlock';
import { expiredJobSitemapLocales } from '../build-plugins/shared/expiredJobSitemapPolicy';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import {
  EXPIRED_ARCHIVE_FIRST_MONTH,
  EXPIRED_ARCHIVE_LOCALES,
  EXPIRED_ARCHIVE_PAGE_SIZE,
  expiredArchiveGroupPath,
  expiredArchiveIndexPath,
  expiredArchiveLinkGraph,
  expiredArchiveMonthKey,
  expiredArchiveMonthWindow,
  expiredArchiveEmittedPaths,
  expiredArchiveGuaranteedDomain,
  expiredArchiveHandoffGaps,
  expiredArchiveSitemapPaths,
  expiredSitemapClusterLocales,
  isExpiredArchiveGuaranteedPath,
  parseExpiredArchivePath,
  planExpiredArchive,
  planExpiredArchiveServed,
  renderExpiredArchiveBridge,
  renderExpiredArchiveGroupPage,
  renderExpiredArchiveIndex,
  renderExpiredArchiveSitemap,
  type ExpiredArchiveLocale,
  type ExpiredArchiveRow,
} from '../build-plugins/shared/expiredArchiveIndex';
import {
  expiredArchiveIndexPlugin,
  readExpiredSitemapLocs,
  renderExpiredArchiveDocument,
  renderExpiredArchivePlan,
  servedArchivePaths,
} from '../build-plugins/expiredArchiveIndexPlugin';
import { setExpiredArchiveRows } from '../build-plugins/shared/buildSignals';
import {
  HOME_EXPIRED_ARCHIVE_ID,
  applyHomeExpiredArchiveLink,
  renderHomeExpiredArchiveLink,
} from '../build-plugins/shared/homeNewJobs';
import { homeIndexPath, patchHomeArchiveLink } from '../build-plugins/homeNewJobsPlugin';
import { parsePath } from '../services/router';
import { resolveSearchConsoleCompatTarget } from '../build-plugins/searchConsoleCompat';
import { ALL_CANTON_CODES } from '../build-plugins/shared/cantonSection';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const CANTONS = ['ag', 'be', 'ge', 'ti', 'zh'];
const LIVE = '/cerca-lavoro-ticino/';

const label = (key: string) => key.toUpperCase();

function row(locale: ExpiredArchiveLocale, n: number, over: Partial<ExpiredArchiveRow> = {}): ExpiredArchiveRow {
  return {
    path: `/${locale}/jobs-${n % 7}/offer-${n}/`,
    title: `Offer ${n}`,
    company: `Company ${n % 11}`,
    location: `Place ${n % 13}`,
    canton: CANTONS[n % CANTONS.length].toUpperCase(),
    expiredAt: daysAgo(n % 60),
    ...over,
  };
}

const rowsFor = (locale: ExpiredArchiveLocale, count: number) =>
  Array.from({ length: count }, (_, n) => row(locale, n));

const plan = (locale: ExpiredArchiveLocale, rows: ExpiredArchiveRow[], pageSize?: number) =>
  planExpiredArchive(locale, rows, { cantonKeys: CANTONS, nowMs: NOW, pageSize });

describe('archive membership = the sitemap of the language (F4)', () => {
  type Paths = Partial<Record<AlternateLocale, string>>;
  const FULL: Paths = { it: '/it/x/', en: '/en/x/', de: '/de/x/', fr: '/fr/x/' };
  const cases: Array<{ name: string; paths: Paths; claimed: string[]; kept: AlternateLocale[] }> = [
    { name: 'all languages kept', paths: FULL, claimed: [], kept: ['it', 'en', 'de', 'fr'] },
    { name: 'only EN kept by demand', paths: FULL, claimed: [], kept: ['en'] },
    { name: 'EN and FR kept', paths: FULL, claimed: [], kept: ['en', 'fr'] },
    { name: 'none kept', paths: FULL, claimed: [], kept: [] },
    { name: 'DE path claimed by another job', paths: FULL, claimed: ['de/x'], kept: ['it', 'en', 'de', 'fr'] },
    { name: 'FR path missing', paths: { it: '/it/x/', en: '/en/x/', de: '/de/x/' }, claimed: [], kept: ['it', 'en', 'de', 'fr'] },
    { name: 'two languages share a path', paths: { ...FULL, de: '/en/x/' }, claimed: [], kept: ['it', 'en', 'de', 'fr'] },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const claim = resolveLocaleClusterClaim(c.paths, new Set(c.claimed.map(localePathClaimKey)));
      const kept = new Set(c.kept);
      const sitemapLocs = buildExpiredSitemapClusterEntries(c.paths, claim, {
        eligibleLocales: kept,
        emitAlternates: claim.hasUnclaimedCluster,
        hrefFor: (locale) => `https://x.test${c.paths[locale]}`,
        locFor: (locale) => `https://x.test${c.paths[locale]}`,
        lastmod: '<lastmod>2026-12-04</lastmod>',
      }).map((entry) => /<loc>([^<]+)<\/loc>/u.exec(entry)![1]);
      const archiveLocs = expiredSitemapClusterLocales(c.paths, claim, kept)
        .map((locale) => `https://x.test${c.paths[locale]}`);
      expect(archiveLocs).toEqual(sitemapLocs);
    });
  }

  it('composes with the F4 predicate: a language the demand rule drops has no archive row', () => {
    const paths: Paths = FULL;
    const claim = resolveLocaleClusterClaim(paths, new Set());
    const demand = { active: true, hasImpressions: (p: readonly string[]) => p.includes('/en/x/') };
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(40) },
      new Set<AlternateLocale>(ALTERNATE_LOCALES),
      (locale) => [paths[locale] as string],
      demand,
      NOW,
    );
    expect(expiredSitemapClusterLocales(paths, claim, kept)).toEqual(['en']);
    const recent = expiredJobSitemapLocales(
      { expiredAt: daysAgo(2) },
      new Set<AlternateLocale>(ALTERNATE_LOCALES),
      (locale) => [paths[locale] as string],
      demand,
      NOW,
    );
    expect(expiredSitemapClusterLocales(paths, claim, recent)).toEqual(['it', 'en', 'de', 'fr']);
  });

  it('set of the archive = set of the sitemap loc per language, end to end', () => {
    // Invented jobs: some recent (all languages), some old with demand on one language.
    const jobs = Array.from({ length: 40 }, (_, n) => ({
      n,
      expiredAt: daysAgo(n % 3 === 0 ? 2 : 30 + n),
      demandLocale: (['en', 'de', 'fr', null] as const)[n % 4],
      paths: Object.fromEntries(ALTERNATE_LOCALES.map((l) => [l, `/${l}/section/job-${n}/`])) as Paths,
    }));
    const sitemapByLocale: Record<string, Set<string>> = { en: new Set(), de: new Set(), fr: new Set() };
    const archiveByLocale: Record<string, Set<string>> = { en: new Set(), de: new Set(), fr: new Set() };
    for (const job of jobs) {
      const claim = resolveLocaleClusterClaim(job.paths, new Set());
      const demand = { active: true, hasImpressions: (p: readonly string[]) => job.demandLocale !== null && p.includes(job.paths[job.demandLocale] as string) };
      const kept = expiredJobSitemapLocales(
        { expiredAt: job.expiredAt },
        new Set<AlternateLocale>(ALTERNATE_LOCALES),
        (locale) => [job.paths[locale] as string],
        demand,
        NOW,
      );
      for (const entry of buildExpiredSitemapClusterEntries(job.paths, claim, {
        eligibleLocales: kept, emitAlternates: false, hrefFor: () => '', locFor: (l) => job.paths[l] as string, lastmod: '',
      })) {
        const loc = /<loc>([^<]+)<\/loc>/u.exec(entry)![1];
        const locale = loc.split('/')[1];
        if (locale in sitemapByLocale) sitemapByLocale[locale].add(loc);
      }
      for (const locale of expiredSitemapClusterLocales(job.paths, claim, kept)) {
        if (locale !== 'it') archiveByLocale[locale].add(job.paths[locale] as string);
      }
    }
    for (const locale of EXPIRED_ARCHIVE_LOCALES) {
      expect(archiveByLocale[locale].size, locale).toBeGreaterThan(0);
      expect([...archiveByLocale[locale]].sort(), locale).toEqual([...sitemapByLocale[locale]].sort());
    }
  });
});

describe('planExpiredArchive', () => {
  it('puts every job on exactly one page of at most 250 links, and the index links every page', () => {
    const rows = rowsFor('en', 1300);
    const p = plan('en', rows);
    expect(EXPIRED_ARCHIVE_PAGE_SIZE).toBe(250);
    const seen = new Map<string, number>();
    for (const group of p.groups) {
      for (const page of group.pages) {
        expect(page.rows.length).toBeLessThanOrEqual(250);
        for (const r of page.rows) seen.set(r.path, (seen.get(r.path) ?? 0) + 1);
      }
    }
    expect(seen.size).toBe(rows.length);
    expect([...seen.values()].every((count) => count === 1)).toBe(true);

    const index = renderExpiredArchiveIndex(p, label, LIVE).bodyHtml;
    for (const group of p.groups) {
      for (const page of group.pages) expect(index).toContain(`href="${page.path}"`);
    }
  });

  it('a duplicated path is listed once', () => {
    const a = row('de', 1);
    const p = plan('de', [a, { ...a, title: 'Same job again' }, row('de', 2)]);
    expect(p.rowCount).toBe(2);
  });

  it('uses page-N only when a group has more than 250 links', () => {
    const big = Array.from({ length: 251 }, (_, n) => row('fr', n, { canton: 'ZH', expiredAt: daysAgo(3) }));
    const small = Array.from({ length: 250 }, (_, n) => row('fr', 1000 + n, { canton: 'BE', expiredAt: daysAgo(3) }));
    const p = plan('fr', [...big, ...small]);
    const zh = p.groups.find((g) => g.canton === 'zh')!;
    const be = p.groups.find((g) => g.canton === 'be')!;
    expect(zh.pages.map((x) => x.path.split('/').filter(Boolean).slice(-1)[0])).toEqual([zh.month, 'page-2']);
    expect(zh.pages[0].rows).toHaveLength(250);
    expect(zh.pages[1].rows).toHaveLength(1);
    expect(be.pages).toHaveLength(1);
    expect(be.pages[0].path).toBe(expiredArchiveGroupPath('fr', 'be', be.month));
  });

  it('keeps URLs stable: a job never changes group and a later expiry appends to the last page', () => {
    const base = Array.from({ length: 300 }, (_, n) => row('en', n, { canton: 'ZH', expiredAt: daysAgo(n % 3) }));
    const before = plan('en', base);
    const added = row('en', 9001, { canton: 'ZH', expiredAt: daysAgo(0) });
    const after = plan('en', [...base, added]);
    const month = expiredArchiveMonthKey(added.expiredAt, 'en');
    // Same month for every row here: compare the pages of that group.
    const groupBefore = before.groups.find((g) => g.canton === 'zh' && g.month === month)!;
    const groupAfter = after.groups.find((g) => g.canton === 'zh' && g.month === month)!;
    expect(groupAfter.pages[0].rows.map((r) => r.path)).toEqual(groupBefore.pages[0].rows.map((r) => r.path));
    expect(groupAfter.pages[groupAfter.pages.length - 1].rows.map((r) => r.path)).toContain(added.path);
    // Same input, same output.
    expect(plan('en', base)).toEqual(before);
  });

  it('groups a job without an expiry date under the localized undated segment', () => {
    const p = plan('de', [row('de', 1, { expiredAt: '' }), row('de', 2, { expiredAt: 'not a date' })]);
    expect(p.groups).toHaveLength(2);
    expect(p.groups.every((g) => g.month === 'ohne-datum')).toBe(true);
  });

  it('puts a job of unknown canton under `ch`', () => {
    const p = plan('en', [row('en', 1, { canton: '' }), row('en', 2, { canton: '_AGGREGATE_' })]);
    expect(p.groups.map((g) => g.canton)).toEqual(['ch']);
  });

  it('is empty for no rows: no pages, no sitemap URL', () => {
    const p = plan('en', []);
    expect(p.pageCount).toBe(0);
    expect(expiredArchiveSitemapPaths(p)).toEqual([]);
  });
});

describe('depth from `/` is at most 4', () => {
  function depthOf(graph: Map<string, string[]>, from: string): Map<string, number> {
    const depth = new Map<string, number>([[from, 0]]);
    const queue = [from];
    while (queue.length > 0) {
      const at = queue.shift() as string;
      for (const next of graph.get(at) ?? []) {
        if (!depth.has(next)) { depth.set(next, (depth.get(at) as number) + 1); queue.push(next); }
      }
    }
    return depth;
  }

  it.each(EXPIRED_ARCHIVE_LOCALES)('%s: `/` -> `/<l>/` -> index -> page -> job', (locale) => {
    const rows = rowsFor(locale, 900);
    const p = plan(locale, rows);
    const graph = expiredArchiveLinkGraph(p, `/${locale}/`);
    graph.set('/', [`/${locale}/`]);
    const depth = depthOf(graph, '/');
    expect(depth.get(`/${locale}/`)).toBe(1);
    expect(depth.get(p.indexPath)).toBe(2);
    for (const group of p.groups) for (const page of group.pages) expect(depth.get(page.path)).toBe(3);
    for (const r of rows) expect(depth.get(r.path), r.path).toBe(4);
  });

  it('the graph the test walks is the graph the HTML renders', () => {
    const p = plan('en', rowsFor('en', 600), 40);
    const index = renderExpiredArchiveIndex(p, label, LIVE).bodyHtml;
    const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/gu)].map((m) => m[1]);
    const graph = expiredArchiveLinkGraph(p, '/en/');
    expect(new Set(hrefs(index))).toEqual(expect.objectContaining({}));
    for (const target of graph.get(p.indexPath) as string[]) expect(hrefs(index)).toContain(target);
    for (const group of p.groups) {
      for (const page of group.pages) {
        const html = renderExpiredArchiveGroupPage(p, group, page, label, LIVE).bodyHtml;
        for (const target of graph.get(page.path) as string[]) expect(hrefs(html), page.path).toContain(target);
      }
    }
  });
});

describe('pages', () => {
  it('every indexable page has 50+ words even for a group with one job', () => {
    for (const locale of EXPIRED_ARCHIVE_LOCALES) {
      const p = plan(locale, [row(locale, 1)]);
      const group = p.groups[0];
      const html = renderExpiredArchiveGroupPage(p, group, group.pages[0], label, LIVE);
      expect(html.robots).toBe('index,follow');
      expect(countHtmlBodyWords(html.bodyHtml), locale).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
      expect(countHtmlBodyWords(renderExpiredArchiveIndex(p, label, LIVE).bodyHtml), locale).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    }
  });

  it('titles and H1 are distinct per canton, month and page, and H1 differs from the title', () => {
    const rows = Array.from({ length: 520 }, (_, n) => row('en', n, { canton: n % 2 ? 'ZH' : 'BE', expiredAt: daysAgo(n % 40) }));
    const p = plan('en', rows, 100);
    const titles = new Set<string>();
    const h1s = new Set<string>();
    let pages = 0;
    for (const group of p.groups) {
      for (const page of group.pages) {
        const meta = renderExpiredArchiveGroupPage(p, group, page, label, LIVE);
        titles.add(meta.title);
        h1s.add(meta.h1);
        pages += 1;
        expect(meta.h1.toLowerCase()).not.toBe(meta.title.toLowerCase());
      }
    }
    expect(titles.size).toBe(pages);
    expect(h1s.size).toBe(pages);
  });

  it('self-canonical, index,follow, hrefs with a trailing slash, no inline hex colour', () => {
    const dist = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-'));
    try {
      const p = plan('de', rowsFor('de', 120));
      const documents = renderExpiredArchivePlan(p, dist);
      expect(documents.length).toBe(1 + p.pageCount + p.bridges.length);
      for (const document of documents) {
        const canonical = /<link rel=canonical href="?([^">\s]+)/u.exec(document.html)?.[1];
        expect(canonical, document.path).toBe(`https://frontaliereticino.ch${document.path}`);
        expect(document.html).toMatch(document.robots === 'index,follow' ? /<meta name=robots content="index, follow/u : /<meta name=robots content="?noindex, ?follow/u);
        expect(document.html).not.toMatch(/#[0-9a-f]{6}\b/iu);
        expect(document.path.endsWith('/')).toBe(true);
        expect(document.html).not.toContain('hreflang');
      }
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it('a link to a job is the job path of the row, escaped', () => {
    const p = plan('en', [row('en', 1, { title: 'Chef <b>& "co"', path: '/en/x/chef/' })]);
    const html = renderExpiredArchiveGroupPage(p, p.groups[0], p.groups[0].pages[0], label, LIVE).bodyHtml;
    expect(html).toContain('href="/en/x/chef/"');
    expect(html).toContain('Chef &lt;b&gt;&amp; &quot;co&quot;');
    expect(html).not.toContain('<b>');
  });
});

describe('empty group keeps its URL', () => {
  it('the bridge window covers every canton x month without jobs, noindex,follow, same URL scheme', () => {
    const p = plan('en', [row('en', 1, { canton: 'ZH', expiredAt: daysAgo(3) })]);
    const month = expiredArchiveMonthKey(daysAgo(3), 'en');
    const bridgePaths = new Set(p.bridges.map((b) => b.path));
    expect(bridgePaths.has(expiredArchiveGroupPath('en', 'zh', month))).toBe(false);
    expect(bridgePaths.has(expiredArchiveGroupPath('en', 'zh', EXPIRED_ARCHIVE_FIRST_MONTH))).toBe(true);
    expect(bridgePaths.has(expiredArchiveGroupPath('en', 'ti', month))).toBe(true);
    expect(bridgePaths.has(expiredArchiveGroupPath('en', 'ch', month))).toBe(true);
    const groupPaths = new Set(p.groups.flatMap((g) => g.pages.map((x) => x.path)));
    for (const path of bridgePaths) expect(groupPaths.has(path)).toBe(false);

    const bridge = p.bridges[0];
    const meta = renderExpiredArchiveBridge(p, bridge, label);
    expect(meta.robots).toBe('noindex,follow');
    expect(meta.path).toBe(bridge.path);
    expect(meta.bodyHtml).toContain(`href="${p.indexPath}"`);
  });

  it('a group that empties tomorrow is a bridge tomorrow at the same URL (no 404)', () => {
    const today = plan('en', [row('en', 1, { canton: 'ZH', expiredAt: daysAgo(40) })]);
    const url = today.groups[0].pages[0].path;
    const tomorrow = plan('en', []);
    expect(tomorrow.bridges.map((b) => b.path)).toContain(url);
  });

  it('the month window is inclusive and ordered', () => {
    expect(expiredArchiveMonthWindow('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(expiredArchiveMonthWindow('2026-12', '2026-11')).toEqual([]);
  });

  it('bridges are never listed in the archive sitemap', () => {
    const p = plan('fr', rowsFor('fr', 60));
    const listed = new Set(expiredArchiveSitemapPaths(p));
    for (const bridge of p.bridges) expect(listed.has(bridge.path)).toBe(false);
    expect(listed.has(p.indexPath)).toBe(true);
    const xml = renderExpiredArchiveSitemap([...listed], 'https://frontaliereticino.ch/', '2026-12-04');
    expect(xml).toContain(`<loc>https://frontaliereticino.ch${p.indexPath}</loc>`);
    expect(xml.match(/<loc>/gu)?.length).toBe(listed.size);
  });
});

describe('paths, router and Search Console self-map', () => {
  it('slugs are localized and end with a slash', () => {
    expect(expiredArchiveIndexPath('en')).toBe('/en/expired-jobs-archive/');
    expect(expiredArchiveIndexPath('de')).toBe('/de/archiv-abgelaufene-stellen/');
    expect(expiredArchiveIndexPath('fr')).toBe('/fr/archives-offres-expirees/');
    expect(expiredArchiveGroupPath('de', 'zh', '2026-11', 3)).toBe('/de/archiv-abgelaufene-stellen/zh/2026-11/seite-3/');
  });

  it('parses every URL the plan emits and rejects look-alikes', () => {
    const p = plan('fr', rowsFor('fr', 700), 40);
    expect(parseExpiredArchivePath(p.indexPath)).toMatchObject({ kind: 'index', locale: 'fr' });
    for (const group of p.groups) {
      for (const page of group.pages) expect(parseExpiredArchivePath(page.path), page.path).toMatchObject({ kind: 'group', page: page.page });
    }
    for (const bad of ['/en/expired-jobs-archive/zh/', '/en/expired-jobs-archive/zh/2026-13/', '/de/expired-jobs-archive/', '/en/expired-jobs-archive/zh/2026-11/page-1/', '/en/expired-jobs-archive/zh/2026-11/page-2/extra/', '/expired-jobs-archive/']) {
      expect(parseExpiredArchivePath(bad), bad).toBeNull();
    }
  });

  it('the SPA router keeps every archive URL as a static overlay (no 404 on hydration)', () => {
    const p = plan('en', rowsFor('en', 600), 40);
    const urls = [p.indexPath, ...p.groups.flatMap((g) => g.pages.map((x) => x.path)), ...p.bridges.slice(0, 5).map((b) => b.path)];
    for (const url of urls) {
      const parsed = parsePath(url);
      expect(parsed.notFoundPath, url).toBeUndefined();
      expect(parsed.route.staticOverlay, url).toBe(true);
      expect(parsed.locale).toBe('en');
    }
    expect(parsePath('/de/archiv-abgelaufene-stellen/').locale).toBe('de');
    expect(parsePath('/fr/archives-offres-expirees/zh/2026-11/').route.staticOverlay).toBe(true);
  });

  it('self-maps only the guaranteed URLs: index and page 1 of a window group, not page-N', () => {
    const month = expiredArchiveMonthKey(new Date(Date.now() - 86_400_000).toISOString(), 'en');
    const guaranteed = [expiredArchiveIndexPath('en'), expiredArchiveGroupPath('en', 'zh', month), expiredArchiveGroupPath('de', 'ch', EXPIRED_ARCHIVE_FIRST_MONTH)];
    for (const url of guaranteed) {
      expect(resolveSearchConsoleCompatTarget(url)?.canonicalPath, url).toBe(url);
    }
    for (const url of [expiredArchiveGroupPath('en', 'zh', month, 4), expiredArchiveGroupPath('en', 'xx', month), expiredArchiveGroupPath('en', 'zh', '2019-01')]) {
      expect(resolveSearchConsoleCompatTarget(url)?.canonicalPath, url).not.toBe(url);
    }
    expect(isExpiredArchiveGuaranteedPath(expiredArchiveGroupPath('en', 'zh', '2099-01'), new Set(['zh']), NOW)).toBe(false);
  });
});

describe('home link', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(np.join(os.tmpdir(), 'home-archive-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const home = (extra = '') => `<html><body><section id="homepage-discovery"><nav id="hp-lang-switch"><a>x</a></nav>${extra}<p>rest</p></section></body></html>`;

  it('is present, translated and self-describing in the four locales', () => {
    const labels = new Set<string>();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const link = renderHomeExpiredArchiveLink(locale);
      const href = /href="([^"]+)"/u.exec(link)![1];
      expect(href).toBe(expiredArchiveIndexPath(locale));
      expect(link).toContain(`id="${HOME_EXPIRED_ARCHIVE_ID}"`);
      labels.add(/>([^<]+)<\/a>/u.exec(link)![1]);
    }
    expect(labels.size).toBe(4);
  });

  it('is spliced into the discovery section of the three language homes, idempotently', () => {
    for (const locale of EXPIRED_ARCHIVE_LOCALES) {
      const file = homeIndexPath(dir, locale);
      fs.mkdirSync(np.dirname(file), { recursive: true });
      fs.writeFileSync(file, home(), 'utf-8');
      expect(patchHomeArchiveLink(file, renderHomeExpiredArchiveLink(locale))).toBe('inserted');
      const once = fs.readFileSync(file, 'utf-8');
      expect(once).toContain(`href="${expiredArchiveIndexPath(locale)}"`);
      expect(patchHomeArchiveLink(file, renderHomeExpiredArchiveLink(locale))).toBe('unchanged');
      expect(fs.readFileSync(file, 'utf-8')).toBe(once);
      expect(patchHomeArchiveLink(file, '')).toBe('cleared');
      expect(fs.readFileSync(file, 'utf-8')).not.toContain(HOME_EXPIRED_ARCHIVE_ID);
    }
  });

  it('goes after the "just added" block when there is one, and fails closed without an anchor', () => {
    const block = '<aside class="hp-discovery-block" id="hp-new-jobs"><h2>x</h2></aside>';
    const { html } = applyHomeExpiredArchiveLink(home(block), renderHomeExpiredArchiveLink('en'));
    expect(html.indexOf('hp-new-jobs')).toBeLessThan(html.indexOf(HOME_EXPIRED_ARCHIVE_ID));
    expect(applyHomeExpiredArchiveLink('<html></html>', renderHomeExpiredArchiveLink('en')).outcome).toBe('no-anchor');
    expect(patchHomeArchiveLink(np.join(dir, 'missing.html'), 'x')).toBe('missing-file');
  });
});

describe('document shell', () => {
  it('renders through buildSeoPageHtml with the SPA shell and a single H1', () => {
    const dist = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-shell-'));
    try {
      const p = plan('en', rowsFor('en', 30));
      const html = renderExpiredArchiveDocument('en', renderExpiredArchiveIndex(p, label, LIVE), dist);
      expect(html).toMatch(/<main class="?seo-static-content/u);
      expect(html.match(/<h1\b/gu)?.length).toBe(1);
      expect(html).toContain('BreadcrumbList');
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });
});

describe('self-canonical only: the archive never links a redirect or an alias', () => {
  let dist: string;
  beforeEach(() => { dist = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-served-')); });
  afterEach(() => { fs.rmSync(dist, { recursive: true, force: true }); });

  const BASE = 'https://frontaliereticino.ch';
  const page = (urlPath: string, head: string) => {
    fs.mkdirSync(np.join(dist, urlPath), { recursive: true });
    fs.writeFileSync(np.join(dist, urlPath, 'index.html'), `<!doctype html><html><head><title>x</title>${head}</head><body>x</body></html>`);
  };
  const self = (urlPath: string) => `<meta name="robots" content="index,follow"><link rel="canonical" href="${BASE}${urlPath}">`;

  // Same month and canton for all, so the group is one and the pages are comparable.
  const rows = ['/en/section/served-a/', '/en/section/served-b/', '/en/section/noindex/', '/en/section/aliased/', '/en/section/missing/']
    .map((path, n) => row('en', n, { path, canton: 'ZH', expiredAt: daysAgo(3) }));

  function build() {
    page('/en/section/served-a', self('/en/section/served-a/'));
    page('/en/section/served-b', self('/en/section/served-b/'));
    page('/en/section/noindex', `<meta name="robots" content="noindex,follow"><link rel="canonical" href="${BASE}/en/section/noindex/">`);
    page('/en/section/aliased', `<meta name="robots" content="index,follow"><link rel="canonical" href="${BASE}/en/section/somewhere-else/">`);
    // /en/section/missing/: no file at all
  }

  it('keeps only the jobs whose page is indexable and canonical to itself', async () => {
    build();
    const served = await servedArchivePaths(rows, dist);
    expect([...served].sort()).toEqual(['/en/section/served-a/', '/en/section/served-b/']);
  });

  it('a non-self-canonical job is absent from every page of the archive, a served one is linked', async () => {
    build();
    const served = await servedArchivePaths(rows, dist);
    const { plan } = planExpiredArchiveServed('en', rows, served, { cantonKeys: CANTONS, nowMs: NOW });
    const linked = plan.groups.flatMap((g) => g.pages.flatMap((p) => p.rows.map((r) => r.path)));
    expect(linked.sort()).toEqual(['/en/section/served-a/', '/en/section/served-b/']);
    const html = plan.groups.flatMap((g) => g.pages.map((p) => renderExpiredArchiveGroupPage(plan, g, p, label, LIVE).bodyHtml)).join('\n');
    for (const gone of ['noindex', 'aliased', 'missing']) expect(html).not.toContain(`/en/section/${gone}/`);
    expect(html).toContain('/en/section/served-a/');
  });

  it('an URL the main build lists but nothing real is left on stays alive as a bridge', async () => {
    const many = Array.from({ length: 300 }, (_, n) => row('en', n, { path: `/en/section/job-${n}/`, canton: 'ZH', expiredAt: daysAgo(3) }));
    for (const r of many.slice(0, 10)) page(r.path.replace(/\/$/u, ''), self(r.path)); // only 10 of 300 are served
    const served = await servedArchivePaths(many, dist);
    const { plan, full, lostPaths } = planExpiredArchiveServed('en', many, served, { cantonKeys: CANTONS, nowMs: NOW });
    expect(full.pageCount).toBe(2); // 300 rows = page 1 + page-2 in the sitemap the main build writes
    expect(plan.pageCount).toBe(1);
    expect(lostPaths).toHaveLength(1);
    expect(plan.bridges.map((b) => b.path)).toContain(lostPaths[0]);
    // Every URL of the full plan exists in the shard, as a page or as a bridge.
    const alive = new Set([plan.indexPath, ...plan.groups.flatMap((g) => g.pages.map((p) => p.path)), ...plan.bridges.map((b) => b.path)]);
    for (const url of expiredArchiveSitemapPaths(full)) expect(alive.has(url), url).toBe(true);
    const documents = renderExpiredArchivePlan(plan, dist);
    expect(documents.find((d) => d.path === lostPaths[0])?.robots).toBe('noindex,follow');
  });
});

describe('the archive handoff is never silently empty', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-handoff-'));
    fs.mkdirSync(np.join(root, 'dist'), { recursive: true });
    setExpiredArchiveRows(null);
  });
  afterEach(() => { setExpiredArchiveRows(null); fs.rmSync(root, { recursive: true, force: true }); });

  const writeExpiredSitemap = (...locs: string[]) =>
    fs.writeFileSync(np.join(root, 'dist', 'sitemap-jobs-expired-001.xml'),
      `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>https://frontaliereticino.ch${l}</loc></url>`).join('')}</urlset>`);
  const closeBundle = () => (expiredArchiveIndexPlugin(root) as unknown as { closeBundle: () => Promise<void> }).closeBundle();

  it('reads the locs of the numbered expired sitemaps only', () => {
    writeExpiredSitemap('/en/a/', '/de/b/', '/job/it/');
    fs.writeFileSync(np.join(root, 'dist', 'sitemap-jobs-001.xml'), '<urlset><url><loc>https://x.test/fr/c/</loc></url></urlset>');
    expect(readExpiredSitemapLocs(np.join(root, 'dist')).sort()).toEqual([
      'https://frontaliereticino.ch/de/b/', 'https://frontaliereticino.ch/en/a/', 'https://frontaliereticino.ch/job/it/',
    ]);
  });

  it('pure: a language in the sitemap with no rows is a gap, IT alone is not', () => {
    const sitemap = ['https://frontaliereticino.ch/en/a/', 'https://frontaliereticino.ch/de/b/', 'https://frontaliereticino.ch/cerca/c/'];
    expect(expiredArchiveHandoffGaps(sitemap, null)).toEqual(['de', 'en']);
    expect(expiredArchiveHandoffGaps(sitemap, { en: [], de: [{}], fr: [] })).toEqual(['en']);
    expect(expiredArchiveHandoffGaps(sitemap, { en: [{}], de: [{}] })).toEqual([]);
    expect(expiredArchiveHandoffGaps(['https://frontaliereticino.ch/cerca/c/'], null)).toEqual([]);
  });

  it('closeBundle throws when the rows are missing while the expired sitemap lists a language', async () => {
    writeExpiredSitemap('/en/section/job/');
    await expect(closeBundle()).rejects.toThrow(/sitemap-jobs-expired lists en but the archive rows .* missing/);
  });

  it('closeBundle throws when the rows are empty for a language the expired sitemap lists', async () => {
    writeExpiredSitemap('/de/section/job/');
    setExpiredArchiveRows({ en: [row('en', 1)], de: [], fr: [] });
    await expect(closeBundle()).rejects.toThrow(/lists de but the archive rows .* empty/);
  });

  it('closeBundle is quiet without producer rows and without a foreign loc in the expired sitemap', async () => {
    writeExpiredSitemap('/cerca-lavoro/job/');
    await expect(closeBundle()).resolves.toBeUndefined();
  });
});

describe('every path the sitemap and the home promise is emitted', () => {
  const CANTON_KEYS = ALL_CANTON_CODES.map((code) => code.toLowerCase());
  const options = { cantonKeys: CANTON_KEYS, nowMs: NOW };
  const FOO = row('en', 1, { path: '/en/jobs/foo/', canton: 'ZH', expiredAt: '2026-11-01T00:00:00Z' });

  it('one EN row and no served page: an index file and a noindex,follow bridge at zh/2026-11', () => {
    const { plan, full } = planExpiredArchiveServed('en', [FOO], new Set(), options);
    const dist = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-unserved-'));
    try {
      const documents = renderExpiredArchivePlan(plan, dist);
      const byPath = new Map(documents.map((d) => [d.path, d]));
      expect(byPath.has('/en/expired-jobs-archive/')).toBe(true);
      expect(byPath.get('/en/expired-jobs-archive/zh/2026-11/')?.robots).toBe('noindex,follow');
      // The main build lists the full plan: every one of its URLs has a file here.
      expect(expiredArchiveSitemapPaths(full).length).toBeGreaterThan(0);
      for (const url of expiredArchiveSitemapPaths(full)) expect(byPath.has(url), url).toBe(true);
      // Nothing is linked to a job that is not served.
      expect(documents.map((d) => d.html).join('\n')).not.toContain('/en/jobs/foo/');
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it('the plugin emits the index and the bridge, and every loc of its sitemap is a file', async () => {
    const root = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-emit-'));
    fs.mkdirSync(np.join(root, 'dist'), { recursive: true });
    setExpiredArchiveRows({ en: [row('en', 1, { canton: 'ZH', expiredAt: daysAgo(10) })], de: [], fr: [] });
    try {
      await (expiredArchiveIndexPlugin(root) as unknown as { closeBundle: () => Promise<void> }).closeBundle();
      const file = (urlPath: string) => np.join(root, 'dist', urlPath, 'index.html');
      expect(fs.existsSync(file('/en/expired-jobs-archive/'))).toBe(true);
      const sitemap = fs.readFileSync(np.join(root, 'dist', 'sitemap-expired-archive-en.xml'), 'utf-8');
      const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((m) => new URL(m[1]).pathname);
      expect(locs.length).toBeGreaterThan(1);
      for (const loc of locs) expect(fs.existsSync(file(loc)), loc).toBe(true);
      // the served-less group page is the bridge, not an indexable page
      const month = expiredArchiveMonthKey(daysAgo(10), 'en');
      expect(fs.readFileSync(file(expiredArchiveGroupPath('en', 'zh', month)), 'utf-8')).toMatch(/<meta name=robots content="?noindex, ?follow/u);
      // no sitemap for a language without rows
      expect(fs.existsSync(np.join(root, 'dist', 'sitemap-expired-archive-de.xml'))).toBe(false);
    } finally {
      setExpiredArchiveRows(null);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the home link of a language with jobs points at an emitted index', () => {
    const { plan } = planExpiredArchiveServed('en', [FOO], new Set(), options);
    const home = /href="([^"]+)"/u.exec(renderHomeExpiredArchiveLink('en'))![1];
    expect(expiredArchiveEmittedPaths(plan)).toContain(home);
  });

  it('an empty plan still emits the index, as a noindex,follow page', () => {
    const plan = planExpiredArchive('de', [], options);
    const dist = fs.mkdtempSync(np.join(os.tmpdir(), 'expired-archive-empty-'));
    try {
      const index = renderExpiredArchivePlan(plan, dist).find((d) => d.path === plan.indexPath);
      expect(index?.robots).toBe('noindex,follow');
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });
});

describe('Search Console compat self-maps exactly what the emitter guarantees', () => {
  const CANTON_KEYS = ALL_CANTON_CODES.map((code) => code.toLowerCase());
  const accepted = (url: string) => resolveSearchConsoleCompatTarget(url)?.canonicalPath === url;

  it('one dated EN row and no undated group: the undated URL is refused', () => {
    const undated = expiredArchiveMonthKey('', 'en');
    expect(undated).not.toMatch(/^\d{4}-\d{2}$/u);
    const p = planExpiredArchive('en', [row('en', 1, { canton: 'ZH', expiredAt: daysAgo(10) })], { cantonKeys: CANTON_KEYS, nowMs: Date.now() });
    expect(p.groups.every((g) => g.month !== undated)).toBe(true);
    const url = expiredArchiveGroupPath('en', 'zh', undated);
    expect(isExpiredArchiveGuaranteedPath(url, new Set([...CANTON_KEYS, 'ch']))).toBe(false);
    expect(accepted(url)).toBe(false);
  });

  it.each(EXPIRED_ARCHIVE_LOCALES)('%s, empty plan: every accepted index or dated group path has an emitted page', (locale) => {
    const nowMs = Date.now();
    const plan = planExpiredArchive(locale, [], { cantonKeys: CANTON_KEYS, nowMs });
    const emitted = new Set(expiredArchiveEmittedPaths(plan));
    // The domain the emitter guarantees is accepted by the compat and is emitted ...
    const domain = expiredArchiveGuaranteedDomain(locale, CANTON_KEYS, nowMs);
    expect(domain.length).toBeGreaterThan(1);
    for (const url of domain) {
      expect(accepted(url), url).toBe(true);
      expect(emitted.has(url), url).toBe(true);
    }
    // ... and nothing outside it is: probe a wider universe of index, page-N, undated and out-of-window paths.
    const months = [...expiredArchiveMonthWindow('2025-01', '2028-12'), expiredArchiveMonthKey('', locale)];
    const universe = [
      expiredArchiveIndexPath(locale),
      ...[...CANTON_KEYS, 'ch', 'xx'].flatMap((canton) => months.flatMap((month) => [1, 2, 7].map((n) => expiredArchiveGroupPath(locale, canton, month, n)))),
    ];
    for (const url of universe) {
      if (accepted(url)) expect(emitted.has(url), `${url} is self-mapped but not emitted`).toBe(true);
    }
  });
});
