import { describe, it, expect } from 'vitest';
import {
  FLEXSIS_CH_6_KEY,
  FLEXSIS_CH_6_COMPANY_NAME,
  isFlexsisCh6Job,
  isTrustedDomain,
} from '../scripts/lib/flexsis-ch-6-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Flexsis SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(FLEXSIS_CH_6_KEY).toBe('flexsis-ch-6');
    expect(FLEXSIS_CH_6_COMPANY_NAME).toBe('Flexsis SA');
  });

  // ── isCompanyJob ──
  describe('isFlexsisCh6Job', () => {
    it('matches by companyKey', () => {
      expect(isFlexsisCh6Job({ companyKey: 'flexsis-ch-6' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isFlexsisCh6Job({ company: 'Flexsis SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isFlexsisCh6Job({ url: 'https://flexsis.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isFlexsisCh6Job({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isFlexsisCh6Job(null)).toBe(false);
      expect(isFlexsisCh6Job(undefined)).toBe(false);
      expect(isFlexsisCh6Job({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://flexsis.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.flexsis.ch/job/456')).toBe(true);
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
      expect(slugify('Developer flexsis-ch-6 ch')).toBe('developer-flexsis-ch-6-ch');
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
      id: 'flexsis-ch-6-abc123',
      slug: 'test-position-flexsis-ch-6-ch',
      slugByLocale: { fr: 'test-position-flexsis-ch-6-ch' },
      company: 'Flexsis SA',
      companyKey: 'flexsis-ch-6',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://flexsis.ch/jobs/test',
      source: 'Flexsis SA Dedicated Parser',
      sourceLang: 'fr',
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
      expect(validJob.id).toMatch(/^flexsis-ch-6-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
