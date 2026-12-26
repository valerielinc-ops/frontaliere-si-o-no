import { describe, it, expect } from 'vitest';
import {
  AVERECURA_KEY,
  AVERECURA_COMPANY_NAME,
  isAverecuraJob,
  isTrustedDomain,
} from '../scripts/lib/averecura-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('averecura crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(AVERECURA_KEY).toBe('averecura');
    expect(AVERECURA_COMPANY_NAME).toBe('averecura');
  });

  // ── isCompanyJob ──
  describe('isAverecuraJob', () => {
    it('matches by companyKey', () => {
      expect(isAverecuraJob({ companyKey: 'averecura' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isAverecuraJob({ company: 'averecura' })).toBe(true);
    });

    it('matches by the averecura tenant URL', () => {
      expect(isAverecuraJob({ url: 'https://app.reflinejobs.io/3034/0072/job/123' })).toBe(true);
    });

    it('rejects another tenant on the shared Refline domain', () => {
      expect(isAverecuraJob({
        company: 'Other AG',
        url: 'https://app.reflinejobs.io/9999/8888/job/1',
      })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isAverecuraJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isAverecuraJob(null)).toBe(false);
      expect(isAverecuraJob(undefined)).toBe(false);
      expect(isAverecuraJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://app.reflinejobs.io/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.app.reflinejobs.io/job/456')).toBe(true);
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
      expect(slugify('Developer averecura ch')).toBe('developer-averecura-ch');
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
      id: 'averecura-abc123',
      slug: 'test-position-averecura-ch',
      slugByLocale: { de: 'test-position-averecura-ch' },
      company: 'averecura',
      companyKey: 'averecura',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://app.reflinejobs.io/jobs/test',
      source: 'averecura Dedicated Parser',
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
      expect(validJob.id).toMatch(/^averecura-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
