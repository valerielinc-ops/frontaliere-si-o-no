import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  politeFetch: vi.fn(),
  runSpecInProduction: vi.fn(),
  readExistingCrawlerJobs: vi.fn(),
  writeJobsCrawlerSliceVerified: vi.fn(),
  registerCrawlerSummaryGuard: vi.fn(),
}));

vi.mock('../scripts/lib/prospector/polite-fetch.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/prospector/polite-fetch.mjs')>();
  return { ...actual, politeFetch: mocks.politeFetch };
});

vi.mock('../scripts/lib/prospector/spec-crawler.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/prospector/spec-crawler.mjs')>();
  return { ...actual, runSpecInProduction: mocks.runSpecInProduction };
});

vi.mock('../scripts/assemble-jobs-dataset.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/assemble-jobs-dataset.mjs')>();
  return {
    ...actual,
    readExistingCrawlerJobs: mocks.readExistingCrawlerJobs,
    registerCrawlerSummaryGuard: mocks.registerCrawlerSummaryGuard,
    writeSummaryCrawlerSlice: vi.fn(),
    writeJobsCrawlerSliceVerified: mocks.writeJobsCrawlerSliceVerified,
  };
});

import {
  discoverFixitChSitemapSnapshot,
  fetchAllFixitChJobs,
  isFixitChJob,
} from '../scripts/lib/fixit-ch-job-parser.mjs';
import { runStandardCrawlerPipeline } from '../scripts/lib/crawler-template.mjs';

const ORIGIN = 'https://www.fixit.ch';
const ROOTS: Record<string, string> = {
  de: `${ORIGIN}/sitemap.xml`,
  fr: `${ORIGIN}/fr/sitemap.xml`,
  en: `${ORIGIN}/en/sitemap.xml`,
  it: `${ORIGIN}/it/sitemap.xml`,
};
const ROBOTS = [
  'User-agent: *',
  'Disallow: /*?',
  'Allow: /sitemap.xml?',
  ...Object.values(ROOTS).map((url) => `Sitemap: ${url}`),
].join('\n');

type CensusOptions = {
  deJobs?: string[];
  dePageUrls?: string[];
  frJobs?: string[];
  enPageUrls?: string[];
  itPageUrls?: string[];
  extraIndexChildren?: Record<string, string[]>;
  omitPages?: string[];
  emptyIndex?: string[];
  newRootRoute?: boolean;
};

function xmlLocs(rootName: 'urlset', urls: string[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${rootName}>${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</${rootName}>`;
}

function sitemapIndex(locale: string, partitionNames: string[]) {
  const root = ROOTS[locale];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex>${partitionNames.map((partition, index) => {
    const chash = `${(index + 1).toString(16).padStart(32, '0')}`;
    return `<sitemap><loc>${root}?sitemap=${partition}&amp;cHash=${chash}</loc></sitemap>`;
  }).join('')}</sitemapindex>`;
}

function makeCensus(options: CensusOptions = {}) {
  const responses = new Map<string, { ok: boolean, status: number, body: string, headers?: Record<string, string | null> }>();
  const expectedUrls = {
    de: options.deJobs || [
      `${ORIGIN}/karriere/jobs/position/lager-fachperson`,
      `${ORIGIN}/karriere/jobs/position/produktion-mitarbeiter`,
    ],
    fr: options.frJobs || [
      `${ORIGIN}/fr/carriere/postes-vacants/position/electricien`,
      `${ORIGIN}/fr/carriere/postes-vacants/position/conseil-commercial`,
    ],
  };
  responses.set(`${ORIGIN}/robots.txt`, { ok: true, status: 200, body: ROBOTS });

  for (const locale of ['de', 'fr', 'en', 'it']) {
    const partitions = ['pages', 'products', 'objectReferences', 'news'];
    if (locale === 'de' || locale === 'fr') partitions.splice(1, 0, 'fixitjobs');
    partitions.push(...(options.extraIndexChildren?.[locale] || []));
    const indexBody = options.emptyIndex?.includes(locale)
      ? '<sitemapindex></sitemapindex>'
      : sitemapIndex(locale, partitions);
    const indexUrl = options.newRootRoute && locale === 'de'
      ? `${ORIGIN}/de/sitemap.xml`
      : ROOTS[locale];
    responses.set(indexUrl, { ok: true, status: 200, body: indexBody });
    if (options.newRootRoute && locale === 'de') {
      responses.set(ROOTS.de, { ok: true, status: 200, body: indexBody });
    }
    for (const partition of partitions) {
      const chash = `${(partitions.indexOf(partition) + 1).toString(16).padStart(32, '0')}`;
      const childUrl = `${ROOTS[locale]}?sitemap=${partition}&cHash=${chash}`;
      if (partition === 'pages') {
        if (options.omitPages?.includes(locale)) continue;
        const pageUrls = locale === 'de'
          ? options.dePageUrls || [`${ORIGIN}/`]
          : locale === 'en'
            ? options.enPageUrls || [`${ORIGIN}/en/`]
            : locale === 'it'
              ? options.itPageUrls || [`${ORIGIN}/it/`]
              : [`${ORIGIN}/fr/`];
        responses.set(childUrl, { ok: true, status: 200, body: xmlLocs('urlset', pageUrls) });
      } else if (partition === 'fixitjobs') {
        const urls = expectedUrls[locale as 'de' | 'fr'];
        responses.set(childUrl, { ok: true, status: 200, body: xmlLocs('urlset', urls) });
      } else {
        responses.set(childUrl, { ok: true, status: 200, body: xmlLocs('urlset', [`${ORIGIN}/${locale}/fixture`]) });
      }
    }
  }
  return { responses, expectedUrls };
}

function runtimeRow(url: string) {
  return {
    url,
    title: `Fixit vacancy ${url.split('/').at(-1)}`,
    description: 'Diese Stelle umfasst source-backed responsibilities, qualifications and application information.',
    location: 'Chur, GR',
    addressLocality: 'Chur',
    addressRegion: 'GR',
    addressCountry: 'CH',
    country: 'CH',
    postalCode: '7212',
    streetAddress: 'Via fonte',
  };
}

function installCensus(options: CensusOptions = {}) {
  const fixture = makeCensus(options);
  mocks.politeFetch.mockImplementation(async (url: string) => (
    fixture.responses.get(url) || { ok: false, status: 404, body: '' }
  ));
  mocks.runSpecInProduction.mockImplementation(async (spec: { seedUrls: string[] }) => (
    spec.seedUrls.map(runtimeRow)
  ));
  return fixture;
}

function runtimeReceipt() {
  return {
    specKey: 'fixit-ch',
    seedUrls: [`${ORIGIN}/karriere/jobs/position/lager-fachperson`],
    phase: 'listing',
    pages: 1,
    httpStatuses: [{ status: 503, url: `${ORIGIN}/sitemap.xml` }],
    listingTerminalStatus: 503,
    listingCompletion: null,
    proxiedBy: [],
    fetchOutcome: 'http_error',
    fetchDetail: 'listing request returned 503',
    privateSourceBody: 'must be removed by summary normalization',
  };
}

function runFixitPipeline() {
  return runStandardCrawlerPipeline({
    companyKey: 'fixit-ch',
    companyLabel: 'Fixit AG',
    fetchJobs: fetchAllFixitChJobs,
    isCompanyJob: isFixitChJob,
    isTrustedDomain: () => true,
  });
}

function expectListingFailure(
  operation: Promise<unknown>,
  failureStage: string,
  failureKind: string,
  failureStatus?: number,
) {
  return expect(operation).rejects.toMatchObject({
    specListingFailure: true,
    failureStage,
    failureKind,
    ...(failureStatus !== undefined ? { failureStatus } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  installCensus();
  mocks.readExistingCrawlerJobs.mockReturnValue([{
    id: 'stored-fixit-job',
    slug: 'stored-fixit-job',
    url: `${ORIGIN}/karriere/jobs/position/stored-fixit-job`,
    company: 'Fixit AG',
    companyKey: 'fixit-ch',
    sourceLang: 'de',
    description: 'Stored source body for the Fixit slice.',
  }]);
});

afterEach(() => vi.clearAllMocks());

describe('Fixit source-owned sitemap census', () => {
  it('discovers exact DE/FR job URLs and accepts valid EN/IT partitions with no fixitjobs child', async () => {
    const fixture = installCensus();
    const snapshot = await discoverFixitChSitemapSnapshot();

    expect(snapshot.urls).toEqual([...fixture.expectedUrls.de, ...fixture.expectedUrls.fr]);
    expect(snapshot.localeCounts).toEqual({ de: 2, fr: 2, en: 0, it: 0 });
    expect(mocks.politeFetch.mock.calls.some(([url]) => String(url).includes('cHash=00000000000000000000000000000002')))
      .toBe(true);
  });

  it.each(['products only', 'no jobs partition'])('requires the official German empty widget when the index has %s', async (format) => {
    const fixture = installCensus();
    const body = format === 'products only'
      ? xmlLocs('urlset', [`${ORIGIN}/produkt/mauermoertel`])
      : sitemapIndex('de', ['pages', 'products', 'objectReferences', 'news']);
    fixture.responses.set(ROOTS.de, { ok: true, status: 200, body });
    fixture.responses.set(`${ORIGIN}/karriere`, {
      ok: true, status: 200,
      body: '<div id="fixitjobs"><span>Im Moment gibt es keine Stellenausschreibungen.</span></div>',
    });

    await expect(discoverFixitChSitemapSnapshot()).resolves.toEqual({
      urls: fixture.expectedUrls.fr,
      localeCounts: { de: 0, fr: 2, en: 0, it: 0 },
    });

    fixture.responses.set(`${ORIGIN}/karriere`, {
      ok: true, status: 200,
      body: '<div id="fixitjobs"><a href="/karriere/jobs/position/werk">Werk</a></div><!-- <div id="fixitjobs"><span>Im Moment gibt es keine Stellenausschreibungen.</span></div> -->',
    });
    await expectListingFailure(
      discoverFixitChSitemapSnapshot(),
      'locale_index',
      format === 'products only' ? 'unexpected_xml_root' : 'missing_partition',
    );
  });

  it('deduplicates document pages in EN and IT without dropping unique DE and FR job URLs', async () => {
    const deJob = `${ORIGIN}/karriere/jobs/position/lagermitarbeiter`;
    const frJobs = [
      `${ORIGIN}/fr/carriere/postes-vacants/position/electricien`,
      `${ORIGIN}/fr/carriere/postes-vacants/position/conseil-commercial`,
      `${ORIGIN}/fr/carriere/postes-vacants/position/chef-de-projet`,
    ];
    const enPage = `${ORIGIN}/en/company/about`;
    const itPage = `${ORIGIN}/it/azienda/contatti`;
    const fixture = installCensus({
      deJobs: [deJob],
      frJobs,
      enPageUrls: [enPage, enPage],
      itPageUrls: [itPage, itPage],
    });

    const snapshot = await discoverFixitChSitemapSnapshot();

    expect(snapshot.urls).toEqual([deJob, ...frJobs]);
    expect(snapshot.localeCounts).toEqual({ de: 1, fr: 3, en: 0, it: 0 });
    expect(fixture.responses.get(`${ROOTS.en}?sitemap=pages&cHash=${'0'.repeat(31)}1`)?.body)
      .toBe(xmlLocs('urlset', [enPage, enPage]));
    expect(fixture.responses.get(`${ROOTS.it}?sitemap=pages&cHash=${'0'.repeat(31)}1`)?.body)
      .toBe(xmlLocs('urlset', [itPage, itPage]));
  });

  it('still rejects duplicate job URLs in the Fixit jobs partition', async () => {
    const duplicateJob = `${ORIGIN}/karriere/jobs/position/lagermitarbeiter`;
    installCensus({ deJobs: [duplicateJob, duplicateJob] });

    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'jobs_partition', 'duplicate_entry');
  });

  it('rejects an empty locale index before treating the missing jobs partition as an empty census', async () => {
    installCensus({ emptyIndex: ['en'] });

    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index', 'empty_partition');
  });

  it('rejects duplicate and unknown index children', async () => {
    installCensus({ extraIndexChildren: { de: ['pages'] } });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index', 'duplicate_partition');

    installCensus({ extraIndexChildren: { de: ['careers'] } });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index', 'unknown_partition');
  });

  it('classifies an invalid crawler spec without source-provided text', async () => {
    await expectListingFailure(
      discoverFixitChSitemapSnapshot({ spec: { seedUrls: [`${ORIGIN}/sitemap.xml`] } }),
      'crawler_spec',
      'invalid_spec',
    );
  });

  it('records robots fetch failures as a stage and kind without requiring an HTTP status', async () => {
    mocks.politeFetch.mockResolvedValueOnce({ ok: false, body: '' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_fetch', 'no_response');

    mocks.politeFetch.mockResolvedValueOnce({ ok: false, status: 0, body: '' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_fetch', 'no_response');

    mocks.politeFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      body: '',
      blockedByRobots: true,
    });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_fetch', 'policy_blocked', 403);
  });

  it('classifies blank and malformed sitemap responses at their source stage', async () => {
    mocks.politeFetch.mockResolvedValueOnce({ ok: true, status: 200, body: '  ' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_fetch', 'empty_response', 200);

    const fixture = installCensus();
    fixture.responses.set(ROOTS.de, { ok: true, status: 200, body: '<sitemapindex>' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index', 'malformed_xml');
  });

  it('rejects a new, unreviewed locale root route declared by robots.txt', async () => {
    const fixture = makeCensus();
    const robotsWithNewRoute = ROBOTS.replace(`${ORIGIN}/sitemap.xml`, `${ORIGIN}/de/sitemap.xml`);
    fixture.responses.set(`${ORIGIN}/robots.txt`, { ok: true, status: 200, body: robotsWithNewRoute });
    mocks.politeFetch.mockImplementation(async (url: string) => (
      fixture.responses.get(url) || { ok: false, status: 404, body: '' }
    ));

    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_inventory', 'unknown_locale');
  });

  it('rejects an unsupported locale prefix in the German pages partition', async () => {
    installCensus({ dePageUrls: [`${ORIGIN}/es/stellen`] });

    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'pages_partition', 'out_of_route');
  });

  it('reports page and job partition fetch failures separately from content checks', async () => {
    const pages = installCensus();
    const pagesChild = ROOTS.de + '?sitemap=pages&cHash=' + '0'.repeat(31) + '1';
    pages.responses.set(pagesChild, { ok: false, status: 502, body: '' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'pages_partition_fetch', 'http_error', 502);

    const jobs = installCensus();
    const jobsChild = ROOTS.de + '?sitemap=fixitjobs&cHash=' + '0'.repeat(31) + '2';
    jobs.responses.set(jobsChild, { ok: false, status: 503, body: '' });
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'jobs_partition_fetch', 'http_error', 503);
  });

  it('rejects sitemap challenges, HTTP errors, and truncated XML responses', async () => {
    const challenge = makeCensus();
    challenge.responses.set(ROOTS.de, { ok: true, status: 200, body: '<html>verification</html>' });
    mocks.politeFetch.mockImplementation(async (url: string) => (
      challenge.responses.get(url) || { ok: false, status: 404, body: '' }
    ));
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index', 'unexpected_xml_root');

    const truncatedRobots = makeCensus();
    truncatedRobots.responses.set(`${ORIGIN}/robots.txt`, {
      ok: true,
      status: 200,
      body: ROBOTS,
      headers: { 'content-length': '200', 'content-encoding': null },
    });
    mocks.politeFetch.mockImplementation(async (url: string) => (
      truncatedRobots.responses.get(url) || { ok: false, status: 404, body: '' }
    ));
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'robots_fetch', 'truncated_response', 200);

    const failed = makeCensus();
    failed.responses.set(ROOTS.fr, { ok: false, status: 503, body: '' });
    mocks.politeFetch.mockImplementation(async (url: string) => (
      failed.responses.get(url) || { ok: false, status: 404, body: '' }
    ));
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index_fetch', 'http_error', 503);

    const truncated = makeCensus();
    truncated.responses.set(ROOTS.de, {
      ok: true,
      status: 200,
      body: '<sitemapindex></sitemapindex>',
      headers: { 'content-length': '200', 'content-encoding': null },
    });
    mocks.politeFetch.mockImplementation(async (url: string) => (
      truncated.responses.get(url) || { ok: false, status: 404, body: '' }
    ));
    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'locale_index_fetch', 'truncated_response', 200);
  });

  it('rejects a sitemap URL outside the reviewed detail routes', async () => {
    installCensus({ deJobs: [`${ORIGIN}/karriere/jobs/v2/position/new-route`] });

    await expectListingFailure(discoverFixitChSitemapSnapshot(), 'jobs_partition', 'out_of_route');
  });

  it('requires runtime and parser output to match all four source URLs exactly', async () => {
    const fixture = installCensus();
    const jobs = await fetchAllFixitChJobs();
    expect(jobs).toHaveLength(4);
    expect(jobs.map((job) => job.url)).toEqual([...fixture.expectedUrls.de, ...fixture.expectedUrls.fr]);
    expect(mocks.runSpecInProduction).toHaveBeenCalledWith(expect.objectContaining({
      seedUrls: [...fixture.expectedUrls.de, ...fixture.expectedUrls.fr],
    }));
  });

  it('rejects a 4-to-3 runtime census and leaves the stored slice unwritten', async () => {
    const fixture = installCensus();
    mocks.runSpecInProduction.mockImplementationOnce(async (spec: { seedUrls: string[] }) => (
      spec.seedUrls.slice(0, 3).map(runtimeRow)
    ));
    await expect(fetchAllFixitChJobs()).rejects.toMatchObject({
      specListingFailure: true,
      specDiscoveredCount: 4,
      failureStage: 'runtime_census',
      failureKind: 'census_mismatch',
    });

    installCensus();
    mocks.runSpecInProduction.mockImplementationOnce(async (spec: { seedUrls: string[] }) => (
      spec.seedUrls.map((url, index) => index === 3
        ? { ...runtimeRow(url), location: '', addressLocality: '', addressRegion: '', addressCountry: '', country: '' }
        : runtimeRow(url))
    ));
    await runStandardCrawlerPipeline({
      companyKey: 'fixit-ch',
      companyLabel: 'Fixit AG',
      fetchJobs: fetchAllFixitChJobs,
      isCompanyJob: isFixitChJob,
      isTrustedDomain: () => true,
    });
    expect(mocks.readExistingCrawlerJobs).toHaveBeenCalled();
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).toMatchObject({
      failureStage: 'parser_output',
      failureKind: 'census_mismatch',
    });
  });

  it('keeps the bounded receipt when an otherwise unknown runtime error is wrapped as a census failure', async () => {
    installCensus();
    mocks.runSpecInProduction.mockRejectedValueOnce(Object.assign(new Error('runtime parser failed'), {
      specFetchReceipt: runtimeReceipt(),
    }));

    await runFixitPipeline();

    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).toMatchObject({
      abortKind: 'source-extraction-failed',
      lastFetchOutcome: 'source_extraction_failed',
      failureStage: 'runtime_census',
      failureKind: 'runtime_error',
      fetchReceipt: {
        specKey: 'fixit-ch',
        listingTerminalStatus: 503,
        httpStatuses: [{ status: 503, url: `${ORIGIN}/sitemap.xml` }],
      },
    });
    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2].fetchReceipt)
      .not.toHaveProperty('privateSourceBody');
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
  });

  it('lets typed listing failures reach the shared summary classifier with status and receipt intact', async () => {
    installCensus();
    mocks.runSpecInProduction.mockRejectedValueOnce(Object.assign(new Error('listing response failed'), {
      specListingFailure: true,
      specDiscoveredCount: 4,
      failureStage: 'jobs_partition_fetch',
      failureKind: 'http_error',
      failureStatus: 503,
      status: 503,
      retryable: true,
      specFetchReceipt: runtimeReceipt(),
    }));

    await runFixitPipeline();

    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).toMatchObject({
      abortKind: 'source-extraction-failed',
      lastFetchOutcome: 'source_extraction_failed',
      discovered: 4,
      failureStage: 'jobs_partition_fetch',
      failureKind: 'http_error',
      failureStatus: 503,
      fetchReceipt: {
        listingTerminalStatus: 503,
        httpStatuses: [{ status: 503, url: `${ORIGIN}/sitemap.xml` }],
      },
    });
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
  });

  it('keeps a runtime detail-drop receipt and typed HTTP evidence together', async () => {
    installCensus();
    mocks.runSpecInProduction.mockRejectedValueOnce(Object.assign(new Error('detail snapshot incomplete'), {
      status: 503,
      retryable: false,
      specDiscoveredCount: 4,
      specDetailDrop: { candidates: 4, gone: 2, rejected: 1 },
      specFetchReceipt: runtimeReceipt(),
    }));

    await runFixitPipeline();

    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).toMatchObject({
      abortKind: 'source-extraction-failed',
      lastFetchOutcome: 'source_extraction_failed',
      discovered: 4,
      detailDrop: { candidates: 4, gone: 2, rejected: 1, dropped: 3 },
      fetchReceipt: {
        listingTerminalStatus: 503,
        httpStatuses: [{ status: 503, url: `${ORIGIN}/sitemap.xml` }],
      },
    });
    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).not.toHaveProperty('failureStage');
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'connection failure',
      error: Object.assign(new TypeError('fetch failed'), { specFetchReceipt: runtimeReceipt() }),
      expected: { lastFetchOutcome: 'connection_error', abortKind: 'connection-level-fetch' },
    },
    {
      label: 'exhausted retry',
      error: Object.assign(new Error('HTTP 503 retry budget exhausted'), {
        status: 503,
        retryable: true,
        retryBudgetExhausted: true,
        specFetchReceipt: runtimeReceipt(),
      }),
      expected: { lastFetchOutcome: 'exhausted_retry', abortKind: 'retryable-http-response' },
    },
    {
      label: 'anti-bot exhaustion',
      error: Object.assign(new Error('anti-bot fence exhausted'), {
        status: 403,
        retryable: false,
        antiBotExhausted: true,
        specFetchReceipt: runtimeReceipt(),
      }),
      expected: { lastFetchOutcome: 'connection_error', abortKind: 'connection-level-fetch' },
    },
  ])('preserves $label semantics from the runtime spec', async ({ error, expected }) => {
    installCensus();
    mocks.runSpecInProduction.mockRejectedValueOnce(error);

    await runFixitPipeline();

    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2]).toMatchObject({
      ...expected,
      fetchReceipt: { listingTerminalStatus: 503 },
    });
    expect(mocks.registerCrawlerSummaryGuard.mock.calls.at(-1)?.[2])
      .not.toHaveProperty('failureStage');
  });
});
