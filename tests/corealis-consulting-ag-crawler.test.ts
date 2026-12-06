import { describe, it, expect } from 'vitest';
import {
  COREALIS_CONSULTING_AG_KEY,
  COREALIS_CONSULTING_AG_COMPANY_NAME,
  isCorealisConsultingAgJob,
  isTrustedDomain,
} from '../scripts/lib/corealis-consulting-ag-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Corealis Consulting AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(COREALIS_CONSULTING_AG_KEY).toBe('corealis-consulting-ag');
    expect(COREALIS_CONSULTING_AG_COMPANY_NAME).toBe('Corealis Consulting AG');
  });

  // ── isCompanyJob ──
  describe('isCorealisConsultingAgJob', () => {
    it('matches by companyKey', () => {
      expect(isCorealisConsultingAgJob({ companyKey: 'corealis-consulting-ag' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isCorealisConsultingAgJob({ company: 'Corealis Consulting AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isCorealisConsultingAgJob({ url: 'https://corealis.jobs.personio.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isCorealisConsultingAgJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isCorealisConsultingAgJob(null)).toBe(false);
      expect(isCorealisConsultingAgJob(undefined)).toBe(false);
      expect(isCorealisConsultingAgJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://corealis.jobs.personio.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.corealis.jobs.personio.com/job/456')).toBe(true);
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
      expect(slugify('Developer corealis-consulting-ag ch')).toBe('developer-corealis-consulting-ag-ch');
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
      id: 'corealis-consulting-ag-abc123',
      slug: 'test-position-corealis-consulting-ag-ch',
      slugByLocale: { en: 'test-position-corealis-consulting-ag-ch' },
      company: 'Corealis Consulting AG',
      companyKey: 'corealis-consulting-ag',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://corealis.jobs.personio.com/jobs/test',
      source: 'Corealis Consulting AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^corealis-consulting-ag-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
