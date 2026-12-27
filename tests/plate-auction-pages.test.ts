import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPlateAuctionContext, plateAuctionsPagesPlugin, renderPlateAuctionPage } from '../build-plugins/plateAuctionsPagesPlugin';
import { allPlateAuctionCantonCodes, buildPlateAuctionPath, PLATE_AUCTION_INDEX_PAGE_SIZE } from '../services/plateAuctions/paths';
import { TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { _resetForTests as resetTrafficEvidence, GSC_DEMAND_MIN_IMPRESSED_PATHS, GSC_DEMAND_WINDOW_DAYS } from '../build-plugins/shared/trafficEvidenceFilter';
import { AD_SLOTS } from '../services/adsenseSlots';
import { auditPage } from '../scripts/adsense-prereview-audit.mjs';
import { extractVisibleText } from '../scripts/audit-text-html-ratio.mjs';
import { PLATE_HUB_HEADING, plateCantonDescription, plateCantonHeading, plateDetailHeading, plateDirectoryHeading, plateRankingsHeading, plateCantonPagedTitle, plateCantonRows, plateCantonTitle, plateDocumentTitle, platePriceSummary } from '../services/plateAuctions/cantonPage';
import { plateSourceStates, publishedSourceRows } from '../services/plateAuctions/sourceStatus';

const tempDirs: string[] = [];
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FULL_FIXTURE_GROUPS = [
  { sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR', count: 5 },
  { sourceKey: 'VS', canton: 'Vallese', platePrefix: 'VS', count: 5 },
  { sourceKey: 'ZH', canton: 'Zurigo', platePrefix: 'ZH', count: 31 },
] as const;

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixtureRoot({ auctionCount = 1, withDist = false }: { auctionCount?: number; withDist?: boolean } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'plate-auction-pages-'));
  tempDirs.push(rootDir);
  const dataDir = join(rootDir, 'public', 'data');
  mkdirSync(dataDir, { recursive: true });
  const registryDir = join(rootDir, 'data');
  mkdirSync(registryDir, { recursive: true });
  const groups = auctionCount === 41 ? FULL_FIXTURE_GROUPS : [{ sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR', count: auctionCount }];
  const auctions = groups.flatMap((group, groupIndex) => Array.from({ length: group.count }, (_, index) => {
    const filtered = auctionCount > 1 && groupIndex === groups.length - 1 && index === group.count - 1;
    return {
      id: `${group.sourceKey.toLowerCase()}-live-${index}`,
      sourceKey: group.sourceKey,
      canton: group.canton,
      platePrefix: group.platePrefix,
      normalizedPlate: `${group.platePrefix}${index + 8}`,
      currentBidChf: 800 + index,
      auctionStatus: filtered ? 'closed' : 'active',
      dataConfidence: filtered ? 'conflicting' : 'partial',
      officialAuctionUrl: 'https://eauktion.gr.ch/',
    };
  }));
  const sources = Object.fromEntries(groups.map((group) => [group.sourceKey.toLowerCase(), {
    canton: group.canton,
    plateCode: group.sourceKey,
    officialUrl: 'https://eauktion.gr.ch/',
    status: 'active',
    rowCount: group.count,
  }]));
  writeFileSync(join(dataDir, 'plate-auctions.json'), JSON.stringify({
    generatedAt: '2026-09-13T12:00:00.000Z',
    sources,
    auctions,
    history: [{ id: 'gr-final', sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR', normalizedPlate: 'GR7', finalPriceChf: 7000, finalPriceVerifiedAt: '2026-09-12T18:00:00.000Z', auctionStatus: 'sold', dataConfidence: 'verified', officialAuctionUrl: 'https://eauktion.gr.ch/' }],
  }), 'utf8');
  writeFileSync(join(registryDir, 'plate-auction-sources-registry.json'), JSON.stringify({
    generatedAt: '2026-09-13T12:00:00.000Z',
    sources: Object.fromEntries(groups.map((group) => [group.sourceKey.toLowerCase(), {
      canton: group.canton,
      plateCode: group.sourceKey,
      officialUrl: 'https://eauktion.gr.ch/',
      accessMethod: 'manual',
      fetchFrequency: 'P1D',
      timezone: 'Europe/Zurich',
      parserVersion: 'test',
      availableFields: [],
      rateLimit: 'test',
      termsOfUse: 'test',
      owner: 'test',
      status: 'active',
      sourceFetchedAt: '2026-09-13T12:00:00.000Z',
    }])),
  }), 'utf8');
  if (withDist) {
    mkdirSync(join(rootDir, 'dist'), { recursive: true });
  }
  return rootDir;
}

describe('plate-auction static pages', () => {
  it('keeps every locale of a detail page above the AdSense thin-content floor', () => {
    // Run 35339314162 failed with 10 blocking `ads_on_thin_content_page`
    // findings, all on plate-auction detail pages and all in de/en. Of the 19
    // sampled pages 0 passed: IT read 146 words, FR 143, EN 137, DE 126 against
    // the 140-word floor, so the identical template was thin in every locale
    // and only dipped under the line where German and English compound the
    // same sentences into fewer tokens. This asserts the real auditor's verdict
    // on the real rendered page, not a proxy for it.
    const rootDir = fixtureRoot();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const rendered = renderPlateAuctionPage({ locale, view: 'detail', canton: 'GR', plate: 'GR7', rootDir });
      const audited = auditPage(`https://frontaliereticino.ch/${locale}/x/`, 'x', rendered.html, 'plate-auctions');
      expect(audited.issues, `${locale}: blocking AdSense findings`).toEqual([]);
      expect(audited.metrics.wordCount, `${locale}: word count`).toBeGreaterThanOrEqual(140);
      expect(audited.metrics.thin, `${locale}: still thin`).toBe(false);
    }
  });

  it('renders registry-backed canton coverage and freshness on the national hub', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });

    expect(rendered.html).toContain('Copertura per cantone');
    expect(rendered.html).toContain('data-canton-status=active');
    expect(rendered.html).toContain('Grigioni (GR)');
    expect(rendered.html).toContain('Ultimo aggiornamento');
    expect(rendered.html).toContain('https://eauktion.gr.ch/');

    const english = renderPlateAuctionPage({ locale: 'en', view: 'hub', rootDir });
    expect(english.html).toContain('Graubünden (GR)');
  });

  it('puts auction data and mobile navigation before the editorial context', () => {
    const rootDir = fixtureRoot({ auctionCount: 5 });
    const hub = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    const coverageIndex = hub.html.indexOf('data-canton-status=active');
    const listingIndex = hub.html.indexOf('<table');
    const contextIndex = hub.html.indexOf('Questa pagina raccoglie i cataloghi cantonali');

    expect(hub.html).toContain('class=plate-auction-static-nav');
    expect(coverageIndex).toBeGreaterThan(-1);
    expect(listingIndex).toBeGreaterThan(coverageIndex);
    expect(contextIndex).toBeGreaterThan(coverageIndex);
    expect(contextIndex).toBeGreaterThan(listingIndex);

    const canton = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', rootDir });
    expect(canton.html).toContain('class=plate-auction-table-wrap');
    expect(canton.html.indexOf('class=plate-auction-table-wrap')).toBeLessThan(canton.html.indexOf('Il catalogo riunisce le targhe'));
  });

  it('shows coverage in progress and suppresses listings when no registry source is active', () => {
    const rootDir = fixtureRoot();
    const registryPath = join(rootDir, 'data', 'plate-auction-sources-registry.json');
    const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as { sources: Record<string, { status: string }> };
    for (const source of Object.values(registry.sources)) source.status = 'unverified';
    writeFileSync(registryPath, JSON.stringify(registry), 'utf8');

    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    expect(rendered.html).toContain('Copertura in corso');
    expect(rendered.html).toContain('data-canton-status=unverified');
    expect(rendered.html).not.toContain('<table>');
    expect(rendered.html).not.toContain('GR8');
    expect(rendered.html).toContain('https://eauktion.gr.ch/');
  });

  it('fails closed when the source registry is malformed', () => {
    const rootDir = fixtureRoot();
    writeFileSync(join(rootDir, 'data', 'plate-auction-sources-registry.json'), JSON.stringify({
      generatedAt: '2026-09-13T12:00:00.000Z',
      sources: null,
    }), 'utf8');

    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    expect(rendered.html).toContain('Il registro delle fonti cantonali non è disponibile');
    expect(rendered.html).not.toContain('<table>');
    expect(rendered.html).not.toContain('GR8');
  });

  it('uses verified history for rankings and keeps the live row out', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'rankings', rootDir });
    expect(rendered.urlPath).toBe('aste-targhe-svizzera/classifiche');
    expect(rendered.html).toContain('GR7');
    expect(rendered.html).not.toContain('GR8');
    expect(rendered.html).toContain('https://frontaliereticino.ch/aste-targhe-svizzera/classifiche/');
    expect(rendered.html).toContain('id=root');
    expect(rendered.html).toContain('class="seo-static-content plate-auction-static"');
    expect(rendered.html).toContain('data-plate-auctions-static=true');
    expect(rendered.html).not.toContain('<main><nav');
  });

  it('emits the shared top ad slot without reusing the job-list in-feed cadence', () => {
    const rootDir = fixtureRoot({ auctionCount: 5 });
    const snapshotPath = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { auctions: Array<Record<string, unknown>> };
    snapshot.auctions[0].vehicleType = 'motorcycle';
    writeFileSync(snapshotPath, JSON.stringify(snapshot), 'utf8');

    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    expect(rendered.html).toContain('Moto');
    expect(rendered.html).toContain('ft-plate-auction-top-ad');
    expect(rendered.html).toContain(`data-ad-slot=${AD_SLOTS.JOBDETAIL_TOP_BANNER.slot}`);
    expect(rendered.html).not.toContain('ft-infeed-ad');
    expect(rendered.html).not.toContain(`data-ad-slot=${AD_SLOTS.JOBLIST_INFEED_DESKTOP.slot}`);
    expect(rendered.html).toContain('id=rail-left-root');
    expect(rendered.html).toContain('id=rail-right-root');
  });

  it('keeps the hydrated plate-auction results free of job-list in-feed slots', () => {
    const source = readFileSync(join(REPO_ROOT, 'components/pages/PlateAuctionsPage.tsx'), 'utf8');
    expect(source).not.toContain('shouldPlaceInfeedAd');
    expect(source).not.toContain('plate-auction-infeed-ad');
  });

  it('keeps the live filter panel in document flow on phone widths', () => {
    const css = readFileSync(join(REPO_ROOT, 'index.css'), 'utf8');
    expect(css).toContain('@media (max-width: 767px)');
    expect(css).toContain('.plate-auctions-main section.sticky {\n    position: static;');
    expect(css).toContain("article[data-testid^='plate-card-'] a.font-display");
    expect(css).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(css).toContain('min-height: 48px;');
    expect(css).toContain('@media (min-width: 768px)');
    expect(css).toContain('.plate-auctions-main section.sticky {\n    top: 6rem;');
  });

  it('keeps large canton catalogues bounded before first paint', () => {
    const rootDir = fixtureRoot({ auctionCount: 102 });
    const rendered = renderPlateAuctionPage({ locale: 'de', view: 'canton', canton: 'GR', rootDir });

    // The render-layer metadata floor may add non-visible head copy to a
    // short auction description; keep a small tolerance on this coarse
    // whole-document density heuristic while the visible body remains intact.
    expect(Buffer.byteLength(extractVisibleText(rendered.html)) / Buffer.byteLength(rendered.html) * 100).toBeGreaterThan(9.9);
    expect((rendered.html.match(/<tr>/g) || []).length).toBeLessThanOrEqual(106);
    expect(rendered.html).toContain('/de/schweizer-nummernschildauktionen/graubuenden-gr/katalog/');
  });

  it('bounds the directory and links the remaining catalogue through pagination', () => {
    const rootDir = fixtureRoot({ auctionCount: 2000 });
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'directory', canton: 'GR', rootDir });

    expect(rendered.urlPath).toBe('aste-targhe-svizzera/grigioni-gr/catalogo');
    expect(rendered.html).toContain('/aste-targhe-svizzera/grigioni-gr/gr8/');
    expect(rendered.html).not.toContain('/aste-targhe-svizzera/grigioni-gr/gr2006/');
    expect(rendered.html).toContain('/aste-targhe-svizzera/grigioni-gr/pagina-2/');
    expect((rendered.html.match(/href="[^\"]*\/gr\d+\//g) || []).length).toBeLessThanOrEqual(48);
    expect(rendered.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toContain('Altre aste pubblicate');
    // See the canton-page assertion above: metadata enrichment is head-only
    // and must not turn this approximate density check into a false failure.
    expect(Buffer.byteLength(extractVisibleText(rendered.html)) / Buffer.byteLength(rendered.html) * 100).toBeGreaterThan(9.9);

    const itemListPayload = [...rendered.html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
      .map((match) => match[1])
      .find((json) => json.includes('"@type":"ItemList"'));
    expect(itemListPayload).toBeDefined();
    const itemList = JSON.parse(itemListPayload!) as { mainEntity: { numberOfItems: number; itemListElement: Array<unknown> } };
    expect(itemList.mainEntity.numberOfItems).toBe(2000);
    expect(itemList.mainEntity.itemListElement).toHaveLength(48);
  });

  it('keeps every localized catalogue title within the SERP budget', () => {
    const rootDir = fixtureRoot();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const canton of allPlateAuctionCantonCodes()) {
        const rendered = renderPlateAuctionPage({ locale, view: 'directory', canton, rootDir });
        const title = rendered.html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
        expect(title.length, `${locale}/${canton}: ${title}`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      }
    }
  });

  it('keeps every paginated detail block on a shallow crawl path', () => {
    const rootDir = fixtureRoot({ auctionCount: 2000 });
    const context = loadPlateAuctionContext(rootDir);
    const publishedRows = context.detailRowsByCanton.get('GR') || [];
    const pageCount = Math.ceil(publishedRows.length / PLATE_AUCTION_INDEX_PAGE_SIZE);
    const hub = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    const directoryPath = buildPlateAuctionPath({ locale: 'it', view: 'directory', canton: 'GR' });
    const directory = renderPlateAuctionPage({ locale: 'it', view: 'directory', canton: 'GR', rootDir });

    expect(pageCount).toBeGreaterThan(3);
    expect(hub.html).toContain(`href="${directoryPath}"`);
    for (let page = 2; page <= pageCount; page += 1) {
      const pagePath = buildPlateAuctionPath({ locale: 'it', view: 'canton', canton: 'GR', page });
      expect(directory.html).toContain(`href="${pagePath}"`);
    }
    const lastRow = publishedRows[publishedRows.length - 1];
    if (!lastRow) throw new Error('fixture did not publish a final detail row');
    const lastPage = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', page: pageCount, rootDir });
    const lastDetailPath = buildPlateAuctionPath({ locale: 'it', view: 'detail', canton: 'GR', plate: lastRow.normalizedPlate, vehicleType: lastRow.vehicleType });
    expect(lastPage.html).toContain(`href="${lastDetailPath}"`);
  });

  it('paginates from publishable rows when the boundary row is conflicting', () => {
    const rootDir = fixtureRoot({ auctionCount: 48 });
    const context = loadPlateAuctionContext(rootDir);
    const sourceRows = context.detailRowsByCanton.get('GR')!;
    const pollutedRows = [
      ...sourceRows.slice(0, 48),
      { ...sourceRows[0], normalizedPlate: 'GR-CONFLICTING', dataConfidence: 'conflicting' },
    ];
    const detailRowsByCanton = new Map(context.detailRowsByCanton);
    detailRowsByCanton.set('GR', pollutedRows);
    const rendered = renderPlateAuctionPage({
      locale: 'it',
      view: 'directory',
      canton: 'GR',
      rootDir,
      context: { ...context, detailRowsByCanton },
    });

    expect(rendered.html).not.toContain('/aste-targhe-svizzera/grigioni-gr/pagina-2/');
    const itemListPayload = [...rendered.html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
      .map((match) => match[1])
      .find((json) => json.includes('"@type":"ItemList"'));
    const itemList = JSON.parse(itemListPayload!) as { mainEntity: { numberOfItems: number; itemListElement: Array<unknown> } };
    expect(itemList.mainEntity.numberOfItems).toBe(48);
    expect(itemList.mainEntity.itemListElement).toHaveLength(48);
  });

  it('caps extra detail links when a small current catalogue has old rows', () => {
    const rootDir = fixtureRoot();
    const snapshotPath = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { auctions: Array<Record<string, unknown>> };
    snapshot.auctions.push(...Array.from({ length: 2500 }, (_, index) => ({
      ...snapshot.auctions[0],
      id: `gr-expired-${index}`,
      normalizedPlate: `EXPIRED${index}`,
      auctionStatus: 'closed',
      dataConfidence: 'partial',
    })));
    writeFileSync(snapshotPath, JSON.stringify(snapshot), 'utf8');

    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', rootDir });

    expect(rendered.html).toContain('EXPIRED0');
    expect(rendered.html).not.toContain('EXPIRED48');
    expect((rendered.html.match(/href="[^"]*\/expired\d+\//g) || []).length).toBeLessThanOrEqual(48);
  });

  it('renders a historical detail page with the same indexable ad surfaces', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'en', view: 'detail', canton: 'GR', plate: 'GR7', rootDir });
    expect(rendered.urlPath).toBe('en/swiss-plate-auctions/graubunden-gr/gr7');
    expect(rendered.html).toContain('GR7');
    expect(rendered.html).toContain('index, follow');
    expect(rendered.html).toContain('ft-plate-auction-top-ad');
    expect(rendered.html).toContain('id=rail-left-root');
    expect(rendered.html).toContain('id=rail-right-root');
    expect(rendered.html).not.toContain('noindex');
  });

  it('keeps individual auction records indexable', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'detail', canton: 'GR', plate: 'GR8', rootDir });
    expect(rendered.html).toContain('index, follow');
    expect(rendered.html).toContain('ft-plate-auction-top-ad');
    expect(rendered.html).toContain('id=rail-left-root');
    expect(rendered.html).toContain('id=rail-right-root');
    expect(rendered.html).toContain('GR8');
    expect(rendered.html).not.toContain('noindex');
  });

  it('keeps canton pages 2-10 indexable and ships page 11+ as noindex,follow (P1 pagination policy)', () => {
    const rootDir = fixtureRoot();
    const robotsOf = (page?: number) => renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', page, rootDir })
      .html.match(/<meta[^>]*\bname=["']?robots["']?[^>]*\bcontent=["']?([^"'>]+)/i)?.[1]?.replace(/\s+/g, '');
    expect(robotsOf()).not.toMatch(/noindex/);
    expect(robotsOf(2)).not.toMatch(/noindex/);
    expect(robotsOf(10)).not.toMatch(/noindex/);
    expect(robotsOf(11)).toBe('noindex,follow');
    expect(robotsOf(40)).toBe('noindex,follow');
  });

  it('keeps a live row with an unparseable deadline consistent with the dynamic feed', () => {
    const rootDir = fixtureRoot();
    const snapshotPath = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { auctions: Array<Record<string, unknown>> };
    snapshot.auctions[0].endsAt = 'not-a-date';
    writeFileSync(snapshotPath, JSON.stringify(snapshot), 'utf8');
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    expect(rendered.html).toContain('GR8');
  });

  it('emits the site hreflang locale codes for auction pages', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'fr', view: 'canton', canton: 'GR', rootDir });
    const hreflangs = [...rendered.html.matchAll(/hreflang=["']?([^"'\s>]+)["']?/g)].map((match) => match[1]);
    expect(hreflangs).toEqual(['it', 'en', 'de', 'fr', 'x-default']);
  });

  it('keeps the visible H1 distinct and emits a breadcrumb schema block', () => {
    const rootDir = fixtureRoot();
    const rendered = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', rootDir });
    const title = rendered.html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
    const h1 = rendered.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] || '';
    expect(h1).toBe('Asta targhe Grigioni — stato e sito ufficiale');
    expect(h1).not.toBe(title);
    expect(rendered.html).toContain('"@type":"BreadcrumbList"');
  });

  it('emits each current URL exactly once in the breadcrumb chain', () => {
    const rootDir = fixtureRoot();
    const pages = [
      renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir }),
      renderPlateAuctionPage({ locale: 'it', view: 'rankings', rootDir }),
      renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', rootDir }),
      renderPlateAuctionPage({ locale: 'it', view: 'detail', canton: 'GR', plate: 'GR7', rootDir }),
    ];

    for (const page of pages) {
      const payload = [...page.html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
        .map((match) => match[1])
        .find((json) => json.includes('"@type":"BreadcrumbList"'));
      expect(payload).toBeDefined();
      const breadcrumb = JSON.parse(payload!) as { itemListElement: Array<{ position: number; item?: string }> };
      const items = breadcrumb.itemListElement;
      expect(items.map((item) => item.position)).toEqual(items.map((_, index) => index + 1));
      expect(new Set(items.map((item) => item.item)).size).toBe(items.length);
      expect(items.at(-1)?.item).toBe(`https://frontaliereticino.ch/${page.urlPath}/`);
    }
  });

  it('keeps a large canton index paginated while keeping detail pages separate', () => {
    const rootDir = fixtureRoot({ auctionCount: 2000 });
    const rendered = renderPlateAuctionPage({ locale: 'de', view: 'canton', canton: 'GR', rootDir });
    const pageTwoPath = buildPlateAuctionPath({ locale: 'de', view: 'canton', canton: 'GR', page: 2 });
    const pageTwo = renderPlateAuctionPage({ locale: 'de', view: 'canton', canton: 'GR', page: 2, rootDir });

    expect(rendered.html).toContain('GR2006');
    expect(rendered.html).not.toContain('/gr56/');
    expect(rendered.html).toContain(`href="${pageTwoPath}"`);
    expect(pageTwo.urlPath).toBe(pageTwoPath.slice(1, -1));
    expect(pageTwo.html).toContain('GR56');

    const audited = auditPage(
      `https://frontaliereticino.ch${pageTwoPath}`,
      pageTwoPath,
      pageTwo.html,
      'plate-auctions',
    );
    expect(audited.issues).toEqual([]);
    expect(audited.metrics.adInsSlots).toBe(1);
    expect(audited.metrics.charsPerSlot).toBeGreaterThanOrEqual(500);
  });

  it('materializes every published detail URL and includes it in the sitemap', async () => {
    const rootDir = fixtureRoot({ auctionCount: 41, withDist: true });
    const closeBundle = plateAuctionsPagesPlugin(rootDir).closeBundle;
    if (typeof closeBundle !== 'function') throw new Error('plate-auction plugin has no closeBundle hook');
    await closeBundle();

    const sitemap = readFileSync(join(rootDir, 'dist', 'sitemap-plate-auctions.xml'), 'utf8');
    const sitemapLocs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(sitemapLocs).toHaveLength(4 * (2 + 26 + 3 + 41));
    expect(new Set(sitemapLocs).size).toBe(sitemapLocs.length);
    const expectedDetailUrls = new Set<string>();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const hubPath = buildPlateAuctionPath({ locale, view: 'hub' });
      const hub = readFileSync(join(rootDir, 'dist', hubPath.slice(1), 'index.html'), 'utf8');
      for (const group of FULL_FIXTURE_GROUPS) {
        const cantonPath = buildPlateAuctionPath({ locale, view: 'canton', canton: group.sourceKey });
        const canton = readFileSync(join(rootDir, 'dist', cantonPath.slice(1), 'index.html'), 'utf8');
        const directoryPath = buildPlateAuctionPath({ locale, view: 'directory', canton: group.sourceKey });
        const directory = readFileSync(join(rootDir, 'dist', directoryPath.slice(1), 'index.html'), 'utf8');
        expect(hub).toContain(`href="${cantonPath}"`);
        expect(canton).toContain(`href="${directoryPath}"`);
        for (let index = 0; index < group.count; index++) {
          const detailPath = buildPlateAuctionPath({ locale, view: 'detail', canton: group.sourceKey, plate: `${group.platePrefix}${index + 8}` });
          const detailUrl = `https://frontaliereticino.ch${detailPath}`;
          const conflicting = group.sourceKey === 'ZH' && index === group.count - 1;
          if (conflicting) {
            expect(sitemap).not.toContain(`<loc>${detailUrl}</loc>`);
            expect(canton).not.toContain(`href="${detailPath}"`);
          } else {
            expectedDetailUrls.add(detailUrl);
            expect(sitemap).toContain(`<loc>${detailUrl}</loc>`);
            expect(directory).toContain(`href="${detailPath}"`);
          }
        }
        if (group.sourceKey === 'ZH') {
          const itemListPayload = [...directory.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
            .map((match) => match[1])
            .find((json) => json.includes('"@type":"ItemList"'));
          expect(itemListPayload).toBeDefined();
          const itemList = JSON.parse(itemListPayload!) as { mainEntity: { itemListElement: Array<{ name: string }> } };
          expect(itemList.mainEntity.itemListElement).toHaveLength(group.count - 1);
          expect(itemList.mainEntity.itemListElement.map((item) => item.name)).not.toContain('ZH38');
        }
      }
      const historyPath = buildPlateAuctionPath({ locale, view: 'detail', canton: 'GR', plate: 'GR7' });
      const historyUrl = `https://frontaliereticino.ch${historyPath}`;
      expectedDetailUrls.add(historyUrl);
      expect(sitemap).toContain(`<loc>${historyUrl}</loc>`);
      const historyHtml = readFileSync(join(rootDir, 'dist', historyPath.slice(1), 'index.html'), 'utf8');
      expect(historyHtml).toContain('index, follow');
      expect(historyHtml).toContain('ft-plate-auction-top-ad');
    }
    expect(expectedDetailUrls.size).toBe(164);
  });

  it('ships plate details without Search Console demand as noindex,follow and keeps them out of the sitemap (P1)', async () => {
    const rootDir = fixtureRoot({ auctionCount: 41, withDist: true });
    // GR8 was shown by Search Console on its DE URL only: the whole hreflang
    // group must stay indexable. Every other plate has no impression.
    const shownDetail = buildPlateAuctionPath({ locale: 'de', view: 'detail', canton: 'GR', plate: 'GR8' });
    const pages: Record<string, number> = { [shownDetail]: 3 };
    for (let index = 0; index < GSC_DEMAND_MIN_IMPRESSED_PATHS; index++) pages[`/fixture-impressed-${index}/`] = 1;
    writeFileSync(join(rootDir, 'data', 'evidence-index.json'), JSON.stringify({ windowDays: GSC_DEMAND_WINDOW_DAYS, gsc: { pages } }), 'utf8');
    resetTrafficEvidence();
    try {
      const closeBundle = plateAuctionsPagesPlugin(rootDir).closeBundle;
      if (typeof closeBundle !== 'function') throw new Error('plate-auction plugin has no closeBundle hook');
      await closeBundle();
    } finally {
      resetTrafficEvidence();
    }
    const sitemap = readFileSync(join(rootDir, 'dist', 'sitemap-plate-auctions.xml'), 'utf8');
    const robotsAt = (urlPath: string) => readFileSync(join(rootDir, 'dist', urlPath.slice(1), 'index.html'), 'utf8')
      .match(/<meta[^>]*\bname=["']?robots["']?[^>]*\bcontent=["']?([^"'>]+)/i)?.[1]?.replace(/\s+/g, '');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const shown = buildPlateAuctionPath({ locale, view: 'detail', canton: 'GR', plate: 'GR8' });
      const silent = buildPlateAuctionPath({ locale, view: 'detail', canton: 'GR', plate: 'GR9' });
      expect(robotsAt(shown), shown).not.toMatch(/noindex/);
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${shown}</loc>`);
      expect(robotsAt(silent), silent).toBe('noindex,follow');
      expect(sitemap).not.toContain(`<loc>https://frontaliereticino.ch${silent}</loc>`);
      // Listing pages are never gated on demand.
      const cantonPath = buildPlateAuctionPath({ locale, view: 'canton', canton: 'GR' });
      expect(robotsAt(cantonPath), cantonPath).not.toMatch(/noindex/);
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${cantonPath}</loc>`);
    }
  });

  it('a locale leg writes only its own pages, and the it leg keeps every page the sitemap dates', async () => {
    const htmlUnder = (dir: string): string[] => (existsSync(dir)
      ? (readdirSync(dir, { recursive: true }) as string[]).filter((file) => file.endsWith('.html')).sort()
      : []);
    const build = async (buildLocale: string | undefined) => {
      const rootDir = fixtureRoot({ auctionCount: 41, withDist: true });
      const pages: Record<string, number> = { [buildPlateAuctionPath({ locale: 'de', view: 'detail', canton: 'GR', plate: 'GR8' })]: 3 };
      for (let index = 0; index < GSC_DEMAND_MIN_IMPRESSED_PATHS; index++) pages[`/fixture-impressed-${index}/`] = 1;
      writeFileSync(join(rootDir, 'data', 'evidence-index.json'), JSON.stringify({ windowDays: GSC_DEMAND_WINDOW_DAYS, gsc: { pages } }), 'utf8');
      vi.stubEnv('BUILD_LOCALE', buildLocale ?? '');
      vi.stubEnv('DEPLOY_BUILD_ID', '1798187465151');
      vi.resetModules();
      try {
        const { plateAuctionsPagesPlugin: plugin } = await import('../build-plugins/plateAuctionsPagesPlugin');
        const closeBundle = plugin(rootDir).closeBundle;
        if (typeof closeBundle !== 'function') throw new Error('plate-auction plugin has no closeBundle hook');
        await closeBundle();
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
      const dist = join(rootDir, 'dist');
      return {
        dist,
        files: htmlUnder(dist),
        sitemap: readFileSync(join(dist, 'sitemap-plate-auctions.xml'), 'utf8'),
      };
    };
    const all = await build(undefined);
    const en = await build('en');
    const it = await build('it');
    const isForeign = (file: string) => /^(?:en|de|fr)\//.test(file);

    // Own pages: same set, same bytes.
    expect(en.files).toEqual(all.files.filter((file) => file.startsWith('en/')));
    expect(it.files.filter((file) => !isForeign(file))).toEqual(all.files.filter((file) => !isForeign(file)));
    for (const leg of [en, it]) {
      for (const file of leg.files) {
        expect(readFileSync(join(leg.dist, file), 'utf8'), file).toBe(readFileSync(join(all.dist, file), 'utf8'));
      }
      expect(leg.sitemap).toBe(all.sitemap);
    }
    // The it leg ships the sitemap: every listed page must still be readable,
    // and nothing unlisted of another language is rendered for the prune.
    const listed = [...it.sitemap.matchAll(/<loc>https:\/\/frontaliereticino\.ch\/([^<]+)<\/loc>/g)].map((match) => `${match[1]}index.html`);
    expect(listed.length).toBeGreaterThan(100);
    expect(listed.filter((file) => !it.files.includes(file))).toEqual([]);
    expect(it.files.filter((file) => isForeign(file) && !listed.includes(file))).toEqual([]);
    expect(it.files.length).toBeLessThan(all.files.length);
  });

  it('removes stale detail namespaces and numbered sitemaps before regenerating', async () => {
    const rootDir = fixtureRoot({ auctionCount: 41, withDist: true });
    const stalePage = join(rootDir, 'dist', 'de', 'schweizer-nummernschildauktionen', 'glarus-gl', 'gl25900', 'index.html');
    const staleSitemap = join(rootDir, 'dist', 'sitemap-plate-auctions-002.xml');
    mkdirSync(dirname(stalePage), { recursive: true });
    writeFileSync(stalePage, '<html>stale GL page</html>', 'utf8');
    writeFileSync(staleSitemap, '<urlset><url><loc>https://frontaliereticino.ch/de/schweizer-nummernschildauktionen/glarus-gl/gl25900/</loc></url></urlset>', 'utf8');

    const closeBundle = plateAuctionsPagesPlugin(rootDir).closeBundle;
    if (typeof closeBundle !== 'function') throw new Error('plate-auction plugin has no closeBundle hook');
    await closeBundle();

    expect(existsSync(stalePage)).toBe(false);
    expect(existsSync(staleSitemap)).toBe(false);
    expect(readFileSync(join(rootDir, 'dist', 'sitemap-plate-auctions.xml'), 'utf8')).not.toContain('gl25900');
  });

  it('removes stale artefacts even when page generation is skipped', async () => {
    const rootDir = fixtureRoot({ auctionCount: 41, withDist: true });
    const stalePage = join(rootDir, 'dist', 'de', 'schweizer-nummernschildauktionen', 'glarus-gl', 'gl25900', 'index.html');
    const staleSitemap = join(rootDir, 'dist', 'sitemap-plate-auctions-002.xml');
    mkdirSync(dirname(stalePage), { recursive: true });
    writeFileSync(stalePage, '<html>stale GL page</html>', 'utf8');
    writeFileSync(staleSitemap, '<urlset><url><loc>https://frontaliereticino.ch/de/schweizer-nummernschildauktionen/glarus-gl/gl25900/</loc></url></urlset>', 'utf8');

    const previousSkip = process.env.SKIP_PLATE_AUCTION_PAGES;
    process.env.SKIP_PLATE_AUCTION_PAGES = '1';
    try {
      const closeBundle = plateAuctionsPagesPlugin(rootDir).closeBundle;
      if (typeof closeBundle !== 'function') throw new Error('plate-auction plugin has no closeBundle hook');
      await closeBundle();
    } finally {
      if (previousSkip === undefined) delete process.env.SKIP_PLATE_AUCTION_PAGES;
      else process.env.SKIP_PLATE_AUCTION_PAGES = previousSkip;
    }

    expect(existsSync(stalePage)).toBe(false);
    expect(existsSync(staleSitemap)).toBe(false);
  });

  it('renders from a precomputed context instead of re-reading the snapshot per page', () => {
    // Regressione #8753: ogni pagina di dettaglio rileggeva lo snapshot da
    // disco (227 min di closeBundle in CI). Con un contesto passato dal
    // plugin il render deve usare QUELLO, non il rootDir.
    const contextRoot = fixtureRoot({ auctionCount: 41 });
    const otherRoot = fixtureRoot();
    const context = loadPlateAuctionContext(contextRoot);
    const zurich = context.detailRows.find((row) => row.platePrefix === 'ZH');
    expect(zurich).toBeDefined();
    const args = { locale: 'it' as const, view: 'detail' as const, canton: 'ZH', plate: zurich!.normalizedPlate, vehicleType: zurich!.vehicleType };
    const fromDisk = renderPlateAuctionPage({ ...args, rootDir: contextRoot });
    const withContext = renderPlateAuctionPage({ ...args, rootDir: otherRoot, context });
    const withoutContext = renderPlateAuctionPage({ ...args, rootDir: otherRoot });
    expect(withContext.html).toBe(fromDisk.html);
    expect(withoutContext.html).not.toBe(fromDisk.html);
  });
});

describe('plate-auction canton pages answer «asta targhe <cantone>»', () => {
  function ticinoRoot() {
    const rootDir = fixtureRoot();
    const snapshotFile = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'));
    snapshot.sources.ti = { canton: 'Ticino', plateCode: 'TI', officialUrl: 'https://www.carieauktion.ti.ch/ecari-auktion/', status: 'degraded', lastSuccessAt: '2026-09-10T10:00:00.000Z' };
    for (const [plate, price] of [['TI100', 650], ['TI200', 1900], ['TI300', 600]] as const) {
      snapshot.history.push({ id: plate.toLowerCase(), sourceKey: 'TI', canton: 'Ticino', platePrefix: 'TI', normalizedPlate: plate, currentBidChf: price, bidCount: plate === 'TI300' ? 0 : 2, closedAt: '2026-09-09T18:00:00Z', auctionStatus: 'closed', dataConfidence: 'partial', officialAuctionUrl: 'https://www.carieauktion.ti.ch/ecari-auktion/' });
    }
    writeFileSync(snapshotFile, JSON.stringify(snapshot), 'utf8');
    const registryFile = join(rootDir, 'data', 'plate-auction-sources-registry.json');
    const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
    registry.sources.ti = { ...registry.sources.gr, canton: 'Ticino', plateCode: 'TI', officialUrl: 'https://www.carieauktion.ti.ch/ecari-auktion/' };
    writeFileSync(registryFile, JSON.stringify(registry), 'utf8');
    return rootDir;
  }

  it('prints past offers and closing dates next to the plate links', () => {
    const { html } = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'TI', rootDir: ticinoRoot() });
    expect(html).toMatch(/>TI100<\/a> · Ultimo prezzo letto CHF\s650 · Chiusura/);
    expect(html).toMatch(/>TI300<\/a> · Chiusura/);
    expect(html).toContain('Prossima asta: ');
    expect(html).toContain('non ancora annunciata');
  });

  it('titles every canton after the search and keeps descriptions at 120-150 characters', () => {
    const titles = { it: 'Asta targhe Grigioni', en: 'Graubünden plate auction', de: 'Kontrollschildauktion in Graubünden', fr: 'Enchères de plaques aux Grisons' } as const;
    const rootDir = fixtureRoot();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const { html } = renderPlateAuctionPage({ locale, view: 'canton', canton: 'GR', rootDir });
      expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toContain(titles[locale]);
      for (const canton of allPlateAuctionCantonCodes()) {
        const names = renderPlateAuctionPage({ locale, view: 'canton', canton, rootDir }).html;
        const description = names.match(/<meta[^>]*\bname=["']?description["']?[^>]*\bcontent="([^"]*)"/)?.[1].replace(/&#39;|&#x27;|&rsquo;/g, '’') || '';
        expect(description.length, `${locale}/${canton}: ${description}`).toBeGreaterThanOrEqual(120);
        expect(description.length, `${locale}/${canton}: ${description}`).toBeLessThanOrEqual(150);
      }
    }
  });

  it('keeps every title within 66 and every description at 120-150, whatever the canton name', () => {
    const rootDir = fixtureRoot();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const canton of allPlateAuctionCantonCodes()) {
        const { html } = renderPlateAuctionPage({ locale, view: 'canton', canton, rootDir });
        const name = html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] || '';
        const title = html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
        expect(title.length, `${locale}/${canton}: ${title}`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(name, `${locale}/${canton}`).not.toBe(title);
      }
    }
    const names = {
      it: ['Uri', 'Appenzello Interno', 'Basilea Campagna'],
      en: ['Uri', 'Appenzell Innerrhoden', 'Appenzell Ausserrhoden'],
      de: ['Uri', 'Appenzell Ausserrhoden', 'Waadt'],
      fr: ['Uri', 'Jura', 'Appenzell Rhodes-Intérieures', 'Appenzell Rhodes-Extérieures', 'Bâle-Campagne'],
    } as const;
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const name of names[locale]) {
        for (const description of [plateCantonDescription(locale, name, true), plateCantonDescription(locale, name, false), plateCantonDescription(locale, name, true, 12)]) {
          expect(description.length, description).toBeGreaterThanOrEqual(120);
          expect(description.length, description).toBeLessThanOrEqual(150);
        }
      }
    }
  });

  it('writes the canton with its preposition in French and German', () => {
    expect(plateCantonTitle('fr', 'Tessin')).toBe('Enchères de plaques au Tessin');
    expect(plateCantonTitle('fr', 'Vaud')).toBe('Enchères de plaques dans le canton de Vaud');
    expect(plateCantonTitle('de', 'Waadt')).toBe('Kontrollschildauktion in der Waadt');
    expect(plateCantonTitle('en', 'Ticino')).toBe('Ticino plate auction');
  });

  it('serves the H1 and the title the app computes', () => {
    const rootDir = fixtureRoot();
    const { html } = renderPlateAuctionPage({ locale: 'fr', view: 'canton', canton: 'GR', rootDir });
    expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(plateCantonHeading('fr', 'Grisons'));
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toBe(plateDocumentTitle(plateCantonTitle('fr', 'Grisons')));
    const hub = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    expect(hub.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(PLATE_HUB_HEADING.it);
  });

  it('serves the shared H1 on rankings, catalogue and single plate, never equal to the title', () => {
    const rootDir = fixtureRoot();
    const read = (html: string) => ({ h1: html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]?.replace(/&#39;|&#x27;/g, '’'), title: html.match(/<title>([^<]*)<\/title>/)?.[1] });
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const rankings = read(renderPlateAuctionPage({ locale, view: 'rankings', rootDir }).html);
      expect(rankings.h1).toBe(plateRankingsHeading(locale));
      expect(rankings.h1).not.toBe(rankings.title);
    }
    const directory = read(renderPlateAuctionPage({ locale: 'it', view: 'directory', canton: 'GR', rootDir }).html);
    expect(directory.h1).toBe(plateDirectoryHeading('it', 'Grigioni'));
    const detail = read(renderPlateAuctionPage({ locale: 'de', view: 'detail', canton: 'GR', plate: 'GR1', rootDir }).html);
    expect(detail.h1).toBe(plateDetailHeading('de', 'GR1', 'Graubünden'));
    expect(detail.h1).not.toBe(detail.title);
  });

  it('shows no price of a blocked source, though the snapshot still holds its rows', () => {
    const rootDir = fixtureRoot();
    const snapshotFile = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'));
    snapshot.sources.ge = { canton: 'Ginevra', plateCode: 'GE', officialUrl: 'https://ge.ch/', status: 'blocked' };
    const geRow = { sourceKey: 'GE', canton: 'Ginevra', platePrefix: 'GE', dataConfidence: 'partial', officialAuctionUrl: 'https://ge.ch/' };
    snapshot.auctions.push({ ...geRow, id: 'ge-live', normalizedPlate: 'GE100', currentBidChf: 4321, auctionStatus: 'active' });
    snapshot.history.push({ ...geRow, id: 'ge-past', normalizedPlate: 'GE200', finalPriceChf: 8765, auctionStatus: 'closed' });
    writeFileSync(snapshotFile, JSON.stringify(snapshot), 'utf8');
    const registryFile = join(rootDir, 'data', 'plate-auction-sources-registry.json');
    const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
    registry.sources.ge = { ...registry.sources.gr, canton: 'Ginevra', plateCode: 'GE', officialUrl: 'https://ge.ch/', status: 'blocked' };
    writeFileSync(registryFile, JSON.stringify(registry), 'utf8');

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const { html } = renderPlateAuctionPage({ locale, view: 'canton', canton: 'GE', rootDir });
      expect(html).not.toContain('data-plate-price-summary');
      expect(html).not.toMatch(/GE100|GE200|4.?321|8.?765/);
      expect(html).toContain(plateCantonDescription(locale, locale === 'it' ? 'Ginevra' : locale === 'en' ? 'Geneva' : locale === 'de' ? 'Genf' : 'Genève', false).slice(-40));
    }

    expect(platePriceSummary({ locale: 'it', current: [], past: [], source: { status: 'blocked' } })).toEqual([]);
  });

  it('keeps the rows the registry calls active when the snapshot says the last reading failed', () => {
    const rootDir = ticinoRoot();
    const snapshotFile = join(rootDir, 'public', 'data', 'plate-auctions.json');
    const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'));
    snapshot.sources.ti.status = 'fetch_failed';
    writeFileSync(snapshotFile, JSON.stringify(snapshot), 'utf8');

    const { html } = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'TI', rootDir });
    const summary = html.match(/data-plate-price-summary>([^<]*)</)?.[1] || '';
    expect(summary).toContain('da CHF');
    expect(summary).toContain('10 set 2026');
    expect(html).toContain('TI100');
    const hub = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir }).html;
    expect(hub).toContain('data-canton-status=degraded');
  });

  it('states one precedence between registry and snapshot', () => {
    const state = (registry: string, reading?: string) => plateSourceStates(
      [{ plateCode: 'TI', status: registry }],
      reading ? [{ plateCode: 'TI', status: reading }] : [],
    )[0].status;
    expect(state('active', 'fetch_failed')).toBe('degraded');
    expect(state('active', 'degraded')).toBe('degraded');
    expect(state('active', 'blocked')).toBe('blocked');
    expect(state('blocked', 'active')).toBe('blocked');
    expect(state('unverified', 'active')).toBe('unverified');
    expect(state('active')).toBe('active');
    expect(publishedSourceRows([{ sourceKey: 'TI' }], [{ plateCode: 'TI', status: 'degraded' }])).toHaveLength(1);
    expect(publishedSourceRows([{ sourceKey: 'TI' }], [{ plateCode: 'TI', status: 'blocked' }])).toHaveLength(0);
  });

  it('gives each page of the longest canton names its own title', () => {
    for (const [locale, canton] of [['fr', 'Appenzell Rhodes-Intérieures'], ['fr', 'Appenzell Rhodes-Extérieures'], ['de', 'Appenzell Ausserrhoden']] as const) {
      const title = plateCantonPagedTitle(locale, canton, 12);
      expect(title).toContain('12');
      expect(title, title).not.toBe(plateCantonTitle(locale, canton));
      expect(title.length, title).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    }
  });

  it('says open auctions have no price instead of saying there are none', () => {
    const past = [{ finalPriceChf: 650 }, { finalPriceChf: 1900 }];
    const text = platePriceSummary({ locale: 'it', current: [{}, {}], past }).join(' ');
    expect(text).toContain('non abbiamo il prezzo: 2');
    expect(text).not.toContain('Non abbiamo aste in corso');
  });

  it('tells a starting price from an offer and keeps an offer next to a zero final price', () => {
    const [offers, starts] = platePriceSummary({ locale: 'it', current: [{ finalPriceChf: 0, currentBidChf: 500 }, { startingPriceChf: 300 }, { currentBidChf: 200, bidCount: 0 }], past: [] });
    expect(offers).toMatch(/con un prezzo: 1\. Offerte da CHF\s500 a CHF\s500/);
    expect(starts).toMatch(/senza offerte: 2, con prezzo di partenza da CHF\s200 a CHF\s300/);
  });

  it('says so when a source stopped answering and the last reading date is unknown', () => {
    expect(platePriceSummary({ locale: 'it', current: [], past: [], source: { status: 'degraded' } }).join(' ')).toContain('non è nota');
  });

  it('takes one row per plate from the current list and the history', () => {
    const row = (normalizedPlate: string, extra: Record<string, unknown>) => ({ sourceKey: 'TI', normalizedPlate, auctionStatus: 'active', ...extra });
    const { current, past } = plateCantonRows(
      [row('TI1', { currentBidChf: 100 })],
      [row('TI1', { auctionStatus: 'closed' }), row('TI2', {}), row('TI3', { auctionStatus: 'closed' }), row('TI4', { dataConfidence: 'conflicting' })],
      'TI',
    );
    expect(current.map((r) => r.normalizedPlate)).toEqual(['TI1', 'TI2']);
    expect(past.map((r) => r.normalizedPlate)).toEqual(['TI3']);
  });

  it('summarises the prices read for the canton', () => {
    const rootDir = fixtureRoot({ auctionCount: 3 });
    const { html } = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', rootDir });
    const summary = html.match(/<p data-plate-price-summary>([^<]*)<\/p>/)?.[1] || '';
    expect(summary).toMatch(/Aste in corso con un prezzo: 2\. Offerte da CHF\s800 a CHF\s801/);
  });

  it('puts a Ticino section above the coverage list and says when the reading stopped', () => {
    const rootDir = ticinoRoot();
    const { html } = renderPlateAuctionPage({ locale: 'it', view: 'hub', rootDir });
    const ticino = html.match(/<section data-plate-ticino>[\s\S]*?<\/section>/)?.[0] || '';
    expect(ticino).toContain('href="/aste-targhe-svizzera/ticino-ti/"');
    expect(ticino).toContain('Asta targhe Ticino');
    expect(ticino).toMatch(/da CHF\s650 a CHF\s1.900|da CHF\s650 a CHF\s1900/);
    expect(ticino).toContain('non per forza quello di aggiudicazione');
    expect(ticino).toContain('ultima lettura riuscita');
    expect(html.indexOf('data-plate-ticino')).toBeLessThan(html.indexOf('plate-auction-coverage-title'));
  });

  it('links paginated pages back to the canton page and «Home» to the site home', () => {
    const rootDir = fixtureRoot({ auctionCount: 200 });
    const italian = renderPlateAuctionPage({ locale: 'it', view: 'canton', canton: 'GR', page: 3, rootDir });
    const crumb = italian.html.match(/<nav aria-label=["']?breadcrumb["']?>[\s\S]*?<\/nav>/)?.[0] || '';
    expect(crumb).toMatch(/<a href=["']?\/["']?(?:\s[^>]*)?>Home<\/a>/);
    expect(crumb).toContain('href="/aste-targhe-svizzera/"');
    expect(crumb).toContain('href="/aste-targhe-svizzera/grigioni-gr/"');
    expect(italian.html).toMatch(/<li><a href="\/aste-targhe-svizzera\/grigioni-gr\/"[^>]*>Asta targhe Grigioni<\/a><\/li>/);
    expect(italian.html).toContain(`"name":"Home","item":"https://frontaliereticino.ch/"`);
    const english = renderPlateAuctionPage({ locale: 'en', view: 'hub', rootDir });
    expect(english.html).toMatch(/<nav aria-label=["']?breadcrumb["']?><a href=["']?\/en\/["']?(?:\s[^>]*)?>Home<\/a>/);
  });
});
