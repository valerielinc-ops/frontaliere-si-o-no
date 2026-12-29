import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hubDemandLinksPlugin, pageLabels, selectHubLinks } from '../build-plugins/hubDemandLinksPlugin';
import { hubIndexPages, listedSearches } from '../build-plugins/relatedSearchClustersPlugin';
import {
  getCantonDetailNavBlocks,
  _resetJobsSeoPagesSignalForTests,
  registerRelatedSearchClustersProducer,
  resolveRelatedSearchClustersFlushed,
  resolveSectorPagesFlushed,
  resolveStaticPagesFlushed,
  setCantonDetailNavBlocks,
} from '../build-plugins/shared/buildSignals';
import { isKnownCityHubSlug, resolveCantonSection } from '../build-plugins/shared/cantonSection';
import {
  buildHubDemand,
  cantonOfSearchSlug,
  HUB_CANTONS,
  HUB_DEMAND_LINKS_MARKER,
  HUB_DEMAND_LINKS_SLOT,
  SWISS_CANTON_DETAIL_NAV_SLOT,
  hubDemandKey,
  hubLinkLabel,
  hubPath,
  labelFromHeading,
  renderHubDemandLinks,
} from '../build-plugins/shared/hubDemandLinks';
import { isEmptySearchLabel } from '../build-plugins/shared/searchSlugStopwords';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../build-plugins/shared/trafficEvidenceFilter';

const TI = hubPath('it', 'TI');
const ZH = hubPath('it', 'ZH');
const CH = hubPath('it', '_AGGREGATE_');
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

/** Pages of other sections: a report below the site-wide floor is not trusted. */
const OTHER_PAGES = Object.fromEntries(
  Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, i) => [`/articoli-ticino/a-${i}/`, 1]),
);
const evidence = (pages: Record<string, number>, pageClicks?: Record<string, number>, extra = {}) => ({
  windowDays: 90,
  gsc: { pages: { ...OTHER_PAGES, ...pages }, ...(pageClicks ? { pageClicks } : {}), ...extra },
});
const ranked = (data: Parameters<typeof buildHubDemand>[0], canton: string, locale: 'it' | 'en' | 'de' | 'fr' = 'it') =>
  (buildHubDemand(data).byHub.get(hubDemandKey(locale, canton)) ?? []).map((page) => page.path);

const listing = (pagePath: string, h1: string, extra = '') =>
  `<head><link rel="canonical" href="https://frontaliereticino.ch${pagePath}">${extra}`
  + '<script type="application/ld+json">{"@type":"CollectionPage"}</script></head><body><h1>' + h1 + '</h1></body>';

describe('buildHubDemand', () => {
  it('ranks the pages of a hub by clicks, then impressions', () => {
    expect(ranked(evidence(
      { [`${TI}infermieri/`]: 900, [`${TI}lugano/`]: 300, [`${TI}autisti/`]: 5000, [`${ZH}zurich/`]: 40 },
      { [`${TI}infermieri/`]: 12, [`${TI}lugano/`]: 30 },
    ), 'TI')).toEqual([`${TI}lugano/`, `${TI}infermieri/`, `${TI}autisti/`]);
  });

  it('still ranks by impressions while the evidence has no clicks', () => {
    expect(ranked(evidence({ [`${ZH}a/`]: 20, [`${ZH}b/`]: 200 }), 'ZH')).toEqual([`${ZH}b/`, `${ZH}a/`]);
  });

  it('ignores chance impressions, pagination, the search index and other sections', () => {
    expect(ranked(evidence({
      [`${TI}rara/`]: 9,
      [`${TI}pagina-2/`]: 500,
      [`${TI}ricerca/`]: 500,
      [`${TI}tutti/`]: 500,
      [`${TI}lugano/pagina-2/`]: 500,
      '/guida/permesso-g/': 900,
      [`${TI}lugano/`]: 10,
    }), 'TI')).toEqual([`${TI}lugano/`]);
  });

  it('gives a saved search to the national hub and to the canton it names', () => {
    const data = evidence({ [`${CH}ricerca-infermiere-lugano/`]: 80, [`${CH}ricerca-autista-zurigo/`]: 70 });
    expect(ranked(data, '_AGGREGATE_')).toHaveLength(2);
    expect(ranked(data, 'TI')).toEqual([`${CH}ricerca-infermiere-lugano/`]);
    expect(ranked(data, 'ZH')).toEqual([`${CH}ricerca-autista-zurigo/`]);
  });

  it.each([
    ['no file', null],
    ['too few pages', { windowDays: 90, gsc: { pages: { [`${TI}lugano/`]: 100 } } }],
    ['a partial page pass', evidence({ [`${TI}lugano/`]: 100 }, undefined, { error: 'pass3: pagination incomplete' })],
    ['another window', { ...evidence({ [`${TI}lugano/`]: 100 }), windowDays: 28 }],
  ])('ranks nothing with %s', (_name, data) => {
    const demand = buildHubDemand(data as Parameters<typeof buildHubDemand>[0]);
    expect(demand.byHub.size).toBe(0);
    expect(demand.dormantReason).not.toBe('');
  });
});

describe('cantonOfSearchSlug', () => {
  it.each([
    ['it', 'ricerca-infermiere-lugano', 'TI'],
    ['it', 'ricerca-autista-san-gallo', 'SG'],
    ['de', 'suche-pflege-winterthur', 'ZH'],
    ['it', 'ricerca-infermiere', null],
    ['it', 'infermieri', null],
  ] as const)('%s %s → %s', (locale, slug, canton) => {
    expect(cantonOfSearchSlug(locale, slug)).toBe(canton);
  });
});

describe('hubLinkLabel', () => {
  const page = `${TI}lugano/`;

  it('uses the heading of the page without its daily figures', () => {
    expect(hubLinkLabel(listing(page, '296 Offerte di Lavoro a Lugano'), page)).toBe('Offerte di Lavoro a Lugano');
    expect(labelFromHeading('Manor a Lugano — 30 offerte aperte')).toBe('Manor a Lugano');
    expect(labelFromHeading("3'675 Jobs in Zurich")).toBe('Jobs in Zurich');
    expect(labelFromHeading('Case anziani Ticino — offerte di lavoro (13 posizioni aperte)')).toBe('Case anziani Ticino — offerte di lavoro');
  });

  it.each([
    ['noindex', listing(page, 'Lavoro a Lugano', '<meta name="robots" content="noindex,follow">')],
    ['a canonical elsewhere', listing(`${TI}`, 'Lavoro a Lugano')],
    ['a single ad', listing(page, 'Infermiere', '<script type="application/ld+json">{"@type":"JobPosting"}</script>')],
    ['an empty list', listing(page, '0 offerte di lavoro a Lugano')],
    ['a page that is not a list', listing(page, 'Lugano').replace('CollectionPage', 'WebPage')],
  ])('refuses %s', (_name, html) => {
    expect(hubLinkLabel(html, page)).toBeNull();
  });
});

describe('renderHubDemandLinks', () => {
  it.each(LOCALES)('links the search index once (%s)', (locale) => {
    const index = `${hubPath(locale, 'TI')}x/`;
    const html = renderHubDemandLinks({ locale, links: [{ path: '/a/', label: 'A & B' }], searchIndexPath: index });
    expect(html.split(`href="${index}"`)).toHaveLength(2);
    expect(html).toContain('data-related-search-hub-link="1"');
    expect(html).toContain('<a href="/a/" class="jbx-l">A &amp; B</a>');
  });

  it('is empty when there is nothing to link', () => {
    expect(renderHubDemandLinks({ locale: 'it', links: [] })).toBe('');
  });
});

describe('hubDemandLinksPlugin', () => {
  let root: string;
  const write = (pagePath: string, html: string) => {
    const file = path.join(root, 'dist', pagePath.slice(1), 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  };
  const read = (pagePath: string) => fs.readFileSync(path.join(root, 'dist', pagePath.slice(1), 'index.html'), 'utf-8');
  const run = () => (hubDemandLinksPlugin(root).closeBundle as () => Promise<void>).call({});

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-demand-'));
    fs.mkdirSync(path.join(root, 'data'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setCantonDetailNavBlocks(null);
    _resetJobsSeoPagesSignalForTests();
    resolveStaticPagesFlushed();
    resolveSectorPagesFlushed();
    registerRelatedSearchClustersProducer();
  });
  afterEach(() => {
    setCantonDetailNavBlocks(null);
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('fills every hub with its own listings, after the search pages are on disk', async () => {
    write(TI, `<h1>Ticino</h1>${HUB_DEMAND_LINKS_SLOT}`);
    write(ZH, `<h1>Zurigo</h1>${HUB_DEMAND_LINKS_SLOT}`);
    write(`${TI}lugano/`, listing(`${TI}lugano/`, '296 offerte di lavoro a Lugano'));
    write(`${TI}ricerca/`, '<h1>Ricerche</h1>');
    fs.writeFileSync(path.join(root, 'data/evidence-index.json'), JSON.stringify(evidence({
      [`${TI}lugano/`]: 300,
      [`${TI}pagina-sparita/`]: 900,
      [`${CH}ricerca-autista-zurigo/`]: 50,
    })));

    const done = run();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(read(TI)).toContain(HUB_DEMAND_LINKS_SLOT);
    write(`${CH}ricerca-autista-zurigo/`, listing(`${CH}ricerca-autista-zurigo/`, 'Lavoro autista a Zurigo'));
    resolveRelatedSearchClustersFlushed();
    await done;

    expect(read(TI)).toContain(`<a href="${TI}lugano/" class="jbx-l">Offerte di lavoro a Lugano</a>`);
    expect(read(TI)).not.toContain('pagina-sparita');
    expect(read(ZH)).toContain('ricerca-autista-zurigo');
    for (const hub of [TI, ZH]) {
      expect(read(hub)).not.toContain(HUB_DEMAND_LINKS_SLOT);
      expect(read(hub).split(`href="${TI}ricerca/"`)).toHaveLength(2);
    }
  });

  it('leaves no slot and no block without evidence or search index', async () => {
    write(ZH, `<h1>Zurigo</h1>${HUB_DEMAND_LINKS_SLOT}<p>elenco</p>`);
    resolveRelatedSearchClustersFlushed();
    await run();
    expect(read(ZH)).toBe('<h1>Zurigo</h1><p>elenco</p>');
  });

  it('fills the demand and detailed canton slots in one national-page write, preserving every anchor', async () => {
    const blocks = Object.fromEntries(LOCALES.map((locale) => [
      locale,
      `<details data-canton-detail-fixture="${locale}"><a href="${hubPath(locale, 'ZH')}">Zurigo</a>`
        + `<a href="${hubPath(locale, 'ZH')}">Zurigo duplicato</a></details>`,
    ]));
    setCantonDetailNavBlocks(blocks);
    expect(getCantonDetailNavBlocks()).toEqual(blocks);

    const candidatePaths = LOCALES.map((locale) => `${hubPath(locale, '_AGGREGATE_')}offerte-${locale}/`);
    for (const locale of LOCALES) {
      const nationalPath = hubPath(locale, '_AGGREGATE_');
      write(nationalPath, `<h1>Svizzera ${locale}</h1>${HUB_DEMAND_LINKS_SLOT}${SWISS_CANTON_DETAIL_NAV_SLOT}`);
      const candidatePath = `${nationalPath}offerte-${locale}/`;
      write(candidatePath, listing(candidatePath, `Offerte in Svizzera ${locale}`));
    }
    fs.writeFileSync(path.join(root, 'data/evidence-index.json'), JSON.stringify(evidence(
      Object.fromEntries(candidatePaths.map((candidatePath) => [candidatePath, 300])),
    )));

    const aggregateFiles = LOCALES.map((locale) => {
      const nationalPath = hubPath(locale, '_AGGREGATE_');
      return path.join(root, 'dist', nationalPath.slice(1), 'index.html');
    });
    const writeFile = vi.spyOn(fs, 'writeFileSync');
    resolveRelatedSearchClustersFlushed();
    await run();

    for (const locale of LOCALES) {
      const nationalPath = hubPath(locale, '_AGGREGATE_');
      const html = read(nationalPath);
      const detailBlock = blocks[locale];
      expect(html).toContain(`<a href="${candidatePaths[LOCALES.indexOf(locale)]}" class="jbx-l">Offerte in Svizzera ${locale}</a>`);
      expect(html).toContain(detailBlock);
      expect(html.split(detailBlock)).toHaveLength(2);
      expect(html).not.toContain(HUB_DEMAND_LINKS_SLOT);
      expect(html).not.toContain(SWISS_CANTON_DETAIL_NAV_SLOT);
      expect((detailBlock.match(/<a\b/g) ?? [])).toHaveLength(2);
    }
    for (const aggregateFile of aggregateFiles) {
      expect(writeFile.mock.calls.filter(([file]) => file === aggregateFile)).toHaveLength(1);
    }
  });

  it('warns and removes the detailed canton slot when its producer signal is absent', async () => {
    for (const locale of LOCALES) {
      write(hubPath(locale, '_AGGREGATE_'), `<h1>Svizzera ${locale}</h1>${HUB_DEMAND_LINKS_SLOT}${SWISS_CANTON_DETAIL_NAV_SLOT}`);
    }
    const warning = vi.mocked(console.warn);
    resolveRelatedSearchClustersFlushed();
    await run();

    for (const locale of LOCALES) {
      const html = read(hubPath(locale, '_AGGREGATE_'));
      expect(html).not.toContain(SWISS_CANTON_DETAIL_NAV_SLOT);
      expect(html).not.toContain(HUB_DEMAND_LINKS_SLOT);
    }
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('canton detail signal missing for it, en, de, fr; slot removed'));
  });

  it('warns for an already-rendered aggregate without a detail slot and stays idempotent', async () => {
    const blocks = Object.fromEntries(LOCALES.map((locale) => [
      locale,
      `<details data-canton-detail-fixture="${locale}"><a href="${hubPath(locale, 'ZH')}">Zurigo</a></details>`,
    ]));
    setCantonDetailNavBlocks(blocks);
    for (const locale of LOCALES) {
      const nationalPath = hubPath(locale, '_AGGREGATE_');
      write(nationalPath, `<h1>Svizzera ${locale}</h1>${blocks[locale]}${HUB_DEMAND_LINKS_SLOT}`);
    }

    const warning = vi.mocked(console.warn);
    const writeFile = vi.spyOn(fs, 'writeFileSync');
    resolveRelatedSearchClustersFlushed();
    await run();
    const firstPass = LOCALES.map((locale) => read(hubPath(locale, '_AGGREGATE_')));
    await run();

    expect(warning).toHaveBeenCalledWith(expect.stringContaining('4 national hub(s) without the canton detail slot'));
    for (const [index, locale] of LOCALES.entries()) {
      const nationalPath = hubPath(locale, '_AGGREGATE_');
      const html = read(nationalPath);
      expect(html).toBe(firstPass[index]);
      expect(html.split(blocks[locale])).toHaveLength(2);
      expect(html).not.toContain(HUB_DEMAND_LINKS_SLOT);
      const file = path.join(root, 'dist', nationalPath.slice(1), 'index.html');
      expect(writeFile.mock.calls.filter(([written]) => written === file)).toHaveLength(1);
    }
  });

  it('stops at the limit and never repeats a heading', () => {
    const pages = ['a', 'b', 'c', 'd'].map((slug) => `${TI}${slug}/`);
    pages.forEach((page, i) => write(page, listing(page, i === 1 ? 'Lavoro 0' : `Lavoro ${'abcd'[i]}`)));
    write(pages[2], listing(pages[2], 'Lavoro A'));
    const candidates = pages.map((page) => ({ path: page, clicks: 0, impressions: 50 }));
    const labelOf = pageLabels(path.join(root, 'dist'));
    expect(selectHubLinks(labelOf, candidates, 3).map((link) => link.path)).toEqual([pages[0], pages[1], pages[3]]);
    expect(selectHubLinks(labelOf, candidates, 1)).toHaveLength(1);
  });

  it('reads a page shared by two hubs once', () => {
    write(`${TI}a/`, listing(`${TI}a/`, 'Lavoro a'));
    const labelOf = pageLabels(path.join(root, 'dist'));
    const readFile = vi.spyOn(fs, 'readFileSync');
    for (const page of [`${TI}a/`, `${TI}assente/`]) expect(labelOf(page)).toBe(labelOf(page));
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(labelOf(`${TI}a/`)).toBe('Lavoro a');
    expect(labelOf(`${TI}assente/`)).toBeNull();
  });
});

describe('hub renderers', () => {
  const source = (file: string) => fs.readFileSync(path.join(__dirname, '../build-plugins', file), 'utf-8');

  it('covers every canton section once', () => {
    const sections = HUB_CANTONS.map((canton) => resolveCantonSection('it', canton));
    expect(sections).toContain(resolveCantonSection('it', 'TI'));
    expect(new Set(sections).size).toBe(new Set(HUB_CANTONS).size);
  });

  it('leaves the slot on the canton hubs and on every locale of the Ticino hub', () => {
    expect(source('jobsSeoPagesPlugin.ts')).toMatch(
      /^[ \t]*listingGrid,\s*freshJobsHtml,\s*(?:\/\/[^\n]*\n\s*)*HUB_DEMAND_LINKS_SLOT,/m,
    );
    const staticPages = source('staticPagesPlugin.ts');
    const guard = staticPages.indexOf('if (isJobsIndex && !editorialBlocks.includes(HUB_DEMAND_LINKS_SLOT)) editorialBlocks.unshift(HUB_DEMAND_LINKS_SLOT);');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(staticPages.indexOf('if (isJobsIndex && !editorialBlocks.includes(TI_HUB_LATEST_JOBS_SLOT))'));
  });

  it('no longer lists searches alphabetically nor their index page by page', () => {
    expect(source('staticPagesPlugin.ts')).not.toContain('tiSearchClusters');
    expect(source('relatedSearchClustersPlugin.ts')).not.toContain('injectHubLinkIntoSectionLanding');
  });
});

describe('search index listing', () => {
  it('puts the pages in the sitemap first and drops the empty labels after them', () => {
    const items = ['cuoco', 'essi', 'Sito', 'fino', 'autista'].map((keyword) => ({ url: `/${keyword}/`, keyword }));
    expect(listedSearches(items, new Set(['/autista/', '/fino/'])).map((item) => item.keyword)).toEqual(['fino', 'autista', 'cuoco']);
  });

  it('keeps every published page when labels are left out, and none of them empty', () => {
    const items = Array.from({ length: 390 }, (_, i) => i);
    const pages = hubIndexPages(items, 401);
    expect(pages.map((page) => page.length)).toEqual([130, 130, 130]);
    expect(pages.flat()).toEqual(items);
    expect(hubIndexPages(items, 390)).toHaveLength(2);
    expect(hubIndexPages([], 0)).toEqual([[]]);
  });

  it.each(['Essi', 'Attraverso Lugano', 'Sito', 'Sull', 'Anno', 'abbonamento Muttenz', 'Tätigkeiten Appenzell', 'durée Zürich', 'each Burgdorf'])(
    'drops «%s»', (label) => {
      expect(isEmptySearchLabel(label, isKnownCityHubSlug)).toBe(true);
    },
  );

  it.each(['infermiere Lugano', 'tempo parziale Lugano', 'part time Lugano', 'site manager Zürich', 'secondo chef', 'sous chef', 'IT project manager', 'AI engineer', 'offerte lavoro Lugano', 'formazione'])(
    'keeps «%s»', (label) => {
      expect(isEmptySearchLabel(label, isKnownCityHubSlug)).toBe(false);
    },
  );
});
