import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  fetchAllKantonAargauJobs,
  parseAgJobsApi,
  extractAgJobPosting,
  KANTON_AARGAU_KEY,
  KANTON_AARGAU_COMPANY_NAME,
  isKantonAargauJob,
  isTrustedDomain,
} from '../scripts/lib/kanton-aargau-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import * as platform from '../scripts/lib/prospective-platform-fetch.mjs';
import { isConnectionLevelFetchError } from '../scripts/lib/transient-fetch.mjs';

const { prospectivePlatformFetch } = platform;

describe('Kanton Aargau crawler parser', () => {
  // -- Constants --
  it('exports valid company key and name', () => {
    expect(KANTON_AARGAU_KEY).toBe('kanton-aargau');
    expect(KANTON_AARGAU_COMPANY_NAME).toBe('Kanton Aargau');
  });

  // -- isCompanyJob --
  describe('isKantonAargauJob', () => {
    it('matches by companyKey', () => {
      expect(isKantonAargauJob({ companyKey: 'kanton-aargau' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isKantonAargauJob({ company: 'Kanton Aargau' })).toBe(true);
    });

    it('matches by ag.ch URL', () => {
      expect(isKantonAargauJob({ url: 'https://www.ag.ch/de/ueber-uns/jobs-karriere/offene-stellen/stellenmarkt' })).toBe(true);
    });

    it('matches by Umantis tenant URL', () => {
      expect(isKantonAargauJob({ url: 'https://recruitingapp-12705.umantis.com/Vacancies/10927/Application/CheckLogin/1' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isKantonAargauJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isKantonAargauJob(null)).toBe(false);
      expect(isKantonAargauJob(undefined)).toBe(false);
      expect(isKantonAargauJob({})).toBe(false);
    });
  });

  // -- isTrustedDomain --
  describe('isTrustedDomain', () => {
    it('trusts ag.ch primary domain', () => {
      expect(isTrustedDomain('https://ag.ch/de/jobs')).toBe(true);
    });

    it('trusts ag.ch subdomains', () => {
      expect(isTrustedDomain('https://www.ag.ch/de/ueber-uns/jobs-karriere/offene-stellen/stellenmarkt')).toBe(true);
    });

    it('trusts the job-market pages and their Prospective apply redirect', () => {
      expect(isTrustedDomain('https://jobs.ag.ch/offene-stellen/juristisches-praktikum/f931e82c-ed5b-4ed8-bd63-17355638c2ff')).toBe(true);
      expect(isTrustedDomain('https://ohws.prospective.ch/public/v1/redirect/f931e82c-ed5b-4ed8-bd63-17355638c2ff/ats/')).toBe(true);
    });

    it('no longer trusts the retired Umantis back office', () => {
      expect(isTrustedDomain('https://recruitingapp-12705.umantis.com/Vacancies/10927/Application/CheckLogin/1')).toBe(false);
      expect(isTrustedDomain('https://recruitingapp-999999.umantis.com/Jobs/All')).toBe(false);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('rejects domains containing ag.ch as substring', () => {
      expect(isTrustedDomain('https://notag.ch/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  // -- slugify (imported from crawler-template) --
  describe('slugify', () => {
    it('converts title to URL-safe slug', () => {
      const slug = slugify('Software Engineer (m/f/d)');
      expect(slug).toBe('software-engineer-m-f-d');
    });

    it('strips diacritics', () => {
      expect(slugify('Ingénieur qualité')).toBe('ingenieur-qualite');
    });

    it('handles German umlauts', () => {
      const slug = slugify('Leiterin Sektion Revision Aargau');
      expect(slug).toMatch(/^[a-z0-9-]+$/);
      expect(slug).not.toContain('ä');
      expect(slug).not.toContain('ü');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Sachbearbeiter kanton-aargau ch')).toBe('sachbearbeiter-kanton-aargau-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  // -- Job Shape Validation --
  describe('job shape', () => {
    const validJob = {
      id: 'kanton-aargau-61b3a948a8d6',
      slug: 'leiterin-leiter-sektion-revision-kanton-aargau-ch',
      slugByLocale: { de: 'leiterin-leiter-sektion-revision-kanton-aargau-ch' },
      company: 'Kanton Aargau',
      companyKey: 'kanton-aargau',
      companyDomain: 'ag.ch',
      title: 'Leiterin / Leiter Sektion Revision 80-100%',
      titleByLocale: { de: 'Leiterin / Leiter Sektion Revision 80-100%' },
      description: 'Leiterin / Leiter Sektion Revision 80-100% — offene Stelle beim Kanton Aargau, direkt auf dem offiziellen Stellenportal der Kantonalen Verwaltung ausgeschrieben. Der Kanton Aargau zählt mit rund 700\'000 Einwohnerinnen und Einwohnern zu den bevölkerungsreichsten Kantonen der Schweiz und ist einer der grössten Arbeitgeber der Region. Als öffentliche Verwaltung beschäftigt er Mitarbeitende in der kantonalen Verwaltung, den Gerichten, der Kantonspolizei und im Bildungswesen und bietet vielfältige, sinnstiftende Karrieremöglichkeiten in unterschiedlichen Fachbereichen.',
      descriptionByLocale: { de: 'Leiterin / Leiter Sektion Revision 80-100% — offene Stelle beim Kanton Aargau, direkt auf dem offiziellen Stellenportal der Kantonalen Verwaltung ausgeschrieben.' },
      location: 'Aarau',
      canton: 'AG',
      url: 'https://jobs.ag.ch/offene-stellen/leiterin-leiter-sektion-revision/0b6b1b5e-0000-4000-8000-000000000000',
      source: 'Kanton Aargau Dedicated Parser (ag.ch job market)',
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),
      addressLocality: 'Aarau',
      streetAddress: 'Bahnhofstrasse 2',
      postalCode: '5000',
      addressCountry: 'CH',
      country: 'CH',
      category: 'Amministrazione',
      contract: 'full-time',
      employmentType: 'FULL_TIME',
      experienceLevel: 'senior',
      sector: 'Amministrazione Pubblica',
      currency: 'CHF',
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

    it('has all recommended fields', () => {
      const recommended = [
        'addressLocality', 'streetAddress', 'postalCode', 'addressCountry', 'country',
        'category', 'contract', 'employmentType', 'experienceLevel',
        'sector', 'currency',
      ];
      for (const field of recommended) {
        expect(validJob).toHaveProperty(field);
      }
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^kanton-aargau-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });

    it('description has minimum 50 words (thin-content floor)', () => {
      const wordCount = validJob.description.split(/\s+/).filter(Boolean).length;
      expect(wordCount).toBeGreaterThanOrEqual(50);
    });

    it('sector is Amministrazione Pubblica', () => {
      expect(validJob.sector).toBe('Amministrazione Pubblica');
    });

    it('URL points to the vacancy page of the official job market', () => {
      expect(validJob.url).toMatch(/^https:\/\/jobs\.ag\.ch\/offene-stellen\//);
    });
  });

  // Issue 5253: the Umantis back office listed 423 rows (~110 from 2020-2022,
  // repeated titles, synthesised body); the canton's job market lists the open
  // vacancies with full ads. Real API payload and page, minimised.
  describe('official job market', () => {
    const fixture = (name: string) => readFileSync(resolve(__dirname, 'fixtures', 'kanton-aargau', name), 'utf8');

    it('reads one entry per vacancy from the jobs-proxy API', () => {
      const entries = parseAgJobsApi(JSON.parse(fixture('jobs-proxy-sample.json')));
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({
        id: '10199001',
        title: 'Juristisches Praktikum 100%',
        url: 'https://jobs.ag.ch/offene-stellen/juristisches-praktikum/f931e82c-ed5b-4ed8-bd63-17355638c2ff',
        location: 'Schafisheim',
        department: 'Strassenverkehrsamt',
        pensum: '80 - 100%',
        term: 'befristet',
      });
    });

    it('publishes the JSON-LD ad with lists, the benefits and the workplace address', () => {
      const detail = extractAgJobPosting(fixture('detail-juristisches-praktikum.html'));
      expect(detail.description).toContain('Spannende Aufgaben warten:\n• Abklärung und Beurteilung rechtlicher Fragestellungen');
      expect(detail.description).toContain('Was du mitbringst:\n• Abgeschlossenes juristisches Studium');
      expect(detail.description).toContain('Dein Arbeitsumfeld');
      expect(detail.description).toContain('Benefits\nGesund bleiben\n• Ganzheitliches Betriebliches Gesundheitsmanagement');
      expect(detail.description).not.toMatch(/&#39;|<[a-z]/i);
      expect(detail).toMatchObject({ addressLocality: 'Schafisheim', postalCode: '5503', streetAddress: 'Länzert 2' });
    });

    it('returns an empty body when the page has no JobPosting', () => {
      expect(extractAgJobPosting('<html><body><p>Seite nicht gefunden</p></body></html>').description).toBe('');
    });
  });

  // Review of PR 10336: the board is published whole or not at all. A partial
  // API answer or an unreadable vacancy page must fail the run (exit non-zero
  // from the runner) so the pipeline keeps the slice it already has.
  describe('fetchAllKantonAargauJobs — all-or-nothing snapshot', () => {
    const fixture = (name: string) => readFileSync(resolve(__dirname, 'fixtures', 'kanton-aargau', name), 'utf8');
    const api = (patch: Record<string, unknown> = {}) => JSON.stringify({ ...JSON.parse(fixture('jobs-proxy-sample.json')), ...patch });
    const detailHtml = fixture('detail-juristisches-praktikum.html');
    const serve = (routes: (url: string) => Response) => {
      const fetchMock = vi.fn(async (input: string | URL) => routes(String(input)));
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    };
    const isApi = (url: string) => url.includes('/io/jobs-proxy/jobs');

    // Transient statuses are retried with the shared backoff; keep it instant.
    // The Prospective queue runs for real, on a clock that does not make the test wait.
    let now: number;
    beforeEach(() => {
      vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
      now = Date.now() + 86_400_000; // past the slot any earlier test left behind
      vi.spyOn(platform, 'prospectivePlatformFetch').mockImplementation((fetchImpl, options) => prospectivePlatformFetch(fetchImpl, {
        ...options, now: () => now, wait: async (ms: number) => { now += ms; },
      }));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it('fails when the API declares more vacancies than it returned', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const fetchMock = serve((url) => (isApi(url) ? new Response(api({ total: 3 })) : new Response(detailHtml)));
      await expect(fetchAllKantonAargauJobs()).rejects.toThrow(/reports 3 vacancies but returned 2/);
      // No vacancy page is read: nothing partial is assembled.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('fails with the HTTP status when a vacancy page answers 500, and publishes no stand-in', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      serve((url) => (isApi(url) ? new Response(api()) : new Response('oops', { status: 500 })));
      const err = await fetchAllKantonAargauJobs().then(() => null, (e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/HTTP 500 from https:\/\/jobs\.ag\.ch\//);
      expect(err.status).toBe(500);
      // A status means the source answered: the pipeline must not treat it as
      // a connection-level soft exit.
      expect(isConnectionLevelFetchError(err)).toBe(false);
    });

    it('rescues a 200 anti-bot detail page through the shared HTML transport', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const challenge = '<html><head><title>Just a moment...</title></head><body>'
        + 'Checking your browser before accessing this site.</body></html>';
      const fetchMock = serve((url) => {
        if (isApi(url)) return new Response(api());
        if (url.startsWith('https://r.jina.ai/')) return new Response(detailHtml);
        return new Response(challenge);
      });

      const jobs = await fetchAllKantonAargauJobs();

      expect(jobs).toHaveLength(2);
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://r.jina.ai/'))).toBe(true);
    });

    it('rescues a WAF status on a vacancy page without weakening hard failures', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetchMock = serve((url) => {
        if (isApi(url)) return new Response(api());
        if (url.startsWith('https://r.jina.ai/')) return new Response(detailHtml);
        return new Response('Forbidden', { status: 403 });
      });

      const jobs = await fetchAllKantonAargauJobs();

      expect(jobs).toHaveLength(2);
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://r.jina.ai/'))).toBe(true);
    });

    it('retries a transient 503 on a vacancy page instead of failing the board (corpus run 36778255557)', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let unavailable = 1;
      const fetchMock = serve((url) => {
        if (isApi(url)) return new Response(api());
        if (unavailable > 0) {
          unavailable -= 1;
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(detailHtml);
      });
      const jobs = await fetchAllKantonAargauJobs();
      expect(jobs).toHaveLength(2);
      // API + 2 vacancy pages + 1 retried page.
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('fails when a vacancy page carries no ad body', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      serve((url) => (isApi(url) ? new Response(api()) : new Response('<html><body><p>Seite nicht gefunden</p></body></html>')));
      await expect(fetchAllKantonAargauJobs()).rejects.toThrow(/has no ad body/);
    });

    // Invented board: `count` vacancies, the page of every id in `gone` answers
    // `status`, the others serve the fixture ad.
    const board = (count: number) => JSON.stringify({
      total: count,
      jobs: Array.from({ length: count }, (_, i) => ({
        id: `9000${i}`,
        title: `Sachbearbeiter Testamt ${i} 80%`,
        links: { directlink: `https://jobs.ag.ch/offene-stellen/test-stelle-${i}/00000000-0000-4000-8000-00000000000${i}` },
        attributes: { '20': ['Aarau'], '40': ['80%'] },
      })),
    });
    const serveBoard = (count: number, gone: number[], status = 404) => serve((url) => {
      if (isApi(url)) return new Response(board(count));
      const idx = gone.find((i) => url.includes(`/test-stelle-${i}/`));
      return idx === undefined ? new Response(detailHtml) : new Response('Not found', { status });
    });

    it('excludes a vacancy whose page answers 404 and publishes the other nine (1 of 10)', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      serveBoard(10, [4]);
      const jobs = await fetchAllKantonAargauJobs();
      expect(jobs).toHaveLength(9);
      expect(jobs.some((job: { url: string }) => job.url.includes('/test-stelle-4/'))).toBe(false);
      // Logged with id and URL, and counted for the crawler summary.
      expect(warn.mock.calls.some(([line]) => String(line).includes('90004') && String(line).includes('/test-stelle-4/'))).toBe(true);
      expect(jobs.detailDrop).toEqual({ candidates: 10, gone: 1, rejected: 0, dropped: 1 });
    });

    it('treats HTTP 410 like 404', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      serveBoard(10, [0], 410);
      expect(await fetchAllKantonAargauJobs()).toHaveLength(9);
    });

    it('does not mark a complete board with detailDrop', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      serve((url) => (isApi(url) ? new Response(api()) : new Response(detailHtml)));
      const jobs = await fetchAllKantonAargauJobs();
      expect(jobs.detailDrop).toBeUndefined();
    });

    it('keeps the 404 exclusion at the ceiling (3 of 20 = 15%) and fails above it (4 of 20)', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      serveBoard(20, [1, 2, 3]);
      expect(await fetchAllKantonAargauJobs()).toHaveLength(17);
      vi.unstubAllGlobals();
      serveBoard(20, [1, 2, 3, 4]);
      await expect(fetchAllKantonAargauJobs()).rejects.toThrow(/4\/20 vacancy pages answer 404\/410/);
    });

    it('fails when the source answers 404 to every vacancy page, and stops reading early', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetchMock = serveBoard(10, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      await expect(fetchAllKantonAargauJobs()).rejects.toThrow(/2\/10 vacancy pages answer 404\/410/);
      // API + 2 pages: the run stops at the first excess, it does not walk the board.
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('keeps a persistent 503 on one vacancy page fatal (not a closed vacancy)', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      serveBoard(10, [3], 503);
      const err = await fetchAllKantonAargauJobs().then(() => null, (e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.status).toBe(503);
      expect(err.message).toMatch(/HTTP 503 from https:\/\/jobs\.ag\.ch\//);
    });

    it('keeps a persistent 429 fatal, after two bounded rounds of the shared queue', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetchMock = serveBoard(10, [3], 429);
      // `retryExhausted` is what makes the pipeline keep the slice instead of failing as a source break.
      await expect(fetchAllKantonAargauJobs()).rejects.toMatchObject({ status: 429, retryExhausted: true });
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/test-stelle-3/'))).toHaveLength(6);
      // No page after the one that is refused.
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/test-stelle-4/'))).toBe(false);
    });

    it('reads the vacancy pages one per slot of the Prospective queue', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const starts: number[] = [];
      serve((url) => {
        if (isApi(url)) return new Response(board(4));
        starts.push(now);
        return new Response(detailHtml);
      });
      expect(await fetchAllKantonAargauJobs()).toHaveLength(4);
      expect(starts.slice(1).map((at, i) => at - starts[i])).toEqual([2_500, 2_500, 2_500]);
    });

    it('waits out a platform 429 and still publishes the whole board', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const refused: number[] = [];
      serve((url) => {
        if (isApi(url)) return new Response(board(3));
        // One whole round refused (three requests), then the platform answers again.
        if (url.includes('/test-stelle-1/') && refused.length < 3) {
          refused.push(now);
          return new Response('', { status: 429, headers: { 'Retry-After': '30' } });
        }
        return new Response(detailHtml);
      });
      expect(await fetchAllKantonAargauJobs()).toHaveLength(3);
      expect(refused.slice(1).map((at, i) => at - refused[i])).toEqual([30_000, 30_000]);
    });

    it('keeps a 200 page without ad body fatal even when another page is 404', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      serve((url) => {
        if (isApi(url)) return new Response(board(10));
        if (url.includes('/test-stelle-2/')) return new Response('Not found', { status: 404 });
        if (url.includes('/test-stelle-5/')) return new Response('<html><body><p>Seite nicht gefunden</p></body></html>');
        return new Response(detailHtml);
      });
      await expect(fetchAllKantonAargauJobs()).rejects.toThrow(/vacancy 90005 has no ad body/);
    });

    it('publishes every vacancy with its page body when the board is complete', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      serve((url) => (isApi(url) ? new Response(api()) : new Response(detailHtml)));
      const jobs = await fetchAllKantonAargauJobs();
      expect(jobs).toHaveLength(2);
      const body = extractAgJobPosting(detailHtml).description;
      for (const job of jobs) {
        expect(job.description.startsWith(body)).toBe(true);
        expect(job.description).not.toContain(`${job.title} — Kanton Aargau.`);
      }
    });
  });
});
