import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

import {
  applyFustDetailSnapshot,
  assertFustAdapterParity,
  buildFustAdapterConfig,
  buildFustPublishPlan,
  createFustPacedFetch,
  deriveFustWorkplaceCanton,
  ensureUniqueFustSlugs,
  ensureAdapterSeedUrls,
  extractFustWorkplaceFromHtml,
  fetchFustJobUrls,
  handleFustEmptyDiscovery,
  isCanonicalFustDetailUrl,
  prepareFustDetailSnapshot,
  readFustSummarySlice,
  readFustSummarySliceLive,
  reconcileFustJobsWithDiscovery,
  writeFustPublishPlan,
} from '../scripts/update-fust-jobs.mjs';
import { exitCrawlerOnError } from '../scripts/lib/crawler-template.mjs';
import { __testables as sharedCrawlerTestables } from '../scripts/lib/shared-jobs-crawler.mjs';
import { snapshotJobSlugs } from '../scripts/jobs-url-helper.mjs';

type FustFixtureDetail = { url: string; workplace: string; canton: string; html: string };
type FustFixtureJob = {
  id: string;
  title: string;
  attributes: Record<string, string[]>;
  links: { directlink: string };
};
type FustFixture = {
  api: { total: number; jobs: FustFixtureJob[] };
  details: FustFixtureDetail[];
};
type FustFallback = { workplace: string; canton: string };
type FustDiagnosticReport = {
  recordCount: number;
  records: Array<{
    record: number;
    metadataOutcome: string;
    attempts: Array<{
      attempt: number;
      httpStatusCode: number | null;
      httpStatusClass: string;
      finalHostClass: string;
      mimeClass: string;
      transportClass: string;
      parseClass: string;
      outcome: string;
    }>;
  }>;
  attemptOutcomes: Record<string, number>;
  metadataOutcomes: Record<string, number>;
};
type SummaryObservation = { total: number; removedJobs: object[] };
type SliceObservation = { key: string; jobs: object[]; options: { skipShrinkGuard: boolean } };
type VerifiedObservation = {
  key: string;
  jobs: object[];
  options: { isTargetJob: (job: object) => boolean };
};

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures', 'fust-detail-pages.json'), 'utf8')
) as FustFixture;

function responseWithFinalUrl(
  body: string,
  {
    status = 200,
    finalUrl = fixture.details[0].url,
    contentType = 'text/html; charset=utf-8',
  }: { status?: number; finalUrl?: string; contentType?: string } = {},
) {
  const response = new Response(body, {
    status,
    headers: contentType ? { 'content-type': contentType } : {},
  });
  Object.defineProperty(response, 'url', { configurable: true, value: finalUrl });
  return response;
}

async function captureFustDiagnosticReport(operation: () => Promise<unknown>) {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...args) => {
    lines.push(args.map(String).join(' '));
  });
  let error: unknown;
  try {
    await operation();
  } catch (caught) {
    error = caught;
  } finally {
    spy.mockRestore();
  }
  const line = lines.find((value) => value.startsWith('[fust-detail-diagnostics] '));
  const report = line
    ? JSON.parse(line.slice('[fust-detail-diagnostics] '.length)) as FustDiagnosticReport
    : null;
  return { error, report, lines };
}

describe('Fust authoritative discovery', () => {
  it('publishes canonical feed URLs only through the explicit detail contract', () => {
    const seedDetailUrls = fixture.details.map((detail) => detail.url);
    const seedMetaByUrl = Object.fromEntries(fixture.details.map((detail) => [
      detail.url,
      { location: detail.workplace, canton: detail.canton },
    ]));
    const adapter = buildFustAdapterConfig(
      { companyKey: 'fust', seedUrls: ['https://jobs.fust.ch/jobs'] },
      seedDetailUrls,
      seedMetaByUrl,
      '2026-09-01T00:00:00.000Z',
    );

    expect(adapter.seedUrls).toBeUndefined();
    expect(adapter.seedDetailUrls).toEqual(seedDetailUrls);
    expect(adapter.seedMetaByUrl).toEqual(seedMetaByUrl);
    expect(adapter.updatedAt).toBe('2026-09-01T00:00:00.000Z');
  });

  it('persists the complete adapter atomically, with readback parity and idempotence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fust-adapter-'));
    const adapterPath = path.join(dir, 'fust.json');
    const seedUrls = [fixture.details[0].url];
    const seedMeta = { [seedUrls[0]]: { location: 'Mendrisio', canton: 'TI' } };
    const updatedAt = '2026-09-01T00:00:00.000Z';
    try {
      const persisted = ensureAdapterSeedUrls(seedUrls, seedMeta, adapterPath, updatedAt);
      expect(persisted.seedDetailUrls).toEqual(seedUrls);
      expect(persisted.seedUrls).toBeUndefined();
      const firstBytes = fs.readFileSync(adapterPath, 'utf8');
      ensureAdapterSeedUrls(seedUrls, seedMeta, adapterPath, updatedAt);
      expect(fs.readFileSync(adapterPath, 'utf8')).toBe(firstBytes);
      expect(() => assertFustAdapterParity({ seedDetailUrls: [] }, seedUrls, seedMeta))
        .toThrow(/parity failed/);

      fs.writeFileSync(adapterPath, '{ malformed adapter');
      const staleBytes = fs.readFileSync(adapterPath, 'utf8');
      expect(() => ensureAdapterSeedUrls(seedUrls, seedMeta, adapterPath, updatedAt)).toThrow();
      expect(fs.readFileSync(adapterPath, 'utf8')).toBe(staleBytes);
      expect(() => ensureAdapterSeedUrls(seedUrls, seedMeta, dir, updatedAt)).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses one verified response for every detail and reuses only durable matching revisions', async () => {
    const sample = fixture.details.find((item) => item.url.includes('/postes-vacants/'))!;
    const jobs = Array.from({ length: 79 }, (_, index) => ({
      ...fixture.api.jobs[0],
      id: String(101000 + index),
      last_modification_timestamp: '2026-12-26T09:00:00Z',
      links: { directlink: sample.url.replace(/[^/]+$/, `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`) },
    }));
    const node = JSON.parse(sample.html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]);
    const longDescription = Array.from({ length: 85 }, (_, index) => `Verantwortungsbereich${index + 1}`).join(' ');
    const requests = new Map();
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      requests.set(url, (requests.get(url) || 0) + 1);
      if (url.startsWith('https://ohws.prospective.ch/')) {
        return new Response(JSON.stringify({ total: jobs.length, jobs }), { status: 200 });
      }
      const html = `<link rel="canonical" href="${url}">${sample.html}`.replace(/(<script type="application\/ld\+json">)[\s\S]*?(<\/script>)/,
          (_full, open, close) => `${open}${JSON.stringify({ ...node, description: longDescription })}${close}`);
      return responseWithFinalUrl(html, { finalUrl: url });
    };
    const discovery = await fetchFustJobUrls({ fetchImpl, enrichDetails: false });
    expect(discovery.urls).toHaveLength(79);
    const initial = { fetchImpl, codeRevision: 'fixture-parser', fetchedAt: '2026-12-27T01:00:00Z', refreshDays: 14 };
    const snapshot = await prepareFustDetailSnapshot(discovery, [], initial);
    expect(snapshot.pageCache.size).toBe(79);
    expect(snapshot.reusedJobs.size).toBe(0);
    const sharedFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected shared network access'));
    try {
      const runShared = async (input: typeof snapshot, cache = input.pageCache) => {
        const adapter = buildFustAdapterConfig({ enabled: true }, discovery.urls, input.discovery.seedMetaByUrl);
        expect(adapter).not.toHaveProperty('skipDetailFetchUrls');
        expect(adapter).not.toHaveProperty('authoritativeDetailSnapshot');
        sharedCrawlerTestables.setCompanyAdaptersForTests(new Map([['fust', adapter]]));
        return sharedCrawlerTestables.processCompany(
          { key: 'fust', name: 'Fust', website: 'https://jobs.fust.ch/', city: 'Zürich' },
          /career|job|stellen/i,
          { minQualityScore: 0, minDescriptionChars: 0 },
          new Set(),
          {
            detailPageCache: cache,
            verifiedDetailSnapshot: {
              companyKey: 'fust',
              lifecycleDomains: ['jobs.fust.ch'],
              unchangedUrls: [...input.reusedJobs.keys()],
            },
          },
        );
      };
      const cold = await runShared(snapshot);
      expect(cold.extractedJobs).toHaveLength(79);
      expect(cold.reusedDetailUrls).toBe(0);
      expect(cold.authoritativeDetailFingerprintsByDomain['jobs.fust.ch']).toHaveLength(79);
      const sourced = applyFustDetailSnapshot(cold.extractedJobs, snapshot);
      const stored = reconcileFustJobsWithDiscovery(sourced, snapshot.discovery);
      expect(stored).toHaveLength(79);
      expect(stored.every((row) => row._sourceRevision?.fetchedAt === initial.fetchedAt)).toBe(true);
      expect(discovery.urls.every((url) => requests.get(url) === 1)).toBe(true);

      const later = { ...initial, fetchedAt: '2026-12-28T01:00:00Z' };
      const futureCrawledAt = '2026-12-28T02:00:00Z';
      const prior = stored.map((row, index) => index === 0 ? { ...row, crawledAt: futureCrawledAt } : row);
      const unchanged = await prepareFustDetailSnapshot(discovery, prior, later);
      expect(unchanged.pageCache.size).toBe(0);
      expect(unchanged.reusedJobs.size).toBe(79);
      const warm = await runShared(unchanged);
      expect(warm.extractedJobs).toEqual([]);
      expect(warm.reusedDetailUrls).toBe(79);
      expect(warm.authoritativeDetailFingerprintsByDomain).toEqual(cold.authoritativeDetailFingerprintsByDomain);
      expect(applyFustDetailSnapshot([], unchanged)).toEqual(prior.map((row, index) => ({
        ...row,
        crawledAt: index === 0 ? futureCrawledAt : later.fetchedAt,
      })));
      expect(discovery.urls.every((url) => requests.get(url) === 1)).toBe(true);
      expect(warm.authoritativeLifecycleDomains).toEqual(['jobs.fust.ch']);

      const [changed, oldParser, unstamped] = discovery.urls;
      const revisionByUrl = { ...discovery.revisionByUrl };
      revisionByUrl[changed] = { ...revisionByUrl[changed], modifiedAt: '2026-12-28T00:00:00Z' };
      const drifted = stored.map((row) => {
        if (row.url === oldParser) return { ...row, _sourceRevision: { ...row._sourceRevision, codeRevision: 'old-code' } };
        if (row.url === unstamped) return { ...row, _sourceRevision: undefined };
        return row;
      });
      const rechecked = await prepareFustDetailSnapshot({ ...discovery, revisionByUrl }, drifted, later);
      expect([...rechecked.pageCache.keys()].sort()).toEqual([changed, oldParser, unstamped].sort());
      expect(rechecked.reusedJobs.size).toBe(76);
      const mixed = await runShared(rechecked);
      expect(mixed.extractedJobs).toHaveLength(3);
      expect(mixed.reusedDetailUrls).toBe(76);
      await expect(runShared(snapshot, new Map())).rejects.toThrow(/Incomplete verified detail cache/);
      const conflictingCache = new Map([[changed, snapshot.pageCache.get(changed)]]);
      const conflictingReuse = new Map(unchanged.reusedJobs);
      conflictingReuse.delete(oldParser);
      await expect(runShared({ ...unchanged, reusedJobs: conflictingReuse }, conflictingCache))
        .rejects.toThrow(/Conflicting verified detail proof/);
      const wrongResponse = new Map(rechecked.pageCache);
      wrongResponse.set(changed, { ...wrongResponse.get(changed), responseUrl: oldParser });
      await expect(runShared(rechecked, wrongResponse)).rejects.toThrow(/Missing exact verified detail/);
      expect(sharedFetch).not.toHaveBeenCalled();
    } finally {
      sharedCrawlerTestables.setCompanyAdaptersForTests(new Map());
      sharedFetch.mockRestore();
    }
  });

  it('aborts before applying detail evidence on a provider 429', async () => {
    const urls = fixture.details.slice(0, 3).map((item) => item.url);
    const seedMetaByUrl = Object.fromEntries(urls.map((url) => [url, { canton: 'TI' }]));
    const provider = vi.fn(async () => new Response('rate limited', { status: 429 }));
    await expect(prepareFustDetailSnapshot({ urls, seedMetaByUrl, revisionByUrl: {} }, [], {
      fetchImpl: createFustPacedFetch(provider), codeRevision: 'fixture-parser',
    })).rejects.toThrow(/Fust HTTP 429/);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(Object.values(seedMetaByUrl)).toEqual([{ canton: 'TI' }, { canton: 'TI' }, { canton: 'TI' }]);
  });

  it('does not accept a canonical that names a different vacancy', async () => {
    const [expected, other] = fixture.details;
    const html = `<link rel="canonical" href="${other.url}">${expected.html}`;
    const fetchImpl = vi.fn(async () => responseWithFinalUrl(html, { finalUrl: expected.url }));
    await expect(prepareFustDetailSnapshot({
      urls: [expected.url], seedMetaByUrl: { [expected.url]: { canton: expected.canton } }, revisionByUrl: {},
    }, [], { fetchImpl, codeRevision: 'fixture-parser' })).rejects.toThrow(/enriched 0\/1 canonical details/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails closed when a representative detail has only a thin JSON-LD description', () => {
    const detail = fixture.details.find((item) => item.url.includes('/postes-vacants/'))!;
    const jsonLd = detail.html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    expect(jsonLd).toBeTruthy();
    const node = JSON.parse(String(jsonLd));
    const seedMeta = {
      location: detail.workplace,
      canton: detail.canton,
      company: 'Fust',
    };

    expect(sharedCrawlerTestables.toJobFromJsonLd(node, 'Fust', detail.url, { seedMeta }))
      .toMatchObject({ job: null, reason: 'jsonld_not_detail_url' });
    const parsed = sharedCrawlerTestables.toJobFromJsonLd(node, 'Fust', detail.url, {
      seedMeta,
      isSeedDetail: true,
    });
    expect(parsed).toMatchObject({
      reason: null,
      job: {
        url: detail.url,
        company: 'Fust',
        canton: detail.canton,
      },
    });
    expect(() => reconcileFustJobsWithDiscovery([parsed.job], {
      urls: [detail.url],
      seedMetaByUrl: { [detail.url]: seedMeta },
    })).toThrow(/source-detail invariant failed/);
  });

  it('publishes a source body only from the shared 50-word floor, not from its length in characters', () => {
    const url = fixture.details[0].url;
    // "Aufgaben" + long tokens; "##", "-" and "•" are not words.
    const bodyOf = (words: number) => `## Aufgaben\n${Array.from({ length: words - 1 }, (_, index) => `- Verantwortungsbereich${index + 1}`).join('\n')}\n•`;
    const jobWith = (words: number) => ({
      url, title: 'Detailhandelsfachfrau:mann EFZ', company: 'Fust', location: 'Zuchwil', canton: 'SO',
      description: bodyOf(words),
    });
    const discovery = { urls: [url], seedMetaByUrl: { [url]: { location: 'Zuchwil', canton: 'SO', company: 'Fust' } } };

    expect(bodyOf(49).length).toBeGreaterThan(1000);
    expect(() => reconcileFustJobsWithDiscovery([jobWith(49)], discovery)).toThrow(/source-detail invariant failed/);
    expect(reconcileFustJobsWithDiscovery([jobWith(50)], discovery)).toHaveLength(1);
  });

  it('accepts only canonical branded detail URLs with UUID identity', () => {
    for (const detail of fixture.details) expect(isCanonicalFustDetailUrl(detail.url)).toBe(true);
    expect(isCanonicalFustDetailUrl('https://jobs.coopjobs.ch/offene-stellen/foo/56db6b36-264e-4f25-bdf5-40a42e764b6b')).toBe(false);
    expect(isCanonicalFustDetailUrl('https://jobs.fust.ch/offene-stellen/foo/not-a-uuid')).toBe(false);
    expect(isCanonicalFustDetailUrl(`${fixture.details[0].url}?wrapped=1`)).toBe(false);
    expect(isCanonicalFustDetailUrl('https://apply.example.test/redirect?job=10100000')).toBe(false);
  });

  it('reads the real workplace instead of Prospective JSON-LD headquarters', () => {
    for (const detail of fixture.details) {
      expect(extractFustWorkplaceFromHtml(detail.html)).toBe(detail.workplace);
      expect(deriveFustWorkplaceCanton(detail.workplace)).toBe(detail.canton);
    }
    const addressBlock = '<h4 data-type="section-title"><b>Arbeitsort</b></h4>'
      + '<p>Fust <br> Riedmoosstrasse 10 <br> 3172 Niederwangen BE</p>';
    expect(extractFustWorkplaceFromHtml(addressBlock)).toBe('Niederwangen BE');
    expect(deriveFustWorkplaceCanton('Niederwangen BE')).toBe('BE');
    expect(deriveFustWorkplaceCanton('Köniz BE', 'BE')).toBe('BE');
    expect(extractFustWorkplaceFromHtml(
      `<script>var utag_data = { job_arbeitsort: 'Fust' };</script>${fixture.details[3].html}`,
    )).toBe('Bellinzona');
  });

  it('fails loud when the real workplace cannot identify exactly one canton', () => {
    // An API hint may choose only among canton pairs already corroborated by
    // the shared municipality resolver; it is never accepted as free-form
    // geography for an ambiguous known municipality.
    expect(deriveFustWorkplaceCanton('Rickenbach', 'TG')).toBe('TG');
    expect(() => deriveFustWorkplaceCanton('Rickenbach', 'BS'))
      .toThrow(/ambiguous across BL, LU, SO, TG, ZH/);
    expect(() => deriveFustWorkplaceCanton('Schweizweit'))
      .toThrow(/not resolvable to a Swiss municipality/);
    expect(() => deriveFustWorkplaceCanton('Como, Italy'))
      .toThrow(/not resolvable to a Swiss municipality/);
    expect(() => deriveFustWorkplaceCanton('Milan, TI'))
      .toThrow(/not resolvable to a Swiss municipality/);
    expect(() => deriveFustWorkplaceCanton('Cressier'))
      .toThrow(/ambiguous across FR, NE/);
  });

  it('uses a valid API canton only when the CH resolver has no workplace candidate', () => {
    const fallbacks: FustFallback[] = [];
    expect(deriveFustWorkplaceCanton('Netstal', 'GL', {
      onUnknownFallback: (fallback: FustFallback) => fallbacks.push(fallback),
    })).toBe('GL');
    expect(fallbacks).toEqual([{ workplace: 'Netstal', canton: 'GL' }]);
    expect(() => deriveFustWorkplaceCanton('Netstal', 'XX'))
      .toThrow(/not resolvable to a Swiss municipality/);
    expect(deriveFustWorkplaceCanton('Oberwil', 'BS')).toBe('BL');
  });

  it('builds a complete canonical allowlist and enriches every valid detail', async () => {
    const detailByUrl = new Map<string, string>(
      fixture.details.map((detail) => [String(detail.url), String(detail.html)])
    );
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/public/v1/medium/1000103/jobs?')) {
        const jobs = fixture.api.jobs.slice(0, 4).map((job, index) => index === 0
          ? {
              ...job,
              links: { directlink: `${job.links.directlink.replace('jobs.fust.ch', 'JOBS.FUST.CH')}/` },
            }
          : job);
        return new Response(JSON.stringify({ total: 4, jobs }), { status: 200 });
      }
      const html = detailByUrl.get(url);
      return responseWithFinalUrl(html || 'not found', {
        status: html ? 200 : 404,
        finalUrl: url,
      });
    };

    const discovery = await fetchFustJobUrls({ fetchImpl });
    expect(discovery.apiTotal).toBe(4);
    expect(discovery.urls).toHaveLength(4);
    expect(discovery.urls[0]).toBe(fixture.details[0].url);
    expect(discovery.droppedMalformedUrl).toBe(0);
    expect(discovery.droppedDuplicateIdentity).toBe(0);
    expect(discovery.workplaceCount).toBe(4);
    expect(discovery.detailDiagnostics).toHaveLength(4);
    expect(discovery.detailDiagnostics.every((record) => record.metadataOutcome === 'resolved')).toBe(true);
    expect(discovery.detailDiagnostics.every((record) => record.attempts.length === 1)).toBe(true);
    for (const detail of fixture.details) {
      expect(discovery.seedMetaByUrl[detail.url].location).toBe(detail.workplace);
      expect(discovery.seedMetaByUrl[detail.url].canton).toBe(detail.canton);
      expect(discovery.seedMetaByUrl[detail.url].sourceId).toMatch(/^101\d+$/);
    }
  });

  it('classifies each detail attempt without logging source identifiers or parsing untrusted responses', async () => {
    const attemptsByUrl = new Map<string, number>();
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/public/v1/medium/1000103/jobs?')) {
        return new Response(JSON.stringify({ total: 4, jobs: fixture.api.jobs.slice(0, 4) }), { status: 200 });
      }
      const index = fixture.details.findIndex((detail) => detail.url === url);
      const attempt = (attemptsByUrl.get(url) || 0) + 1;
      attemptsByUrl.set(url, attempt);
      if (index === 0) {
        if (attempt > 1) {
          return responseWithFinalUrl('<html></html>', { status: 503, finalUrl: url });
        }
        return responseWithFinalUrl('<html><body>synthetic parse miss</body></html>', { finalUrl: url });
      }
      if (index === 1) {
        if (attempt > 1) {
          return responseWithFinalUrl('<html></html>', { status: 302, finalUrl: url });
        }
        return responseWithFinalUrl(fixture.details[index].html, {
          finalUrl: url,
          contentType: 'application/json',
        });
      }
      if (index === 2) {
        if (attempt > 1) {
          return responseWithFinalUrl('<html></html>', { status: 403, finalUrl: url });
        }
        return responseWithFinalUrl(fixture.details[index].html, {
          finalUrl: 'https://redirected.invalid/private/path?token=synthetic-secret',
        });
      }
      return responseWithFinalUrl('<html></html>', {
        status: attempt === 1 ? 404 : 429,
        finalUrl: attempt === 1 ? '' : url,
      });
    };

    const captured = await captureFustDiagnosticReport(() => fetchFustJobUrls({ fetchImpl }));
    expect(captured.error).toMatchObject({ message: 'Fust workplace invariant failed: enriched 0/4 canonical details.' });
    expect(captured.report).not.toBeNull();
    const report = captured.report!;
    expect(report.recordCount).toBe(4);
    expect(report.records.map(({ record }) => record)).toEqual([1, 2, 3, 4]);
    expect(report.records.every(({ attempts }) => attempts.length === 2)).toBe(true);
    expect(report.records[0].attempts[0]).toMatchObject({
      httpStatusCode: 200, httpStatusClass: '2xx', finalHostClass: 'expected', mimeClass: 'html',
      transportClass: 'response', parseClass: 'miss', outcome: 'parse_miss',
    });
    expect(report.records[0].attempts[1]).toMatchObject({
      httpStatusCode: 503, httpStatusClass: '5xx', finalHostClass: 'expected', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'http_status',
    });
    expect(report.records[1].attempts[0]).toMatchObject({
      httpStatusCode: 200, httpStatusClass: '2xx', finalHostClass: 'expected', mimeClass: 'non-html',
      parseClass: 'not_attempted', outcome: 'mime_non_html',
    });
    expect(report.records[2].attempts[0]).toMatchObject({
      httpStatusCode: 200, httpStatusClass: '2xx', finalHostClass: 'non-target', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'final_host_non_target',
    });
    expect(report.records[3].attempts[0]).toMatchObject({
      httpStatusCode: 404, httpStatusClass: '4xx', finalHostClass: 'unavailable', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'http_status',
    });
    expect(report.records[1].attempts[1]).toMatchObject({
      httpStatusCode: 302, httpStatusClass: '3xx', finalHostClass: 'expected', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'http_status',
    });
    expect(report.records[2].attempts[1]).toMatchObject({
      httpStatusCode: 403, httpStatusClass: '4xx', finalHostClass: 'expected', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'http_status',
    });
    expect(report.records[3].attempts[1]).toMatchObject({
      httpStatusCode: 429, httpStatusClass: '4xx', finalHostClass: 'expected', mimeClass: 'html',
      parseClass: 'not_attempted', outcome: 'http_status',
    });
    expect(report.attemptOutcomes).toMatchObject({
      parse_miss: 1,
      http_status: 5,
      mime_non_html: 1,
      final_host_non_target: 1,
    });
    expect(report.metadataOutcomes).toEqual({ not_enriched: 4 });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('jobs.fust.ch');
    expect(serialized).not.toContain('redirected.invalid');
    expect(serialized).not.toContain('synthetic-secret');
    expect(serialized).not.toContain('synthetic parse miss');
    expect(serialized).not.toContain(fixture.api.jobs[0].title);
  });

  it('classifies network rejection and bounded timeout on both configured attempts', async () => {
    const previousTimeout = process.env.JOBS_CRAWLER_TIMEOUT_MS;
    process.env.JOBS_CRAWLER_TIMEOUT_MS = '5';
    let detailCalls = 0;
    let timeoutSignal: AbortSignal | undefined;
    try {
      const fetchImpl = async (input: string | URL | Request, options?: RequestInit) => {
        if (String(input).includes('/public/v1/medium/1000103/jobs?')) {
          return new Response(JSON.stringify({ total: 1, jobs: [fixture.api.jobs[0]] }), { status: 200 });
        }
        detailCalls += 1;
        if (detailCalls === 1) throw new Error('synthetic raw network detail');
        timeoutSignal = options?.signal as AbortSignal | undefined;
        return new Promise<never>(() => {});
      };
      const captured = await captureFustDiagnosticReport(() => fetchFustJobUrls({ fetchImpl }));
      expect(captured.error).toMatchObject({ message: 'Fust workplace invariant failed: enriched 0/1 canonical details.' });
      expect(detailCalls).toBe(2);
      expect(timeoutSignal?.aborted).toBe(true);
      expect(captured.report?.records[0].attempts).toMatchObject([
        { transportClass: 'network_error', outcome: 'network_error', parseClass: 'not_attempted' },
        { transportClass: 'timeout', outcome: 'timeout', parseClass: 'not_attempted' },
      ]);
      expect(JSON.stringify(captured.report)).not.toContain('synthetic raw network detail');
      expect(captured.lines.join('\n')).not.toContain('synthetic raw network detail');
    } finally {
      if (previousTimeout === undefined) delete process.env.JOBS_CRAWLER_TIMEOUT_MS;
      else process.env.JOBS_CRAWLER_TIMEOUT_MS = previousTimeout;
    }
  });

  it('reconciles a location-encoded canton before exposing API seed metadata', async () => {
    const sourceJob = {
      ...fixture.api.jobs[0],
      location: 'Reinach (AG)',
      attributes: {
        ...fixture.api.jobs[0].attributes,
        30: ['Basel-Landschaft'],
      },
    };
    const fetchImpl = async () => new Response(JSON.stringify({ total: 1, jobs: [sourceJob] }), { status: 200 });

    const discovery = await fetchFustJobUrls({ fetchImpl, enrichDetails: false });
    const meta = discovery.seedMetaByUrl[fixture.details[0].url];
    expect(meta).toMatchObject({ location: 'Reinach (AG)', canton: 'AG' });
  });

  it('accepts a verified total=0 as an authoritative empty discovery', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ total: 0, jobs: [] }), { status: 200 });
    await expect(fetchFustJobUrls({ fetchImpl })).resolves.toMatchObject({
      apiTotal: 0,
      urls: [],
      seedMetaByUrl: {},
      workplaceCount: 0,
    });
  });

  it('rejects when the discovery fetch ignores AbortSignal instead of exiting cleanly', async () => {
    const previousTimeout = process.env.JOBS_CRAWLER_TIMEOUT_MS;
    process.env.JOBS_CRAWLER_TIMEOUT_MS = '10';
    let observedSignal: AbortSignal | undefined;
    try {
      await expect(fetchFustJobUrls({
        fetchImpl: async (_url: string | URL | Request, options?: RequestInit): Promise<Response> => {
          observedSignal = options?.signal ?? undefined;
          return new Promise<Response>(() => {});
        },
        enrichDetails: false,
      })).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      if (previousTimeout === undefined) delete process.env.JOBS_CRAWLER_TIMEOUT_MS;
      else process.env.JOBS_CRAWLER_TIMEOUT_MS = previousTimeout;
    }
  });

  it('drops a job whose canton label does not resolve to a Swiss canton without failing the run (#7024)', async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/public/v1/medium/1000103/jobs?')) {
        const jobs = fixture.api.jobs.slice(0, 4).map((job, index) => index === 0
          ? { ...job, attributes: { ...job.attributes, 30: ['Not A Real Swiss Region'] } }
          : job);
        return new Response(JSON.stringify({ total: 4, jobs }), { status: 200 });
      }
      const detail = fixture.details.find((item) => item.url === url);
      return responseWithFinalUrl(detail?.html || 'not found', {
        status: detail ? 200 : 404,
        finalUrl: url,
      });
    };

    const discovery = await fetchFustJobUrls({ fetchImpl, enrichDetails: false });
    expect(discovery.apiTotal).toBe(4);
    expect(discovery.droppedNonCh).toBe(1);
    expect(discovery.droppedMalformedUrl).toBe(0);
    expect(discovery.urls).toHaveLength(3);
  });

  it('fails loud when an authoritative API snapshot contains an off-host URL', async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      if (String(input).includes('/public/v1/medium/1000103/jobs?')) {
        return new Response(JSON.stringify(fixture.api), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    await expect(fetchFustJobUrls({ fetchImpl, enrichDetails: false }))
      .rejects.toThrow(/API=5, matched=5, canonical=4, non-CH=0, malformed=1/);
  });

  it('fails loud on a partial authoritative listing', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      total: 501,
      jobs: fixture.api.jobs.slice(0, 4),
    }), { status: 200 });
    await expect(fetchFustJobUrls({ fetchImpl, enrichDetails: false }))
      .rejects.toThrow(/fetched 4\/501/);
  });

  it('fails loudly before paginating a pathological source total', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ total: 100_001, jobs: [] }), { status: 200 });
    await expect(fetchFustJobUrls({ fetchImpl, enrichDetails: false }))
      .rejects.toThrow(/operational safety ceiling/);
  });

  it('fails loud when a later page repeats a source identity instead of proving unique progress', async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({
      ...fixture.api.jobs[0],
      id: String(20000000 + index),
      links: {
        directlink: fixture.api.jobs[0].links.directlink.replace(
          /[0-9a-f-]{36}$/i,
          `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
        ),
      },
    }));
    const fetchImpl = async (input: string | URL | Request) => {
      const offset = new URL(String(input)).searchParams.get('offset');
      const jobs = offset === '0' ? firstPage : [firstPage[0]];
      return new Response(JSON.stringify({ total: 501, jobs }), { status: 200 });
    };
    await expect(fetchFustJobUrls({ fetchImpl, enrichDetails: false }))
      .rejects.toThrow(/repeated source identity/);
  });

  it('fails loud when a canonical detail has no verified workplace', async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/public/v1/medium/1000103/jobs?')) {
        return new Response(JSON.stringify({ total: 4, jobs: fixture.api.jobs.slice(0, 4) }), { status: 200 });
      }
      const detail = fixture.details.find((item) => item.url === url);
      return responseWithFinalUrl(detail?.html || 'not found', {
        status: detail && detail !== fixture.details[3] ? 200 : 404,
        finalUrl: url,
      });
    };
    await expect(fetchFustJobUrls({ fetchImpl }))
      .rejects.toThrow(/enriched 3\/4 canonical details/);
  });
});

describe('Fust post-crawl reconciliation', () => {
  const discovery = {
    urls: fixture.details.map((detail) => detail.url),
    seedMetaByUrl: Object.fromEntries(fixture.details.map((detail, index) => [
      detail.url,
      {
        location: detail.workplace,
        canton: detail.canton,
        company: 'Fust',
        title: fixture.api.jobs[index].title,
        sourceId: fixture.api.jobs[index].id,
      },
    ])),
  };
  const commonSlug = 'detailhandelsfachfrau-mann-efz-fust-oberburen';
  const crawled = fixture.details.map((detail, index) => ({
    id: `company-${['keep01', 'new002', 'new003', 'new004'][index]}`,
    url: detail.url,
    company: index === 2 ? 'Services ménagers suisses SA' : 'Fust | Swiss Household Services AG',
    companyKey: 'fust',
    title: fixture.api.jobs[index].title,
    description: Array.from({ length: 60 }, (_, word) => `payload-${index}-${word}`).join(' '),
    location: 'Oberbüren',
    addressLocality: 'Oberbüren',
    canton: 'SG',
    addressRegion: 'SG',
    postalCode: '9245',
    streetAddress: 'Bogenstrasse 7',
    slug: index < 3 ? commonSlug : 'montatore-impianti-sanitari-fust-bellinzona',
    slugByLocale: {
      it: index < 3 ? commonSlug : 'montatore-impianti-sanitari-fust-bellinzona',
      de: index < 3 ? commonSlug : 'sanitarmonteur-fust-bellinzona',
    },
    previousSlugs: index === 0 ? ['redirect-storico-fust'] : [],
    previousSlugsByLocale: index === 0 ? { it: ['redirect-italiano-storico'] } : {},
  }));
  const stale = {
    id: 'company-stale1',
    url: 'https://jobs.fust.ch/offene-stellen/scaduto/11111111-1111-4111-8111-111111111111',
    company: 'Fust',
    companyKey: 'fust',
    title: 'Scaduto',
    slug: 'scaduto-fust',
  };

  it('keeps exactly the authoritative identities and preserves existing id/slug', () => {
    const prior = [{
      ...crawled[0],
      id: 'company-published01',
      slug: 'slug-pubblicato-fust',
      slugByLocale: { ...crawled[0].slugByLocale, it: 'slug-italiano-pubblicato' },
      previousSlugs: ['redirect-storico-fust', 'redirect-precedente-fust'],
      previousSlugsByLocale: {
        it: ['redirect-italiano-storico', 'redirect-italiano-precedente'],
        de: ['redirect-tedesco-precedente'],
      },
    }];
    const reconciled = reconcileFustJobsWithDiscovery([...crawled, stale], discovery, prior);
    expect(reconciled).toHaveLength(4);
    expect(reconciled.map((job: { url: string }) => job.url)).toEqual(discovery.urls);
    expect(reconciled[0]).toMatchObject({
      id: 'company-published01',
      slug: 'slug-pubblicato-fust',
      company: 'Fust',
      companyKey: 'fust',
      location: 'Oberbüren',
      addressLocality: 'Oberbüren',
      canton: 'SG',
      addressRegion: 'SG',
      postalCode: '9245',
      streetAddress: 'Bogenstrasse 7',
    });
    expect(reconciled[0].slugByLocale.it).toBe('slug-italiano-pubblicato');
    expect(reconciled[0].previousSlugs).toEqual([
      'redirect-storico-fust',
      'redirect-precedente-fust',
    ]);
    expect(reconciled[0].previousSlugsByLocale).toEqual({
      it: ['redirect-italiano-storico', 'redirect-italiano-precedente'],
      de: ['redirect-tedesco-precedente'],
    });
    expect(reconciled[1].slug).toContain('oberburen');
    expect(reconciled[2].company).toBe('Fust');
  });

  it('suffixes only newcomers on flat/locale collisions and is idempotent', () => {
    const withHistory = crawled.map((job, index) => index === 1 ? {
      ...job,
      previousSlugs: ['already-retired-fust-slug'],
      previousSlugsByLocale: { it: ['already-retired-it-fust-slug'] },
    } : job);
    const stable = ensureUniqueFustSlugs(withHistory, [withHistory[0]]);
    expect(stable[0].slug).toBe(commonSlug);
    expect(stable[1].slug).toBe(`${commonSlug}-new002`);
    expect(stable[2].slug).toBe(`${commonSlug}-new003`);
    for (const scope of ['slug', 'it', 'de']) {
      const values = stable.map((job: typeof crawled[number]) => scope === 'slug'
        ? job.slug
        : job.slugByLocale[scope as keyof typeof job.slugByLocale]);
      expect(new Set(values).size).toBe(values.length);
    }
    expect(stable[1].previousSlugs).toEqual(['already-retired-fust-slug']);
    expect(stable[1].previousSlugsByLocale).toEqual({ it: ['already-retired-it-fust-slug'] });
    expect(ensureUniqueFustSlugs(stable, [stable[0]])).toEqual(stable);
  });

  it('disambiguates canonical UUIDs that share the first 10 characters', () => {
    const longCollisionSlug = 'x'.repeat(90);
    const collision = [
      {
        ...crawled[0],
        id: 'x',
        url: 'https://jobs.fust.ch/offene-stellen/a/12345678-1234-4aaa-8aaa-111111111111',
        slug: longCollisionSlug,
        slugByLocale: { it: longCollisionSlug },
      },
      {
        ...crawled[1],
        id: 'y',
        url: 'https://jobs.fust.ch/offene-stellen/b/12345678-1234-4bbb-8bbb-222222222222',
        slug: longCollisionSlug,
        slugByLocale: { it: longCollisionSlug },
      },
    ];
    const stable = ensureUniqueFustSlugs(collision);
    expect(stable[0].slug).toBe(longCollisionSlug);
    expect(stable[1].slug).toContain('1234567812344bbb8bbb222222222222');
    expect(new Set(stable.map((job) => job.slug)).size).toBe(2);
    expect(new Set(stable.map((job) => job.slugByLocale.it)).size).toBe(2);
    expect(stable.every((job) => job.slug.length <= 90)).toBe(true);
    expect(stable.every((job) => job.slugByLocale.it.length <= 90)).toBe(true);
  });

  it('keeps the deterministic UUID suffix while truncating a long multi-word base at a boundary', () => {
    const longCollisionSlug = `${'responsabile-infrastrutture-digitali-'.repeat(4)}senior`;
    const collision = [
      {
        ...crawled[0],
        id: 'published',
        slug: longCollisionSlug,
        slugByLocale: { it: longCollisionSlug },
      },
      {
        ...crawled[1],
        id: 'newcomer42',
        slug: longCollisionSlug,
        slugByLocale: { it: longCollisionSlug },
      },
    ];
    const first = ensureUniqueFustSlugs(collision, [collision[0]]);
    const second = ensureUniqueFustSlugs(first, [first[0]]);

    expect(first[0].slug).toBe(longCollisionSlug);
    expect(first[1].slug).toMatch(/-newcomer42$/);
    expect(first[1].slug.length).toBeLessThanOrEqual(90);
    expect(first[1].slug).not.toMatch(/(?:responsab|infrastr|digita)-newcomer42$/);
    expect(new Set(first.map((job) => job.slug)).size).toBe(2);
    expect(second).toEqual(first);
  });

  it('fails loud instead of writing an incomplete authoritative snapshot', () => {
    expect(() => reconcileFustJobsWithDiscovery(crawled.slice(0, 3), discovery))
      .toThrow(/completeness invariant failed: 1\/4/);
  });

  it('retires a vacancy the detail page reported gone instead of counting it unparsed (#6659)', () => {
    const goneUrl = discovery.urls[3];
    // Same input as the completeness test above — the job the enricher dropped
    // is still advertised by the listing. Declaring it gone must retire it, not
    // throw: that throw is the crash the 404/410 drop exists to remove.
    const reconciled = reconcileFustJobsWithDiscovery(crawled.slice(0, 3), discovery, [], {
      goneUrls: [goneUrl],
    });
    expect(reconciled).toHaveLength(3);
    expect(reconciled.map((job: { url: string }) => job.url)).not.toContain(goneUrl);
    expect(reconciled.map((job: { url: string }) => job.url)).toEqual(discovery.urls.slice(0, 3));
  });

  it('still fails closed for a job that is merely unparsed, not reported gone', () => {
    expect(() => reconcileFustJobsWithDiscovery(crawled.slice(0, 2), discovery, [], {
      goneUrls: [discovery.urls[3]],
    })).toThrow(/completeness invariant failed: 1\/3/);
  });

  it('treats the historical 327-row snapshot as contamination, not a coverage baseline', () => {
    const crossBrandNoise = Array.from({ length: 323 }, (_, index) => ({
      id: `coop-${index}`,
      url: `https://jobs.coopjobs.ch/offene-stellen/noise/${String(index).padStart(8, '0')}`,
      company: 'Coop',
      companyKey: 'fust',
      slug: `noise-${index}`,
    }));
    const reconciled = reconcileFustJobsWithDiscovery([...crawled, ...crossBrandNoise], discovery);
    expect([...crawled, ...crossBrandNoise]).toHaveLength(327);
    expect(reconciled).toHaveLength(4);
    expect(reconciled.every((job: { company: string }) => job.company === 'Fust')).toBe(true);
  });

  it('publishes a verified empty snapshot with a coherent empty slice and removal summary', async () => {
    const prior = [crawled[0]];
    const discovery = { urls: [], seedMetaByUrl: {}, apiTotal: 0 };
    const reconciled = reconcileFustJobsWithDiscovery(prior, discovery, prior);
    const plan = buildFustPublishPlan(reconciled, snapshotJobSlugs(prior), {
      durationMs: 123,
      generatedAt: '2026-08-31T00:00:00.000Z',
    });
    const calls: {
      archive?: { jobs: object[]; key: string };
      slice?: SliceObservation;
      summary?: SummaryObservation;
      assembled?: boolean;
    } = {};
    const events: string[] = [];

    const result = await writeFustPublishPlan(plan, {
      authoritativeEmpty: true,
      priorJobs: prior,
      archive: async (jobs: object[], key: string) => {
        await Promise.resolve();
        calls.archive = { jobs, key };
        events.push('archive');
        return jobs.length;
      },
      writeSlice: async (key: string, jobs: object[], options: { skipShrinkGuard: boolean }) => {
        await Promise.resolve();
        calls.slice = { key, jobs, options };
        events.push('slice');
      },
      writeVerified: async () => {
        throw new Error('the generic shrink verifier must not own a verified API total=0');
      },
      writeSummary: async (summary: SummaryObservation) => {
        await Promise.resolve();
        calls.summary = summary;
        events.push('summary');
      },
      assemble: async () => {
        calls.assembled = true;
        events.push('assemble');
      },
    });

    expect(reconciled).toEqual([]);
    expect(plan.summary).toMatchObject({ total: 0, removedCount: 1, durationMs: 123 });
    expect(calls.slice).toEqual({ key: 'fust', jobs: [], options: { skipShrinkGuard: true } });
    expect(calls.summary!.total).toBe(calls.slice!.jobs.length);
    expect(calls.summary!.removedJobs).toHaveLength(1);
    expect(calls.archive).toEqual({ jobs: prior, key: 'fust' });
    expect(calls.assembled).toBe(true);
    expect(events).toEqual(['archive', 'slice', 'summary', 'assemble']);
    expect(result).toEqual({ total: 0, archived: 1 });
  });

  it('requires two durable zero snapshots before archiving the prior slice', async () => {
    const prior = [crawled[0]];
    const discovery = {
      urls: [],
      seedMetaByUrl: {},
      apiTotal: 0,
      droppedNonCh: 0,
      droppedMalformedUrl: 0,
      droppedDuplicateIdentity: 0,
      workplaceCount: 0,
      unknownCantonFallbacks: [],
      detailDiagnostics: [],
    };
    const before = snapshotJobSlugs(prior);
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fust-empty-confirmation-'));
    const statePath = path.join(stateDir, 'fust.json');
    let slice = [...prior];
    const archive = vi.fn(async () => prior.length);
    const writeSlice = vi.fn(async (_key: string, jobs: object[]) => { slice = [...jobs] as typeof prior; });
    const readSummary = () => fs.existsSync(statePath)
      ? JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>
      : null;
    const writeSummary = vi.fn(async (summary: Record<string, unknown>) => {
      fs.writeFileSync(statePath, `${JSON.stringify(summary)}\n`, 'utf8');
    });
    const writeScratch = vi.fn(() => []);
    const assemble = vi.fn(async () => {});
    const options = {
      readSummary,
      writeSummary,
      writeScratch,
      archive,
      writeSlice,
      writeVerified: vi.fn(async () => { throw new Error('verified writer must not own total=0'); }),
      assemble,
      durationMs: 123,
      generatedAt: '2026-08-31T00:00:00.000Z',
    };

    try {
      const first = await handleFustEmptyDiscovery(discovery, prior, before, options);
      expect(first).toEqual({ confirmed: false, total: 1, archived: 0 });
      expect(slice).toEqual(prior);
      expect(archive).not.toHaveBeenCalled();
      expect(writeSlice).not.toHaveBeenCalled();
      expect(writeScratch).not.toHaveBeenCalled();
      expect(assemble).not.toHaveBeenCalled();
      expect(readSummary()).toMatchObject({
        total: 1,
        removedCount: 0,
        authoritativeEmptyConsecutiveRuns: 1,
        authoritativeEmptyPending: true,
      });

      // Simulate a new process: the second call reconstructs confirmation
      // exclusively from the versionable summary file, not module memory.
      const second = await handleFustEmptyDiscovery(discovery, prior, before, options);
      expect(second).toEqual({ confirmed: true, total: 0, archived: 1, noop: false });
      expect(slice).toEqual([]);
      expect(archive).toHaveBeenCalledWith(prior, 'fust');
      expect(writeScratch).toHaveBeenCalledTimes(1);
      expect(assemble).toHaveBeenCalledTimes(1);
      expect(readSummary()).toMatchObject({ total: 0, removedCount: 1 });
      expect(readSummary()).not.toHaveProperty('authoritativeEmptyConsecutiveRuns');
      expect(readSummary()).toMatchObject({ authoritativeEmptyConfirmed: true });
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('confirms+archives on an already-advanced remote summary instead of re-writing pending over it (#6803)', async () => {
    // Simulates the overlap race: this process's own local checkout still has
    // authoritativeEmptyConsecutiveRuns=0 (stale, pre-run state), but a
    // concurrent run already pushed authoritativeEmptyConsecutiveRuns=1 to
    // origin/main. A live read (what readFustSummarySliceLive() provides in
    // production) must see the remote's advanced state and confirm+archive,
    // not the local run's own stale "first observation".
    const prior = [crawled[0]];
    const discovery = {
      urls: [],
      seedMetaByUrl: {},
      apiTotal: 0,
      droppedNonCh: 0,
      droppedMalformedUrl: 0,
      droppedDuplicateIdentity: 0,
      workplaceCount: 0,
      unknownCantonFallbacks: [],
      detailDiagnostics: [],
    };
    const before = snapshotJobSlugs(prior);
    let slice = [...prior];
    const archive = vi.fn(async () => prior.length);
    const writeSlice = vi.fn(async (_key: string, jobs: object[]) => { slice = [...jobs] as typeof prior; });
    const writeSummary = vi.fn(async (_summary: unknown) => {});
    const writeScratch = vi.fn(() => []);
    const assemble = vi.fn(async () => {});
    // readSummary simulates the live remote read: it ignores this process's
    // own stale local state and returns the already-advanced remote value.
    const readSummary = vi.fn(async () => ({
      total: 1,
      removedCount: 0,
      authoritativeEmptyConsecutiveRuns: 1,
      authoritativeEmptyPending: true,
    }));

    const result = await handleFustEmptyDiscovery(discovery, prior, before, {
      readSummary,
      writeSummary,
      writeScratch,
      archive,
      writeSlice,
      writeVerified: vi.fn(async () => { throw new Error('verified writer must not own total=0'); }),
      assemble,
      durationMs: 123,
      generatedAt: '2026-08-31T00:00:00.000Z',
    });

    expect(result).toEqual({ confirmed: true, total: 0, archived: 1, noop: false });
    expect(slice).toEqual([]);
    expect(archive).toHaveBeenCalledWith(prior, 'fust');
    expect(writeScratch).toHaveBeenCalledTimes(1);
    expect(assemble).toHaveBeenCalledTimes(1);
    // Must confirm, never re-write "pending" over the already-advanced state.
    const [writtenSummary] = writeSummary.mock.calls[0] ?? [];
    expect(writtenSummary).not.toHaveProperty('authoritativeEmptyConsecutiveRuns');
    expect(writtenSummary).not.toHaveProperty('authoritativeEmptyPending');
    expect(writtenSummary).toMatchObject({ authoritativeEmptyConfirmed: true });
    // #7324: check-crawler-health.mjs reads `authoritativeEmptySnapshot`, not
    // Fust's own confirmation bookkeeping. Without it this proven zero is
    // indistinguishable from a dead selector and accrues a broken streak.
    expect(writtenSummary).toMatchObject({ authoritativeEmptySnapshot: true });
  });

  it('makes the third and later durable zero observations confirmed no-ops', async () => {
    const prior = [crawled[0]];
    const discovery = {
      urls: [], seedMetaByUrl: {}, apiTotal: 0, droppedMalformedUrl: 0,
      droppedNonCh: 0, droppedDuplicateIdentity: 0, workplaceCount: 0, unknownCantonFallbacks: [],
      detailDiagnostics: [],
    };
    const archive = vi.fn(async () => prior.length);
    const writeSlice = vi.fn(async () => {});
    const writeSummary = vi.fn(async (_summary: unknown) => {});
    const writeScratch = vi.fn(() => []);
    const assemble = vi.fn(async () => {});

    const result = await handleFustEmptyDiscovery(discovery, [], snapshotJobSlugs(prior), {
      readSummary: () => ({ total: 0, authoritativeEmptyConfirmed: true }),
      archive, writeSlice, writeSummary, writeScratch, assemble,
      generatedAt: '2026-09-06T00:00:00.000Z',
    });

    expect(result).toEqual({ confirmed: true, total: 0, archived: 0, noop: true });
    expect(archive).not.toHaveBeenCalled();
    expect(writeSlice).not.toHaveBeenCalled();
    expect(writeScratch).not.toHaveBeenCalled();
    expect(assemble).not.toHaveBeenCalled();

    // #7706: no-op for the DATA, never for the REPORT. Skipping the summary
    // write handed the slice to the process-exit guard, which publishes
    // `earlyExit: true` and drops `authoritativeEmptySnapshot` — so from the
    // third observation on, the proven zero was re-read as an aborted run and
    // accrued the broken streak #7324 exists to prevent.
    expect(writeSummary).toHaveBeenCalledTimes(1);
    const [heartbeat] = writeSummary.mock.calls[0] ?? [];
    expect(heartbeat).toMatchObject({
      key: 'fust',
      total: 0,
      generatedAt: '2026-09-06T00:00:00.000Z',
      authoritativeEmptyConfirmed: true,
      authoritativeEmptySnapshot: true,
    });
    expect(heartbeat).not.toHaveProperty('earlyExit');
    expect(heartbeat).not.toHaveProperty('authoritativeEmptyPending');
    expect(heartbeat).not.toHaveProperty('authoritativeEmptyConsecutiveRuns');
  });

  it('keeps the full durable zero-state contract across independent processes (#6772)', async () => {
    const prior = [crawled[0]];
    const discovery = {
      urls: [], seedMetaByUrl: {}, apiTotal: 0, droppedMalformedUrl: 0,
      droppedNonCh: 0, droppedDuplicateIdentity: 0, workplaceCount: 0, unknownCantonFallbacks: [],
      detailDiagnostics: [],
    };
    let summaryState: Record<string, unknown> | null = null;
    let slice = [...prior];
    const archive = vi.fn(async () => prior.length);
    const writeSlice = vi.fn(async (_key: string, jobs: object[]) => { slice = [...jobs] as typeof prior; });
    const writeSummary = vi.fn(async (summary: Record<string, unknown>) => { summaryState = summary; });
    const writeScratch = vi.fn(() => []);
    const assemble = vi.fn(async () => {});
    const options = {
      readSummary: () => summaryState,
      writeSummary, writeScratch, archive, writeSlice, assemble,
      writeVerified: vi.fn(async () => {}),
      durationMs: 123,
      generatedAt: '2026-08-31T00:00:00.000Z',
    };

    expect(await handleFustEmptyDiscovery(discovery, prior, snapshotJobSlugs(prior), options))
      .toEqual({ confirmed: false, total: 1, archived: 0 });
    expect(slice).toEqual(prior);
    expect(summaryState).toMatchObject({ authoritativeEmptyPending: true });

    expect(await handleFustEmptyDiscovery(discovery, prior, snapshotJobSlugs(prior), options))
      .toEqual({ confirmed: true, total: 0, archived: 1, noop: false });
    expect(slice).toEqual([]);
    expect(summaryState).toMatchObject({ authoritativeEmptyConfirmed: true });

    const writesAfterConfirmation = writeSummary.mock.calls.length;
    expect(await handleFustEmptyDiscovery(discovery, [], snapshotJobSlugs(prior), options))
      .toEqual({ confirmed: true, total: 0, archived: 0, noop: true });
    // The jobs slice, the archive and the dataset stay frozen; only the
    // summary keeps beating, still carrying the proof (#7706).
    expect(writeSummary).toHaveBeenCalledTimes(writesAfterConfirmation + 1);
    expect(slice).toEqual([]);
    expect(summaryState).toMatchObject({
      total: 0,
      authoritativeEmptyConfirmed: true,
      authoritativeEmptySnapshot: true,
    });
    expect(archive).toHaveBeenCalledTimes(1);

    await writeFustPublishPlan(buildFustPublishPlan(prior), options);
    expect(summaryState).not.toHaveProperty('authoritativeEmptyConsecutiveRuns');
    expect(summaryState).not.toHaveProperty('authoritativeEmptyPending');
    expect(summaryState).not.toHaveProperty('authoritativeEmptyConfirmed');
    expect(summaryState).not.toHaveProperty('authoritativeEmptySnapshot');

    expect(await handleFustEmptyDiscovery(discovery, prior, snapshotJobSlugs(prior), options))
      .toEqual({ confirmed: false, total: 1, archived: 0 });
    expect(summaryState).toMatchObject({ authoritativeEmptyPending: true });
  });

  it('readFustSummarySliceLive() parses the origin/main summary via git show', () => {
    const mockedExecFileSync = vi.mocked(execFileSync);
    mockedExecFileSync.mockImplementation(((_cmd: string, args: readonly string[]) => {
      if (args[0] === 'fetch') return '';
      if (args[0] === 'show') {
        return JSON.stringify({ total: 0, authoritativeEmptyConsecutiveRuns: 1, authoritativeEmptyPending: true });
      }
      throw new Error(`unexpected git invocation: ${args.join(' ')}`);
    }) as unknown as typeof execFileSync);
    try {
      expect(readFustSummarySliceLive()).toMatchObject({
        authoritativeEmptyConsecutiveRuns: 1,
        authoritativeEmptyPending: true,
      });
    } finally {
      mockedExecFileSync.mockReset();
    }
  });

  it('readFustSummarySliceLive() falls back to the local file when git fails (offline/sandboxed)', () => {
    const mockedExecFileSync = vi.mocked(execFileSync);
    mockedExecFileSync.mockImplementation(() => {
      throw new Error('fatal: not a git repository');
    });
    const readLocalSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    try {
      expect(readFustSummarySliceLive()).toBeNull();
      expect(readFustSummarySlice()).toBeNull();
    } finally {
      mockedExecFileSync.mockReset();
      readLocalSpy.mockRestore();
    }
  });

  it('resets a pending zero marker on the next successful non-empty publication', async () => {
    const plan = buildFustPublishPlan([crawled[0]]);
    let summaryState: Record<string, unknown> = {
      authoritativeEmptyConsecutiveRuns: 1,
      authoritativeEmptyPending: true,
    };
    await writeFustPublishPlan(plan, {
      writeVerified: async () => {},
      writeSummary: async (summary: Record<string, unknown>) => { summaryState = summary; },
      assemble: async () => {},
    });
    expect(summaryState).not.toHaveProperty('authoritativeEmptyConsecutiveRuns');
    expect(summaryState).not.toHaveProperty('authoritativeEmptyPending');
    expect(summaryState).not.toHaveProperty('authoritativeEmptyConfirmed');
    expect(summaryState).not.toHaveProperty('authoritativeEmptySnapshot');
  });

  it('degrades to "no prior confirmation" instead of crashing on an unreadable summary slice', () => {
    const summaryPath = path.resolve(import.meta.dirname, '..', 'data', 'jobs-crawler-summaries', 'by-crawler', 'fust.json');
    const originalExistsSync = fs.existsSync.bind(fs);
    const originalReadFileSync = fs.readFileSync.bind(fs);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exists = vi.spyOn(fs, 'existsSync').mockImplementation((p) => (p === summaryPath ? true : originalExistsSync(p)));
    const readFile = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, enc?: unknown) => {
      if (p === summaryPath) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return (originalReadFileSync as unknown as (p: fs.PathOrFileDescriptor, enc?: unknown) => unknown)(p, enc);
    }) as typeof fs.readFileSync);
    try {
      expect(readFustSummarySlice()).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));

      warn.mockClear();
      readFile.mockImplementation(((p: fs.PathOrFileDescriptor, enc?: unknown) => {
        if (p === summaryPath) return '{not valid json';
        return (originalReadFileSync as unknown as (p: fs.PathOrFileDescriptor, enc?: unknown) => unknown)(p, enc);
      }) as typeof fs.readFileSync);
      expect(readFustSummarySlice()).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));

      warn.mockClear();
      readFile.mockImplementation(((p: fs.PathOrFileDescriptor, enc?: unknown) => {
        if (p === summaryPath) return JSON.stringify(['not', 'an', 'object']);
        return (originalReadFileSync as unknown as (p: fs.PathOrFileDescriptor, enc?: unknown) => unknown)(p, enc);
      }) as typeof fs.readFileSync);
      expect(readFustSummarySlice()).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a JSON object'));
    } finally {
      readFile.mockRestore();
      exists.mockRestore();
      warn.mockRestore();
    }
  });

  it('routes an uncaught Fust invariant failure to exit code 1', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'update-fust-jobs.mjs'), 'utf8');
    expect(source).toMatch(/main\(\)\.catch\(\(err\) => exitCrawlerOnError\(err, 'Fust'\)\)/);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    expect(() => exitCrawlerOnError(new Error('workplace invariant failed'), 'Fust')).toThrow('exit:1');
    exit.mockRestore();
  });

  it('keeps the verified shrink guard on every non-empty publication', async () => {
    const plan = buildFustPublishPlan([crawled[0]]);
    const calls: {
      verified?: VerifiedObservation;
      summary?: Pick<SummaryObservation, 'total'>;
      assembled?: boolean;
    } = {};

    const result = await writeFustPublishPlan(plan, {
      archive: () => {
        throw new Error('archive is reserved for an authoritative empty snapshot');
      },
      writeSlice: () => {
        throw new Error('raw slice writes are reserved for an authoritative empty snapshot');
      },
      writeVerified: async (key: string, jobs: object[], options: VerifiedObservation['options']) => {
        calls.verified = { key, jobs, options };
      },
      writeSummary: (summary: SummaryObservation) => {
        calls.summary = summary;
      },
      assemble: async () => {
        calls.assembled = true;
      },
    });

    expect(calls.verified!.key).toBe('fust');
    expect(calls.verified!.jobs).toEqual(plan.sliceJobs);
    expect(calls.verified!.options.isTargetJob(crawled[0])).toBe(true);
    expect(calls.summary!.total).toBe(1);
    expect(calls.assembled).toBe(true);
    expect(result).toEqual({ total: 1, archived: 0 });
  });
});

describe('Fust paced discovery and detail transport', () => {
  it('paces both passes and stops queued requests on the first HTTP 429', async () => {
    vi.useFakeTimers();
    try {
      const starts: number[] = [];
      const raw = vi.fn(async () => {
        starts.push(Date.now());
        return new Response(null, { status: starts.length === 1 ? 200 : 429 });
      });
      const fetch = createFustPacedFetch(raw);
      const first = await fetch('https://jobs.fust.ch/first/');
      expect(first.status).toBe(200);
      const refreshes = Promise.allSettled([
        fetch('https://jobs.fust.ch/second/'),
        fetch('https://jobs.fust.ch/third/'),
      ]);
      await vi.advanceTimersByTimeAsync(1100);
      const results = await refreshes;
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1000);
      expect(raw).toHaveBeenCalledTimes(2);
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(result).toMatchObject({ status: 'rejected', reason: { code: 'FUST_HOST_RATE_LIMITED' } });
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
