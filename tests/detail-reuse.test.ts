import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DETAIL_REVISION_FIELD,
  buildRevisionStamp,
  detailCodeRevision,
  listingRevision,
  rotationTtlMs,
  planDetailFetches,
  DEFAULT_DETAIL_REFRESH_DAYS,
  formatReusePlan,
  formatReuseResult,
  prefetchDetailPages,
  resolveRefreshDays,
  restoreStoredRouteIdentity,
  runPool,
  stableStringify,
  summarizeStampAge,
} from '../scripts/lib/detail-reuse.mjs';
import { fetchCoopDetailHtml, fetchCoopDetailPage, parseCoopDetailHtml } from '../scripts/lib/coop-job-parser.mjs';
import { coopStoredBody } from '../scripts/update-coop-jobs.mjs';
import { fingerprintJob } from '../scripts/lib/dedicated-crawler-common.mjs';
import { __testables } from '../scripts/lib/shared-jobs-crawler.mjs';

const NOW = Date.parse('2026-12-15T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const longBody = Array.from({ length: 80 }, (_, i) => `parola${i}`).join(' ');

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Posto ${id}`,
  last_modification_timestamp: '2026-12-10T08:00:00.123456Z',
  szas: { sza_tasks: '<ul><li>a</li></ul>' },
  ...extra,
});
const urlOf = (id: string) => `https://jobs.coopjobs.ch/posti-vacanti/x/${id}`;

function stored(id: string, revision: { modifiedAt: string, contentHash: string }, over: Record<string, unknown> = {}, stampOver: Record<string, unknown> = {}) {
  return {
    id: `company-${id}`,
    slug: `slug-${id}`,
    title: `Posto ${id}`,
    canton: 'ZH',
    location: 'Zurigo',
    company: 'Coop',
    url: urlOf(id),
    description: `## Posto\n\n**Coop** — Zurigo, ZH, Svizzera\n\n${longBody}\n\n---\n**Tipo:** Full-time\n**Sede:** Zurigo`,
    [DETAIL_REVISION_FIELD]: buildRevisionStamp(revision, { codeRevision: 'code-1', fetchedAt: new Date(NOW - DAY).toISOString() }),
    ...over,
    ...(Object.keys(stampOver).length
      ? { [DETAIL_REVISION_FIELD]: { ...buildRevisionStamp(revision, { codeRevision: 'code-1', fetchedAt: new Date(NOW - DAY).toISOString() }), ...stampOver } }
      : {}),
  };
}

function plan(ids: string[], previous: unknown[], rows: Record<string, ReturnType<typeof row>>, over: Record<string, unknown> = {}) {
  const revisionByUrl: Record<string, { modifiedAt: string, contentHash: string }> = {};
  for (const id of ids) {
    const revision = listingRevision(rows[id]);
    if (revision) revisionByUrl[urlOf(id)] = revision;
  }
  return planDetailFetches({
    urls: ids.map(urlOf),
    revisionByUrl,
    previousJobs: previous,
    codeRevision: 'code-1',
    storedBody: coopStoredBody,
    nowMs: NOW,
    refreshDays: 14,
    ...over,
  });
}

describe('listingRevision', () => {
  it('ignores key order and the timestamp inside the hash, and changes with any other field', () => {
    const a = listingRevision(row('1'));
    const b = listingRevision({ szas: { sza_tasks: '<ul><li>a</li></ul>' }, last_modification_timestamp: '2026-12-10T08:00:00.123456Z', title: 'Posto 1', id: '1' });
    expect(a).toEqual(b);
    expect(listingRevision(row('1', { last_modification_timestamp: '2026-12-11T08:00:00Z' }))?.contentHash).toBe(a?.contentHash);
    expect(listingRevision(row('1', { title: 'Altro' }))?.contentHash).not.toBe(a?.contentHash);
    expect(listingRevision(row('1', { szas: { sza_tasks: '<ul><li>b</li></ul>' } }))?.contentHash).not.toBe(a?.contentHash);
  });

  it('refuses a row without a usable timestamp', () => {
    expect(listingRevision(row('1', { last_modification_timestamp: '' }))).toBeNull();
    expect(listingRevision(row('1', { last_modification_timestamp: 'not a date' }))).toBeNull();
    expect(listingRevision(null)).toBeNull();
  });

  it('stableStringify is order independent', () => {
    expect(stableStringify({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(stableStringify({ a: [{ c: 2, d: 1 }], b: 1 }));
  });
});

describe('planDetailFetches', () => {
  const ids = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const rows = Object.fromEntries(ids.map((id) => [id, row(id)]));
  const revisionOf = (id: string) => listingRevision(rows[id])!;

  it('reuses an unchanged, complete, recently read record', () => {
    const result = plan(['1'], [stored('1', revisionOf('1'))], rows);
    expect([...result.reuseUrls]).toEqual([urlOf('1')]);
    expect(result.fetchReasons.size).toBe(0);
  });

  it('reads new, unstamped, code-changed, modified and content-changed vacancies', () => {
    const previous = [
      stored('2', revisionOf('2'), { [DETAIL_REVISION_FIELD]: undefined }),
      stored('3', revisionOf('3'), {}, { codeRevision: 'code-0' }),
      stored('4', revisionOf('4'), {}, { modifiedAt: '2026-12-01T00:00:00Z' }),
      stored('5', revisionOf('5'), {}, { contentHash: 'deadbeef' }),
    ];
    const result = plan(['1', '2', '3', '4', '5'], previous, rows);
    expect(Object.fromEntries(result.fetchReasons)).toEqual({
      [urlOf('1')]: 'new',
      [urlOf('2')]: 'unstamped',
      [urlOf('3')]: 'code',
      [urlOf('4')]: 'modified',
      [urlOf('5')]: 'content',
    });
    expect(result.reuseUrls.size).toBe(0);
  });

  it('falls back to reading when the stored record lacks a field or a publishable body', () => {
    const previous = [
      stored('1', revisionOf('1'), { canton: '' }),
      stored('2', revisionOf('2'), { slug: '' }),
      stored('3', revisionOf('3'), { company: ' ' }),
      stored('4', revisionOf('4'), { description: '## T\n\ntroppo corto\n\n---\n**Tipo:** Full-time' }),
      stored('5', revisionOf('5'), { crawlerMissStreak: 1 }),
      stored('6', revisionOf('6'), {}, { fetchedAt: 'not a date' }),
    ];
    const result = plan(['1', '2', '3', '4', '5', '6'], previous, rows);
    expect(result.reuseUrls.size).toBe(0);
    expect(result.counts.incomplete).toBe(5);
    expect(result.fetchReasons.get(urlOf('5'))).toBe('miss-streak');
  });

  it('never reads a vacancy without a source revision as unchanged', () => {
    const revisionByUrl = {};
    const result = planDetailFetches({
      urls: [urlOf('1')], revisionByUrl, previousJobs: [stored('1', revisionOf('1'))],
      codeRevision: 'code-1', storedBody: coopStoredBody, nowMs: NOW, refreshDays: 14,
    });
    expect(result.fetchReasons.get(urlOf('1'))).toBe('no-source-revision');
  });

  it('turns reuse off with refreshDays 0', () => {
    const result = plan(['1'], [stored('1', revisionOf('1'))], rows, { refreshDays: 0 });
    expect(result.fetchReasons.get(urlOf('1'))).toBe('reuse-disabled');
  });

  it('rereads every vacancy within the refresh window, staggered across it', () => {
    const many = Array.from({ length: 400 }, (_, i) => `v${i}`);
    const manyRows = Object.fromEntries(many.map((id) => [id, row(id)]));
    const previousAt = (ageDays: number) => many.map((id) => stored(id, listingRevision(manyRows[id])!, {}, { fetchedAt: new Date(NOW - ageDays * DAY).toISOString() }));
    // Nothing is due before half the window, everything is due at the window.
    expect(plan(many, previousAt(6.9), manyRows).fetchReasons.size).toBe(0);
    expect(plan(many, previousAt(14), manyRows).reuseUrls.size).toBe(0);
    const mid = plan(many, previousAt(10.5), manyRows);
    expect(mid.fetchReasons.size).toBeGreaterThan(80);
    expect(mid.fetchReasons.size).toBeLessThan(320);
    expect([...mid.fetchReasons.values()].every((reason) => reason === 'rotation')).toBe(true);
    for (const id of many.slice(0, 20)) {
      const ttl = rotationTtlMs(urlOf(id), 14);
      expect(ttl).toBeGreaterThanOrEqual(7 * DAY);
      expect(ttl).toBeLessThanOrEqual(14 * DAY);
    }
  });
});

describe('detailCodeRevision', () => {
  it('changes with a file content and not with the order of the list', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coop-rev-'));
    const a = path.join(dir, 'a.mjs');
    const b = path.join(dir, 'b.mjs');
    fs.writeFileSync(a, 'one');
    fs.writeFileSync(b, 'two');
    const first = detailCodeRevision([a, b]);
    expect(detailCodeRevision([b, a])).toBe(first);
    fs.writeFileSync(a, 'one!');
    expect(detailCodeRevision([a, b])).not.toBe(first);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const pageHtml = (title: string) => `<html><body><script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title, description: `<p>${longBody}</p>`,
  hiringOrganization: { name: 'Coop' },
  jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'Zürich', addressCountry: 'Schweiz' } },
})}</script><h2>Aufgaben</h2><ul><li>Kassieren</li></ul></body></html>`;

const coopReaders = { fetchHtml: fetchCoopDetailHtml, parseHtml: parseCoopDetailHtml };

describe('prefetchDetailPages', () => {
  it('reads each page once, keeps the html and the parsed page, and bounds the concurrency', async () => {
    let inFlight = 0;
    let peak = 0;
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Response(pageHtml(`T ${url}`), { status: 200 });
    });
    const urls = Array.from({ length: 30 }, (_, i) => urlOf(String(i)));
    const pages = await prefetchDetailPages(urls, { ...coopReaders, concurrency: 4, fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {} });
    expect(pages.size).toBe(30);
    expect(seen.sort()).toEqual([...urls].sort());
    expect(peak).toBeLessThanOrEqual(4);
    expect(pages.get(urls[0])?.parsed?.jsonLd.title).toBe(`T ${urls[0]}`);
    expect(pages.get(urls[0])?.html).toContain('application/ld+json');
  });

  it('retries a failed read, caps the attempts and leaves a dead page out', async () => {
    const calls: Record<string, number> = {};
    const fetchImpl = async (url: string) => {
      calls[url] = (calls[url] || 0) + 1;
      if (url.endsWith('/flaky')) return calls[url] < 3 ? new Response('', { status: 503 }) : new Response(pageHtml('ok'), { status: 200 });
      return new Response('', { status: 404 });
    };
    const pages = await prefetchDetailPages(['https://jobs.coopjobs.ch/flaky', 'https://jobs.coopjobs.ch/gone'], {
      ...coopReaders, concurrency: 2, attempts: 4, fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {},
    });
    expect(pages.has('https://jobs.coopjobs.ch/flaky')).toBe(true);
    expect(calls['https://jobs.coopjobs.ch/flaky']).toBe(3);
    expect(pages.has('https://jobs.coopjobs.ch/gone')).toBe(false);
    expect(calls['https://jobs.coopjobs.ch/gone']).toBe(4);
  });

  it('does nothing for an empty list', async () => {
    const fetchImpl = vi.fn();
    const pages = await prefetchDetailPages([], { ...coopReaders, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(pages.size).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('works with any crawler readers and refuses a call without them', async () => {
    const pages = await prefetchDetailPages(['a', 'b'], {
      fetchHtml: async (url: string) => (url === 'a' ? '<p>a</p>' : null),
      parseHtml: (html: string) => ({ length: html.length }),
      attempts: 2,
      sleep: async () => {},
    });
    expect([...pages.keys()]).toEqual(['a']);
    expect(pages.get('a')?.parsed).toEqual({ length: 8 });
    await expect(prefetchDetailPages(['a'], {} as never)).rejects.toThrow(/fetchHtml and parseHtml/);
  });

  it('parses exactly what fetchCoopDetailPage parses', async () => {
    const html = pageHtml('Stesso');
    const fetchImpl = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    const direct = await fetchCoopDetailPage('https://jobs.coopjobs.ch/x', 1000, fetchImpl);
    expect(direct).toEqual(parseCoopDetailHtml(html));
    expect(parseCoopDetailHtml('<html></html>')).toBeNull();
    expect(parseCoopDetailHtml(undefined as unknown as string)).toBeNull();
  });
});

describe('shared crawler: adapter-declared unchanged detail pages', () => {
  const { processCompany, setCompanyAdaptersForTests, pruneStaleCrawlerJobs } = __testables;
  const changedUrl = 'https://jobs.coopjobs.ch/posti-vacanti/cassiere/11111111-1111-4111-8111-111111111111';
  const reusedUrl = 'https://jobs.coopjobs.ch/posti-vacanti/cassiere/22222222-2222-4222-8222-222222222222';
  const node = {
    '@type': 'JobPosting',
    title: 'Cassiere',
    description: `${longBody} vendita e servizio alla clientela in negozio`,
    hiringOrganization: { name: 'Coop' },
    jobLocation: { '@type': 'Place', address: { addressCountry: 'Svizzera', addressLocality: 'Lugano', addressRegion: 'TI' } },
  };
  const crawl = async (adapterExtra: Record<string, unknown>) => {
    setCompanyAdaptersForTests(new Map([['coop-ticino', {
      enabled: true,
      crawlerModes: ['html', 'jsonld'],
      seedDetailUrls: [changedUrl, reusedUrl],
      seedMetaByUrl: {
        [changedUrl]: { location: 'Lugano', canton: 'TI', company: 'Coop' },
        [reusedUrl]: { location: 'Lugano', canton: 'TI', company: 'Coop' },
      },
      authoritativeDetailSnapshot: true,
      authoritativeLifecycleDomains: ['jobs.coopjobs.ch'],
      ...adapterExtra,
    }]]));
    const requested: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      if (url === changedUrl || url === reusedUrl) {
        return new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('not found', { status: 404 });
    });
    const result = await processCompany(
      { key: 'coop-ticino', name: 'Coop', website: 'https://www.coop.ch/', city: 'Basel' },
      /(job|career|vacanc|stellen|emploi)/i,
      { sourceSeeds: { byDomain: {}, byName: {} }, webDiscoveryEnabled: false, minQualityScore: 0, minDescriptionChars: 0 },
    );
    return { result, requested };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads every snapshot URL when nothing is declared unchanged', async () => {
    const { requested, result } = await crawl({});
    expect(requested).toContain(changedUrl);
    expect(requested).toContain(reusedUrl);
    expect(result.extractedJobs).toHaveLength(2);
    expect(result.reusedDetailUrls ?? 0).toBe(0);
  });

  it('does not request a declared-unchanged URL but keeps it in the authoritative snapshot', async () => {
    const { requested, result } = await crawl({ skipDetailFetchUrls: [reusedUrl] });
    expect(requested).toContain(changedUrl);
    expect(requested).not.toContain(reusedUrl);
    expect(result.extractedJobs).toHaveLength(1);
    expect(result.reusedDetailUrls).toBe(1);
    const fingerprints = result.authoritativeDetailFingerprintsByDomain['jobs.coopjobs.ch'];
    expect(fingerprints).toContain(fingerprintJob({ url: reusedUrl }));
    expect(fingerprints).toContain(fingerprintJob({ url: changedUrl }));
  });

  it('still retires, against the snapshot, a stored vacancy that left the source when no page was read', async () => {
    const { result } = await crawl({ skipDetailFetchUrls: [changedUrl, reusedUrl] });
    expect(result.extractedJobs).toHaveLength(0);
    expect(result.scrapedJobPages).toBe(0);
    const base = { source: 'Company Careers Crawler', companyKey: 'coop-ticino' };
    const gone = { ...base, id: 'gone', url: 'https://jobs.coopjobs.ch/posti-vacanti/x/33333333-3333-4333-8333-333333333333' };
    const kept = { ...base, id: 'kept', url: reusedUrl };
    const { prunedExisting } = pruneStaleCrawlerJobs([gone, kept], [], [result], { scopeCompanyKeys: ['coop-ticino'] });
    expect(prunedExisting.find((job: { id: string }) => job.id === 'gone')).toHaveProperty('crawlerMissStreak');
    expect(prunedExisting.find((job: { id: string }) => job.id === 'kept')).not.toHaveProperty('crawlerMissStreak');
  });
});

describe('stamp age invariant', () => {
  it('never reuses a record read refreshDays or more ago, and the summary reports 0 past the window afterwards', () => {
    const many = Array.from({ length: 300 }, (_, i) => `a${i}`);
    const manyRows = Object.fromEntries(many.map((id) => [id, row(id)]));
    for (const ageDays of [0.5, 3, 7, 9, 12, 13.9, 14, 20, 60]) {
      const previous = many.map((id) => stored(id, listingRevision(manyRows[id])!, {}, { fetchedAt: new Date(NOW - ageDays * DAY).toISOString() }));
      const result = plan(many, previous, manyRows);
      for (const url of result.reuseUrls) {
        const record = previous.find((job) => job.url === url)!;
        expect(NOW - Date.parse(record[DETAIL_REVISION_FIELD].fetchedAt)).toBeLessThan(14 * DAY);
      }
      // What the run does next: read the due ones (stamp = now), keep the rest.
      const afterRun = previous.map((job) => (result.fetchReasons.has(job.url)
        ? { ...job, [DETAIL_REVISION_FIELD]: { ...job[DETAIL_REVISION_FIELD], fetchedAt: new Date(NOW).toISOString() } }
        : job));
      expect(summarizeStampAge(afterRun, { nowMs: NOW, refreshDays: 14 }).olderThanWindow).toBe(0);
    }
  });

  it('counts only stamped records and the ones past the window', () => {
    const jobs = [
      { [DETAIL_REVISION_FIELD]: { fetchedAt: new Date(NOW - 15 * DAY).toISOString() } },
      { [DETAIL_REVISION_FIELD]: { fetchedAt: new Date(NOW - 2 * DAY).toISOString() } },
      { url: 'unstamped' },
    ];
    expect(summarizeStampAge(jobs, { nowMs: NOW, refreshDays: 14 })).toEqual({ stamped: 2, olderThanWindow: 1, oldestDays: 15 });
  });
});

describe('restoreStoredRouteIdentity', () => {
  it('puts back the routes the previous run published and leaves the rest of the record alone', () => {
    const previous = {
      slug: 'a-coop-ristorante',
      slugByLocale: { it: 'a-coop-ristorante', de: 'a-coop-ristorante' },
      previousSlugs: ['old'],
    };
    const job: Record<string, unknown> = {
      slug: 'a-coop-ristorante',
      slugByLocale: { it: 'a-coop-ristorante', de: 'a-coop-genossenschaft' },
      previousSlugs: ['a-coop-ristorante'],
      previousSlugsByLocale: { de: ['x'] },
      company: 'Coop Genossenschaft',
    };
    restoreStoredRouteIdentity(job, previous);
    expect(job.slugByLocale).toEqual(previous.slugByLocale);
    expect(job.slugByLocale).not.toBe(previous.slugByLocale);
    expect(job.previousSlugs).toEqual(['old']);
    expect(job).not.toHaveProperty('previousSlugsByLocale');
    expect(job.company).toBe('Coop Genossenschaft');
    const untouched = { slug: 'keep' };
    restoreStoredRouteIdentity(untouched, undefined);
    expect(untouched).toEqual({ slug: 'keep' });
  });
});

describe('detail reuse contract shared by crawlers', () => {
  it('reads the modification time from any field or place and strips only a top-level field', () => {
    const flat = listingRevision({ releasedDate: '2026-12-10T08:00:00Z', title: 'A' }, { timestampField: 'releasedDate' });
    const moved = listingRevision({ releasedDate: '2026-12-11T08:00:00Z', title: 'A' }, { timestampField: 'releasedDate' });
    expect(flat?.contentHash).toBe(moved?.contentHash);
    expect(flat?.modifiedAt).toBe('2026-12-10T08:00:00Z');
    const nested = listingRevision({ meta: { postedOn: '2026-12-10T08:00:00Z' }, title: 'A' }, { modifiedAtOf: (row: any) => row.meta.postedOn });
    expect(nested?.modifiedAt).toBe('2026-12-10T08:00:00Z');
    const nestedMoved = listingRevision({ meta: { postedOn: '2026-12-11T08:00:00Z' }, title: 'A' }, { modifiedAtOf: (row: any) => row.meta.postedOn });
    expect(nestedMoved?.contentHash).not.toBe(nested?.contentHash);
  });

  it('lets a crawler name the fields a stored record needs', () => {
    const rows = { '1': row('1') };
    const revision = listingRevision(rows['1'])!;
    const record = stored('1', revision, { canton: '' });
    const base = {
      urls: [urlOf('1')], revisionByUrl: { [urlOf('1')]: revision }, previousJobs: [record],
      codeRevision: 'code-1', storedBody: coopStoredBody, nowMs: NOW, refreshDays: 14,
    };
    expect(planDetailFetches(base).fetchReasons.get(urlOf('1'))).toBe('incomplete:canton');
    expect(planDetailFetches({ ...base, requiredFields: ['title', 'url'] }).reuseUrls.has(urlOf('1'))).toBe(true);
  });

  it('resolves the window: global switch, crawler env, adapter default, then 14', () => {
    expect(DEFAULT_DETAIL_REFRESH_DAYS).toBe(14);
    expect(resolveRefreshDays({ env: {} })).toBe(14);
    expect(resolveRefreshDays({ env: {}, defaultDays: 7 })).toBe(7);
    expect(resolveRefreshDays({ env: { X_DAYS: '3' }, envName: 'X_DAYS', defaultDays: 7 })).toBe(3);
    expect(resolveRefreshDays({ env: { X_DAYS: '0' }, envName: 'X_DAYS', defaultDays: 7 })).toBe(0);
    expect(resolveRefreshDays({ env: { X_DAYS: 'abc' }, envName: 'X_DAYS', defaultDays: 7 })).toBe(7);
    expect(resolveRefreshDays({ env: { X_DAYS: '-2' }, envName: 'X_DAYS' })).toBe(14);
    expect(resolveRefreshDays({ env: { CRAWLER_DETAIL_REUSE: '0', X_DAYS: '3' }, envName: 'X_DAYS', defaultDays: 7 })).toBe(0);
    expect(resolveRefreshDays({ env: { CRAWLER_DETAIL_REUSE: '1' }, defaultDays: 7 })).toBe(7);
  });

  it('prints the plan and the result with the reasons and the age metric', () => {
    const rows = { '1': row('1'), '2': row('2') };
    const plan = planDetailFetches({
      urls: [urlOf('1'), urlOf('2')], revisionByUrl: { [urlOf('1')]: listingRevision(rows['1'])!, [urlOf('2')]: listingRevision(rows['2'])! },
      previousJobs: [stored('1', listingRevision(rows['1'])!)], codeRevision: 'code-1', storedBody: coopStoredBody, nowMs: NOW, refreshDays: 14,
    });
    expect(formatReusePlan('Demo', plan, { refreshDays: 14, codeRevision: 'code-1' }))
      .toBe('♻️  Demo detail reuse: 1 reused, 1 to read (new=1; refresh window 14d, code code-1)');
    expect(formatReuseResult('Demo', { reused: 1, read: 1 }, { stamped: 2, olderThanWindow: 0, oldestDays: 1 }, 14))
      .toBe('♻️  Demo detail reuse result: 1 reused, 1 read; stamped records 2, older than the 14d window 0, oldest 1d');
  });
});

// Misurato il 2026-12-15 sul post-processing di coop: con le pagine gia' lette
// il passaggio per annuncio e' solo CPU, quindi `await worker(item)` in un ciclo
// e' una sola catena di microtask. Il heap vivo cresceva di 1,9 MB per annuncio
// (4,1 GB a 1.800, 6 GB e `Reached heap limit` a 2.138) e tornava a 0,6 GB
// appena un elemento aspettava la rete. runPool da' un giro di macrotask dopo
// ogni elemento: e' questo che questi test fissano.
describe('runPool', () => {
  it('elabora ogni elemento una volta, con al massimo `concurrency` in volo', async () => {
    const seen: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    await runPool(Array.from({ length: 20 }, (_, i) => i), async (item: number) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      seen.push(item);
      inFlight -= 1;
    }, { concurrency: 3 });
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(maxInFlight).toBe(3);
  });

  it('un worker che non aspetta mai la rete non tiene il ciclo di eventi in un\'unica catena di microtask', async () => {
    let timerRanAt = -1;
    // setImmediate, non setTimeout(…, 0): quest'ultimo aspetta almeno 1 ms e su una macchina veloce i 200
    // elementi finiscono prima. Un macrotask gia' in coda parte al primo giro ceduto da runPool (setImmediate).
    setImmediate(() => { timerRanAt = processed; });
    let processed = 0;
    // Lavoro puramente sincrono, come il post-processing con le pagine in cache.
    await runPool(Array.from({ length: 200 }, (_, i) => i), async () => { processed += 1; }, { concurrency: 8 });
    // Il timer e' partito prima della fine: con un ciclo di soli microtask partirebbe dopo 200.
    expect(timerRanAt).toBeGreaterThanOrEqual(0);
    expect(timerRanAt).toBeLessThan(200);
  });

  it('passa l\'indice dell\'elemento e accetta un insieme vuoto', async () => {
    const indexes: number[] = [];
    await runPool(['a', 'b', 'c'], async (_item: string, index: number) => { indexes.push(index); }, { concurrency: 1 });
    expect(indexes).toEqual([0, 1, 2]);
    await expect(runPool([], async () => { throw new Error('mai'); })).resolves.toBeUndefined();
  });

  it('propaga l\'errore di un worker', async () => {
    await expect(runPool([1, 2, 3], async (item: number) => { if (item === 2) throw new Error('boom'); }, { concurrency: 1 }))
      .rejects.toThrow('boom');
  });
});
