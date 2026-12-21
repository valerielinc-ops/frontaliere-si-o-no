/**
 * Tests for the IndexNow batch submission URL-collection path.
 *
 * `extractUrls` + `getUrlsFromSitemaps` decide which URLs are submitted to
 * IndexNow (the "what gets indexed" funnel-critical path). The live dry-run
 * covers the happy path but not the fail-loud (abort) and empty-warn branches,
 * where a silent regression (regex break, abort not firing) would submit zero
 * URLs without a visible error. These tests pin that behaviour.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildLiveSitemapCacheBust,
  extractAlternateUrls,
  extractUrls,
  getUrlsFromSitemaps,
  SUB_SITEMAPS,
} from '../scripts/submit-indexnow-batch.mjs';
import {
  extractUrls as extractPostDeployUrls,
  INDEXNOW_SITEMAPS,
  isActiveJobListSitemapKey,
  runSubmitToIndexNow,
} from '../scripts/submit-indexnow.js';
import {
  INDEXNOW_KEY,
  KEY_LOCATION,
  submitIndexNowUrlsStreaming,
} from '../scripts/lib/indexnow-submit.mjs';
import { SKIP_LIVE_DATA } from './helpers/live-data';

const BASE = 'https://frontaliereticino.ch/';
const temporaryDirectories: string[] = [];

function createSummaryFile(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'indexnow-tiered-test-'));
  temporaryDirectories.push(directory);
  return path.join(directory, 'step-summary.md');
}

function snapshot(
  perSitemap: Record<string, string[]>,
  perSitemapDigests: Record<string, string>,
) {
  return {
    version: 3,
    perSitemap,
    perSitemapDigests,
    perSitemapLastmod: Object.fromEntries(Object.keys(perSitemap).map((key) => [key, {}])),
  };
}

function parseSummaryLog(logs: ReturnType<typeof vi.spyOn>) {
  const line = logs.mock.calls.map(([value]) => String(value))
    .find((value) => value.startsWith('[indexnow-summary] '));
  expect(line).toBeTruthy();
  return JSON.parse(line!.slice('[indexnow-summary] '.length));
}

function fetchPendingUntilAbort(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  if (!signal) return Promise.reject(new Error('expected an AbortSignal'));
  return new Promise((_, reject) => {
    const rejectOnAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) rejectOnAbort();
    else signal.addEventListener('abort', rejectOnAbort, { once: true });
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A fresh Response per call: a Response body is single-use, so reusing one
// object across the sub-sitemap fetches would throw on the 2nd read and
// trip fetchSitemapXml's retry/sleep path (slow test, wrong branch).
const xmlResponder = (body: string) =>
  vi.fn().mockImplementation(() =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'application/xml' } }),
  );

describe('extractUrls (happy path, XML fixture)', () => {
  it('extracts <loc> entries and hreflang alternates, de-duped into the accumulator', () => {
    const urls = new Set<string>();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset>
        <url>
          <loc>https://frontaliereticino.ch/lavoro</loc>
          <xhtml:link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/jobs" />
          <xhtml:link rel="alternate" hreflang="de" href="https://frontaliereticino.ch/de/jobs" />
        </url>
        <url>
          <loc>https://frontaliereticino.ch/lavoro</loc>
        </url>
      </urlset>`;

    const count = extractUrls(xml, urls);

    // 4 raw entries matched (2 <loc> + 2 hreflang), but the duplicate <loc>
    // collapses to 3 unique URLs in the Set.
    expect(count).toBe(4);
    expect([...urls].sort()).toEqual([
      'https://frontaliereticino.ch/de/jobs',
      'https://frontaliereticino.ch/en/jobs',
      'https://frontaliereticino.ch/lavoro',
    ]);
  });

  it('returns 0 for a 200-OK sitemap with no <loc> entries', () => {
    const urls = new Set<string>();
    const count = extractUrls('<?xml version="1.0"?><urlset></urlset>', urls);
    expect(count).toBe(0);
    expect(urls.size).toBe(0);
  });
});

describe('pharmacy sitemap coverage', () => {
  it('keeps sitemap-farmacie.xml in both IndexNow collectors', () => {
    expect(INDEXNOW_SITEMAPS).toContain('sitemap-farmacie.xml');
    expect(SUB_SITEMAPS).toContain('sitemap-farmacie.xml');
  });

  it('extracts the pharmacy surface URLs in the post-deploy collector', () => {
    const urls = new Set<string>();
    const pharmacyXml = `<urlset>
      <url><loc>https://frontaliereticino.ch/farmacie/</loc></url>
      <url><loc>https://frontaliereticino.ch/en/pharmacies/</loc></url>
      <url><loc>https://frontaliereticino.ch/de/apotheken/</loc></url>
      <url><loc>https://frontaliereticino.ch/fr/pharmacies/</loc></url>
    </urlset>`;

    extractPostDeployUrls(pharmacyXml, urls);

    expect([...urls].sort()).toEqual([
      'https://frontaliereticino.ch/de/apotheken/',
      'https://frontaliereticino.ch/en/pharmacies/',
      'https://frontaliereticino.ch/farmacie/',
      'https://frontaliereticino.ch/fr/pharmacies/',
    ]);
  });
});

describe('active job-list sitemap classification', () => {
  it('matches only the root and numbered legacy active job-list sitemap filenames', () => {
    expect(isActiveJobListSitemapKey('sitemap-jobs.xml')).toBe(true);
    expect(isActiveJobListSitemapKey('sitemap-jobs-legacy-001.xml')).toBe(true);
    expect(isActiveJobListSitemapKey('sitemap-jobs-legacy-012.xml')).toBe(true);
    expect(isActiveJobListSitemapKey('/nested/SITEMAP-JOBS-LEGACY-012.XML?cache=1')).toBe(true);

    for (const key of [
      'sitemap-jobs-zurigo.xml',
      'sitemap-jobs-zurigo-de.xml',
      'sitemap-jobs-expired-001.xml',
      'sitemap-jobs-ticino.xml',
      'sitemap-orphan-landings.xml',
      'sitemap-jobs.xml.bak',
      '',
      null,
    ]) {
      expect(isActiveJobListSitemapKey(key), String(key)).toBe(false);
    }
  });
});

describe('getUrlsFromSitemaps (live mode branches)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('aborts (exit 1) when any expected sub-sitemap fails to fetch', async () => {
    // Every sub-sitemap 404s → all land in `failed` → fail-loud abort, so a
    // partial fetch never silently drops a whole content type.
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Response('not found', { status: 404 })));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // The production crawl retries transient edge failures. This branch only
    // tests the terminal fail-closed result, so disable the retry wait here to
    // keep the fixture bounded even when every sitemap is unavailable.
    await expect(getUrlsFromSitemaps({ fetchAttempts: 1, fetchDelayMs: 0 })).rejects.toThrow('process.exit:1');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('warns (no abort) when a fetched sitemap returns 200 but zero URLs', async () => {
    // All sub-sitemaps 200-OK with an empty urlset → none `failed`, all `empty`
    // → loud warning but the run continues and still returns the extra key URLs.
    vi.stubGlobal('fetch', xmlResponder('<urlset></urlset>'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const urls = await getUrlsFromSitemaps();

    expect(exitSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('returned 200 but 0 URLs'));
    // EXTRA_URLS are still added even when every sitemap is empty.
    expect(urls).toContain('https://frontaliereticino.ch/');
  });

  it('returns sorted URLs on the happy path (all sitemaps populated)', async () => {
    vi.stubGlobal(
      'fetch',
      xmlResponder('<urlset><url><loc>https://frontaliereticino.ch/lavoro</loc></url></urlset>'),
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const urls = await getUrlsFromSitemaps();

    expect(urls).toContain('https://frontaliereticino.ch/lavoro');
    expect(urls).toContain('https://frontaliereticino.ch/');
    expect([...urls]).toEqual([...urls].sort());
  });

  it('fetches and includes sitemap-farmacie.xml without submitting anything', async () => {
    const pharmacyXml = '<urlset><url><loc>https://frontaliereticino.ch/farmacie/</loc></url></urlset>';
    const fetchMock = vi.fn().mockImplementation((input: string) => new Response(
      new URL(String(input)).pathname.endsWith('/sitemap-farmacie.xml')
        ? pharmacyXml
        : '<urlset></urlset>',
      { status: 200, headers: { 'Content-Type': 'application/xml' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const urls = await getUrlsFromSitemaps();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/sitemap-farmacie.xml'),
      expect.any(Object),
    );
    expect(urls).toContain('https://frontaliereticino.ch/farmacie/');
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes('/indexnow'))).toBe(true);
  });

  it('cache-busts both the primary and compatibility live sitemap crawls with the run attempt', async () => {
    vi.stubEnv('GITHUB_RUN_ID', 'indexnow-run-42');
    vi.stubEnv('GITHUB_RUN_ATTEMPT', '3');
    const fetchMock = vi.fn().mockImplementation(() => new Response(
      '<urlset><url><loc>https://frontaliereticino.ch/cache-bust-proof/</loc></url></urlset>',
      { status: 200, headers: { 'Content-Type': 'application/xml' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await getUrlsFromSitemaps();

    const rootRequests = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.pathname === '/sitemap.xml');
    expect(rootRequests).toHaveLength(2);
    expect(rootRequests.every((url) => url.searchParams.get('cb') === 'indexnow-run-42-3')).toBe(true);
    expect(fetchMock.mock.calls.every(([input]) =>
      new URL(String(input)).searchParams.get('cb') === 'indexnow-run-42-3')).toBe(true);
  });

  // Prende l'alternate atteso da `public/sitemap-blog.xml` (e il collector legge `public/sitemap-guides.xml`), sitemap che `sync-articles-sitemaps.yml` ripubblica su main.
  it.skipIf(SKIP_LIVE_DATA)('unions the EN/DE/FR alternates from the public/ registry even when the live sitemaps carry none (issue #3474)', async () => {
    // The deployed sitemaps no longer annotate one-sided hreflang groups
    // (build-plugins/sitemapAliasPlugin.ts strips them), so the locale
    // article URLs MUST come from the committed public/ sources — a live
    // response with zero annotations must not shrink the submission set.
    vi.stubGlobal('fetch', xmlResponder('<urlset></urlset>'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const blogXml = fs.readFileSync(path.join(root, 'public', 'sitemap-blog.xml'), 'utf-8');
    const enAlternate = blogXml.match(/hreflang="en"\s+href="([^"]+)"/)?.[1];
    expect(enAlternate).toBeTruthy();

    const urls = await getUrlsFromSitemaps();
    expect(urls).toContain(enAlternate);
  });
});

describe('buildLiveSitemapCacheBust', () => {
  it('uses a run-scoped discriminator and keeps local crawls query-free', () => {
    expect(buildLiveSitemapCacheBust({
      useLocal: false,
      env: { GITHUB_RUN_ID: 'run-7', GITHUB_RUN_ATTEMPT: '2' },
    })).toBe('run-7-2');
    expect(buildLiveSitemapCacheBust({
      useLocal: false,
      env: { GITHUB_RUN_ID: 'run-7' },
    })).toBe('run-7-1');
    expect(buildLiveSitemapCacheBust({
      useLocal: true,
      env: { GITHUB_RUN_ID: 'run-7', GITHUB_RUN_ATTEMPT: '2' },
    })).toBeUndefined();
  });
});

describe('extractAlternateUrls (public/-registry compensation)', () => {
  it('extracts only hreflang alternate hrefs, never <loc> entries', () => {
    const urls = new Set<string>();
    const xml = `<urlset>
      <url>
        <loc>https://frontaliereticino.ch/articoli-frontaliere/esempio/</loc>
        <xhtml:link rel="alternate" hreflang="en" href="https://frontaliereticino.ch/en/cross-border-articles/example/" />
      </url>
    </urlset>`;

    const count = extractAlternateUrls(xml, urls);

    expect(count).toBe(1);
    expect([...urls]).toEqual(['https://frontaliereticino.ch/en/cross-border-articles/example/']);
  });
});

describe('tiered post-deploy IndexNow submission', () => {
  it('sends the new-job sitemap delta first without re-sending already listed jobs', async () => {
    const old = BASE + 'cerca-lavoro-ticino/example-old/';
    const fresh = BASE + 'cerca-lavoro-ticino/example-new/';
    const other = BASE + 'articoli-frontaliere/example/';
    const current = snapshot({
      'sitemap-new-jobs.xml': [old, fresh], 'sitemap-jobs.xml': [old, fresh], 'sitemap-pages.xml': [other],
    }, { 'sitemap-new-jobs.xml': 'after', 'sitemap-jobs.xml': 'after' });
    const previous = snapshot({
      'sitemap-new-jobs.xml': [old], 'sitemap-jobs.xml': [old], 'sitemap-pages.xml': [],
    }, { 'sitemap-new-jobs.xml': 'before', 'sitemap-jobs.xml': 'before' });
    vi.stubEnv('BING_API_KEY', '');
    vi.stubEnv('GITHUB_STEP_SUMMARY', createSummaryFile());
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: init?.method === 'POST' ? 202 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(await runSubmitToIndexNow({ current, previous })).toBe(0);
    const batches = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)).urlList);
    expect(batches).toEqual([[fresh], [other]]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[new-jobs] IndexNow: 1 URLs accepted (HTTP 202'));
  });

  it('suppresses unchanged active job-list URLs but submits membership changes and small-sitemap digests', async () => {
    const stableOne = BASE + 'annunci/indexnow-job-list-stable-one/';
    const stableTwo = BASE + 'annunci/indexnow-job-list-stable-two/';
    const addedOne = BASE + 'annunci/indexnow-job-list-added-one/';
    const addedTwo = BASE + 'annunci/indexnow-job-list-added-two/';
    const removed = BASE + 'annunci/indexnow-job-list-removed/';
    const smallDigestUrl = BASE + 'temi/indexnow-small-digest/';
    const current = snapshot(
      {
        'sitemap-jobs.xml': [stableOne, stableTwo, addedOne, addedTwo],
        'sitemap-topics-it.xml': [smallDigestUrl],
      },
      {
        'sitemap-jobs.xml': 'jobs-current',
        'sitemap-topics-it.xml': 'topics-current',
      },
    );
    const previous = snapshot(
      {
        'sitemap-jobs.xml': [stableOne, stableTwo, removed],
        'sitemap-topics-it.xml': [smallDigestUrl],
      },
      {
        'sitemap-jobs.xml': 'jobs-previous',
        'sitemap-topics-it.xml': 'topics-previous',
      },
    );
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: init?.method === 'POST' ? 202 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    const submitted = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .flatMap(([, init]) => JSON.parse(String(init?.body)).urlList as string[]);
    expect(exitCode).toBe(0);
    expect(submitted).toEqual([addedOne, addedTwo, removed, smallDigestUrl]);
    expect(submitted).not.toContain(stableOne);
    expect(submitted).not.toContain(stableTwo);
    expect(parseSummaryLog(logs)).toMatchObject({
      graph: 5,
      added: 2,
      removed: 1,
      digest: 1,
      suppressedArchiveDigest: { sitemaps: 0, urls: 0 },
      suppressedJobListDigest: { sitemaps: 1, urls: 2 },
      accepted: 4,
      remaining: 0,
    });
    expect(logs.mock.calls.some(([value]) =>
      String(value).includes('liste annunci: 1 sitemap, 2 URL'))).toBe(true);
    expect(fs.readFileSync(summaryFile, 'utf8')).toContain(
      '| Digest liste annunci ignorato | 1 sitemap, 2 URL |',
    );
  });

  it('sends graph additions, removals and then a non-archive digest URL, and records the summary', async () => {
    const added = [
      `${BASE}fr/recherche/emploi-jysk/`,
      `${BASE}fr/recherche/jysk-emploi-suisse/`,
      `${BASE}ricerca/jysk-lavora-con-noi/`,
      `${BASE}ricerca/jysk-offerte-di-lavoro/`,
      `${BASE}ricerca/lavoro-part-time-mendrisio/`,
      `${BASE}ricerca/offerte-di-lavoro-part-time-mendrisio/`,
      `${BASE}ricerca/offerte-di-lavoro-presso-jysk/`,
    ].sort();
    const removed = Array.from({ length: 13 }, (_, index) => `${BASE}ricerca/orphan-old-${index}/`).sort();
    const digestUrl = `${BASE}temi/digest/`;
    const current = snapshot(
      { 'sitemap-orphan-landings.xml': added, 'sitemap-topics-it.xml': [digestUrl] },
      { 'sitemap-orphan-landings.xml': 'orphan-new', 'sitemap-topics-it.xml': 'topics-new' },
    );
    const previous = snapshot(
      { 'sitemap-orphan-landings.xml': removed, 'sitemap-topics-it.xml': [digestUrl] },
      { 'sitemap-orphan-landings.xml': 'orphan-old', 'sitemap-topics-it.xml': 'topics-old' },
    );
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: init?.method === 'POST' ? 202 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    const submitted = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .flatMap(([, init]) => JSON.parse(String(init?.body)).urlList as string[]);
    expect(exitCode).toBe(0);
    expect(submitted).toEqual([...added, ...removed, digestUrl]);
    expect(parseSummaryLog(logs)).toMatchObject({
      graph: 8,
      added: 7,
      removed: 13,
      movedIntoArchive: 0,
      movedOutOfArchive: 0,
      lastmod: 0,
      digest: 1,
      suppressedArchiveDigest: { sitemaps: 0, urls: 0 },
      accepted: 21,
      failed: 0,
      notAttempted: 0,
      remaining: 0,
      stoppedByDeadline: false,
    });
    const stepSummary = fs.readFileSync(summaryFile, 'utf8');
    expect(stepSummary).toContain('| Grafo | 8 |');
    expect(stepSummary).toContain('| Added | 7 |');
    expect(stepSummary).toContain('| Removed | 13 |');
    expect(stepSummary).toContain('| Moved into archive | 0 |');
    expect(stepSummary).toContain('| Moved out of archive | 0 |');
    expect(stepSummary).toContain('| Accepted | 21 |');
    expect(stepSummary).toContain('| Failed | 0 |');
    expect(stepSummary).toContain('| Not attempted | 0 |');
    expect(stepSummary).toContain('| Remaining | 0 |');
    expect(logs.mock.calls.some(([value]) => String(value).includes('movedIn=0 movedOut=0'))).toBe(true);
  });

  it('finishes every value tier before spending the remaining budget on addedArchive last', async () => {
    const addedUrl = `${BASE}ricerca/added/`;
    const removedUrl = `${BASE}ricerca/removed/`;
    const movedIntoArchiveUrl = `${BASE}annunci/moved-into-archive/`;
    const movedOutOfArchiveUrl = `${BASE}annunci/moved-out-of-archive/`;
    const lastmodUrl = `${BASE}ricerca/lastmod/`;
    const digestUrl = `${BASE}temi/digest/`;
    const archiveUrls = Array.from({ length: 600 }, (_, index) =>
      `${BASE}annunci/expired-added-${String(index).padStart(3, '0')}/`);
    const archiveUrlSet = new Set(archiveUrls);
    const currentLastmod = new Date().toISOString();
    const previousLastmod = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
    const current = {
      ...snapshot(
        {
          'sitemap-added.xml': [addedUrl],
          'sitemap-removed.xml': [],
          'sitemap-jobs-expired-010.xml': [movedIntoArchiveUrl, ...archiveUrls],
          'sitemap-jobs-active.xml': [movedOutOfArchiveUrl],
          'sitemap-lastmod.xml': [lastmodUrl],
          'sitemap-topics-it.xml': [digestUrl],
        },
        {
          'sitemap-added.xml': 'added-same',
          'sitemap-removed.xml': 'removed-same',
          'sitemap-jobs-expired-010.xml': 'expired-current',
          'sitemap-jobs-active.xml': 'active-current',
          'sitemap-lastmod.xml': 'lastmod-same',
          'sitemap-topics-it.xml': 'topics-current',
        },
      ),
      perSitemapLastmod: { 'sitemap-lastmod.xml': { [lastmodUrl]: currentLastmod } },
    };
    const previous = {
      ...snapshot(
        {
          'sitemap-added.xml': [],
          'sitemap-removed.xml': [removedUrl],
          'sitemap-jobs-expired-011.xml': [movedOutOfArchiveUrl],
          'sitemap-jobs-active.xml': [movedIntoArchiveUrl],
          'sitemap-lastmod.xml': [lastmodUrl],
          'sitemap-topics-it.xml': [digestUrl],
        },
        {
          'sitemap-added.xml': 'added-same',
          'sitemap-removed.xml': 'removed-same',
          'sitemap-jobs-expired-011.xml': 'expired-previous',
          'sitemap-jobs-active.xml': 'active-previous',
          'sitemap-lastmod.xml': 'lastmod-same',
          'sitemap-topics-it.xml': 'topics-previous',
        },
      ),
      perSitemapLastmod: { 'sitemap-lastmod.xml': { [lastmodUrl]: previousLastmod } },
    };
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '700');
    vi.stubEnv('BING_API_KEY', '');
    let fakeNow = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      if (init?.method === 'POST') fakeNow += 100;
      return new Response(null, { status: init?.method === 'POST' ? 202 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    const submittedBatches = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)).urlList as string[]);
    expect(exitCode).toBe(1);
    expect(submittedBatches).toHaveLength(7);
    expect(submittedBatches.slice(0, 6).flat()).toEqual([
      addedUrl,
      removedUrl,
      movedIntoArchiveUrl,
      movedOutOfArchiveUrl,
      lastmodUrl,
      digestUrl,
    ]);
    expect(submittedBatches.slice(0, 6).flat().some((url) => archiveUrlSet.has(url))).toBe(false);
    expect(submittedBatches[6]).toEqual(archiveUrls.slice(0, 500));
    expect(submittedBatches[6].every((url) => archiveUrlSet.has(url))).toBe(true);
    expect(parseSummaryLog(logs)).toMatchObject({
      graph: 605,
      added: 1,
      addedArchive: 600,
      removed: 1,
      movedIntoArchive: 1,
      movedOutOfArchive: 1,
      lastmod: 1,
      digest: 1,
      suppressedArchiveDigest: { sitemaps: 1, urls: 0 },
      accepted: 506,
      failed: 0,
      notAttempted: 100,
      remaining: 100,
      stoppedByDeadline: true,
      elapsedMs: 700,
    });
    expect(fs.readFileSync(summaryFile, 'utf8')).toContain('| Added archive | 600 |');
    expect(logs.mock.calls.some(([value]) => String(value).includes('addedArchive=600'))).toBe(true);
    expect(logs.mock.calls.some(([value]) => String(value).includes('IndexNow addedArchive: 500/600 URL'))).toBe(true);
  });

  it('sends active-to-archive moves before a non-archive digest tier', async () => {
    const movedUrl = `${BASE}annunci/scaduto/`;
    const digestUrl = `${BASE}temi/digest/`;
    const current = snapshot(
      { 'sitemap-jobs-expired-004.xml': [movedUrl], 'sitemap-topics-it.xml': [digestUrl] },
      { 'sitemap-jobs-expired-004.xml': 'expired', 'sitemap-topics-it.xml': 'topics-new' },
    );
    const previous = snapshot(
      { 'sitemap-jobs-active.xml': [movedUrl], 'sitemap-topics-it.xml': [digestUrl] },
      { 'sitemap-jobs-active.xml': 'active', 'sitemap-topics-it.xml': 'topics-old' },
    );
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: init?.method === 'POST' ? 202 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    const submitted = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .flatMap(([, init]) => JSON.parse(String(init?.body)).urlList as string[]);
    expect(exitCode).toBe(0);
    expect(submitted).toEqual([movedUrl, digestUrl]);
    expect(parseSummaryLog(logs)).toMatchObject({
      movedIntoArchive: 1,
      movedOutOfArchive: 0,
      digest: 1,
      accepted: 2,
      remaining: 0,
    });
    expect(fs.readFileSync(summaryFile, 'utf8')).toContain('| Moved into archive | 1 |');
  });

  it('does not submit a URL that only moves between expired archive shards', async () => {
    const url = `${BASE}annunci/scaduto/`;
    const current = snapshot(
      { 'sitemap-jobs-expired-005.xml': [url] },
      { 'sitemap-jobs-expired-005.xml': 'shard-005' },
    );
    const previous = snapshot(
      { 'sitemap-jobs-expired-004.xml': [url] },
      { 'sitemap-jobs-expired-004.xml': 'shard-004' },
    );
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    expect(exitCode).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(parseSummaryLog(logs)).toMatchObject({
      added: 0,
      removed: 0,
      movedIntoArchive: 0,
      movedOutOfArchive: 0,
      lastmod: 0,
      digest: 0,
      suppressedArchiveDigest: { sitemaps: 1, urls: 1 },
      accepted: 0,
      remaining: 0,
    });
  });

  it('returns exit code 1 and reports the remaining URL when the budget is already exhausted', async () => {
    const newUrl = `${BASE}settore/nuovo/`;
    const current = snapshot({ 'sitemap-sector.xml': [newUrl] }, { 'sitemap-sector.xml': 'new' });
    const previous = snapshot({ 'sitemap-sector.xml': [] }, { 'sitemap-sector.xml': 'old' });
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '0');
    vi.stubEnv('BING_API_KEY', '');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    expect(exitCode).toBe(1);
    expect(parseSummaryLog(logs)).toMatchObject({
      graph: 1,
      added: 1,
      accepted: 0,
      failed: 0,
      notAttempted: 1,
      remaining: 1,
      stoppedByDeadline: true,
    });
    expect(fs.readFileSync(summaryFile, 'utf8')).toContain('| Stopped by deadline | true |');
  });

  it('stops a pending single batch at its deadline and reports the attempted URL as failed', async () => {
    const url = `${BASE}ricerca/pendente/`;
    const startedAt = Date.now();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(fetchPendingUntilAbort));

    const result = await submitIndexNowUrlsStreaming([url], {
      endpoints: ['https://indexnow.test/indexnow'],
      delayMs: 0,
      deadlineMs: startedAt + 100,
    });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result).toMatchObject({
      accepted: 0,
      attempted: 1,
      remaining: 1,
      failed: [url],
      notAttempted: [],
      stoppedByDeadline: true,
    });
  });

  it('does not try later endpoints after the first endpoint reaches the deadline', async () => {
    const fetchMock = vi.fn().mockImplementation(fetchPendingUntilAbort);
    vi.stubGlobal('fetch', fetchMock);
    const startedAt = Date.now();

    const result = await submitIndexNowUrlsStreaming([`${BASE}ricerca/pendente/`], {
      endpoints: [
        'https://first.indexnow.test/indexnow',
        'https://second.indexnow.test/indexnow',
        'https://third.indexnow.test/indexnow',
      ],
      delayMs: 0,
      deadlineMs: startedAt + 100,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.stoppedByDeadline).toBe(true);
  });

  it('does not start a retry when a 429 backoff would reach the deadline', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const startedAt = Date.now();

    const result = await submitIndexNowUrlsStreaming([`${BASE}ricerca/429/`], {
      endpoints: ['https://indexnow.test/indexnow'],
      delayMs: 0,
      deadlineMs: startedAt + 100,
    });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.stoppedByDeadline).toBe(true);
  });

  it('keeps retrying without a deadline', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitIndexNowUrlsStreaming([`${BASE}ricerca/retry/`], {
      endpoints: ['https://indexnow.test/indexnow'],
      delayMs: 0,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ accepted: 1, remaining: 0, stoppedByDeadline: false });
  });

  it('returns exit code 1 and prints a stopped summary for a pending final batch', async () => {
    const url = `${BASE}settore/pendente/`;
    const current = snapshot({ 'sitemap-sector.xml': [url] }, { 'sitemap-sector.xml': 'new' });
    const previous = snapshot({ 'sitemap-sector.xml': [] }, { 'sitemap-sector.xml': 'old' });
    const summaryFile = createSummaryFile();
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('INDEXNOW_BUDGET_MS', '100');
    vi.stubEnv('BING_API_KEY', '');
    const startedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return fetchPendingUntilAbort(input, init).finally(() => {
        clock.mockReturnValue(startedAt + 100);
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    expect(exitCode).toBe(1);
    expect(fetchMock.mock.calls.filter(([input]) => String(input) !== KEY_LOCATION)).toHaveLength(1);
    expect(errors).toHaveBeenCalledWith('❌ IndexNow submission failed: IndexNow budget expired before all URLs were accepted');
    expect(parseSummaryLog(logs)).toMatchObject({
      accepted: 0,
      failed: 1,
      notAttempted: 0,
      remaining: 1,
      stoppedByDeadline: true,
    });
  });

  it('keeps an accepted submission successful when the step summary cannot be written', async () => {
    const url = `${BASE}settore/accettato/`;
    const current = snapshot({ 'sitemap-sector.xml': [url] }, { 'sitemap-sector.xml': 'new' });
    const previous = snapshot({ 'sitemap-sector.xml': [] }, { 'sitemap-sector.xml': 'old' });
    const summaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'indexnow-tiered-summary-dir-'));
    temporaryDirectories.push(summaryDirectory);
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(summaryDirectory, 'missing-parent', 'step-summary.md'));
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: 202 });
    }));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    expect(exitCode).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('⚠️ IndexNow step summary not written:'));
  });

  it('reports global batch ten and the end of each non-empty tier', async () => {
    const added = Array.from({ length: 2_000 }, (_, index) => `${BASE}added/${index}/`);
    const removed = Array.from({ length: 2_000 }, (_, index) => `${BASE}removed/${index}/`);
    const digest = Array.from({ length: 2_000 }, (_, index) => `${BASE}digest/${index}/`);
    const current = snapshot(
      { 'sitemap-added.xml': added, 'sitemap-removed.xml': [], 'sitemap-topics-it.xml': digest },
      { 'sitemap-added.xml': 'added-new', 'sitemap-removed.xml': 'removed-unchanged', 'sitemap-topics-it.xml': 'topics-new' },
    );
    const previous = snapshot(
      { 'sitemap-added.xml': [], 'sitemap-removed.xml': removed, 'sitemap-topics-it.xml': digest },
      { 'sitemap-added.xml': 'added-old', 'sitemap-removed.xml': 'removed-unchanged', 'sitemap-topics-it.xml': 'topics-old' },
    );
    vi.stubEnv('INDEXNOW_BUDGET_MS', '60000');
    vi.stubEnv('BING_API_KEY', '');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === KEY_LOCATION) return new Response(INDEXNOW_KEY, { status: 200 });
      return new Response(null, { status: 202 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const exitCode = await runSubmitToIndexNow({ current, previous });

    const progress = logs.mock.calls.map(([value]) => String(value))
      .filter((value) => value.startsWith('⏳ IndexNow '));
    expect(exitCode).toBe(0);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(12);
    expect(progress).toHaveLength(4);
    expect(progress.some((line) => /^⏳ IndexNow digest: 1000\/2000 URL, .*s$/.test(line))).toBe(true);
    expect(progress.filter((line) => line.endsWith('(fine livello)'))).toEqual(expect.arrayContaining([
      expect.stringContaining('⏳ IndexNow added: 2000/2000 URL'),
      expect.stringContaining('⏳ IndexNow removed: 2000/2000 URL'),
      expect.stringContaining('⏳ IndexNow digest: 2000/2000 URL'),
    ]));
  }, 15_000);
});
