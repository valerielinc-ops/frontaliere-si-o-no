import { describe, it, expect } from 'vitest';
import {
  TALMATCH_COM_KEY,
  TALMATCH_COM_COMPANY_NAME,
  isTalmatchComJob,
  isTrustedDomain,
} from '../scripts/lib/talmatch-com-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { extractRuntimeDetailFields } from '../scripts/lib/prospector/detail-extract.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
} from '../scripts/lib/prospector/location-evidence.mjs';
import { loadSpec } from '../scripts/lib/prospector/spec-crawler.mjs';

describe('Talmatch GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(TALMATCH_COM_KEY).toBe('talmatch-com');
    expect(TALMATCH_COM_COMPANY_NAME).toBe('Talmatch GmbH');
  });

  // ── isCompanyJob ──
  describe('isTalmatchComJob', () => {
    it('matches by companyKey', () => {
      expect(isTalmatchComJob({ companyKey: 'talmatch-com' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isTalmatchComJob({ company: 'Talmatch GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isTalmatchComJob({ url: 'https://recruiting.talmatch.com/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isTalmatchComJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isTalmatchComJob(null)).toBe(false);
      expect(isTalmatchComJob(undefined)).toBe(false);
      expect(isTalmatchComJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://recruiting.talmatch.com/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.recruiting.talmatch.com/job/456')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  it('uses the labelled workplace for Bazenheid while leaving broad Swiss regions unresolved', () => {
    const spec = loadSpec(TALMATCH_COM_KEY);
    const url = 'https://recruiting.talmatch.com/jobs/hr-business-partner-in';
    const detailFor = (location: string) => extractRuntimeDetailFields(
      spec,
      `<main><h1>Senior HR Business Partner</h1><h3>Arbeitsort</h3><p>${location}</p></main>`,
      url,
      { recordTitle: 'Senior HR Business Partner' },
    );

    const detail = detailFor('Bazenheid');
    const geography = resolveSourceBackedSwissGeography(detail);
    expect(geography).toMatchObject({
      location: 'Bazenheid',
      canton: 'SG',
      addressCountry: 'CH',
    });
    expect(sourceBackedSwissJobAddressFields(detail, geography)).toMatchObject({
      addressLocality: 'Bazenheid',
      addressRegion: 'SG',
      addressCountry: 'CH',
    });

    for (const broadLocation of [
      'Schweiz (1x pro Monat in Paris)',
      'Mehrer Standorte schweizweit',
    ]) {
      expect(resolveSourceBackedSwissGeography(detailFor(broadLocation))).toBeNull();
    }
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
      expect(slugify('Developer talmatch-com ch')).toBe('developer-talmatch-com-ch');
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
      id: 'talmatch-com-abc123',
      slug: 'test-position-talmatch-com-ch',
      slugByLocale: { de: 'test-position-talmatch-com-ch' },
      company: 'Talmatch GmbH',
      companyKey: 'talmatch-com',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://recruiting.talmatch.com/jobs/test',
      source: 'Talmatch GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^talmatch-com-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
