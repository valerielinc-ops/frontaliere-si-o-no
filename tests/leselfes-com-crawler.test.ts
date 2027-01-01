import { describe, it, expect } from 'vitest';
import {
  LESELFES_COM_KEY,
  LESELFES_COM_COMPANY_NAME,
  isLeselfesComJob,
  isTrustedDomain,
} from '../scripts/lib/leselfes-com-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Les Elfes Int. SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(LESELFES_COM_KEY).toBe('leselfes-com');
    expect(LESELFES_COM_COMPANY_NAME).toBe('Les Elfes Int. SA');
  });

  // ── isCompanyJob ──
  describe('isLeselfesComJob', () => {
    it('matches by companyKey', () => {
      expect(isLeselfesComJob({ companyKey: 'leselfes-com' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isLeselfesComJob({ company: 'Les Elfes Int. SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isLeselfesComJob({ url: 'https://leselfes.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isLeselfesComJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isLeselfesComJob(null)).toBe(false);
      expect(isLeselfesComJob(undefined)).toBe(false);
      expect(isLeselfesComJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://leselfes.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.leselfes.com/job/456')).toBe(true);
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
      expect(slugify('Developer leselfes-com ch')).toBe('developer-leselfes-com-ch');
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
      id: 'leselfes-com-abc123',
      slug: 'test-position-leselfes-com-ch',
      slugByLocale: { it: 'test-position-leselfes-com-ch' },
      company: 'Les Elfes Int. SA',
      companyKey: 'leselfes-com',
      title: 'Test Position',
      titleByLocale: { it: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { it: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://leselfes.com/jobs/test',
      source: 'Les Elfes Int. SA Dedicated Parser',
      sourceLang: 'it',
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
      expect(validJob.id).toMatch(/^leselfes-com-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
