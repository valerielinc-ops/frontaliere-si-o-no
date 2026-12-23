// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  changedSince,
  classifyUndeclared,
  parseRobotsSitemaps,
  parseSitemapIndex,
  planSubmissions,
  readPublishedSitemaps,
  registrationProblems,
  submitPlan,
} from '../scripts/lib/gsc-sitemap-sync.mjs';

const BASE = 'https://frontaliereticino.ch';
const DAY = 86_400_000;
const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const day = (daysAgo: number) => iso(daysAgo).slice(0, 10);
const index = (entries: Array<[string, string?]>) =>
  `<?xml version="1.0"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries
    .map(([file, lastmod]) => `<sitemap><loc>${BASE}/${file}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</sitemap>`)
    .join('\n')}\n</sitemapindex>\n`;
const URLSET = '<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>';

/** The live site as the script reads it: robots.txt declares, the indexes expand. */
function site(overrides: Record<string, string | number> = {}) {
  const files: Record<string, string | number> = {
    '/robots.txt': `User-agent: *\n# Sitemap: ${BASE}/sitemap-commented.xml\nSitemap: ${BASE}/sitemap.xml\nSitemap: ${BASE}/sitemap-news.xml\nSitemap: ${BASE}/sitemap-cantons.xml\nSitemap: ${BASE}/sitemap-standalone.xml\n`,
    '/sitemap.xml': index([['sitemap-pages.xml', day(1)], ['sitemap-news.xml'], ['sitemap-new-jobs.xml', day(0)]]),
    '/sitemap-cantons.xml': index([['sitemap-articles-canton-ti.xml', iso(1)]]),
    '/sitemap-news.xml': URLSET,
    '/sitemap-standalone.xml': URLSET,
    ...overrides,
  };
  return vi.fn(async (url: string) => {
    const body = files[new URL(url).pathname];
    return typeof body === 'string' ? new Response(body) : new Response(null, { status: body ?? 404 });
  });
}

describe('published sitemaps', () => {
  it('come from robots.txt and from every index it declares, corpus index included', async () => {
    const fetchImpl = site();
    const { published, failures } = await readPublishedSitemaps({ fetchImpl });
    expect(failures).toEqual([]);
    expect([...published.keys()].map((loc) => loc.slice(BASE.length)).sort()).toEqual([
      '/sitemap-articles-canton-ti.xml', '/sitemap-cantons.xml', '/sitemap-new-jobs.xml', '/sitemap-news.xml',
      '/sitemap-pages.xml', '/sitemap-standalone.xml', '/sitemap.xml',
    ]);
    // The site answers 403 to a request without a descriptive user agent.
    for (const [, init] of fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>) {
      expect((init.headers as Record<string, string>)['User-Agent']).toMatch(/^FrontaliereTicino-/);
    }
  });

  it('a truncated or missing index is a failure, never a shorter list', async () => {
    const truncated = index([['sitemap-pages.xml'], ['sitemap-news.xml']]).slice(0, -20);
    expect(parseSitemapIndex(truncated)).toBeNull();
    const { failures } = await readPublishedSitemaps({ fetchImpl: site({ '/sitemap.xml': truncated, '/sitemap-cantons.xml': 404 }) });
    expect(failures.map(({ loc }) => loc)).toEqual([`${BASE}/sitemap.xml`, `${BASE}/sitemap-cantons.xml`]);
  });

  it('ignores other hosts in robots.txt', () => {
    expect(parseRobotsSitemaps(`Sitemap: https://example.com/sitemap.xml\nsitemap: ${BASE}/sitemap.xml`)).toEqual([`${BASE}/sitemap.xml`]);
  });
});

describe('what is sent', () => {
  const info = (lastmod: string | null, publishedAt: string | null = null) => ({ lastmod, publishedAt, isIndex: false });
  const row = (path: string, lastSubmitted: string, lastDownloaded = lastSubmitted) => ({ path: `${BASE}/${path}`, lastSubmitted, lastDownloaded, errors: '0' });

  it('missing first, then changed; an up-to-date sitemap is left alone', () => {
    const published = new Map([
      [`${BASE}/same.xml`, info(day(5))],
      [`${BASE}/changed.xml`, info(iso(1))],
      [`${BASE}/new.xml`, info(null)],
      [`${BASE}/undated.xml`, info(null)],
    ]);
    const plan = planSubmissions(published, [row('same.xml', iso(2)), row('changed.xml', iso(2)), row('undated.xml', iso(2))], NOW);
    expect(plan).toEqual([{ loc: `${BASE}/new.xml`, reason: 'missing' }, { loc: `${BASE}/changed.xml`, reason: 'changed' }]);
  });

  it('a second pass right after the first sends nothing', () => {
    const published = new Map([[`${BASE}/a.xml`, info(day(0), iso(0.01))], [`${BASE}/b.xml`, info(iso(0.02))]]);
    const sentNow = [...published.keys()].map((loc) => row(loc.slice(BASE.length + 1), new Date(NOW).toISOString()));
    expect(planSubmissions(published, sentNow, NOW)).toEqual([]);
  });

  it('a day equal to the submission day is settled by the publish time of the index', () => {
    const noon = `${day(1)}T12:00:00.000Z`;
    expect(changedSince({ lastmod: day(1), publishedAt: `${day(1)}T15:00:00.000Z` }, noon)).toBe(true);
    expect(changedSince({ lastmod: day(1), publishedAt: `${day(1)}T09:00:00.000Z` }, noon)).toBe(false);
  });

  it('asks again for a sitemap Google stopped reading, at most once per window', () => {
    const published = new Map([[`${BASE}/old.xml`, info(null)]]);
    expect(planSubmissions(published, [row('old.xml', iso(40), iso(20))], NOW)).toEqual([{ loc: `${BASE}/old.xml`, reason: 'stale-read' }]);
    expect(planSubmissions(published, [row('old.xml', iso(1), iso(20))], NOW)).toEqual([]);
  });

  it('stops on a denied request and after five failures in a row, and counts the rest as deferred', async () => {
    const plan = Array.from({ length: 9 }, (_, i) => ({ loc: `${BASE}/${i}.xml`, reason: 'missing' }));
    const denied = await submitPlan(plan, async () => { throw Object.assign(new Error('HTTP 403'), { status: 403 }); }, { intervalMs: 0 });
    expect(denied).toMatchObject({ stopped: 'access-denied', deferred: 8 });
    const outage = await submitPlan(plan, async () => { throw new Error('HTTP 503'); }, { intervalMs: 0 });
    expect(outage).toMatchObject({ stopped: 'consecutive-failures', deferred: 4 });
    const capped = await submitPlan(plan, async () => {}, { intervalMs: 0, max: 6 });
    expect(capped).toMatchObject({ stopped: null, deferred: 3 });
  });
});

describe('what is reported', () => {
  const entry = (path: string, submitted: string, downloaded?: string, errors = '0') => ({ path: `${BASE}/${path}`, lastSubmitted: submitted, lastDownloaded: downloaded, errors });

  it('absent, in error and never read', () => {
    const published = new Map(['a.xml', 'b.xml', 'c.xml', 'd.xml'].map((file) => [`${BASE}/${file}`, { lastmod: null }]));
    const kinds = registrationProblems(published, [entry('b.xml', iso(1), iso(1), '2'), entry('c.xml', iso(5)), entry('d.xml', iso(1))], NOW)
      .map(({ loc, kind }) => [loc.slice(BASE.length), kind]);
    expect(kinds).toEqual([['/a.xml', 'missing'], ['/b.xml', 'errors'], ['/c.xml', 'never-read']]);
  });

  it('removes a row only with a 404 now and a month without any contact', () => {
    const month = entry('x.xml', iso(60), iso(45));
    expect(classifyUndeclared(month, 404, NOW)).toMatchObject({ gone: true, removable: true });
    expect(classifyUndeclared(entry('x.xml', iso(60), iso(5)), 404, NOW)).toMatchObject({ gone: true, removable: false });
    expect(classifyUndeclared(month, 200, NOW)).toMatchObject({ gone: false, removable: false });
    expect(classifyUndeclared(month, null as unknown as number, NOW)).toMatchObject({ gone: false, removable: false });
    expect(classifyUndeclared(entry('sitemap-jobs-expired-005.xml', iso(1), iso(1)), 404, NOW)).toMatchObject({ expected: true, removable: false });
  });
});

describe('wiring', () => {
  const workflow = parse(readFileSync(resolve('.github/workflows/monitor-gsc-seo.yml'), 'utf8'));

  it('runs after every publish and on the schedule, independent of the other jobs', () => {
    const job = workflow.jobs.sitemaps;
    expect(job.needs).toBeUndefined();
    expect(job.if).toBeUndefined();
    expect(workflow.on.schedule).toHaveLength(1);
    expect(JSON.stringify(job.steps)).toContain('node scripts/sync-gsc-sitemaps.mjs');
  });

  it('is the only place that keeps a list: the post-deploy script sends no sitemap', () => {
    expect(readFileSync(resolve('scripts/submit-google-indexing.js'), 'utf8')).not.toMatch(/\/sitemaps\/|submitNewJobsSitemap/);
  });
});
