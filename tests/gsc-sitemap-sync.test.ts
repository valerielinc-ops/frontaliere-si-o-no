// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createGithubIssue, resolveGithubIssue } from '../scripts/lib/github-issue-creator.mjs';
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
import { main } from '../scripts/sync-gsc-sitemaps.mjs';

vi.mock('../scripts/lib/github-issue-creator.mjs', () => ({ createGithubIssue: vi.fn(), resolveGithubIssue: vi.fn() }));
vi.mock('../scripts/lib/google-service-account-token.mjs', () => ({ getServiceAccountAccessToken: async () => 'token' }));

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

/** In place of a status: the request gets no answer. */
const SILENT = -1;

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
    if (body === SILENT) throw new Error('fetch failed');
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

  it('dates a sitemap declared only in robots.txt with the last publish of the indexes', async () => {
    const live = site();
    const fetchImpl = vi.fn(async (url: string) => {
      const response = await live(url);
      return url.endsWith('/sitemap.xml') ? new Response(await response.text(), { headers: { 'last-modified': 'Tue, 22 Dec 2026 10:00:00 GMT' } }) : response;
    });
    const { published } = await readPublishedSitemaps({ fetchImpl });
    const info = published.get(`${BASE}/sitemap-standalone.xml`);
    expect(info).toEqual({ lastmod: null, publishedAt: '2026-12-22T10:00:00.000Z', isIndex: false });
    expect(changedSince(info, '2026-12-22T09:00:00Z')).toBe(true);
    expect(changedSince(info, '2026-12-22T11:00:00Z')).toBe(false);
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

  it('a sitemap without lastmod follows the publish time of its index', async () => {
    // News and blog sitemaps carry no date: sent before the last publish, they are due.
    const robots = `Sitemap: ${BASE}/sitemap.xml`;
    const fetchImpl = vi.fn(async (url: string) => (url.endsWith('/robots.txt') ? new Response(robots)
      : new Response(index([['sitemap-news.xml'], ['sitemap-pages.xml', day(9)]]), { headers: { 'last-modified': new Date(NOW - DAY).toUTCString() } })));
    const { published } = await readPublishedSitemaps({ fetchImpl });
    const sent = (daysAgo: number) => ['sitemap.xml', 'sitemap-news.xml', 'sitemap-pages.xml'].map((file) => row(file, iso(daysAgo)));
    expect(planSubmissions(published, sent(2), NOW).map(({ loc, reason }) => [loc.slice(BASE.length), reason]))
      .toEqual([['/sitemap-news.xml', 'changed'], ['/sitemap.xml', 'changed']]);
    expect(planSubmissions(published, sent(0.5), NOW)).toEqual([]);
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
    const late = await submitPlan(plan, async () => {}, { intervalMs: 0, deadline: Date.now() - 1 });
    expect(late).toMatchObject({ stopped: 'out-of-time', submitted: [], deferred: 9 });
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

describe('the command', () => {
  const API = 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Afrontaliereticino.ch/sitemaps';
  const folder = mkdtempSync(join(tmpdir(), 'gsc-sitemap-sync-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  beforeEach(() => {
    writeFileSync(join(folder, 'account.json'), '{}');
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', join(folder, 'account.json'));
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('GITHUB_STEP_SUMMARY', join(folder, 'summary.md'));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const LIVE = ['sitemap.xml', 'sitemap-pages.xml', 'sitemap-news.xml', 'sitemap-new-jobs.xml', 'sitemap-cantons.xml', 'sitemap-articles-canton-ti.xml', 'sitemap-standalone.xml'];
  const registeredAt = (submitted: string, files = LIVE) => files.map((file) => ({ path: `${BASE}/${file}`, lastSubmitted: submitted, lastDownloaded: submitted, errors: '0' }));

  /** Search Console with a memory, in front of the live site: what it lists is what it accepted. */
  async function run({ listed, live = {}, answer = () => 204, readMs = 0, robots = () => 200 }: {
    listed: ReturnType<typeof registeredAt>; live?: Record<string, string | number>; answer?: (method: string, file: string) => number; readMs?: number; robots?: () => number;
  }) {
    const rows = new Map(listed.map((row) => [row.path, row]));
    const writes: string[] = [];
    const pages = site({ '/sitemap-pages.xml': URLSET, '/sitemap-new-jobs.xml': URLSET, '/sitemap-articles-canton-ti.xml': URLSET, ...live });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (!url.startsWith(API)) {
        if (readMs) await new Promise((done) => setTimeout(done, readMs));
        if (url.endsWith('/robots.txt') && robots() === SILENT) throw new Error('fetch failed');
        return pages(url);
      }
      const method = init.method ?? 'GET';
      const loc = decodeURIComponent(url.slice(API.length + 1));
      const status = answer(method, loc.slice(BASE.length + 1));
      if (method === 'GET') return new Response(status < 300 ? JSON.stringify({ sitemap: [...rows.values()] }) : null, { status: status < 300 ? 200 : status });
      writes.push(`${method} ${loc.slice(BASE.length)}`);
      if (status < 300 && method === 'PUT') rows.set(loc, registeredAt(new Date(NOW).toISOString(), [loc.slice(BASE.length + 1)])[0]);
      if (status < 300 && method === 'DELETE') rows.delete(loc);
      return new Response(null, { status });
    }));
    const outcome = main({ dryRun: false }).then(() => null, (error: Error) => error);
    await vi.runAllTimersAsync();
    return { error: await outcome, writes };
  }
  const issue = () => vi.mocked(createGithubIssue).mock.calls.map(([{ description }]) => String(description)).join('\n');

  it('sends what is missing, then closes the issue', async () => {
    const { error, writes } = await run({ listed: registeredAt(iso(0), LIVE.slice(0, -1)) });
    expect(error).toBeNull();
    expect(writes).toEqual(['PUT /sitemap-standalone.xml']);
    expect(createGithubIssue).not.toHaveBeenCalled();
    expect(resolveGithubIssue).toHaveBeenCalledOnce();
  });

  it('a failed submission opens the issue and fails the job, even when Google already lists the sitemap', async () => {
    const { error, writes } = await run({ listed: registeredAt(iso(3)), answer: (method) => (method === 'PUT' ? 503 : 200) });
    expect(error?.message).toMatch(/not completed \(submit-failed/);
    expect(new Set(writes).size).toBeGreaterThan(1);
    expect(resolveGithubIssue).not.toHaveBeenCalled();
    expect(issue()).toMatch(/\*\*submit-failed\*\* `\/sitemap-pages\.xml`: .*HTTP 503/u);
  });

  it('five failures in a row stop the run, removals included, and the issue says so', async () => {
    const gone = registeredAt(iso(45), ['sitemap-old.xml']);
    const { error, writes } = await run({ listed: gone, answer: (method) => (method === 'PUT' ? 503 : 200) });
    expect(error?.message).toContain('stopped');
    expect(writes.some((write) => write.startsWith('DELETE'))).toBe(false);
    expect(new Set(writes).size).toBe(5);
    expect(resolveGithubIssue).not.toHaveBeenCalled();
    expect(issue()).toMatch(/\*\*stopped\*\* .*consecutive-failures.*2 sitemap rimandate/u);
  });

  it('a denied submission or list fails the job', async () => {
    const denied = await run({ listed: [], answer: (method) => (method === 'PUT' ? 403 : 200) });
    expect(denied.error?.message).toBe('Search Console denies sitemaps.submit');
    expect(new Set(denied.writes).size).toBe(1);
    expect((await run({ listed: [], answer: () => 403 })).error?.message).toBe('sitemaps.list HTTP 403');
    expect(resolveGithubIssue).not.toHaveBeenCalled();
  });

  it('an index that does not answer fails the job: the list is incomplete', async () => {
    const { error } = await run({ listed: registeredAt(iso(0)), live: { '/sitemap-cantons.xml': 500 } });
    expect(error?.message).toContain('(unreadable): /sitemap-cantons.xml');
    expect(issue()).toContain('**unreadable** `/sitemap-cantons.xml`: HTTP 500');
  });

  it('a due sitemap that does not answer, or answers with a page, is not sent and fails the job', async () => {
    const { error, writes } = await run({
      listed: registeredAt(iso(0), LIVE.slice(0, 3)),
      live: { '/sitemap-new-jobs.xml': 500, '/sitemap-articles-canton-ti.xml': '<!doctype html><html><body></body></html>' },
    });
    expect(error?.message).toContain('(unreachable): /sitemap-');
    expect(writes.sort()).toEqual(['PUT /sitemap-cantons.xml', 'PUT /sitemap-standalone.xml']);
    expect(issue()).toContain('**unreachable** `/sitemap-new-jobs.xml`: HTTP 500');
    expect(issue()).toContain('**unreachable** `/sitemap-articles-canton-ti.xml`: not a sitemap');
  });

  it('the same for one Google already lists: it stays registered and due', async () => {
    const { error, writes } = await run({ listed: registeredAt(iso(3)), live: { '/sitemap-pages.xml': 500 } });
    expect(error?.message).toContain('(unreachable): /sitemap-pages.xml');
    expect(writes).not.toContain('PUT /sitemap-pages.xml');
    expect(writes).not.toContain('DELETE /sitemap-pages.xml');
    expect(writes).toContain('PUT /sitemap-new-jobs.xml');
  });

  const THREE = ['/sitemap-articles-canton-ti.xml', '/sitemap-new-jobs.xml', '/sitemap-pages.xml'];
  const three = (state: number) => Object.fromEntries(THREE.map((file) => [file, state]));

  it.each([['an HTTP error', 500], ['silence', SILENT]])('three broken files in a row (%s) never hold back the ones after them', async (_, state) => {
    const { error, writes } = await run({
      listed: registeredAt(iso(0), ['sitemap.xml', 'sitemap-cantons.xml', 'sitemap-news.xml']),
      live: three(state),
    });
    expect(error?.message).toContain('3 request(s) not completed (unreachable)');
    expect(writes).toEqual(['PUT /sitemap-standalone.xml']);
  });

  it('a silent site stops the run: nothing sent, nothing removed, and the issue says how many are left', async () => {
    let asked = 0;
    const { error, writes } = await run({
      listed: [...registeredAt(iso(0), ['sitemap.xml', 'sitemap-cantons.xml', 'sitemap-news.xml']), ...registeredAt(iso(45), ['sitemap-old.xml'])],
      live: three(SILENT),
      // robots.txt answers when the list is read and not after the third silence.
      robots: () => (asked++ === 0 ? 200 : SILENT),
    });
    expect(error?.message).toContain('unreachable, stopped');
    expect(writes).toEqual([]);
    expect(issue()).toContain('**stopped** `/sitemap.xml`: il sito non risponde: 1 sitemap rimandate al prossimo giro');
  });

  it('on a slow site the last ones are sent unchecked, up to the time of the job', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    // The readings of robots.txt and of the indexes count too.
    const slow = await run({ listed: [], readMs: 60_000 });
    expect(slow.error).toBeNull();
    expect(slow.writes).toHaveLength(7);
    const slowest = await run({ listed: [], readMs: 300_000 });
    expect(slowest.error?.message).toContain('stopped');
    expect(slowest.writes).toEqual([]);
    expect(issue()).toContain('out-of-time');
  });

  it('out of time it removes nothing and says how many are left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { error, writes } = await run({ listed: [...registeredAt(iso(0)), ...registeredAt(iso(45), ['sitemap-old.xml'])], readMs: 300_000 });
    expect(error).toBeNull();
    expect(writes).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toContain('out of time: 1 undeclared sitemap(s) left to the next run');
    warn.mockRestore();
  });

  it('takes off the list a sitemap gone for a month; a failed removal opens the issue', async () => {
    const listed = [...registeredAt(iso(0)), ...registeredAt(iso(45), ['sitemap-old.xml'])];
    const removed = await run({ listed });
    expect(removed.writes).toEqual(['DELETE /sitemap-old.xml']);
    expect(resolveGithubIssue).toHaveBeenCalledOnce();
    vi.clearAllMocks();
    const refused = await run({ listed, answer: (method) => (method === 'DELETE' ? 500 : 200) });
    expect(refused.error?.message).toContain('(delete-failed): /sitemap-old.xml');
    expect(resolveGithubIssue).not.toHaveBeenCalled();
    expect(issue()).toContain('**delete-failed** `/sitemap-old.xml`');
  });

  it('exits 1 without credentials', () => {
    const { status, stderr } = spawnSync(process.execPath, [resolve('scripts/sync-gsc-sitemaps.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH },
    });
    expect(status).toBe(1);
    expect(stderr).toContain('GOOGLE_APPLICATION_CREDENTIALS not set');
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
    expect(job.permissions).toEqual({ contents: 'read', issues: 'write' });
  });

  it('is the only place that keeps a list: the post-deploy script sends no sitemap', () => {
    expect(readFileSync(resolve('scripts/submit-google-indexing.js'), 'utf8')).not.toMatch(/\/sitemaps\/|submitNewJobsSitemap/);
  });
});
