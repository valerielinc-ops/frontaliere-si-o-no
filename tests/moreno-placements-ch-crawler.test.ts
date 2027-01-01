import { describe, it, expect } from 'vitest';
import {
  MORENO_PLACEMENTS_CH_KEY,
  MORENO_PLACEMENTS_CH_COMPANY_NAME,
  isMorenoPlacementsChJob,
  isTrustedDomain,
} from '../scripts/lib/moreno-placements-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('moreno-placements.ch crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(MORENO_PLACEMENTS_CH_KEY).toBe('moreno-placements-ch');
    expect(MORENO_PLACEMENTS_CH_COMPANY_NAME).toBe('moreno-placements.ch');
  });

  // ── isCompanyJob ──
  describe('isMorenoPlacementsChJob', () => {
    it('matches by companyKey', () => {
      expect(isMorenoPlacementsChJob({ companyKey: 'moreno-placements-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isMorenoPlacementsChJob({ company: 'moreno-placements.ch' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isMorenoPlacementsChJob({ url: 'https://moreno-placements.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isMorenoPlacementsChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isMorenoPlacementsChJob(null)).toBe(false);
      expect(isMorenoPlacementsChJob(undefined)).toBe(false);
      expect(isMorenoPlacementsChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://moreno-placements.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.moreno-placements.ch/job/456')).toBe(true);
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
      expect(slugify('Developer moreno-placements-ch ch')).toBe('developer-moreno-placements-ch-ch');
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
      id: 'moreno-placements-ch-abc123',
      slug: 'test-position-moreno-placements-ch-ch',
      slugByLocale: { fr: 'test-position-moreno-placements-ch-ch' },
      company: 'moreno-placements.ch',
      companyKey: 'moreno-placements-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://moreno-placements.ch/jobs/test',
      source: 'moreno-placements.ch Dedicated Parser',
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
      expect(validJob.id).toMatch(/^moreno-placements-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
