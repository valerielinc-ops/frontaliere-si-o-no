import { describe, it, expect } from 'vitest';
import {
  FOUR_B_CH_KEY,
  FOUR_B_CH_COMPANY_NAME,
  isC4BChJob,
  isTrustedDomain,
} from '../scripts/lib/4-b-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('4B AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(FOUR_B_CH_KEY).toBe('4-b-ch');
    expect(FOUR_B_CH_COMPANY_NAME).toBe('4B AG');
  });

  // ── isCompanyJob ──
  describe('isC4BChJob', () => {
    it('matches by companyKey', () => {
      expect(isC4BChJob({ companyKey: '4-b-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isC4BChJob({ company: '4B AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isC4BChJob({ url: 'https://jobs.4-b.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isC4BChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isC4BChJob(null)).toBe(false);
      expect(isC4BChJob(undefined)).toBe(false);
      expect(isC4BChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://jobs.4-b.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.jobs.4-b.ch/job/456')).toBe(true);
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
      expect(slugify('Developer 4-b-ch ch')).toBe('developer-4-b-ch-ch');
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
      id: '4-b-ch-abc123',
      slug: 'test-position-4-b-ch-ch',
      slugByLocale: { de: 'test-position-4-b-ch-ch' },
      company: '4B AG',
      companyKey: '4-b-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://jobs.4-b.ch/jobs/test',
      source: '4B AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^4-b-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
