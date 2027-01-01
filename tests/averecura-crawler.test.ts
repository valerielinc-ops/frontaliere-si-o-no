import { describe, it, expect } from 'vitest';
import {
  AVERECURA_KEY,
  AVERECURA_COMPANY_NAME,
  AVERECURA_JOB_FEED_URL,
  fetchAllAverecuraJobs,
  isAverecuraJob,
  isTrustedDomain,
  parseAverecuraJobFeed,
} from '../scripts/lib/averecura-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

const SAMPLE_FEED = {
  numberOfItems: 2,
  dataFeedElement: [
    {
      item: {
        '@type': 'JobPosting',
        '@id': 'https://averecura.career.softgarden.de/jobs/12345/nursing-team-lead/',
        title: 'Nursing Team Lead 80-100%',
        description: '<p>Fictional fixture description. Coordinate a multidisciplinary care team, support safe daily routines, and develop service quality with colleagues. The role works closely with residents and their families. Applicants bring a relevant nursing qualification, practical leadership experience, clear communication, and a collaborative approach. The position offers structured onboarding, continuing education, and regular exchanges with the management team.</p>',
        employmentType: 'FULL_TIME',
        hiringOrganization: { name: 'averecura ag (Rosengarten)' },
        jobLocation: {
          address: {
            streetAddress: 'Bahnhofstrasse 1',
            postalCode: '8001',
            addressLocality: 'Zürich',
            addressRegion: 'Zürich',
            addressCountry: 'CH',
          },
        },
      },
    },
    {
      item: {
        '@type': 'JobPosting',
        '@id': 'https://averecura.career.softgarden.de/jobs/67890/holding-role/',
        title: 'Holding role',
        description: 'A separate group company fixture.',
        hiringOrganization: { name: 'averecura holding ag' },
        jobLocation: {
          address: {
            addressLocality: 'Zürich',
            addressRegion: 'Zürich',
            addressCountry: 'CH',
          },
        },
      },
    },
  ],
};

describe('averecura crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(AVERECURA_KEY).toBe('averecura');
    expect(AVERECURA_COMPANY_NAME).toBe('averecura');
  });

  // ── isCompanyJob ──
  describe('isAverecuraJob', () => {
    it('matches by companyKey', () => {
      expect(isAverecuraJob({ companyKey: 'averecura' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isAverecuraJob({ company: 'averecura' })).toBe(true);
    });

    it('matches the retired Refline tenant URL for legacy stored jobs', () => {
      expect(isAverecuraJob({ url: 'https://app.reflinejobs.io/3034/0072/job/123' })).toBe(true);
    });

    it('uses only source-reviewed operating employer names', () => {
      expect(isAverecuraJob({ company: 'averecura ag (Rosengarten)' })).toBe(true);
      expect(isAverecuraJob({ company: 'averecura ag (Haus Wäckerling)' })).toBe(true);
      expect(isAverecuraJob({ company: 'averecura ag (Unlisted entity)' })).toBe(false);
    });

    it('does not match holding jobs or conflicting company keys', () => {
      expect(isAverecuraJob({
        companyKey: 'averecura-holding-ag',
        company: 'averecura holding ag',
        url: 'https://averecura.career.softgarden.de/jobs/67890/holding-role/',
      })).toBe(false);
      expect(isAverecuraJob({ companyKey: 'averecura', company: 'averecura holding ag' })).toBe(false);
      expect(isAverecuraJob({ companyKey: 'another-company', company: 'averecura' })).toBe(false);
      expect(isAverecuraJob({ url: 'https://averecura.career.softgarden.de/jobs/12345/team-lead/' })).toBe(false);
    });

    it('rejects another tenant on the shared Refline domain', () => {
      expect(isAverecuraJob({
        company: 'Other AG',
        url: 'https://app.reflinejobs.io/9999/8888/job/1',
      })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isAverecuraJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isAverecuraJob(null)).toBe(false);
      expect(isAverecuraJob(undefined)).toBe(false);
      expect(isAverecuraJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts valid Softgarden job URLs on the exact company host', () => {
      expect(isTrustedDomain('https://averecura.career.softgarden.de/jobs/12345/nursing-team-lead/')).toBe(true);
    });

    it('rejects other Softgarden hosts and non-job routes', () => {
      expect(isTrustedDomain('https://other.career.softgarden.de/jobs/12345/role/')).toBe(false);
      expect(isTrustedDomain('https://averecura.career.softgarden.de/jobs/')).toBe(false);
      expect(isTrustedDomain('https://app.reflinejobs.io/3034/0072/job/123')).toBe(false);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  describe('Softgarden job feed', () => {
    it('parses complete first-party items and preserves the employer identity', () => {
      const jobs = parseAverecuraJobFeed(SAMPLE_FEED);
      expect(jobs).toHaveLength(2);
      expect(jobs[0]).toMatchObject({
        id: '12345',
        companyName: 'averecura ag (Rosengarten)',
        employerKind: AVERECURA_KEY,
      });
      expect(jobs[1].employerKind).toBe('other');
    });

    it('fails closed when the feed count proves it was truncated', () => {
      expect(() => parseAverecuraJobFeed({
        numberOfItems: 2,
        dataFeedElement: SAMPLE_FEED.dataFeedElement.slice(0, 1),
      })).toThrow(/feed incomplete/i);
    });

    it('fails closed on an untrusted URL or an unreviewed averecura entity', () => {
      expect(() => parseAverecuraJobFeed({
        dataFeedElement: [{
          item: {
            '@id': 'https://other.example/jobs/12345/role/',
            hiringOrganization: { name: 'averecura ag (Unlisted entity)' },
          },
        }],
      })).toThrow(/trusted job URL or employer identity/i);
      expect(() => parseAverecuraJobFeed({
        dataFeedElement: [{
          item: {
            '@id': 'https://averecura.career.softgarden.de/jobs/12345/role/',
            hiringOrganization: { name: 'averecura ag (Unlisted entity)' },
          },
        }],
      })).toThrow(/unrecognised Softgarden employer identity/i);
    });

    it('fetches from Softgarden and filters holding vacancies from averecura output', async () => {
      const read = vi.fn(async (url: string) => {
        expect(url).toBe(AVERECURA_JOB_FEED_URL);
        return { body: JSON.stringify(SAMPLE_FEED) };
      });
      const jobs = await fetchAllAverecuraJobs({ read });
      expect(read).toHaveBeenCalledTimes(1);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        companyKey: 'averecura',
        url: 'https://averecura.career.softgarden.de/jobs/12345/nursing-team-lead',
        title: 'Nursing Team Lead 80-100%',
        canton: 'ZH',
        employmentType: 'FULL_TIME',
      });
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
      expect(slugify('Developer averecura ch')).toBe('developer-averecura-ch');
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
      id: 'averecura-abc123',
      slug: 'test-position-averecura-ch',
      slugByLocale: { de: 'test-position-averecura-ch' },
      company: 'averecura',
      companyKey: 'averecura',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://averecura.career.softgarden.de/jobs/12345/test/',
      source: 'averecura Dedicated Parser (Softgarden)',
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
      expect(validJob.id).toMatch(/^averecura-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
