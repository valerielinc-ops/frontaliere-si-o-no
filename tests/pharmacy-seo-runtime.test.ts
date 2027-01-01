// @vitest-environment jsdom
import { normalizeShellTitle } from '../build-plugins/shared/titleSuffix';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ticino from '../data/pharmacies-ticino-complete.json';
import dutiesJson from '../data/pharmacy-duties-ticino.json';
import completeTicinoJson from '../data/pharmacies-ticino-complete.json';
import { buildAtomicPharmacySnapshots } from '../scripts/import-pharmacies-border.mjs';
import { buildPharmacyPath } from '../services/pharmacies/paths';
import { BORDER_PHARMACIES, pharmacyCitySlug } from '../services/pharmacies/data';
import { buildPharmacyTitle } from '../services/pharmacies/title';
import { currentDutyWeekStart, DUTY_WEEK_MAX_AGE_MS } from '../services/pharmacies/dutyWeek';
import { buildPharmacyDirectoryPage, pharmacyPageDescriptors } from '../build-plugins/pharmacyDirectoryPagesPlugin';
import { parsePath } from '../services/router';
import { setLocale } from '../services/i18n';
import type { Pharmacy, PharmacyCatalogueDataset, PharmacyDutiesDataset } from '../services/pharmacies/types';

vi.doUnmock('@/services/seoService');
vi.doUnmock('../services/seoService');

let seo: typeof import('../services/seoService');
let pharmacySeoRuntime: typeof import('../services/pharmacies/runtimeSeo');

const duties = dutiesJson as PharmacyDutiesDataset;
const catalogue = completeTicinoJson as unknown as PharmacyCatalogueDataset;
const latestSnapshotMs = Math.max(
  Date.parse(String(duties._fetchedAt ?? '')),
  Date.parse(String(catalogue._fetchedAt ?? '')),
);

function fixtureNow(offsetMs: number): Date {
  return new Date(latestSnapshotMs + offsetMs);
}

beforeAll(async () => {
  [seo, pharmacySeoRuntime] = await Promise.all([
    import('../services/seoService'),
    import('../services/pharmacies/runtimeSeo'),
  ]);
});

beforeEach(() => {
  setLocale('it');
  document.documentElement.lang = 'it';
  document.head.innerHTML = '<title>Simulatore Fiscale</title><meta name="robots" content="index,follow"><link rel="alternate" hreflang="it" href="https://frontaliereticino.ch/">';
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

function weeklyPath(now: Date): string {
  return buildPharmacyPath({ kind: 'duty-week', locale: 'it', weekStart: currentDutyWeekStart(now) });
}

function dutyHubPath(): string {
  return buildPharmacyPath({ kind: 'duty-hub', locale: 'it' });
}

function addJsonLd(schema: Record<string, unknown>, dynamic = false): void {
  const script = document.createElement('script');
  script.type = 'application/ld+json';
  if (dynamic) script.setAttribute('data-dynamic-ld', 'true');
  script.textContent = JSON.stringify(schema);
  document.head.appendChild(script);
}

function jsonLdSchemas(): Record<string, any>[] {
  return [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((script) => JSON.parse(script.textContent || '{}'));
}

function addStaticCitySchemas(citySlug: string): Record<string, any>[] {
  const descriptor = pharmacyPageDescriptors().find((candidate) => candidate.kind === 'city' && candidate.country === 'CH' && candidate.citySlug === citySlug);
  const page = buildPharmacyDirectoryPage(descriptor!, 'it', '');
  const schemas = [...page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((match) => JSON.parse(match[1]));
  schemas.forEach((schema) => addJsonLd(schema));
  return schemas;
}

describe('pharmacy SEO after SPA navigation', () => {
  it('indexes the duty hub only when the complete fresh release is ready', () => {
    const now = fixtureNow(60 * 60 * 1000);
    const ready = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-hub', locale: 'it' },
      { now, duties, catalogue },
    );
    expect(ready.robots).toBe('index,follow');
    expect(JSON.stringify(ready.structuredData)).toContain('"ItemList"');

    const tamperedDuties = {
      ...duties,
      _release: { ...duties._release, state: 'partial' as const },
    } as PharmacyDutiesDataset;
    const stale = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-hub', locale: 'it' },
      { now, duties: tamperedDuties, catalogue },
    );
    expect(stale.robots).toBe('noindex,follow');
    expect(stale.structuredData).toBeUndefined();

    const empty = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-hub', locale: 'it' },
      { now, duties: { ...duties, duties: [] } as PharmacyDutiesDataset, catalogue },
    );
    expect(empty.robots).toBe('noindex,follow');
    expect(empty.structuredData).toBeUndefined();
    expect(dutyHubPath()).toBe('/farmacie-di-turno/');
  });

  it('keeps stale, tampered and unsupported weekly models noindex', () => {
    const staleFetchedAt = '2026-09-13T00:00:00.000Z';
    const staleDuties = {
      ...duties,
      _fetchedAt: staleFetchedAt,
      _lastSuccessfulFetchAt: staleFetchedAt,
      duties: duties.duties.map((duty) => ({
        ...duty,
        fetchedAt: staleFetchedAt,
        verifiedAt: staleFetchedAt,
      })),
    } as PharmacyDutiesDataset;
    const stalePair = buildAtomicPharmacySnapshots({
      catalogue,
      duties: staleDuties,
      evaluatedAt: '2026-09-16T12:00:00.000Z',
    });
    const stale = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-week', locale: 'it', weekStart: '2026-09-14' },
      { now: new Date('2026-09-16T12:00:00.000Z'), duties: stalePair.duties, catalogue: stalePair.catalogue },
    );
    const tamperedDuties = {
      ...duties,
      _release: { ...duties._release, state: 'partial' as const },
    } as PharmacyDutiesDataset;
    const tampered = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-week', locale: 'it', weekStart: '2026-09-14' },
      { now: new Date('2026-09-14T12:00:00.000Z'), duties: tamperedDuties, catalogue },
    );
    const unsupported = pharmacySeoRuntime.resolvePharmacySeoMetadata(
      { kind: 'duty-week', locale: 'it', weekStart: '2026-09-15' },
      { now: new Date('2026-09-14T12:00:00.000Z'), duties, catalogue },
    );

    expect(stale.robots).toBe('noindex,follow');
    expect(tampered.robots).toBe('noindex,follow');
    expect(unsupported.robots).toBe('noindex,follow');
    expect(stale.structuredData).toBeUndefined();
    expect(tampered.structuredData).toBeUndefined();
    expect(unsupported.structuredData).toBeUndefined();
  });

  it.each([
    ['it', 'regioni ticinesi'],
    ['en', 'Ticino areas'],
    ['de', 'Tessiner Regionen'],
    ['fr', 'régions tessinoises'],
  ] as const)('describes all Ticino duty regions in the weekly metadata for %s', (locale, phrase) => {
    const metadata = pharmacySeoRuntime.resolvePharmacySeoMetadata({ kind: 'duty-week', locale, weekStart: '2026-09-14' });

    expect(metadata.description).toContain(phrase);
    expect(metadata.description).not.toMatch(/OFCT/i);
  });

  it.each([
    ['it', 'Farmacie'],
    ['en', 'Pharmacies'],
    ['de', 'Apotheken'],
    ['fr', 'Pharmacies'],
  ] as const)('localizes the pharmacy breadcrumb root in %s', (locale, label) => {
    const metadata = pharmacySeoRuntime.resolvePharmacySeoMetadata({ kind: 'hub', locale });
    const schemas = Array.isArray(metadata.structuredData) ? metadata.structuredData : [metadata.structuredData];
    const breadcrumb = schemas.find((schema) => schema?.['@type'] === 'BreadcrumbList');
    expect(breadcrumb?.itemListElement[0].name).toBe(label);
  });

  it('updates pharmacy title, canonical, robots and all locale alternates', async () => {
    const pharmacy = ticino.pharmacies[0] as unknown as Pharmacy;
    const route = {
      kind: 'pharmacy' as const,
      locale: 'it' as const,
      country: 'CH' as const,
      citySlug: pharmacyCitySlug(pharmacy.city),
      pharmacySlug: pharmacy.slug,
    };
    const path = buildPharmacyPath(route);
    window.history.replaceState({}, '', path);

    await seo.updateMetaTags('pharmacy');

    expect(document.title).toBe(normalizeShellTitle(buildPharmacyTitle(pharmacy, BORDER_PHARMACIES, route.locale)));
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index,follow');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${path}`);

    const hreflangs = [...document.querySelectorAll('link[hreflang]')].map((link) => link.getAttribute('hreflang'));
    expect(hreflangs).toEqual(expect.arrayContaining(['it', 'en', 'de', 'fr', 'x-default']));
    expect(document.querySelector('link[hreflang="en"]')?.getAttribute('href')).toContain('/en/pharmacies/ticino/');
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toContain(pharmacy.name);
  });

  it('replaces stale pharmacy JSON-LD with the valid route Pharmacy and Breadcrumb schemas', async () => {
    const pharmacy = ticino.pharmacies[0] as unknown as Pharmacy;
    const route = {
      kind: 'pharmacy' as const,
      locale: 'it' as const,
      country: 'CH' as const,
      citySlug: pharmacyCitySlug(pharmacy.city),
      pharmacySlug: pharmacy.slug,
    };
    const path = buildPharmacyPath(route);
    addJsonLd({ '@context': 'https://schema.org', '@type': 'Pharmacy', name: 'Stale pharmacy', url: `https://frontaliereticino.ch${path}` });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ item: `https://frontaliereticino.ch${path}` }] });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'Pharmacy', name: 'Stale dynamic pharmacy' }, true);
    window.history.replaceState({}, '', path);

    await seo.updateMetaTags('pharmacy');

    const schemas = jsonLdSchemas();
    const pharmacySchemas = schemas.filter((schema) => schema['@type'] === 'Pharmacy');
    const breadcrumb = schemas.find((schema) => schema['@type'] === 'BreadcrumbList');
    expect(pharmacySchemas).toHaveLength(1);
    expect(pharmacySchemas[0].name).toBe(pharmacy.name);
    expect(pharmacySchemas[0].url).toBe(`https://frontaliereticino.ch${path}`);
    expect(pharmacySchemas[0].address.addressRegion).toBe(pharmacy.canton || pharmacy.province || pharmacy.region);
    expect(breadcrumb?.itemListElement.at(-1)?.item).toBe(`https://frontaliereticino.ch${path}`);
    expect(JSON.stringify(schemas)).not.toContain('Stale pharmacy');
  });

  it('replaces the static city FAQPage with the pharmacy detail FAQPage', async () => {
    const pharmacy = ticino.pharmacies[0] as unknown as Pharmacy;
    const citySlug = pharmacyCitySlug(pharmacy.city);
    const staticSchemas = addStaticCitySchemas(citySlug);
    const staticFaq = staticSchemas.find((schema) => schema['@type'] === 'FAQPage');
    expect(staticFaq?.['@id']).toContain(`/farmacie/ticino/${citySlug}/#faq`);

    const path = buildPharmacyPath({
      kind: 'pharmacy',
      locale: 'it',
      country: 'CH',
      citySlug,
      pharmacySlug: pharmacy.slug,
    });
    window.history.replaceState({}, '', path);
    await seo.updateMetaTags('pharmacy');

    const pharmacyFaq = jsonLdSchemas().find((schema) => schema['@type'] === 'FAQPage');
    expect(pharmacyFaq?.['@id']).toBe(`https://frontaliereticino.ch${path}#faq`);
    expect(pharmacyFaq?.mainEntity).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: expect.stringContaining(pharmacy.name) }),
    ]));
    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'FAQPage' && schema['@id']?.includes(`/farmacie/ticino/${citySlug}/#faq`))).toBe(false);
    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'Pharmacy' && schema.name === pharmacy.name)).toBe(true);
  });

  it('removes the static city FAQPage when navigating from a city to a non-pharmacy route', async () => {
    const pharmacy = ticino.pharmacies[0] as unknown as Pharmacy;
    const staticSchemas = addStaticCitySchemas(pharmacyCitySlug(pharmacy.city));
    const staticFaqId = staticSchemas.find((schema) => schema['@type'] === 'FAQPage')?.['@id'];
    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'FAQPage')).toBe(true);

    window.history.replaceState({}, '', '/');
    await seo.updateMetaTags('calculator');

    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'FAQPage' && schema['@id'] === staticFaqId)).toBe(false);
    expect(JSON.stringify(jsonLdSchemas())).not.toContain('/farmacie/');
  });

  it('injects CollectionPage and route-aware Breadcrumb JSON-LD for a valid collection route', async () => {
    window.history.replaceState({}, '', '/farmacie/');

    await seo.updateMetaTags('pharmacy');

    const schemas = jsonLdSchemas();
    const collection = schemas.find((schema) => schema['@type'] === 'CollectionPage');
    const breadcrumb = schemas.find((schema) => schema['@type'] === 'BreadcrumbList');
    expect(collection?.url).toBe('https://frontaliereticino.ch/farmacie/');
    expect(collection?.mainEntity?.numberOfItems).toBe(BORDER_PHARMACIES.length);
    expect(breadcrumb?.itemListElement.some((item: { item?: string }) => item.item?.endsWith('/farmacie/'))).toBe(true);
  });

  it('does not defer a non-Italian pharmacy head behind the locale chunk', async () => {
    const pharmacy = ticino.pharmacies[0] as unknown as Pharmacy;
    const route = {
      kind: 'pharmacy' as const,
      locale: 'en' as const,
      country: 'CH' as const,
      citySlug: pharmacyCitySlug(pharmacy.city),
      pharmacySlug: pharmacy.slug,
    };
    const path = buildPharmacyPath(route);
    setLocale('en');
    window.history.replaceState({}, '', path);

    await seo.updateMetaTags('pharmacy');

    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(normalizeShellTitle(buildPharmacyTitle(pharmacy, BORDER_PHARMACIES, route.locale)));
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${path}`);
  });

  it('mantiene titoli univoci per sedi omonime e allinea i metadati delle sedi del catalogo', () => {
    const base: Pharmacy = {
      id: 'sede-esempio-1', name: 'Farmacia Esempio', slug: 'farmacia-esempio-1',
      city: 'Lugano', country: 'CH', canton: 'Ticino', address: 'Via Esempio 1', postalCode: '6900',
      sourceUrl: 'https://registro.example/', sourceType: 'official', lastVerifiedAt: '2026-10-05T12:00:00.000Z',
    };
    const duplicateNameCatalogue = [
      base, { ...base, id: 'sede-esempio-2', slug: 'farmacia-esempio-2', address: 'Via Esempio 2' },
    ];
    const titles = duplicateNameCatalogue.map((pharmacy) => buildPharmacyTitle(pharmacy, duplicateNameCatalogue));
    expect(new Set(titles).size).toBe(duplicateNameCatalogue.length);

    for (const pharmacy of BORDER_PHARMACIES.filter(({ country }) => country === 'CH').slice(0, 2)) {
      const metadata = pharmacySeoRuntime.resolvePharmacySeoMetadata({
        kind: 'pharmacy',
        locale: 'it',
        country: 'CH',
        citySlug: pharmacyCitySlug(pharmacy.city),
        pharmacySlug: pharmacy.slug,
      });
      expect(metadata.title).toBe(normalizeShellTitle(buildPharmacyTitle(pharmacy, BORDER_PHARMACIES)));
      expect(metadata.ogTitle).toBe(metadata.title);
    }
  });

  it.each([
    ['it', ': orari'],
    ['en', ': opening hours'],
    ['de', ': Öffnungszeiten'],
    ['fr', ': horaires'],
  ] as const)('allinea il titolo statico e SPA e mantiene titoli univoci in %s', async (locale, suffix) => {
    const titles = BORDER_PHARMACIES.map((pharmacy) => buildPharmacyTitle(pharmacy, BORDER_PHARMACIES, locale));
    expect(new Set(titles).size).toBe(BORDER_PHARMACIES.length);
    const pharmacy = BORDER_PHARMACIES[titles.findIndex((title) => title.endsWith(suffix))];
    expect(pharmacy?.openingHours?.length).toBeGreaterThan(0);
    const descriptor = pharmacyPageDescriptors().find((row) => row.pharmacy?.id === pharmacy.id)!;
    const page = buildPharmacyDirectoryPage(descriptor, locale, '');
    const staticTitle = new DOMParser().parseFromString(page.html, 'text/html').title;
    setLocale(locale);
    window.history.replaceState({}, '', page.path);
    await seo.updateMetaTags('pharmacy');

    expect(staticTitle).toContain(suffix);
    expect(document.title).toBe(staticTitle);
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).not.toContain(suffix);
  });

  it('keeps a stale weekly route noindex during the actual metadata update', async () => {
    const now = fixtureNow(DUTY_WEEK_MAX_AGE_MS + 60 * 60 * 1000);
    vi.useFakeTimers({ now });
    window.history.replaceState({}, '', weeklyPath(now));

    await seo.updateMetaTags('pharmacy-duty-week');

    expect(document.title).toContain('Farmacie di turno in Ticino');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex,follow');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${weeklyPath(now)}`);
  });

  it('removes stale pharmacy schemas on normal and malformed weekly routes', async () => {
    addJsonLd({ '@context': 'https://schema.org', '@type': 'Pharmacy', name: 'Stale pharmacy' });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'CollectionPage', url: 'https://frontaliereticino.ch/farmacie/' });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ item: 'https://frontaliereticino.ch/farmacie/' }] });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'Pharmacy', name: 'Stale dynamic pharmacy' }, true);
    window.history.replaceState({}, '', '/');
    await seo.updateMetaTags('calculator');
    expect(JSON.stringify(jsonLdSchemas())).not.toContain('/farmacie/');
    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'Pharmacy')).toBe(false);

    addJsonLd({ '@context': 'https://schema.org', '@type': 'Pharmacy', name: 'Stale weekly pharmacy' });
    addJsonLd({ '@context': 'https://schema.org', '@type': 'CollectionPage', url: 'https://frontaliereticino.ch/farmacie/di-turno/settimana/2026-09-15/' });
    window.history.replaceState({}, '', '/farmacie/di-turno/settimana/2026-09-15/');
    await seo.updateMetaTags('pharmacy-duty-week');
    expect(JSON.stringify(jsonLdSchemas())).not.toContain('/farmacie/');
    expect(jsonLdSchemas().some((schema) => ['Pharmacy', 'CollectionPage'].includes(schema['@type']))).toBe(false);
  });

  it('cleans pharmacy schemas through the real malformed-week router 404 path', () => {
    const malformedPath = '/farmacie/di-turno/settimana/2026-09-15/';
    const parsed = parsePath(malformedPath);
    expect(parsed.notFoundPath).toBe(malformedPath);
    addStaticCitySchemas(pharmacyCitySlug(ticino.pharmacies[0].city));

    seo.applyNotFoundSeo(parsed.notFoundPath!);

    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    expect(JSON.stringify(jsonLdSchemas())).not.toContain('/farmacie/');
    expect(jsonLdSchemas().some((schema) => schema['@type'] === 'FAQPage')).toBe(false);
  });
});
