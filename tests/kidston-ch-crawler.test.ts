import { describe, it, expect } from 'vitest';
import {
  KIDSTON_CH_KEY,
  KIDSTON_CH_COMPANY_NAME,
  isKidstonChJob,
  isTrustedDomain,
} from '../scripts/lib/kidston-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Kidston People GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(KIDSTON_CH_KEY).toBe('kidston-ch');
    expect(KIDSTON_CH_COMPANY_NAME).toBe('Kidston People GmbH');
  });

  // ── isCompanyJob ──
  describe('isKidstonChJob', () => {
    it('matches by companyKey', () => {
      expect(isKidstonChJob({ companyKey: 'kidston-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isKidstonChJob({ company: 'Kidston People GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isKidstonChJob({ url: 'https://kidston.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isKidstonChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isKidstonChJob(null)).toBe(false);
      expect(isKidstonChJob(undefined)).toBe(false);
      expect(isKidstonChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://kidston.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.kidston.ch/job/456')).toBe(true);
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
      expect(slugify('Developer kidston-ch ch')).toBe('developer-kidston-ch-ch');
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
      id: 'kidston-ch-abc123',
      slug: 'test-position-kidston-ch-ch',
      slugByLocale: { de: 'test-position-kidston-ch-ch' },
      company: 'Kidston People GmbH',
      companyKey: 'kidston-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://kidston.ch/jobs/test',
      source: 'Kidston People GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^kidston-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
