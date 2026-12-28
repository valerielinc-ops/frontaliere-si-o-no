import { describe, it, expect } from 'vitest';
import {
  STELLEN_PROFIS_CH_KEY,
  STELLEN_PROFIS_CH_COMPANY_NAME,
  isStellenProfisChJob,
  isTrustedDomain,
} from '../scripts/lib/stellen-profis-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Stellenprofis Zürich AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(STELLEN_PROFIS_CH_KEY).toBe('stellen-profis-ch');
    expect(STELLEN_PROFIS_CH_COMPANY_NAME).toBe('Stellenprofis Zürich AG');
  });

  // ── isCompanyJob ──
  describe('isStellenProfisChJob', () => {
    it('matches by companyKey', () => {
      expect(isStellenProfisChJob({ companyKey: 'stellen-profis-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isStellenProfisChJob({ company: 'Stellenprofis Zürich AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isStellenProfisChJob({ url: 'https://stellen-profis.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isStellenProfisChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isStellenProfisChJob(null)).toBe(false);
      expect(isStellenProfisChJob(undefined)).toBe(false);
      expect(isStellenProfisChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://stellen-profis.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.stellen-profis.ch/job/456')).toBe(true);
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
      expect(slugify('Developer stellen-profis-ch ch')).toBe('developer-stellen-profis-ch-ch');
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
      id: 'stellen-profis-ch-abc123',
      slug: 'test-position-stellen-profis-ch-ch',
      slugByLocale: { de: 'test-position-stellen-profis-ch-ch' },
      company: 'Stellenprofis Zürich AG',
      companyKey: 'stellen-profis-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://stellen-profis.ch/jobs/test',
      source: 'Stellenprofis Zürich AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^stellen-profis-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
