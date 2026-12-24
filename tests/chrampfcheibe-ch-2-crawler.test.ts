import { describe, it, expect } from 'vitest';
import {
  CHRAMPFCHEIBE_CH_2_KEY,
  CHRAMPFCHEIBE_CH_2_COMPANY_NAME,
  isChrampfcheibeCh2Job,
  isTrustedDomain,
} from '../scripts/lib/chrampfcheibe-ch-2-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Chrampfcheibe Dommen Nadig AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(CHRAMPFCHEIBE_CH_2_KEY).toBe('chrampfcheibe-ch-2');
    expect(CHRAMPFCHEIBE_CH_2_COMPANY_NAME).toBe('Chrampfcheibe Dommen Nadig AG');
  });

  // ── isCompanyJob ──
  describe('isChrampfcheibeCh2Job', () => {
    it('matches by companyKey', () => {
      expect(isChrampfcheibeCh2Job({ companyKey: 'chrampfcheibe-ch-2' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isChrampfcheibeCh2Job({ company: 'Chrampfcheibe Dommen Nadig AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isChrampfcheibeCh2Job({ url: 'https://chrampfcheibe.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isChrampfcheibeCh2Job({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isChrampfcheibeCh2Job(null)).toBe(false);
      expect(isChrampfcheibeCh2Job(undefined)).toBe(false);
      expect(isChrampfcheibeCh2Job({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://chrampfcheibe.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.chrampfcheibe.ch/job/456')).toBe(true);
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
      expect(slugify('Developer chrampfcheibe-ch-2 ch')).toBe('developer-chrampfcheibe-ch-2-ch');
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
      id: 'chrampfcheibe-ch-2-abc123',
      slug: 'test-position-chrampfcheibe-ch-2-ch',
      slugByLocale: { de: 'test-position-chrampfcheibe-ch-2-ch' },
      company: 'Chrampfcheibe Dommen Nadig AG',
      companyKey: 'chrampfcheibe-ch-2',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://chrampfcheibe.ch/jobs/test',
      source: 'Chrampfcheibe Dommen Nadig AG Dedicated Parser',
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
      expect(validJob.id).toMatch(/^chrampfcheibe-ch-2-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
