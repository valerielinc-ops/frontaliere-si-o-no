import { describe, it, expect } from 'vitest';
import {
  COOPLE_COM_KEY,
  COOPLE_COM_COMPANY_NAME,
  isCoopleComJob,
  isTrustedDomain,
} from '../scripts/lib/coople-com-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Coople AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(COOPLE_COM_KEY).toBe('coople-com');
    expect(COOPLE_COM_COMPANY_NAME).toBe('Coople AG');
  });

  // ── isCompanyJob ──
  describe('isCoopleComJob', () => {
    it('matches by companyKey', () => {
      expect(isCoopleComJob({ companyKey: 'coople-com' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isCoopleComJob({ company: 'Coople AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isCoopleComJob({ url: 'https://coople.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isCoopleComJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isCoopleComJob(null)).toBe(false);
      expect(isCoopleComJob(undefined)).toBe(false);
      expect(isCoopleComJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://coople.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.coople.com/job/456')).toBe(true);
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
      expect(slugify('Developer coople-com ch')).toBe('developer-coople-com-ch');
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
      id: 'coople-com-abc123',
      slug: 'test-position-coople-com-ch',
      slugByLocale: { de: 'test-position-coople-com-ch' },
      company: 'Coople AG',
      companyKey: 'coople-com',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://coople.com/jobs/test',
      source: 'Coople AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^coople-com-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
