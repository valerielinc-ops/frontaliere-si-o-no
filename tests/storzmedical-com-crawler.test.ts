import { describe, it, expect } from 'vitest';
import {
  STORZMEDICAL_COM_KEY,
  STORZMEDICAL_COM_COMPANY_NAME,
  isStorzmedicalComJob,
  isTrustedDomain,
} from '../scripts/lib/storzmedical-com-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Storz Medical AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(STORZMEDICAL_COM_KEY).toBe('storzmedical-com');
    expect(STORZMEDICAL_COM_COMPANY_NAME).toBe('Storz Medical AG');
  });

  // ── isCompanyJob ──
  describe('isStorzmedicalComJob', () => {
    it('matches by companyKey', () => {
      expect(isStorzmedicalComJob({ companyKey: 'storzmedical-com' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isStorzmedicalComJob({ company: 'Storz Medical AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isStorzmedicalComJob({ url: 'https://storzmedical.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isStorzmedicalComJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isStorzmedicalComJob(null)).toBe(false);
      expect(isStorzmedicalComJob(undefined)).toBe(false);
      expect(isStorzmedicalComJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://storzmedical.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.storzmedical.com/job/456')).toBe(true);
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
      expect(slugify('Developer storzmedical-com ch')).toBe('developer-storzmedical-com-ch');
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
      id: 'storzmedical-com-abc123',
      slug: 'test-position-storzmedical-com-ch',
      slugByLocale: { it: 'test-position-storzmedical-com-ch' },
      company: 'Storz Medical AG',
      companyKey: 'storzmedical-com',
      title: 'Test Position',
      titleByLocale: { it: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { it: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://storzmedical.com/jobs/test',
      source: 'Storz Medical AG Dedicated Parser',
      sourceLang: 'it',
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
      expect(validJob.id).toMatch(/^storzmedical-com-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
