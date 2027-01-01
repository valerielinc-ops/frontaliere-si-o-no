import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  OERLIKON_KEY,
  OERLIKON_COMPANY_NAME,
  isOerlikonJob,
  isTrustedDomain,
  buildOerlikonJobUrl,
  fetchAllOerlikonJobs,
} from '../scripts/lib/oerlikon-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Oerlikon crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(OERLIKON_KEY).toBe('oerlikon');
    expect(OERLIKON_COMPANY_NAME).toBe('Oerlikon');
  });

  // ── isCompanyJob ──
  describe('isOerlikonJob', () => {
    it('matches by companyKey', () => {
      expect(isOerlikonJob({ companyKey: 'oerlikon' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isOerlikonJob({ company: 'Oerlikon' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isOerlikonJob({ url: 'https://oerlikon.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isOerlikonJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isOerlikonJob(null)).toBe(false);
      expect(isOerlikonJob(undefined)).toBe(false);
      expect(isOerlikonJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://oerlikon.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.oerlikon.com/job/456')).toBe(true);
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
      expect(slugify('Developer oerlikon ch')).toBe('developer-oerlikon-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  it('decodes an HTML-escaped SuccessFactors URL title once', () => {
    expect(buildOerlikonJobUrl('Research&amp;Development-&apos;Team', '12345'))
      .toBe("https://careers.oerlikon.com/job/Research&Development-'Team/12345-en_US");
  });

  // ── Sede svizzera ──
  describe('sede di un annuncio con piu\' luoghi', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    // Righe con la forma reale dell'API (31-12-2026): ogni luogo chiude col paese ISO-3 e uno spazio.
    async function crawl(rows: Array<{ id: number; title: string; places?: string[] }>) {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
        const url = String((input as { url?: string })?.url ?? input);
        if (!url.includes('/services/recruiting/v1/jobs')) return new Response('<html></html>', { status: 200 });
        return new Response(JSON.stringify({
          totalJobs: rows.length,
          jobSearchResult: rows.map(({ id, title, places }) => ({
            response: { id, unifiedStandardTitle: title, urlTitle: title.replace(/ /g, '-'), jobLocationShort: places },
          })),
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }));
      return fetchAllOerlikonJobs();
    }

    it('pubblica la sede CHE anche quando non e\' la prima', async () => {
      const [job] = await crawl([{ id: 104785, title: 'Marketing Coordinator', places: ['München, DEU ', 'Pfäffikon, SZ, CHE '] }]);
      expect(job).toMatchObject({ location: 'Pfäffikon, SZ', addressLocality: 'Pfäffikon, SZ', canton: 'SZ' });
    });

    it('non cambia gli annunci con la sede svizzera al primo posto', async () => {
      const jobs = await crawl([
        { id: 105619, title: 'Process Owner', places: ['Pfäffikon, SZ, CHE ', 'Warsaw, POL '] },
        { id: 105595, title: 'Audit Specialist', places: ['Mendrisio, TI, CHE '] },
        { id: 104915, title: 'Project Manager', places: ['Wohlen, CHE '] },
      ]);
      expect(jobs.map(({ location, canton }) => [location, canton])).toEqual([['Pfäffikon, SZ', 'SZ'], ['Mendrisio, TI', 'TI'], ['Wohlen', 'AG']]);
    });

    it('esclude l\'annuncio che dichiara solo sedi estere', async () => {
      const jobs = await crawl([
        { id: 1, title: 'Head of AI', places: ['Brugherio, ITA ', 'Garching, DEU '] },
        { id: 2, title: 'Project Manager', places: ['Wohlen, CHE '] },
      ]);
      expect(jobs.map(({ title }) => title)).toEqual(['Project Manager']);
    });

    it('usa la sede aziendale solo se la fonte non dichiara alcun luogo', async () => {
      const [job] = await crawl([{ id: 3, title: 'Engineer' }]);
      expect(job.location).toBeTruthy();
      expect(job.addressCountry).toBe('CH');
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    // A minimal valid job for reference
    const validJob = {
      id: 'oerlikon-abc123',
      slug: 'test-position-oerlikon-ch',
      slugByLocale: { en: 'test-position-oerlikon-ch' },
      company: 'Oerlikon',
      companyKey: 'oerlikon',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://oerlikon.com/jobs/test',
      source: 'Oerlikon Dedicated Parser',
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
      expect(validJob.id).toMatch(/^oerlikon-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
