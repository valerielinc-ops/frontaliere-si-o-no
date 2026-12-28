import { describe, it, expect } from 'vitest';
import {
  IM_SIBOLD_CH_KEY,
  IM_SIBOLD_CH_COMPANY_NAME,
  isImSiboldChJob,
  isTrustedDomain,
  mapImSiboldChListingsToJobs,
} from '../scripts/lib/im-sibold-ch-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

describe('IM Sibold GmbH crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(IM_SIBOLD_CH_KEY).toBe('im-sibold-ch');
    expect(IM_SIBOLD_CH_COMPANY_NAME).toBe('IM Sibold GmbH');
  });

  // ── isCompanyJob ──
  describe('isImSiboldChJob', () => {
    it('matches by companyKey', () => {
      expect(isImSiboldChJob({ companyKey: 'im-sibold-ch' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isImSiboldChJob({ company: 'IM Sibold GmbH' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isImSiboldChJob({ url: 'https://im-sibold.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isImSiboldChJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isImSiboldChJob(null)).toBe(false);
      expect(isImSiboldChJob(undefined)).toBe(false);
      expect(isImSiboldChJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://im-sibold.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.im-sibold.ch/job/456')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  it('rejects CTA titles at publication and keeps the detail URL as job identity', () => {
    const detailUrl = 'https://www.im-sibold.ch/stellenanzeige/2-interim-manager-in.html';
    const listing = {
      title: 'Interim Manager/in',
      url: detailUrl,
      description: 'Unterstützen Sie unsere Kunden bei verschiedenen Projekten und setzen Sie Ihre Erfahrung gezielt ein. '.repeat(3),
      location: '5400 Baden',
      canton: 'AG',
      addressLocality: 'Baden',
      addressRegion: 'AG',
      addressCountry: 'CH',
      country: 'CH',
    };
    const [job] = mapImSiboldChListingsToJobs([listing]);
    const [sameIdentity] = mapImSiboldChListingsToJobs([{ ...listing, title: 'Senior Interim Manager/in' }]);

    expect(job).toMatchObject({
      title: 'Interim Manager/in',
      url: detailUrl,
      applyUrl: detailUrl,
    });
    expect(job.id).toBe(sameIdentity.id);
    expect(mapImSiboldChListingsToJobs([{ ...listing, title: 'Mehr Info' }])).toHaveLength(0);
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
      expect(slugify('Developer im-sibold-ch ch')).toBe('developer-im-sibold-ch-ch');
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
      id: 'im-sibold-ch-abc123',
      slug: 'test-position-im-sibold-ch-ch',
      slugByLocale: { de: 'test-position-im-sibold-ch-ch' },
      company: 'IM Sibold GmbH',
      companyKey: 'im-sibold-ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://im-sibold.ch/jobs/test',
      source: 'IM Sibold GmbH Dedicated Parser',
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
      expect(validJob.id).toMatch(/^im-sibold-ch-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
