import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  PFISTER_KEY,
  PFISTER_COMPANY_NAME,
  fetchAllPfisterJobs,
  isPfisterJob,
  isTrustedDomain,
} from '../scripts/lib/pfister-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';

function htmlResponse(status: number, body: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Pfister crawler parser', () => {
  describe('source-proven empty board', () => {
    const refline = 'https://apply.refline.ch/424626';
    const boardUrl = `${refline}/search.html?lang=de`;
    const detailUrl = (id: string, revision = 1) => `${refline}/${id}/pub/${revision}/index.html`;
    const existingJobs = ['11001', '11002'].map((externalId) => ({
      companyKey: PFISTER_KEY, externalId, url: detailUrl(externalId),
    }));
    const doc = (body: string) => `<!DOCTYPE html><html lang="de"><body>${body}</body></html>`;
    const board = doc(`<form action="${refline}/search.html?target=search" method="post">
      <select><option value="pfister">Möbel Pfister AG</option><option value="service">Pfister Vorhang Service AG</option></select>
      <div id="resultLenght"> </div>
    </form>`);
    const missing = (text: string) => doc(`<div id="content"><div id="missing">${text}</div></div>`);
    const terminal = missing('<div>Sorry, das Inserat ist nicht verfügbar</div><div>Das Inserat ist nicht mehr publiziert</div>');
    const alternateTerminal = missing('<div>Die Stelle ist nicht verfügbar.</div><div>Entweder&nbsp;ist der Link falsch,&nbsp;oder die Stelle wurde entfernt.</div>');
    const zero = { totalHits: 0, currentPage: 1, numPages: 0, documents: [] };
    const response = (url: string, body: string, status = 200) => Object.assign(htmlResponse(status, body), {
      url,
      json: async () => JSON.parse(body),
    });

    function stubSource(overrides: {
      initialBoard?: string;
      freshBoard?: string;
      search?: (url: string) => Response;
      detail?: (url: string) => Response;
    } = {}) {
      const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
        if (url === boardUrl) {
          const html = options?.redirect === 'error'
            ? overrides.freshBoard ?? board
            : overrides.initialBoard ?? board;
          return response(url, html);
        }
        if (new URL(url).hostname === 'job-search-api.jobs.ch') {
          expect(new URL(url).searchParams.get('companyIds')).toBe('102113');
          return overrides.search?.(url) ?? response(url, JSON.stringify(zero));
        }
        if (url === detailUrl('11001') || url === detailUrl('11002')) {
          return overrides.detail?.(url) ?? response(url, url === detailUrl('11001') ? terminal : alternateTerminal);
        }
        throw new Error(`Unexpected fixture URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('requires the real board, the scoped profile zero and closure of every saved job', async () => {
      const fetchMock = stubSource();
      const jobs = await fetchAllPfisterJobs({ existingJobs });
      expect(jobs).toHaveLength(0);
      expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
      expect(Reflect.get(jobs, 'authoritativeEmptyEvidence')).toContain('2 stored detail(s) terminal');
      expect(fetchMock.mock.calls.filter(([url]) => url.includes('/pub/')).map(([url]) => url))
        .toEqual(existingJobs.map(({ url }) => url));
    });

    it('accepts the tenant\'s own single no-vacancies notice in the result container', async () => {
      const notice = board.replace('<div id="resultLenght"> </div>',
        '<div id="resultLenght">\n        <div>Zurzeit sind keine Vakanzen verfügbar.</div>\n      </div>');
      expect(notice).not.toBe(board);
      stubSource({ initialBoard: notice, freshBoard: notice });
      const jobs = await fetchAllPfisterJobs({ existingJobs });
      expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    });

    it.each([
      ['another wording', '<div>Keine Treffer.</div>'],
      ['the notice with extra content', '<div>Zurzeit sind keine Vakanzen verfügbar.</div><div>Mehr</div>'],
      ['the notice next to a listing row', '<div>Zurzeit sind keine Vakanzen verfügbar.</div><table><tr><td class="position">Stelle</td></tr></table>'],
      ['the notice with a link', '<div>Zurzeit sind keine Vakanzen verfügbar. <a href="/x">Info</a></div>'],
    ])('keeps the slice when the result container holds %s', async (_label, inner) => {
      const changed = board.replace('<div id="resultLenght"> </div>', `<div id="resultLenght">${inner}</div>`);
      stubSource({ initialBoard: changed, freshBoard: changed });
      expect(isAuthoritativeEmptySnapshot(await fetchAllPfisterJobs({ existingJobs }))).toBe(false);
    });

    it('re-verifies persisted zero even after the active slice has no jobs', async () => {
      const fetchMock = stubSource();
      expect(isAuthoritativeEmptySnapshot(await fetchAllPfisterJobs({ existingJobs: [] }))).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['unknown listing shell', { initialBoard: doc('<div id="resultLenght"></div>') }],
      ['truncated listing', { freshBoard: board.replace('</body></html>', '') }],
      ['listing link missed by the regular parser', { freshBoard: board.replace('</form>', '<a href=./11001/pub/1/index.html>Active</a></form>') }],
      ['profile with an active job', { search: (url: string) => response(url, JSON.stringify({ ...zero, totalHits: 1 })) }],
      ['profile response with an inconsistent inventory', { search: (url: string) => response(url, JSON.stringify({ ...zero, documents: [{}] })) }],
      ['profile temporarily unavailable', { search: (url: string) => response(url, '', 503) }],
      ['profile malformed JSON', { search: (url: string) => response(url, '<html>') }],
      ['one detail still live', { detail: (url: string) => response(url, url === detailUrl('11001') ? terminal : doc('<h1 id="bTitle">Offene Stelle</h1>')) }],
      ['one detail temporarily unavailable', { detail: (url: string) => url === detailUrl('11001') ? response(url, terminal) : response(url, '', 503) }],
      ['generic terminal wording outside the missing view', { detail: (url: string) => response(url, terminal.replace('id="missing"', 'data-id="missing"')) }],
      ['contradictory live structured data', { detail: (url: string) => response(url, terminal.replace('</body>', '<script type="application/ld+json">{"@type":"JobPosting","title":"Open"}</script></body>')) }],
      ['alternate response URL', { detail: () => response(`${refline}/positionclosed.html`, terminal) }],
    ] satisfies Array<[string, Parameters<typeof stubSource>[0]]>)('preserves the slice on %s', async (_label, overrides) => {
      stubSource(overrides);
      const jobs = await fetchAllPfisterJobs({ existingJobs });
      expect(jobs).toHaveLength(0);
      expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
    });

    it.each([
      { ...existingJobs[0], externalId: '11003' },
      { ...existingJobs[0], url: 'https://apply.refline.ch/640332/11001/pub/1/index.html' },
      { ...existingJobs[0], url: detailUrl('11001', 2) },
    ])('preserves the slice on a saved identity conflict', async (conflict) => {
      const fetchMock = stubSource();
      expect(isAuthoritativeEmptySnapshot(await fetchAllPfisterJobs({
        existingJobs: [existingJobs[0], conflict],
      }))).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(PFISTER_KEY).toBe('pfister');
    expect(PFISTER_COMPANY_NAME).toBe('Möbel Pfister AG');
  });

  // ── isCompanyJob ──
  describe('isPfisterJob', () => {
    it('matches by companyKey', () => {
      expect(isPfisterJob({ companyKey: 'pfister' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isPfisterJob({ company: 'Möbel Pfister AG' })).toBe(true);
    });

    it('matches by URL domain (corporate site)', () => {
      expect(isPfisterJob({ url: 'https://www.pfister.ch/de/karriere/123' })).toBe(true);
    });

    it('matches by Refline tenant listing URL', () => {
      expect(isPfisterJob({ url: 'https://apply.refline.ch/424626/11001/pub/1' })).toBe(true);
    });

    it('rejects unrelated jobs (incl. other Pfister-named companies)', () => {
      expect(isPfisterJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
      // Angst+Pfister, Carrosserie Pfister AG and PFISTERER are unrelated
      // companies that merely share the "Pfister" surname/brand token — the
      // matcher must not false-positive on the bare word.
      expect(isPfisterJob({ company: 'Angst+Pfister AG', url: 'https://www.angst-pfister.com/jobs/1' })).toBe(false);
      expect(isPfisterJob({ company: 'Carrosserie Pfister AG', url: 'https://www.carrosserie-pfister.ch/jobs/1' })).toBe(false);
      expect(isPfisterJob({ company: 'PFISTERER Holding AG', url: 'https://www.pfisterer.com/jobs/1' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isPfisterJob(null)).toBe(false);
      expect(isPfisterJob(undefined)).toBe(false);
      expect(isPfisterJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts corporate domain', () => {
      expect(isTrustedDomain('https://www.pfister.ch/de/karriere/123')).toBe(true);
    });

    it('trusts Refline tenant domain', () => {
      expect(isTrustedDomain('https://apply.refline.ch/424626/11001/pub/1')).toBe(true);
    });

    it('rejects a Refline URL for a different tenant', () => {
      expect(isTrustedDomain('https://apply.refline.ch/640332/0052/pub/2/index.html')).toBe(false);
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
      const slug = slugify('Verkaufsberater/in Möbel (Suhr)');
      expect(slug).toBe('verkaufsberater-in-mobel-suhr');
    });

    it('strips diacritics', () => {
      expect(slugify('Küchenberater Zürich')).toBe('kuchenberater-zurich');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Verkaufsberater pfister suhr')).toBe('verkaufsberater-pfister-suhr');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    // A minimal valid job for reference (mirrors what fetchAllPfisterJobs emits
    // via the shared createReflineParser factory — see
    // scripts/lib/refline-common.mjs). NB: streetAddress is intentionally NOT a
    // parser-level field here — the shared Refline factory never invents one;
    // it is synthesized downstream at SSG-render time from
    // `build-plugins/shared/companyHqAddresses.ts` (curated 'pfister' entry:
    // Bernstrasse Ost 49, 5034 Suhr) + `scripts/lib/crawler-location-config.mjs`
    // (COMPANY_HQ 'pfister' entry), per Non-Negotiable #3's "safe default, not
    // removed check".
    const longDescription = [
      'Als Verkaufsberater/in bei Möbel Pfister AG betreust du unsere Kundschaft',
      'kompetent und freundlich in unserer Filiale in Suhr und berätst sie',
      'zu unserem gesamten Möbel- und Einrichtungssortiment inklusive Polstermöbel, Küchen und',
      'Wohnaccessoires. Du erstellst Kundenaufträge, koordinierst Lieferungen und Montagetermine und',
      'sorgst für eine ansprechende Warenpräsentation auf der Verkaufsfläche. Wir bieten',
      'dir eine faire Anstellung, vielfältige Weiterbildungsmöglichkeiten und ein motiviertes Team',
      'in einem der grössten Möbelhäuser der Schweiz, Teil der XXXLutz Gruppe.',
    ].join(' ');

    const validJob = {
      id: 'pfister-abc123def456',
      slug: 'verkaufsberater-in-pfister-suhr',
      slugByLocale: { de: 'verkaufsberater-in-pfister-suhr' },
      company: 'Möbel Pfister AG',
      companyKey: 'pfister',
      companyDomain: 'pfister.ch',
      title: 'Verkaufsberater/in Möbel (m/w/d)',
      titleByLocale: { de: 'Verkaufsberater/in Möbel (m/w/d)' },
      description: longDescription,
      descriptionByLocale: { de: longDescription },
      location: 'Suhr',
      canton: 'AG',
      url: 'https://apply.refline.ch/424626/11001/pub/1',
      source: 'Möbel Pfister AG Dedicated Parser (Refline 424626)',
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),
      // ── Recommended fields (structured-data completeness, Non-Negotiable #3) ──
      addressLocality: 'Suhr',
      addressRegion: 'AG',
      addressCountry: 'CH',
      country: 'CH',
      postalCode: '5034',
      category: 'Retail',
      contract: 'full-time',
      employmentType: 'FULL_TIME',
      experienceLevel: 'mid',
      sector: 'Retail / Furniture',
      currency: 'CHF',
      featured: false,
      postedDate: new Date().toISOString().split('T')[0],
      applyUrl: 'https://apply.refline.ch/424626/11001/pub/1',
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

    it('has the fields required for job-page structured data (baseSalary source inputs)', () => {
      // baseSalary and streetAddress are synthesized downstream from curated
      // company-HQ / canton-capital safe defaults (see comment above); these
      // are the per-job inputs the parser is responsible for supplying.
      const structuredDataInputs = [
        'postalCode', 'title', 'description',
        'addressLocality', 'addressCountry', 'employmentType', 'postedDate',
      ];
      for (const field of structuredDataInputs) {
        expect(validJob).toHaveProperty(field);
        expect(validJob[field]).toBeTruthy();
      }
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^pfister-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });

    // ── Non-Negotiable #4: never accept indexed thin content under 50 words ──
    it('description meets the 50-word thin-content floor', () => {
      const wordCount = validJob.description.split(/\s+/).filter(Boolean).length;
      expect(wordCount).toBeGreaterThanOrEqual(50);
    });
  });

  // ── Graceful degradation: source unreachable must not throw ──
  describe('fetchAllPfisterJobs graceful degradation', () => {
    it('resolves to an empty array (not a throw) when the Refline listing is unreachable', async () => {
      // A persistent, non-retryable, non-WAF HTTP status (404) so the shared
      // fetchHtml() helper (scripts/lib/hospital-custom-html-helpers.mjs) fails
      // fast on the first attempt without retry/backoff or a Jina-proxy
      // rescue attempt — exercising the top-level try/catch in
      // createReflineParser's fetchAllJobs() (scripts/lib/refline-common.mjs)
      // that logs a warning and returns [] instead of throwing.
      const fetchMock = vi.fn().mockResolvedValue(htmlResponse(404, ''));
      vi.stubGlobal('fetch', fetchMock);

      const jobs = await fetchAllPfisterJobs();
      expect(jobs).toEqual([]);
    });

    it('resolves to an empty array when the listing host is unreachable at the network level', async () => {
      // A connection-level failure (no HTTP response) additionally routes
      // through the Jina-proxy rescue path in fetchHtml() before giving up
      // (see scripts/lib/hospital-custom-html-helpers.mjs). Zero out every
      // retry/backoff knob and trip the Jina breaker open so the whole chain
      // fails fast and deterministically instead of racing real backoff
      // timers, while still exercising the same top-level safe-fail (`[]`,
      // not a throw) as a real broad-outage run would hit.
      const savedEnv = {
        JOBS_CRAWLER_RETRIES: process.env.JOBS_CRAWLER_RETRIES,
        JOBS_CRAWLER_RETRY_BASE_MS: process.env.JOBS_CRAWLER_RETRY_BASE_MS,
        JOBS_JINA_RETRIES: process.env.JOBS_JINA_RETRIES,
        JOBS_JINA_RETRY_BASE_MS: process.env.JOBS_JINA_RETRY_BASE_MS,
      };
      process.env.JOBS_CRAWLER_RETRIES = '0';
      process.env.JOBS_CRAWLER_RETRY_BASE_MS = '0';
      // NB: jina-proxy.mjs reads these via `Number(env) || fallback`, so an
      // explicit '0' is falsy and silently falls back to the default (2) —
      // a pre-existing env-parsing quirk, out of scope to fix here. Use '1'
      // (truthy) to keep this test fast without fighting that fallback.
      process.env.JOBS_JINA_RETRIES = '1';
      process.env.JOBS_JINA_RETRY_BASE_MS = '1';

      try {
        const netErr = Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'ENOTFOUND' },
        });
        const fetchMock = vi.fn().mockRejectedValue(netErr);
        vi.stubGlobal('fetch', fetchMock);

        const jobs = await fetchAllPfisterJobs();
        expect(jobs).toEqual([]);
      } finally {
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  });
});
