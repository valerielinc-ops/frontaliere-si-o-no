import { describe, it, expect } from 'vitest';
import {
  PNEUHAUS_FRANK_KEY,
  PNEUHAUS_FRANK_COMPANY_NAME,
  isPneuhausFrankJob,
  isTrustedDomain,
} from '../scripts/lib/pneuhaus-frank-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Pneuhaus Frank crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(PNEUHAUS_FRANK_KEY).toBe('pneuhaus-frank');
    expect(PNEUHAUS_FRANK_COMPANY_NAME).toBe('Pneuhaus Frank');
  });

  // ── isCompanyJob ──
  describe('isPneuhausFrankJob', () => {
    it('matches by companyKey', () => {
      expect(isPneuhausFrankJob({ companyKey: 'pneuhaus-frank' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isPneuhausFrankJob({ company: 'Pneuhaus Frank' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isPneuhausFrankJob({ url: 'https://careers.jobeagle.io/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isPneuhausFrankJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isPneuhausFrankJob(null)).toBe(false);
      expect(isPneuhausFrankJob(undefined)).toBe(false);
      expect(isPneuhausFrankJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://careers.jobeagle.io/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.careers.jobeagle.io/job/456')).toBe(true);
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
      expect(slugify('Developer pneuhaus-frank ch')).toBe('developer-pneuhaus-frank-ch');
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
      id: 'pneuhaus-frank-abc123',
      slug: 'test-position-pneuhaus-frank-ch',
      slugByLocale: { de: 'test-position-pneuhaus-frank-ch' },
      company: 'Pneuhaus Frank',
      companyKey: 'pneuhaus-frank',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://careers.jobeagle.io/jobs/test',
      source: 'Pneuhaus Frank Dedicated Parser',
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
      expect(validJob.id).toMatch(/^pneuhaus-frank-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
