import { describe, it, expect } from 'vitest';
import {
  MEIN_WAB_KURS_CH_KEY,
  MEIN_WAB_KURS_CH_COMPANY_NAME,
  isMeinWabKursChJob,
  isTrustedDomain,
} from '../scripts/lib/mein-wab-kurs-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Pataki GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(MEIN_WAB_KURS_CH_KEY).toBe('mein-wab-kurs-ch');
    expect(MEIN_WAB_KURS_CH_COMPANY_NAME).toBe('Pataki GmbH');
  });

  // ── isCompanyJob ──
  describe('isMeinWabKursChJob', () => {
    it('matches by companyKey', () => {
      expect(isMeinWabKursChJob({ companyKey: 'mein-wab-kurs-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isMeinWabKursChJob({ company: 'Pataki GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isMeinWabKursChJob({ url: 'https://mein-wab-kurs.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isMeinWabKursChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isMeinWabKursChJob(null)).toBe(false);
      expect(isMeinWabKursChJob(undefined)).toBe(false);
      expect(isMeinWabKursChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://mein-wab-kurs.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.mein-wab-kurs.ch/job/456')).toBe(true);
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
      expect(slugify('Developer mein-wab-kurs-ch ch')).toBe('developer-mein-wab-kurs-ch-ch');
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
      id: 'mein-wab-kurs-ch-abc123',
      slug: 'test-position-mein-wab-kurs-ch-ch',
      slugByLocale: { de: 'test-position-mein-wab-kurs-ch-ch' },
      company: 'Pataki GmbH',
      companyKey: 'mein-wab-kurs-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://mein-wab-kurs.ch/jobs/test',
      source: 'Pataki GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^mein-wab-kurs-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
