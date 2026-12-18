import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  KSML_KEY,
  KSML_COMPANY_NAME,
  isKsmlJob,
  isTrustedDomain,
  fetchAllKsmlJobs,
} from '../scripts/lib/ksml-job-parser.mjs';
import { fingerprintJob } from '../scripts/lib/dedicated-crawler-common.mjs';
import { identityUrlKey, mergeUrlKey } from '../scripts/lib/job-url-key.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

const API_URL = 'https://www.bkd.apps.be.ch/ksml/ws/stellen';
const fixtureId = 98765;
const fixtureDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const [year, month, day] = fixtureDate.split('-');
const indexRow = { id: fixtureId, stellentitel: 'Lehrperson Primarstufe', plz: '3000', ort: 'Bern' };
const detail = {
  id: fixtureId,
  publikationsstatus: 'PUBLISHED',
  stellentitel: 'Lehrperson Primarstufe',
  organisation: { name: 'Beispielschule', plz: '3000', ort: 'Bern' },
  inseratesprache: 'D',
  arbeitspensum: { label: { de: 'Teilzeit', fr: 'Temps partiel' }, code: '3' },
  funktion: { label: { de: 'Lehrperson', fr: 'Enseignant' } },
  publishedOn: `${day}.${month}.${year} 10:57`,
  aufgaben: 'Unterricht nach Lehrplan und individuelle Förderung im Klassenverband. Die Lehrperson bereitet wöchentlich abwechslungsreiche Lektionen vor und bespricht die Lernfortschritte regelmässig mit der Klasse und dem pädagogischen Team vor Ort.',
  wirBieten: 'Interessante Stelle mit Unterstützung durch ein kollegiales Team. Die Schule stellt Unterrichtsmaterial bereit und ermöglicht die Teilnahme an internen Fortbildungen sowie den Austausch mit Lehrpersonen aus anderen Klassen.',
  kontakt: 'Schulleitung\nFiktive Kontaktperson\nBeispielweg 5',
};

function mockSource(posting: unknown = detail, rows = [indexRow]) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === API_URL) return Response.json(rows);
    if (url === `${API_URL}/${fixtureId}`) return Response.json(posting);
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('KSML (Kanton Bern) crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(KSML_KEY).toBe('ksml');
    expect(KSML_COMPANY_NAME).toBe('KSML — Kantonaler Stellenmarkt für Lehrerinnen und Lehrer (Kanton Bern)');
  });

  // ── isCompanyJob ──
  describe('isKsmlJob', () => {
    it('matches by companyKey', () => {
      expect(isKsmlJob({ companyKey: 'ksml' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isKsmlJob({ company: 'KSML — Kantonaler Stellenmarkt für Lehrerinnen und Lehrer (Kanton Bern)' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isKsmlJob({ url: 'https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/35547' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(
        isKsmlJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })
      ).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isKsmlJob(null)).toBe(false);
      expect(isKsmlJob(undefined)).toBe(false);
      expect(isKsmlJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts the ksml.apps.be.ch host', () => {
      expect(isTrustedDomain('https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/35547')).toBe(true);
      expect(isTrustedDomain('https://ksml.apps.be.ch/')).toBe(true);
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
      const slug = slugify('Lehrperson Primarstufe, 60-80%');
      expect(slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });

    it('builds slug with organisation/city suffix inline', () => {
      expect(slugify('lehrperson primarstufe schule bern')).toBe(
        'lehrperson-primarstufe-schule-bern'
      );
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    const validJob = {
      id: 'ksml-abc123',
      slug: 'test-position-schule-bern',
      slugByLocale: { de: 'test-position-schule-bern' },
      company: KSML_COMPANY_NAME,
      companyKey: 'ksml',
      companyDomain: 'ksml.apps.be.ch',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description long enough to satisfy the fifty word minimum content guard used across every dedicated crawler in this repository, so the automated thin-content check passes cleanly during validation runs without any additional padding text required here at all today, even after accounting for whitespace splitting and word boundary edge cases across locales and punctuation marks throughout this fixture string.',
      descriptionByLocale: {
        de: 'A test job description long enough to satisfy the fifty word minimum content guard used across every dedicated crawler in this repository, so the automated thin-content check passes cleanly during validation runs without any additional padding text required here at all today, even after accounting for whitespace splitting and word boundary edge cases across locales and punctuation marks throughout this fixture string.',
      },
      location: 'Bern',
      canton: 'BE',
      url: 'https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/35547',
      source: 'KSML Dedicated Parser (ws/stellen JSON API)',
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),

      addressLocality: 'Bern',
      addressRegion: 'BE',
      streetAddress: 'Bern',
      postalCode: '3000',
      addressCountry: 'CH',
      country: 'CH',
      employmentType: 'FULL_TIME',
      postedDate: new Date().toISOString().slice(0, 10),
      applyUrl: 'https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/35547',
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

    it('has the structured-data fields required by Non-Negotiable #3', () => {
      const structuredDataFields = [
        'postalCode', 'streetAddress', 'title', 'description',
        'postedDate', 'company', 'addressLocality', 'employmentType',
      ];
      for (const field of structuredDataFields) {
        expect(validJob).toHaveProperty(field);
      }
    });

    it('description is at least 50 words (Non-Negotiable #4 thin-content floor)', () => {
      const wordCount = validJob.description.split(/\s+/).filter(Boolean).length;
      expect(wordCount).toBeGreaterThanOrEqual(50);
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^ksml-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });

  // ── fetchAllKsmlJobs — graceful degradation + real API contract ──
  describe('fetchAllKsmlJobs — graceful degradation', () => {
    const realFetch = globalThis.fetch;

    beforeEach(() => {
      process.env.JOBS_CRAWLER_RETRY_BASE_MS = '0';
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      globalThis.fetch = realFetch;
      delete process.env.JOBS_CRAWLER_RETRY_BASE_MS;
    });

    it('propagates on total network failure (caught by the standard crawler pipeline, not swallowed here)', async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new Error('ENOTFOUND ksml.apps.be.ch');
      }) as any;

      await expect(fetchAllKsmlJobs()).rejects.toThrow(/ENOTFOUND/);
    });

    it('propagates when the API errors (caught by the standard crawler pipeline, not swallowed here)', async () => {
      globalThis.fetch = vi.fn(async () => new Response('', { status: 500 })) as any;

      await expect(fetchAllKsmlJobs()).rejects.toThrow(/HTTP 500/);
    });

    it('joins the public index with the published detail and preserves historical identity', async () => {
      const fetchMock = mockSource();
      const jobs = await fetchAllKsmlJobs();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([API_URL, `${API_URL}/${fixtureId}`]);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        companyKey: 'ksml',
        canton: 'BE',
        country: 'CH',
        sourceLang: 'de',
        postalCode: '3000',
        addressLocality: 'Bern',
        streetAddress: 'Beispielweg 5',
        employmentType: 'PART_TIME',
        postedDate: fixtureDate,
        url: `https://www.bkd.apps.be.ch/ksml/stellen/ad/${fixtureId}`,
      });
      expect(isTrustedDomain(jobs[0].url)).toBe(true);
      expect(isKsmlJob({ url: jobs[0].url })).toBe(true);
      expect(isTrustedDomain('https://www.bkd.apps.be.ch/other/')).toBe(false);
      expect(jobs[0].description).toContain('Aufgaben\nUnterricht nach Lehrplan');
      expect(jobs[0].description).not.toContain('Fiktive Kontaktperson');
      const legacyUrl = `https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/${fixtureId}`;
      expect(mergeUrlKey(jobs[0].url)).toBe(mergeUrlKey(legacyUrl));
      expect(identityUrlKey(jobs[0].url)).toBe(legacyUrl.replace('/?', '?'));
      expect(identityUrlKey(jobs[0].url)).toBe(identityUrlKey(legacyUrl));
      expect(fingerprintJob(jobs[0])).toBe(
        `url|https://www.ksml.apps.be.ch/ksml?q=stellen%2fad%2f${fixtureId}`,
      );
    });

    it('maps French details and keeps the source body floor', async () => {
      mockSource({ ...detail, inseratesprache: 'F', aufgaben: 'Enseignement primaire.', wirBieten: '' });
      const jobs = await fetchAllKsmlJobs();
      expect(jobs[0].sourceLang).toBe('fr');
      expect(jobs[0].descriptionByLocale).toEqual({ fr: '' });
    });

    it.each([
      { id: 123 },
      { publikationsstatus: 'DRAFT' },
      { stellentitel: {} },
    ])('rejects an incomplete inventory when the detail conflicts with the index (%j)', async (override) => {
      mockSource({ ...detail, ...override });
      await expect(fetchAllKsmlJobs()).rejects.toThrow(/Inconsistent KSML detail/);
    });

    it('rejects duplicate IDs in the public index', async () => {
      mockSource(detail, [indexRow, indexRow]);
      await expect(fetchAllKsmlJobs()).rejects.toThrow(/Duplicate KSML index ID/);
    });
  });
});
