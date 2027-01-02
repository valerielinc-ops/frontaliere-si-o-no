import { describe, expect, it } from 'vitest';
import {
  checkLangAttribute,
  collectHtmlFiles,
  hasMetaRefresh,
  hasMetaViewport,
  isIntentionalRedirectPage,
  isIntentionalJobBoardNoindexPage,
  isIntentionalJobOrphanBridgeNoindexPage,
  isIntentionalPharmacyNoindexPage,
  isIntentionalEventArchiveNoindexPage,
  isIntentionalEventDetailNoindexPage,
  isIntentionalAutoSectorHubNoindexPage,
  isIntentionalCompanyCantonBridgeNoindexPage,
  isIntentionalEmployerProfileNoindexPage,
  isIntentionalPaginationNoindexPage,
  isArticleRoutePage,
  isIntentionalArticleNoindexPage,
  isPlateAuctionRoutePage,
  isIntentionalPlateAuctionNoindexPage,
  declaredNoindexKindOf,
  maskHtmlCommentsOutsideRawText,
  validateBestPracticeSeo,
  validateSchemas,
} from '../../scripts/validate-page-seo-quality.mjs';
import { EMPLOYER_PROFILE_NOINDEX_MARKER } from '../../build-plugins/shared/employerProfileNoindexMarker.mjs';
import { minifyHtml } from '../../build-plugins/shared/htmlMinify';
import { JOB_BOARD_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/jobBoardNoindexTargetMarker.mjs';
import { JOB_ORPHAN_NOINDEX_BRIDGE_MARKER } from '../../build-plugins/shared/jobOrphanNoindexBridgeMarker.mjs';
import { REDIRECT_STUB_MARKER } from '../../build-plugins/shared/redirectStubMarker.mjs';
import { PHARMACY_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/pharmacyNoindexTargetMarker.mjs';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/eventArchiveNoindexTargetMarker.mjs';
import { EVENT_DETAIL_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/eventDetailNoindexTargetMarker.mjs';
import { AUTO_SECTOR_HUB_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/autoSectorHubNoindexTargetMarker.mjs';
import { COMPANY_CANTON_NOINDEX_BRIDGE_MARKER } from '../../build-plugins/shared/companyCantonBridgeMarker.mjs';
import { PAGINATION_NOINDEX_TARGET_MARKER } from '../../packages/articles/engine/shared/paginationNoindexMarker.mjs';
import { ARTICLE_NOINDEX_TARGET_MARKER } from '../../packages/articles/engine/shared/articleNoindexTargetMarker.mjs';
import { PLATE_AUCTION_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/plateAuctionNoindexTargetMarker.mjs';
import { MUNICIPALITY_NOINDEX_BRIDGE_MARKER } from '../../build-plugins/shared/municipalityNoindexBridgeMarker.mjs';
import { WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER } from '../../build-plugins/shared/weeklyEmployersArchiveMarker.mjs';
import { NEWSLETTER_PREFERENCES_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/newsletterPreferencesNoindexTargetMarker.mjs';
import { CURRENCY_WIDGET_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/currencyWidgetNoindexTargetMarker.mjs';
import { JOB_MARKET_SNAPSHOT_NOINDEX_MARKER } from '../../build-plugins/shared/jobMarketSnapshotNoindexMarker.mjs';
import { SEARCH_CLUSTER_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/searchClusterNoindexTargetMarker.mjs';

const GOOD_PAGE = `
  <html>
    <head>
      <meta name=description content="Guida pratica ai servizi per frontalieri, con informazioni aggiornate e link utili.">
      <meta property="og:title" content="Guida > servizi per frontalieri">
      <meta property="og:description" content="Guida pratica ai servizi per frontalieri, con informazioni aggiornate e link utili.">
      <meta content="https://frontaliereticino.ch/en/guide/" property="og:url">
      <link href="https://frontaliereticino.ch/en/guide/" rel="canonical">
    </head>
    <body>
      <img src="/hero.webp" alt="Servizi per frontalieri">
      <img src="/decorative.webp" role="presentation none">
    </body>
  </html>
`;

describe('validateBestPracticeSeo', () => {
  it('accepts complete canonical, social, description, and image metadata', () => {
    expect(validateBestPracticeSeo(GOOD_PAGE, 'en/guide')).toEqual([]);
  });

  it('reports actionable advisory findings without treating them as blocking errors', () => {
    const html = `
      <meta name=description content="Breve">
      <link rel="canonical" href="/en/guide">
      <meta property="og:title" content="Guida">
      <meta name="twitter:title" content="Guida">
      <img src="/hero.webp">
    `;

    const issues = validateBestPracticeSeo(html, 'en/guide');
    const types = issues.map(issue => issue.type);

    expect(types).toEqual(expect.arrayContaining([
      'canonicalNotAbsolute',
      'canonicalMissingTrailingSlash',
      'missingOgDescription',
      'missingOgUrl',
      'partialTwitterCard',
      'shortMetaDescription',
      'missingImageAlt',
    ]));
    expect(types).not.toContain('canonicalMismatch');
  });

  it('does not create advisory noise for intentional noindex or refresh pages', () => {
    expect(validateBestPracticeSeo('<meta name=robots content=noindex>', 'en/search')).toEqual([]);
    expect(validateBestPracticeSeo('<meta http-equiv="refresh" content="0;url=/">', 'en/legacy')).toEqual([]);
  });

  it('does not confuse lookalike names or quoted values with real attributes', () => {
    const html = `
      <meta data-property="og:title" data-content="fake" property="og:title" content="A > useful title">
      <meta property="og:description" content="Description with enough context to describe the page clearly to visitors and search engines.">
      <meta property="og:url" content="https://frontaliereticino.ch/en/guide/">
      <meta name=description content="Description with enough context to describe the page clearly to visitors and search engines.">
      <link data-href="https://example.com/" rel="canonical" href="https://frontaliereticino.ch/en/guide/">
      <img src="/hero.webp?alt=lookalike" data-alt="also-lookalike">
    `;

    const types = validateBestPracticeSeo(html, 'en/guide').map(issue => issue.type);
    expect(types).not.toContain('missingOgTitle');
    expect(types).not.toContain('missingOgDescription');
    expect(types).not.toContain('missingOgUrl');
    expect(types).toContain('missingImageAlt');
  });
});

describe('blocking page checks', () => {
  it('accepts HTML5-unquoted lang and viewport emitted by the real minifier', () => {
    const html = minifyHtml(`
      <!doctype html>
      <html lang="fr">
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
        </head>
      </html>
    `);

    expect(html).toMatch(/<html\s+lang=fr>/);
    expect(html).toMatch(/<meta\s+name=viewport\s+content=/);
    expect(checkLangAttribute(html, 'fr')).toBeNull();
    expect(hasMetaViewport(html)).toBe(true);
  });

  it('ignores a JSON-LD-looking script tag inside an HTML comment', () => {
    const html = `
      <!-- Documentation: <script type="application/ld+json">not JSON</script> -->
      <script type=application/ld+json>{"@type":"JobPosting"}</script>
      <script type="application/ld+json">{"@type":"FAQPage"}</script>
    `;

    expect(validateSchemas(html)).toEqual([]);
  });

  it('keeps comment-like strings inside JSON-LD and scripts: only markup comments are masked', () => {
    // Review of PR 13109: a global mask would cut through these string values.
    const jsonLd = '{"@context":"https://schema.org","@type":"Article","description":"<!--","nested":{"x":"-->"}}';
    expect(validateSchemas(`<script type="application/ld+json">${jsonLd}</script>`)).toEqual([]);

    // A `<!--` inside an inline script must not hide the real tags after it.
    const html = '<script>var s = "<!--";</script><html lang=fr><meta name=viewport content="width=device-width"><script>var e = "-->";</script>';
    expect(checkLangAttribute(html, 'fr')).toBeNull();
    expect(hasMetaViewport(html)).toBe(true);

    // Markup comments are still blanked, newlines kept so offsets survive.
    const masked = maskHtmlCommentsOutsideRawText('a<!-- x\ny -->b<script>"<!--"</script>');
    expect(masked).toBe('a      \n     b<script>"<!--"</script>');
  });

  it('lets FAQPage sit next to the main entity, and still blocks two different main entities', () => {
    const jobDetail = validateSchemas(`
      <script type="application/ld+json">{"@type":"JobPosting"}</script>
      <script type="application/ld+json">{"@type":"FAQPage"}</script>
      <script type="application/ld+json">{"@type":"WebPage"}</script>
    `);
    const glossary = validateSchemas(`
      <script type="application/ld+json">{"@graph":[{"@type":"DefinedTerm"},{"@type":"FAQPage"}]}</script>
    `);
    const conflict = validateSchemas(`
      <script type="application/ld+json">{"@type":"Article"}</script>
      <script type="application/ld+json">{"@type":"JobPosting"}</script>
    `);

    expect(jobDetail).toEqual([]);
    expect(glossary).toEqual([]);
    expect(conflict).toEqual([
      expect.objectContaining({ type: 'conflicting-schemas', detail: 'Multiple primary schemas: Article, JobPosting' }),
    ]);
  });

  it('keeps duplicate and genuinely invalid JSON-LD blocking', () => {
    const duplicate = validateSchemas(`
      <script type="application/ld+json">{"@type":"FAQPage"}</script>
      <script type="application/ld+json">{"@type":"FAQPage"}</script>
    `);
    const invalid = validateSchemas('<script type="application/ld+json">not JSON</script>');

    expect(duplicate).toEqual([
      expect.objectContaining({ type: 'conflicting-schemas' }),
    ]);
    expect(invalid).toEqual([
      expect.objectContaining({ type: 'invalid-json' }),
    ]);
  });

  it('recognizes marked noindex/meta-refresh redirect bridges', () => {
    const html = `${REDIRECT_STUB_MARKER}
      <html lang="it">
        <meta name="robots" content="noindex,follow">
        <meta http-equiv=refresh content="0; url=/cerca-lavoro-ticino/">
      </html>`;

    expect(hasMetaRefresh(html)).toBe(true);
    expect(isIntentionalRedirectPage(html)).toBe(true);
  });

  it('recognizes only shared-marker job-board noindex targets', () => {
    const noindex = '<meta name=robots content=noindex,follow>';

    expect(isIntentionalJobBoardNoindexPage(`${JOB_BOARD_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(true);
    expect(isIntentionalJobBoardNoindexPage(noindex)).toBe(false);
    expect(isIntentionalJobBoardNoindexPage(`${JOB_BOARD_NOINDEX_TARGET_MARKER}<meta name=robots content=index,follow>`)).toBe(false);
  });

  it('recognizes only the declared noindex fallback of a moved advert, also after minification', () => {
    const noindex = '<meta name="robots" content="noindex,follow">';
    const shell = (head: string) => `<!doctype html><html lang="it"><head>${head}<title>t</title></head><body><h1>t</h1></body></html>`;
    expect(isIntentionalJobOrphanBridgeNoindexPage(minifyHtml(shell(`${JOB_ORPHAN_NOINDEX_BRIDGE_MARKER}${noindex}`)))).toBe(true);
    expect(isIntentionalJobOrphanBridgeNoindexPage(shell(noindex))).toBe(false);
    expect(isIntentionalJobOrphanBridgeNoindexPage(shell(JOB_ORPHAN_NOINDEX_BRIDGE_MARKER))).toBe(false);
  });

  // Replay 39952023039 / 40071128198: 344 pharmacy and ~2,440 municipal event
  // archive pages are noindex by their producer's decision; a declaration is
  // the producer's marker AND the noindex, never one without the other.
  it.each([
    ['pharmacy', (html: string) => isIntentionalPharmacyNoindexPage('farmacie', html), PHARMACY_NOINDEX_TARGET_MARKER],
    ['event archive', isIntentionalEventArchiveNoindexPage, EVENT_ARCHIVE_NOINDEX_TARGET_MARKER],
  ] as const)('recognizes only declared %s noindex pages', (_name, isDeclared, marker) => {
    const noindex = '<meta name=robots content=noindex,follow>';
    expect(isDeclared(`${marker}${noindex}`)).toBe(true);
    expect(isDeclared(noindex)).toBe(false);
    expect(isDeclared(`${marker}<meta name=robots content=index,follow>`)).toBe(false);
    expect(isDeclared(`${JOB_BOARD_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(false);
  });

  it.each([
    [
      'event detail',
      'eventi/ginevra/geneve/ehc-kloten-geneve-servette-hc-2026-11-15',
      `<div data-events-page="event_detail"></div>${EVENT_DETAIL_NOINDEX_TARGET_MARKER}`,
      isIntentionalEventDetailNoindexPage,
    ],
    [
      'automatic sector hub',
      'cerca-lavoro-ticino/settore/tecnica',
      AUTO_SECTOR_HUB_NOINDEX_TARGET_MARKER,
      isIntentionalAutoSectorHubNoindexPage,
    ],
    [
      'profilo azienda localizzato',
      '/fr/aziende/esempio/',
      EMPLOYER_PROFILE_NOINDEX_MARKER,
      isIntentionalEmployerProfileNoindexPage,
    ],
    [
      'company canton bridge',
      'fr/trouver-emploi-valais/entreprise-hilti',
      COMPANY_CANTON_NOINDEX_BRIDGE_MARKER,
      isIntentionalCompanyCantonBridgeNoindexPage,
    ],
  ] as const)('recognizes only marked %s noindex pages', (_name, pagePath, marker, isDeclared) => {
    const noindex = '<meta name=robots content=noindex,follow>';
    expect(isDeclared(pagePath, `${marker}${noindex}`)).toBe(true);
    expect(isDeclared(pagePath, noindex)).toBe(false);
    expect(isDeclared(pagePath, `${marker}<meta name=robots content=index,follow>`)).toBe(false);
    expect(isDeclared('en/search/example', `${marker}${noindex}`)).toBe(false);
  });

  // Run 53231711553: /de/jobs-in-graubunden/unternehmen-… carried the marker and
  // was still reported, because the route only accepted `jobs-im-`.
  it.each([
    'cerca-lavoro-grigioni/azienda-vokus-personal-ag',
    'en/find-jobs-graubunden/company-vokus-personal-ag',
    'de/jobs-in-graubunden/unternehmen-vokus-personal-ag',
    'de/jobs-im-tessin/unternehmen-vokus-personal-ag',
    'fr/trouver-emploi-grisons/entreprise-vokus-personal-ag',
  ])('accepts the declared company-canton bridge on %s', (pagePath) => {
    const noindex = '<meta name=robots content=noindex,follow>';
    expect(declaredNoindexKindOf(pagePath, `${COMPANY_CANTON_NOINDEX_BRIDGE_MARKER}${noindex}`)).toBe('companyCantonBridge');
    expect(declaredNoindexKindOf(pagePath, noindex)).toBeNull();
  });

  it.each([
    ['municipalityBridge', MUNICIPALITY_NOINDEX_BRIDGE_MARKER],
    ['weeklyEmployersArchive', WEEKLY_EMPLOYERS_ARCHIVE_NOINDEX_MARKER],
    ['newsletterPreferences', NEWSLETTER_PREFERENCES_NOINDEX_TARGET_MARKER],
    ['currencyWidget', CURRENCY_WIDGET_NOINDEX_TARGET_MARKER],
    ['jobMarketSnapshot', JOB_MARKET_SNAPSHOT_NOINDEX_MARKER],
    ['searchCluster', SEARCH_CLUSTER_NOINDEX_TARGET_MARKER],
  ] as const)('accepts the %s noindex only when its producer declares it', (kind, marker) => {
    const noindex = '<meta name=robots content=noindex,follow>';
    expect(declaredNoindexKindOf('en/example', `${marker}${noindex}`)).toBe(kind);
    expect(declaredNoindexKindOf('en/example', noindex)).toBeNull();
    expect(declaredNoindexKindOf('en/example', `${marker}<meta name=robots content=index,follow>`)).toBeNull();
  });

  it.each([
    'eventi/ginevra/geneve/ehc-kloten-geneve-servette-hc-2026-11-15',
    'en/events/geneva/geneva/ehc-kloten-geneve-servette-hc-2026-11-15',
    'de/veranstaltungen/genf/geneve/ehc-kloten-geneve-servette-hc-2026-11-15',
    'fr/evenements/geneve/geneve/ehc-kloten-geneve-servette-hc-2026-11-15',
  ])('accepts declared noindex on localized event detail route %s', (pagePath) => {
    const html = `<div data-events-page="event_detail"></div>${EVENT_DETAIL_NOINDEX_TARGET_MARKER}<meta name=robots content=noindex,follow>`;
    expect(isIntentionalEventDetailNoindexPage(pagePath, html)).toBe(true);
  });

  it('recognizes only marked deep-pagination noindex pages', () => {
    const noindex = '<meta name=robots content=noindex,follow>';
    expect(isIntentionalPaginationNoindexPage(`${PAGINATION_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(true);
    expect(isIntentionalPaginationNoindexPage(noindex)).toBe(false);
    expect(isIntentionalPaginationNoindexPage(`${PAGINATION_NOINDEX_TARGET_MARKER}<meta name=robots content=index,follow>`)).toBe(false);
    expect(isIntentionalPaginationNoindexPage(`${JOB_BOARD_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(false);
  });

  it('recognizes only marked article noindex targets on article routes', () => {
    const noindex = '<meta name=robots content=noindex,follow>';
    const articlePath = 'en/cross-border-articles/example-article';
    expect(isArticleRoutePage(articlePath)).toBe(true);
    expect(isIntentionalArticleNoindexPage(articlePath, `${ARTICLE_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(true);
    expect(isIntentionalArticleNoindexPage('en/search/example', `${ARTICLE_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(false);
    expect(isIntentionalArticleNoindexPage(articlePath, noindex)).toBe(false);
    expect(isIntentionalArticleNoindexPage(articlePath, `${ARTICLE_NOINDEX_TARGET_MARKER}<meta name=robots content=index,follow>`)).toBe(false);
  });

  it('recognizes only marked noindex plate-auction detail targets', () => {
    const noindex = '<meta name=robots content=noindex,follow>';
    const auctionPath = 'fr/encheres-plaques-suisses/bale-ville-bs/bs9608-moto';
    expect(isPlateAuctionRoutePage(auctionPath)).toBe(true);
    expect(isIntentionalPlateAuctionNoindexPage(auctionPath, `${PLATE_AUCTION_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(true);
    expect(isIntentionalPlateAuctionNoindexPage('fr/enchères/example', `${PLATE_AUCTION_NOINDEX_TARGET_MARKER}${noindex}`)).toBe(false);
    expect(isIntentionalPlateAuctionNoindexPage(auctionPath, noindex)).toBe(false);
    expect(isIntentionalPlateAuctionNoindexPage(auctionPath, `${PLATE_AUCTION_NOINDEX_TARGET_MARKER}<meta name=robots content=index,follow>`)).toBe(false);
  });

  it('classifies an owner article consolidation apart, and still flags a canonical to the section hub', () => {
    const page = (self: string, canonical: string) => GOOD_PAGE
      .replace('https://frontaliereticino.ch/en/guide/" property="og:url"', `${canonical}" property="og:url"`)
      .replace('<link href="https://frontaliereticino.ch/en/guide/" rel="canonical">', `<link href="${canonical}" rel="canonical">`)
      .replace(/en\/guide/g, self);
    const shadowed = 'en/cross-border-articles/kindergarten-educator-ticino-salary-requirements';
    const winner = 'https://frontaliereticino.ch/en/cross-border-articles/frontalier-educator-ticino-salary-requirements/';
    const types = (html: string, p: string) => validateBestPracticeSeo(html, p).map((i) => `${i.type}:${i.type === 'declaredCanonical' ? i.detail : ''}`);
    expect(types(page(shadowed, winner), shadowed)).toContain('declaredCanonical:article-consolidation');
    expect(types(page(shadowed, 'https://frontaliereticino.ch/en/cross-border-articles/'), shadowed)).toContain('canonicalMismatch:');
  });
});

describe('collectHtmlFiles', () => {
  it('handles a child directory with more pages than a spread call can accept', () => {
    const pageCount = 130_000;
    const entries = Array.from({ length: pageCount }, (_, index) => `page-${index}`);
    const fakeFs = {
      readdirSync(dir: string) {
        if (dir === 'dist') return ['section'];
        if (dir === 'dist/section') return entries;
        return ['index.html'];
      },
      statSync(filePath: string) {
        return { isDirectory: () => !filePath.endsWith('index.html') };
      },
    };

    expect(collectHtmlFiles('dist', '', fakeFs)).toHaveLength(pageCount);
  });
});
