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
import { useShardMirrorOff } from './helpers/shardMirrorOff';

useShardMirrorOff();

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
// The renderer rejects a shell without the noindex robots meta
// (scripts/lib/expired-job-edge-dataset.mjs, final check of renderExpiredJobEdgeHtml).
const EXPIRED_TEMPLATE = '<meta name="robots" content="noindex, follow">' + [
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
  offline.setRestoredPagesSectionsForTests([]);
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
  offline.setRestoredPagesSectionsForTests();
  offline.setOfflineSectionOriginCutoffForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  errorLog.mockRestore();
});

const get = (path: string, method = 'GET') => worker.fetch(new Request(`${APEX}${path}`, { method }), {}, ctx);

describe('offline section origin cutoff (production default)', () => {
  it('is on by default, with a single production value', () => {
    expect(offline.OFFLINE_SECTION_ORIGIN_CUTOFF).toBe(true);
    expect(offline.isOfflineSectionOriginCutoffActive()).toBe(true);
    offline.setOfflineSectionOriginCutoffForTests(false);
    expect(offline.isOfflineSectionOriginCutoffActive()).toBe(false);
    offline.setOfflineSectionOriginCutoffForTests();
    expect(offline.isOfflineSectionOriginCutoffActive()).toBe(true);
  });

  it('lists the 20 prefixes, including every shard still owned by the suspended account', () => {
    const owners = { ...json('section-shard-owners.json'), ...json('section-shard-site-owners.json') };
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

  it.each([
    '/cerca-lavoro-uri/aziende-che-assumono/',
    '/en/find-jobs-uri/snapshot/',
  ])('answers %s with 503, then 404 after the deadline, with no origin fetch', async (path) => {
    // Measured on production before this change: these two paths already answer 503.
    const during = await get(path);
    expect(during.status).toBe(503);
    expect(during.headers.get(offline.OFFLINE_SECTION_HEADER)).toBe('1');
    vi.setSystemTime(offline.OFFLINE_SECTIONS_503_UNTIL_MS);
    const after = await get(path);
    expect(after.status).toBe(404);
    expect(after.headers.get(offline.OFFLINE_SECTION_HEADER)).toBeNull();
    expect(originCalls).toHaveLength(0);
    expect(fetchCalls.some((url) => url.hostname.startsWith('origin-'))).toBe(false);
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

  it.each(['it', 'en', 'de', 'fr'] as const)('renders a mobile-readable, self-contained %s page', async (locale) => {
    const route = SECTION_ROUTES.find((candidate: any) => candidate.locale === locale && prefixes.includes(candidate.prefix)) as any;
    const html = await (await get(`${route.prefix}/`)).text();
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toMatch(/<style>[^<]*font[^<]*<\/style>/);
    expect(html).not.toMatch(/<script|<img|<link|<iframe|canonical|noindex|https?:\/\//i);
    const labels = [...html.matchAll(/<li><a href="[^"]+">([^<]+)<\/a><\/li>/g)].map((match) => match[1]);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    for (const label of labels) expect(label[0], label).toBe(label[0].toLocaleUpperCase());
  });

  it('names the sections with correct capitals in every language', async () => {
    const expected: Record<string, string[]> = {
      it: ['Ticino', 'Svizzera', 'Zurigo', 'Argovia'],
      en: ['Ticino', 'Switzerland', 'Zurich', 'Aargau'],
      de: ['Tessin', 'Schweiz', 'Zürich', 'Aargau'],
      fr: ['Tessin', 'Suisse', 'Zurich', 'Argovie'],
    };
    for (const [locale, names] of Object.entries(expected)) {
      const route = SECTION_ROUTES.find((candidate: any) => candidate.locale === locale && prefixes.includes(candidate.prefix)) as any;
      const html = await (await get(`${route.prefix}/`)).text();
      const labels = [...html.matchAll(/<li><a href="[^"]+">([^<]+)<\/a><\/li>/g)].map((match) => match[1]);
      expect(labels, locale).toEqual(names);
    }
  });

  describe('article slug registry', () => {
    const REGISTRY_HOST = 'consolatoliechtenstein-art.github.io';
    const COMMIT = 'e351f2d7f1a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4';
    const canton = CORPUS_SECTION_ROUTES.find((route: any) => route.section === 'canton-ti' && route.locale === 'it') as any;
    const cases: [string, string][] = [
      ['a national article section (shard origin)', '/articoli-frontaliere/articolo-assente/'],
      ['a canton article section served from R2', `${canton.prefix}/articolo-assente/`],
    ];

    async function run(path: string, cutoff: boolean) {
      offline.setOfflineSectionOriginCutoffForTests(cutoff);
      offline.__resetCorpusRegistryForTests();
      const calls: URL[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: Request | string) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        calls.push(url);
        if (url.hostname === 'cdn.frontaliereticino.ch') {
          if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
          if (url.pathname === '/edge/sections/registry.json') {
            return Response.json({ schema: 1, commit: COMMIT, sections: { 'canton-ti': { status: 'live' } } });
          }
          return new Response('missing', { status: 404 });
        }
        if (url.hostname.startsWith('origin-')) return new Response(SITE_NOT_FOUND, { status: 404 });
        return new Response('absent', { status: 404 });
      }));
      const response = await get(path);
      return { status: response.status, body: await response.text(), calls };
    }

    it.each(cases)('is not read with the cutoff on, for %s', async (_name, path) => {
      const { calls } = await run(path, true);
      expect(calls.some((url) => url.hostname === REGISTRY_HOST)).toBe(false);
      expect(calls.some((url) => url.pathname.endsWith('/slugs.json'))).toBe(false);
    });

    it.each(cases)('keeps the answer of a 404 registry, for %s', async (_name, path) => {
      // Cutoff off: the registry is read, answers 404 and yields no redirect.
      const before = await run(path, false);
      expect(before.calls.some((url) => url.hostname === REGISTRY_HOST)).toBe(true);
      expect(before.status).not.toBe(301);
      const after = await run(path, true);
      expect(after.calls.some((url) => url.hostname === REGISTRY_HOST)).toBe(false);
      expect(after.status).toBe(path.startsWith('/articoli-frontaliere') ? 503 : before.status);
      expect(after.status).not.toBe(301);
      if (!path.startsWith('/articoli-frontaliere')) expect(after.body).toBe(before.body);
    });
  });

  it('never reads the slug registry for any other path with the cutoff on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: Request | string) => {
      calls.push(typeof input === 'string' ? input : input.url);
      return new Response('absent', { status: 404 });
    }));
    for (const path of ['/cerca-lavoro-ticino/x/', '/en/find-jobs-vaud/x/', '/articoli-ticino/x/', '/']) await get(path);
    expect(calls.some((url) => new URL(url).pathname.endsWith('/slugs.json'))).toBe(false);
  });

  it('does not count a no-subrequest 503 as planned once the cutoff is off or the deadline passed', () => {
    const row = { url: `${APEX}/cerca-lavoro-uri/`, status: 503, originResponseStatus: 0 };
    expect(isPlannedOfflineSection503(row, DURING.getTime())).toBe(true);
    expect(isPlannedOfflineSection503({ ...row, url: `${APEX}/cerca-lavoro-ticino/` }, DURING.getTime())).toBe(false);
    expect(isPlannedOfflineSection503(row, offline.OFFLINE_SECTIONS_503_UNTIL_MS)).toBe(false);
    offline.setOfflineSectionOriginCutoffForTests(false);
    expect(isPlannedOfflineSection503(row, DURING.getTime())).toBe(false);
    expect(isPlannedOfflineSection503({ ...row, originResponseStatus: 404 }, DURING.getTime())).toBe(true);
  });

  it('partitions a no-subrequest 503 total as planned only while the cutoff is on', () => {
    const url = 'frontaliereticino.ch/cerca-lavoro-uri/';
    const total = { url, status: 503, count: 40 };
    const hourly = [{ url, status: 503, count: 40, originResponseStatus: 0 }];
    expect(partitionOverThreshold([total], hourly, true, DURING.getTime()).plannedOffline).toEqual([total]);
    offline.setOfflineSectionOriginCutoffForTests(false);
    expect(partitionOverThreshold([total], hourly, true, DURING.getTime()).overThreshold).toEqual([total]);
  });
});

describe('offline section bridge with the origin cutoff off (previous behaviour)', () => {
  beforeEach(() => offline.setOfflineSectionOriginCutoffForTests(false));
  afterEach(() => offline.setOfflineSectionOriginCutoffForTests());

  it('lists the 20 prefixes, including every shard still owned by the suspended account', () => {
    const owners = { ...json('section-shard-owners.json'), ...json('section-shard-site-owners.json') };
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
