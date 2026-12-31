import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyLiveJobCandidate,
  hasConfirmedExpiredJobArchive,
  loadActiveJobSlugs,
  crawlIsAfterBuild,
  extractRichResultsIssues,
  isLikelyJobDetailUrl,
  inspectLiveJobPostingHtml,
  parseLiveJobSitemapSignals,
} from '../../scripts/verify-post-deploy-seo.mjs';
import {
  hasJobOrphanNoindexBridgeMarker,
  JOB_ORPHAN_NOINDEX_BRIDGE_MARKER,
} from '../../build-plugins/shared/jobOrphanNoindexBridgeMarker.mjs';

const completeJobPosting = {
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Addetto alla logistica',
  description: 'Descrizione completa del ruolo con responsabilità, requisiti e condizioni di lavoro dettagliate.',
  datePosted: '2026-10-20T08:00:00.000Z',
  validThrough: '2026-12-20T08:00:00.000Z',
  hiringOrganization: { name: 'Test AG' },
  jobLocation: {
    address: {
      addressLocality: 'Bellinzona',
      addressRegion: 'TI',
      addressCountry: 'CH',
      streetAddress: 'Via Test 1',
      postalCode: '6500',
    },
  },
  employmentType: 'FULL_TIME',
  baseSalary: {
    currency: 'CHF',
    value: { minValue: 60000, unitText: 'YEAR' },
  },
};

function jsonLd(value: unknown) {
  return `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
}

describe('post-deploy SEO verification', () => {
  it('classifies a live JobPosting from its JSON-LD contract', () => {
    const result = inspectLiveJobPostingHtml(jsonLd(completeJobPosting));

    expect(result.isJobPage).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('does not classify a BreadcrumbList-only landing page as a job page', () => {
    const result = inspectLiveJobPostingHtml(jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    }));

    expect(result.isJobPage).toBe(false);
    expect(result.errors).toEqual([]);
  });

  it('skips a noindex bridge without hiding an authoritative detail signal', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/purchasing-logistica-specialista-mendrisio-site-ticino-sintetica-sa-mendrisio/';
    const live = inspectLiveJobPostingHtml(`<meta name="robots" content="noindex,follow">${JOB_ORPHAN_NOINDEX_BRIDGE_MARKER}${jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    })}`);

    expect(live.noindex).toBe(true);
    expect(live.isJobOrphanNoindexBridge).toBe(true);
    expect(classifyLiveJobCandidate(pageUrl, live, new Map())).toMatchObject({
      detailPageSignal: true,
      shouldInspect: false,
      issue: null,
      skipped: true,
    });
    expect(classifyLiveJobCandidate(pageUrl, live, new Map([[pageUrl, true]]))).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: 'missing-jobposting',
      skipped: false,
    });
  });

  it('recognizes the persistent bridge marker after HTML minification', () => {
    const minifiedMarker = '<meta content=job-orphan-noindex name=frontaliereticino-bridge>';
    const commentOnly = '<!--JOB_ORPHAN_NOINDEX_BRIDGE-->';

    expect(hasJobOrphanNoindexBridgeMarker(minifiedMarker)).toBe(true);
    expect(hasJobOrphanNoindexBridgeMarker(commentOnly)).toBe(false);
    expect(hasJobOrphanNoindexBridgeMarker(JOB_ORPHAN_NOINDEX_BRIDGE_MARKER)).toBe(true);
    expect(hasJobOrphanNoindexBridgeMarker('<meta name=frontaliereticino-bridge content=job-orphan-noindex-stale>')).toBe(false);
    expect(hasJobOrphanNoindexBridgeMarker('<meta data-name=frontaliereticino-bridge data-content=job-orphan-noindex>')).toBe(false);
    expect(hasJobOrphanNoindexBridgeMarker('<script>const fake = "<meta name=frontaliereticino-bridge content=job-orphan-noindex>";</script>')).toBe(false);
    expect(hasJobOrphanNoindexBridgeMarker('<meta name="frontaliereticino-bridge content=job-orphan-noindex>')).toBe(false);
  });

  it('recognizes only the matching expired page and keeps an active sitemap contradiction visible', () => {
    const path = '/cerca-lavoro-ticino/project-manager-delle-comunicazione-ail-lugano/';
    const pageUrl = `https://frontaliereticino.ch${path}`;
    const noindex = '<meta name=robots content=noindex,follow>';
    const marker = `<main data-expired-static-body=true data-expired-static-path="${path}"></main>`;
    const body = `<link rel=canonical href="${pageUrl}">${marker.replace('</main>', '<article class="ft-expired-page"></article></main>')}`;
    const live = inspectLiveJobPostingHtml(`${noindex}${body}`);
    const inventory = new Map([['https://frontaliereticino.ch/cerca-lavoro-ticino/other-vacancy/', true]]);

    expect(classifyLiveJobCandidate(pageUrl, live, inventory))
      .toMatchObject({ issue: 'missing-jobposting', skipped: false, shouldInspect: true });
    const buildTimestamp = Date.parse('2026-12-26T13:28:57.130Z');
    const inspection = {
      canonical: pageUrl,
      crawlTime: '2026-12-26T16:46:04Z',
      indexingState: 'BLOCKED_BY_META_TAG',
      pageFetchState: 'SUCCESSFUL',
    };
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, undefined, buildTimestamp)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, { error: 'quota' }, buildTimestamp)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, { error: 'request-failed' }, buildTimestamp)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, inspection, buildTimestamp)).toBe(true);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, inspection, buildTimestamp + 86_400_000)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, inspection, undefined)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, { ...inspection, canonical: 'https://frontaliereticino.ch/' }, buildTimestamp)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, { ...inspection, pageFetchState: 'SOFT_404' }, buildTimestamp)).toBe(false);
    expect(hasConfirmedExpiredJobArchive(pageUrl, live, { ...inspection, indexingState: 'INDEXING_ALLOWED' }, buildTimestamp)).toBe(false);
    expect(classifyLiveJobCandidate(pageUrl, inspectLiveJobPostingHtml(noindex + marker), inventory).issue)
      .toBe('missing-jobposting');
    expect(classifyLiveJobCandidate(pageUrl, live, new Map()).issue).toBe('missing-jobposting');
    const truncated = parseLiveJobSitemapSignals('<urlset><url><loc>https://frontaliereticino.ch/other/</loc></url>');
    expect(classifyLiveJobCandidate(pageUrl, live, truncated).issue).toBe('missing-jobposting');
    const genericUrlset = parseLiveJobSitemapSignals('<urlset><url><loc>https://frontaliereticino.ch/other/</loc></url></urlset>');
    expect(classifyLiveJobCandidate(pageUrl, live, genericUrlset).issue).toBe('missing-jobposting');
    expect(classifyLiveJobCandidate(pageUrl, live, new Map([[pageUrl, true]])))
      .toMatchObject({ issue: 'missing-jobposting', inspectArchive: false, skipped: false });
    expect(classifyLiveJobCandidate(pageUrl, { ...live, expiredStaticPath: '/wrong/' }, inventory).issue)
      .toBe('missing-jobposting');
    expect(classifyLiveJobCandidate(pageUrl, inspectLiveJobPostingHtml(`${noindex}<!--${body}-->`), inventory).issue)
      .toBe('missing-jobposting');
    expect(classifyLiveJobCandidate(pageUrl, inspectLiveJobPostingHtml(body), inventory).issue)
      .toBe('missing-jobposting');
  });

  it('does not exempt an unowned noindex detail-shaped response', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/unowned-bridge/';
    const live = inspectLiveJobPostingHtml(`<meta name="robots" content="noindex,follow">${jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    })}`);

    expect(classifyLiveJobCandidate(pageUrl, live, new Map())).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: 'missing-jobposting',
      skipped: false,
    });
  });

  it('classifies CollectionPage and ItemList JSON-LD as a listing landing', () => {
    const result = inspectLiveJobPostingHtml(jsonLd([
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
      },
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: [],
      },
    ]));

    expect(result.isJobPage).toBe(false);
    expect(result.isListingPage).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('keeps a detail candidate observable when its JobPosting JSON-LD disappears', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/job-slug/';
    const live = inspectLiveJobPostingHtml(jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    }));
    const classification = classifyLiveJobCandidate(pageUrl, live, new Map());

    expect(isLikelyJobDetailUrl(pageUrl, new Map())).toBe(true);
    expect(classification).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: 'missing-jobposting',
      skipped: false,
    });
  });

  it('preserves the detail signal when the live fetch is unavailable', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/job-slug/';
    const classification = classifyLiveJobCandidate(
      pageUrl,
      { error: 'request timed out' },
      new Map(),
    );

    expect(classification).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: null,
      skipped: false,
    });
  });

  it('uses a live sitemap signal to keep a known landing out of missing-schema alerts', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/infermieri-in-ticino/';
    const signals = new Map([[pageUrl, false]]);

    expect(isLikelyJobDetailUrl(pageUrl, signals)).toBe(false);
    expect(classifyLiveJobCandidate(pageUrl, {
      isJobPage: false,
      errors: [],
    }, signals)).toMatchObject({
      shouldInspect: false,
      issue: null,
      skipped: true,
    });
  });

  it('does not let an authoritative sitemap signal promote known landing routes', () => {
    const landingUrls = [
      'https://frontaliereticino.ch/cerca-lavoro-ticino/foglio-ufficiale-offerte-di-lavoro-ticino/',
      'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-autista-ticino/',
    ];
    const signals = new Map(landingUrls.map((url) => [url, true] as const));

    for (const pageUrl of landingUrls) {
      expect(isLikelyJobDetailUrl(pageUrl, signals)).toBe(false);
      expect(classifyLiveJobCandidate(pageUrl, {
        isJobPage: false,
        isListingPage: true,
        errors: [],
      }, signals)).toMatchObject({
        detailPageSignal: false,
        shouldInspect: false,
        issue: null,
        skipped: true,
      });
    }
  });

  it('requires both the detail priority and listing lastmod in the jobs sitemap', () => {
    const officialGazetteUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/foglio-ufficiale-offerte-di-lavoro-ticino/';
    const driverSearchUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-autista-ticino/';
    const detailUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/driver-acme/';
    const lastmod = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const signals = parseLiveJobSitemapSignals(`
      <urlset>
        <url>
          <loc>${officialGazetteUrl}</loc>
          <lastmod>${lastmod}</lastmod>
          <priority>0.85</priority>
        </url>
        <url>
          <loc>${driverSearchUrl}</loc>
          <lastmod>${lastmod}</lastmod>
          <priority>0.5</priority>
        </url>
        <url>
          <loc>${detailUrl}</loc>
          <lastmod>${lastmod}</lastmod>
          <priority>0.6</priority>
        </url>
        <url>
          <loc>https://frontaliereticino.ch/cerca-lavoro-ticino/categoria-sanita/</loc>
          <priority>0.6</priority>
        </url>
      </urlset>
    `);

    expect(signals.get(officialGazetteUrl)).toBe(false);
    expect(signals.get(driverSearchUrl)).toBe(false);
    expect(signals.get(detailUrl)).toBe(true);
    expect(signals.get('https://frontaliereticino.ch/cerca-lavoro-ticino/categoria-sanita/')).toBe(false);

    for (const pageUrl of [officialGazetteUrl, driverSearchUrl]) {
      expect(isLikelyJobDetailUrl(pageUrl, signals)).toBe(false);
      expect(classifyLiveJobCandidate(pageUrl, {
        isJobPage: false,
        isListingPage: true,
        errors: [],
      }, signals)).toMatchObject({
        shouldInspect: false,
        issue: null,
        skipped: true,
      });
    }
  });

  it('does not use the conservative detail fallback for a semantic listing page', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/infermieri/';
    const careHomeUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/case-anziani/';

    expect(isLikelyJobDetailUrl(pageUrl, new Map())).toBe(false);
    expect(isLikelyJobDetailUrl(careHomeUrl, new Map())).toBe(false);
    expect(classifyLiveJobCandidate(pageUrl, {
      isJobPage: false,
      isListingPage: true,
      errors: [],
    }, new Map([[
      'https://frontaliereticino.ch/cerca-lavoro-ticino/known-listing/',
      false,
    ]]))).toMatchObject({
      shouldInspect: false,
      issue: null,
      skipped: true,
    });
  });

  it('preserves the conservative fallback when the sitemap is unavailable', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/foo/';

    expect(classifyLiveJobCandidate(pageUrl, {
      isJobPage: false,
      isListingPage: true,
      errors: [],
    }, new Map())).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: 'missing-jobposting',
      skipped: false,
    });
  });

  it('keeps a detail candidate observable when listing schema is also present', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/infermiere/';

    expect(classifyLiveJobCandidate(pageUrl, {
      isJobPage: false,
      isListingPage: true,
      errors: [],
    }, new Map([[pageUrl, true]]))).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: 'missing-jobposting',
      skipped: false,
    });
  });

  it('preserves the detail signal when live HTML is unavailable', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/job-slug/';

    expect(classifyLiveJobCandidate(pageUrl, { error: 'timeout' }, new Map())).toMatchObject({
      detailPageSignal: true,
      shouldInspect: true,
      issue: null,
      skipped: false,
    });
  });

  it('reports missing fields from the live shared contract', () => {
    const incomplete: Record<string, unknown> = { ...completeJobPosting };
    delete incomplete.baseSalary;
    const result = inspectLiveJobPostingHtml(jsonLd(incomplete));

    expect(result.errors.map(({ field }) => field)).toContain('baseSalary');
  });

  it('keeps only JobPosting field issues from URL Inspection', () => {
    const issues = extractRichResultsIssues({
      richResultsResult: {
        detectedItems: [
          {
            richResultType: 'Breadcrumbs',
            items: [{ issues: [{ issueMessage: 'ignore this' }] }],
          },
          {
            richResultType: 'Job Postings',
            items: [{
              issues: [{ issueMessage: "Missing field 'baseSalary'", severity: 'ERROR' }],
            }],
          },
        ],
      },
    });

    expect(issues).toEqual([{
      type: 'Job Postings',
      severity: 'ERROR',
      message: "Missing field 'baseSalary'",
    }]);
  });

  it('does not treat a pre-deploy GSC crawl as evidence about the live build', () => {
    const build = Date.parse('2026-10-27T01:00:00.000Z');

    expect(crawlIsAfterBuild('2026-10-27T02:00:00.000Z', build)).toBe(true);
    expect(crawlIsAfterBuild('2026-10-27T00:59:59.000Z', build)).toBe(false);
    expect(crawlIsAfterBuild(null, build)).toBe(false);
    expect(crawlIsAfterBuild(null, null)).toBe(true);
  });
});

// #15672: builds ship several times a day and Google reads a noindex page every
// few days, so its latest crawl of a correct archive almost always predates them.
describe('expired archive whose latest GSC crawl predates the live build', () => {
  const DAY = 86_400_000;
  const slug = 'magazziniere-ditta-di-prova-bellinzona';
  const pageUrl = `https://frontaliereticino.ch/cerca-lavoro-ticino/${slug}/`;
  const buildTimestamp = Date.now();
  const closed = new Set(['altro-annuncio-aperto']);
  const olderNoindexCrawl = {
    canonical: pageUrl,
    crawlTime: new Date(buildTimestamp - 3 * DAY).toISOString(),
    indexingState: 'BLOCKED_BY_META_TAG',
    pageFetchState: 'SUCCESSFUL',
  };
  const newerNoindexCrawl = {
    ...olderNoindexCrawl,
    crawlTime: new Date(buildTimestamp + DAY).toISOString(),
  };
  const breadcrumb = jsonLd({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [] });
  const page = ({ robots = 'noindex,follow', archivePath = new URL(pageUrl).pathname, body = breadcrumb } = {}) =>
    inspectLiveJobPostingHtml(
      `<meta name=robots content="${robots}"><link rel=canonical href="${pageUrl}">`
      + (archivePath
        ? `<main data-expired-static-body=true data-expired-static-path="${archivePath}"><article class="ft-expired-page"></article></main>`
        : '<main></main>')
      + body,
    );
  const confirmed = (live: unknown, inspection: unknown = olderNoindexCrawl, activeSlugs: Set<string> | null = closed) =>
    hasConfirmedExpiredJobArchive(pageUrl, live as never, inspection as never, buildTimestamp, activeSlugs as never);

  it('accepts it when the live page is still that archive and the data says the job is closed', () => {
    expect(classifyLiveJobCandidate(pageUrl, page(), new Map()))
      .toMatchObject({ issue: 'missing-jobposting', inspectArchive: true });
    expect(confirmed(page())).toBe(true);
  });

  it('keeps an active live page without JobPosting red', () => {
    const live = page({ robots: 'index,follow', archivePath: '' });

    expect(classifyLiveJobCandidate(pageUrl, live, new Map()))
      .toMatchObject({ issue: 'missing-jobposting', inspectArchive: false, skipped: false });
    expect(confirmed(live)).toBe(false);
    // Archive body, but indexable: not the page Google was told to drop.
    expect(confirmed(page({ robots: 'index,follow' }))).toBe(false);
  });

  it('does not excuse an active live page that Google still sees as noindex', () => {
    const live = page({ robots: 'index,follow', archivePath: '', body: jsonLd(completeJobPosting) });

    expect(live.isJobPage).toBe(true);
    expect(confirmed(live)).toBe(false);
    expect(confirmed(live, olderNoindexCrawl, new Set([slug]))).toBe(false);
  });

  it('does not confirm an archive from a live page that does not answer', () => {
    expect(confirmed({ error: 'http-503' })).toBe(false);
    expect(confirmed({ error: 'timeout' })).toBe(false);
    expect(confirmed(undefined)).toBe(false);
  });

  it('keeps the archive of a job that the data says is active red, whatever the crawl date', () => {
    expect(confirmed(page(), olderNoindexCrawl, new Set([slug]))).toBe(false);
    expect(confirmed(page(), newerNoindexCrawl, new Set([slug]))).toBe(false);
    expect(confirmed(page(), newerNoindexCrawl, closed)).toBe(true);
  });

  it('falls back to a crawl of the live build when the data cannot answer', () => {
    for (const noAnswer of [null, new Set<string>()]) {
      expect(confirmed(page(), olderNoindexCrawl, noAnswer)).toBe(false);
      expect(confirmed(page(), newerNoindexCrawl, noAnswer)).toBe(true);
    }
  });

  it('still needs Google to have read this exact page and its noindex tag', () => {
    expect(confirmed(page(), { ...olderNoindexCrawl, indexingState: 'INDEXING_ALLOWED' })).toBe(false);
    expect(confirmed(page(), { ...olderNoindexCrawl, pageFetchState: 'SOFT_404' })).toBe(false);
    expect(confirmed(page(), { ...olderNoindexCrawl, canonical: 'https://frontaliereticino.ch/' })).toBe(false);
    expect(confirmed(page(), { ...olderNoindexCrawl, crawlTime: null })).toBe(false);
    expect(confirmed(page(), { error: 'quota' })).toBe(false);
    expect(confirmed(page({ archivePath: '/cerca-lavoro-ticino/altro/' }))).toBe(false);
  });
});

describe('active job addresses read from the dataset', () => {
  let dir = '';
  const dataset = (content: string) => {
    dir ||= mkdtempSync(path.join(tmpdir(), 'active-job-slugs-'));
    const file = path.join(dir, 'jobs.json');
    writeFileSync(file, content);
    return file;
  };
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('collects current and previous slugs in every locale', () => {
    const slugs = loadActiveJobSlugs(dataset(JSON.stringify([
      {
        slug: 'cuoco-prova',
        slugByLocale: { it: 'cuoco-prova', de: 'koch-probe' },
        previousSlugs: ['cuoco-vecchio'],
        previousSlugsByLocale: { fr: ['cuisinier-ancien'], en: [] },
      },
      { slug: 'cameriera-prova', previousSlugs: null },
    ])));

    expect([...(slugs ?? [])].sort())
      .toEqual(['cameriera-prova', 'cuisinier-ancien', 'cuoco-prova', 'cuoco-vecchio', 'koch-probe']);
  });

  it('gives no answer instead of "closed" when the dataset is missing, empty or cut', () => {
    expect(loadActiveJobSlugs(dataset('[]'))).toBeNull();
    expect(loadActiveJobSlugs(dataset('[{"slug":"cuoco-prova"},{"slug":"camer'))).toBeNull();
    expect(loadActiveJobSlugs(path.join(dir, 'assente.json'))).toBeNull();
  });
});
