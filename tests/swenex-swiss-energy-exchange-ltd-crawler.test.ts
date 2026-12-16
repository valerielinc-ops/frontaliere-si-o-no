import { describe, it, expect } from 'vitest';
import {
  SWENEX_SWISS_ENERGY_EXCHANGE_LTD_KEY,
  SWENEX_SWISS_ENERGY_EXCHANGE_LTD_COMPANY_NAME,
  isSwenexSwissEnergyExchangeLtdJob,
  isTrustedDomain,
} from '../scripts/lib/swenex-swiss-energy-exchange-ltd-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('swenex - swiss energy exchange Ltd crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(SWENEX_SWISS_ENERGY_EXCHANGE_LTD_KEY).toBe('swenex-swiss-energy-exchange-ltd');
    expect(SWENEX_SWISS_ENERGY_EXCHANGE_LTD_COMPANY_NAME).toBe('swenex - swiss energy exchange Ltd');
  });

  // ── isCompanyJob ──
  describe('isSwenexSwissEnergyExchangeLtdJob', () => {
    it('matches by companyKey', () => {
      expect(isSwenexSwissEnergyExchangeLtdJob({ companyKey: 'swenex-swiss-energy-exchange-ltd' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isSwenexSwissEnergyExchangeLtdJob({ company: 'swenex - swiss energy exchange Ltd' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isSwenexSwissEnergyExchangeLtdJob({ url: 'https://swenex.jobs.personio.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isSwenexSwissEnergyExchangeLtdJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isSwenexSwissEnergyExchangeLtdJob(null)).toBe(false);
      expect(isSwenexSwissEnergyExchangeLtdJob(undefined)).toBe(false);
      expect(isSwenexSwissEnergyExchangeLtdJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://swenex.jobs.personio.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.swenex.jobs.personio.com/job/456')).toBe(true);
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
      expect(slugify('Developer swenex-swiss-energy-exchange-ltd ch')).toBe('developer-swenex-swiss-energy-exchange-ltd-ch');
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
      id: 'swenex-swiss-energy-exchange-ltd-abc123',
      slug: 'test-position-swenex-swiss-energy-exchange-ltd-ch',
      slugByLocale: { en: 'test-position-swenex-swiss-energy-exchange-ltd-ch' },
      company: 'swenex - swiss energy exchange Ltd',
      companyKey: 'swenex-swiss-energy-exchange-ltd',
      title: 'Test Position',
      titleByLocale: { en: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { en: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://swenex.jobs.personio.com/jobs/test',
      source: 'swenex - swiss energy exchange Ltd Dedicated Parser',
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
      expect(validJob.id).toMatch(/^swenex-swiss-energy-exchange-ltd-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
