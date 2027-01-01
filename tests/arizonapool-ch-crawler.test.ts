import { describe, it, expect } from 'vitest';
import {
  ARIZONAPOOL_CH_KEY,
  ARIZONAPOOL_CH_COMPANY_NAME,
  isArizonapoolChJob,
  isTrustedDomain,
} from '../scripts/lib/arizonapool-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Arizona Pool AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(ARIZONAPOOL_CH_KEY).toBe('arizonapool-ch');
    expect(ARIZONAPOOL_CH_COMPANY_NAME).toBe('Arizona Pool AG');
  });

  // ── isCompanyJob ──
  describe('isArizonapoolChJob', () => {
    it('matches by companyKey', () => {
      expect(isArizonapoolChJob({ companyKey: 'arizonapool-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isArizonapoolChJob({ company: 'Arizona Pool AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isArizonapoolChJob({ url: 'https://arizonapool.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isArizonapoolChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isArizonapoolChJob(null)).toBe(false);
      expect(isArizonapoolChJob(undefined)).toBe(false);
      expect(isArizonapoolChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://arizonapool.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.arizonapool.ch/job/456')).toBe(true);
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
      expect(slugify('Developer arizonapool-ch ch')).toBe('developer-arizonapool-ch-ch');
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
      id: 'arizonapool-ch-abc123',
      slug: 'test-position-arizonapool-ch-ch',
      slugByLocale: { de: 'test-position-arizonapool-ch-ch' },
      company: 'Arizona Pool AG',
      companyKey: 'arizonapool-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://arizonapool.ch/jobs/test',
      source: 'Arizona Pool AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^arizonapool-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
