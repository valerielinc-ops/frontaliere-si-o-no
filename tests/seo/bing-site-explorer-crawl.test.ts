import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  CRAWLER_SCHEMA_VERSION,
  classifyDocument,
  collectDiscoveredInventory,
  collectSitemapInventory,
  crawlPartition,
  extractInternalLinks,
  isArticleDetailPath,
  isDeclaredArticleTarget,
  isDeclaredCurrencyWidgetTarget,
  isDeclaredEventMigrationBridge,
  folderFor,
  isDeclaredHealthFacilityBridge,
  isDeclaredEventDetailTarget,
  isDeclaredJobMarketSnapshotTarget,
  isDeclaredNewsletterPreferencesTarget,
  isDeclaredPaginationTarget,
  isDeclaredPlateAuctionTarget,
  isDeclaredPharmacyTarget,
  isDeclaredJobBoardTarget,
  isDeclaredSearchClusterTarget,
  isDeclaredStandaloneRedirectStub,
  isNewsletterPreferencesPath,
  isEventDetailPath,
  isHealthFacilityDetailPath,
  isJobBoardDetailPath,
  isPlateAuctionDetailPath,
  normalizeUrl,
  parseSitemapDocument,
  partitionFor,
} from '../../scripts/seo/bing-site-explorer-crawl.mjs';
import {
  BING_FRONTIER_CANONICAL_DRIFT,
  BING_FRONTIER_CANONICAL_EXPECTED,
  BING_FRONTIER_HTTP_ERROR,
  BING_FRONTIER_NOINDEX,
  BING_FRONTIER_NOINDEX_BRIDGE,
  BING_FRONTIER_REDIRECT,
} from '../../scripts/seo/bing-finding-codes.mjs';
import {
  aggregateCrawlReports,
  buildIssueBody,
  readPartitionReports,
  rescueTransientReports,
} from '../../scripts/seo/bing-site-explorer-report.mjs';
import { BING_TEMPLATE_TABLE, templateIndexFor } from '../../scripts/seo/bing-template-inventory.mjs';
import { COMPANY_CANTON_NOINDEX_BRIDGE_MARKER } from '../../build-plugins/shared/companyCantonBridgeMarker.mjs';
import { JOB_BOARD_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/jobBoardNoindexTargetMarker.mjs';
import { JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER } from '../../build-plugins/shared/jobBoardEditorialBridgeMarker.mjs';
import { PHARMACY_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/pharmacyNoindexTargetMarker.mjs';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/eventArchiveNoindexTargetMarker.mjs';
import { EVENT_DETAIL_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/eventDetailNoindexTargetMarker.mjs';
import { PAGINATION_NOINDEX_TARGET_MARKER } from '../../packages/articles/engine/shared/paginationNoindexMarker.mjs';
import { ARTICLE_NOINDEX_TARGET_MARKER } from '../../packages/articles/engine/shared/articleNoindexTargetMarker.mjs';
import { SEARCH_CLUSTER_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/searchClusterNoindexTargetMarker.mjs';
import { SITE_RENDERED_ARTICLE_SECTIONS } from '../../packages/articles/engine/shared/articleSectionCore.mjs';
import { HUB_SLUGS, svizzeraArticlesArchiveBasePaths } from '../../build-plugins/seoHubsData';
import { TOPIC_INDEX_CANONICAL_PATHS } from '../../build-plugins/topicClusterHubsData';
import { PLATE_AUCTION_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/plateAuctionNoindexTargetMarker.mjs';
import { REDIRECT_STUB_MARKER } from '../../build-plugins/shared/redirectStubMarker.mjs';
import { STANDALONE_REDIRECT_STUB_MARKER } from '../../build-plugins/shared/standaloneRedirectStubMarker.mjs';
import { NEWSLETTER_PREFERENCES_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/newsletterPreferencesNoindexTargetMarker.mjs';
import { CURRENCY_WIDGET_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/currencyWidgetNoindexTargetMarker.mjs';
import { JOB_MARKET_SNAPSHOT_NOINDEX_MARKER } from '../../build-plugins/shared/jobMarketSnapshotNoindexMarker.mjs';
import { EVENT_SLUG_MIGRATION_BRIDGE_MARKER } from '../../build-plugins/shared/eventSlugMigrationMarker.mjs';
import { RELATED_SEARCH_MIRROR_MARKER } from '../../build-plugins/shared/relatedSearchMirrorMarker.mjs';
import { WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER } from '../../build-plugins/shared/weeklyEmployersArchiveMarker.mjs';
import {
  loadArticleRouteRedirects,
  resolveArticleRouteHref,
} from '../../packages/articles/engine/shared/articleRouteOwnership.mjs';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { buildCanonicalJobBoardHref, CANTON_JOB_BOARD_PREFIX } from '../../build-plugins/shared/cantonJobBoardPrefix';
import { buildCantonSnapshotPath } from '../../build-plugins/jobMarketSnapshotChCantonPathsData';
import { buildProfessionCantonPath } from '../../build-plugins/professionCantonData';
import { buildProfessionLandingPath } from '../../build-plugins/professionLandingsData';
import { renderSalaryProfessionCantonPage } from '../../build-plugins/salaryProfessionCantonPages';
import { filterEmployerProfileJobLinks } from '../../build-plugins/shared/employerProfileJobLinks';
import { renderArticleInlineMarkup } from '../../build-plugins/articleSeoFallback';
import { buildBorderWaitTodayPath } from '../../scripts/lib/borderWaitSections.mjs';

const BASE = 'https://frontaliereticino.ch';
const BING_JOB_MARKET_CANTON_CASES = [
  { locale: 'it', canton: 'ZH', slug: 'zurigo', expected: '/cerca-lavoro-zurigo/' },
  { locale: 'en', canton: 'ZH', slug: 'zurich', expected: '/en/find-jobs-zurich/' },
  { locale: 'de', canton: 'ZH', slug: 'zurich', expected: '/de/jobs-in-zurich/' },
  { locale: 'fr', canton: 'ZH', slug: 'zurich', expected: '/fr/trouver-emploi-zurich/' },
] as const;
const BORDER_WAIT_ARTICLES = [
  {
    locale: 'it',
    source: `${BASE}/articoli-frontaliere/dosso-dogana-stabio-gaggiolo-traffico-frontalieri/`,
    link: buildBorderWaitTodayPath('it', 'gaggiolo'),
  },
  {
    locale: 'en',
    source: `${BASE}/en/cross-border-articles/stabio-gaggiolo-customs-speed-bump-traffic-cross-border-workers/`,
    link: buildBorderWaitTodayPath('en', 'gaggiolo'),
  },
  {
    locale: 'de',
    source: `${BASE}/de/grenzgaenger-artikel/verkehrsschwelle-stabio-gaggiolo-stau-grenzgaenger/`,
    link: buildBorderWaitTodayPath('de', 'gaggiolo'),
  },
  {
    locale: 'fr',
    source: `${BASE}/fr/articles-frontalier/ralentisseur-stabio-gaggiolo-files-frontaliers/`,
    link: buildBorderWaitTodayPath('fr', 'gaggiolo'),
  },
];

const BING_EVENT_FRONTIER_CASES = [
  [
    `${BASE}/articoli-frontaliere/frontier-event-link-regression/`,
    `${BASE}/eventi/ticino/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
    `${BASE}/eventi/grigioni/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
  ],
  [
    `${BASE}/en/cross-border-articles/frontier-event-link-regression/`,
    `${BASE}/en/events/ticino/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
    `${BASE}/en/events/graubunden/other-events/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
  ],
  [
    `${BASE}/de/grenzgaenger-artikel/frontier-event-link-regression/`,
    `${BASE}/de/veranstaltungen/tessin/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
    `${BASE}/de/veranstaltungen/graubunden/weitere-veranstaltungen/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
  ],
  [
    `${BASE}/fr/articles-frontalier/frontier-event-link-regression/`,
    `${BASE}/fr/evenements/tessin/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
    `${BASE}/fr/evenements/grisons/autres-evenements/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-14/`,
  ],
] as const;

function validHtml(url, extra = '') {
  return `<title>Border wait test</title><link rel="canonical" href="${url}"><meta name="description" content="A sufficiently long description for the border-wait crawl regression and its full-tree contract, including canonical route coverage for localized article links.">${extra}`;
}

describe('Bing-compatible full-tree crawler', () => {
  it('keeps canton snapshot T11 CTAs on canonical T5 routes in all locales', () => {
    const snapshotSource = readFileSync(
      join(process.cwd(), 'build-plugins/jobMarketSnapshotChCantonPages.ts'),
      'utf8',
    );
    const employersSource = readFileSync(
      join(process.cwd(), 'build-plugins/weeklyEmployersChCantonPages.ts'),
      'utf8',
    );
    expect(snapshotSource).toContain('buildCanonicalJobBoardHref(locale, cantonCode)');
    expect(employersSource).toContain('buildCanonicalJobBoardHref(locale, cantonCode)');

    const localePrefix = { it: '', en: '/en', de: '/de', fr: '/fr' } as const;
    for (const { locale, canton, slug, expected } of BING_JOB_MARKET_CANTON_CASES) {
      const snapshotPath = buildCantonSnapshotPath(locale, slug);
      const canonicalHref = buildCanonicalJobBoardHref(locale, canton);
      const publishedRoot = `${localePrefix[locale]}/${CANTON_JOB_BOARD_PREFIX[locale]}-${slug}/`
        .replace(/\/{2,}/g, '/');

      expect(canonicalHref, `${locale}/${canton}`).toBe(expected);
      expect(snapshotPath, `${locale}/${canton} snapshot`).toBe(`${publishedRoot}snapshot/`);
      expect(BING_TEMPLATE_TABLE[templateIndexFor(`${BASE}${snapshotPath}`)].id)
        .toBe('job-market-snapshot-pages');
      expect(BING_TEMPLATE_TABLE[templateIndexFor(`${BASE}${canonicalHref}`)].id)
        .toBe('job-board-pages');
      expect(extractInternalLinks(
        `<a href="${BASE}${canonicalHref}">Job board</a>`,
        `${BASE}${snapshotPath}`,
        BASE,
      )).toEqual([`${BASE}${canonicalHref}`]);

      // The crawler must continue to expose a real redirect if a legacy link
      // is ever emitted; this regression test must not hide the symptom.
      if (publishedRoot !== canonicalHref) {
        const legacy = classifyDocument({
          url: `${BASE}${publishedRoot}`,
          status: 301,
          finalUrl: `${BASE}${canonicalHref}`,
          scope: 'discovered-frontier',
        });
        expect(legacy.findings.map((item) => item.code)).toContain(BING_FRONTIER_REDIRECT);
      }
    }

    // Keep the route-builder's canton-specific German overrides covered too:
    // the static family still uses the shared legacy `jobs-im` root, but T5
    // must preserve `dePrefix` instead of guessing from that static prefix.
    expect(buildCanonicalJobBoardHref('de', 'AG')).toBe('/de/jobs-im-aargau/');
    expect(buildCanonicalJobBoardHref('de', 'VD')).toBe('/de/jobs-in-der-waadt/');
  });

  it('publishes the versioned template table used by frontier referrer indexes', () => {
    const frontier = collectDiscoveredInventory({
      manifest: { baseUrl: BASE, urls: [`${BASE}/eventi/`] },
      reports: [{
        discoveredOutOfSitemap: [`${BASE}/en/events/aargau/`],
        discoveredReferrers: [[[0, templateIndexFor(`${BASE}/eventi/`)]]],
      }],
    });

    expect(CRAWLER_SCHEMA_VERSION).toBe(5);
    expect(frontier.schemaVersion).toBe(CRAWLER_SCHEMA_VERSION);
    expect(frontier.templateTable.map((family) => family.id)).toEqual(expect.arrayContaining([
      'event-pages',
      'pharmacy-pages',
      'calculator-legacy-alias-pages',
    ]));
    expect(frontier.referrerRefs).toEqual([[[0, templateIndexFor(`${BASE}/eventi/`)]]]);
  });

  it('parses sitemap indexes and normalizes only page URLs to slash form', () => {
    const index = parseSitemapDocument('<sitemapindex><sitemap><loc>https://frontaliereticino.ch/sitemap-pages.xml</loc></sitemap></sitemapindex>', BASE);
    expect(index.kind).toBe('sitemapindex');
    expect(index.sitemapUrls).toEqual(['https://frontaliereticino.ch/sitemap-pages.xml']);
    const pages = parseSitemapDocument('<urlset><url><loc>https://frontaliereticino.ch/contattaci</loc></url><url><loc>/rss-it.xml</loc></url></urlset>', BASE);
    expect(pages.pageUrls).toEqual(['https://frontaliereticino.ch/contattaci/', 'https://frontaliereticino.ch/rss-it.xml']);
    expect(normalizeUrl('https://frontaliereticino.ch/articoli/?utm_source=x#top')).toBe('https://frontaliereticino.ch/articoli/?utm_source=x');
  });

  it('keeps root grouping and deterministic partition ownership stable', () => {
    const urls = [`${BASE}/`, `${BASE}/contattaci/`, `${BASE}/de/jobs-im-tessin/`, `${BASE}/articoli-frontaliere/test/`, `${BASE}/rss-it.xml`];
    expect(folderFor(urls[0])).toBe('/');
    expect(folderFor(urls[2])).toBe('/de/');
    expect(folderFor(urls[3])).toBe('/articoli-frontaliere/');
    expect([...new Set(urls.map((url) => partitionFor(url, 4)))].every((value) => value >= 0 && value < 4)).toBe(true);
    expect(partitionFor(urls[1], 4)).toBe(partitionFor(urls[1], 4));
  });

  it('classifies noindex, canonical drift, soft 404 and HTTP errors', () => {
    const jobPostingJsonLd = '<script type="application/ld+json">{"@type":"JobPosting"}</script>';
    const noindex = classifyDocument({ url: `${BASE}/partner/`, status: 200, headers: new Headers({ 'x-robots-tag': 'noindex' }), html: '<title>Partner</title><link rel="canonical" href="https://frontaliereticino.ch/partner/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina partner nel controllo SEO completo del sito e mantenere il contratto di crawling."/><meta name="robots" content="noindex">' });
    expect(noindex.findings.map((item) => item.code)).toContain('noindex-in-sitemap');
    const drift = classifyDocument({ url: `${BASE}/a/`, status: 200, html: '<title>A</title><link rel="canonical" href="https://frontaliereticino.ch/b/">' });
    expect(drift.findings.map((item) => item.code)).toContain('canonical-drift');

    const expectedJobConsolidation = classifyDocument({
      url: `${BASE}/en/find-jobs-geneva/a/`,
      status: 200,
      html: `<title>A</title><link rel="canonical" href="https://frontaliereticino.ch/en/find-jobs-geneva/b/">${jobPostingJsonLd}`,
      canonicalHtml: jobPostingJsonLd,
    });
    expect(expectedJobConsolidation.findings.map((item) => item.code)).toContain('canonical-expected');
    expect(expectedJobConsolidation.findings.map((item) => item.code)).not.toContain('canonical-drift');

    const expectedPreviousSlugBridge = classifyDocument({
      url: `${BASE}/blog/vecchio-slug/`,
      status: 200,
      html: '<title>Archivio</title><link rel="canonical" href="https://frontaliereticino.ch/blog/nuovo-slug/"><script>__BRIDGE_TARGET_SLUG__</script>',
    });
    expect(expectedPreviousSlugBridge.findings.map((item) => item.code)).toContain('canonical-expected');

    const thinBridge = classifyDocument({
      url: `${BASE}/blog/legacy/`,
      status: 200,
      html: '<title>Archivio</title><link rel="canonical" href="https://frontaliereticino.ch/blog/current/"><p>Versione canonica disponibile</p>',
    });
    expect(thinBridge.findings.map((item) => item.code)).toContain('canonical-drift');

    const gone = classifyDocument({ url: `${BASE}/missing/`, status: 200, html: '<title>404 — Pagina non trovata</title><h1>Pagina non trovata</h1>' });
    expect(gone.findings.map((item) => item.code)).toContain('soft-404');
    expect(classifyDocument({ url: `${BASE}/missing/`, status: 404 }).findings[0].code).toBe('http-error');
    const emptyCanonical = classifyDocument({ url: `${BASE}/empty-canonical/`, status: 200, html: '<title>Page</title><link rel="canonical">' });
    expect(emptyCanonical.findings.map((item) => item.code)).toContain('canonical-missing');
    const minified = classifyDocument({
      url: `${BASE}/minified/`,
      status: 200,
      html: '<title>Minified</title><link rel=canonical href="https://frontaliereticino.ch/minified/"><meta name=robots content=noindex>',
    });
    expect(minified.canonical).toBe(`${BASE}/minified/`);
    expect(minified.findings.map((item) => item.code)).toContain('noindex-in-sitemap');
    expect(minified.findings.map((item) => item.code)).not.toContain('canonical-missing');

    const metadata = classifyDocument({
      url: `${BASE}/metadata/`,
      status: 200,
      html: '<title>Questo titolo supera intenzionalmente il limite SEO definito dal crawler per la verifica</title><link rel="canonical" href="https://frontaliereticino.ch/metadata/"><meta name="description" content="Descrizione breve">',
    });
    expect(metadata.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
      'title-too-long',
      'meta-description-too-short',
    ]));

    const newsHeadline = 'Un titolo storico molto lungo che resta identico nel NewsArticle per preservare la sua elegibilità editoriale';
    const newsInvariant = classifyDocument({
      url: `${BASE}/articoli-frontaliere/storico/`,
      status: 200,
      html: `<title>${newsHeadline}</title><link rel="canonical" href="${BASE}/articoli-frontaliere/storico/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina storica nel controllo SEO completo e mantenere il contratto di crawling."><script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', headline: newsHeadline })}</script>`,
    });
    expect(newsInvariant.findings.map((item) => item.code)).not.toContain('title-too-long');

    const evergreenArticle = classifyDocument({
      url: `${BASE}/articoli-frontaliere/guida-evergreen/`,
      status: 200,
      html: `<title>${newsHeadline}</title><link rel="canonical" href="${BASE}/articoli-frontaliere/guida-evergreen/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare una guida evergreen nel controllo SEO completo e mantenere il contratto di crawling."><script type="application/ld+json">${JSON.stringify({ '@type': 'Article', headline: newsHeadline })}</script>`,
    });
    expect(evergreenArticle.findings.map((item) => item.code)).toContain('title-too-long');

    const pdf = classifyDocument({
      url: `${BASE}/guide.pdf`,
      status: 200,
      contentType: 'application/pdf',
      html: '%PDF-1.3',
    });
    expect(pdf.findings).toEqual([]);

    const nonHtmlNoindex = classifyDocument({
      url: `${BASE}/private.pdf`,
      status: 200,
      contentType: 'application/pdf',
      headers: new Headers({ 'x-robots-tag': 'noindex' }),
    });
    expect(nonHtmlNoindex.findings.map((item) => item.code)).toContain('noindex-in-sitemap');
  });

  it('classifies the same document according to sitemap or internal-frontier scope', () => {
    const bridgeUrl = `${BASE}/en/find-jobs-geneva/old-slug/`;
    const bridgeHtml = `<title>Bridge</title><link rel="canonical" href="${BASE}/en/find-jobs-geneva/new-slug/"><meta name="robots" content="noindex,follow"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il bridge dichiarato nel controllo SEO completo del sito e mantenere il contratto di crawling."><script type="application/ld+json">{"@type":"JobPosting"}</script>`;
    const sitemapBridge = classifyDocument({ url: bridgeUrl, status: 200, scope: 'sitemap', html: bridgeHtml, canonicalHtml: bridgeHtml });
    const frontierBridge = classifyDocument({ url: bridgeUrl, status: 200, scope: 'discovered-frontier', html: bridgeHtml, canonicalHtml: bridgeHtml });

    expect(sitemapBridge.findings.map((item) => item.code)).toEqual(expect.arrayContaining(['noindex-in-sitemap', 'canonical-expected']));
    expect(frontierBridge.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
      BING_FRONTIER_NOINDEX_BRIDGE,
      BING_FRONTIER_CANONICAL_EXPECTED,
    ]));
    expect(frontierBridge.findings.map((item) => item.code)).not.toContain('noindex-in-sitemap');

    const nonBridge = classifyDocument({
      url: `${BASE}/frontiera-noindex/`,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Noindex</title><link rel="canonical" href="${BASE}/frontiera-noindex/"><meta name="robots" content="noindex,follow">`,
    });
    expect(nonBridge.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);

    const sitemapDrift = classifyDocument({
      url: `${BASE}/sitemap-drift/`,
      status: 200,
      scope: 'sitemap',
      html: `<title>Drift</title><link rel="canonical" href="${BASE}/other/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il drift nel controllo SEO completo del sito e mantenere il contratto di crawling.">`,
    });
    const frontierDrift = classifyDocument({
      url: `${BASE}/frontiera-drift/`,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Drift</title><link rel="canonical" href="${BASE}/other/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il drift nel controllo SEO completo del sito e mantenere il contratto di crawling.">`,
    });
    expect(sitemapDrift.findings.map((item) => item.code)).toContain('canonical-drift');
    expect(frontierDrift.findings.map((item) => item.code)).toContain(BING_FRONTIER_CANONICAL_DRIFT);

    for (const status of [301, 404]) {
      const sitemap = classifyDocument({ url: `${BASE}/status-${status}/`, status, scope: 'sitemap', finalUrl: `${BASE}/target/` });
      const frontier = classifyDocument({ url: `${BASE}/frontier-status-${status}/`, status, scope: 'discovered-frontier', finalUrl: `${BASE}/target/` });
      expect(sitemap.findings[0].code).toBe(status === 301 ? 'redirect' : 'http-error');
      expect(frontier.findings[0].code).toBe(status === 301 ? BING_FRONTIER_REDIRECT : BING_FRONTIER_HTTP_ERROR);
    }
  });

  it('recognizes only real standalone redirect stubs without hiding malformed pages', () => {
    const url = `${BASE}/calcola-stipendio/quiz-stipendio/`;
    const target = `${BASE}/calcola-stipendio/`;
    const html = `${REDIRECT_STUB_MARKER}${STANDALONE_REDIRECT_STUB_MARKER}<title>Pagina archiviata</title><meta name="robots" content="noindex,follow"><meta http-equiv="refresh" content="0; url=${target}">`;

    expect(isDeclaredStandaloneRedirectStub({ url, html })).toBe(true);
    const declaredCodes = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html })
      .findings.map((item) => item.code);
    expect(declaredCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(declaredCodes).not.toContain(BING_FRONTIER_NOINDEX);
    expect(declaredCodes).not.toContain('canonical-missing');

    const invalidCases = [
      html.replace(/<meta http-equiv="refresh"[^>]+>/, ''),
      html.replace(`url=${target}`, 'url=https://example.test/outside/'),
      html.replace(`url=${target}`, `url=${BASE}/assets/app.js`),
      html.replace('noindex,follow', 'noindex,nofollow'),
      html.replace(REDIRECT_STUB_MARKER, ''),
      html.replace(STANDALONE_REDIRECT_STUB_MARKER, ''),
      html.replace(`url=${target}`, `url=${url}`),
    ];
    for (const invalidHtml of invalidCases) {
      expect(isDeclaredStandaloneRedirectStub({ url, html: invalidHtml })).toBe(false);
      const codes = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html: invalidHtml })
        .findings.map((item) => item.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).toContain('canonical-missing');
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    }

    expect(isDeclaredStandaloneRedirectStub({
      url: 'https://example.test/legacy/',
      html,
    })).toBe(false);
  });

  it('recognizes the explicit noindex contracts for linked utility pages', () => {
    const cases = [
      {
        url: `${BASE}/de/newsletter-einstellungen/`,
        marker: NEWSLETTER_PREFERENCES_NOINDEX_TARGET_MARKER,
        helper: isDeclaredNewsletterPreferencesTarget,
      },
      {
        url: `${BASE}/embed/currency-widget.html`,
        marker: CURRENCY_WIDGET_NOINDEX_TARGET_MARKER,
        helper: isDeclaredCurrencyWidgetTarget,
      },
      {
        url: `${BASE}/mercato-lavoro-ticino/settimana-13-2026/`,
        marker: JOB_MARKET_SNAPSHOT_NOINDEX_MARKER,
        helper: isDeclaredJobMarketSnapshotTarget,
      },
    ];

    for (const { url, marker, helper } of cases) {
      const html = `${marker}<title>Pagina</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}">`;
      expect(helper({ url, html })).toBe(true);
      const codes = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html })
        .findings.map((item) => item.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX);
      expect(codes).not.toContain('canonical-missing');

      const unmarkedCodes = classifyDocument({
        url,
        status: 200,
        scope: 'discovered-frontier',
        html: html.replace(marker, ''),
      }).findings.map((item) => item.code);
      expect(unmarkedCodes).toContain(BING_FRONTIER_NOINDEX);
      expect(unmarkedCodes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    }

    expect(isNewsletterPreferencesPath(`${BASE}/de/newsletter-einstellungen/`)).toBe(true);
    expect(isNewsletterPreferencesPath(`${BASE}/de/newsletter-einstellungen/token/`)).toBe(false);
  });

  it('recognizes localized below-floor search bridges only in the frontier scope', () => {
    const bridgeHtml = (canonical: string) => `${REDIRECT_STUB_MARKER}<title>Bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il bridge di ricerca nel controllo SEO completo del sito e mantenere il contratto di crawling.">`;
    const cases = [
      {
        url: `${BASE}/cerca-lavoro-svizzera/ricerca-migros-otelfingen/`,
        canonical: `${BASE}/cerca-lavoro-svizzera/`,
      },
      {
        url: `${BASE}/en/find-jobs-switzerland/search-migros-otelfingen/`,
        canonical: `${BASE}/en/find-jobs-switzerland/`,
      },
      {
        url: `${BASE}/de/jobs-in-schweiz/suche-migros-otelfingen/`,
        canonical: `${BASE}/de/jobs-in-schweiz/`,
      },
      {
        url: `${BASE}/fr/trouver-emploi-suisse/recherche-migros-otelfingen/`,
        canonical: `${BASE}/fr/trouver-emploi-suisse/`,
      },
    ];

    for (const { url, canonical } of cases) {
      const frontier = classifyDocument({
        url,
        status: 200,
        scope: 'discovered-frontier',
        html: bridgeHtml(canonical),
      });
      expect(frontier.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
        BING_FRONTIER_NOINDEX_BRIDGE,
        BING_FRONTIER_CANONICAL_EXPECTED,
      ]));
      expect(frontier.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX);
      expect(frontier.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);

      const sitemap = classifyDocument({ url, status: 200, scope: 'sitemap', html: bridgeHtml(canonical) });
      expect(sitemap.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
        'noindex-in-sitemap',
        'canonical-drift',
      ]));
    }
  });

  it('recognizes declared editorial bridges without exempting nearby category or generic-marker drift', () => {
    const bridgeHtml = (canonical: string, marker = JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER) => `${marker}<title>Bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il bridge editoriale nel controllo SEO completo del sito e mantenere il contratto di crawling.">`;
    const declaredCases = [
      {
        url: `${BASE}/cerca-lavoro-appenzello/case-anziani-appenzello/`,
        canonical: `${BASE}/cerca-lavoro-appenzello/`,
      },
      {
        url: `${BASE}/en/find-jobs-appenzell/care-homes-appenzell-jobs/`,
        canonical: `${BASE}/en/find-jobs-appenzell/`,
      },
      {
        url: `${BASE}/de/jobs-in-appenzell/altersheime-appenzell-jobs/`,
        canonical: `${BASE}/de/jobs-in-appenzell/`,
      },
      {
        url: `${BASE}/fr/trouver-emploi-appenzell/maisons-retraite-appenzell/`,
        canonical: `${BASE}/fr/trouver-emploi-appenzell/`,
      },
    ];

    for (const { url, canonical } of declaredCases) {
      const frontier = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html: bridgeHtml(canonical) });
      const frontierCodes = frontier.findings.map((item) => item.code);
      expect(frontierCodes).toEqual(expect.arrayContaining([
        BING_FRONTIER_NOINDEX_BRIDGE,
        BING_FRONTIER_CANONICAL_EXPECTED,
      ]));
      expect(frontierCodes).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);

      const sitemap = classifyDocument({ url, status: 200, scope: 'sitemap', html: bridgeHtml(canonical) });
      expect(sitemap.findings.map((item) => item.code)).toEqual(expect.arrayContaining([
        'noindex-in-sitemap',
        'canonical-drift',
      ]));
    }

    const nearbyUndeclared = [
      {
        url: `${BASE}/cerca-lavoro-appenzello/case-anziani-appenzello/`,
        canonical: `${BASE}/cerca-lavoro-appenzello/`,
        html: bridgeHtml(`${BASE}/cerca-lavoro-appenzello/`, REDIRECT_STUB_MARKER),
      },
      {
        url: `${BASE}/cerca-lavoro-appenzello/categoria-informatica/`,
        canonical: `${BASE}/cerca-lavoro-ticino/categoria-informatica/`,
        html: bridgeHtml(`${BASE}/cerca-lavoro-ticino/categoria-informatica/`),
      },
    ];
    for (const item of nearbyUndeclared) {
      const codes = classifyDocument({
        url: item.url,
        status: 200,
        scope: 'discovered-frontier',
        html: item.html,
      }).findings.map((finding) => finding.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(codes).not.toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    }
  });

  it('recognizes explicitly marked self-canonical company-canton bridges only in the frontier scope', () => {
    const bridgeHtml = (canonical: string) => `${COMPANY_CANTON_NOINDEX_BRIDGE_MARKER}<title>Company bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il bridge azienda-cantone nel controllo SEO completo del sito e mantenere il contratto di crawling.">`;
    const cases = [
      `${BASE}/cerca-lavoro-appenzello/azienda-activ-fitness/`,
      `${BASE}/en/find-jobs-geneva/company-activ-fitness/`,
      `${BASE}/de/jobs-in-zurich/unternehmen-activ-fitness/`,
      `${BASE}/fr/trouver-emploi-geneva/entreprise-activ-fitness/`,
    ];

    for (const url of cases) {
      const frontier = classifyDocument({
        url,
        status: 200,
        scope: 'discovered-frontier',
        html: bridgeHtml(url),
      });
      const codes = frontier.findings.map((item) => item.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX);
      expect(codes).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);

      const sitemap = classifyDocument({ url, status: 200, scope: 'sitemap', html: bridgeHtml(url) });
      expect(sitemap.findings.map((item) => item.code)).toContain('noindex-in-sitemap');
    }
  });

  it('recognizes only marked self-canonical health-facility bridges', () => {
    const bridgeHtml = (
      canonical: string,
      marker = REDIRECT_STUB_MARKER,
    ) => `${marker}<title>Health facility bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il bridge della struttura sanitaria nel controllo SEO completo del sito e mantenere il contratto di crawling."/>`;
    const validCases = [
      `${BASE}/strutture-sanitarie/clinique-la-source/`,
      `${BASE}/en/healthcare-facilities/clinique-la-source/`,
      `${BASE}/de/gesundheitseinrichtungen/merian-iselin/`,
      `${BASE}/fr/etablissements-sante/institution-lavigny/`,
    ];

    for (const url of validCases) {
      expect(isHealthFacilityDetailPath(url)).toBe(true);
      expect(isDeclaredHealthFacilityBridge({ url, canonical: url, html: bridgeHtml(url) })).toBe(true);
      const frontier = classifyDocument({
        url,
        status: 200,
        scope: 'discovered-frontier',
        html: bridgeHtml(url),
      });
      const frontierCodes = frontier.findings.map((item) => item.code);
      expect(frontierCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(frontierCodes).not.toContain(BING_FRONTIER_NOINDEX);
      expect(frontierCodes).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);

      const sitemapCodes = classifyDocument({ url, status: 200, scope: 'sitemap', html: bridgeHtml(url) })
        .findings.map((item) => item.code);
      expect(sitemapCodes).toContain('noindex-in-sitemap');
    }

    const invalidCases = [
      `${BASE}/strutture-sanitarie/`,
      `${BASE}/strutture-sanitarie/clinique-la-source/details/`,
      `${BASE}/en/strutture-sanitarie/clinique-la-source/`,
      `${BASE}/strutture-sanitarie/definitely-not-a-facility/`,
      `${BASE}/strutture-sanitarie/clinique-la-source/`,
    ];
    for (const url of invalidCases) {
      const html = url.endsWith('/clinique-la-source/') && !url.includes('/en/strutture-')
        ? bridgeHtml(url, '<!--COPIED_HEALTH_FACILITY_MARKER-->')
        : bridgeHtml(url);
      const codes = classifyDocument({
        url,
        status: 200,
        scope: 'discovered-frontier',
        html,
      }).findings.map((item) => item.code);
      expect(isDeclaredHealthFacilityBridge({ url, canonical: url, html })).toBe(false);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    }
  });

  it('recognizes only exact marked historical weekly-employers archives', () => {
    const url = `${BASE}/en/companies-hiring/lugano/week-16-2025/`;
    const archiveHtml = `${WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER}<title>Companies hiring in Lugano</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare l’archivio weekly-employers nel controllo SEO completo del sito e mantenere il contratto di crawling.">`;
    const frontier = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html: archiveHtml });
    const frontierCodes = frontier.findings.map((item) => item.code);
    expect(frontierCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(frontierCodes).not.toContain(BING_FRONTIER_NOINDEX);

    const sitemap = classifyDocument({ url, status: 200, scope: 'sitemap', html: archiveHtml });
    expect(sitemap.findings.map((item) => item.code)).toContain('noindex-in-sitemap');

    const invalidCases = [
      { url: `${BASE}/en/companies-hiring/lugano/current-week/`, canonical: `${BASE}/en/companies-hiring/lugano/current-week/` },
      { url: `${BASE}/en/companies-hiring/lugano/week-16-2025/details/`, canonical: `${BASE}/en/companies-hiring/lugano/week-16-2025/details/` },
      { url: `${BASE}/en/companies-hiring/lugano/settimana-16-2025/`, canonical: `${BASE}/en/companies-hiring/lugano/settimana-16-2025/` },
      { url, canonical: `${BASE}/en/companies-hiring/` },
    ];
    for (const item of invalidCases) {
      const codes = classifyDocument({
        url: item.url,
        status: 200,
        scope: 'discovered-frontier',
        html: `${WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER}<title>Archive</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${item.canonical}">`,
      }).findings.map((finding) => finding.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    }
  });

  it('keeps an unmarked, nested, or drifting company route actionable', () => {
    const url = `${BASE}/cerca-lavoro-appenzello/azienda-activ-fitness/`;
    const marked = `${COMPANY_CANTON_NOINDEX_BRIDGE_MARKER}<title>Company bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}">`;
    const cases = [
      { url, html: '<title>Company bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="' + url + '">' },
      { url: `${url}details/`, html: marked.replace(`href="${url}"`, `href="${url}details/"`) },
      { url, html: marked.replace(`href="${url}"`, `href="${BASE}/cerca-lavoro-appenzello/"`) },
    ];

    for (const item of cases) {
      const codes = classifyDocument({
        url: item.url,
        status: 200,
        scope: 'discovered-frontier',
        html: item.html,
      }).findings.map((finding) => finding.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    }
  });

  it('recognizes only declared single-segment job-detail targets', () => {
    const detailUrl = `${BASE}/en/find-jobs-geneva/job-slug/`;
    const markerHtml = `${JOB_BOARD_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`;

    expect(isJobBoardDetailPath(detailUrl)).toBe(true);
    expect(isDeclaredJobBoardTarget({ url: detailUrl, html: markerHtml })).toBe(true);
    expect(isJobBoardDetailPath(`${BASE}/en/find-jobs-geneva/`)).toBe(false);
    expect(isJobBoardDetailPath(`${BASE}/en/find-jobs-geneva/job-slug/details/`)).toBe(false);
    expect(isDeclaredJobBoardTarget({ url: detailUrl, html: '<meta name="robots" content="noindex,follow">' })).toBe(false);
  });

  it('recognizes only marked pharmacy noindex targets on pharmacy routes', () => {
    const routes = [
      `${BASE}/farmacie/ticino/lugano/`,
      `${BASE}/fr/pharmacies-de-garde/semaine/2026-09-14/`,
      `${BASE}/de/apotheken/ticino/lugano/`,
    ];
    for (const url of routes) {
      const marked = `${PHARMACY_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`;
      expect(isDeclaredPharmacyTarget({ url, html: marked })).toBe(true);
      expect(isDeclaredPharmacyTarget({ url, html: '<meta name="robots" content="noindex,follow">' })).toBe(false);
    }
    expect(isDeclaredPharmacyTarget({
      url: `${BASE}/farmacie/ticino/lugano/`,
      html: `${PHARMACY_NOINDEX_TARGET_MARKER}<meta name="robots" content="index,follow">`,
    })).toBe(true);
    expect(isDeclaredPharmacyTarget({
      url: `${BASE}/en/find-jobs-geneva/lugano/`,
      html: `${PHARMACY_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`,
    })).toBe(false);
  });

  it('keeps canonical Ticino pharmacy article links on the T0→T9 frontier', async () => {
    const articleUrl = `${BASE}/articoli-frontaliere/farmacie-turno-ticino-guida/`;
    const pharmacyUrl = `${BASE}/de/apotheken/ticino/`;
    const articleTemplate = BING_TEMPLATE_TABLE.findIndex(({ id }) => id === 'article-pages');
    const pharmacyTemplate = BING_TEMPLATE_TABLE.findIndex(({ id }) => id === 'pharmacy-pages');
    const articleHtml = `<title>Farmacie del Ticino</title><link rel="canonical" href="${articleUrl}"><meta name="description" content="Una guida aggiornata alle farmacie del Ticino e ai percorsi ufficiali per consultare indirizzi e servizi."><a href="${pharmacyUrl}">Directory del Ticino</a>`;
    const frontierHtml = `<title>Apotheken im Tessin</title><link rel="canonical" href="${pharmacyUrl}"><meta name="description" content="Das offizielle Verzeichnis der Apotheken im Tessin mit dem kanonischen Weg für die weitere Suche.">`;

    const articleReport = await crawlPartition({
      manifest: { kind: 'sitemap', baseUrl: BASE, urls: [articleUrl] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => new Response(
        String(url) === articleUrl ? articleHtml : '',
        { status: String(url) === articleUrl ? 200 : 404, headers: { 'content-type': 'text/html' } },
      ),
    });

    expect(articleTemplate).toBeGreaterThanOrEqual(0);
    expect(pharmacyTemplate).toBeGreaterThanOrEqual(0);
    expect(templateIndexFor(articleUrl)).toBe(articleTemplate);
    expect(templateIndexFor(pharmacyUrl)).toBe(pharmacyTemplate);
    expect(articleReport.discoveredOutOfSitemap).toEqual([pharmacyUrl]);
    expect(articleReport.discoveredReferrers).toEqual([[[0, articleTemplate]]]);

    const frontierReport = await crawlPartition({
      manifest: { kind: 'discovered-frontier', baseUrl: BASE, urls: [pharmacyUrl] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => new Response(
        String(url) === pharmacyUrl ? frontierHtml : '',
        { status: String(url) === pharmacyUrl ? 200 : 404, headers: { 'content-type': 'text/html' } },
      ),
    });

    expect(frontierReport.codeCounts[BING_FRONTIER_HTTP_ERROR] ?? 0).toBe(0);
  });

  it('recognizes only marked event-detail noindex targets on strict event routes', () => {
    const detailUrl = `${BASE}/en/events/ticino/lugano/event-slug-2026-10-01/`;
    const markerHtml = `${EVENT_DETAIL_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`;

    expect(isEventDetailPath(detailUrl)).toBe(true);
    expect(isDeclaredEventDetailTarget({ url: detailUrl, html: markerHtml })).toBe(true);
    expect(isDeclaredEventDetailTarget({
      url: detailUrl,
      html: `${EVENT_ARCHIVE_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`,
    })).toBe(false);
    expect(isEventDetailPath(`${BASE}/en/events/ticino/lugano/archive/`)).toBe(false);
    expect(isEventDetailPath(`${BASE}/en/events/ticino/lugano/event-slug/extra/`)).toBe(false);
  });

  it('keeps an undeclared event-detail noindex actionable and preserves canonical drift', () => {
    const url = `${BASE}/en/events/ticino/lugano/event-slug-2026-10-01/`;
    const undeclared = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Event</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}">`,
    });
    const undeclaredCodes = undeclared.findings.map((item) => item.code);
    expect(undeclaredCodes).toContain(BING_FRONTIER_NOINDEX);
    expect(undeclaredCodes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);

    const drift = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: `${EVENT_DETAIL_NOINDEX_TARGET_MARKER}<title>Event</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${BASE}/eventi/ticino/altro/">`,
    });
    const driftCodes = drift.findings.map((item) => item.code);
    expect(driftCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(driftCodes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
  });

  it('recognizes only marked deep pagination targets and keeps nearby pages actionable', () => {
    const url = `${BASE}/cerca-lavoro-ticino/ricerca/page-11/`;
    const marked = `${PAGINATION_NOINDEX_TARGET_MARKER}<title>Ricerca</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina profonda di ricerca nel controllo SEO completo del sito e mantenere il contratto di crawling.">`;

    expect(isDeclaredPaginationTarget({ url, html: marked })).toBe(true);
    expect(isDeclaredPaginationTarget({ url: `${BASE}/cerca-lavoro-ticino/ricerca/page-10/`, html: marked })).toBe(false);
    expect(isDeclaredPaginationTarget({ url, html: marked.replace(PAGINATION_NOINDEX_TARGET_MARKER, '') })).toBe(false);
    expect(isDeclaredPaginationTarget({ url: `${BASE}/cerca-lavoro-ticino/ricerca/page-11/details/`, html: marked })).toBe(false);

    const declared = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html: marked });
    const declaredCodes = declared.findings.map((item) => item.code);
    expect(declaredCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(declaredCodes).not.toContain(BING_FRONTIER_NOINDEX);

    const nofollow = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: marked.replace('noindex,follow', 'noindex,nofollow'),
    });
    expect(nofollow.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);
    expect(nofollow.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);

    const drift = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: marked.replace(`href="${url}"`, `href="${BASE}/articoli-frontaliere/other/"`),
    });
    expect(drift.findings.map((item) => item.code)).toContain(BING_FRONTIER_CANONICAL_DRIFT);

    const unmarked = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: marked.replace(PAGINATION_NOINDEX_TARGET_MARKER, ''),
    });
    expect(unmarked.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);
    expect(unmarked.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);

    const pageInsideIndexableWindow = `${BASE}/cerca-lavoro-ticino/ricerca/page-10/`;
    const pageInsideIndexableWindowCodes = classifyDocument({
      url: pageInsideIndexableWindow,
      status: 200,
      scope: 'discovered-frontier',
      html: marked.replaceAll(url, pageInsideIndexableWindow),
    }).findings.map((item) => item.code);
    expect(pageInsideIndexableWindowCodes).toContain(BING_FRONTIER_NOINDEX);
    expect(pageInsideIndexableWindowCodes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);

    const topicUrl = `${BASE}/articoli-frontaliere/argomenti/tasse-e-imposte/page-11/`;
    const topicMarked = `${PAGINATION_NOINDEX_TARGET_MARKER}<title>Tasse e imposte</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${topicUrl}">`;
    expect(isDeclaredPaginationTarget({ url: topicUrl, html: topicMarked })).toBe(true);
    expect(isDeclaredPaginationTarget({
      url: topicUrl.replace('/page-11/', '/page-10/'),
      html: topicMarked,
    })).toBe(false);
    const topicCodes = classifyDocument({
      url: topicUrl,
      status: 200,
      scope: 'discovered-frontier',
      html: topicMarked,
    }).findings.map((item) => item.code);
    expect(topicCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(topicCodes).not.toContain(BING_FRONTIER_NOINDEX);

    const fuelUrl = `${BASE}/prezzi-benzina/stazioni-italia/page-11/`;
    const fuelMarked = `${PAGINATION_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow"><link rel="canonical" href="${fuelUrl}">`;
    expect(isDeclaredPaginationTarget({ url: fuelUrl, html: fuelMarked })).toBe(true);
    expect(isDeclaredPaginationTarget({
      url: fuelUrl.replace('/page-11/', '/page-10/'),
      html: fuelMarked,
    })).toBe(false);

    const redirectCodes = classifyDocument({
      url,
      status: 301,
      finalUrl: `${BASE}/cerca-lavoro-ticino/ricerca/`,
      scope: 'discovered-frontier',
      html: marked,
    }).findings.map((item) => item.code);
    expect(redirectCodes).toContain(BING_FRONTIER_REDIRECT);
    expect(redirectCodes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
  });

  it('recognizes only marked plate-auction detail targets', () => {
    const markerHtml = `${PLATE_AUCTION_NOINDEX_TARGET_MARKER}<meta name="robots" content="noindex,follow">`;
    const detailUrls = [
      `${BASE}/aste-targhe-svizzera/sciaffusa-sh/sh21212/`,
      `${BASE}/en/swiss-plate-auctions/schaffhausen-sh/sh21212-moto/`,
      `${BASE}/de/schweizer-nummernschildauktionen/schaffhausen-sh/sh21212-rimorchio/`,
      `${BASE}/fr/encheres-plaques-suisses/schaffhouse-sh/sh21212-altro/`,
    ];

    for (const url of detailUrls) {
      expect(isPlateAuctionDetailPath(url)).toBe(true);
      expect(isDeclaredPlateAuctionTarget({ url, html: markerHtml })).toBe(true);
      expect(isDeclaredPlateAuctionTarget({ url, html: '<meta name="robots" content="noindex,follow">' })).toBe(false);
    }

    const nearbyUrls = [
      `${BASE}/aste-targhe-svizzera/sciaffusa-sh/`,
      `${BASE}/en/swiss-plate-auctions/schaffhausen-sh/catalogue/`,
      `${BASE}/de/schweizer-nummernschildauktionen/schaffhausen-sh/seite-2/`,
      `${BASE}/fr/encheres-plaques-suisses/schaffhouse-sh/zh21212/`,
      `${BASE}/fr/encheres-plaques-suisses/schaffhouse-sh/sh21212/details/`,
    ];
    for (const url of nearbyUrls) {
      expect(isPlateAuctionDetailPath(url)).toBe(false);
      expect(isDeclaredPlateAuctionTarget({ url, html: markerHtml })).toBe(false);
    }
  });

  it('keeps undeclared and nearby plate-auction noindex routes actionable', () => {
    const detailUrl = `${BASE}/en/swiss-plate-auctions/schaffhausen-sh/sh21212/`;
    const nearbyUrl = `${BASE}/en/swiss-plate-auctions/schaffhausen-sh/catalogue/`;
    const html = (marker = '') => `${marker}<title>Plate auction</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="URL">`;

    const declared = classifyDocument({
      url: detailUrl,
      status: 200,
      scope: 'discovered-frontier',
      html: html(PLATE_AUCTION_NOINDEX_TARGET_MARKER).replace('URL', detailUrl),
    });
    expect(declared.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(declared.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX);

    const undeclared = classifyDocument({
      url: detailUrl,
      status: 200,
      scope: 'discovered-frontier',
      html: html().replace('URL', detailUrl),
    });
    expect(undeclared.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);
    expect(undeclared.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);

    const nearby = classifyDocument({
      url: nearbyUrl,
      status: 200,
      scope: 'discovered-frontier',
      html: html(PLATE_AUCTION_NOINDEX_TARGET_MARKER).replace('URL', nearbyUrl),
    });
    expect(nearby.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);
    expect(nearby.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
  });

  describe('declared article and national-search noindex targets', () => {
    const LOCALE_PREFIX = { it: '', en: '/en', de: '/de', fr: '/fr' } as const;
    const LOCALES = ['it', 'en', 'de', 'fr'] as const;
    const page = (marker: string, canonical: string, robots = 'noindex,follow') =>
      `<title>Pagina</title><meta name="robots" content="${robots}">${marker}<link rel="canonical" href="${canonical}">`;
    const frontierCodes = (url: string, html: string, scope = 'discovered-frontier') =>
      classifyDocument({ url, status: 200, scope, html }).findings.map((item) => item.code);

    const articleUrls = SITE_RENDERED_ARTICLE_SECTIONS.flatMap((section) =>
      LOCALES.map((locale) => `${BASE}${LOCALE_PREFIX[locale]}/${section.indexSlug[locale]}/adv-varese-trieste-basket/`));
    const searchUrls = [
      `${BASE}/cerca-lavoro-svizzera/ricerca-bambini-zurich/`,
      `${BASE}/en/find-jobs-switzerland/search-nurse-basel/`,
      `${BASE}/de/jobs-in-schweiz/suche-auch-sion/`,
      `${BASE}/fr/trouver-emploi-suisse/recherche-etes-basel/`,
    ];

    it('accepts a marked article detail in both sections and every locale', () => {
      expect(articleUrls).toHaveLength(8);
      for (const url of articleUrls) {
        expect(isDeclaredArticleTarget({ url, html: ARTICLE_NOINDEX_TARGET_MARKER }), url).toBe(true);
        const codes = frontierCodes(url, page(ARTICLE_NOINDEX_TARGET_MARKER, url));
        expect(codes, url).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
        expect(codes, url).not.toContain(BING_FRONTIER_NOINDEX);
      }
    });

    it('accepts a marked national search page in every locale', () => {
      for (const url of searchUrls) {
        expect(isDeclaredSearchClusterTarget({ url, html: SEARCH_CLUSTER_NOINDEX_TARGET_MARKER }), url).toBe(true);
        const codes = frontierCodes(url, page(SEARCH_CLUSTER_NOINDEX_TARGET_MARKER, url));
        expect(codes, url).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
        expect(codes, url).not.toContain(BING_FRONTIER_NOINDEX);
      }
    });

    it('keeps the same routes actionable without their own marker', () => {
      for (const [urls, foreignMarker] of [
        [articleUrls, SEARCH_CLUSTER_NOINDEX_TARGET_MARKER],
        [searchUrls, ARTICLE_NOINDEX_TARGET_MARKER],
      ] as const) {
        for (const url of urls) {
          for (const marker of ['', foreignMarker]) {
            const codes = frontierCodes(url, page(marker, url));
            expect(codes, url).toContain(BING_FRONTIER_NOINDEX);
            expect(codes, url).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
          }
        }
      }
    });

    it('keeps a marked article hub, archive, topic index or nested route actionable', () => {
      const archives = [
        ...LOCALES.map((locale) => HUB_SLUGS[locale].articlesAll),
        ...Object.values(svizzeraArticlesArchiveBasePaths()),
      ];
      const nearby = [
        ...archives,
        ...TOPIC_INDEX_CANONICAL_PATHS,
        ...SITE_RENDERED_ARTICLE_SECTIONS.flatMap((section) => LOCALES.map((locale) =>
          `${LOCALE_PREFIX[locale]}/${section.indexSlug[locale]}/`)),
        '/articoli-frontaliere/adv-varese-trieste-basket/dettagli/',
        // The section slug belongs to another locale prefix.
        '/en/articoli-frontaliere/adv-varese-trieste-basket/',
        '/cross-border-articles/adv-varese-trieste-basket/',
        '/cerca-lavoro-svizzera/adv-varese-trieste-basket/',
        '/guida-frontaliere/adv-varese-trieste-basket/',
      ].map((pathname) => `${BASE}${pathname}`);
      expect(archives).toHaveLength(8);
      for (const url of [...nearby, 'https://example.com/articoli-frontaliere/adv-varese-trieste-basket/']) {
        expect(isArticleDetailPath(url), url).toBe(false);
        expect(isDeclaredArticleTarget({ url, html: ARTICLE_NOINDEX_TARGET_MARKER }), url).toBe(false);
      }
      for (const url of nearby) {
        expect(frontierCodes(url, page(ARTICLE_NOINDEX_TARGET_MARKER, url)), url).toContain(BING_FRONTIER_NOINDEX);
      }
    });

    it('keeps a marked search page outside the national one-segment route actionable', () => {
      const nearby = [
        '/cerca-lavoro-svizzera/',
        '/cerca-lavoro-svizzera/ricerca/',
        '/cerca-lavoro-svizzera/ricerca-/',
        '/cerca-lavoro-svizzera/infermiere-ospedale-lugano/',
        '/cerca-lavoro-svizzera/ricerca-bambini-zurich/dettagli/',
        // Per-canton copies have their own mirror contract.
        '/cerca-lavoro-ticino/ricerca-bambini-zurich/',
        // Search prefix of another locale.
        '/en/find-jobs-switzerland/ricerca-bambini-zurich/',
        '/articoli-frontaliere/ricerca-bambini-zurich/',
      ].map((pathname) => `${BASE}${pathname}`);
      for (const url of [...nearby, 'https://example.com/cerca-lavoro-svizzera/ricerca-bambini-zurich/']) {
        expect(isDeclaredSearchClusterTarget({ url, html: SEARCH_CLUSTER_NOINDEX_TARGET_MARKER }), url).toBe(false);
      }
      for (const url of nearby) {
        expect(frontierCodes(url, page(SEARCH_CLUSTER_NOINDEX_TARGET_MARKER, url)), url).toContain(BING_FRONTIER_NOINDEX);
      }
    });

    it('never hides nofollow, canonical drift or a sitemap copy', () => {
      for (const [url, marker] of [
        [articleUrls[0], ARTICLE_NOINDEX_TARGET_MARKER],
        [searchUrls[0], SEARCH_CLUSTER_NOINDEX_TARGET_MARKER],
      ] as const) {
        expect(frontierCodes(url, page(marker, url, 'noindex,nofollow'))).toContain(BING_FRONTIER_NOINDEX);
        expect(frontierCodes(url, page(marker, `${BASE}/altra-pagina/`))).toContain(BING_FRONTIER_CANONICAL_DRIFT);
        expect(frontierCodes(url, page(marker, url), 'sitemap')).toContain('noindex-in-sitemap');
      }
    });
  });

  it('keeps an undeclared job-detail noindex target actionable', () => {
    const url = `${BASE}/en/find-jobs-geneva/job-slug/`;
    const result = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Job</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${url}">`,
    });
    const codes = result.findings.map((item) => item.code);
    expect(codes).toContain(BING_FRONTIER_NOINDEX);
    expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
  });

  it('does not let a declared job target hide canonical drift', () => {
    const url = `${BASE}/en/find-jobs-geneva/job-slug/`;
    const result = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: `${JOB_BOARD_NOINDEX_TARGET_MARKER}<title>Job</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${BASE}/articoli-frontaliere/other/">`,
    });
    const codes = result.findings.map((item) => item.code);
    expect(codes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
    expect(codes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
  });

  it('does not infer a search bridge from a loose slug or canonical shape', () => {
    const bridgeMarkerHtml = (canonical: string) => `${REDIRECT_STUB_MARKER}<title>Bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}">`;
    const cases = [
      {
        url: `${BASE}/en/find-jobs-switzerland/ricerca-migros/`,
        canonical: `${BASE}/en/find-jobs-switzerland/`,
        html: bridgeMarkerHtml(`${BASE}/en/find-jobs-switzerland/`),
      },
      {
        url: `${BASE}/en/find-jobs-switzerland/search-migros/details/`,
        canonical: `${BASE}/en/find-jobs-switzerland/`,
        html: bridgeMarkerHtml(`${BASE}/en/find-jobs-switzerland/`),
      },
      {
        url: `${BASE}/en/find-jobs-switzerland/search-migros/`,
        canonical: `${BASE}/en/find-jobs-geneva/other/`,
        html: bridgeMarkerHtml(`${BASE}/en/find-jobs-geneva/other/`),
      },
      {
        url: `${BASE}/en/find-jobs-switzerland/search-migros/`,
        canonical: `${BASE}/en/find-jobs-switzerland/`,
        html: bridgeMarkerHtml(`${BASE}/en/find-jobs-switzerland/`),
        scope: 'sitemap',
      },
    ];

    for (const { url, canonical, html, scope = 'discovered-frontier' } of cases) {
      const result = classifyDocument({ url, status: 200, scope, html });
      const codes = result.findings.map((item) => item.code);
      expect(codes).toContain(scope === 'sitemap' ? 'noindex-in-sitemap' : BING_FRONTIER_NOINDEX);
      expect(codes).toContain(scope === 'sitemap' ? 'canonical-drift' : BING_FRONTIER_CANONICAL_DRIFT);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(codes).not.toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    }
  });

  it('keeps cross-canton search canonicals actionable in the frontier', () => {
    const url = `${BASE}/cerca-lavoro-ticino/ricerca-lugano/`;
    const canonical = `${BASE}/cerca-lavoro-zurigo/`;
    const result = classifyDocument({
      url,
      status: 200,
      scope: 'discovered-frontier',
      html: `${REDIRECT_STUB_MARKER}<title>Bridge</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${canonical}">`,
    });
    const codes = result.findings.map((item) => item.code);

    expect(codes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
    expect(codes).not.toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
  });

  it('recognizes only exact declared related-search mirrors in the frontier', () => {
    const mirrorHtml = (
      canonical: string,
      marker = RELATED_SEARCH_MIRROR_MARKER,
      robots = 'index,follow',
    ) => `${marker}<title>Mirror</title><meta name="robots" content="${robots}"><link rel="canonical" href="${canonical}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare il mirror related-search nel controllo SEO completo e mantenere il contratto di crawling.">`;
    const validCases = [
      {
        url: `${BASE}/cerca-lavoro-ticino/ricerca-lugano/`,
        canonical: `${BASE}/cerca-lavoro-svizzera/ricerca-lugano/`,
        robots: 'noindex,follow',
      },
      {
        url: `${BASE}/en/find-jobs-geneva/search-geneva/`,
        canonical: `${BASE}/en/find-jobs-switzerland/search-geneva/`,
      },
      {
        url: `${BASE}/de/jobs-in-zurich/suche-zurich/`,
        canonical: `${BASE}/de/jobs-in-schweiz/suche-zurich/`,
      },
      {
        url: `${BASE}/fr/trouver-emploi-geneva/recherche-geneva/`,
        canonical: `${BASE}/fr/trouver-emploi-suisse/recherche-geneva/`,
      },
    ];

    for (const { url, canonical, robots } of validCases) {
      const frontier = classifyDocument({ url, status: 200, scope: 'discovered-frontier', html: mirrorHtml(canonical, RELATED_SEARCH_MIRROR_MARKER, robots) });
      const frontierCodes = frontier.findings.map((finding) => finding.code);
      expect(frontierCodes).toContain(BING_FRONTIER_CANONICAL_EXPECTED);
      expect(frontierCodes).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);
      if (robots === 'noindex,follow') {
        expect(frontierCodes).toContain(BING_FRONTIER_NOINDEX_BRIDGE);
        expect(frontierCodes).not.toContain(BING_FRONTIER_NOINDEX);
      } else {
        expect(frontierCodes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
        expect(frontierCodes).not.toContain(BING_FRONTIER_NOINDEX);
      }

      const sitemap = classifyDocument({ url, status: 200, scope: 'sitemap', html: mirrorHtml(canonical, RELATED_SEARCH_MIRROR_MARKER, robots) });
      const sitemapCodes = sitemap.findings.map((finding) => finding.code);
      expect(sitemapCodes).toContain('canonical-drift');
      if (robots === 'noindex,follow') expect(sitemapCodes).toContain('noindex-in-sitemap');
    }

    const invalidCases = [
      {
        // The old generic marker cannot authorize a mirror by itself.
        url: `${BASE}/cerca-lavoro-ticino/ricerca-lugano/`,
        canonical: `${BASE}/cerca-lavoro-svizzera/ricerca-lugano/`,
        html: mirrorHtml(`${BASE}/cerca-lavoro-svizzera/ricerca-lugano/`, REDIRECT_STUB_MARKER, 'noindex,follow'),
      },
      {
        // A dedicated marker must not waive a cross-canton destination.
        url: `${BASE}/cerca-lavoro-ticino/ricerca-lugano/`,
        canonical: `${BASE}/cerca-lavoro-zurigo/ricerca-lugano/`,
        html: mirrorHtml(`${BASE}/cerca-lavoro-zurigo/ricerca-lugano/`, RELATED_SEARCH_MIRROR_MARKER, 'noindex,follow'),
      },
      {
        // The aggregate target must preserve the exact search slug.
        url: `${BASE}/cerca-lavoro-ticino/ricerca-lugano/`,
        canonical: `${BASE}/cerca-lavoro-svizzera/ricerca-mendrisio/`,
        html: mirrorHtml(`${BASE}/cerca-lavoro-svizzera/ricerca-mendrisio/`, RELATED_SEARCH_MIRROR_MARKER, 'noindex,follow'),
      },
    ];

    for (const item of invalidCases) {
      const codes = classifyDocument({
        url: item.url,
        status: 200,
        scope: 'discovered-frontier',
        html: item.html,
      }).findings.map((finding) => finding.code);
      expect(codes).toContain(BING_FRONTIER_NOINDEX);
      expect(codes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
      expect(codes).not.toContain(BING_FRONTIER_NOINDEX_BRIDGE);
      expect(codes).not.toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    }
  });

  it('recognizes only marked event migration bridges with a current event-detail target', () => {
    const source = `${BASE}/eventi/ticino/lugano/vecchio-evento-2026-09-26/`;
    const canonical = `${BASE}/eventi/ticino/lugano/evento-2026-09-27/`;
    const description = 'Una descrizione sufficientemente lunga per rappresentare il bridge di migrazione evento nel controllo SEO completo del sito e mantenere il contratto di crawling.';
    const bridgeHtml = (target: string, marker = EVENT_SLUG_MIGRATION_BRIDGE_MARKER, robots = 'index,follow') => `${marker}<title>Event migration bridge</title><meta name="robots" content="${robots}"><link rel="canonical" href="${target}"><meta name="description" content="${description}">`;

    const frontier = classifyDocument({
      url: source,
      status: 200,
      scope: 'discovered-frontier',
      html: bridgeHtml(canonical),
    });
    const frontierCodes = frontier.findings.map((item) => item.code);
    expect(isDeclaredEventMigrationBridge({ url: source, canonical, html: bridgeHtml(canonical) })).toBe(true);
    expect(frontierCodes).toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    expect(frontierCodes).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);

    const sitemap = classifyDocument({ url: source, status: 200, scope: 'sitemap', html: bridgeHtml(canonical) });
    expect(sitemap.findings.map((item) => item.code)).toContain('canonical-drift');

    const undeclared = classifyDocument({
      url: source,
      status: 200,
      scope: 'discovered-frontier',
      html: bridgeHtml(canonical, REDIRECT_STUB_MARKER),
    });
    expect(undeclared.findings.map((item) => item.code)).toContain(BING_FRONTIER_CANONICAL_DRIFT);

    const invalidTargets = [
      `${BASE}/eventi/ticino/lugano/`,
      `${BASE}/en/events/ticino/lugano/event-2026-09-27/`,
    ];
    for (const target of invalidTargets) {
      const result = classifyDocument({
        url: source,
        status: 200,
        scope: 'discovered-frontier',
        html: bridgeHtml(target),
      });
      const codes = result.findings.map((item) => item.code);
      expect(codes).toContain(BING_FRONTIER_CANONICAL_DRIFT);
      expect(codes).not.toContain(BING_FRONTIER_CANONICAL_EXPECTED);
    }

    const noindex = classifyDocument({
      url: source,
      status: 200,
      scope: 'discovered-frontier',
      html: bridgeHtml(canonical, EVENT_SLUG_MIGRATION_BRIDGE_MARKER, 'noindex,follow'),
    });
    expect(noindex.findings.map((item) => item.code)).toContain(BING_FRONTIER_NOINDEX);
    expect(noindex.findings.map((item) => item.code)).toContain(BING_FRONTIER_CANONICAL_DRIFT);
  });

  it('keeps expected canonical consolidations out of the actionable issue body', () => {
    const expectedUrl = `${BASE}/blog/vecchio-slug/`;
    const driftUrl = `${BASE}/blog/old/`;
    const report = {
      schemaVersion: 1,
      baseUrl: BASE,
      manifestCount: 2,
      partition: 0,
      partitions: 1,
      partitionTotal: 2,
      checkedCount: 2,
      codeCounts: { 'canonical-expected': 1, 'canonical-drift': 1 },
      statusCounts: { 200: 2 },
      folderStats: {
        '/blog/': {
          checked: 2,
          statuses: { 200: 2 },
          findings: { 'canonical-expected': 1, 'canonical-drift': 1 },
        },
      },
      findings: [
        {
          code: 'canonical-expected',
          url: expectedUrl,
          root: '/blog/',
          status: 200,
          detail: 'canonical consolidato (previous-slug-bridge)',
        },
        {
          code: 'canonical-drift',
          url: driftUrl,
          root: '/blog/',
          status: 200,
          detail: 'canonical diverso',
        },
      ],
      discoveredOutOfSitemap: [],
    };

    const summary = aggregateCrawlReports([report], { manifestCount: 2, sitemapCount: 1, baseUrl: BASE });
    const issueBody = buildIssueBody(summary);
    expect(summary.actionableCount).toBe(1);
    expect(issueBody).toContain('### canonical-drift (1)');
    expect(issueBody).not.toContain('### canonical-expected');
    expect(issueBody).toContain('| `canonical-expected` | informativo | 1 |');
    expect(issueBody).toContain('| `/blog/` | 2 | 0 | 1 |');
  });

  it('does not match SEO attributes inside other attribute names or values', () => {
    const metaInputs = [
      '<meta data-name=robots data-content=noindex>',
      '<meta data="name=robots content=noindex">',
    ];

    for (const meta of metaInputs) {
      const result = classifyDocument({
        url: `${BASE}/attribute-guard/`,
        status: 200,
        html: `<link rel=canonical href=${BASE}/attribute-guard/>${meta}`,
      });
      expect(result.findings.map((item) => item.code)).not.toContain('noindex-in-sitemap');
    }

    expect(extractInternalLinks(`<a data-href=/fake>fake</a>`, `${BASE}/`, BASE)).toEqual([]);
  });

  it('retries transient 5xx responses and does not apply HTML findings to PDFs', async () => {
    let calls = 0;
    const report = await crawlPartition({
      manifest: { baseUrl: BASE, urls: [`${BASE}/guide.pdf`] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 1,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return new Response('', { status: 503 });
        return new Response('%PDF-1.3', { status: 200, headers: { 'content-type': 'application/pdf' } });
      },
    });

    expect(calls).toBe(2);
    expect(report.findings).toEqual([]);
    expect(report.statusCounts).toEqual({ 200: 1 });
  });

  it('retries when a response body terminates during streaming', async () => {
    let calls = 0;
    const report = await crawlPartition({
      manifest: { baseUrl: BASE, urls: [`${BASE}/terminated-body/`] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 1,
      rescueRetries: 0,
      rescueDelayMs: 0,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('<title>Partial response</title>'));
              controller.error(new TypeError('terminated'));
            },
          });
          return new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response(
          '<title>Recovered</title><link rel="canonical" href="https://frontaliereticino.ch/terminated-body/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina recuperata dopo un reset del body durante il controllo SEO completo del sito e mantenere il contratto di crawling.">',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      },
    });

    expect(calls).toBe(2);
    expect(report.findings).toEqual([]);
    expect(report.statusCounts).toEqual({ 200: 1 });
  });

  it('rescues a transient failure after the normal partition pass', async () => {
    let calls = 0;
    const report = await crawlPartition({
      manifest: { baseUrl: BASE, urls: [`${BASE}/rescue/`] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueConcurrency: 1,
      rescueRetries: 0,
      rescueDelayMs: 0,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return new Response('', { status: 503 });
        return new Response('<title>Rescued</title><link rel="canonical" href="https://frontaliereticino.ch/rescue/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina recuperata nel controllo SEO completo del sito e mantenere il contratto di crawling.">', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      },
    });

    expect(calls).toBe(2);
    expect(report.findings).toEqual([]);
    expect(report.statusCounts).toEqual({ 200: 1 });
  });

  it('keeps a persistent transient failure actionable after rescue', async () => {
    let calls = 0;
    const report = await crawlPartition({
      manifest: { baseUrl: BASE, urls: [`${BASE}/persistent-503/`] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueConcurrency: 1,
      rescueRetries: 1,
      rescueDelayMs: 0,
      fetchImpl: async () => {
        calls += 1;
        return new Response('', { status: 503 });
      },
    });

    expect(calls).toBe(3);
    expect(report.findings.map((item) => item.code)).toEqual(['http-error']);
    expect(report.statusCounts).toEqual({ 503: 1 });
  });

  it('rescues transient findings globally after all partitions have drained', async () => {
    const url = `${BASE}/global-rescue/`;
    const report = {
      schemaVersion: 1,
      baseUrl: BASE,
      manifestCount: 1,
      partition: 0,
      partitions: 1,
      partitionTotal: 1,
      checkedCount: 1,
      codeCounts: { 'http-error': 1 },
      statusCounts: { 503: 1 },
      folderStats: { '/global-rescue/': { checked: 1, statuses: { 503: 1 }, findings: { 'http-error': 1 } } },
      findings: [{ code: 'http-error', url, detail: 'HTTP 503', root: '/global-rescue/', status: 503 }],
      discoveredOutOfSitemap: [],
    };
    let calls = 0;
    const result = await rescueTransientReports([report], { baseUrl: BASE, urls: [url] }, {
      fetchImpl: async () => {
        calls += 1;
        return new Response('<title>Recovered</title><link rel="canonical" href="https://frontaliereticino.ch/global-rescue/"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina recuperata nel controllo SEO completo del sito e mantenere il contratto di crawling.">', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      },
      retries: 0,
      delayMs: 0,
      concurrency: 1,
    });

    const summary = aggregateCrawlReports([report], { manifestCount: 1, sitemapCount: 1, baseUrl: BASE });
    expect(calls).toBe(1);
    expect(result).toMatchObject({ attempted: 1, rescued: 1, remaining: 0 });
    expect(summary.actionableCount).toBe(0);
    expect(summary.statusCounts).toEqual({ 200: 1 });
  });

  it('accounts for every queued URL left behind by the rescue deadline', async () => {
    const urls = ['one', 'two', 'three'].map((slug) => `${BASE}/${slug}/`);
    const reports = urls.map((url, partition) => ({
      schemaVersion: 1,
      baseUrl: BASE,
      manifestCount: urls.length,
      partition,
      partitions: urls.length,
      partitionTotal: 1,
      checkedCount: 1,
      codeCounts: { 'http-error': 1 },
      statusCounts: { 503: 1 },
      folderStats: { [`/${url.split('/').at(-2)}/`]: { checked: 1, statuses: { 503: 1 }, findings: { 'http-error': 1 } } },
      findings: [{ code: 'http-error', url, detail: 'HTTP 503', root: `/${url.split('/').at(-2)}/`, status: 503 }],
      discoveredOutOfSitemap: [],
    }));
    let calls = 0;
    const result = await rescueTransientReports(reports, { baseUrl: BASE, urls }, {
      fetchImpl: async () => {
        calls += 1;
        return new Response('', { status: 503 });
      },
      retries: 0,
      delayMs: 0,
      deadlineMs: 0,
      concurrency: 1,
    });

    expect(calls).toBe(0);
    expect(result).toMatchObject({ attempted: 0, rescued: 0, remaining: 3, skipped: 0, deadlineSkipped: 3 });
  });

  it('fails closed when a sitemap responds successfully with no supported entries', async () => {
    const inventory = await collectSitemapInventory({
      baseUrl: 'https://example.test',
      sitemapUrl: 'https://example.test/sitemap.xml',
      fetchImpl: async () => new Response('<html>ok</html>', { status: 200 }),
    });

    expect(inventory.sitemapCount).toBe(0);
    expect(inventory.errors).toHaveLength(1);
    expect(inventory.errors[0].error).toMatch(/vuoto|non supportato/);
  });

  it('keeps sitemap producer references aligned and exposes them on findings', async () => {
    const root = `${BASE}/sitemap.xml`;
    const first = `${BASE}/sitemap-first.xml`;
    const second = `${BASE}/sitemap-second.xml`;
    const shared = `${BASE}/shared/`;
    const onlyFirst = `${BASE}/first/`;
    const documents = new Map([
      [root, `<sitemapindex><sitemap><loc>${first}</loc></sitemap><sitemap><loc>${second}</loc></sitemap></sitemapindex>`],
      [first, `<urlset><url><loc>${shared}</loc></url><url><loc>${onlyFirst}</loc></url></urlset>`],
      [second, `<urlset><url><loc>${shared}</loc></url></urlset>`],
    ]);
    const inventory = await collectSitemapInventory({
      sitemapUrl: root,
      baseUrl: BASE,
      fetchImpl: async (url) => new Response(documents.get(url), { status: 200 }),
    });

    expect(inventory.urls).toEqual([onlyFirst, shared]);
    expect(inventory.sitemapProducerRefs).toEqual([
      [inventory.sitemapUrls.indexOf(first)],
      [inventory.sitemapUrls.indexOf(first), inventory.sitemapUrls.indexOf(second)],
    ]);

    const partition = partitionFor(shared, 1);
    const report = await crawlPartition({
      manifest: inventory,
      partition,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueRetries: 0,
      rescueDelayMs: 0,
      fetchImpl: async () => new Response('', { status: 404 }),
    });
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        url: shared,
        code: 'http-error',
        sitemapProducers: [first, second],
      }),
    ]));
    const summary = aggregateCrawlReports([report], inventory);
    expect(buildIssueBody(summary)).toContain(
      `producer sitemap: \`${first}\`, \`${second}\``,
    );
  });

  it('cancels an invalid streamed sitemap chunk before recording the read error', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const releaseLock = vi.fn();
    const reader = {
      read: vi.fn().mockResolvedValue({ done: false, value: '<urlset>' }),
      cancel,
      releaseLock,
    };
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: vi.fn(() => reader) },
    };
    const fetchImpl = vi.fn().mockResolvedValue(response);
    const inventory = await collectSitemapInventory({
      baseUrl: 'https://example.test',
      sitemapUrl: 'https://example.test/sitemap.xml',
      fetchImpl,
    });
    expect(inventory.errors).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('reads a sitemap streamed as bare ArrayBuffer chunks that the producer reuses', async () => {
    const xml = '<urlset><url><loc>https://example.test/a/</loc></url><url><loc>https://example.test/b/</loc></url></urlset>';
    const bytes = new TextEncoder().encode(xml);
    const half = Math.ceil(bytes.byteLength / 2);
    const parts = [bytes.subarray(0, half), bytes.subarray(half)];
    // One buffer for every read, as a pooling producer does: a chunk kept as a
    // view on it would be rewritten by the next read.
    const shared = new ArrayBuffer(half);
    let index = 0;
    const reader = {
      read: vi.fn(async () => {
        if (index >= parts.length) return { done: true, value: undefined };
        const view = new Uint8Array(shared);
        view.fill(0x20);
        view.set(parts[index]);
        index += 1;
        return { done: false, value: shared };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: vi.fn(() => reader) },
    };
    const inventory = await collectSitemapInventory({
      baseUrl: 'https://example.test',
      sitemapUrl: 'https://example.test/sitemap.xml',
      fetchImpl: vi.fn().mockResolvedValue(response),
    });

    expect(inventory.errors).toEqual([]);
    expect(inventory.urls).toEqual(['https://example.test/a/', 'https://example.test/b/']);
    expect(reader.cancel).not.toHaveBeenCalled();
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('keeps same-site link evidence while excluding externals and router actions', () => {
    const links = extractInternalLinks('<a href="/contattaci">Contatti</a><a href=/cerca-lavoro-ticino>Job board</a><a href="/?calc=1">query</a><a href="/assets/app.js">asset</a><a href="https://example.com/">external</a><a href="nav:pension">router action</a><a href="<nav:calculator>">malformed editor token</a>', `${BASE}/`, BASE);
    expect(links).toEqual([
      '<nav:calculator>',
      'https://frontaliereticino.ch/?calc=1',
      'https://frontaliereticino.ch/assets/app.js',
      'https://frontaliereticino.ch/cerca-lavoro-ticino/',
      'https://frontaliereticino.ch/contattaci/',
    ]);
  });

  it('does not expose article email contacts as Cloudflare email-protection frontier links', () => {
    const rendered = renderArticleInlineMarkup('[Contatti](mailto:help@example.test)');

    expect(rendered).toBe('Contatti');
    expect(rendered).not.toContain('/cdn-cgi/l/email-protection');
    expect(extractInternalLinks(`<p>${rendered}</p>`, `${BASE}/articoli/test/`, BASE)).toEqual([]);
  });

  it('keeps /ricerca job links on canonical detail URLs, not T6→T5 redirects', () => {
    const orphanPluginSource = readFileSync(
      join(process.cwd(), 'build-plugins/orphanQueryLandingPlugin.ts'),
      'utf8',
    );
    expect(orphanPluginSource).toContain('buildCanonicalJobDetailPath');
    expect(orphanPluginSource).toContain('return `${BASE_URL}${buildCanonicalJobDetailPath(locale, job, slug)}`;');

    const orphanPage = `${BASE}/ricerca/canonical-job-links/`;
    const canonicalJob = `${BASE}/cerca-lavoro-zurigo/offerta-zurigo/`;
    const links = extractInternalLinks(
      `<a href="${canonicalJob}">Offerta</a>`,
      orphanPage,
      BASE,
    );
    expect(links).toEqual([canonicalJob]);

    const result = classifyDocument({
      url: canonicalJob,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Offerta</title><link rel="canonical" href="${canonicalJob}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare l'offerta nel controllo SEO completo del sito e mantenere il contratto di crawling.">`,
    });
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_REDIRECT);
  });

  it('keeps salary-profession links on final detail, intent and profession routes in every locale', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
    const job = {
      id: 'salary-profession-frontier-job',
      title: 'Infermiere/a diplomato/a',
      titleByLocale: {
        it: 'Infermiere/a diplomato/a',
        en: 'Registered Nurse',
        de: 'Diplomierte Pflegefachperson',
        fr: 'Infirmier·ère diplômé·e',
      },
      company: 'Klinik Hirslanden',
      companyKey: 'hirslanden',
      companyDomain: 'hirslanden.ch',
      city: 'Zürich',
      addressLocality: 'Zürich',
      canton: 'ZH',
      contract: 'permanent',
      salaryMin: 82000,
      salaryMax: 98000,
      postedDate: daysAgo(3),
      daysAgo: 3,
      slug: 'infermiere-zurigo',
      // Whitespace around a source slug must be normalized at the route boundary.
      slugByLocale: {
        it: ' infermiere-zurigo ',
        en: ' nurse-zurich ',
        de: ' pflegefachperson-zuerich ',
        fr: ' infirmier-zurich ',
      },
      employmentType: 'FULL_TIME',
      url: 'https://hirslanden.ch/apply/1',
    };
    const preset = {
      id: 'infermiere',
      label: { it: 'Infermiere', en: 'Nurse', de: 'Pflegefachperson', fr: 'Infirmier·ère' },
      medianSalaryChf: 75250,
    };

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const { html } = renderSalaryProfessionCantonPage({
        locale,
        cantonKey: 'ZH',
        id: 'infermiere',
        preset,
        snapshot: {
          liveCount: 14,
          fresh30Count: 6,
          medianSalaryChf: 90000,
          featured: [job],
          topEmployers: [{ name: 'Klinik Hirslanden', count: 5 }],
        },
        distDir: '',
      });
      const links = extractInternalLinks(html, `${BASE}/stipendio-infermiere-zurigo/`, BASE);
      const slug = job.slugByLocale[locale] ?? job.slug;
      const expected = [
        `${BASE}${buildCanonicalJobDetailPath(locale, job, slug, job.canton)}`,
        `${BASE}${buildProfessionCantonPath(locale, 'ZH', 'infermiere')}`,
        `${BASE}${buildProfessionLandingPath(locale, 'infermiere')}`,
      ];

      for (const href of expected) {
        expect(links).toContain(href);
        expect(new URL(href).pathname).toMatch(/\/$/);
      }
    }
  });

  it('keeps cathedral legacy job redirects on shared canonical detail paths for every locale', () => {
    const legacyPluginSource = readFileSync(
      join(process.cwd(), 'build-plugins/legacyRedirectsPlugin.ts'),
      'utf8',
    );
    expect(legacyPluginSource).toContain("import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';");
    expect(legacyPluginSource).toContain('const to = buildCanonicalJobDetailPath(locale, job, slug, canton);');

    const job = { canton: 'ZH', location: 'Zürich' };
    const slugs = {
      it: 'offerta-zurigo',
      en: 'job-zurich',
      de: 'stelle-zuerich',
      fr: 'emploi-zurich',
    } as const;
    const expectedSections = {
      it: 'cerca-lavoro-zurigo',
      en: 'find-jobs-zurich',
      de: 'jobs-in-zurich',
      fr: 'trouver-emploi-zurich',
    } as const;

    for (const locale of Object.keys(slugs) as (keyof typeof slugs)[]) {
      const canonicalPath = buildCanonicalJobDetailPath(locale, job, ` /${slugs[locale]}/ `, job.canton);
      expect(canonicalPath).toBe(`/${locale === 'it' ? '' : `${locale}/`}${expectedSections[locale]}/${slugs[locale]}/`);

      const canonicalUrl = `${BASE}${canonicalPath}`;
      const result = classifyDocument({
        url: canonicalUrl,
        status: 200,
        scope: 'discovered-frontier',
        html: `<title>Offerta</title><link rel="canonical" href="${canonicalUrl}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare l'offerta nel controllo SEO completo del sito e mantenere il contratto di crawling.">`,
      });
      expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_REDIRECT);
      expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);
    }
  });

  it('keeps T5/T6 job-board graph links on emitted self-canonical details', () => {
    const jobsSeoSource = readFileSync(
      join(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    const relatedClustersSource = readFileSync(
      join(process.cwd(), 'build-plugins/relatedSearchClustersPlugin.ts'),
      'utf8',
    );
    expect(jobsSeoSource).toContain('const activeCanonicalJobHref = (');
    expect(jobsSeoSource).toMatch(
      /return\s+activeJobSitemapLocs\.has\(href\)(?:\s*\|\|[\s\S]*?)?\s*\?\s*href\s*:\s*null;/,
    );
    expect(jobsSeoSource).toContain('activeJobSitemapLocOwnerIds.get(href) === stableJobId(job)');
    expect(jobsSeoSource).toContain('const related = perJob_related.flatMap');
    expect(jobsSeoSource).toContain('const href = activeCanonicalJobHref(relatedJob, locale);');
    expect(jobsSeoSource).toContain('return href ? [{ job: relatedJob, href }] : [];');
    expect(jobsSeoSource).toContain('.map(({ job: r, href }, i: number) => {');
    expect(jobsSeoSource).not.toContain('const href = rPaths[locale];');
    const registryPrepassStart = jobsSeoSource.indexOf('const activeJobSitemapLocs = new Set<string>();');
    const registryPrepassEnd = jobsSeoSource.indexOf('setActiveJobSitemapLocs(activeJobSitemapLocs);', registryPrepassStart);
    expect(registryPrepassStart).toBeGreaterThanOrEqual(0);
    expect(registryPrepassEnd).toBeGreaterThan(registryPrepassStart);
    expect(jobsSeoSource.slice(registryPrepassStart, registryPrepassEnd)).toMatch(
      /const localeUrl = [\s\S]*?if \(!isActiveJobLocaleSitemapEligible\(job, locale, \{[\s\S]*?\}\)\) continue;[\s\S]*?if \(!shouldEmitLocale\(locale\)\) continue;/,
    );
    expect(relatedClustersSource).toContain('await jobsSeoPagesFlushed;');
    expect(relatedClustersSource).toContain('jobLocalizedUrl(job, locale, activeJobSitemapLocs)');
    expect(relatedClustersSource).toContain('if (activeJobSitemapLocs !== null && !activeJobSitemapLocs.has(href)) return null;');

    const canonicalJob = `${BASE}/cerca-lavoro-zurigo/offerta-zurigo/`;
    const noindexAlias = `${BASE}/cerca-lavoro-ticino/offerta-zurigo/`;
    const absentTarget = `${BASE}/cerca-lavoro-zurigo/offerta-assente/`;
    const activeJobRegistry = new Set([canonicalJob]);
    const relatedTargets = [canonicalJob, noindexAlias, absentTarget];
    const linkableRelatedTargets = relatedTargets.filter((href) => activeJobRegistry.has(href));
    const relatedHtml = linkableRelatedTargets.map((href) => `<a href="${href}">Offerta</a>`).join('');
    expect(extractInternalLinks(relatedHtml, `${BASE}/cerca-lavoro-ticino/cluster/`, BASE)).toEqual([canonicalJob]);
    expect(relatedHtml).not.toContain(noindexAlias);
    expect(relatedHtml).not.toContain(absentTarget);
    const links = extractInternalLinks(
      `<a href="${canonicalJob}">Offerta canonica</a>`,
      `${BASE}/cerca-lavoro-ticino/cluster/`,
      BASE,
    );
    expect(links).toEqual([canonicalJob]);
    expect(links).not.toContain(noindexAlias);

    const result = classifyDocument({
      url: canonicalJob,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Offerta</title><link rel="canonical" href="${canonicalJob}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare l'offerta nel controllo SEO completo del sito e mantenere il contratto di crawling.">`,
    });
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_CANONICAL_DRIFT);
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_NOINDEX);
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_REDIRECT);
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_HTTP_ERROR);
  });

  it('removes stale T16→T5 employer-profile targets from cards and ItemList', () => {
    const active = `${BASE}/cerca-lavoro-ticino/employer-active/`;
    const stale = `${BASE}/cerca-lavoro-ticino/employer-stale/`;
    const html = [
      '<main><ul>',
      `<li><article class="jc-card"><a href="${active}">Active</a></article></li>`,
      `<li><article class="jc-card"><a href="${stale}">Stale</a></article></li>`,
      '</ul></main>',
      '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'ItemList',
        numberOfItems: 2,
        itemListElement: [
          { '@type': 'ListItem', position: 1, item: { url: active } },
          { '@type': 'ListItem', position: 2, item: { url: stale } },
        ],
      }) + '</script>',
    ].join('');
    const filtered = filterEmployerProfileJobLinks(html, new Set([active]));
    const links = extractInternalLinks(filtered, `${BASE}/aziende/employer/`, BASE);
    expect(links).toEqual([active]);
    expect(filtered).not.toContain(stale);
    const itemList = JSON.parse(filtered.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? '{}');
    expect(itemList.numberOfItems).toBe(1);
    expect(itemList.itemListElement.map((item: { item: { url: string } }) => item.item.url)).toEqual([active]);
  });

  it('keeps category navigation on the same emitted inventory/path set', () => {
    const jobsSeoSource = readFileSync(
      join(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );

    expect(jobsSeoSource).toContain('const emittedCategoryListingPaths = emittedCategoryHubs.paths;');
    expect(jobsSeoSource).toContain('collectEmittedCategoryHubPaths(validJobs, localeList, sectionByLocale, shouldEmitLocale)');
    expect(jobsSeoSource).toContain('const catJobs = legacyCategoryJobs.get(catKey) ?? [];');
    expect(jobsSeoSource).toContain('emittedCategoryListingPaths.has(buildJobCategoryPath(locale, sectionByLocale[locale], k))');
    expect(jobsSeoSource).toContain('if (!catLabel || !emittedCategoryListingPaths.has(href)) return [];');
    expect(jobsSeoSource).toContain('return normalizeJobCategoryKey(job.category);');

    const canonicalCategory = `${BASE}/cerca-lavoro-zurigo/categoria-sanita/`;
    const links = extractInternalLinks(
      `<a href="${canonicalCategory}">Sanità</a>`,
      `${BASE}/cerca-lavoro-zurigo/`,
      BASE,
    );
    expect(links).toEqual([canonicalCategory]);
    const result = classifyDocument({
      url: canonicalCategory,
      status: 200,
      scope: 'discovered-frontier',
      html: `<title>Sanità a Zurigo</title><link rel="canonical" href="${canonicalCategory}"><meta name="description" content="Una descrizione sufficientemente lunga per rappresentare la pagina categoria nel controllo SEO completo e mantenere il contratto di crawling.">`,
    });
    expect(result.findings.map((item) => item.code)).not.toContain(BING_FRONTIER_REDIRECT);
  });

  it('carries malformed, dynamic and non-HTML links into the discovery report', async () => {
    const report = await crawlPartition({
      manifest: { baseUrl: BASE, urls: [`${BASE}/source/`] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async () => new Response(
        '<a href="<nav:calculator>">malformed</a><a href="/?calc=1">query</a><a href="/asset.js">asset</a>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      ),
    });

    expect(report.discoveredOutOfSitemap).toEqual([
      '<nav:calculator>',
      `${BASE}/?calc=1`,
      `${BASE}/asset.js`,
    ]);
  });

  it('stores compact referrer and template indexes for discovered links', async () => {
    const source = `${BASE}/en/find-jobs-geneva/source/`;
    const target = `${BASE}/en/find-jobs-geneva/target/`;
    const report = await crawlPartition({
      manifest: { kind: 'sitemap', baseUrl: BASE, urls: [source] },
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async () => new Response(`<a href="${target}">target</a>`, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    });

    expect(report.scope).toBe('sitemap');
    expect(report.discoveredOutOfSitemap).toEqual([target]);
    expect(report.discoveredReferrers).toEqual([[[0, templateIndexFor(source)]]]);

    const frontier = collectDiscoveredInventory({
      manifest: { baseUrl: BASE, urls: [source] },
      reports: [report],
    });
    expect(frontier.urls).toEqual([target]);
    expect(frontier.referrerRefs).toEqual([[[0, templateIndexFor(source)]]]);
    expect(frontier.templateTable).toEqual(BING_TEMPLATE_TABLE);

    const capped = collectDiscoveredInventory({
      manifest: {
        baseUrl: BASE,
        urls: [0, 1, 2, 3].map((index) => `${BASE}/en/find-jobs-geneva/source-${index}/`),
      },
      reports: [{
        discoveredOutOfSitemap: [target, target, target, target],
        discoveredReferrers: [[[3, 0]], [[2, 0]], [[1, 0]], [[0, 0]]],
      }],
    });
    expect(capped.referrerRefs[0]).toHaveLength(3);
  });

  it('drops malformed or out-of-range frontier ownership references', () => {
    const source = `${BASE}/en/find-jobs-geneva/source/`;
    const target = `${BASE}/en/find-jobs-geneva/target/`;
    const frontier = collectDiscoveredInventory({
      manifest: { baseUrl: BASE, urls: [source] },
      reports: [{
        discoveredOutOfSitemap: [target],
        discoveredReferrers: [[
          [1, templateIndexFor(source)],
          ['0', templateIndexFor(source)],
          [0, BING_TEMPLATE_TABLE.length],
        ]],
      }],
    });

    expect(frontier.urls).toEqual([target]);
    expect(frontier.referrerRefs).toEqual([[]]);
  });

  it('builds a bounded second frontier and keeps dynamic or malformed links as evidence', () => {
    const frontier = collectDiscoveredInventory({
      manifest: { baseUrl: BASE, urls: [`${BASE}/in-sitemap/`] },
      reports: [{
        discoveredOutOfSitemap: [
          `${BASE}/in-sitemap/`,
          `${BASE}/storico/settimana-18-2026/`,
          `${BASE}/calcola-stipendio/?reddito=100000`,
          `${BASE}/articoli/test/%3Cnav:calculator%3E/`,
          `${BASE}/assets/app.js`,
          '<nav:calculator>',
        ],
      }],
    });

    expect(frontier.urls).toEqual([`${BASE}/storico/settimana-18-2026/`]);
    expect(frontier.sourceDiscoveredCount).toBe(5);
    expect(frontier.excludedByReason).toEqual({
      'dynamic-query': 1,
      'malformed-route': 2,
      'non-html-or-private': 1,
    });
    expect(frontier.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'internal-link-malformed',
        url: `${BASE}/articoli/test/%3Cnav:calculator%3E/`,
      }),
      expect.objectContaining({ code: 'internal-link-malformed', url: '<nav:calculator>' }),
    ]));
    expect(frontier.folders).toEqual({ '/storico/': 1 });
  });

  it('fails closed when a partition is missing or duplicated', () => {
    const base = (partition) => ({ schemaVersion: 1, baseUrl: BASE, manifestCount: 2, partition, partitions: 2, partitionTotal: 1, checkedCount: 1, codeCounts: {}, statusCounts: { 200: 1 }, folderStats: {}, findings: [], discoveredOutOfSitemap: [] });
    const summary = aggregateCrawlReports([base(0), base(0)], { manifestCount: 2, sitemapCount: 1, baseUrl: BASE });
    expect(summary.coverageOk).toBe(false);
    expect(summary.coverageErrors.join(' ')).toMatch(/duplicata|mancante|diversa/);
  });

  it.each([0, -1, 1.5, 'invalid', null, undefined, true, false])(
    'fails closed for an invalid partition count %s in either scope', (partitions) => {
      const report = { partition: 0, partitions, manifestCount: 1, partitionTotal: 1,
        checkedCount: 1, findings: [], codeCounts: {}, statusCounts: {}, folderStats: {} };
      const manifest = { baseUrl: BASE, sitemapCount: 1, manifestCount: 1, urls: [`${BASE}/`] };
      const sitemap = aggregateCrawlReports([report], manifest);
      const frontier = aggregateCrawlReports([{ ...report, partitions: 1 }], manifest, {
        supplementalReports: [report],
        supplementalManifest: { ...manifest, kind: 'discovered-frontier' },
      });
      for (const summary of [sitemap, frontier]) {
        expect(summary.actionableCount).toBe(0);
        expect(summary.coverageOk).toBe(false);
        expect(summary.coverageErrors.join(' ')).toContain('numero di partizioni non valido');
        expect(buildIssueBody(summary)).toContain('INCOMPLETA');
      }
    },
  );

  it.each([-1, 1, 0.5, 'invalid', null, undefined, '', ' ', false, true])(
    'rejects an extra invalid partition index %s even when URL totals match', (partition) => {
      const report = { partition: 0, partitions: 1, manifestCount: 1, partitionTotal: 1,
        checkedCount: 1, findings: [], codeCounts: {}, statusCounts: {}, folderStats: {} };
      const summary = aggregateCrawlReports([
        report, { ...report, partition, partitionTotal: 0, checkedCount: 0 },
      ], { baseUrl: BASE, sitemapCount: 1, manifestCount: 1, urls: [`${BASE}/`] });
      expect(summary.coverageOk).toBe(false);
      expect(summary.coverageErrors.join(' ')).toContain('indice partizione non valido');
    },
  );

  it('does not coerce a later boolean partition count into the valid first count', () => {
    const report = { partition: 0, partitions: 1, manifestCount: 1, partitionTotal: 1,
      checkedCount: 1, findings: [] };
    const summary = aggregateCrawlReports([
      report, { ...report, partitions: true, partitionTotal: 0, checkedCount: 0 },
    ], { baseUrl: BASE, sitemapCount: 1, manifestCount: 1 });
    expect(summary.coverageErrors.join(' ')).toContain('numeri diversi di partizioni');
  });

  it('aggregates sitemap coverage with the internally linked HTML frontier', () => {
    const sitemapUrl = `${BASE}/in-sitemap/`;
    const frontierUrl = `${BASE}/storico/settimanale-18-2026/`;
    const makeReport = (url, partition = 0) => ({
      schemaVersion: 1,
      baseUrl: BASE,
      manifestCount: 1,
      partition,
      partitions: 1,
      partitionTotal: 1,
      checkedCount: 1,
      codeCounts: { 'http-error': 1 },
      statusCounts: { 404: 1 },
      folderStats: { '/storico/': { checked: 1, statuses: { 404: 1 }, findings: { 'http-error': 1 } } },
      findings: [{ code: 'http-error', url, root: '/storico/', status: 404, detail: 'HTTP 404' }],
      discoveredOutOfSitemap: [],
    });
    const summary = aggregateCrawlReports(
      [makeReport(sitemapUrl)],
      { baseUrl: BASE, sitemapCount: 1, manifestCount: 1, urls: [sitemapUrl] },
      {
        supplementalReports: [makeReport(frontierUrl)],
        supplementalManifest: { baseUrl: BASE, kind: 'discovered-frontier', manifestCount: 1, urls: [frontierUrl] },
      },
    );

    expect(summary.coverageOk).toBe(true);
    expect(summary.manifestCount).toBe(2);
    expect(summary.checkedCount).toBe(2);
    expect(summary.supplementalManifestCount).toBe(1);
    expect(summary.scopes.map((scope) => scope.name)).toEqual(['sitemap', 'frontiera interna']);
    expect(summary.actionableCount).toBe(2);
    expect(buildIssueBody(summary)).toContain('Frontiera interna crawlable: **1 URL**');
    expect(summary.findings.every((item) => item.scope === 'sitemap' || item.scope === 'discovered-frontier')).toBe(true);
  });

  it('separates frontier actionability and attributes findings to the referrer template', () => {
    const source = `${BASE}/en/find-jobs-geneva/source/`;
    const bridge = `${BASE}/en/find-jobs-geneva/bridge/`;
    const redirect = `${BASE}/en/find-jobs-geneva/redirect/`;
    const sourceTemplate = templateIndexFor(source);
    const targetTemplate = templateIndexFor(bridge);
    const sitemapReport = {
      schemaVersion: 1,
      scope: 'sitemap',
      baseUrl: BASE,
      manifestCount: 1,
      partition: 0,
      partitions: 1,
      partitionTotal: 1,
      checkedCount: 1,
      codeCounts: {},
      statusCounts: { 200: 1 },
      folderStats: { '/en/': { checked: 1, statuses: { 200: 1 }, findings: {} } },
      findings: [],
      discoveredOutOfSitemap: [],
    };
    const frontierReport = {
      schemaVersion: 2,
      scope: 'discovered-frontier',
      baseUrl: BASE,
      manifestCount: 2,
      partition: 0,
      partitions: 1,
      partitionTotal: 2,
      checkedCount: 2,
      codeCounts: {
        [BING_FRONTIER_NOINDEX_BRIDGE]: 1,
        [BING_FRONTIER_REDIRECT]: 1,
      },
      statusCounts: { 200: 1, 301: 1 },
      folderStats: { '/en/': { checked: 2, statuses: { 200: 1, 301: 1 }, findings: {
        [BING_FRONTIER_NOINDEX_BRIDGE]: 1,
        [BING_FRONTIER_REDIRECT]: 1,
      } } },
      findings: [
        { code: BING_FRONTIER_NOINDEX_BRIDGE, url: bridge, root: '/en/', status: 200, detail: 'bridge dichiarato' },
        { code: BING_FRONTIER_REDIRECT, url: redirect, root: '/en/', status: 301, detail: 'redirect' },
      ],
      discoveredOutOfSitemap: [],
    };
    const frontierUrls = [bridge, redirect].sort();
    const summary = aggregateCrawlReports([sitemapReport], {
      baseUrl: BASE,
      sitemapCount: 1,
      manifestCount: 1,
      urls: [source],
    }, {
      supplementalReports: [frontierReport],
      supplementalManifest: {
        baseUrl: BASE,
        kind: 'discovered-frontier',
        manifestCount: frontierUrls.length,
        urls: frontierUrls,
        referrerRefs: frontierUrls.map(() => [[0, sourceTemplate]]),
        templateTable: BING_TEMPLATE_TABLE,
      },
    });

    expect(summary.actionableCount).toBe(1);
    expect(summary.scopeSummaries.find((scope) => scope.kind === 'discovered-frontier')).toMatchObject({
      findingCount: 2,
      actionableCount: 1,
      informativeCount: 1,
    });
    const row = summary.frontierAttribution.rows.find((item) => item.code === BING_FRONTIER_REDIRECT);
    expect(row).toMatchObject({ referrerTemplate: sourceTemplate, targetTemplate });
    expect(row.samples).toEqual([[source, redirect]]);
    expect(buildIssueBody(summary)).toContain('### Template referente della frontiera interna');
    expect(buildIssueBody(summary)).toContain(`\`${source}\` → \`${redirect}\``);
  });

  it('reconciles same-owner frontier findings without dropping the evidence', () => {
    const cases = [
      {
        source: `${BASE}/en/find-jobs-geneva/source/`,
        target: `${BASE}/en/find-jobs-geneva/lugano/`,
        code: BING_FRONTIER_NOINDEX,
      },
      {
        source: `${BASE}/eventi/`,
        target: `${BASE}/en/events/aargau/lugano/event-slug/`,
        code: BING_FRONTIER_NOINDEX,
      },
      {
        source: `${BASE}/fr/encheres-plaques-suisses/geneve-ge/`,
        target: `${BASE}/fr/encheres-plaques-suisses/vaud-vd/`,
        code: BING_FRONTIER_NOINDEX,
      },
      {
        source: `${BASE}/en/find-jobs-geneva/source-canonical/`,
        target: `${BASE}/en/find-jobs-geneva/lugano/canonical/`,
        code: BING_FRONTIER_CANONICAL_DRIFT,
      },
      {
        source: `${BASE}/eventi/source-canonical/`,
        target: `${BASE}/en/events/aargau/lugano/event-canonical/`,
        code: BING_FRONTIER_CANONICAL_DRIFT,
      },
    ];
    const sources = cases.map((item) => item.source);
    const targets = cases.map((item) => item.target).sort();
    const caseByTarget = new Map(cases.map((item) => [item.target, item]));
    const findings = targets.map((target) => {
      const item = caseByTarget.get(target)!;
      return { code: item.code, url: target, scope: 'discovered-frontier', root: '/frontier/', status: 200 };
    });
    const summary = aggregateCrawlReports([{
      schemaVersion: 1,
      scope: 'sitemap',
      baseUrl: BASE,
      manifestCount: sources.length,
      partition: 0,
      partitions: 1,
      partitionTotal: sources.length,
      checkedCount: sources.length,
      codeCounts: {},
      statusCounts: { 200: sources.length },
      folderStats: { '/': { checked: sources.length, statuses: { 200: sources.length }, findings: {} } },
      findings: [],
      discoveredOutOfSitemap: [],
    }], {
      baseUrl: BASE,
      sitemapCount: 1,
      manifestCount: sources.length,
      urls: sources,
    }, {
      supplementalReports: [{
        schemaVersion: 2,
        scope: 'discovered-frontier',
        baseUrl: BASE,
        manifestCount: targets.length,
        partition: 0,
        partitions: 1,
        partitionTotal: targets.length,
        checkedCount: targets.length,
        codeCounts: {
          [BING_FRONTIER_NOINDEX]: 3,
          [BING_FRONTIER_CANONICAL_DRIFT]: 2,
        },
        statusCounts: { 200: targets.length },
        folderStats: { '/frontier/': { checked: targets.length, statuses: { 200: targets.length }, findings: {
          [BING_FRONTIER_NOINDEX]: 3,
          [BING_FRONTIER_CANONICAL_DRIFT]: 2,
        } } },
        findings,
        discoveredOutOfSitemap: [],
      }],
      supplementalManifest: {
        baseUrl: BASE,
        kind: 'discovered-frontier',
        manifestCount: targets.length,
        urls: targets,
        referrerRefs: targets.map((target) => {
          const item = caseByTarget.get(target)!;
          return [[sources.indexOf(item.source), templateIndexFor(item.source)]];
        }),
        templateTable: BING_TEMPLATE_TABLE,
      },
    });

    expect(summary.actionableCount).toBe(0);
    expect(summary.findings).toHaveLength(cases.length);
    expect(summary.findings.every((item) => item.frontierAttribution?.status === 'reconciled')).toBe(true);
    expect(summary.scopeSummaries.find((scope) => scope.kind === 'discovered-frontier')).toMatchObject({
      findingCount: cases.length,
      actionableCount: 0,
      informativeCount: cases.length,
    });
    const body = buildIssueBody(summary);
    expect(body).not.toContain('### frontier-noindex (');
    expect(body).not.toContain('### frontier-canonical-drift (');
    expect(body).toContain('riconciliato');
  });

  it('keeps frontier findings actionable when ownership is mixed, missing, or not allowlisted', () => {
    const cases = [
      {
        source: `${BASE}/en/find-jobs-geneva/source/`,
        target: `${BASE}/en/events/aargau/lugano/event-slug/`,
        code: BING_FRONTIER_NOINDEX,
      },
      {
        source: `${BASE}/fr/encheres-plaques-suisses/geneve-ge/`,
        target: `${BASE}/fr/encheres-plaques-suisses/vaud-vd/canonical/`,
        code: BING_FRONTIER_CANONICAL_DRIFT,
      },
      {
        source: `${BASE}/en/find-jobs-geneva/missing-referrer/`,
        target: `${BASE}/en/find-jobs-geneva/missing-referrer-target/`,
        code: BING_FRONTIER_NOINDEX,
      },
      {
        source: `${BASE}/eventi/mismatched-referrer/`,
        target: `${BASE}/en/find-jobs-geneva/mismatched-referrer-target/`,
        code: BING_FRONTIER_NOINDEX,
      },
    ];
    const sources = cases.map((item) => item.source);
    const targets = cases.map((item) => item.target);
    const findings = cases.map((item) => ({ ...item, url: item.target, scope: 'discovered-frontier', root: '/frontier/', status: 200 }));
    const summary = aggregateCrawlReports([{
      schemaVersion: 1,
      scope: 'sitemap',
      baseUrl: BASE,
      manifestCount: sources.length,
      partition: 0,
      partitions: 1,
      partitionTotal: sources.length,
      checkedCount: sources.length,
      codeCounts: {},
      statusCounts: { 200: sources.length },
      folderStats: { '/': { checked: sources.length, statuses: { 200: sources.length }, findings: {} } },
      findings: [],
      discoveredOutOfSitemap: [],
    }], {
      baseUrl: BASE,
      sitemapCount: 1,
      manifestCount: sources.length,
      urls: sources,
    }, {
      supplementalReports: [{
        schemaVersion: 2,
        scope: 'discovered-frontier',
        baseUrl: BASE,
        manifestCount: targets.length,
        partition: 0,
        partitions: 1,
        partitionTotal: targets.length,
        checkedCount: targets.length,
        codeCounts: {
          [BING_FRONTIER_NOINDEX]: 3,
          [BING_FRONTIER_CANONICAL_DRIFT]: 1,
        },
        statusCounts: { 200: targets.length },
        folderStats: { '/frontier/': { checked: targets.length, statuses: { 200: targets.length }, findings: {
          [BING_FRONTIER_NOINDEX]: 3,
          [BING_FRONTIER_CANONICAL_DRIFT]: 1,
        } } },
        findings,
        discoveredOutOfSitemap: [],
      }],
      supplementalManifest: {
        baseUrl: BASE,
        kind: 'discovered-frontier',
        manifestCount: targets.length,
        urls: targets,
        referrerRefs: [
          [[0, templateIndexFor(sources[0])]],
          [[1, templateIndexFor(sources[1])]],
          [],
          [[3, templateIndexFor(sources[0])]],
        ],
        templateTable: BING_TEMPLATE_TABLE,
      },
    });

    expect(summary.actionableCount).toBe(cases.length);
    expect(summary.findings.every((item) => item.frontierAttribution?.status === 'actionable')).toBe(true);
  });

  it('keeps localized Gaggiolo article links out of the T0/T12 frontier redirect corpus', async () => {
    const cases = BORDER_WAIT_ARTICLES.map((article) => ({
      ...article,
      target: `${BASE}${buildBorderWaitTodayPath(article.locale, 'gaggiolo')}`,
    }));
    const sourceTemplates = [...new Set(cases.map(({ source }) => templateIndexFor(source)))];
    const targetTemplates = [...new Set(cases.map(({ target }) => templateIndexFor(target)))];
    expect(sourceTemplates).toEqual([0]);
    expect(targetTemplates).toEqual([12]);
    expect(cases.map(({ link, target }) => `${BASE}${link}`)).toEqual(cases.map(({ target }) => target));

    const sitemapManifest = {
      baseUrl: BASE,
      kind: 'sitemap',
      sitemapCount: 1,
      sitemapUrls: [`${BASE}/sitemap.xml`],
      manifestCount: cases.length,
      urls: cases.map(({ source }) => source),
    };
    const sourceByUrl = new Map(cases.map((article) => [article.source, article]));
    const sitemapReport = await crawlPartition({
      manifest: sitemapManifest,
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => {
        const article = sourceByUrl.get(url);
        return new Response(validHtml(url, article ? `<a href="${article.link}">Gaggiolo</a>` : ''), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      },
    });
    expect(sitemapReport.findings).toEqual([]);

    const frontier = collectDiscoveredInventory({ manifest: sitemapManifest, reports: [sitemapReport] });
    expect(frontier.urls).toEqual(cases.map(({ target }) => target).sort());
    const canonicalTargets = new Set(cases.map(({ target }) => target));
    const legacyTargetByUrl = new Map(cases.map(({ link, target }) => [`${BASE}${link}`, target]));
    const frontierManifest = {
      baseUrl: BASE,
      kind: 'discovered-frontier',
      manifestCount: frontier.urls.length,
      urls: frontier.urls,
      referrerRefs: frontier.referrerRefs,
      templateTable: frontier.templateTable,
    };
    const frontierReport = await crawlPartition({
      manifest: frontierManifest,
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => {
        if (canonicalTargets.has(url)) {
          return new Response(validHtml(url), { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response('', {
          status: 301,
          headers: { location: legacyTargetByUrl.get(url) || `${BASE}/traffico-dogane/gaggiolo/oggi/` },
        });
      },
    });
    expect(frontierReport.findings).toEqual([]);

    const summary = aggregateCrawlReports([sitemapReport], sitemapManifest, {
      supplementalReports: [frontierReport],
      supplementalManifest: frontierManifest,
    });
    expect(summary.frontierAttribution.rows.filter((row) => row.code === BING_FRONTIER_REDIRECT)).toEqual([]);
  });

  it('rewrites localized article links away from the T0/T6 event redirect frontier', async () => {
    const redirects = loadArticleRouteRedirects(
      { readFileSync },
      join(__dirname, '../../data/article-redirects.json'),
      join(__dirname, '../../build-plugins/legacyRedirectsPlugin.ts'),
    );
    const cases = BING_EVENT_FRONTIER_CASES.map(([source, legacy, canonical]) => ({
      source,
      legacy,
      canonical,
      link: resolveArticleRouteHref(legacy, { redirects }),
    }));
    const nearby = `${BASE}/eventi/ticino/altri-eventi/kino-tschlin-syngue-sabour-stein-der-geduld-2026-10-15/`;
    const eventTemplateIndex = templateIndexFor(cases[0]!.legacy);

    expect([...new Set(cases.map(({ source }) => templateIndexFor(source)))])
      .toEqual([0]);
    expect([...new Set(cases.map(({ legacy }) => templateIndexFor(legacy)))])
      .toEqual([eventTemplateIndex]);
    expect([...new Set(cases.map(({ canonical }) => templateIndexFor(canonical)))])
      .toEqual([eventTemplateIndex]);
    expect(cases.map(({ link, canonical }) => link)).toEqual(cases.map(({ canonical }) => canonical));
    expect(resolveArticleRouteHref(nearby, { redirects })).toBe(nearby);

    const sitemapManifest = {
      baseUrl: BASE,
      kind: 'sitemap',
      sitemapCount: 1,
      sitemapUrls: [`${BASE}/sitemap.xml`],
      manifestCount: cases.length,
      urls: cases.map(({ source }) => source),
    };
    const sourceByUrl = new Map(cases.map((article) => [article.source, article]));
    const sitemapReport = await crawlPartition({
      manifest: sitemapManifest,
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => {
        const article = sourceByUrl.get(url);
        return new Response(validHtml(url, article ? `<a href="${article.link}">Evento</a>` : ''), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      },
    });
    expect(sitemapReport.findings).toEqual([]);

    const frontier = collectDiscoveredInventory({ manifest: sitemapManifest, reports: [sitemapReport] });
    expect(frontier.urls).toEqual(cases.map(({ canonical }) => canonical).sort());
    expect(frontier.urls).not.toEqual(expect.arrayContaining(cases.map(({ legacy }) => legacy)));

    const frontierManifest = {
      baseUrl: BASE,
      kind: 'discovered-frontier',
      manifestCount: frontier.urls.length,
      urls: frontier.urls,
      referrerRefs: frontier.referrerRefs,
      templateTable: frontier.templateTable,
    };
    const frontierReport = await crawlPartition({
      manifest: frontierManifest,
      partition: 0,
      partitions: 1,
      concurrency: 1,
      retries: 0,
      rescueDelayMs: 0,
      fetchImpl: async (url) => new Response(validHtml(url), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    });
    expect(frontierReport.findings).toEqual([]);
    expect(frontierReport.codeCounts[BING_FRONTIER_REDIRECT] ?? 0).toBe(0);
  });

  it('reads the frontier partition filename prefix used by the workflow artifacts', () => {
    const reportsDir = mkdtempSync(join(tmpdir(), 'bing-site-frontier-reports-'));
    try {
      writeFileSync(join(reportsDir, 'frontier-partition-0.json'), JSON.stringify({ partition: 0 }));
      writeFileSync(join(reportsDir, 'partition-0.json'), JSON.stringify({ partition: 99 }));

      expect(readPartitionReports(reportsDir, 'frontier-partition-')).toEqual([{ partition: 0 }]);
    } finally {
      rmSync(reportsDir, { recursive: true, force: true });
    }
  });

  it('treats a partially unread sitemap graph as incomplete coverage', () => {
    const report = {
      schemaVersion: 1,
      baseUrl: BASE,
      manifestCount: 1,
      partition: 0,
      partitions: 1,
      partitionTotal: 1,
      checkedCount: 1,
      codeCounts: {},
      statusCounts: { 200: 1 },
      folderStats: {},
      findings: [],
      discoveredOutOfSitemap: [],
    };
    const summary = aggregateCrawlReports([report], {
      manifestCount: 1,
      sitemapCount: 1,
      errors: [{ url: `${BASE}/sitemap-extra.xml`, error: 'HTTP 503' }],
      baseUrl: BASE,
    });
    expect(summary.coverageOk).toBe(false);
    expect(summary.coverageErrors.join(' ')).toContain('sitemap non letto');
  });

  it('fails closed when the internal-link frontier job fails before reporting', () => {
    const summary = aggregateCrawlReports([], {
      baseUrl: BASE,
      sitemapCount: 1,
      manifestCount: 0,
      errors: [],
    }, {
      supplementalCoverageErrors: ['frontiera interna: tree-discovered-inventory=failure; manifest non disponibile'],
    });

    expect(summary.coverageOk).toBe(false);
    expect(summary.coverageErrors).toContain('frontiera interna: tree-discovered-inventory=failure; manifest non disponibile');
  });
});
