import { describe, expect, it, vi } from 'vitest';
import {
  MEDIAMARKT_KEY,
  MEDIAMARKT_COMPANY_NAME,
  fetchAllMediamarktJobs,
  parseMediamarktListing,
  isMediamarktJob,
  isTrustedDomain,
} from '../scripts/lib/mediamarkt-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

const recentSourceDate = () => new Date(Date.now() - 3 * 86_400_000).toISOString();

describe('MediaMarkt crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(MEDIAMARKT_KEY).toBe('mediamarkt');
    expect(MEDIAMARKT_COMPANY_NAME).toBe('MediaMarkt');
  });

  // ── isCompanyJob ──
  describe('isMediamarktJob', () => {
    it('matches by companyKey', () => {
      expect(isMediamarktJob({ companyKey: 'mediamarkt' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isMediamarktJob({ company: 'MediaMarkt' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isMediamarktJob({ url: 'https://mediamarkt.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isMediamarktJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isMediamarktJob(null)).toBe(false);
      expect(isMediamarktJob(undefined)).toBe(false);
      expect(isMediamarktJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://mediamarkt.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.mediamarkt.ch/job/456')).toBe(true);
    });

    it('trusts the official MediaMarkt SuccessFactors career host', () => {
      expect(isTrustedDomain('https://careers.mediamarktsaturn.com/job-invite/100208/?locale=de_CH')).toBe(true);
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
      expect(slugify('Developer mediamarkt ch')).toBe('developer-mediamarkt-ch');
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
      id: 'mediamarkt-abc123',
      slug: 'test-position-mediamarkt-ch',
      slugByLocale: { de: 'test-position-mediamarkt-ch' },
      company: 'MediaMarkt',
      companyKey: 'mediamarkt',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://mediamarkt.ch/jobs/test',
      source: 'MediaMarkt Dedicated Parser',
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
      expect(validJob.id).toMatch(/^mediamarkt-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });
});

describe('MediaMarkt SuccessFactors', () => {
  const row = (brand: string, id: string) =>
    `<tr><td><a href="/${brand}/job/Basel-Smartbar-4053/${id}/">Mitarbeiter*in Smartbar</a></td></tr>`;
  const page = (first: number, last: number, total: number, rows: string) =>
    `<table id="searchresults" aria-label="Search results for CH. Results ${first} to ${last} of ${total}">${rows}</table>`;
  const detail = `<div itemscope itemtype="http://schema.org/JobPosting">
    <meta itemprop="streetAddress" content="Basel, CH, 4053">
    <meta itemprop="datePosted" content="${recentSourceDate()}">
    <span itemprop="description" xml:lang="de-CH"><p>${'Wir beraten Kunden an der Smartbar, prüfen Geräte und dokumentieren Reparaturen. Das Team organisiert Ersatzteile und stimmt Termine mit der Werkstatt ab. '.repeat(4)}</p></span>
  </div>`;

  it('segue startrow, filtra il marchio e usa CAP e località dalla scheda', async () => {
    const requestTimes: number[] = [];
    const fetchPage = vi.fn(async (url: string) => {
      requestTimes.push(Date.now());
      const parsed = new URL(url);
      if (parsed.pathname !== '/search/') return detail;
      expect(parsed.searchParams.get('locationsearch')).toBe('CH');
      return parsed.searchParams.has('startrow')
        ? page(2, 2, 2, row('MediaMarktCH', '1467585233'))
        : page(1, 1, 2, row('AltroMarchio', '123'));
    });
    vi.useFakeTimers();
    const jobs = await (async () => {
      try {
        const result = fetchAllMediamarktJobs({ fetchPage });
        await vi.runAllTimersAsync();
        return await result;
      } finally {
        vi.useRealTimers();
      }
    })();
    expect(requestTimes.slice(1).map((time, index) => time - requestTimes[index])).toEqual([1000, 1000]);
    expect(fetchPage.mock.calls[1][0]).toContain('startrow=1');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: 'mediamarkt-1467585233', canton: 'BS', postalCode: '4053',
      addressLocality: 'Basel', addressCountry: 'CH', sourceLang: 'de',
      description: expect.stringContaining('Smartbar'),
      postingDateSource: 'reported',
    });
    expect(jobs[0]).not.toHaveProperty('streetAddress');
  });

  it.each([
    'Search results for CH. Page 1 of 1, Results 1 to 1 of 1',
    'Suchergebnisse für CH. Seite 1 von 1, Ergebnisse 1 bis 1 von 1',
    'Résultats de la recherche pour CH. Page 1 sur 1, Résultats 1 à 1 sur 1',
  ])('legge il conteggio nella lingua della risposta: %s', (label) => {
    const html = page(1, 1, 1, row('MediaMarktCH', '123')).replace(/aria-label="[^"]*"/, `aria-label="${label}"`);
    expect(parseMediamarktListing(html)).toMatchObject({ first: 1, last: 1, total: 1 });
  });

  it('rifiuta un conteggio assente o incompatibile con le righe', () => {
    expect(() => parseMediamarktListing(page(1, 2, 2, row('MediaMarktCH', '123')))).toThrow(/incompleta/);
    expect(() => parseMediamarktListing(row('MediaMarktCH', '123'))).toThrow(/conteggio/);
  });

  it('rifiuta l’intero snapshot quando una scheda non ha il corpo', async () => {
    const fetchPage = async (url: string) => url.includes('/search/')
      ? page(1, 1, 1, row('MediaMarktCH', '123')) : '<html></html>';
    await expect(fetchAllMediamarktJobs({ fetchPage })).rejects.toThrow(/schede incomplete 1\/1/);
  });
});

it('pubblica quattro schede e conserva quella incompleta tramite la pipeline parziale', async () => {
  const ids = [1, 2, 3, 4, 5];
  const url = 'https://careers.mediamarktsaturn.com/MediaMarktCH/job/Basel/1/';
  const previous = { id: 'mediamarkt-1', companyKey: 'mediamarkt', url };
  const body = 'Wir beraten Kunden und dokumentieren Reparaturen mit unserer Werkstatt. '.repeat(8);
  const fetchPage = async (target: string) => target.includes('/search/')
    ? `<table id="searchresults" aria-label="Results 1 to 5 of 5">${ids.map(id =>
      `<tr><td><a href="/MediaMarktCH/job/Basel/${id}/">Techniker Basel</a></td></tr>`).join('')}</table>`
    : target === url ? '<html></html>' : `<div itemtype="https://schema.org/JobPosting">
        <meta itemprop="streetAddress" content="Basel, CH, 4053"><div itemprop="description">${body}</div></div>`;
  const jobs = await fetchAllMediamarktJobs({ existingJobs: [previous], fetchPage, detailDelayMs: 0 });
  expect(jobs).toHaveLength(4);
  expect(jobs).toMatchObject({ incompleteDetailSnapshot: true, fetchOutcome: 'source_extraction_failed', retiredSourceProof: [] });
  const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');
  const merged = mergePreserveLocaleData([previous], jobs, { retainMissingJobs: true, preserveUnobservedOnIncompleteDetail: true });
  expect(merged).toContainEqual(previous);
});
