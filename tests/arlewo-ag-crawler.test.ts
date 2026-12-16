import { describe, it, expect } from 'vitest';
import {
  ARLEWO_AG_KEY,
  ARLEWO_AG_COMPANY_NAME,
  isArlewoAgJob,
  isTrustedDomain,
} from '../scripts/lib/arlewo-ag-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Arlewo AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(ARLEWO_AG_KEY).toBe('arlewo-ag');
    expect(ARLEWO_AG_COMPANY_NAME).toBe('Arlewo AG');
  });

  // ── isCompanyJob ──
  describe('isArlewoAgJob', () => {
    it('matches by companyKey', () => {
      expect(isArlewoAgJob({ companyKey: 'arlewo-ag' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isArlewoAgJob({ company: 'Arlewo AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isArlewoAgJob({ url: 'https://arlewo-ag.jobs.personio.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isArlewoAgJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isArlewoAgJob(null)).toBe(false);
      expect(isArlewoAgJob(undefined)).toBe(false);
      expect(isArlewoAgJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://arlewo-ag.jobs.personio.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.arlewo-ag.jobs.personio.com/job/456')).toBe(true);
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
      expect(slugify('Developer arlewo-ag ch')).toBe('developer-arlewo-ag-ch');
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
      id: 'arlewo-ag-abc123',
      slug: 'test-position-arlewo-ag-ch',
      slugByLocale: { en: 'test-position-arlewo-ag-ch' },
      company: 'Arlewo AG',
      companyKey: 'arlewo-ag',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://arlewo-ag.jobs.personio.com/jobs/test',
      source: 'Arlewo AG Dedicated Parser',
      sourceLang: 'en',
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
      expect(validJob.id).toMatch(/^arlewo-ag-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
