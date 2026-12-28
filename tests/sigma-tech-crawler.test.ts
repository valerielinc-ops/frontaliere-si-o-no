import { describe, it, expect } from 'vitest';
import {
  SIGMA_TECH_KEY,
  SIGMA_TECH_COMPANY_NAME,
  isSigmaTechJob,
  isTrustedDomain,
} from '../scripts/lib/sigma-tech-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Sigma Suisse SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(SIGMA_TECH_KEY).toBe('sigma-tech');
    expect(SIGMA_TECH_COMPANY_NAME).toBe('Sigma Suisse SA');
  });

  // ── isCompanyJob ──
  describe('isSigmaTechJob', () => {
    it('matches by companyKey', () => {
      expect(isSigmaTechJob({ companyKey: 'sigma-tech' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isSigmaTechJob({ company: 'Sigma Suisse SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isSigmaTechJob({ url: 'https://sigma.tech/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isSigmaTechJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isSigmaTechJob(null)).toBe(false);
      expect(isSigmaTechJob(undefined)).toBe(false);
      expect(isSigmaTechJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://sigma.tech/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.sigma.tech/job/456')).toBe(true);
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
      expect(slugify('Developer sigma-tech ch')).toBe('developer-sigma-tech-ch');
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
      id: 'sigma-tech-abc123',
      slug: 'test-position-sigma-tech-ch',
      slugByLocale: { fr: 'test-position-sigma-tech-ch' },
      company: 'Sigma Suisse SA',
      companyKey: 'sigma-tech',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://sigma.tech/jobs/test',
      source: 'Sigma Suisse SA Dedicated Parser',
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
      expect(validJob.id).toMatch(/^sigma-tech-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
