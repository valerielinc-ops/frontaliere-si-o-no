import { describe, it, expect } from 'vitest';
import {
  ELPROM_KEY,
  ELPROM_COMPANY_NAME,
  isElpromJob,
  isTrustedDomain,
  resolveElpromGeography,
} from '../scripts/lib/elprom-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { loadSpec, templateToRegex } from '../scripts/lib/prospector/spec-crawler.mjs';

describe('elprom crawler parser', () => {
  describe('source-backed country', () => {
    it('normalizes the official Wallisellen source country to CH', () => {
      expect(resolveElpromGeography({
        location: 'Wallisellen, Zürich',
        addressLocality: 'Wallisellen',
        addressRegion: 'Zürich',
        addressCountry: 'Schweiz',
        country: 'Schweiz',
      })).toEqual({
        location: 'Wallisellen, Zürich',
        canton: 'ZH',
        addressCountry: 'CH',
        country: 'CH',
      });
    });

    it('keeps the verdict of the spec runtime on a row that names a region', () => {
      const row = {
        location: 'Region Aargau',
        canton: 'AG',
        addressRegion: 'LU',
        addressCountry: 'CH',
        locationEvidence: { source: 'offer', url: 'https://example.ch/job/1' },
      };
      expect(resolveElpromGeography(row)).toMatchObject({ location: 'Region Aargau', canton: 'AG' });
      expect(resolveElpromGeography({ ...row, addressCountry: undefined })).toBeNull();
    });

    it('rejects foreign, missing, ambiguous and conflicting source geography', () => {
      expect(resolveElpromGeography({
        location: 'Wallisellen, Zürich', addressRegion: 'Zürich', addressCountry: 'Luxembourg',
      })).toBeNull();
      expect(resolveElpromGeography({ location: 'Wallisellen, Zürich', addressRegion: 'Zürich' })).toBeNull();
      expect(resolveElpromGeography({ addressCountry: 'Schweiz' })).toBeNull();
      expect(resolveElpromGeography({
        location: 'Wallisellen, Zürich', addressCountry: 'Schweiz', country: 'Luxembourg',
      })).toBeNull();
      expect(resolveElpromGeography({ location: 'Munsbach', addressCountry: 'Schweiz' })).toBeNull();
    });
  });

  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(ELPROM_KEY).toBe('elprom');
    expect(ELPROM_COMPANY_NAME).toBe('elprom');
  });

  it('uses the live careers listing and a shared detail URL template', () => {
    const spec = loadSpec(ELPROM_KEY);
    const detailPattern = templateToRegex(spec.detailTemplate);

    expect(spec.mode).toBe('template');
    expect(spec.seedUrls).toEqual(['https://elprom.ch/jobs-karriere/']);
    expect(spec.detailTemplate).toBe('/job/*/');
    expect(spec.detailEnrichment).toBe(true);
    expect(detailPattern.test('/job/elektroplaner-netzversorgung-m-w-d-80-100-pratteln/')).toBe(true);
    expect(detailPattern.test('/jobs-karriere/')).toBe(false);
  });

  // ── isCompanyJob ──
  describe('isElpromJob', () => {
    it('matches by companyKey', () => {
      expect(isElpromJob({ companyKey: 'elprom' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isElpromJob({ company: 'elprom' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isElpromJob({ url: 'https://elprom.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isElpromJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isElpromJob(null)).toBe(false);
      expect(isElpromJob(undefined)).toBe(false);
      expect(isElpromJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://elprom.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.elprom.ch/job/456')).toBe(true);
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
      expect(slugify('Developer elprom ch')).toBe('developer-elprom-ch');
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
      id: 'elprom-abc123',
      slug: 'test-position-elprom-ch',
      slugByLocale: { de: 'test-position-elprom-ch' },
      company: 'elprom',
      companyKey: 'elprom',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://elprom.ch/jobs/test',
      source: 'elprom Dedicated Parser',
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
      expect(validJob.id).toMatch(/^elprom-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
