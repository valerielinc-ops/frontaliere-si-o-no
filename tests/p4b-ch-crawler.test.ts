import { describe, it, expect } from 'vitest';
import {
  P4B_CH_KEY,
  P4B_CH_COMPANY_NAME,
  isP4bChJob,
  isTrustedDomain,
} from '../scripts/lib/p4b-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('p4b ag crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(P4B_CH_KEY).toBe('p4b-ch');
    expect(P4B_CH_COMPANY_NAME).toBe('p4b ag');
  });

  // ── isCompanyJob ──
  describe('isP4bChJob', () => {
    it('matches by companyKey', () => {
      expect(isP4bChJob({ companyKey: 'p4b-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isP4bChJob({ company: 'p4b ag' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isP4bChJob({ url: 'https://p4b.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isP4bChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isP4bChJob(null)).toBe(false);
      expect(isP4bChJob(undefined)).toBe(false);
      expect(isP4bChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://p4b.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.p4b.ch/job/456')).toBe(true);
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
      expect(slugify('Developer p4b-ch ch')).toBe('developer-p4b-ch-ch');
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
      id: 'p4b-ch-abc123',
      slug: 'test-position-p4b-ch-ch',
      slugByLocale: { de: 'test-position-p4b-ch-ch' },
      company: 'p4b ag',
      companyKey: 'p4b-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://p4b.ch/jobs/test',
      source: 'p4b ag Dedicated Parser',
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
      expect(validJob.id).toMatch(/^p4b-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
