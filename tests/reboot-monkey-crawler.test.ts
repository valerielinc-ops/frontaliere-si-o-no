import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  REBOOT_MONKEY_KEY,
  REBOOT_MONKEY_COMPANY_NAME,
  isRebootMonkeyJob,
  isTrustedDomain,
  fetchAllRebootMonkeyJobs,
} from '../scripts/lib/reboot-monkey-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Reboot Monkey crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(REBOOT_MONKEY_KEY).toBe('reboot-monkey');
    expect(REBOOT_MONKEY_COMPANY_NAME).toBe('Reboot Monkey');
  });

  // ── isCompanyJob ──
  describe('isRebootMonkeyJob', () => {
    it('matches by companyKey', () => {
      expect(isRebootMonkeyJob({ companyKey: 'reboot-monkey' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isRebootMonkeyJob({ company: 'Reboot Monkey' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isRebootMonkeyJob({ url: 'https://rebootmonkey.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isRebootMonkeyJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isRebootMonkeyJob(null)).toBe(false);
      expect(isRebootMonkeyJob(undefined)).toBe(false);
      expect(isRebootMonkeyJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://rebootmonkey.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.rebootmonkey.com/job/456')).toBe(true);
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
      expect(slugify('Developer reboot-monkey ch')).toBe('developer-reboot-monkey-ch');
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
      id: 'reboot-monkey-abc123',
      slug: 'test-position-reboot-monkey-ch',
      slugByLocale: { en: 'test-position-reboot-monkey-ch' },
      company: 'Reboot Monkey',
      companyKey: 'reboot-monkey',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://rebootmonkey.com/jobs/test',
      source: 'Reboot Monkey Dedicated Parser',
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
      expect(validJob.id).toMatch(/^reboot-monkey-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});

describe('Reboot Monkey public offers', () => {
  const endpoint = 'https://jobs.rebootmonkey.com/api/offers';
  const offer = {
    id: 2483999,
    country_code: 'CH',
    status: 'published',
    title: 'Data Center Technician - Bellinzona',
    city: 'Bellinzona',
    careers_url: 'https://jobs.rebootmonkey.com/o/data-center-technician-switzerland-bellinzona-on-site-1',
    employment_type_code: 'freelance',
    experience_code: 'entry_level',
  };

  afterEach(() => vi.unstubAllGlobals());

  it('uses the new feed and keeps only published primary Swiss offers', async () => {
    const fetch = vi.fn(async (url: string) => url === endpoint
      ? Response.json({ offers: [
        offer,
        { ...offer, id: 2, country_code: 'DE', locations: [{ country_code: 'CH' }] },
        { ...offer, id: 3, status: 'closed' },
      ] })
      : new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetch);

    const jobs = await fetchAllRebootMonkeyJobs();

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      url: offer.careers_url,
      country: 'CH',
      canton: 'TI',
      contract: 'freelance',
      employmentType: 'CONTRACTOR',
      experienceLevel: 'junior',
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([endpoint, offer.careers_url]);
  });

  it('keeps a Swiss vacancy without a city and applies the existing headquarters fallback', async () => {
    const fetch = vi.fn(async (url: string) => url === endpoint
      ? Response.json({ offers: [
        offer,
        { ...offer, id: 2, city: null, careers_url: offer.careers_url + '-2' },
      ] })
      : new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetch);

    const jobs = await fetchAllRebootMonkeyJobs();

    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ location: 'Bellinzona', canton: 'TI' });
    expect(jobs[1]).toMatchObject({ country: 'CH', location: 'Visp', canton: 'VS' });
  });

  it('rejects incomplete Swiss offers before fetching individual vacancies', async () => {
    const fetch = vi.fn(async () => Response.json({
      offers: [offer, { ...offer, id: 2, careers_url: undefined }],
    }));
    vi.stubGlobal('fetch', fetch);

    await expect(fetchAllRebootMonkeyJobs()).rejects.toThrow('incomplete Swiss offer');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
