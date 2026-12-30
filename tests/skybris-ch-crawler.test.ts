import { describe, it, expect } from 'vitest';
import {
  SKYBRIS_CH_KEY,
  SKYBRIS_CH_COMPANY_NAME,
  isSkybrisChJob,
  isTrustedDomain,
} from '../scripts/lib/skybris-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('skybris gmbh crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(SKYBRIS_CH_KEY).toBe('skybris-ch');
    expect(SKYBRIS_CH_COMPANY_NAME).toBe('skybris gmbh');
  });

  // ── isCompanyJob ──
  describe('isSkybrisChJob', () => {
    it('matches by companyKey', () => {
      expect(isSkybrisChJob({ companyKey: 'skybris-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isSkybrisChJob({ company: 'skybris gmbh' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isSkybrisChJob({ url: 'https://skybris.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isSkybrisChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isSkybrisChJob(null)).toBe(false);
      expect(isSkybrisChJob(undefined)).toBe(false);
      expect(isSkybrisChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://skybris.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.skybris.ch/job/456')).toBe(true);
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
      expect(slugify('Developer skybris-ch ch')).toBe('developer-skybris-ch-ch');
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
      id: 'skybris-ch-abc123',
      slug: 'test-position-skybris-ch-ch',
      slugByLocale: { de: 'test-position-skybris-ch-ch' },
      company: 'skybris gmbh',
      companyKey: 'skybris-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://skybris.ch/jobs/test',
      source: 'skybris gmbh Dedicated Parser',
      sourceLang: 'de',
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
      expect(validJob.id).toMatch(/^skybris-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
