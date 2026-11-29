/**
 * Offline section cutoff: the Worker synthesizes the same marked GitHub Pages
 * 404 without contacting the suspended shard origins, then answers 503 instead
 * of 404 for a bounded time. Everything else keeps its previous answer.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, * as offline from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — runtime-neutral dataset helpers have no separate declarations.
import {
  EXPIRED_JOB_EDGE_DATASET_PREFIX,
  EXPIRED_JOB_EDGE_SCHEMA_VERSION,
  EXPIRED_JOB_EDGE_SHARD_COUNT,
  expiredJobEdgeShardId,
} from '../scripts/lib/expired-job-edge-dataset.mjs';
import { isPlannedOfflineSection503, partitionOverThreshold } from '../scripts/cf-5xx-issue-sync.mjs';
import { getLiveWithRetry, isPlannedOfflineResponse } from './e2e/lib/live-request';

const {
  bridgeOfflineSection,
  resetSectionTreeLayoutCacheForTests,
  SECTION_ROUTES,
  CORPUS_SECTION_ROUTES,
} = offline;
const APEX = 'https://frontaliereticino.ch';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const DURING = new Date('2026-11-30T12:00:00Z');
const EXPIRED_PATH = '/en/find-jobs-vaud/expired-engineer/';
const EXPIRED_TEMPLATE = [
  '__FT_EDGE_TITLE__', '__FT_EDGE_SOCIAL_TITLE__', '__FT_EDGE_DESCRIPTION__',
  '__FT_EDGE_SOCIAL_DESCRIPTION__', '__FT_EDGE_CANONICAL_PATH__', '__FT_EDGE_HREFLANG__',
  '__FT_EDGE_JSONLD__', '__FT_EDGE_DATA__', '__FT_EDGE_BODY__', '__FT_EDGE_AD_SNIPPET__',
].join('|');
const EXPIRED_PAGE = {
  title: 'Engineer',
  canonicalPath: EXPIRED_PATH,
  metaDescription: 'This listing has expired.',
  employer: 'Example GmbH',
  expiredMessage: 'This listing has expired.',
  similarHeading: 'Other active positions',
  similarActiveJobs: [],
};
const OFFLINE_MESSAGES = {
  it: 'Questa sezione è temporaneamente non disponibile e tornerà presto.',
  en: 'This section is temporarily unavailable and will be back soon.',
  de: 'Dieser Bereich ist vorübergehend nicht verfügbar und bald wieder da.',
  fr: 'Cette section est temporairement indisponible et sera bientôt de retour.',
};
const SITE_NOT_FOUND = '<html><head><title>Site not found &middot; GitHub Pages</title></head>'
  + "<body><p><strong>There isn't a GitHub Pages site here.</strong></p></body></html>";

const json = (name: string) => JSON.parse(readFileSync(new URL(`../scripts/lib/${name}`, import.meta.url), 'utf8'));
const prefixes: string[] = Object.values(offline.OFFLINE_SECTION_PREFIXES as Record<string, string[]>).flat();

let originResponse: () => Response;
let originCalls: { url: URL; cf: any }[];
let fetchCalls: URL[];
let jobCanonMap: Record<string, unknown> | null;
let expiredEdgeMode: boolean;
let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DURING);
  resetSectionTreeLayoutCacheForTests();
  originResponse = () => new Response(SITE_NOT_FOUND, { status: 404 });
  originCalls = [];
  fetchCalls = [];
  jobCanonMap = null;
  expiredEdgeMode = false;
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    fetchCalls.push(url);
    if (url.hostname.startsWith('origin-')) {
      originCalls.push({ url, cf: init?.cf });
      return originResponse();
    }
    if (expiredEdgeMode && url.hostname === 'cdn.frontaliereticino.ch') {
      const shardId = expiredJobEdgeShardId(EXPIRED_PATH);
      if (url.pathname === `${EXPIRED_JOB_EDGE_DATASET_PREFIX}/en/manifest.json`) {
        return new Response(JSON.stringify({
          version: EXPIRED_JOB_EDGE_SCHEMA_VERSION,
          datasetPrefix: EXPIRED_JOB_EDGE_DATASET_PREFIX,
          locale: 'en',
          generation: 'test-build-1',
          activeSections: ['vaud'],
          shardCount: EXPIRED_JOB_EDGE_SHARD_COUNT,
          shardIds: [shardId],
          coverage: { complete: true },
          template: EXPIRED_TEMPLATE,
          adSnippetHtml: '',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.pathname === `${EXPIRED_JOB_EDGE_DATASET_PREFIX}/en/test-build-1/${shardId}.json`) {
        return new Response(JSON.stringify({
          version: EXPIRED_JOB_EDGE_SCHEMA_VERSION,
          locale: 'en',
          generation: 'test-build-1',
          shardId,
          coverage: { complete: true },
          pages: { [EXPIRED_PATH]: EXPIRED_PAGE },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    if (jobCanonMap && url.hostname === 'cdn.frontaliereticino.ch') {
      if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
      if (url.pathname.includes('/job-canon/')) return Response.json(jobCanonMap);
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
    const route = SECTION_ROUTES.find((candidate: any) => candidate.prefix === prefix) as any;
    const html = await response.text();
    const home = { it: '/', en: '/en/', de: '/de/', fr: '/fr/' }[route.locale as 'it' | 'en' | 'de' | 'fr'];
    const hrefs = [...html.matchAll(/<a href="([^"]+)">/g)].map((match) => match[1]);
    const sectionLinks = hrefs.filter((href) => href !== home);
    const allowed = new Set(
      [...SECTION_ROUTES, ...CORPUS_SECTION_ROUTES]
        .filter((candidate: any) => candidate.locale === route.locale && !prefixes.includes(candidate.prefix))
        .map((candidate: any) => `${candidate.prefix}/`),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('3600');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get(offline.OFFLINE_SECTION_HEADER)).toBe('1');
    expect(response.headers.get('Content-Type')).toMatch(/^text\/html/);
    expect(response.headers.get('Content-Language')).toBe(route.locale);
    expect(html).toContain(`<html lang="${route.locale}">`);
    expect(html).toContain('<title>');
    expect(html).toContain('<h1>');
    expect(html).toContain(OFFLINE_MESSAGES[route.locale as keyof typeof OFFLINE_MESSAGES]);
    expect(hrefs).toContain(home);
    expect(sectionLinks.length).toBeGreaterThanOrEqual(2);
    expect(sectionLinks.length).toBeLessThanOrEqual(4);
    expect(sectionLinks.every((href) => allowed.has(href))).toBe(true);
    expect(sectionLinks.some((href) => prefixes.includes(href.replace(/\/$/, '')))).toBe(false);
    expect(html).not.toMatch(/<script|canonical|noindex|adsbygoogle/i);
    expect(originCalls).toHaveLength(0);
    expect(fetchCalls.some((url) => url.hostname.startsWith('origin-'))).toBe(false);
  });

  it('covers detail pages, the flat .html root and HEAD, and logs its own reason', async () => {
    expect((await get('/cerca-lavoro-vaud/infermiere-ente-losanna/')).status).toBe(503);
    expect((await get('/de/jobs-im-wallis.html')).status).toBe(503);
    const head = await get('/articoli-svizzera/un-articolo/', 'HEAD');
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
    expect(originCalls).toHaveLength(0);
    const reasons = errorLog.mock.calls.map(([entry]: any[]) => entry.reason);
    expect(reasons).toContain('origin-offline-section');
    expect(reasons).not.toContain('router-exception');
  });

  it('does not read the article slug registry during the cutoff', async () => {
    const response = await get('/de/grenzgaenger-artikel/articolo/');
    expect(response.status).toBe(503);
    expect(originCalls).toHaveLength(0);
    expect(fetchCalls.some((url) => url.pathname.endsWith('/slugs.json'))).toBe(false);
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

  it('does not fetch the suspended origin for GET or HEAD, even after the 503 deadline', async () => {
    expect((await get('/de/jobs-im-wallis/')).status).toBe(503);
    expect(originCalls).toHaveLength(0);
    vi.setSystemTime(offline.OFFLINE_SECTIONS_503_UNTIL_MS);
    const response = await get('/de/jobs-im-wallis/');
    expect(response.status).toBe(404);
    expect(response.headers.get(offline.OFFLINE_SECTION_HEADER)).toBeNull();
    const head = await get('/de/jobs-im-wallis/', 'HEAD');
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
    expect(head.headers.get(offline.OFFLINE_SECTION_HEADER)).toBeNull();
    expect(originCalls).toHaveLength(0);
    expect(offline.OFFLINE_SECTION_ORIGIN_CUTOFF).toBe(true);
  });

  it.each([200, 301, 410])('never serves a fake origin response %i during the cutoff', async (status) => {
    originResponse = () => new Response(status === 200 ? 'ok' : null, {
      status, headers: status === 301 ? { Location: '/x/' } : {},
    });
    const response = await get('/fr/trouver-emploi-vaud/');
    expect(response.status).toBe(503);
    expect(originCalls).toHaveLength(0);
  });

  it('keeps an explicit Worker redirect of a bridged prefix', async () => {
    const response = await get('/fr/articles-frontalier/naspi-disoccupazione-frontalieri/');
    expect(response.status).toBe(301);
    expect(originCalls).toHaveLength(0);
  });

  it('keeps the expired-job edge response ahead of the offline 503 bridge', async () => {
    expiredEdgeMode = true;
    const response = await get(EXPIRED_PATH);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Engineer');
    expect(originCalls).toHaveLength(0);
    vi.setSystemTime(offline.OFFLINE_SECTIONS_503_UNTIL_MS);
    const afterDeadline = await get(EXPIRED_PATH);
    expect(afterDeadline.status).toBe(200);
    expect(await afterDeadline.text()).toContain('Engineer');
    expect(originCalls).toHaveLength(0);
  });

  it('treats a suspended section-root probe as missing without fetching SECTION_ORIGIN', async () => {
    jobCanonMap = { 'known-job': { de: '/de/jobs-im-wallis' } };
    const response = await get('/de/jobs-im-wallis/known-job/1150');
    expect(response.status).toBe(503);
    expect(response.headers.get('Location')).toBeNull();
    expect(originCalls).toHaveLength(0);
  });

  it('treats a suspended pruned-company probe as missing without fetching SECTION_ORIGIN', async () => {
    jobCanonMap = {};
    const response = await get('/de/jobs-im-wallis/unternehmen-globex-pruned/');
    expect(response.status).toBe(503);
    expect(response.headers.get('Location')).toBeNull();
    expect(originCalls).toHaveLength(0);
  });

  it('keeps the 404 of every other section, even with the same origin page', async () => {
    for (const route of SECTION_ROUTES.filter((r: any) => !prefixes.includes(r.prefix))) {
      expect((await get(`${route.prefix}/`)).status, route.prefix).toBe(404);
    }
  });

  it('keeps the 404 for other methods', async () => {
    expect((await get('/cerca-lavoro-vaud/', 'POST')).status).toBe(404);
  });

  it('calls a 503 planned with fetched-404 or cutoff-no-fetch evidence, on these paths and in time', () => {
    const now = DURING.getTime();
    const row = (extra: Record<string, unknown> = {}) => ({
      url: `${APEX}/cerca-lavoro-uri/`, status: 503, originResponseStatus: 404, ...extra,
    });
    expect(isPlannedOfflineSection503(row(), now)).toBe(true);
    for (const originResponseStatus of [200, 522, 503, null, undefined]) {
      expect(isPlannedOfflineSection503(row({ originResponseStatus }), now), String(originResponseStatus)).toBe(false);
    }
    expect(isPlannedOfflineSection503(row({ originResponseStatus: 0 }), now)).toBe(true);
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
    for (const hourly of [[hour(200)], [hour(522)], [hour(null)], []]) {
      expect(split(hourly).overThreshold, JSON.stringify(hourly)).toEqual([total]);
    }
    expect(split([hour(404), hour(0)]).plannedOffline).toEqual([total]);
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
