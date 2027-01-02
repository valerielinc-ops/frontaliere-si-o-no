import { describe, expect, it, vi } from 'vitest';
import {
  ANTIBOT_DEFAULT_HOST_DELAY_MS,
  STEALTH_INIT_SCRIPT,
  antiBotFetchImplForSpec,
  antiBotStepFor,
  createAntiBotFetcher,
  evaluateRobots,
  sameOrigin,
  sameSiteAfterRedirect,
} from '../scripts/lib/antibot-fetch.mjs';

const GOOD = '<html><head><title>Lavora con noi</title></head><body><h1>Posti vacanti</h1><p>Annuncio pubblico</p></body></html>';
const CHALLENGE = '<html><title>Just a moment...</title><body>Checking your browser before accessing</body></html>';

function harness(pages: Record<string, Array<{ status: number, body: string }>>) {
  let t = 1_000;
  const calls: Array<{ url: string, at: number }> = [];
  const sleeps: number[] = [];
  const queues = Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, [...v]]));
  const transport = async (url: string) => {
    calls.push({ url, at: t });
    const queue = queues[url];
    if (!queue) return { status: 404, body: 'not found' };
    return queue.length > 1 ? queue.shift()! : queue[0];
  };
  return {
    calls, sleeps,
    options: {
      step: 'browser' as const, transport, now: () => t, log: () => {},
      sleep: async (ms: number) => { sleeps.push(ms); t += ms; },
    },
  };
}

describe('antiBotStepFor', () => {
  it('only an explicit, known rung opts a member in', () => {
    expect(antiBotStepFor({ antiBot: { step: 'browser' } })).toBe('browser');
    expect(antiBotStepFor({ antiBot: { step: 'tls' } })).toBe('tls');
    expect(antiBotStepFor({ antiBot: { step: 'cloakbrowser' } })).toBe('cloakbrowser');
    expect(antiBotStepFor({ antiBot: { step: 'proxy' } })).toBeNull();
    expect(antiBotStepFor({ browserRescue: true })).toBeNull();
    expect(antiBotStepFor({})).toBeNull();
    expect(antiBotFetchImplForSpec({})).toBeNull();
  });
});

describe('evaluateRobots', () => {
  const robots = 'User-agent: *\nCrawl-delay: 4\nDisallow: /job-search/\nAllow: /job-search/public/\nDisallow: /*.pdf$\n\nUser-agent: badbot\nDisallow: /';
  it('applies the longest matching rule, Allow winning ties, and reads the crawl delay', () => {
    expect(evaluateRobots(robots, '/it/work.html')).toEqual({ allowed: true, crawlDelayMs: 4000 });
    expect(evaluateRobots(robots, '/job-search/x').allowed).toBe(false);
    expect(evaluateRobots(robots, '/job-search/public/x').allowed).toBe(true);
    expect(evaluateRobots(robots, '/a/b.pdf').allowed).toBe(false);
    expect(evaluateRobots(robots, '/a/b.pdf?x=1').allowed).toBe(true);
  });

  it('allows everything without a matching group and treats an empty Disallow as allow-all', () => {
    expect(evaluateRobots('', '/x').allowed).toBe(true);
    expect(evaluateRobots('User-agent: other\nDisallow: /', '/x').allowed).toBe(true);
    expect(evaluateRobots('User-agent: *\nDisallow:', '/x').allowed).toBe(true);
    expect(evaluateRobots('User-agent: *\nDisallow: /', '/x').allowed).toBe(false);
  });

  it('merges every group that names our crawler and lets the more specific rule win', () => {
    const text = 'User-agent: frontalierebot\nAllow: /public\n\nUser-agent: frontalierebot\nDisallow: /secret\n\nUser-agent: *\nDisallow: /';
    expect(evaluateRobots(text, '/secret').allowed).toBe(false);
    expect(evaluateRobots(text, '/public').allowed).toBe(true);
    expect(evaluateRobots(text, '/other').allowed).toBe(true);
    expect(evaluateRobots('User-agent: *\nDisallow: /a\n\nUser-agent: *\nDisallow: /b', '/b').allowed).toBe(false);
    expect(evaluateRobots('User-agent: frontalierebot\nCrawl-delay: 2\n\nUser-agent: frontalierebot\nCrawl-delay: 6', '/x').crawlDelayMs).toBe(6000);
  });

  it('caps an absurd crawl delay', () => {
    expect(evaluateRobots('User-agent: *\nCrawl-delay: 9999', '/x').crawlDelayMs).toBe(30_000);
  });
});

describe('createAntiBotFetcher', () => {
  const PAGE = 'https://example.test/it/work.html';

  it('reads robots.txt through the same rung, then the page, and paces the requests', async () => {
    const h = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /private/' }],
      [PAGE]: [{ status: 200, body: GOOD }],
      'https://example.test/it/other.html': [{ status: 200, body: GOOD }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml(PAGE)).toBe(GOOD);
    expect(await fetcher.fetchHtml('https://example.test/it/other.html')).toBe(GOOD);
    expect(h.calls.map((c) => c.url)).toEqual(['https://example.test/robots.txt', PAGE, 'https://example.test/it/other.html']);
    const gaps = h.calls.slice(1).map((c, i) => c.at - h.calls[i].at);
    expect(gaps.every((gap) => gap >= ANTIBOT_DEFAULT_HOST_DELAY_MS)).toBe(true);
  });

  it('refuses a page robots.txt disallows, without requesting it', async () => {
    const h = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /private/' }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml('https://example.test/private/x')).toBeNull();
    expect(fetcher.stats.robotsBlocked).toBe(1);
    expect(h.calls.map((c) => c.url)).toEqual(['https://example.test/robots.txt']);
  });

  it('fails closed when robots.txt cannot be read, and treats a 404 as no restrictions', async () => {
    const blocked = harness({
      'https://example.test/robots.txt': [{ status: 200, body: CHALLENGE }],
      [PAGE]: [{ status: 200, body: GOOD }],
    });
    expect(await createAntiBotFetcher(blocked.options).fetchHtml(PAGE)).toBeNull();
    expect(blocked.calls.map((c) => c.url)).toEqual(['https://example.test/robots.txt']);

    const none = harness({ [PAGE]: [{ status: 200, body: GOOD }] });
    expect(await createAntiBotFetcher(none.options).fetchHtml(PAGE)).toBe(GOOD);
  });

  it('backs off a growing time after a 429 and gives the page back once it clears', async () => {
    const h = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      [PAGE]: [{ status: 429, body: 'slow down' }, { status: 429, body: 'slow down' }, { status: 200, body: GOOD }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml(PAGE)).toBe(GOOD);
    expect(fetcher.stats.backoffs).toBe(2);
    expect(h.sleeps.filter((ms) => ms >= 5_000)).toEqual([5_000, 15_000]);
  });

  it.each([502, 504, 521, 522])('reads the page again when the gateway answers %i for a site it could not reach', async (status) => {
    const h = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      [PAGE]: [{ status, body: '<html><head></head><body></body></html>' }, { status: 200, body: GOOD }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml(PAGE)).toBe(GOOD);
    expect(h.sleeps.filter((ms) => ms >= 5_000)).toEqual([5_000]);
  });

  it('stops after a bounded number of backoffs and never retries a challenge or a 404', async () => {
    const h = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      [PAGE]: [{ status: 403, body: 'no' }],
      'https://example.test/gone': [{ status: 404, body: 'gone' }],
      'https://example.test/chal': [{ status: 200, body: CHALLENGE }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml(PAGE)).toBeNull();
    expect(h.calls.filter((c) => c.url === PAGE)).toHaveLength(4);
    expect(await fetcher.fetchHtml('https://example.test/gone')).toBeNull();
    expect(h.calls.filter((c) => c.url === 'https://example.test/gone')).toHaveLength(1);
    expect(await fetcher.fetchHtml('https://example.test/chal')).toBeNull();
    expect(h.calls.filter((c) => c.url === 'https://example.test/chal')).toHaveLength(1);
    // a 403 that is a challenge page is not a throttle: no second try either
    const forbidden = harness({
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      'https://example.test/403chal': [{ status: 403, body: CHALLENGE }],
    });
    expect(await createAntiBotFetcher(forbidden.options).fetchHtml('https://example.test/403chal')).toBeNull();
    expect(forbidden.calls.filter((c) => c.url === 'https://example.test/403chal')).toHaveLength(1);
    expect(fetcher.stats.challenged).toBe(1);
  });

  it('honours a longer crawl delay and keeps hosts apart', async () => {
    const h = harness({
      'https://a.test/robots.txt': [{ status: 200, body: 'User-agent: *\nCrawl-delay: 10' }],
      'https://a.test/1': [{ status: 200, body: GOOD }],
      'https://a.test/2': [{ status: 200, body: GOOD }],
      'https://b.test/robots.txt': [{ status: 404, body: '' }],
      'https://b.test/1': [{ status: 200, body: GOOD }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    await fetcher.fetchHtml('https://a.test/1');
    await fetcher.fetchHtml('https://a.test/2');
    const a = h.calls.filter((c) => c.url.startsWith('https://a.test/') && !c.url.endsWith('robots.txt'));
    expect(a[1].at - a[0].at).toBeGreaterThanOrEqual(10_000);
    await fetcher.fetchHtml('https://b.test/1');
    expect(h.calls.at(-1)!.url).toBe('https://b.test/1');
  });

  it('keeps simultaneous requests to one host a full delay apart, and hosts independent of each other', async () => {
    const delay = 60;
    const stamps: Array<{ url: string, at: number }> = [];
    const transport = async (url: string) => {
      stamps.push({ url, at: Date.now() });
      return url.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 200, body: GOOD };
    };
    const fetcher = createAntiBotFetcher({ step: 'browser', hostDelayMs: delay, transport, log: () => {} });
    const started = Date.now();
    const results = await Promise.all([
      fetcher.fetchHtml('https://slow.test/1'),
      fetcher.fetchHtml('https://slow.test/2'),
      fetcher.fetchHtml('https://slow.test/3'),
      fetcher.fetchHtml('https://other.test/1'),
    ]);
    expect(results.every((body) => body === GOOD)).toBe(true);
    const slow = stamps.filter((s) => s.url.startsWith('https://slow.test/')).sort((a, b) => a.at - b.at);
    // one robots.txt read shared by the three, then the three pages
    expect(slow.map((s) => s.url.replace('https://slow.test', '')).filter((u) => u === '/robots.txt')).toHaveLength(1);
    expect(slow).toHaveLength(4);
    for (let i = 1; i < slow.length; i += 1) expect(slow[i].at - slow[i - 1].at).toBeGreaterThanOrEqual(delay - 8);
    // the other host does not queue behind the first one
    const other = stamps.filter((s) => s.url.startsWith('https://other.test/'));
    expect(other[0].at - started).toBeLessThan(delay * 2);
  });

  it('refuses non-http URLs and an unknown rung', async () => {
    const h = harness({});
    expect(await createAntiBotFetcher(h.options).fetchHtml('ftp://example.test/x')).toBeNull();
    expect(() => createAntiBotFetcher({ step: 'proxy' as any })).toThrow(/unknown step/);
  });

  it('reports the tls rung as unavailable when impit is not installed', async () => {
    const fetcher = createAntiBotFetcher({ step: 'tls', log: () => {}, sleep: async () => {} });
    await expect(fetcher.fetchHtml('https://example.test/x')).rejects.toMatchObject({ antiBotUnavailable: 'impit_not_installed' });
  });
});

describe('robots.txt policy per origin, redirects and the status of the navigation that produced the body', () => {
  it('keeps the policy of http and https of one host apart', async () => {
    const h = harness({
      'http://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /private' }],
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nAllow: /private' }],
      'http://example.test/private': [{ status: 200, body: GOOD }],
      'https://example.test/private': [{ status: 200, body: GOOD }],
    });
    const fetcher = createAntiBotFetcher(h.options);
    expect(await fetcher.fetchHtml('http://example.test/private')).toBeNull();
    expect(await fetcher.fetchHtml('https://example.test/private')).toBe(GOOD);
    expect(h.calls.map((c) => c.url)).toEqual([
      'http://example.test/robots.txt',
      'https://example.test/robots.txt',
      'https://example.test/private',
    ]);
  });

  it('refuses a page or a robots.txt that a redirect moved to another site, and accepts www', async () => {
    const h = harness({
      'https://a.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      'https://a.test/moved': [{ status: 200, body: GOOD }],
      'https://www.b.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      'https://www.b.test/ok': [{ status: 200, body: GOOD }],
    });
    const base = h.options.transport;
    const options = { ...h.options, transport: async (url: string) => {
      const page = await base(url);
      if (url === 'https://a.test/moved') return { ...page, url: 'https://elsewhere.test/landing' };
      if (url.startsWith('https://www.b.test')) return { ...page, url: url.replace('www.', '') };
      return page;
    } };
    const fetcher = createAntiBotFetcher(options);
    expect(await fetcher.fetchHtml('https://a.test/moved')).toBeNull();
    expect(await fetcher.fetchHtml('https://www.b.test/ok')).toBe(GOOD);
    expect(sameSiteAfterRedirect('https://a.test/x', 'https://sub.a.test/x')).toBe(false);
  });

  it('applies the robots.txt of the origin a redirect lands on, for the path it lands on', async () => {
    const pages = {
      'http://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nAllow: /' }],
      'http://example.test/private': [{ status: 200, body: GOOD }],
      'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /private' }],
      'http://example.test/public': [{ status: 200, body: GOOD }],
    };
    const h = harness(pages);
    const base = h.options.transport;
    const options = { ...h.options, transport: async (url: string) => {
      const page = await base(url);
      if (url === 'http://example.test/private') return { ...page, url: 'https://example.test/private' };
      if (url === 'http://example.test/public') return { ...page, url: 'https://example.test/public' };
      return page;
    } };
    const fetcher = createAntiBotFetcher(options);
    expect(await fetcher.fetchHtml('http://example.test/private')).toBeNull();
    expect(await fetcher.fetchHtml('http://example.test/public')).toBe(GOOD);
    expect(h.calls.map((c) => c.url)).toEqual([
      'http://example.test/robots.txt',
      'http://example.test/private',
      'https://example.test/robots.txt',
      'http://example.test/public',
    ]);
    expect(fetcher.stats.robotsBlocked).toBe(1);
    expect(sameOrigin('http://example.test/a', 'https://example.test/a')).toBe(false);
    expect(sameOrigin('https://example.test/a', 'https://example.test:8443/a')).toBe(false);
    expect(sameOrigin('https://example.test/a', 'https://example.test/b')).toBe(true);
  });

  it('refuses when the landing origin has a robots.txt that cannot be read', async () => {
    const h = harness({
      'http://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      'http://example.test/x': [{ status: 200, body: GOOD }],
      'https://example.test/robots.txt': [{ status: 200, body: CHALLENGE }],
    });
    const base = h.options.transport;
    const fetcher = createAntiBotFetcher({ ...h.options, transport: async (url: string) => {
      const page = await base(url);
      return url === 'http://example.test/x' ? { ...page, url: 'https://example.test/x' } : page;
    } });
    expect(await fetcher.fetchHtml('http://example.test/x')).toBeNull();
  });

  function fakeBrowser(script: (page: any) => void) {
    const handlers: Array<(answer: any) => void> = [];
    let html = '';
    const frame = {};
    const emit = (status: number, url: string) => handlers.forEach((handler) => handler({
      status: () => status, url: () => url, frame: () => frame, request: () => ({ isNavigationRequest: () => true }),
    }));
    const page: any = {
      on: (_event: string, handler: any) => handlers.push(handler),
      mainFrame: () => frame,
      content: async () => html,
      waitForTimeout: async () => { page.onWait?.(); },
      url: () => page.currentUrl,
      evaluate: async () => '',
      close: async () => {},
      setHtml: (value: string) => { html = value; },
      emit,
    };
    script(page);
    const browser = { newContext: async () => ({ addInitScript: async () => {}, newPage: async () => page, close: async () => {} }), close: async () => {}, version: () => '140.0.0' };
    return { launch: async () => browser, page };
  }
  const robotsOk = { 'https://example.test/robots.txt': [{ status: 200, body: 'User-agent: *' }] };

  it('takes the status of the reload that produced the body: 403 challenge then 404 is a 404', async () => {
    const { launch } = fakeBrowser((page) => {
      page.currentUrl = 'https://example.test/x';
      page.goto = async (url: string) => {
        page.currentUrl = url;
        page.setHtml(url.endsWith('robots.txt') ? 'User-agent: *' : CHALLENGE);
        page.emit(url.endsWith('robots.txt') ? 200 : 403, url);
        return { status: () => (url.endsWith('robots.txt') ? 200 : 403) };
      };
      page.reload = async () => { page.setHtml(GOOD); page.emit(404, page.currentUrl); return { status: () => 404 }; };
    });
    const fetcher = createAntiBotFetcher({ step: 'browser', launch, sleep: async () => {}, log: () => {} } as any);
    expect(await fetcher.fetchHtml('https://example.test/x')).toBeNull();
  });

  it('accepts a challenge that cleared in place (its own 403 is the only response) and a reload that answers 200', async () => {
    const inPlace = fakeBrowser((page) => {
      page.goto = async (url: string) => {
        page.currentUrl = url;
        const robots = url.endsWith('robots.txt');
        page.setHtml(robots ? 'User-agent: *' : CHALLENGE);
        page.emit(robots ? 200 : 403, url);
        if (!robots) page.onWait = () => page.setHtml(GOOD);
        return { status: () => (robots ? 200 : 403) };
      };
    });
    const first = createAntiBotFetcher({ step: 'browser', launch: inPlace.launch, sleep: async () => {}, log: () => {} } as any);
    expect(await first.fetchHtml('https://example.test/x')).toBe(GOOD);

    const reloaded = fakeBrowser((page) => {
      page.goto = async (url: string) => {
        page.currentUrl = url;
        const robots = url.endsWith('robots.txt');
        page.setHtml(robots ? 'User-agent: *' : CHALLENGE);
        page.emit(robots ? 200 : 403, url);
        return { status: () => (robots ? 200 : 403) };
      };
      page.reload = async () => { page.setHtml(GOOD); page.emit(200, page.currentUrl); return { status: () => 200 }; };
    });
    const second = createAntiBotFetcher({ step: 'browser', launch: reloaded.launch, sleep: async () => {}, log: () => {} } as any);
    expect(await second.fetchHtml('https://example.test/x')).toBe(GOOD);
  });
});

describe('stealth patches', () => {
  it('cover the signals of a stock headless Chromium', () => {
    for (const marker of ['webdriver', 'languages', 'plugins', 'window.chrome', 'permissions']) {
      expect(STEALTH_INIT_SCRIPT).toContain(marker);
    }
    expect(() => new Function(STEALTH_INIT_SCRIPT)).not.toThrow();
  });
});
