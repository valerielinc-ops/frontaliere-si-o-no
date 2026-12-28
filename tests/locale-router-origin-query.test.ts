/**
 * Query parameters that only the browser reads never reach the static origin:
 * the edge cache keys on the query, so every email link used to be a MISS of
 * its own (measured 2026-12: 73% MISS or EXPIRED on /cerca-lavoro-svizzera/
 * against 35% on /cerca-lavoro-ticino/). The visitor's URL keeps every
 * parameter, redirects included, and unknown keys still read the origin: the
 * freshness probes (`?v=`, `?dwcheck=`) depend on it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker, { documentOriginUrl, resetSectionTreeLayoutCacheForTests } from '../infra/cloudflare-worker/locale-router.js';
import { appendJobRankingParams } from '../functions/src/lib/jobEmailRankingLinks.js';
import { makeAuthenticatedUrl } from '../functions/src/lib/newsletterUrls.js';
import { buildRecommendedHref, pickNewsletterRecommendation } from '../functions/src/lib/recommendedBlock.js';

const APEX = 'https://frontaliereticino.ch';
const RECIPIENT = 'persona.finta@example.com';

/** The link as a job alert or a newsletter sends it, built by the senders' own code. */
function emailLink(path: string, surface: 'job_alert' | 'newsletter') {
  const ranked = appendJobRankingParams(`${APEX}${path}`, {
    jobId: 'job-1',
    surface,
    surfaceId: 'surface-1',
    deliveryId: 'delivery-1',
    position: 2,
    variant: 'control',
    alertId: 'alert-1',
    newsletterId: 'newsletter-1',
    rankingScore: 1.5,
    relevanceScore: 0.5,
    ctrShrink: 0.1,
    randomBoost: 0.2,
  });
  return makeAuthenticatedUrl(ranked, RECIPIENT, {
    autologinCode: 'abc123',
    utmSource: surface,
    utmMedium: 'email',
    utmCampaign: 'alert_1',
  });
}

let cacheStore: Map<string, Response>;
let fetched: URL[];
let origin: (url: URL) => Response;

/** The requests for the page itself, without the Worker's lookups on the CDN. */
const pageRequests = () => fetched.filter((url) => url.hostname !== 'cdn.frontaliereticino.ch').map((url) => url.href);

async function get(url: string) {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) };
  const response = await worker.fetch(new Request(url, { redirect: 'manual' }), {}, ctx);
  await Promise.all(pending);
  return response;
}

beforeEach(() => {
  resetSectionTreeLayoutCacheForTests();
  cacheStore = new Map();
  fetched = [];
  origin = () => new Response('<html>page</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  vi.stubGlobal('caches', {
    default: {
      match: async (req: Request) => cacheStore.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => {
        cacheStore.set(req.url, res.clone());
      },
    },
  });
  vi.stubGlobal('fetch', async (input: Request | string | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    fetched.push(url);
    if (url.hostname !== 'cdn.frontaliereticino.ch') return origin(url);
    if (url.pathname === '/edge/section-tree-layout.json') return Response.json({ version: 1, sections: {} });
    return new Response('absent', { status: 404 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('locale-router — query sent to the static origin', () => {
  it.each([
    ['/cerca-lavoro-svizzera/', 'job_alert', 'origin-svizzera-it.frontaliereticino.ch'],
    ['/cerca-lavoro-ticino/', 'newsletter', 'origin-ticino-it.frontaliereticino.ch'],
    ['/en/find-jobs-switzerland/', 'job_alert', 'origin-svizzera-en.frontaliereticino.ch'],
    ['/en/calculate-salary/', 'newsletter', 'origin-en.frontaliereticino.ch'],
  ] as const)('asks %s without the fields of a %s link', async (path, surface, host) => {
    const link = emailLink(path, surface);
    expect(new URL(link).searchParams.size).toBeGreaterThan(12);

    const response = await get(link);

    expect(response.status).toBe(200);
    expect(pageRequests()).toEqual([`https://${host}${path}`]);
  });

  it('keeps an older job alert without a trailing slash working', async () => {
    const campaign = 'jobalert';
    const rec = pickNewsletterRecommendation({ locale: 'it', interest: 'jobs', campaign });
    const link = makeAuthenticatedUrl(
      buildRecommendedHref(rec!, { acquisitionSource: 'job-board', campaign }),
      RECIPIENT,
      { autologinCode: 'abc123' },
    );
    expect([...new URL(link).searchParams.keys()]).toEqual(expect.arrayContaining(['pos', 'as']));
    const legacyLink = new URL(link);
    legacyLink.pathname = legacyLink.pathname.replace(/\/$/, '');
    const page = origin;
    origin = (url) => {
      if (url.pathname.endsWith('/')) return page(url);
      const target = new URL(url);
      target.pathname += '/';
      return new Response(null, { status: 301, headers: { Location: target.toString() } });
    };

    const redirect = await get(legacyLink.toString());
    fetched = [];
    const response = await get(redirect.headers.get('Location')!);

    expect(response.status).toBe(200);
    expect(pageRequests()).toEqual([`${APEX}${new URL(link).pathname}`]);
  });

  it.each([
    ['it', 'frontaliereticino.ch'],
    ['en', 'origin-en.frontaliereticino.ch'],
    ['de', 'origin-de.frontaliereticino.ch'],
    ['fr', 'origin-fr.frontaliereticino.ch'],
  ])('asks the %s recommended service origin once, without email query fields', async (locale, host) => {
    const campaign = 'jobalert';
    const rec = pickNewsletterRecommendation({ locale, interest: 'jobs', campaign });
    const link = makeAuthenticatedUrl(
      buildRecommendedHref(rec!, { acquisitionSource: 'job-board', campaign }),
      RECIPIENT,
      { autologinCode: 'abc123' },
    );
    const { pathname, searchParams } = new URL(link);
    expect(pathname.endsWith('/')).toBe(true);
    expect([...searchParams.keys()]).toEqual(expect.arrayContaining(['pos', 'as']));
    const response = await get(link);
    expect(response.status).toBe(200);
    expect(pageRequests()).toEqual([`https://${host}${pathname}`]);
  });

  it('asks the apex passthrough without them too, with no request more than the clean URL', async () => {
    await get(`${APEX}/calcola-stipendio/`);
    const clean = fetched.map((url) => url.href);
    fetched = [];

    await get(`${APEX}/calcola-stipendio/?utm_source=x&gad_source=1&gad_campaignid=2&gclid=abc`);

    expect(pageRequests()).toEqual([`${APEX}/calcola-stipendio/`]);
    expect(fetched.map((url) => url.href)).toEqual(clean);
  });

  it.each(['v=1', 'dwcheck=1', '_cb=abc', 'nocache=1', 'token=abc', 'page=2'])('leaves ?%s to the origin on both branches', async (query) => {
    await get(`${APEX}/cerca-lavoro-ticino/?${query}`);
    await get(`${APEX}/calcola-stipendio/?${query}`);

    expect(pageRequests()).toEqual([
      `https://origin-ticino-it.frontaliereticino.ch/cerca-lavoro-ticino/?${query}`,
      `${APEX}/calcola-stipendio/?${query}`,
    ]);
  });

  it('removes only the known keys of a mixed query', async () => {
    await get(`${APEX}/cerca-lavoro-ticino/?utm_source=x&v=1&UTM_Medium=y&ne=${encodeURIComponent(RECIPIENT)}`);

    expect(pageRequests()).toEqual(['https://origin-ticino-it.frontaliereticino.ch/cerca-lavoro-ticino/?v=1']);
  });

  it('does not touch a path that is not a page', () => {
    for (const path of ['/rss.xml?utm_source=x', '/cerca-lavoro-ticino?utm_source=x', '/data/a.json?q=1']) {
      expect(documentOriginUrl(`${APEX}${path}`).href).toBe(`${APEX}${path}`);
    }
  });

  it('never changes the URL object of the request', () => {
    const url = new URL(`${APEX}/calcola-stipendio/?utm_source=x`);
    documentOriginUrl(url);
    expect(url.search).toBe('?utm_source=x');
  });
});

describe('locale-router — last-good copy for an email link', () => {
  it.each(['/cerca-lavoro-svizzera/', '/calcola-stipendio/'])('serves the copy of %s when the origin is down', async (path) => {
    await get(`${APEX}${path}`);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    origin = () => new Response('boom', { status: 503 });

    const response = await get(emailLink(path, 'job_alert'));

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Served-Stale')).toMatch(/-503$/);
    expect(await response.text()).toBe('<html>page</html>');
  });

  it('is written only by a visit without a query', async () => {
    await get(emailLink('/cerca-lavoro-svizzera/', 'job_alert'));
    await get(`${APEX}/calcola-stipendio/?utm_source=x`);

    expect(cacheStore.size).toBe(0);
  });
});

describe('locale-router — the visitor keeps the query across an origin redirect', () => {
  const query = '?utm_source=job_alert&gclid=abc&ne=persona.finta%40example.com&ac=abc123';
  /** GitHub Pages builds the Location from the URL it was asked for. */
  const pagesRedirect = (to: string) => (url: URL) => {
    const target = new URL(to, url);
    target.search = url.search;
    return new Response(null, { status: 301, headers: { Location: target.toString() } });
  };

  it('on a shard, with the public host', async () => {
    origin = pagesRedirect('/cerca-lavoro-ticino/nuova/');

    const response = await get(`${APEX}/cerca-lavoro-ticino/vecchia/${query}`);

    expect(pageRequests()).toHaveLength(1);
    expect(new URL(pageRequests()[0]).search).toBe('');
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe(`${APEX}/cerca-lavoro-ticino/nuova/${query}`);
  });

  it('on the apex passthrough', async () => {
    origin = pagesRedirect('/calcola-stipendio/nuova/');

    const response = await get(`${APEX}/calcola-stipendio/vecchia/${query}`);

    expect(pageRequests()).toEqual([`${APEX}/calcola-stipendio/vecchia/`]);
    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe(`${APEX}/calcola-stipendio/nuova/${query}`);
  });

  it.each([
    ['a shard', '/cerca-lavoro-ticino/vecchia/', '/cerca-lavoro-ticino/nuova/'],
    ['the apex passthrough', '/calcola-stipendio/vecchia/', '/calcola-stipendio/nuova/'],
  ])('restores the parameters next to an unknown key on %s', async (_label, from, to) => {
    origin = pagesRedirect(to);

    const response = await get(`${APEX}${from}?v=1&utm_source=x`);

    expect(response.headers.get('Location')).toBe(`${APEX}${to}?v=1&utm_source=x`);
  });

  it.each([
    ['a shard', '/cerca-lavoro-ticino/vecchia/', '/cerca-lavoro-ticino/nuova/?da=1'],
    ['the apex passthrough', '/calcola-stipendio/vecchia/', '/calcola-stipendio/nuova/?da=1'],
  ])('leaves a query chosen by the origin on %s', async (_label, from, to) => {
    origin = (url) => new Response(null, { status: 301, headers: { Location: new URL(to, url).toString() } });

    const response = await get(`${APEX}${from}?utm_source=x`);

    expect(response.headers.get('Location')).toBe(`${APEX}${to}`);
  });

  it('never sends the query to another host', async () => {
    origin = () => new Response(null, { status: 302, headers: { Location: 'https://example.com/x/' } });

    const response = await get(`${APEX}/calcola-stipendio/vecchia/${query}`);

    expect(response.headers.get('Location')).toBe('https://example.com/x/');
  });
});
