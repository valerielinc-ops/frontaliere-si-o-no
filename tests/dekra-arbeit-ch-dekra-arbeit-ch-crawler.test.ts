import { describe, it, expect } from 'vitest';
import {
  DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_KEY,
  DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_COMPANY_NAME,
  isDekraArbeitChDekraArbeitChJob,
  isTrustedDomain,
} from '../scripts/lib/dekra-arbeit-ch-dekra-arbeit-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('DEKRA Arbeit Schweiz AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_KEY).toBe('dekra-arbeit-ch-dekra-arbeit-ch');
    expect(DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_COMPANY_NAME).toBe('DEKRA Arbeit Schweiz AG');
  });

  // ── isCompanyJob ──
  describe('isDekraArbeitChDekraArbeitChJob', () => {
    it('matches by companyKey', () => {
      expect(isDekraArbeitChDekraArbeitChJob({ companyKey: 'dekra-arbeit-ch-dekra-arbeit-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isDekraArbeitChDekraArbeitChJob({ company: 'DEKRA Arbeit Schweiz AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isDekraArbeitChDekraArbeitChJob({ url: 'https://dekra-arbeit.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isDekraArbeitChDekraArbeitChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isDekraArbeitChDekraArbeitChJob(null)).toBe(false);
      expect(isDekraArbeitChDekraArbeitChJob(undefined)).toBe(false);
      expect(isDekraArbeitChDekraArbeitChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://dekra-arbeit.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.dekra-arbeit.ch/job/456')).toBe(true);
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
      expect(slugify('Developer dekra-arbeit-ch-dekra-arbeit-ch ch')).toBe('developer-dekra-arbeit-ch-dekra-arbeit-ch-ch');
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
      id: 'dekra-arbeit-ch-dekra-arbeit-ch-abc123',
      slug: 'test-position-dekra-arbeit-ch-dekra-arbeit-ch-ch',
      slugByLocale: { de: 'test-position-dekra-arbeit-ch-dekra-arbeit-ch-ch' },
      company: 'DEKRA Arbeit Schweiz AG',
      companyKey: 'dekra-arbeit-ch-dekra-arbeit-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://dekra-arbeit.ch/jobs/test',
      source: 'DEKRA Arbeit Schweiz AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^dekra-arbeit-ch-dekra-arbeit-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
