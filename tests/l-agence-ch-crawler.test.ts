import { describe, it, expect } from 'vitest';
import {
  L_AGENCE_CH_KEY,
  L_AGENCE_CH_COMPANY_NAME,
  isLAgenceChJob,
  isTrustedDomain,
} from '../scripts/lib/l-agence-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('L-Agence SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(L_AGENCE_CH_KEY).toBe('l-agence-ch');
    expect(L_AGENCE_CH_COMPANY_NAME).toBe('L-Agence SA');
  });

  // ── isCompanyJob ──
  describe('isLAgenceChJob', () => {
    it('matches by companyKey', () => {
      expect(isLAgenceChJob({ companyKey: 'l-agence-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isLAgenceChJob({ company: 'L-Agence SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isLAgenceChJob({ url: 'https://l-agence.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isLAgenceChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isLAgenceChJob(null)).toBe(false);
      expect(isLAgenceChJob(undefined)).toBe(false);
      expect(isLAgenceChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://l-agence.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.l-agence.ch/job/456')).toBe(true);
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
      expect(slugify('Developer l-agence-ch ch')).toBe('developer-l-agence-ch-ch');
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
      id: 'l-agence-ch-abc123',
      slug: 'test-position-l-agence-ch-ch',
      slugByLocale: { fr: 'test-position-l-agence-ch-ch' },
      company: 'L-Agence SA',
      companyKey: 'l-agence-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://l-agence.ch/jobs/test',
      source: 'L-Agence SA Dedicated Parser',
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
      expect(validJob.id).toMatch(/^l-agence-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
