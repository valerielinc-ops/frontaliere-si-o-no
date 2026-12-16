import { describe, it, expect } from 'vitest';
import {
  VISILABGROUP_CH_KEY,
  VISILABGROUP_CH_COMPANY_NAME,
  isVisilabgroupChJob,
  isTrustedDomain,
} from '../scripts/lib/visilabgroup-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('VisilabGroup SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(VISILABGROUP_CH_KEY).toBe('visilabgroup-ch');
    expect(VISILABGROUP_CH_COMPANY_NAME).toBe('VisilabGroup SA');
  });

  // ── isCompanyJob ──
  describe('isVisilabgroupChJob', () => {
    it('matches by companyKey', () => {
      expect(isVisilabgroupChJob({ companyKey: 'visilabgroup-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isVisilabgroupChJob({ company: 'VisilabGroup SA' })).toBe(true);
    });

    it('matches the VisilabGroup tenant URL', () => {
      expect(isVisilabgroupChJob({ url: 'https://www.careers-page.com/visilabgroup/job/123' })).toBe(true);
    });

    it('rejects a different tenant on the shared careers-page domain', () => {
      expect(isVisilabgroupChJob({
        companyKey: 'other',
        company: 'Other Employer',
        url: 'https://www.careers-page.com/other-employer/job/1',
      })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isVisilabgroupChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isVisilabgroupChJob(null)).toBe(false);
      expect(isVisilabgroupChJob(undefined)).toBe(false);
      expect(isVisilabgroupChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://careers-page.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.careers-page.com/job/456')).toBe(true);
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
      expect(slugify('Developer visilabgroup-ch ch')).toBe('developer-visilabgroup-ch-ch');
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
      id: 'visilabgroup-ch-abc123',
      slug: 'test-position-visilabgroup-ch-ch',
      slugByLocale: { en: 'test-position-visilabgroup-ch-ch' },
      company: 'VisilabGroup SA',
      companyKey: 'visilabgroup-ch',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://careers-page.com/jobs/test',
      source: 'VisilabGroup SA Dedicated Parser',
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
      expect(validJob.id).toMatch(/^visilabgroup-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
