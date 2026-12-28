import { describe, it, expect } from 'vitest';
import {
  KOBOT_CH_KEY,
  KOBOT_CH_COMPANY_NAME,
  isKobotChJob,
  isTrustedDomain,
} from '../scripts/lib/kobot-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Kobot Personal GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(KOBOT_CH_KEY).toBe('kobot-ch');
    expect(KOBOT_CH_COMPANY_NAME).toBe('Kobot Personal GmbH');
  });

  // ── isCompanyJob ──
  describe('isKobotChJob', () => {
    it('matches by companyKey', () => {
      expect(isKobotChJob({ companyKey: 'kobot-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isKobotChJob({ company: 'Kobot Personal GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isKobotChJob({ url: 'https://kobot.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isKobotChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isKobotChJob(null)).toBe(false);
      expect(isKobotChJob(undefined)).toBe(false);
      expect(isKobotChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://kobot.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.kobot.ch/job/456')).toBe(true);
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
      expect(slugify('Developer kobot-ch ch')).toBe('developer-kobot-ch-ch');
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
      id: 'kobot-ch-abc123',
      slug: 'test-position-kobot-ch-ch',
      slugByLocale: { de: 'test-position-kobot-ch-ch' },
      company: 'Kobot Personal GmbH',
      companyKey: 'kobot-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://kobot.ch/jobs/test',
      source: 'Kobot Personal GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^kobot-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
