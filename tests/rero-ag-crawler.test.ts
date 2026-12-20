import { describe, it, expect } from 'vitest';
import {
  RERO_AG_KEY,
  RERO_AG_COMPANY_NAME,
  isReroAgJob,
  isTrustedDomain,
} from '../scripts/lib/rero-ag-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('RERO AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(RERO_AG_KEY).toBe('rero-ag');
    expect(RERO_AG_COMPANY_NAME).toBe('RERO AG');
  });

  // ── isCompanyJob ──
  describe('isReroAgJob', () => {
    it('matches by companyKey', () => {
      expect(isReroAgJob({ companyKey: 'rero-ag' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isReroAgJob({ company: 'RERO AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isReroAgJob({ url: 'https://rero-ag.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isReroAgJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isReroAgJob(null)).toBe(false);
      expect(isReroAgJob(undefined)).toBe(false);
      expect(isReroAgJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://rero-ag.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.rero-ag.ch/job/456')).toBe(true);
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
      expect(slugify('Developer rero-ag ch')).toBe('developer-rero-ag-ch');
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
      id: 'rero-ag-abc123',
      slug: 'test-position-rero-ag-ch',
      slugByLocale: { de: 'test-position-rero-ag-ch' },
      company: 'RERO AG',
      companyKey: 'rero-ag',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://rero-ag.ch/jobs/test',
      source: 'RERO AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^rero-ag-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
