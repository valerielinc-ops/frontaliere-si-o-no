import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  GALLIKER_KEY,
  GALLIKER_COMPANY_NAME,
  fetchGallikerListingEntries,
  isGallikerJob,
  isTrustedDomain,
} from '../scripts/lib/galliker-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { extractRexxDetail, parseRexxListing } from '../scripts/lib/rexx-systems-job-parser-common.mjs';

const GALLIKER_ATS_HOST = 'galliker-portal.rexx-systems.com';
const LISTING_URL = `https://${GALLIKER_ATS_HOST}/stellenangebote.html`;

function listingEntry(id: number, title = `Galliker position ${id}`) {
  const detailUrl = `https://${GALLIKER_ATS_HOST}/Galliker-position-de-j${id}.html`;
  return `<div class="joboffer_container" onclick="window.location.href='${detailUrl}'"><a target="_self" href="${detailUrl}">${title}</a></div>`;
}

function listingPage(ids: number[], nextStart?: number) {
  const nextLink = nextStart === undefined ? '' : `<a href="/stellenangebote.html?start=${nextStart}">weiter</a>`;
  return `<html><body>${ids.map((id) => listingEntry(id)).join('')}${nextLink}</body></html>`;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Galliker crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(GALLIKER_KEY).toBe('galliker');
    expect(GALLIKER_COMPANY_NAME).toBe('Galliker Transport AG');
  });

  // ── isCompanyJob ──
  describe('isGallikerJob', () => {
    it('matches by companyKey', () => {
      expect(isGallikerJob({ companyKey: 'galliker' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isGallikerJob({ company: 'Galliker Transport AG' })).toBe(true);
    });

    it('matches by galliker.com URL', () => {
      expect(isGallikerJob({ url: 'https://www.galliker.com/jobs-karriere/offene-stellen/chje246-42' })).toBe(true);
    });

    it('matches by the current REXX ATS detail URL', () => {
      expect(isGallikerJob({ url: `https://${GALLIKER_ATS_HOST}/Chauffeur-de-j42.html` })).toBe(true);
    });

    it('continues matching legacy Refline tenant URLs in existing records', () => {
      expect(isGallikerJob({ url: 'https://apply.refline.ch/878019/0042/pub/42/index.html' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isGallikerJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isGallikerJob(null)).toBe(false);
      expect(isGallikerJob(undefined)).toBe(false);
      expect(isGallikerJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts the corporate domain', () => {
      expect(isTrustedDomain('https://www.galliker.com/jobs-karriere/offene-stellen/chje246-42')).toBe(true);
    });

    it('trusts the current REXX ATS host', () => {
      expect(isTrustedDomain(`https://${GALLIKER_ATS_HOST}/Chauffeur-de-j42.html`)).toBe(true);
    });

    it('continues trusting the legacy Refline ATS host', () => {
      expect(isTrustedDomain('https://apply.refline.ch/878019/0042/pub/42/index.html')).toBe(true);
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
      const slug = slugify('Chauffeur C / CE (a)');
      expect(slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Chauffeure C / CE galliker Altishofen')).toContain('galliker');
    });
  });

  // ── REXX listing reuse (shared factory, not duplicated) ──
  describe('parseRexxListing (shared rexx-systems parser)', () => {
    it('parses Galliker REXX joboffer_container cards', () => {
      const listings = parseRexxListing(listingPage([43, 42]));
      expect(listings).toHaveLength(2);
      expect(listings[0]).toMatchObject({ id: '43', title: 'Galliker position 43' });
      expect(listings[0].detailUrl).toBe(`https://${GALLIKER_ATS_HOST}/Galliker-position-de-j43.html`);
      expect(listings[1].id).toBe('42');
    });
  });

  describe('Galliker listing pagination', () => {
    it('follows the source pagination links and returns all 39 listed positions', async () => {
      const pages = new Map<string, string>();
      const pageCounts = [10, 10, 10, 9];
      let id = 1000;
      for (let page = 0; page < pageCounts.length; page += 1) {
        const ids = Array.from({ length: pageCounts[page] }, () => id++);
        pages.set(page === 0 ? LISTING_URL : `${LISTING_URL}?start=${page * 10}`, listingPage(
          ids,
          page < pageCounts.length - 1 ? (page + 1) * 10 : undefined,
        ));
      }
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const html = pages.get(String(input));
        return new Response(html || '', { status: html ? 200 : 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const listings = await fetchGallikerListingEntries();

      expect(listings).toHaveLength(39);
      expect(new Set(listings.map((listing) => listing.id)).size).toBe(39);
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        LISTING_URL,
        `${LISTING_URL}?start=10`,
        `${LISTING_URL}?start=20`,
        `${LISTING_URL}?start=30`,
      ]);
    });

    it('fails closed when a full listing page has no next-page evidence', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(listingPage(
        Array.from({ length: 10 }, (_, index) => 2000 + index),
      ), { status: 200 })));

      await expect(fetchGallikerListingEntries()).rejects.toThrow(/full but exposes no next page/);
    });
  });

  it('extracts source-backed REXX detail for a Galliker job', () => {
    const detailUrl = `https://${GALLIKER_ATS_HOST}/Chauffeur-de-j42.html`;
    const posting = {
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      url: detailUrl,
      title: 'Chauffeur CE Autotransporte (a)',
      description: '<p>Von unserem Logistikzentrum in Altishofen aus beliefern wir die ganze Schweiz.</p><ul><li>Führerausweis CE</li><li>Erfahrung im Strassentransport</li></ul>',
      datePosted: '2026-12-27',
      employmentType: 'FULL_TIME',
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressCountry: 'CH', addressLocality: 'Altishofen', addressRegion: 'LU', postalCode: '6246', streetAddress: 'Kantonsstrasse 2' } },
    };
    const detail = extractRexxDetail(`<script type="application/ld+json">${JSON.stringify(posting)}</script><h1>${posting.title}</h1>`, detailUrl);

    expect(detail.title).toBe(posting.title);
    expect(detail.description).toContain('Führerausweis CE');
    expect(detail.datePosted).toBe('2026-12-27');
    expect(detail.sourceAddresses).toContainEqual(expect.objectContaining({ addressLocality: 'Altishofen', addressRegion: 'LU', postalCode: '6246' }));
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    const validJob = {
      id: 'galliker-abc123',
      slug: 'chauffeure-c-ce-a-galliker-altishofen',
      slugByLocale: { de: 'chauffeure-c-ce-a-galliker-altishofen' },
      company: 'Galliker Transport AG',
      companyKey: 'galliker',
      companyDomain: 'galliker.com',
      title: 'Chauffeure C / CE (a)',
      titleByLocale: { de: 'Chauffeure C / CE (a)' },
      description: 'Von unserem Logistikzentrum in Altishofen aus beliefern wir die gesamte Schweiz.',
      descriptionByLocale: { de: 'Von unserem Logistikzentrum in Altishofen aus beliefern wir die gesamte Schweiz.' },
      location: 'Altishofen',
      canton: 'LU',
      url: `https://${GALLIKER_ATS_HOST}/Chauffeur-de-j42.html`,
      source: `Galliker Dedicated Parser (REXX Systems ${GALLIKER_ATS_HOST})`,
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),
      addressLocality: 'Altishofen',
      addressRegion: 'LU',
      addressCountry: 'CH',
      country: 'CH',
      postalCode: '6246',
      streetAddress: 'Kantonsstrasse 2',
      title2: undefined,
      employmentType: 'FULL_TIME',
      datePosted: '2024-03-21',
      hiringOrganization: { name: 'Galliker Transport AG' },
      jobLocation: { addressLocality: 'Altishofen' },
      baseSalary: { min: 55000, max: 70000, currency: 'CHF' },
    };

    it('has all AGENTS.md #3 required structured-data fields (or safe defaults)', () => {
      const required = [
        'postalCode', 'streetAddress', 'title', 'description', 'datePosted',
        'employmentType',
      ];
      for (const field of required) {
        expect(validJob).toHaveProperty(field);
        expect(validJob[field as keyof typeof validJob]).toBeTruthy();
      }
      expect(validJob.hiringOrganization.name).toBeTruthy();
      expect(validJob.jobLocation).toBeTruthy();
      expect(validJob.baseSalary).toBeTruthy();
    });

    it('has all crawler-template required fields', () => {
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
      expect(validJob.id).toMatch(/^galliker-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});
