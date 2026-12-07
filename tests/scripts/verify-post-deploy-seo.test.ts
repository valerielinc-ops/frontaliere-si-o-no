import { describe, expect, it } from 'vitest';
import {
  classifyLiveJobCandidate,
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
    expect(classifyLiveJobCandidate(pageUrl, live, null)).toMatchObject({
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

  it('does not exempt an unowned noindex detail-shaped response', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/unowned-bridge/';
    const live = inspectLiveJobPostingHtml(`<meta name="robots" content="noindex,follow">${jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    })}`);

    expect(classifyLiveJobCandidate(pageUrl, live, null)).toMatchObject({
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
    const classification = classifyLiveJobCandidate(pageUrl, live, null);

    expect(isLikelyJobDetailUrl(pageUrl, null)).toBe(true);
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
      null,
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

  it('does not promote retired analytics URLs when the live jobs sitemap is populated', () => {
    const activeUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/consulenti-di-vendita-m-f-d-rituals-cosmetics-switzerland-zug-r3505/';
    const retiredUrls = [
      'https://frontaliereticino.ch/cerca-lavoro-ticino/consulente-di-vendita-m-f-d-rituals-cosmetics-ch/',
      'https://frontaliereticino.ch/cerca-lavoro-ticino/consulenti-di-vendita-m-f-d-rituals-cosmetics-switzerland-grancia/',
    ];
    const signals = new Map([[activeUrl, true]]);

    for (const pageUrl of retiredUrls) {
      expect(isLikelyJobDetailUrl(pageUrl, signals)).toBe(false);
      expect(classifyLiveJobCandidate(pageUrl, {
        isJobPage: false,
        isListingPage: false,
        noindex: true,
        errors: [],
      }, signals)).toMatchObject({
        detailPageSignal: false,
        shouldInspect: false,
        issue: null,
        skipped: true,
      });
    }
  });

  it('treats an empty readable jobs sitemap as an authoritative empty inventory', () => {
    const pageUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/job-slug/';
    const live = inspectLiveJobPostingHtml(jsonLd({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [],
    }));

    const signals = parseLiveJobSitemapSignals('<urlset></urlset>');

    expect(isLikelyJobDetailUrl(pageUrl, signals)).toBe(false);
    expect(classifyLiveJobCandidate(pageUrl, live, signals)).toMatchObject({
      detailPageSignal: false,
      shouldInspect: false,
      issue: null,
      skipped: true,
    });
  });

  it('keeps malformed or non-owned sitemap payloads unavailable', () => {
    expect(parseLiveJobSitemapSignals('<html><urlset></urlset></html>')).toBeNull();
    expect(parseLiveJobSitemapSignals(`
      <urlset>
        <url><loc>https://other.example/job/</loc><priority>0.6</priority><lastmod>2026-12-01</lastmod></url>
      </urlset>
    `)).toBeNull();
    expect(parseLiveJobSitemapSignals(`
      <urlset>
        <url><loc>https://frontaliereticino.ch/cerca-lavoro-ticino/job/</loc><priority>0.6</priority><lastmod>2026-12-01</lastmod></url>
        <url><loc>https://frontaliereticino.ch/cerca-lavoro-ticino/job/</loc><priority>0.5</priority></url>
      </urlset>
    `)).toBeNull();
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
    }, null)).toMatchObject({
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

    expect(classifyLiveJobCandidate(pageUrl, { error: 'timeout' }, null)).toMatchObject({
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
