import { describe, it, expect } from 'vitest';
import {
  SEIRO_KEY,
  SEIRO_COMPANY_NAME,
  isSeiroJob,
  isTrustedDomain,
  seiroCompletePostingIdentities,
  seiroDetailHasExactCanonical,
} from '../scripts/lib/seiro-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('SEIRO GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(SEIRO_KEY).toBe('seiro');
    expect(SEIRO_COMPANY_NAME).toBe('SEIRO GmbH');
  });

  // ── isCompanyJob ──
  describe('isSeiroJob', () => {
    it('matches by companyKey', () => {
      expect(isSeiroJob({ companyKey: 'seiro' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isSeiroJob({ company: 'SEIRO GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isSeiroJob({ url: 'https://seiro.ch/jobs/123' })).toBe(true);
    });

    it('rejects lookalike hostnames', () => {
      expect(isSeiroJob({ companyKey: 'other', company: 'Other', url: 'https://notseiro.ch/job' })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isSeiroJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isSeiroJob(null)).toBe(false);
      expect(isSeiroJob(undefined)).toBe(false);
      expect(isSeiroJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://seiro.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.seiro.ch/job/456')).toBe(true);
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
      expect(slugify('Developer seiro ch')).toBe('developer-seiro-ch');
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
      id: 'seiro-abc123',
      slug: 'test-position-seiro-ch',
      slugByLocale: { de: 'test-position-seiro-ch' },
      company: 'SEIRO GmbH',
      companyKey: 'seiro',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://seiro.ch/jobs/test',
      source: 'SEIRO GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^seiro-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});


it('requires a complete exact Seiro provider census without conflicting IDs or paths', () => {
  const url = 'https://seiro.ch/api/vacancies?taxonomies=8';
  const record = { id: 269, path: '/doctor-1626-c' };
  const read = (records: unknown[], total = records.length, effective = url) =>
    seiroCompletePostingIdentities(JSON.stringify({
      currentPage: 1, lastPage: 1, perPage: 70, total, records,
    }), effective);
  expect(read([record]).get('https://seiro.ch/jobs/doctor-1626-c')).toBe(269);
  expect(read([record], 2).size).toBe(0);
  expect(read([record, { ...record, path: '/other-1627-c' }]).size).toBe(0);
  expect(read([record, { ...record, id: 270 }]).size).toBe(0);
  expect(read([record], 1, 'https://seiro.ch/jobs').size).toBe(0);
  expect(seiroCompletePostingIdentities('<html>Unavailable</html>', url).size).toBe(0);
});

it('requires a direct detail response with exactly one self-canonical URL', () => {
  const url = 'https://seiro.ch/jobs/doctor-1626-c';
  const link = `<link rel="canonical" href="${url}">`;
  expect(seiroDetailHasExactCanonical(link, url, url)).toBe(true);
  expect(seiroDetailHasExactCanonical(link, url + '/', url)).toBe(false);
  expect(seiroDetailHasExactCanonical(link + link, url, url)).toBe(false);
  expect(seiroDetailHasExactCanonical(link.replace('1626', '1627'), url, url)).toBe(false);
});
