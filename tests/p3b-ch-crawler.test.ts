import { describe, it, expect } from 'vitest';
import {
  P3B_CH_KEY,
  P3B_CH_COMPANY_NAME,
  isP3bChJob,
  isTrustedDomain,
} from '../scripts/lib/p3b-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('p3b ag crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(P3B_CH_KEY).toBe('p3b-ch');
    expect(P3B_CH_COMPANY_NAME).toBe('p3b ag');
  });

  // ── isCompanyJob ──
  describe('isP3bChJob', () => {
    it('matches by companyKey', () => {
      expect(isP3bChJob({ companyKey: 'p3b-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isP3bChJob({ company: 'p3b ag' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isP3bChJob({ url: 'https://p3b.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isP3bChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
      expect(isP3bChJob({ companyKey: 'other-company', company: 'Other', url: 'https://jobs.other.example/opening?next=p3b.ch' })).toBe(false);
      expect(
        [
          { companyKey: 'p3b-ch-partner', url: 'https://partner.example/job' },
          { company: 'Jobs at p3b ag partner', url: 'https://partner.example/job' },
        ].map(isP3bChJob),
      ).toEqual([false, false]);
    });

    it('handles null/undefined gracefully', () => {
      expect(isP3bChJob(null)).toBe(false);
      expect(isP3bChJob(undefined)).toBe(false);
      expect(isP3bChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://p3b.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.p3b.ch/job/456')).toBe(true);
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
      expect(slugify('Developer p3b-ch ch')).toBe('developer-p3b-ch-ch');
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
      id: 'p3b-ch-abc123',
      slug: 'test-position-p3b-ch-ch',
      slugByLocale: { de: 'test-position-p3b-ch-ch' },
      company: 'p3b ag',
      companyKey: 'p3b-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://p3b.ch/jobs/test',
      source: 'p3b ag Dedicated Parser',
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
      expect(validJob.id).toMatch(/^p3b-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
