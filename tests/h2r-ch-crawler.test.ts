import { describe, it, expect } from 'vitest';
import {
  H2R_CH_KEY,
  H2R_CH_COMPANY_NAME,
  isH2rChJob,
  isTrustedDomain,
} from '../scripts/lib/h2r-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('H2R SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(H2R_CH_KEY).toBe('h2r-ch');
    expect(H2R_CH_COMPANY_NAME).toBe('H2R SA');
  });

  // ── isCompanyJob ──
  describe('isH2rChJob', () => {
    it('matches by companyKey', () => {
      expect(isH2rChJob({ companyKey: 'h2r-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isH2rChJob({ company: 'H2R SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isH2rChJob({ url: 'https://h2r.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isH2rChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isH2rChJob(null)).toBe(false);
      expect(isH2rChJob(undefined)).toBe(false);
      expect(isH2rChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://h2r.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.h2r.ch/job/456')).toBe(true);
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
      expect(slugify('Developer h2r-ch ch')).toBe('developer-h2r-ch-ch');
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
      id: 'h2r-ch-abc123',
      slug: 'test-position-h2r-ch-ch',
      slugByLocale: { fr: 'test-position-h2r-ch-ch' },
      company: 'H2R SA',
      companyKey: 'h2r-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://h2r.ch/jobs/test',
      source: 'H2R SA Dedicated Parser',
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
      expect(validJob.id).toMatch(/^h2r-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
