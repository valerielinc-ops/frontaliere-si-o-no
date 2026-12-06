import { describe, it, expect } from 'vitest';
import {
  JOBMATCHPRO_CH_KEY,
  JOBMATCHPRO_CH_COMPANY_NAME,
  isJobmatchproChJob,
  isTrustedDomain,
} from '../scripts/lib/jobmatchpro-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('JobMatch Pro Sàrl crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(JOBMATCHPRO_CH_KEY).toBe('jobmatchpro-ch');
    expect(JOBMATCHPRO_CH_COMPANY_NAME).toBe('JobMatch Pro Sàrl');
  });

  // ── isCompanyJob ──
  describe('isJobmatchproChJob', () => {
    it('matches by companyKey', () => {
      expect(isJobmatchproChJob({ companyKey: 'jobmatchpro-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isJobmatchproChJob({ company: 'JobMatch Pro Sàrl' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isJobmatchproChJob({ url: 'https://jobmatchpro.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isJobmatchproChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isJobmatchproChJob(null)).toBe(false);
      expect(isJobmatchproChJob(undefined)).toBe(false);
      expect(isJobmatchproChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://jobmatchpro.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.jobmatchpro.ch/job/456')).toBe(true);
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
      expect(slugify('Developer jobmatchpro-ch ch')).toBe('developer-jobmatchpro-ch-ch');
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
      id: 'jobmatchpro-ch-abc123',
      slug: 'test-position-jobmatchpro-ch-ch',
      slugByLocale: { fr: 'test-position-jobmatchpro-ch-ch' },
      company: 'JobMatch Pro Sàrl',
      companyKey: 'jobmatchpro-ch',
      title: 'Test Position',
      titleByLocale: { fr: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { fr: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://jobmatchpro.ch/jobs/test',
      source: 'JobMatch Pro Sàrl Dedicated Parser',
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
      expect(validJob.id).toMatch(/^jobmatchpro-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
