import { describe, it, expect } from 'vitest';
import {
  GASTHOFSCHUETZEN_CH_KEY,
  GASTHOFSCHUETZEN_CH_COMPANY_NAME,
  isGasthofschuetzenChJob,
  isTrustedDomain,
} from '../scripts/lib/gasthofschuetzen-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Gasthof zum Schützen crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(GASTHOFSCHUETZEN_CH_KEY).toBe('gasthofschuetzen-ch');
    expect(GASTHOFSCHUETZEN_CH_COMPANY_NAME).toBe('Gasthof zum Schützen');
  });

  // ── isCompanyJob ──
  describe('isGasthofschuetzenChJob', () => {
    it('matches by companyKey', () => {
      expect(isGasthofschuetzenChJob({ companyKey: 'gasthofschuetzen-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isGasthofschuetzenChJob({ company: 'Gasthof zum Schützen' })).toBe(true);
    });

    it('matches by the employer-specific Hotelcareer path', () => {
      expect(isGasthofschuetzenChJob({
        url: 'https://hotelcareer.ch/jobs/gasthof-zum-sch%C3%BCtzen-ag-75678',
      })).toBe(true);
    });

    it('does not match a different Hotelcareer employer by domain alone', () => {
      expect(isGasthofschuetzenChJob({
        url: 'https://www.hotelcareer.ch/jobs/other-employer-123',
      })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isGasthofschuetzenChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isGasthofschuetzenChJob(null)).toBe(false);
      expect(isGasthofschuetzenChJob(undefined)).toBe(false);
      expect(isGasthofschuetzenChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://hotelcareer.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.hotelcareer.ch/job/456')).toBe(true);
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
      expect(slugify('Developer gasthofschuetzen-ch ch')).toBe('developer-gasthofschuetzen-ch-ch');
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
      id: 'gasthofschuetzen-ch-abc123',
      slug: 'test-position-gasthofschuetzen-ch-ch',
      slugByLocale: { de: 'test-position-gasthofschuetzen-ch-ch' },
      company: 'Gasthof zum Schützen',
      companyKey: 'gasthofschuetzen-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://hotelcareer.ch/jobs/test',
      source: 'Gasthof zum Schützen Dedicated Parser',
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
      expect(validJob.id).toMatch(/^gasthofschuetzen-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
