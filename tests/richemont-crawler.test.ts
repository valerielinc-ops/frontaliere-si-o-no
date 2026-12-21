import { JSDOM } from 'jsdom';
import { afterEach, describe, it, expect, vi } from 'vitest';

const runtimeState = vi.hoisted(() => {
  return {
    scenario: 'none' as 'none' | 'partial-listing' | 'listing-failure' | 'detail-failure' | 'structured-detail' | 'over-total-empty' | 'discovery-error' | 'foreign-listing' | 'rate-limited' | 'native-markup',
    calls: 0,
    requests: [] as { url: string, at: number }[],
  };
});

vi.mock('../scripts/lib/ats-clients/playwright-runtime.mjs', () => {
  const evaluate = async () => {
    if (runtimeState.scenario === 'foreign-listing') {
      return { rows: [{ id: 'jr1', location: 'Paris, FR' }], total: 1284 };
    }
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
  const context = {
    route: vi.fn(),
    newPage: async () => {
      let dom: JSDOM;
      return {
        setContent: async (html: string) => {
          if (runtimeState.scenario !== 'native-markup') return;
          dom?.window.close();
          dom = new JSDOM(html, { runScripts: 'outside-only' });
          Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
            get() { return this.textContent; },
          });
        },
        evaluate: async (fn: (...args: never[]) => unknown, arg?: unknown) => {
          if (runtimeState.scenario !== 'native-markup') return evaluate();
          return dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`);
        },
      };
    },
    request: {
      get: async (url: string) => {
        runtimeState.requests.push({ url, at: Date.now() });
        const robots = url.endsWith('/robots.txt');
        if (!robots) runtimeState.calls++;
        let status = 200;
        if (!robots && runtimeState.scenario === 'listing-failure') status = 503;
        if (!robots && runtimeState.scenario === 'rate-limited') status = 429;
        return {
          status: () => status,
          text: async () => {
            if (robots) return 'User-agent: *\nAllow: /';
            if (runtimeState.scenario !== 'native-markup') return '<html></html>';
            if (url.includes('?')) {
              const cards = ['Le Brassus', 'Le Sentier', 'Glovelier', 'Buttes', 'Geneva'].map((site, i) => `
                <div class="card card-job" data-id="jr${i}">
                  <h3 class="card-title"><a href="/en/jobs/jr${i}/synthetic-role/">Synthetic role</a></h3>
                  <ul class="job-meta"><li>Maison example</li><li>Workshop</li><li>${site}, CH</li></ul>
                </div>`);
              return `${cards.join('')}<p>Displaying <strong>1</strong> to <strong>5</strong> of <strong>5</strong> matching jobs</p>`;
            }
            const paragraph = 'Assemble the sample components and document any variation in the fictional workshop. ';
            return `<main><div class="job-detail">
              <article class="cms-content">
                <p>${paragraph.repeat(5)}</p><ul><li>Record each measurement in the sample register.</li></ul>
              </article>
              <aside class="related-jobs">Unrelated posting</aside>
            </div></main>`;
          },
          dispose: vi.fn(),
        };
      },
    },
  };
  return {
    createBrowser: async () => ({ newContext: async () => context }),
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
    const times = runtimeState.requests.map(({ at }) => at);
    expect(times.slice(1).every((at, i) => at - times[i] >= 2_000)).toBe(true);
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

  it('fails closed when the portal returns a worldwide listing', async () => {
    runtimeState.scenario = 'foreign-listing';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('did not honour the Switzerland filter');
    await advance();
    await rejection;
    expect(runtimeState.calls).toBe(1);
  });

  it('waits ten minutes after HTTP 429 and stops after a second rejection', async () => {
    runtimeState.scenario = 'rate-limited';
    const { result, advance } = fetchWithFakeTime();
    const rejection = expect(result).rejects.toThrow('HTTP 429 after cooldown');
    await advance();
    await rejection;
    expect(runtimeState.requests).toHaveLength(3);
    const [robots, listing, retry] = runtimeState.requests;
    expect(robots.url).toMatch(/robots\.txt$/);
    expect(listing.at - robots.at).toBe(2_000);
    expect(retry.at - listing.at).toBe(600_000);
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
