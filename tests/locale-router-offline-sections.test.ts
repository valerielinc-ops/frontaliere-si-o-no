/**
 * Offline section bridge: while GitHub Pages answers «Site not found» for the
 * suspended shard origins, the Worker answers 503 instead of 404, for a bounded
 * time. Everything else keeps its previous answer.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, * as offline from '../infra/cloudflare-worker/locale-router.js';
import { isPlannedOfflineSection503, partitionOverThreshold } from '../scripts/cf-5xx-issue-sync.mjs';
import { getLiveWithRetry, isPlannedOfflineResponse } from './e2e/lib/live-request';

const { bridgeOfflineSection, resetSectionTreeLayoutCacheForTests, SECTION_ROUTES } = offline;
const APEX = 'https://frontaliereticino.ch';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const DURING = new Date('2026-11-30T12:00:00Z');
const SITE_NOT_FOUND = '<html><head><title>Site not found &middot; GitHub Pages</title></head>'
  + "<body><p><strong>There isn't a GitHub Pages site here.</strong></p></body></html>";

const json = (name: string) => JSON.parse(readFileSync(new URL(`../scripts/lib/${name}`, import.meta.url), 'utf8'));
const prefixes: string[] = Object.values(offline.OFFLINE_SECTION_PREFIXES as Record<string, string[]>).flat();

let originResponse: () => Response;
let originCalls: { url: URL; cf: any }[];
let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DURING);
  resetSectionTreeLayoutCacheForTests();
  originResponse = () => new Response(SITE_NOT_FOUND, { status: 404 });
  originCalls = [];
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname.startsWith('origin-')) {
      originCalls.push({ url, cf: init?.cf });
      return originResponse();
    }
    return new Response('absent', { status: 404 });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  errorLog.mockRestore();
});

const get = (path: string, method = 'GET') => worker.fetch(new Request(`${APEX}${path}`, { method }), {}, ctx);

describe('offline section bridge', () => {
  it('lists the 20 prefixes, including every shard still owned by the suspended account', () => {
    const owners = json('section-shard-owners.json');
    const slugs = json('section-shard-slugs.json');
    const expected = Object.keys(owners)
      .filter((section) => owners[section] === 'nanakokyobashi-rgb')
      .flatMap((section) => ['it', 'en', 'de', 'fr']
        .map((locale) => `${locale === 'it' ? '' : `/${locale}`}/${slugs[section][locale]}`));
    // A section moved off the account may stay listed: its origin then answers
    // normally and the bridge never fires. A listed one may not be missing.
    for (const prefix of expected) expect(prefixes).toContain(prefix);
    expect(prefixes).toHaveLength(20);
    for (const prefix of prefixes) {
      expect(SECTION_ROUTES.some((route: any) => route.prefix === prefix), prefix).toBe(true);
    }
  });

  it('ends at 2026-12-06T00:00:00Z, seven days after the outage was found', () => {
    expect(new Date(offline.OFFLINE_SECTIONS_503_UNTIL_MS).toISOString()).toBe('2026-12-06T00:00:00.000Z');
  });

  it.each(prefixes)('answers 503 for %s while the origin site is absent', async (prefix) => {
    const response = await get(`${prefix}/`);
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('3600');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get(offline.OFFLINE_SECTION_HEADER)).toBe('1');
    expect(await response.text()).toBe('Temporarily unavailable');
    expect(originCalls.every((call) => call.cf.cacheTtlByStatus['400-427'] === 60)).toBe(true);
  });

  it('covers detail pages, the flat .html root and HEAD, and logs its own reason', async () => {
    expect((await get('/cerca-lavoro-vaud/infermiere-ente-losanna/')).status).toBe(503);
    expect((await get('/de/jobs-im-wallis.html')).status).toBe(503);
    const head = await get('/articoli-svizzera/un-articolo/', 'HEAD');
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
    const reasons = errorLog.mock.calls.map(([entry]: any[]) => entry.reason);
    expect(reasons).toContain('origin-offline-section');
    expect(reasons).not.toContain('router-exception');
  });

  it('keeps the 404 of a published origin that simply lacks the page', async () => {
    originResponse = () => new Response('<title>Pagina non trovata</title>', { status: 404 });
    expect((await get('/cerca-lavoro-uri/pagina-assente/')).status).toBe(404);
  });

  it('leaves a 404 from another source alone, even while GitHub has no site', () => {
    const url = new URL(`${APEX}/cerca-lavoro-vaud/pagina-assente/`);
    const fromR2 = new Response('NoSuchKey', { status: 404, headers: { 'x-frontaliere-source': 'r2' } });
    expect(bridgeOfflineSection(new Request(url), url, fromR2)).toBe(fromR2);
    expect(originCalls).toHaveLength(0);
  });

  it('turns only the marked response into a 503', () => {
    const url = new URL(`${APEX}/cerca-lavoro-vaud/pagina-assente/`);
    const marked = offline.markGithubOriginAbsent(new Response(null, { status: 404 }));
    expect(bridgeOfflineSection(new Request(url), url, marked).status).toBe(503);
  });

  it('adds no subrequest to a GET and exactly one to a HEAD', async () => {
    await get('/de/jobs-im-wallis/');
    expect(originCalls).toHaveLength(1);
    originCalls = [];
    await get('/de/jobs-im-wallis/', 'HEAD');
    expect(originCalls).toHaveLength(2);
  });

  it('serves the page again as soon as the origin answers 200', async () => {
    originResponse = () => new Response('<html>page</html>', { status: 200 });
    expect((await get('/en/find-jobs-uri/')).status).toBe(200);
  });

  it.each([200, 301, 410])('does not touch an origin %i', async (status) => {
    originResponse = () => new Response(status === 200 ? 'ok' : null, {
      status, headers: status === 301 ? { Location: '/x/' } : {},
    });
    expect((await get('/fr/trouver-emploi-vaud/')).status).toBe(status);
  });

  it('keeps an explicit Worker redirect of a bridged prefix', async () => {
    expect((await get('/fr/articles-frontalier/naspi-disoccupazione-frontalieri/')).status).toBe(301);
  });

  it('keeps the 404 of every other section, even with the same origin page', async () => {
    for (const route of SECTION_ROUTES.filter((r: any) => !prefixes.includes(r.prefix))) {
      expect((await get(`${route.prefix}/`)).status, route.prefix).toBe(404);
    }
  });

  it('keeps the 404 for other methods', async () => {
    expect((await get('/cerca-lavoro-vaud/', 'POST')).status).toBe(404);
  });

  it('expires by itself and restores the previous cache policy', async () => {
    vi.setSystemTime(offline.OFFLINE_SECTIONS_503_UNTIL_MS);
    expect((await get('/cerca-lavoro-vaud/')).status).toBe(404);
    expect(originCalls[0].cf.cacheTtlByStatus['400-427']).toBe(7200);
  });

  it('calls a 503 planned only with the origin 404 as evidence, on these paths and in time', () => {
    const now = DURING.getTime();
    const row = (extra: Record<string, unknown> = {}) => ({
      url: `${APEX}/cerca-lavoro-uri/`, status: 503, originResponseStatus: 404, ...extra,
    });
    expect(isPlannedOfflineSection503(row(), now)).toBe(true);
    for (const originResponseStatus of [200, 0, 522, 503, null, undefined]) {
      expect(isPlannedOfflineSection503(row({ originResponseStatus }), now), String(originResponseStatus)).toBe(false);
    }
    expect(isPlannedOfflineSection503(row({ status: 502 }), now)).toBe(false);
    expect(isPlannedOfflineSection503(row({ url: `${APEX}/cerca-lavoro-ticino/` }), now)).toBe(false);
    expect(isPlannedOfflineSection503(row({ url: 'cdn.frontaliereticino.ch/cerca-lavoro-uri/' }), now)).toBe(false);
    expect(isPlannedOfflineSection503(row(), Date.parse('2026-12-07T00:00:00Z'))).toBe(false);
  });

  it('keeps a 503 total reportable unless every hourly row of the URL proves the origin 404', () => {
    const url = 'frontaliereticino.ch/cerca-lavoro-uri/';
    const total = { url, status: 503, count: 40 };
    const hour = (originResponseStatus: number | null) => ({ url, status: 503, count: 20, originResponseStatus });
    const split = (hourly: unknown[], complete = true) => (
      partitionOverThreshold([total], hourly, complete, DURING.getTime())
    );

    expect(split([hour(404), hour(404)]).plannedOffline).toEqual([total]);
    for (const hourly of [[hour(200)], [hour(0)], [hour(522)], [hour(null)], [hour(404), hour(0)], []]) {
      expect(split(hourly).overThreshold, JSON.stringify(hourly)).toEqual([total]);
    }
    expect(split([hour(404)], false).overThreshold).toEqual([total]);
  });

  it('is recognised by the live smoke from the real Worker answer', async () => {
    const response = await get('/articoli-frontaliere/un-articolo/');
    expect(isPlannedOfflineResponse({
      status: () => response.status,
      headers: () => Object.fromEntries(response.headers),
    })).toBe(true);
  });

  it('is not retried by the live smoke', async () => {
    const planned = vi.fn(async () => ({
      status: () => 503,
      headers: (): Record<string, string> => ({ [offline.OFFLINE_SECTION_HEADER]: '1' }),
    }));
    await getLiveWithRetry(planned, `${APEX}/articoli-frontaliere/x/`, {}, { delayMs: 0 });
    expect(planned).toHaveBeenCalledTimes(1);
  });
});
