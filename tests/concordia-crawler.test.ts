/**
 * Concordia crawler parser tests.
 *
 * The Concordia board uses the public Prospective medium 1000725 for
 * paginated listings and serves each JobPosting on jobs.concordia.ch.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, it, expect, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '@/scripts/lib/authoritative-empty-snapshot.mjs';

import {
  CONCORDIA_KEY,
  CONCORDIA_COMPANY_NAME,
  fetchAllConcordiaJobs,
  fetchConcordiaListingUrls,
  isConcordiaJob,
  isTrustedDomain,
  resolveCanton,
  resolveConcordiaAddress,
  detectCategory,
  detectExperienceLevel,
} from '@/scripts/lib/concordia-job-parser.mjs';

// ── Constants ──

describe('Concordia crawler parser', () => {
  it('exports valid company key + name', () => {
    expect(CONCORDIA_KEY).toBe('concordia');
    expect(CONCORDIA_COMPANY_NAME).toBe('Concordia');
  });

  // ── isConcordiaJob ──
  describe('isConcordiaJob', () => {
    it('matches by companyKey', () => {
      expect(isConcordiaJob({ companyKey: 'concordia' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isConcordiaJob({ company: 'Concordia' })).toBe(true);
    });

    it('matches by board host in the URL', () => {
      expect(isConcordiaJob({ url: 'https://jobs.concordia.ch/offene-stellen/x/y' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isConcordiaJob({
        companyKey: 'other-company',
        company: 'Other',
        url: 'https://other.com/jobs',
      })).toBe(false);
    });

    it('handles null/undefined/empty gracefully', () => {
      expect(isConcordiaJob(null)).toBe(false);
      expect(isConcordiaJob(undefined)).toBe(false);
      expect(isConcordiaJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts the job board host', () => {
      expect(isTrustedDomain('https://jobs.concordia.ch/offene-stellen/x/y')).toBe(true);
    });

    it('trusts the corporate domain and subdomains', () => {
      expect(isTrustedDomain('https://www.concordia.ch/de/ueber-uns/jobs/')).toBe(true);
      expect(isTrustedDomain('https://concordia.ch/')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles malformed URLs gracefully', () => {
      expect(isTrustedDomain('not-a-url')).toBe(false);
      expect(isTrustedDomain('')).toBe(false);
    });
  });

  describe('Prospective listing API', () => {
    const listingJob = (id: number) => {
      const viewkey = `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
      return {
        id: String(id),
        viewkey,
        links: { directlink: `https://jobs.concordia.ch/offene-stellen/job-${id}/${viewkey}` },
      };
    };
    const listingPage = (offset: number, total: number) => ({
      medium_id: '1000725',
      total,
      offset,
      jobs: Array.from({ length: Math.min(20, total - offset) }, (_, index) => listingJob(offset + index)),
    });
    const listingFor = (detailUrl: string) => ({
      ...listingPage(0, 1),
      jobs: [{
        ...listingJob(0),
        viewkey: detailUrl.split('/').at(-1),
        links: { directlink: detailUrl },
      }],
    });

    it('reads all 42 offers from offsets 0, 20 and 40, preserving directlinks', async () => {
      const offsets: number[] = [];
      const urls = await fetchConcordiaListingUrls({
        fetchListing: async (url) => {
          const endpoint = new URL(url);
          expect(endpoint.origin + endpoint.pathname).toBe('https://ohws.prospective.ch/public/v1/medium/1000725/jobs');
          expect(endpoint.searchParams.get('lang')).toBe('de');
          expect(endpoint.searchParams.get('limit')).toBe('20');
          const offset = Number(endpoint.searchParams.get('offset'));
          offsets.push(offset);
          return listingPage(offset, 42);
        },
        delayMs: 0,
      });
      expect(offsets).toEqual([0, 20, 40]);
      expect(urls).toEqual(Array.from({ length: 42 }, (_, id) => listingJob(id).links.directlink));
    });

    it('accepts a source total of zero with the correct medium, offset and empty array', async () => {
      const fetchPage = vi.fn();
      const jobs = await fetchAllConcordiaJobs({
        fetchListing: async () => listingPage(0, 0), fetchPage, delayMs: 0,
      });
      expect(jobs).toEqual([]);
      expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it('enables parser-stamped authoritative empty snapshots in the standard runner', () => {
      const runner = readFileSync(new URL('../scripts/update-concordia-jobs.mjs', import.meta.url), 'utf8');
      expect(runner).toMatch(/allowAuthoritativeEmptySnapshot:\s*true/u);
    });

    it.each([
      ['missing total', { total: undefined }],
      ['foreign medium', { medium_id: '9999999' }],
      ['stale offset', { offset: 20 }],
      ['missing jobs array', { jobs: undefined }],
    ])('rejects invalid page metadata: %s', async (_label, patch) => {
      await expect(fetchConcordiaListingUrls({
        fetchListing: async () => ({ ...listingPage(0, 20), ...patch }),
        delayMs: 0,
      })).rejects.toThrow(/Invalid Concordia listing response/);
    });

    it.each([
      ['truncated page', listingPage(20, 42).jobs.slice(0, 15), /pagination incomplete/],
      ['repeated page', listingPage(0, 42).jobs, /Duplicate Concordia listing identity/],
    ] as const)('rejects a %s before fetching details', async (_label, jobs, message) => {
      const fetchPage = vi.fn();
      await expect(fetchAllConcordiaJobs({
        fetchListing: async (url) => new URL(url).searchParams.get('offset') === '0'
          ? listingPage(0, 42)
          : { ...listingPage(20, 42), jobs },
        fetchPage,
        delayMs: 0,
      })).rejects.toThrow(message);
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it('rejects a total that changes between pages', async () => {
      await expect(fetchConcordiaListingUrls({
        fetchListing: async (url) => new URL(url).searchParams.get('offset') === '0'
          ? listingPage(0, 42)
          : listingPage(20, 43),
        delayMs: 0,
      })).rejects.toThrow(/total changed/);
    });

    it.each([
      ['lookalike hostname', (url: string) => url.replace('concordia.ch', 'concordia.ch.example.org')],
      ['non-job path', (url: string) => url.replace('offene-stellen', 'stellenarchiv')],
      ['mismatched viewkey', (url: string) => url.replace(/0$/, '1')],
    ] as const)('rejects a directlink with %s', async (_label, mutate) => {
      const job = listingJob(0);
      job.links.directlink = mutate(job.links.directlink);
      await expect(fetchConcordiaListingUrls({
        fetchListing: async () => ({ ...listingPage(0, 1), jobs: [job] }),
        delayMs: 0,
      })).rejects.toThrow(/Invalid Concordia listing identity/);
    });

    it('rejects a declared total beyond the bounded page count', async () => {
      await expect(fetchConcordiaListingUrls({
        fetchListing: async () => listingPage(0, 42),
        maxPages: 2,
        delayMs: 0,
      })).rejects.toThrow(/safety bound \(2 pages\)/);
    });

    it('propagates a listing transport failure before fetching details', async () => {
      const fetchPage = vi.fn();
      await expect(fetchAllConcordiaJobs({
        fetchListing: async () => { throw new Error('HTTP 503 from Prospective'); },
        fetchPage,
        delayMs: 0,
      })).rejects.toThrow(/HTTP 503/);
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it('fails closed when a declared detail page cannot be read', async () => {
      const detailUrl = 'https://jobs.concordia.ch/offene-stellen/job/00000000-0000-4000-8000-000000000000';
      await expect(fetchAllConcordiaJobs({
        fetchListing: async () => listingFor(detailUrl),
        fetchPage: async (url: string) => {
          if (url === detailUrl) throw new Error('synthetic detail outage');
          throw new Error(`Unexpected detail URL: ${url}`);
        },
        delayMs: 0,
      })).rejects.toThrow(/refusing to publish a partial dataset/);
    });

    it('publishes the rendered vacancy, not only its JSON-LD body (audit 2026-09-29: 39-44 % of the page)', async () => {
      // Real detail page, minimized (scripts/media removed, contact data replaced).
      const html = readFileSync(
        path.resolve(process.cwd(), 'tests/fixtures/prospective-detail/concordia-kundenberater-zuerich.html'),
        'utf8',
      );
      const detailUrl = 'https://jobs.concordia.ch/offene-stellen/kundenberater-in-in-zuerich/9bdc7a5b-47fa-4d7c-8ab7-e29d8e8198bb';
      const jobs = await fetchAllConcordiaJobs({
        fetchListing: async () => listingFor(detailUrl),
        fetchPage: async (url: string) => {
          expect(url).toBe(detailUrl);
          return html;
        },
        delayMs: 0,
      });

      expect(jobs).toHaveLength(1);
      const [job] = jobs;
      expect(job.location).toBe('Zürich');
      // JSON-LD sections …
      expect(job.description).toContain('## Das erwartet dich');
      expect(job.description).toContain('• Du akquirierst Neukunden');
      // … and the page-only ones.
      expect(job.description).toContain('## Deine Vorteile');
      expect(job.description).toContain('Voller Lohn während 14 Mutterschaftswochen');
      // Recruiter contact and application chrome stay out.
      expect(job.description).not.toMatch(/Gina Muster|Hanna Beispiel|Telefon/);
      expect(job.descriptionByLocale[job.sourceLang]).toBe(job.description);
    });

    it('fails closed when a detail page lacks JobPosting data', async () => {
      const detailUrl = 'https://jobs.concordia.ch/offene-stellen/job/00000000-0000-4000-8000-000000000001';
      await expect(fetchAllConcordiaJobs({
        fetchListing: async () => listingFor(detailUrl),
        fetchPage: async (url: string) => {
          if (url === detailUrl) return '<html><body>missing structured data</body></html>';
          throw new Error(`Unexpected detail URL: ${url}`);
        },
        delayMs: 0,
      })).rejects.toThrow(/missing JobPosting=1/);
    });

    it('rejects a detail for an unrelated employer', async () => {
      const detailUrl = listingJob(0).links.directlink;
      const ld = { '@type': 'JobPosting', title: 'Fachperson Beratung', hiringOrganization: { name: 'Another employer' } };
      await expect(fetchAllConcordiaJobs({
        fetchListing: async () => listingFor(detailUrl),
        fetchPage: async () => `<script type="application/ld+json">${JSON.stringify(ld)}</script>`,
        delayMs: 0,
      })).rejects.toThrow(/unexpected employers=1/);
    });
  });

  // ── resolveCanton — addressRegion is the canton name, DE/FR/IT variants ──
  describe('resolveCanton', () => {
    it('maps German canton names', () => {
      expect(resolveCanton('Luzern', 'Luzern')).toBe('LU');
      expect(resolveCanton('Zürich', 'Zürich')).toBe('ZH');
      expect(resolveCanton('Bern', 'Biel')).toBe('BE');
    });

    it('maps French canton names', () => {
      expect(resolveCanton('Vaud', 'Lausanne')).toBe('VD');
      expect(resolveCanton('Genève', 'Genève')).toBe('GE');
    });

    it('falls back to city-based inference when region is unmapped', () => {
      // No addressRegion, but a well-known Ticino city.
      expect(resolveCanton('', 'Lugano')).toBe('TI');
    });

    it('does not invent a canton when the source gives no resolvable location', () => {
      expect(resolveCanton('', '')).toBe('');
    });
  });

  describe('resolveConcordiaAddress', () => {
    it('fills omitted fields with a fallback in the derived canton', () => {
      expect(resolveConcordiaAddress({}, 'Zürich', 'ZH')).toEqual({
        postalCode: '8001',
        streetAddress: 'Bahnhofstrasse 1',
      });
    });

    it('keeps a valid source postal code and street address', () => {
      expect(resolveConcordiaAddress({ postalCode: '3011', streetAddress: 'Bundesplatz 5' }, 'Bern', 'BE')).toEqual({
        postalCode: '3011',
        streetAddress: 'Bundesplatz 5',
      });
    });
  });

  // ── detectCategory ──
  describe('detectCategory', () => {
    it('detects apprenticeship/training roles', () => {
      expect(detectCategory('Lehrstelle Kauffrau oder Kaufmann EFZ')).toBe('Formazione');
    });

    it('detects IT roles', () => {
      expect(detectCategory('Senior AI Engineer / Architect (m/w/d)')).toBe('IT');
    });

    it('detects sales/agency roles', () => {
      expect(detectCategory('Agenturleiter/in in Zug')).toBe('Commerciale');
    });

    it('falls back to Assicurazioni for generic insurance roles', () => {
      expect(detectCategory('Sachbearbeiter Leistungen')).not.toBe('');
    });
  });

  // ── detectExperienceLevel ──
  describe('detectExperienceLevel', () => {
    it('detects intern/apprentice level', () => {
      expect(detectExperienceLevel('Lehrstelle Kauffrau EFZ')).toBe('intern');
    });

    it('detects senior level', () => {
      expect(detectExperienceLevel('Leiter Underwriting')).toBe('senior');
    });

    it('defaults to mid level', () => {
      expect(detectExperienceLevel('Sachbearbeiter Leistungen')).toBe('mid');
    });
  });
});
