import { describe, it, expect } from 'vitest';
import {
  HAUSMANAGER_CH_KEY,
  HAUSMANAGER_CH_COMPANY_NAME,
  isHausmanagerChJob,
  isTrustedDomain,
} from '../scripts/lib/hausmanager-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(HAUSMANAGER_CH_KEY).toBe('hausmanager-ch');
    expect(HAUSMANAGER_CH_COMPANY_NAME).toBe('Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen');
  });

  // ── isCompanyJob ──
  describe('isHausmanagerChJob', () => {
    it('matches by companyKey', () => {
      expect(isHausmanagerChJob({ companyKey: 'hausmanager-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isHausmanagerChJob({ company: 'Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isHausmanagerChJob({ url: 'https://hausmanager.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isHausmanagerChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isHausmanagerChJob(null)).toBe(false);
      expect(isHausmanagerChJob(undefined)).toBe(false);
      expect(isHausmanagerChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://hausmanager.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.hausmanager.ch/job/456')).toBe(true);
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
      expect(slugify('Developer hausmanager-ch ch')).toBe('developer-hausmanager-ch-ch');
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
      id: 'hausmanager-ch-abc123',
      slug: 'test-position-hausmanager-ch-ch',
      slugByLocale: { de: 'test-position-hausmanager-ch-ch' },
      company: 'Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen',
      companyKey: 'hausmanager-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://hausmanager.ch/jobs/test',
      source: 'Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen Dedicated Parser',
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
      expect(validJob.id).toMatch(/^hausmanager-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
