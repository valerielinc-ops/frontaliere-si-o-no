import { FISCAL_PARAMS_UPDATED_AT } from '@/services/contentDates';
import { buildTitleWithBrand, clampMetaDescription } from '../build-plugins/shared/titleSuffix';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getBankComparisonMetadata } from '@/services/bankComparisonData';
import { buildPath, getSeoSection, type AppRoute } from '@/services/router';
import { loadAllLocaleChunks, setLocale } from '@/services/i18n';

const { updateMetaTags } = await vi.importActual<typeof import('@/services/seoService')>('@/services/seoService');

describe('SEO localization', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('injects the fiscal data date once in the simulation JSON-LD on SPA navigation', async () => {
    setLocale('it');
    window.history.replaceState({}, '', '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/');
    await updateMetaTags('newFrontierTaxSim');

    const scripts = document.head.querySelectorAll('script[type="application/ld+json"][data-dynamic-ld]');
    const nodes = [...scripts].map((script) => JSON.parse(script.textContent ?? ''));
    expect(nodes.map((node) => node['@type'])).toEqual(['CreativeWork', 'HowTo', 'FAQPage', 'BreadcrumbList']);
    expect(nodes[0].dateModified).toBe(FISCAL_PARAMS_UPDATED_AT);
  });

  it('localizes title/meta/JSON-LD for DE stats page', async () => {
    const route: AppRoute = { activeTab: 'stats', statsSubTab: 'livability' as any };
    const section = getSeoSection(route);
    const path = buildPath(route, 'de');

    await loadAllLocaleChunks('de');
    setLocale('de');
    window.history.replaceState({}, '', path);
    await updateMetaTags(section);

    expect(document.title).toContain('Frontaliere Ticino');
    expect(document.title.toLowerCase()).toContain('lebens');
    expect(document.title).not.toContain('Indice di Vivibilità');

    const description = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    expect(description.toLowerCase()).toContain('grenz');
    expect(description).not.toContain('Scopri');

    const ogLocale = document.querySelector('meta[property="og:locale"]')?.getAttribute('content');
    expect(ogLocale).toBe('de_CH');

    const jsonLd = document.querySelector('#dynamic-structured-data')?.textContent || '';
    expect(jsonLd).toContain('"inLanguage":"de"');
  });

  it('keeps the localized Guide head specific to the page intent', async () => {
    await loadAllLocaleChunks('en');
    setLocale('en');
    window.history.replaceState({}, '', '/en/cross-border-guide/unemployment-benefits/');
    await updateMetaTags('unemployment');

    expect(document.title).toBe('Unemployment: Switzerland and Italy 2027 | Frontaliere Ticino');
    const description = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    expect(description).toContain('PD U1');
    expect(description).not.toContain('free tools and expert guides');
    expect(description).not.toContain('2027');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href'))
      .toBe('https://frontaliereticino.ch/en/cross-border-guide/unemployment-benefits/');
  });

  it.each([
    ['2026-12-31T22:59:59.000Z', 2026],
    ['2026-12-31T23:00:00.000Z', 2027],
  ] as const)('keeps offer-comparator React metadata at %s on tariff year %i', async (instant, tariffYear) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    const route: AppRoute = { activeTab: 'confronti', confrontiSubTab: 'jobs' };
    const path = buildPath(route, 'it');

    await loadAllLocaleChunks('it');
    setLocale('it');
    window.history.replaceState({}, '', path);
    await updateMetaTags(getSeoSection(route));

    const expectedHeadline = 'Confronta Offerte Lavoro Svizzera ' + tariffYear + ' | Netto Reale';
    expect(document.title).toBe(expectedHeadline);
    expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(expectedHeadline);
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href'))
      .toBe(`https://frontaliereticino.ch${path}`);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('usa il titolo SEO del confronto banche in %s dopo l’idratazione', async locale => {
    const route: AppRoute = { activeTab: 'confronti', confrontiSubTab: 'banks' };
    const path = buildPath(route, locale);
    const { title, description } = getBankComparisonMetadata(locale);
    await loadAllLocaleChunks(locale);
    setLocale(locale);
    window.history.replaceState({}, '', path);
    await updateMetaTags(getSeoSection(route));

    expect(document.title).toBe(buildTitleWithBrand(title));
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(clampMetaDescription(description, undefined, locale));
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${path}`);
  });

  it.each(['unknown', 'reported', undefined] as const)('resolves localized runtime SEO with publication provenance %s', async (postingDateSource) => {
    const suffix = postingDateSource || 'legacy';
    const publicationDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const route: AppRoute = {
      activeTab: 'job-board',
      jobSlug: `responsabile-fondi-pensione-efg-international-ag-lugano-${suffix}`,
    };
    const section = getSeoSection(route);
    const path = buildPath(route, 'it');

    // After the jobs-{locale}.json → slim-index + job-detail migration the SEO
    // loader fetches the slim listing index for the slug→id mapping, then the
    // per-job `job-detail/<id>.json` for the description + structured-data
    // fields. The index carries listing fields only (no description); the
    // detail file carries the prose. `slug` is flattened to the active locale.
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/data/jobs-it-index.json') {
        return new Response(JSON.stringify(['unknown', 'reported', undefined].map((source) => ({
            id: `efg-5967-${source || 'legacy'}`,
            slug: `responsabile-fondi-pensione-efg-international-ag-lugano-${source || 'legacy'}`,
            title: 'Responsabile Fondazione', company: 'EFG International AG', location: 'Lugano',
            contract: 'permanent', postedDate: publicationDate, postingDateSource: source,
          }))));
      }
      if (String(input) === `/data/job-detail/efg-5967-${suffix}.json`) {
        return {
          ok: true,
          json: async () => ({
            id: `efg-5967-${suffix}`,
            postingDateSource, postedDate: publicationDate,
            title: 'Responsabile Fondazione',
            description: 'Gestione e amministrazione del fondo pensione aziendale a Lugano.',
            company: 'EFG International AG',
            location: 'Lugano',
            employmentType: 'FULL_TIME',
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', fetchMock);

    await loadAllLocaleChunks('it');
    setLocale('it');
    window.history.replaceState({}, '', path);
    await updateMetaTags(section);

    expect(document.title).toContain('Responsabile Fondazione');
    expect(document.title).toContain('EFG International AG');

    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
    expect(canonical).toContain(`/cerca-lavoro-ticino/responsabile-fondi-pensione-efg-international-ag-lugano-${suffix}/`);

    const description = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    expect(description).toContain('fondo pensione aziendale');

    // An active detail retains metadata/FAQ and always emits JobPosting; the
    // date provenance controls datePosted, not schema presence.
    const graph = [...document.querySelectorAll('script[type="application/ld+json"]')]
      .map((script) => JSON.parse(script.textContent || '{}'));
    const types = JSON.stringify(graph);
    expect(types).toContain('"@type":"JobPosting"');
    expect(types).toContain('"@type":"FAQPage"');


    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  it.each([
    ['it', 'Aliquote imposta alla fonte 2027'],
    ['en', 'Official Ticino Withholding Tax Tables 2027'],
    ['de', 'Offizielle Quellensteuertabellen Tessin 2027'],
    ['fr', 'Barèmes officiels impôt à la source Tessin 2027'],
  ] as const)('uses the %s breadcrumb label and path for 2027 withholding tables', async (locale, name) => {
    const route: AppRoute = { activeTab: 'fisco', fiscoSubTab: 'withholding-rates-2027' };
    const path = buildPath(route, locale);

    await loadAllLocaleChunks(locale);
    setLocale(locale);
    window.history.replaceState({}, '', path);
    await updateMetaTags(getSeoSection(route));

    const breadcrumb = Array.from(document.querySelectorAll('script[data-dynamic-ld]'))
      .map((script) => JSON.parse(script.textContent || '{}'))
      .find((schema) => schema['@type'] === 'BreadcrumbList');
    expect(breadcrumb?.itemListElement.at(-1)).toMatchObject({
      name,
      item: `https://frontaliereticino.ch${path}`,
    });
  });

  it('canton job-board pages reflect their OWN canton, not a hardcoded Ticino fallback', async () => {
    const route: AppRoute = { activeTab: 'job-board', jobBoardCanton: 'ZH' };
    const section = getSeoSection(route);
    const path = buildPath(route, 'de');

    await loadAllLocaleChunks('de');
    setLocale('de');
    window.history.replaceState({}, '', path);
    await updateMetaTags(section);

    expect(document.title).toContain('Zürich');
    expect(document.title).not.toContain('Tessin');

    const structuredDataScripts = Array.from(document.querySelectorAll('script[data-dynamic-ld]'));
    const breadcrumbList = structuredDataScripts
      .map((el) => JSON.parse(el.textContent || '{}'))
      .find((schema) => schema['@type'] === 'BreadcrumbList');
    const breadcrumbCrumb = breadcrumbList.itemListElement.find((item: any) => item.position === 2);
    expect(breadcrumbCrumb.item).toBe(`https://frontaliereticino.ch${path}`);
    expect(breadcrumbCrumb.name).toContain('Zürich');
    expect(breadcrumbCrumb.item).not.toContain('/cerca-lavoro-ticino');
    expect(breadcrumbCrumb.name).not.toContain('Tessin');
  });
});

describe('editorial methodology SEO follows the requested locale', () => {
  it.each(['en', 'de', 'fr'] as const)('localizes methodology metadata and AboutPage in %s', async locale => {
    const { METHODOLOGY_COPY } = await import('../services/editorialMethodology');
    const { DISCLOSURE_ROUTE_CONTRACT } = await import('../packages/articles/engine/shared/aiDisclosure');
    await loadAllLocaleChunks(locale);
    setLocale(locale);
    window.history.replaceState({}, '', DISCLOSURE_ROUTE_CONTRACT[locale].methodology);
    await updateMetaTags('metodologia');
    expect(document.title).toContain(METHODOLOGY_COPY[locale].title);
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(clampMetaDescription(METHODOLOGY_COPY[locale].description, undefined, locale));
    const structured = document.querySelector('#dynamic-structured-data')?.textContent || '';
    expect(structured).toContain(METHODOLOGY_COPY[locale].description);
    expect(structured).toContain(`https://frontaliereticino.ch${DISCLOSURE_ROUTE_CONTRACT[locale].methodology}`);
    expect(structured).not.toContain('Come utilizziamo');
  });
});

// Exercise the real asynchronous SPA metadata path, not just the copy builder.
describe('legal page runtime metadata', () => {
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    for (const page of ['privacy', 'terms', 'data-deletion'] as const) {
      it(`${locale}/${page} uses the shared localized document`, async () => {
        const { buildLegalSeo } = await import('../services/legal/documents');
        const { clampMetaDescription } = await import('../build-plugins/shared/titleSuffix');
        const expected = buildLegalSeo(page, locale);
        document.head.innerHTML = '';
        await loadAllLocaleChunks(locale);
        setLocale(locale);
        window.history.replaceState({}, '', new URL(expected.canonical).pathname);
        await updateMetaTags(page);
        expect(document.title).toBe(expected.title);
        expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(clampMetaDescription(expected.description, undefined, locale));
        expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(expected.canonical);
        const nodes = [...document.querySelectorAll('script[type="application/ld+json"]')]
          .flatMap(node => { const data = JSON.parse(node.textContent || '{}'); return Array.isArray(data) ? data : [data]; });
        expect(nodes.find(node => node['@type'] === 'WebPage')).toMatchObject(expected.jsonLd);
      });
    }
  }
});
