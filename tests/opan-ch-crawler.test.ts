import { describe, it, expect } from 'vitest';
import {
  OPAN_CH_KEY,
  OPAN_CH_COMPANY_NAME,
  isOpanChJob,
  isTrustedDomain,
} from '../scripts/lib/opan-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('OPAN concept SA crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(OPAN_CH_KEY).toBe('opan-ch');
    expect(OPAN_CH_COMPANY_NAME).toBe('OPAN concept SA');
  });

  // ── isCompanyJob ──
  describe('isOpanChJob', () => {
    it('matches by companyKey', () => {
      expect(isOpanChJob({ companyKey: 'opan-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isOpanChJob({ company: 'OPAN concept SA' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isOpanChJob({ url: 'https://opan.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isOpanChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isOpanChJob(null)).toBe(false);
      expect(isOpanChJob(undefined)).toBe(false);
      expect(isOpanChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://opan.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.opan.ch/job/456')).toBe(true);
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
      expect(slugify('Developer opan-ch ch')).toBe('developer-opan-ch-ch');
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
      id: 'opan-ch-abc123',
      slug: 'test-position-opan-ch-ch',
      slugByLocale: { fr: 'test-position-opan-ch-ch' },
      company: 'OPAN concept SA',
      companyKey: 'opan-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://opan.ch/jobs/test',
      source: 'OPAN concept SA Dedicated Parser',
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
      expect(validJob.id).toMatch(/^opan-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
