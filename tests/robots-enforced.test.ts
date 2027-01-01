/**
 * CRAWLER_RESPECT_ROBOTS (owner decision 2026-11-09): robots.txt is respected
 * by default and when the flag is '1'; '0' reads no robots.txt at all, while
 * each crawler keeps its own pacing per host.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAntiBotFetcher } from '../scripts/lib/antibot-fetch.mjs';
import { fetchAllIntegraBiosciencesJobs } from '../scripts/lib/integra-biosciences-job-parser.mjs';
import { HOST_DELAY_MS } from '../scripts/lib/prospector/config.mjs';
import { clearPoliteFetchStateForTests, politeFetch } from '../scripts/lib/prospector/polite-fetch.mjs';
import { readResidentialPageStore } from '../scripts/lib/residential-page-store.mjs';
import { robotsEnforced } from '../scripts/lib/robots-policy.mjs';
import { createPoliteClient } from '../scripts/lib/ticino-comuni-polite-client.mjs';
import { createEmployerFetch } from '../scripts/lib/ticino-employers-job-parser.mjs';
import { loadRobotsSwitch, recordMember } from '../scripts/residential/page-store.mjs';

const robotsReads = (urls: string[]) => urls.filter((url) => new URL(url).pathname === '/robots.txt');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('robotsEnforced', () => {
  it('respects robots.txt unless the flag says 0', () => {
    expect(robotsEnforced({})).toBe(true);
    expect(robotsEnforced({ CRAWLER_RESPECT_ROBOTS: '1' })).toBe(true);
    expect(robotsEnforced({ CRAWLER_RESPECT_ROBOTS: ' 0 ' })).toBe(false);
  });
});

describe('ticino comuni polite client', () => {
  const robotsDisallowAll = () => new Response('User-agent: *\nDisallow: /\n', { status: 200 });

  it('refuses a disallowed path by default', async () => {
    const fetchImpl = vi.fn(async () => robotsDisallowAll());
    const client = createPoliteClient({ fetchImpl, sleep: async () => {}, respectRobots: true });
    expect((await client.canFetch('https://comune.test/albo')).allowed).toBe(false);
  });

  it('reads no robots.txt when told not to respect it', async () => {
    const fetchImpl = vi.fn(async () => robotsDisallowAll());
    const client = createPoliteClient({ fetchImpl, sleep: async () => {}, respectRobots: false });
    expect((await client.canFetch('https://comune.test/albo')).allowed).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// The rule that emptied a source on 2026-12-23: our own listing seed carries `?sort=`.
const LISTING = 'https://jobs.example.test/de/stellen?sort=title-asc';
const DISALLOW_SORT = 'User-agent: *\nDisallow: /*sort=\n';

describe('prospector polite fetch', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  function harness(answer: (url: string) => Response) {
    let now = Date.UTC(2026, 0, 5);
    const urls: string[] = [];
    const startedAt: number[] = [];
    const get = (url: string, extra = {}) => politeFetch(url, {
      fetchImpl: async (target: string) => { urls.push(String(target)); startedAt.push(now); return answer(String(target)); },
      urlPolicy: async (target: string) => target,
      nowImpl: () => now,
      sleepImpl: async (ms: number) => { now += ms; },
      retries: 0,
      ...extra,
    });
    return { get, urls, startedAt };
  }
  const site = (url: string) => new Response(url.endsWith('/robots.txt') ? DISALLOW_SORT : '<h1>Stellen</h1>');

  it.each([['the flag is 1', '1'], ['the flag is absent', undefined]])('reads robots.txt and refuses the page when %s', async (_label, flag) => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', flag);
    const { get, urls } = harness(site);
    expect(await get(LISTING)).toMatchObject({ ok: false, status: 0, blockedByRobots: true });
    expect(urls).toEqual(['https://jobs.example.test/robots.txt']);
  });

  it('reads no robots.txt and sends the request when the flag is 0, still one per host slot', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const { get, urls, startedAt } = harness(site);
    expect(await get(LISTING)).toMatchObject({ ok: true, status: 200 });
    expect(await get(`${LISTING}&page=2`)).toMatchObject({ ok: true, status: 200 });
    expect(urls).toEqual([LISTING, `${LISTING}&page=2`]);
    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(HOST_DELAY_MS);
  });

  it.each([403, 429])('still stops on a %s when the flag is 0', async (status) => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const { get, urls } = harness(() => new Response('', { status }));
    expect(await get(LISTING)).toMatchObject({ ok: false, status });
    expect(urls).toEqual([LISTING]);
  });
});

describe('anti-bot ladder', () => {
  const PAGE = 'https://jobs.example.test/private/ruolo';
  function harness(page: { status: number, body: string }) {
    let now = 1_000;
    const urls: string[] = [];
    const startedAt: number[] = [];
    const fetcher = createAntiBotFetcher({
      step: 'browser',
      hostDelayMs: 2_500,
      transport: async (url: string) => {
        urls.push(url);
        startedAt.push(now);
        return url.endsWith('/robots.txt') ? { status: 200, body: 'User-agent: *\nDisallow: /private/' } : page;
      },
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => {},
    });
    return { fetcher, urls, startedAt };
  }
  const page = { status: 200, body: '<h1>Annuncio</h1>' };

  it.each([['1', '1'], ['absent', undefined]])('obeys robots.txt with the flag %s', async (_label, flag) => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', flag);
    const { fetcher, urls } = harness(page);
    expect(await fetcher.fetchHtml(PAGE)).toBeNull();
    expect(urls).toEqual(['https://jobs.example.test/robots.txt']);
  });

  it('with the flag 0 skips robots.txt and keeps the pace', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const { fetcher, urls, startedAt } = harness(page);
    expect(await fetcher.fetchHtml(PAGE)).toBe(page.body);
    expect(await fetcher.fetchHtml(`${PAGE}-2`)).toBe(page.body);
    expect(robotsReads(urls)).toEqual([]);
    expect(startedAt[1] - startedAt[0]).toBe(2_500);
  });

  it('with the flag 0 a challenge the browser cannot pass is still a failed fetch', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const { fetcher, urls } = harness({ status: 403, body: '<title>Just a moment...</title><body>Checking your browser before accessing</body>' });
    expect(await fetcher.fetchHtml(PAGE)).toBeNull();
    expect(urls).toEqual([PAGE]);
  });
});

describe('Ticino employers fetch', () => {
  const config = { url: 'https://azienda.example.test/lavora/', minGapMs: 1_000 };
  function harness() {
    let now = 0;
    const urls: string[] = [];
    const startedAt: number[] = [];
    const fetchSource = createEmployerFetch(config, {
      clock: () => now,
      sleep: async (ms: number) => { now += ms; },
      fetchImpl: (async (url: URL) => { urls.push(String(url)); startedAt.push(now); return new Response('User-agent: *\nDisallow: /lavora/'); }) as never,
    });
    return { fetchSource, urls, startedAt };
  }

  it('is blocked by robots.txt with the flag 1', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '1');
    await expect(harness().fetchSource(config.url)).rejects.toThrow('Bloccato da robots.txt');
  });

  it('with the flag 0 skips robots.txt, keeps the gap and still refuses another origin', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const { fetchSource, urls, startedAt } = harness();
    await fetchSource(config.url);
    await fetchSource(`${config.url}ruolo/`);
    expect(urls).toEqual([config.url, `${config.url}ruolo/`]);
    expect(startedAt).toEqual([0, 1_000]);
    await expect(fetchSource('https://altro.example.test/')).rejects.toThrow('Origine non autorizzata');
    expect(urls).toHaveLength(2);
  });
});

describe('INTEGRA direct reads', () => {
  it('ask for the listing, not for robots.txt, with the flag 0', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (input: unknown) => { urls.push(String(input)); return new Response('', { status: 403 }); });
    // Il ripiego sul browser resta finto: un test non apre Chromium né la rete.
    const browserReads: string[] = [];
    const close = vi.fn(async () => {});
    const createBrowserFetcher = () => ({
      fetchHtml: async (url: string) => { browserReads.push(url); return null; },
      close,
    });
    await expect(fetchAllIntegraBiosciencesJobs({ createBrowserFetcher })).rejects.toMatchObject({ specListingFailure: true });
    expect(urls.length).toBeGreaterThan(0);
    expect(browserReads).toEqual(['https://www.integra-biosciences.com/global/en/careers/open-positions']);
    expect(close).toHaveBeenCalledOnce();
    expect(robotsReads(browserReads)).toEqual([]);
    expect(robotsReads(urls)).toEqual([]);
  });
});

describe('residential recorder', () => {
  const template = (value?: string) => ({ parameters: value === undefined ? {} : { CRAWLER_RESPECT_ROBOTS: { defaultValue: { value } }, OTHER_KEY: { defaultValue: { value: 'not-for-the-log' } } } });
  const run = () => 'token-not-for-the-log\n';

  it('takes the switch from Remote Config when the launch agent did not pass it, and logs nothing else', async () => {
    const env: Record<string, string> = {};
    const lines: string[] = [];
    const fetchTemplate = vi.fn(async () => template('0'));
    await loadRobotsSwitch({ env, run, fetchTemplate, log: (line: string) => { lines.push(line); } });
    expect(fetchTemplate).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'token-not-for-the-log' }));
    expect(env).toEqual({ CRAWLER_RESPECT_ROBOTS: '0' });
    expect(robotsEnforced(env)).toBe(false);
    expect(lines.join('\n')).not.toContain('not-for-the-log');
  });

  it('keeps respecting robots.txt when the parameter is missing or cannot be read', async () => {
    const failures = [
      { run, fetchTemplate: async () => template() },
      { run, fetchTemplate: async () => { throw new Error('Remote Config REST fetch failed: 403'); } },
      { run: () => { throw new Error('Command failed: gcloud auth print-access-token'); }, fetchTemplate: async () => template('0') },
    ];
    for (const options of failures) {
      const env: Record<string, string> = {};
      const log = vi.fn();
      await loadRobotsSwitch({ env, ...options, log });
      expect(robotsEnforced(env)).toBe(true);
      expect(log).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves a value already in the environment alone and asks nobody', async () => {
    const env = { CRAWLER_RESPECT_ROBOTS: '1' };
    const asked = vi.fn(() => 'token');
    await loadRobotsSwitch({ env, run: asked, fetchTemplate: async () => template('0'), log: () => {} });
    expect(env.CRAWLER_RESPECT_ROBOTS).toBe('1');
    expect(asked).not.toHaveBeenCalled();
  });

  // The store of a source that disallows its own listing address: robots.txt alone, or the listing.
  it.each([['1', ['/robots.txt'], false], ['0', ['/de/stellen'], true]])('with the flag %s records %j', async (flag, paths, complete) => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', flag);
    clearPoliteFetchStateForTests();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robots-recorder-'));
    try {
      const result = await recordMember({
        entry: { member: 'acme-site', family: 'http', hosts: ['jobs.example.test'] } as never,
        stageDir: dir,
        minIntervalMs: 0,
        sleep: async () => {},
        realFetch: (async (input: unknown) => new Response(String(input).endsWith('/robots.txt') ? DISALLOW_SORT : '<h1>Stellen</h1>', { headers: { 'content-type': 'text/html' } })) as never,
        crawl: async () => {
          const page = await politeFetch(LISTING, { urlPolicy: async (target: string) => target, sleepImpl: async () => {}, retries: 0 });
          if (!page.ok) throw new Error(page.blockedByRobots ? 'blocked by robots.txt' : `HTTP ${page.status}`);
          return [{ id: 'a' }];
        },
      });
      expect(result.complete).toBe(complete);
      const store = await readResidentialPageStore({ member: 'acme-site', dir });
      expect([...store.entries.values()].map((entry: { url: string }) => new URL(entry.url).pathname)).toEqual(paths);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
