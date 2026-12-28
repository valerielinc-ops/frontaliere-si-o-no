import { describe, it, expect } from 'vitest';
import {
  WATTWIL_CH_KEY,
  WATTWIL_CH_COMPANY_NAME,
  isWattwilChJob,
  isTrustedDomain,
} from '../scripts/lib/wattwil-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Gemeindeverwaltung, Politische Gemeinde Wattwil crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(WATTWIL_CH_KEY).toBe('wattwil-ch');
    expect(WATTWIL_CH_COMPANY_NAME).toBe('Gemeindeverwaltung, Politische Gemeinde Wattwil');
  });

  // ── isCompanyJob ──
  describe('isWattwilChJob', () => {
    it('matches by companyKey', () => {
      expect(isWattwilChJob({ companyKey: 'wattwil-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isWattwilChJob({ company: 'Gemeindeverwaltung, Politische Gemeinde Wattwil' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isWattwilChJob({ url: 'https://wattwil.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isWattwilChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isWattwilChJob(null)).toBe(false);
      expect(isWattwilChJob(undefined)).toBe(false);
      expect(isWattwilChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://wattwil.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.wattwil.ch/job/456')).toBe(true);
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
      expect(slugify('Developer wattwil-ch ch')).toBe('developer-wattwil-ch-ch');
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
      id: 'wattwil-ch-abc123',
      slug: 'test-position-wattwil-ch-ch',
      slugByLocale: { de: 'test-position-wattwil-ch-ch' },
      company: 'Gemeindeverwaltung, Politische Gemeinde Wattwil',
      companyKey: 'wattwil-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://wattwil.ch/jobs/test',
      source: 'Gemeindeverwaltung, Politische Gemeinde Wattwil Dedicated Parser',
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
      expect(validJob.id).toMatch(/^wattwil-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
