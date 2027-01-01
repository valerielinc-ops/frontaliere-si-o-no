import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';
import { errorWithSpecFetchReceipt, rowsWithFetchReceipt } from './helpers/crawler-fetch-receipt';

const SEED_URL = 'https://eqe.example/unternehmen-2/karriere';
const EMPTY_MARKER = "We don't have any open positions at the moment";
const EMPTY_HTML = `<html><body><h1>Current Vacancies</h1><p>${EMPTY_MARKER.replace("'", '&#x27;')}</p></body></html>`;
const RICH_DETAIL_DESCRIPTION = 'The successful candidate will design reliable systems, collaborate with the engineering team, document procedures, solve operational issues, and support continuous improvement across the organisation. '.repeat(3);
const NEXT_DATA_EMPTY_HTML = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: {
    pageProps: {
      messages: { 'companyShow.noJobsSubTitle': EMPTY_MARKER },
      pageData: {
        company: { domain: 'eqe' },
        jobs: { items: [], pagination: { total: 0, pageCount: 0 } },
      },
    },
  },
})}</script>`;

function response(url: string, body: string) {
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: () => null },
    body: { cancel: () => {} },
    text: async () => body,
    clone: () => response(url, body),
  } as any;
}

function runtime(body = EMPTY_HTML) {
  return {
    fetchImpl: async (input: string | URL | Request) => response(String(input), body),
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    hostDelayMs: 0,
    retries: 0,
    disableWafProxy: true,
  };
}

function spec(authoritativeEmptyText = EMPTY_MARKER) {
  return {
    companyKey: 'eqe-ch-fixture',
    companyName: 'eqe AG fixture',
    companyHost: 'eqe.example',
    mode: 'template',
    seedUrls: [SEED_URL],
    detailTemplate: '/unternehmen-2/offene-stellen/*',
    detailEnrichment: false,
    authoritativeEmptyText,
  } as any;
}

function nextDataSpec() {
  return {
    ...spec(),
    authoritativeEmptyData: {
      scriptId: '__NEXT_DATA__',
      companyPath: 'props.pageProps.pageData.company.domain',
      companyValue: 'eqe',
      itemsPath: 'props.pageProps.pageData.jobs.items',
      totalPath: 'props.pageProps.pageData.jobs.pagination.total',
      pageCountPath: 'props.pageProps.pageData.jobs.pagination.pageCount',
      markerPath: 'props.pageProps.messages',
    },
  } as any;
}

describe('prospector source-backed empty listing contract', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  it('recognizes the current Sintio JOIN tenant payload', async () => {
    const sintioSpec = JSON.parse(readFileSync(
      new URL('../data/prospector/crawlers/sintio-ch.json', import.meta.url),
      'utf8',
    ));
    const html = `<script type="application/json" id="island-page-data">${JSON.stringify({
      pageData: {
        company: { domain: 'sintio' },
        jobs: { items: [], pagination: { total: 0, pageCount: 0 } },
      },
      intl: { messages: { 'companyShow.noJobsSubTitle': EMPTY_MARKER } },
    })}</script>`;

    const rows = await runSpecInProduction(sintioSpec, runtime(html));
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(true);
    expect(rowsWithFetchReceipt(rows).fetchReceipt).toMatchObject({
      listingTerminalStatus: 200,
      fetchOutcome: 'ok',
    });
  });

  it('recognizes the explicit AZ systems careers notice without accepting a generic empty page', async () => {
    const azSpec = JSON.parse(readFileSync(
      new URL('../data/prospector/crawlers/az-systems-ch.json', import.meta.url),
      'utf8',
    ));
    const explicitEmpty = await runSpecInProduction(azSpec, runtime(
      '<main><h1>Offene Stellen</h1><p>Aktuell sind alle Stellen besetzt.</p></main>',
    ));
    const genericEmpty = await runSpecInProduction(azSpec, runtime('<main><h1>Offene Stellen</h1></main>'));
    expect(isAuthoritativeEmptySnapshot(explicitEmpty)).toBe(true);
    expect(explicitEmpty).toHaveProperty('discoveredCount', 0);
    expect(isAuthoritativeEmptySnapshot(genericEmpty)).toBe(false);
  });

  it('stamps a zero only when the configured source marker is present', async () => {
    const rows = await runSpecInProduction(spec(), runtime());

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(true);
    expect(rows).toHaveProperty('fetchOutcome', 'ok');
    expect(rows).toHaveProperty('discoveredCount', 0);
    expect(rows).toHaveProperty('authoritativeEmptyEvidence', expect.stringContaining(EMPTY_MARKER));
    expect(rowsWithFetchReceipt(rows).fetchReceipt).toMatchObject({
      specKey: 'eqe-ch-fixture',
      seedUrls: [SEED_URL],
      phase: 'listing',
      pages: 1,
      listingTerminalStatus: 200,
      httpStatuses: [{ status: 200, url: SEED_URL }],
      fetchOutcome: 'ok',
    });
  });

  it('records a terminal listing 429 separately from per-vacancy statuses', async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      return new Response('', { status: 429 });
    };
    let caughtError: unknown;
    try {
      await runSpecInProduction(spec('A different reviewed source sentence.'), {
        ...runtime(),
        fetchImpl,
      });
    } catch (caught) {
      caughtError = caught;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect(errorWithSpecFetchReceipt(caughtError).specFetchReceipt).toMatchObject({
      phase: 'listing',
      listingCompletion: null,
      listingTerminalStatus: 429,
      httpStatuses: expect.arrayContaining([expect.objectContaining({ status: 429 })]),
    });
  });

  it('stamps a zero after stale detail anchors are all observed and rejected', async () => {
    const detailUrls = [1, 2].map((index) => (
      `https://eqe.example/unternehmen-2/offene-stellen/${index}`
    ));
    const listing = `<html><body><p>${EMPTY_MARKER}</p>${detailUrls
      .map((url, index) => `<a href="${url}">Role ${index + 1}</a>`)
      .join('')}</body></html>`;
    const genericDetail = '<html><head><title>Current Vacancies</title></head><body>'
      + '<h1>Current Vacancies</h1><p>We look forward to receiving your application!</p></body></html>';
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (url === SEED_URL) return new Response(listing);
      if (detailUrls.includes(url)) return new Response(genericDetail);
      throw new Error(`unexpected fixture URL ${url}`);
    };

    const rows = await runSpecInProduction({
      ...spec(),
      detailEnrichment: true,
    } as any, {
      ...runtime(),
      fetchImpl,
      returnObservation: true,
    });

    expect(rows.vacancies).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows.vacancies)).toBe(true);
    expect(rows.vacancies).toHaveProperty('fetchOutcome', 'ok');
    expect(rows.vacancies).toMatchObject({
      detailDrop: { candidates: 2, dropped: 2 },
      authoritativeEmptyEvidence: expect.stringContaining('all 2 detail candidate(s) were fetched and rejected'),
    });
    expect(rows.observation).toMatchObject({
      complete: true,
      promotionObservationComplete: true,
      listingCount: 2,
      publishableCount: 0,
    });
    expect(rows.vacancies.fetchReceipt).toMatchObject({
      phase: 'detail',
      pages: 3,
      httpStatuses: expect.arrayContaining([
        { status: 200, url: SEED_URL },
        ...detailUrls.map((url) => ({ status: 200, url })),
      ]),
    });
  });

  it('does not treat the marker as empty when one detail candidate is publishable', async () => {
    const detailUrls = [1, 2].map((index) => (
      `https://eqe.example/unternehmen-2/offene-stellen/${index}`
    ));
    const listing = `<html><body><p>${EMPTY_MARKER}</p>${detailUrls
      .map((url, index) => `<a href="${url}">Role ${index + 1}</a>`)
      .join('')}</body></html>`;
    const validDetail = `<html><body><h1>Role 1</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Role 1',
      description: RICH_DETAIL_DESCRIPTION,
      jobLocation: { address: { addressLocality: 'Olten', addressRegion: 'SO', addressCountry: 'CH' } },
    })}</script><main><p>${RICH_DETAIL_DESCRIPTION}</p></main></body></html>`;
    const genericDetail = '<html><head><title>Current Vacancies</title></head><body>'
      + '<h1>Current Vacancies</h1><p>We look forward to receiving your application!</p></body></html>';
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (url === SEED_URL) return new Response(listing);
      if (url === detailUrls[0]) return new Response(validDetail);
      if (url === detailUrls[1]) return new Response(genericDetail);
      throw new Error(`unexpected fixture URL ${url}`);
    };

    const rows = await runSpecInProduction({
      ...spec(),
      detailEnrichment: true,
    } as any, {
      ...runtime(),
      fetchImpl,
      returnObservation: true,
    });

    expect(rows.vacancies).toHaveLength(1);
    expect(isAuthoritativeEmptySnapshot(rows.vacancies)).toBe(false);
    expect(rows.vacancies[0]).toMatchObject({ title: 'Role 1', location: 'Olten, SO', canton: 'SO' });
    expect(rows.observation).toMatchObject({ complete: true, listingCount: 2, publishableCount: 1 });
  });

  it('keeps the marker fail-closed when detail responses fail', async () => {
    const detailUrls = [1, 2].map((index) => (
      `https://eqe.example/unternehmen-2/offene-stellen/${index}`
    ));
    const listing = `<html><body><p>${EMPTY_MARKER}</p>${detailUrls
      .map((url, index) => `<a href="${url}">Role ${index + 1}</a>`)
      .join('')}</body></html>`;
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (url === SEED_URL) return new Response(listing);
      if (detailUrls.includes(url)) return new Response('temporarily unavailable', { status: 503 });
      throw new Error(`unexpected fixture URL ${url}`);
    };

    const rows = await runSpecInProduction({
      ...spec(),
      detailEnrichment: true,
    } as any, {
      ...runtime(),
      fetchImpl,
      returnObservation: true,
    });

    expect(rows.vacancies).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows.vacancies)).toBe(false);
    expect(rows.vacancies).toMatchObject({
      fetchOutcome: 'ok',
      detailDrop: { candidates: 2, gone: 2, dropped: 2 },
    });
    expect(rows.observation.complete).toBe(false);
  });

  it('keeps an unmarked zero fail-closed', async () => {
    const rows = await runSpecInProduction(spec('A different reviewed source sentence.'), runtime());

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(false);
    expect(rows).not.toHaveProperty('authoritativeEmptyState');
    expect((rows as any).fetchReceipt).toMatchObject({
      specKey: 'eqe-ch-fixture',
      phase: 'listing',
      fetchOutcome: null,
      fetchDetail: null,
    });
  });

  it('ignores non-string marker configuration instead of coercing it into evidence', async () => {
    const rows = await runSpecInProduction({
      ...spec(),
      authoritativeEmptyText: true,
    } as any, runtime('<html><body><p>true</p></body></html>'));

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(false);
    expect(rows).not.toHaveProperty('authoritativeEmptyState');
  });

  it('stamps a zero when the reviewed empty state lives in structured source data', async () => {
    const rows = await runSpecInProduction(nextDataSpec(), runtime(NEXT_DATA_EMPTY_HTML));

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(true);
    expect(rows).toHaveProperty('fetchOutcome', 'ok');
    expect(rows).toHaveProperty('authoritativeEmptyEvidence', expect.stringContaining(EMPTY_MARKER));
  });

  it('does not turn a populated structured listing into an empty snapshot', async () => {
    const structuredHtml = NEXT_DATA_EMPTY_HTML.replace(
      '"items":[],"pagination":{"total":0,"pageCount":0}',
      '"items":[{"id":1}],"pagination":{"total":1,"pageCount":1}',
    );
    const html = `<html><body><p>${EMPTY_MARKER}</p>${structuredHtml}</body></html>`;
    const rows = await runSpecInProduction(nextDataSpec(), runtime(html));

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(false);
    expect(rows).not.toHaveProperty('authoritativeEmptyState');
  });

  it('does not accept structured empty data from another tenant', async () => {
    const structuredHtml = NEXT_DATA_EMPTY_HTML.replace(
      '"domain":"eqe"',
      '"domain":"other-company"',
    );
    const html = `<html><body><p>${EMPTY_MARKER}</p>${structuredHtml}</body></html>`;
    const rows = await runSpecInProduction(nextDataSpec(), runtime(html));

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(false);
    expect(rows).not.toHaveProperty('authoritativeEmptyState');
  });

  it('rejects a structured contract with a non-string tenant value', async () => {
    const rows = await runSpecInProduction({
      ...nextDataSpec(),
      authoritativeEmptyData: {
        ...nextDataSpec().authoritativeEmptyData,
        companyValue: true,
      },
    } as any, runtime(NEXT_DATA_EMPTY_HTML));

    expect(rows).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(rows)).toBe(false);
    expect(rows).not.toHaveProperty('authoritativeEmptyState');
  });

  it('keeps the detail phase and observed HTTP status when detail fetches fail', async () => {
    const detailUrls = Array.from({ length: 20 }, (_, index) => (
      `https://eqe.example/unternehmen-2/offene-stellen/${index + 1}`
    ));
    const listing = detailUrls
      .map((url, index) => `<a href="${url}">Role ${index + 1}</a>`)
      .join('');
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (url === SEED_URL) return new Response(listing);
      if (detailUrls.includes(url)) return new Response('temporarily unavailable', { status: 503 });
      throw new Error(`unexpected fixture URL ${url}`);
    };
    let error: any;
    try {
      await runSpecInProduction({
        ...spec(),
        detailEnrichment: true,
        authoritativeEmptyText: undefined,
      } as any, {
        fetchImpl,
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        sleepImpl: async () => {},
        hostDelayMs: 0,
        retries: 0,
        disableWafProxy: true,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error.specFetchReceipt).toMatchObject({
      specKey: 'eqe-ch-fixture',
      phase: 'detail',
      listingTerminalStatus: 200,
      httpStatuses: expect.arrayContaining([expect.objectContaining({ status: 503 })]),
      fetchOutcome: null,
    });
    expect(error.specFetchReceipt.pages).toBeGreaterThanOrEqual(21);
  });
});


describe('seed di un singolo annuncio', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  const single = (host: string, seedIsVacancy?: boolean) => ({
    ...spec(''),
    companyHost: host,
    seedUrls: [`https://${host}/job/123/`],
    ...(seedIsVacancy ? { seedIsVacancy } : {}),
  });

  it.each([
    ['apply.refline.ch', 'Das Inserat ist nicht mehr publiziert'],
    ['link.ostendis.com', 'diese Publikation nicht vorhanden oder wurde vom Auftraggeber zurückgezogen'],
  ])('riconosce il ritiro su %s solo per un seed esplicito', async (host, marker) => {
    const source = runtime(`<p>${marker}</p>`);
    const retired = await runSpecInProduction(single(host, true), source);
    expect(isAuthoritativeEmptySnapshot(retired)).toBe(true);
    expect(retired).toHaveProperty('authoritativeEmptyEvidence', expect.stringContaining(marker));
    expect(isAuthoritativeEmptySnapshot(await runSpecInProduction(single(host), source))).toBe(false);
  });

  it.each([404, 410])('accetta HTTP %i sul seed esplicito', async (status) => {
    const source = {
      ...runtime(),
      fetchImpl: async (input: string | URL | Request) => String(input).endsWith('/robots.txt')
        ? response(String(input), '')
        : { ...response(String(input), 'Offerta rimossa'), status, ok: false },
    };
    const retired = await runSpecInProduction(single('employer.example', true), source);
    expect(isAuthoritativeEmptySnapshot(retired)).toBe(true);
    expect(retired).toHaveProperty('authoritativeEmptyEvidence', expect.stringContaining(`HTTP ${status}`));
    await expect(runSpecInProduction(single('employer.example'), source)).rejects.toThrow(`HTTP ${status}`);
  });

  it.each([403, 503])('mantiene HTTP %i come guasto', async (status) => {
    const source = {
      ...runtime(),
      fetchImpl: async (input: string | URL | Request) => String(input).endsWith('/robots.txt')
        ? response(String(input), '')
        : { ...response(String(input), ''), status, ok: false },
    };
    await expect(runSpecInProduction(single('employer.example', true), source)).rejects.toThrow();
  });
});
