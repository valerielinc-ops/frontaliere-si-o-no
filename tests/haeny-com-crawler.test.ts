import { describe, it, expect } from 'vitest';
import {
  HAENY_COM_KEY,
  HAENY_COM_COMPANY_NAME,
  isHaenyComJob,
  isTrustedDomain,
} from '../scripts/lib/haeny-com-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Häny AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(HAENY_COM_KEY).toBe('haeny-com');
    expect(HAENY_COM_COMPANY_NAME).toBe('Häny AG');
  });

  // ── isCompanyJob ──
  describe('isHaenyComJob', () => {
    it('matches by companyKey', () => {
      expect(isHaenyComJob({ companyKey: 'haeny-com' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isHaenyComJob({ company: 'Häny AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isHaenyComJob({ url: 'https://haeny.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isHaenyComJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isHaenyComJob(null)).toBe(false);
      expect(isHaenyComJob(undefined)).toBe(false);
      expect(isHaenyComJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://haeny.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.haeny.com/job/456')).toBe(true);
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
      expect(slugify('Developer haeny-com ch')).toBe('developer-haeny-com-ch');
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
      id: 'haeny-com-abc123',
      slug: 'test-position-haeny-com-ch',
      slugByLocale: { de: 'test-position-haeny-com-ch' },
      company: 'Häny AG',
      companyKey: 'haeny-com',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://haeny.com/jobs/test',
      source: 'Häny AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^haeny-com-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
