import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  BRACK_ALLTRON_KEY,
  BRACK_ALLTRON_COMPANY_NAME,
  brackAlltronMatchKey,
  fetchAllBrackAlltronJobs,
  isBrackAlltronJob,
  isTrustedDomain,
} from '../scripts/lib/brack-alltron-job-parser.mjs';
import { restoreExistingSlugIdentity, slugify } from '../scripts/lib/crawler-template.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { mergeJobIdentity } from '../scripts/lib/job-match-key.mjs';
import { resolveSchemaPostingDate } from '../scripts/lib/job-posting-date.mjs';

describe('Brack.Alltron AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(BRACK_ALLTRON_KEY).toBe('brack-alltron');
    expect(BRACK_ALLTRON_COMPANY_NAME).toBe('Brack.Alltron AG');
  });

  // ── isCompanyJob ──
  describe('isBrackAlltronJob', () => {
    it('matches by companyKey', () => {
      expect(isBrackAlltronJob({ companyKey: 'brack-alltron' })).toBe(true);
    });

    it('matches by company name', () => {
      expect(isBrackAlltronJob({ company: 'Brack.Alltron AG' })).toBe(true);
    });

    it('matches by URL domain', () => {
      expect(isBrackAlltronJob({ url: 'https://brack.ch/jobs/123' })).toBe(true);
    });

    it('rejects unrelated jobs', () => {
      expect(isBrackAlltronJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isBrackAlltronJob(null)).toBe(false);
      expect(isBrackAlltronJob(undefined)).toBe(false);
      expect(isBrackAlltronJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://brack.ch/unternehmen/jobs')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://jobs.brack.ch/offene-stellen/123')).toBe(true);
    });

    it('trusts the Prospective.ch board host', () => {
      expect(isTrustedDomain('https://jobs.brackalltron.ch/offene-stellen/senior-software-engineer/abc')).toBe(true);
    });

    it('trusts the Alltron and Competec corporate domains', () => {
      expect(isTrustedDomain('https://alltron.ch/de/logistikzentrum')).toBe(true);
      expect(isTrustedDomain('https://jobs.competec.ch/offene-stellen/123')).toBe(true);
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
      expect(slugify('Logistician brack-alltron ch')).toBe('logistician-brack-alltron-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  it('trusts only the employer Recruitee tenant', () => {
    expect(isTrustedDomain('https://brackalltronag.recruitee.com/o/vacancy')).toBe(true);
    expect(isTrustedDomain('https://wrong.recruitee.com/o/vacancy')).toBe(false);
    expect(isBrackAlltronJob({ url: 'https://other.example/brack.ch/o/vacancy' })).toBe(false);
  });
});

const tenant = 'https://brackalltronag.recruitee.com';
const offer = (id: number, slug = `offerta-${id}`) => ({
  id,
  company_name: 'Brack.Alltron AG',
  status: 'published',
  title: `Posizione ${id}`,
  description: '<p>Beschreibung der aktuellen Aufgaben und der Zusammenarbeit im Team.</p>'.repeat(10),
  requirements: '<p>Abgeschlossene Berufsausbildung.</p>',
  published_at: new Date(Date.now() - 86_400_000).toISOString()
    .replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
  careers_url: `${tenant}/o/${slug}`,
  careers_apply_url: `${tenant}/o/${slug}/c/new`,
  employment_type_code: 'parttime_permanent',
  locations: [{
    city: 'Willisau',
    country_code: 'CH',
    state_code: 'LU',
    postal_code: '6131',
    street: 'Rossgassmoos 10',
  }],
});

function board(total: number, offers: ReturnType<typeof offer>[]) {
  return `<p data-job-count class='joblist__count'>${total} ${total === 1 ? 'Stelle' : 'Stellen'}</p>
    <ul class="joblist__items">
    ${offers.map((row) => `<li><a href="${row.careers_url}" class="joblist__link">Angebot</a></li>`).join('')}
    </ul>`;
}

function detail(row: ReturnType<typeof offer>, changes: Record<string, unknown> = {}, options: {
  canonical?: string; responseUrl?: string; ambiguous?: boolean;
} = {}) {
  const node = {
    '@context': 'https://schema.org', '@type': 'JobPosting',
    identifier: { '@type': 'PropertyValue', value: row.id },
    title: row.title, datePosted: row.published_at.slice(0, 10), ...changes,
  };
  const jsonLd = options.ambiguous ? { '@graph': [node, { ...node, datePosted: '2021-11-12' }] } : node;
  const response = new Response(`<head><link rel="canonical" href="${options.canonical || row.careers_url}">
    <script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head>`);
  Object.defineProperty(response, 'url', { value: options.responseUrl || row.careers_url });
  return response;
}

function serve(first: string, feed: unknown, expanded = first, details = new Map<string, Response>()) {
  const mockFetch = vi.fn(async (input: string) => {
    if (input === `${tenant}/api/offers/`) {
      return feed instanceof Response ? feed : Response.json(feed);
    }
    const page = details.get(input);
    if (page) return page;
    const url = new URL(input);
    if (url.origin !== 'https://brackalltron.ch' || url.pathname !== '/jobs/_list') {
      throw new Error(`Unexpected request for ${input}`);
    }
    return new Response(url.searchParams.get('limit') === '10' ? first : expanded);
  });
  vi.stubGlobal('fetch', mockFetch);
  return mockFetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('Brack.Alltron official board and Recruitee snapshot', () => {
  it('loads the complete board prefix and emits the same unique offers with source-backed metadata', async () => {
    const visible = Array.from({ length: 11 }, (_, i) => offer(i + 1));
    const mockFetch = serve(board(11, visible.slice(0, 10)), {
      offers: [offer(12), ...[...visible].reverse()],
    }, board(11, visible));

    const jobs = await fetchAllBrackAlltronJobs();
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://brackalltron.ch/jobs/_list?limit=10',
      'https://brackalltron.ch/jobs/_list?limit=11',
      `${tenant}/api/offers/`,
    ]);
    expect(jobs.map((job) => job.id)).toEqual(visible.map((row) => `brack-alltron-recruitee-${row.id}`));
    expect(jobs[0]).toMatchObject({
      company: 'Brack.Alltron AG',
      titleByLocale: { de: visible[0].title },
      sourceLang: 'de',
      url: visible[0].careers_url,
      applyUrl: visible[0].careers_apply_url,
      location: 'Willisau',
      postalCode: '6131',
      streetAddress: 'Rossgassmoos 10',
      canton: 'LU',
      employmentType: 'PART_TIME',
      postingDateSource: 'reported',
    });
    expect(jobs[0].description).toContain('Abgeschlossene Berufsausbildung.');
  });

  it.each(['valid', 'missing', 'invalid', 'future'] as const)(
    'uses the feed date or a verified board-matched JSON-LD date for a new offer (%s)', async (kind) => {
      const row = offer(1);
      const reportedTimestamp = row.published_at.replace(' ', 'T').replace(' UTC', 'Z');
      const publishedValues = {
        valid: row.published_at,
        missing: undefined,
        invalid: `${new Date().getUTCFullYear()}-02-30 12:00:00 UTC`,
        future: new Date(Date.now() + 7 * 86_400_000).toISOString()
          .replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
      };
      // These timestamps cannot prove when the board-matched offer was published.
      const candidate = {
        ...row,
        published_at: publishedValues[kind],
        created_at: row.published_at,
        updated_at: row.published_at,
      };
      const other = { ...offer(2), title: row.title };
      const listing = board(1, [row]);
      const transport = serve(listing, { offers: [other, candidate] }, listing, new Map([[row.careers_url, detail(row)]]));
      const jobs = await fetchAllBrackAlltronJobs();
      expect(transport).toHaveBeenCalledTimes(kind === 'valid' ? 2 : 3);
      if (kind !== 'valid') expect(transport.mock.calls.at(-1)?.[0]).toBe(row.careers_url);
      const expectedDate = kind === 'valid' ? reportedTimestamp : reportedTimestamp.slice(0, 10);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        id: 'brack-alltron-recruitee-1',
        company: 'Brack.Alltron AG',
        url: row.careers_url,
        datePosted: expectedDate,
        postedDate: expectedDate,
        postingDateSource: 'reported',
      });
      expect(Number.isFinite(Date.parse(jobs[0].crawledAt))).toBe(true);
    },
  );

  it('emits the exact stored reported date when no source date is recoverable on the page', async () => {
    const row = offer(1);
    const reportedTimestamp = row.published_at.replace(' ', 'T').replace(' UTC', 'Z');
    const previous = {
      id: 'brack-alltron-recruitee-1',
      companyKey: BRACK_ALLTRON_KEY,
      company: 'Brack.Alltron AG',
      url: `${tenant}/o/previous-slug`,
      datePosted: reportedTimestamp,
      postedDate: reportedTimestamp,
      postingDateSource: 'reported',
    };
    const candidate = {
      ...row,
      published_at: undefined,
      created_at: row.published_at,
      updated_at: row.published_at,
    };
    serve(board(1, [row]), { offers: [candidate] });

    const [fresh] = await fetchAllBrackAlltronJobs({ existingJobs: [previous] });
    expect(fresh).toMatchObject({ datePosted: reportedTimestamp, postedDate: reportedTimestamp, postingDateSource: 'reported' });

    const merged = mergePreserveLocaleData([previous], [fresh], { matchKey: brackAlltronMatchKey });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      datePosted: reportedTimestamp,
      postedDate: reportedTimestamp,
      postingDateSource: 'reported',
    });
  });

  it.each(['native ID', 'title', 'response URL', 'canonical URL', 'JSON-LD URL', 'date', 'ambiguous'])(
    'leaves publication unknown if the detail has an invalid %s without dropping the listing', async (kind) => {
      const row = offer(1);
      const other = offer(2);
      const listing = board(2, [row, other]);
      const changes = {
        ...(kind === 'native ID' ? { identifier: { value: other.id } } : {}),
        ...(kind === 'title' ? { title: other.title } : {}),
        ...(kind === 'JSON-LD URL' ? { url: other.careers_url } : {}),
        ...(kind === 'date' ? { datePosted: '2022-02-31' } : {}),
      };
      const page = detail(row, changes, {
        ...(kind === 'response URL' ? { responseUrl: other.careers_url } : {}),
        ...(kind === 'canonical URL' ? { canonical: other.careers_url } : {}),
        ambiguous: kind === 'ambiguous',
      });
      const candidate = { ...row, published_at: undefined, created_at: row.published_at, updated_at: row.published_at };
      serve(listing, { offers: [candidate, other] }, listing, new Map([[row.careers_url, page]]));
      const jobs = await fetchAllBrackAlltronJobs({ existingJobs: [
        { id: 'brack-alltron-recruitee-1', companyKey: BRACK_ALLTRON_KEY, url: 'https://foreign.example/o/offerta-1', postingDateSource: 'reported', datePosted: row.published_at.slice(0, 10) },
        { id: 'brack-alltron-recruitee-2', companyKey: BRACK_ALLTRON_KEY, url: other.careers_url, postingDateSource: 'reported', datePosted: row.published_at.slice(0, 10) },
        { id: 'brack-alltron-recruitee-1', companyKey: 'other', url: row.careers_url, postingDateSource: 'reported', datePosted: row.published_at.slice(0, 10) },
        { id: 'brack-alltron-recruitee-1', companyKey: BRACK_ALLTRON_KEY, url: row.careers_url, postingDateSource: 'unknown', datePosted: row.published_at.slice(0, 10) },
      ] });
      expect(jobs).toHaveLength(2);
      expect(jobs[0]).toMatchObject({ datePosted: '', postedDate: '', postingDateSource: 'unknown' });
      expect(resolveSchemaPostingDate(jobs[0])).toMatchObject({ provenance: 'observed', value: jobs[0].crawledAt });
      expect(jobs[1].postingDateSource).toBe('reported');
    },
  );

  it('uses the offer identity for a renamed link and keeps the existing localized slug', async () => {
    const first = offer(1, 'original');
    serve(board(1, [first]), { offers: [first] });
    const [existing] = await fetchAllBrackAlltronJobs();
    existing.slugByLocale.de = 'historische-url';

    const renamed = { ...offer(1, 'renamed'), title: 'Neuer Titel' };
    serve(board(1, [renamed]), { offers: [renamed] });
    const [fresh] = await fetchAllBrackAlltronJobs();

    expect(brackAlltronMatchKey(fresh)).toBe(brackAlltronMatchKey(existing));
    const merged = mergePreserveLocaleData([existing], [fresh], { matchKey: brackAlltronMatchKey });
    const { jobs: restored } = restoreExistingSlugIdentity([existing], merged);
    expect(merged).toHaveLength(1);
    expect(merged[0].url).toBe(renamed.careers_url);
    expect(restored[0].slugByLocale.de).toBe('historische-url');

    const legacy = { ...existing, url: 'https://jobs.brackalltron.ch/offene-stellen/original/123456' };
    const invalid = { ...fresh, id: 'brack-alltron-recruitee-0' };
    expect(brackAlltronMatchKey(legacy)).toBe(mergeJobIdentity(legacy));
    expect(brackAlltronMatchKey(invalid)).toBe(mergeJobIdentity(invalid));
    const unsafe = { ...fresh, id: 'brack-alltron-recruitee-9007199254740993' };
    expect(brackAlltronMatchKey(unsafe)).toBe(mergeJobIdentity(unsafe));
    expect(brackAlltronMatchKey(legacy)).not.toBe(brackAlltronMatchKey(fresh));
  });

  it('rejects duplicate native IDs even when two distinct board URLs exist', async () => {
    const rows = [offer(1), offer(1, 'collision')];
    serve(board(2, rows), { offers: rows });
    await expect(fetchAllBrackAlltronJobs()).rejects.toThrow('duplicate Recruitee offer identity');
  });

  it('rejects a partial expansion before asking Recruitee for details', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => offer(i + 1));
    const mockFetch = serve(board(11, rows), { offers: rows });
    await expect(fetchAllBrackAlltronJobs()).rejects.toThrow('board listing is incomplete');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a missing offer', { offers: [] }, 'feed does not cover'],
    ['a malformed envelope', { error: 'unavailable' }, 'response is missing offers'],
    ['an HTTP failure', new Response('', { status: 503 }), 'source HTTP 503'],
    ['a foreign employer', { offers: [{ ...offer(1), company_name: 'Other AG' }] }, 'invalid Recruitee offer identity'],
    ['an untrusted application URL', { offers: [{ ...offer(1), careers_apply_url: 'https://example.com/o/offerta-1/c/new' }] }, 'invalid Recruitee offer identity'],
    ['an unresolved workplace', { offers: [{ ...offer(1), locations: [] }] }, 'incomplete Recruitee offer'],
  ])('fails before publication on %s', async (_title, feed, diagnostic) => {
    serve(board(1, [offer(1)]), feed);
    await expect(fetchAllBrackAlltronJobs()).rejects.toThrow(diagnostic);
  });

  it('distinguishes explicit zero from unexpected HTML and disagreement', async () => {
    serve('<html><title>Temporary outage</title></html>', { offers: [] });
    await expect(fetchAllBrackAlltronJobs()).rejects.toThrow('listing count is missing');
    serve(board(0, []), { offers: [offer(1)] });
    await expect(fetchAllBrackAlltronJobs()).rejects.toThrow('disagree on an empty listing');
    serve(board(0, []), { offers: [] });
    await expect(fetchAllBrackAlltronJobs()).resolves.toEqual([]);
  });
});
