import { JSDOM } from 'jsdom';
import { afterEach, describe, it, expect, vi } from 'vitest';

const runtimeState = vi.hoisted(() => {
  return {
    scenario: 'none' as 'none' | 'partial-listing' | 'listing-failure' | 'detail-failure' | 'structured-detail' | 'over-total-empty' | 'discovery-error' | 'rate-limited' | 'native-markup' | 'global-markup' | 'repeated-page' | 'missing-country' | 'browser-detail' | 'browser-shell' | 'detail-rate-limited' | 'paginated',
    calls: 0,
    requests: [] as { url: string, at: number }[],
    navigation: [] as string[],
    allowedResources: [] as string[],
    blockedResources: [] as string[],
    browserAgents: [] as string[],
    documentAgents: [] as string[],
    rateLimitBrowserDetail: false,
    rateLimitScript: false,
    robotsDelaySeconds: 0,
  };
});

vi.mock('../scripts/lib/ats-clients/playwright-runtime.mjs', () => {
  const evaluate = async () => {
    if (runtimeState.scenario === 'rate-limited') return { rows: [], total: 0 };
    if (runtimeState.scenario === 'partial-listing') {
      return {
        rows: [{ id: 'jr1', title: 'Role', href: '/en/jobs/jr1/', maison: 'Cartier', department: 'IT', location: 'Geneva, CH' }],
        total: 3,
      };
    }
    if (runtimeState.scenario === 'detail-failure') {
      if (runtimeState.calls === 1) {
        return {
          rows: [{ id: 'jr1', title: 'Role', href: '/en/jobs/jr1/', maison: 'Cartier', department: 'IT', location: 'Geneva, CH' }],
          total: 1,
        };
      }
      return '';
    }
    if (runtimeState.scenario === 'structured-detail') {
      if (runtimeState.calls === 1) {
        return {
          rows: [{ id: 'jr1', title: 'Role', href: '/en/jobs/jr1/', maison: 'Cartier', department: 'IT', location: 'Le Brassus, CH' }],
          total: 1,
        };
      }
      return '';
    }
    if (runtimeState.scenario === 'over-total-empty') {
      if (runtimeState.calls === 1) {
        return {
          rows: Array.from({ length: 50 }, (_, index) => ({
            id: `jr${index + 1}`,
            title: `Role ${index + 1}`,
            href: `/en/jobs/jr${index + 1}/`,
            maison: 'Cartier',
            department: 'IT',
            location: 'Geneva, CH',
          })),
          total: null,
        };
      }
      return { rows: [], total: 10 };
    }
    if (runtimeState.scenario === 'discovery-error') {
      if (runtimeState.calls === 1) {
        return {
          rows: Array.from({ length: 50 }, (_, index) => ({
            id: `jr${index + 1}`,
            title: `Role ${index + 1}`,
            href: `/en/jobs/jr${index + 1}/`,
            maison: 'Cartier',
            department: 'IT',
            location: 'Geneva, CH',
          })),
          total: null,
        };
      }
      throw new Error('evaluate failed');
    }
    throw new Error('unexpected Richemont runtime call');
  };
  const useMarkup = () => ['native-markup', 'global-markup', 'repeated-page', 'missing-country', 'browser-detail', 'browser-shell', 'detail-rate-limited', 'paginated'].includes(runtimeState.scenario);
  const contentFor = (url: string, browser = false) => {
    const robots = url.endsWith('/robots.txt');
    if (robots) return `User-agent: *\nAllow: /\nCrawl-delay: ${runtimeState.robotsDelaySeconds}`;
    if (!useMarkup()) return '<html></html>';
    if (url.includes('?')) {
      const switzerland = ['Le Brassus, CH', 'Le Sentier, CH', 'Glovelier, CH', 'Buttes, CH', 'Geneva, CH'];
      const native = ['native-markup', 'browser-detail', 'browser-shell', 'detail-rate-limited'].includes(runtimeState.scenario);
      const paginated = ['repeated-page', 'paginated'].includes(runtimeState.scenario);
      const second = runtimeState.scenario === 'paginated' && new URL(url).searchParams.has('page');
      const locations = native ? switzerland : paginated ? Array.from({ length: second ? 1 : 50 }, () => 'Geneva, CH')
        : [runtimeState.scenario === 'missing-country' ? 'Unknown' : 'Paris, FR', ...switzerland.slice(0, 2)];
      const start = second ? 51 : 1;
      const end = start + locations.length - 1;
      const total = paginated ? 51 : locations.length;
      const cards = locations.map((location, i) => `
        <div class="card card-job" data-id="jr${start + i}">
          <h3 class="card-title"><a href="/en/jobs/jr${start + i}/synthetic-role/">Synthetic role</a></h3>
          <ul class="job-meta"><li>Maison example</li><li>Workshop</li><li>${location}</li></ul>
        </div>`);
      return `<div id="js-job-search-results" data-results="${total}">${cards.join('')}</div>
        <p>Displaying <strong>${start}</strong> to <strong>${end}</strong> of <strong>${total}</strong> matching jobs</p>`;
    }
    if (!browser && runtimeState.scenario === 'browser-detail') return '<main>Loading</main>';
    if (!browser && runtimeState.scenario === 'browser-shell') return '<div class="job-detail"><div class="cms-content"></div></div>';
    const paragraph = 'Assemble the sample components and document any variation in the fictional workshop. ';
    return `<main><div class="job-detail">
      <article class="cms-content">
        <p>${paragraph.repeat(5)}</p><ul><li>Record each measurement in the sample register.</li></ul>
      </article>
      <aside class="related-jobs">Unrelated posting</aside>
    </div></main>`;
  };
  const statusFor = (url: string, browser = false) => {
    runtimeState.requests.push({ url, at: Date.now() });
    if (url.endsWith('/robots.txt')) return 200;
    runtimeState.calls++;
    if (runtimeState.scenario === 'listing-failure') return 503;
    if (runtimeState.scenario === 'rate-limited' || (runtimeState.scenario === 'detail-rate-limited' && !url.includes('?'))) return 429;
    if (browser && runtimeState.rateLimitBrowserDetail && !url.includes('?')) return 429;
    if (runtimeState.scenario === 'detail-failure' && !url.includes('?')) return 404;
    return 200;
  };
  type Route = {
    request: () => { url: () => string; resourceType: () => string };
    abort: () => void;
    continue: () => void;
  };
  type Response = { url: () => string; status: () => number };
  const context = {
    newPage: async () => {
      let dom: JSDOM;
      let html = '';
      let handleRoute: (route: Route) => void | Promise<void>;
      let onResponse: (response: Response) => void;
      function setContent(value: string) {
        html = value;
        if (!useMarkup()) return;
        dom?.window.close();
        dom = new JSDOM(html, { runScripts: 'outside-only' });
        Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
      }
      return {
        route: async (_glob: string, handler: (route: Route) => void | Promise<void>) => { handleRoute = handler; },
        on: (_event: string, handler: (response: Response) => void) => { onResponse = handler; },
        goto: async (url: string) => {
          runtimeState.navigation.push(url);
          let status = 0;
          const respond = () => ({ url: () => url, status: () => status });
          await handleRoute({ request: () => ({ url: () => url, resourceType: () => 'document' }),
            abort: vi.fn(),
            continue: () => {
              status = statusFor(url, true);
              onResponse(respond());
            } });
          if (runtimeState.scenario === 'native-markup') {
            const resources = [
              ['https://careers.richemont.com/a.js', 'script'],
              ['https://careers.richemont.com/data', 'xhr'],
              ['https://careers.richemont.com/logo.png', 'image'],
              ['https://analytics.example.com/tag.js', 'script'],
            ];
            await Promise.all(resources.map(([resource, type]) =>
              handleRoute({ request: () => ({ url: () => resource, resourceType: () => type }),
                abort: () => runtimeState.blockedResources.push(resource),
                continue: () => {
                  runtimeState.allowedResources.push(resource);
                  const resourceStatus = statusFor(resource, true);
                  onResponse({ url: () => resource, status: () => runtimeState.rateLimitScript && type === 'script' ? 429 : resourceStatus });
                } })));
          }
          setContent(contentFor(url, true));
          return respond();
        },
        setContent: async (value: string) => setContent(value),
        content: async () => html,
        waitForSelector: async () => {},
        waitForFunction: async () => {},
        close: async () => dom?.window.close(),
        evaluate: async (fn: (...args: never[]) => unknown, arg?: unknown) => {
          if (!useMarkup()) return evaluate();
          return dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`);
        },
      };
    },
    request: {
      get: async (url: string, options: { headers: Record<string, string> }) => {
        runtimeState.documentAgents.push(options.headers['User-Agent']);
        const status = statusFor(url);
        return { status: () => status, text: async () => contentFor(url), dispose: vi.fn() };
      },
    },
  };
  return {
    createBrowser: async () => ({
      newContext: async ({ userAgent }: { userAgent?: string }) => {
        if (userAgent) runtimeState.browserAgents.push(userAgent);
        return context;
      },
    }),
    closeAll: vi.fn(),
  };
});

const fetchWithFakeTime = () => {
  vi.useFakeTimers();
  const result = fetchAllRichemontJobs();
  return { result, advance: () => vi.runAllTimersAsync() };
};

// The parser tests exercise the Playwright/listing contract and pure job
// helpers. The structured-detail scenario returns one controlled exact
// JobPosting record; mocking the extractor keeps this scoped sparse-checkout
// test independent of the optional postal snapshot used by the generic
// prospector extractor.
vi.mock('../scripts/lib/prospector/extract.mjs', () => ({
  extractJsonLd: (_html: string, url: string) => runtimeState.scenario === 'structured-detail'
    ? [{
      title: 'Role',
      url,
      urlExplicit: true,
      description: 'This source-backed vacancy description contains the responsibilities, requirements, working context, and application details published by the employer. '.repeat(8),
    }]
    : [],
}));

vi.mock('../scripts/lib/crawler-template.mjs', async () => {
  const { slugify } = await import('../scripts/lib/slugify.mjs');
  const { normalizeDescriptionBullets } = await import('../scripts/lib/description-artifacts.mjs');
  return {
    slugify,
    stripHtml: (html = '') => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    normalizeDescriptionSpace: (value = '') => String(value || '')
      .replace(/[ \t]+/g, ' ')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    normalizeDescriptionBullets,
  };
});

import {
  RICHEMONT_KEY,
  RICHEMONT_COMPANY_NAME,
  isRichemontJob,
  isTrustedDomain,
  fetchAllRichemontJobs,
  buildJobDescription,
  detectRichemontSourceLang,
} from '../scripts/lib/richemont-job-parser.mjs';
import { slugify } from '../scripts/lib/slugify.mjs';

afterEach(() => {
  runtimeState.scenario = 'none';
  runtimeState.calls = 0;
  runtimeState.requests.length = 0;
  runtimeState.navigation.length = 0;
  runtimeState.allowedResources.length = 0;
  runtimeState.blockedResources.length = 0;
  runtimeState.browserAgents.length = 0;
  runtimeState.documentAgents.length = 0;
  runtimeState.rateLimitBrowserDetail = false;
  runtimeState.rateLimitScript = false;
  runtimeState.robotsDelaySeconds = 0;
  vi.useRealTimers();
});

describe('Richemont crawler parser', () => {
  it('fails closed when pagination ends before the declared listing total', async () => {
    runtimeState.scenario = 'partial-listing';

    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toMatchObject({
      specListingFailure: true,
      specDiscoveredCount: 1,
    });
    await advance();
    await rejection;
    expect(runtimeState.calls).toBe(1);
  });

  it('fails closed when any listed detail page has no readable vacancy body', async () => {
    runtimeState.scenario = 'detail-failure';

    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toMatchObject({
      specDiscoveredCount: 1,
      specDetailDrop: { candidates: 1, gone: 0, rejected: 1 },
    });
    await advance();
    await rejection;
    expect(runtimeState.calls).toBe(2);
  });

  it('uses an exact JobPosting body when the rendered detail markup is unavailable', async () => {
    runtimeState.scenario = 'structured-detail';

    const { result, advance } = fetchWithFakeTime();
    await advance();
    const jobs = await result;

    expect(jobs).toHaveLength(1);
    expect(jobs[0].description).toContain('source-backed vacancy description');
    expect(jobs[0]).toMatchObject({ location: 'Le Brassus', canton: 'VD', addressRegion: 'VD' });
    expect(runtimeState.calls).toBe(2);
  });

  it('extracts the native vacancy article and resolves each canton from its listed locality', async () => {
    runtimeState.scenario = 'native-markup';
    const { result, advance } = fetchWithFakeTime();
    await advance();
    const jobs = await result;
    expect(jobs.map(({ location, canton }) => [location, canton])).toEqual([
      ['Le Brassus', 'VD'], ['Le Sentier', 'VD'], ['Glovelier', 'JU'], ['Buttes', 'NE'], ['Geneva', 'GE'],
    ]);
    expect(jobs[0].description).toContain('• Record each measurement');
    expect(jobs[0].description).not.toContain('Unrelated posting');
    expect(runtimeState.navigation).toHaveLength(1);
    expect(runtimeState.browserAgents).toEqual([
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    ]);
    expect(new Set(runtimeState.documentAgents)).toEqual(
      new Set(['FrontaliereTicino-Bot/1.0 (+https://frontaliereticino.ch/bot)']),
    );
    expect(runtimeState.allowedResources).toEqual(['https://careers.richemont.com/a.js', 'https://careers.richemont.com/data']);
    expect(runtimeState.blockedResources).toEqual(['https://careers.richemont.com/logo.png', 'https://analytics.example.com/tag.js']);
    const times = runtimeState.requests.map(({ at }) => at);
    expect(times.slice(1).every((at, i) => at - times[i] >= 2_000)).toBe(true);
  });

  it.each([0, 3])('spaces concurrent same-origin script and XHR with robots delay %s seconds', async (delay) => {
    runtimeState.scenario = 'native-markup';
    runtimeState.robotsDelaySeconds = delay;
    const { result, advance } = fetchWithFakeTime();
    await Promise.all([expect(result).resolves.toHaveLength(5), advance()]);
    const [, document, script, xhr, detail] = runtimeState.requests;
    const interval = Math.max(2_000, delay * 1_000);
    expect(new URL(script.url).pathname).toBe('/a.js');
    expect(new URL(xhr.url).pathname).toBe('/data');
    expect(script.at - document.at).toBeGreaterThanOrEqual(interval);
    expect(xhr.at - script.at).toBeGreaterThanOrEqual(interval);
    expect(detail.at - xhr.at).toBeGreaterThanOrEqual(interval);
  });

  it('cancels a queued same-origin XHR when a script returns HTTP 429', async () => {
    runtimeState.scenario = 'native-markup';
    runtimeState.rateLimitScript = true;
    const { result, advance } = fetchWithFakeTime();
    await Promise.all([expect(result).rejects.toThrow('HTTP 429; stopping the crawl'), advance()]);
    expect(runtimeState.allowedResources).toEqual(['https://careers.richemont.com/a.js']);
    expect(runtimeState.blockedResources).toContain('https://careers.richemont.com/data');
    expect(runtimeState.requests).toHaveLength(3);
  });

  it('fails closed when the listing returns a server error twice', async () => {
    runtimeState.scenario = 'listing-failure';
    vi.useFakeTimers();
    const rejection = expect(fetchAllRichemontJobs()).rejects.toMatchObject({
      specListingFailure: true,
      specDiscoveredCount: 0,
    });
    await vi.runAllTimersAsync();

    await rejection;
    expect(runtimeState.calls).toBe(2);
  });

  it('rejects a rendered worldwide listing before requesting details', async () => {
    runtimeState.scenario = 'global-markup';
    const { result, advance } = fetchWithFakeTime();
    const rejected = expect(result).rejects.toThrow('did not honour the Switzerland filter');
    await advance();
    await rejected;
    expect(runtimeState.requests).toHaveLength(2);
  });

  it('uses browser navigation for details when a GET has no body', async () => {
    runtimeState.scenario = 'browser-detail';
    const { result, advance } = fetchWithFakeTime();
    await advance();
    expect(await result).toHaveLength(5);
    expect(runtimeState.navigation).toHaveLength(6);
    expect(runtimeState.requests).toHaveLength(12);
  });

  it('uses the rendered article when the GET contains an empty CMS shell', async () => {
    runtimeState.scenario = 'browser-shell';
    const { result, advance } = fetchWithFakeTime();
    await Promise.all([expect(result).resolves.toHaveLength(5), advance()]);
    const jobs = await result;
    expect(jobs[0].description.length).toBeGreaterThan(200);
    expect(jobs[0].description).toContain('Record each measurement in the sample register.');
    expect(runtimeState.navigation.slice(1)).toEqual(jobs.map(job => job.url));
    const times = runtimeState.requests.map(({ at }) => at);
    expect(times.slice(1).every((at, index) => at - times[index] >= 2_000)).toBe(true);
  });

  it('navigates both listing pages before fetching any details', async () => {
    runtimeState.scenario = 'paginated';
    const { result, advance } = fetchWithFakeTime();
    await advance();
    expect(await result).toHaveLength(51);
    expect(runtimeState.navigation.map(url => new URL(url).searchParams.get('page'))).toEqual([null, '2']);
    expect(runtimeState.requests[3].url).toContain('/jr1/');
  });

  it('fails closed before enrichment when the server repeats page one', async () => {
    runtimeState.scenario = 'repeated-page';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toMatchObject({
      specListingFailure: true,
      specDiscoveredCount: 50,
      message: expect.stringContaining('did not advance'),
    });
    await advance();
    await rejection;
    expect(runtimeState.calls).toBe(2);
  });

  it('fails closed rather than assuming a card without a country is foreign', async () => {
    runtimeState.scenario = 'missing-country';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('without ID, URL, title or country');
    await advance();
    await rejection;
    expect(runtimeState.calls).toBe(1);
  });

  it('stops at the first HTTP 429 on the browser listing', async () => {
    runtimeState.scenario = 'rate-limited';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('HTTP 429; stopping the crawl');
    await advance();
    await rejection;
    expect(runtimeState.requests).toHaveLength(2);
    const [robots, listing] = runtimeState.requests;
    expect(robots.url).toMatch(/robots\.txt$/);
    expect(listing.at - robots.at).toBe(2_000);
  });

  it('stops without trying the browser when a detail GET returns HTTP 429', async () => {
    runtimeState.scenario = 'detail-rate-limited';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('HTTP 429; stopping the crawl');
    await advance();
    await rejection;
    expect(runtimeState.requests).toHaveLength(3);
    expect(runtimeState.navigation).toHaveLength(1);
  });

  it('stops all remaining details on HTTP 429 from the browser fallback', async () => {
    runtimeState.scenario = 'browser-shell';
    runtimeState.rateLimitBrowserDetail = true;
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('HTTP 429; stopping the crawl');
    await advance();
    await rejection;
    expect(runtimeState.requests).toHaveLength(4);
    const [, , get, navigation] = runtimeState.requests;
    expect(navigation.url).toBe(get.url);
    expect(navigation.at - get.at).toBe(2_000);
  });

  it('fails closed when an empty page reveals a lower declared listing total', async () => {
    runtimeState.scenario = 'over-total-empty';
    vi.useFakeTimers();
    const rejection = expect(fetchAllRichemontJobs()).rejects.toMatchObject({
      specListingFailure: true,
      specDiscoveredCount: 50,
    });
    await vi.runAllTimersAsync();

    await rejection;
    expect(runtimeState.calls).toBe(2);
  });

  it('rethrows an unclassified discovery error after a non-empty prefix', async () => {
    runtimeState.scenario = 'discovery-error';
    vi.useFakeTimers();
    const rejection = expect(fetchAllRichemontJobs()).rejects.toThrow('evaluate failed');
    await vi.runAllTimersAsync();

    await rejection;
    expect(runtimeState.calls).toBe(2);
  });

  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(RICHEMONT_KEY).toBe('richemont');
    expect(RICHEMONT_COMPANY_NAME).toBe('Richemont');
  });

  // ── isCompanyJob ──
  describe('isRichemontJob', () => {
    it('matches by companyKey', () => {
      expect(isRichemontJob({ companyKey: 'richemont' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isRichemontJob({ company: 'Richemont' })).toBe(true);
    });

    it('matches by Maison name (Jaeger-LeCoultre)', () => {
      expect(isRichemontJob({ company: 'Jaeger-LeCoultre' })).toBe(true);
    });

    it('matches by Maison name (Cartier)', () => {
      expect(isRichemontJob({ company: 'Cartier Manufacture' })).toBe(true);
    });

    it('matches by Maison name (IWC)', () => {
      expect(isRichemontJob({ company: 'IWC Schaffhausen' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isRichemontJob({ url: 'https://richemont.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isRichemontJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isRichemontJob(null)).toBe(false);
      expect(isRichemontJob(undefined)).toBe(false);
      expect(isRichemontJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://richemont.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.richemont.com/job/456')).toBe(true);
    });

    it('trusts the Workday tenant backing some Maisons', () => {
      expect(isTrustedDomain('https://richemont.wd3.myworkdayjobs.com/job/X')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  // ── slugify (imported from crawler-template) ──
  describe('slugify', () => {
    it('converts title to URL-safe slug', () => {
      const slug = slugify('Software Engineer (m/f/d)');
      expect(slug).toBe('software-engineer-m-f-d');
    });

    it('strips diacritics', () => {
      expect(slugify('Ingénieur qualité')).toBe('ingenieur-qualite');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Developer richemont ch')).toBe('developer-richemont-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    // A minimal valid job for reference
    const validJob = {
      id: 'richemont-abc123',
      slug: 'test-position-richemont-ch',
      slugByLocale: { en: 'test-position-richemont-ch' },
      company: 'Richemont',
      companyKey: 'richemont',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://richemont.com/jobs/test',
      source: 'Richemont Dedicated Parser (Playwright)',
      sourceLang: 'en',
      crawledAt: new Date().toISOString(),
    };

    it('has all required fields', () => {
      const required = [
        'id', 'slug', 'slugByLocale', 'company', 'companyKey',
        'title', 'titleByLocale', 'description', 'descriptionByLocale',
        'location', 'canton', 'url', 'source', 'sourceLang', 'crawledAt',
      ];
      for (const field of required) {
        expect(validJob).toHaveProperty(field);
      }
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^richemont-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });

  // ── buildJobDescription ──
  describe('buildJobDescription', () => {
    const cardFields = {
      title: 'HRIS Learning Intern',
      maison: 'Richemont',
      department: 'Technology',
      locationText: 'Meyrin, CH',
    };

    it('returns rich detail text when ≥200 chars', () => {
      const rich = 'Reference code: JR124659. ' + 'Richemont owns leading luxury Maisons. '.repeat(20);
      const out = buildJobDescription({ ...cardFields, detailText: rich });
      expect(out).toContain('JR124659');
      expect(out.length).toBeGreaterThan(200);
    });

    // Only the posting's own text is published (issue 5253): the card-field
    // template ("{title} Maison: … Open position at Compagnie Financière
    // Richemont …") no longer stands in for a missing body.
    it('returns no text when the detail body is empty', () => {
      expect(buildJobDescription({ ...cardFields, detailText: '' })).toBe('');
    });

    it('returns no text when the detail body is too short', () => {
      expect(buildJobDescription({ ...cardFields, detailText: 'too short' })).toBe('');
    });

    it('collapses runs of spaces and blank lines but keeps the line structure', () => {
      // Formerly asserted `not.toMatch(/\n/)`: the whole body was collapsed
      // into one paragraph, which is why 144/174 Richemont postings had no
      // list at all (audit run 36528331656, no-structured-content).
      const rich = 'Line one.\n\n\n\nLine two.   Excessive    spaces. ' + 'Richemont owns leading luxury Maisons. '.repeat(12);
      const out = buildJobDescription({ ...cardFields, detailText: rich });
      expect(out).not.toMatch(/ {2,}/);
      expect(out).not.toMatch(/\n{3,}/);
      expect(out).toContain('Line one.\n\nLine two. Excessive spaces.');
    });

    // Minimised from the rendered `.job-detail .cms-content` of
    // careers.richemont.com/en/jobs/jr122028/ (2026-09-29): the detail reader
    // prefixes every <li> with "• " and drops the "Similar Jobs" sidebar.
    const RICH_DETAIL = [
      'Reference code: JR122028',
      '',
      'Richemont owns some of the world’s leading luxury goods Maisons, with particular strengths in jewellery, fine watches and premium accessories.',
      '',
      'HOW WILL YOU MAKE AN IMPACT?',
      '',
      '• Integration of Microsoft Exchange and our new acquired email signature solution.',
      '• Review and adapt scripts and automation process around various email related products.',
      '• Build Data Analytics dashboards that reflects usage of various UC products.',
      '',
      'HOW WILL YOU EXPERIENCE SUCESS WITH US?',
      '',
      '• You are fluent in English, French is a plus.',
    ].join('\n');

    it('keeps the posting lists as line-start bullets', () => {
      const out = buildJobDescription({ ...cardFields, detailText: RICH_DETAIL });
      expect(out).toMatch(/^• Integration of Microsoft Exchange/m);
      expect(out).toMatch(/^HOW WILL YOU MAKE AN IMPACT\?$/m);
      expect(out).not.toContain('Similar Jobs');
    });


    it('detects the source language from the vacancy body, not from the title', () => {
      const frenchBody = 'Au sein de notre Maison, vous serez responsable de la coordination des projets et vous travaillerez avec les équipes de production. '
        .repeat(3);
      // English-style title on a French posting: the title used to decide.
      expect(detectRichemontSourceLang({ title: 'Project Manager', detailText: frenchBody })).toBe('fr');
      expect(detectRichemontSourceLang({ title: 'Senior Data Engineer', detailText: RICH_DETAIL })).toBe('en');
    });

    it('falls back to the title language only when no detail body was read', () => {
      expect(detectRichemontSourceLang({ title: 'Responsable logistique pour la Maison', detailText: 'short' }))
        .toBe(detectRichemontSourceLang({ title: 'Responsable logistique pour la Maison' }));
    });

    it('never composes a stand-in text', () => {
      expect(buildJobDescription({})).toBe('');
      expect(buildJobDescription({ title: 'HRIS Learning Intern', maison: 'Cartier', detailText: '' })).not.toContain('Compagnie Financière Richemont');
    });
  });
});
