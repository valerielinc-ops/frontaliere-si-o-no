import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPharmacyAliasBridge, buildPharmacyDirectoryPage, pharmacyDirectoryPagesPlugin, pharmacyDutyCityAliasDescriptors, pharmacyDutyCityAliasPaths, pharmacyPageDescriptors, pharmacyUrlAliasDescriptors, shouldEmitPharmacyDutyCityPage } from '../build-plugins/pharmacyDirectoryPagesPlugin';
import { auditPage } from '../scripts/adsense-prereview-audit.mjs';
import { AD_SLOTS } from '../services/adsenseSlots';
import { currentDutyWeekStart } from '../services/pharmacies/dutyWeek';
import { currentItalyDutyWeekStart } from '../services/pharmacies/italyDuty';
import catalogueJson from '../data/pharmacies-ticino-complete.json';
import dutiesJson from '../data/pharmacy-duties-ticino.json';
import { ITALY_BORDER_PHARMACIES, ITALY_BORDER_PROVINCES, TICINO_PHARMACIES } from '../services/pharmacies/data';
import { buildPharmacyPath } from '../services/pharmacies/paths';
import { countHtmlBodyWords } from '../build-plugins/constants';
import type { Pharmacy, PharmacyDutiesDataset } from '../services/pharmacies/types';

const locales = ['it', 'en', 'de', 'fr'] as const;

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pharmacy-directory-pages-'));
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'sitemap.xml'), '<sitemapindex></sitemapindex>');
  tempRoots.push(root);
  return root;
}

function runCloseBundle(root: string): Promise<void> {
  return (pharmacyDirectoryPagesPlugin(root) as unknown as {
    closeBundle: () => Promise<void>;
  }).closeBundle();
}

function pageFiles(distDir: string): string[] {
  return (fs.readdirSync(distDir, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith('index.html'));
}

function routeForPageFile(file: string): string {
  return `/${file.replace(/\\/g, '/').replace(/\/index\.html$/, '')}/`;
}

function robotsOf(html: string): string {
  return /<meta name=["']?robots["']? content=["']?((?:no)?index,\s*follow)/i.exec(html)?.[1] ?? '';
}

describe('pharmacy URL aliases', () => {
  it('emits a redirect bridge for a Ticino locality-label correction', () => {
    const pharmacy: Pharmacy = {
      id: 'ti-farmacia-castagnola-castagnola',
      name: 'Farmacia Castagnola',
      slug: 'farmacia-castagnola-lugano',
      address: 'Strada di Gandria 4',
      postalCode: '6976',
      city: 'Lugano',
      canton: 'Ticino',
      country: 'CH',
      sourceUrl: 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Elenchi_e_Indirizzi/Lista_Farmacie.pdf',
      sourceType: 'official',
      lastVerifiedAt: '2026-10-10T10:47:38.013Z',
      urlAliases: [{
        country: 'CH',
        city: 'Castagnola',
        slug: 'farmacia-castagnola-castagnola',
      }],
    };

    const descriptors = pharmacyUrlAliasDescriptors([pharmacy]);
    const italian = descriptors.find((descriptor) => descriptor.locale === 'it');
    expect(italian).toMatchObject({
      from: '/farmacie/ticino/castagnola/farmacia-castagnola-castagnola/',
      to: '/farmacie/ticino/lugano/farmacia-castagnola-lugano/',
    });
    expect(descriptors.map((descriptor) => descriptor.locale).sort()).toEqual(['de', 'en', 'fr', 'it']);

    const bridge = buildPharmacyAliasBridge(italian!);
    expect(bridge).toContain('https://frontaliereticino.ch/farmacie/ticino/lugano/farmacia-castagnola-lugano/');
  });

  it('links the Castagnola city pages to the canonical Lugano duty route', () => {
    const descriptor: any = { kind: 'city', country: 'CH', citySlug: 'castagnola', cityName: 'Castagnola' };
    for (const locale of locales) {
      const cityPath = buildPharmacyPath({ kind: 'city', country: 'CH', citySlug: 'castagnola', locale });
      const targetPath = buildPharmacyPath({ kind: 'duty-city', locale, citySlug: 'lugano' });
      const aliasPath = buildPharmacyPath({ kind: 'duty-city', locale, citySlug: 'castagnola' });
      const root = makeTempRoot();
      const built = buildPharmacyDirectoryPage(descriptor, locale, root);

      expect(built.path).toBe(cityPath);
      expect(built.html).toContain(`href="${targetPath}"`);
      expect(built.html).not.toContain(`href="${aliasPath}"`);
    }
  });
});

describe('pharmacy directory static pages', () => {
  it('keeps a sparse Italian border city above the AdSense content floor', () => {
    const root = makeTempRoot();
    const descriptor = pharmacyPageDescriptors().find((candidate) => candidate.kind === 'city' && candidate.citySlug === 'rodero');
    expect(descriptor).toBeDefined();
    const built = buildPharmacyDirectoryPage(descriptor!, 'de', root);
    const audited = auditPage('https://frontaliereticino.ch/de/apotheken/italien/como/rodero/', 'rodero', built.html, 'pharmacies');

    expect(audited.metrics.wordCount).toBeGreaterThanOrEqual(140);
    expect(audited.issues).not.toContain('ads_on_thin_content_page');
    expect(built.html).toContain('Die Zahl beschreibt die im aktuellen Datensatz veröffentlichten Einträge');
  });

  it('indexes singleton towns with nearby, hours and duty context', async () => {
    const root = makeTempRoot();
    await runCloseBundle(root);
    const sitemap = fs.readFileSync(path.join(root, 'dist', 'sitemap-farmacie.xml'), 'utf8');
    const cities = pharmacyPageDescriptors().filter((candidate) => candidate.kind === 'city');
    const countFor = (descriptor: typeof cities[number]) => descriptor.country === 'IT'
      ? ITALY_BORDER_PHARMACIES.filter((pharmacy) => pharmacy.province === ITALY_BORDER_PROVINCES.find((area) => area.slug === descriptor.areaSlug)?.code && pharmacy.city === descriptor.cityName).length
      : TICINO_PHARMACIES.filter((pharmacy) => pharmacy.city === descriptor.cityName).length;
    const singletonDescriptors = cities.filter((descriptor) => countFor(descriptor) === 1);
    const sitemapRoutes = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
    const singletonPages = locales.flatMap((locale) => singletonDescriptors.map((descriptor) => {
      const pagePath = descriptor.country === 'IT'
        ? buildPharmacyPath({ kind: 'city', country: 'IT', areaSlug: descriptor.areaSlug, citySlug: descriptor.citySlug, locale })
        : buildPharmacyPath({ kind: 'city', country: 'CH', citySlug: descriptor.citySlug, locale });
      const file = path.join(root, 'dist', `${pagePath.replace(/^\/+|\/+$/g, '')}/index.html`);
      const html = fs.readFileSync(file, 'utf8');
      const section = html.match(/<section\b[^>]*data-single-pharmacy-city-enrichment=(?:"true"|true)[^>]*>[\s\S]*?<\/section>/)?.[0] || '';
      return { country: descriptor.country, path: pagePath, html, addedWords: countHtmlBodyWords(section) };
    }));
    const addedWords = singletonPages.map((page) => page.addedWords);
    const averageAddedWords = addedWords.reduce((sum, count) => sum + count, 0) / Math.max(1, addedWords.length);
    const ticinoPages = singletonPages.filter((page) => page.country === 'CH');
    const ticinoAverageAddedWords = ticinoPages.reduce((sum, page) => sum + page.addedWords, 0) / Math.max(1, ticinoPages.length);

    expect(singletonPages).toHaveLength(singletonDescriptors.length * locales.length);
    expect(ticinoPages.length).toBeGreaterThan(0);
    for (const page of singletonPages) {
      expect(robotsOf(page.html).replace(/\s+/g, ''), page.path).toBe('index,follow');
      expect(sitemapRoutes, page.path).toContain(`https://frontaliereticino.ch${page.path}`);
    }
    expect(averageAddedWords).toBeGreaterThan(0);

    const airolo = buildPharmacyDirectoryPage(
      cities.find((descriptor) => descriptor.country === 'CH' && descriptor.cityName === 'Airolo')!,
      'it', root, dutiesJson as unknown as PharmacyDutiesDataset, new Date('2026-10-31T12:00:00+02:00'),
    );
    expect(airolo.html).toContain('data-nearby-pharmacy-id=');
    expect(airolo.html).toContain('Orari pubblicati');
    expect(airolo.html).toContain('data-distance-km=');

    const noCoordinates = buildPharmacyDirectoryPage(
      cities.find((descriptor) => descriptor.country === 'CH' && descriptor.cityName === 'Arbedo')!,
      'it', root, dutiesJson as unknown as PharmacyDutiesDataset, new Date('2026-10-31T12:00:00+02:00'),
    );
    expect(noCoordinates.html).toMatch(/data-distance-unavailable=(?:"coordinates"|coordinates)/);
    expect(noCoordinates.html).not.toContain('data-distance-km=');

    console.info(`[pharmacy singleton indexability] ${singletonPages.length} pages indexable (${ticinoPages.length} Ticino) across ${locales.length} locales; ${averageAddedWords.toFixed(1)} average body words added per page (${ticinoAverageAddedWords.toFixed(1)} Ticino)`);
  });

  it('keeps duty-week model indexability fail-closed and tied to the sitemap', async () => {
    const root = makeTempRoot();
    const buildId = Math.max(Date.parse(dutiesJson._fetchedAt), Date.parse(catalogueJson._fetchedAt)) + 60_000;
    const buildNow = new Date(buildId);

    vi.useFakeTimers();
    vi.stubEnv('DEPLOY_BUILD_ID', String(buildId));
    vi.stubEnv('BUILD_LOCALE', 'it');
    vi.setSystemTime(buildNow);
    vi.resetModules();
    try {
      const pharmacyBuild = await import('../build-plugins/pharmacyDirectoryPagesPlugin');
      const plugin = pharmacyBuild.pharmacyDirectoryPagesPlugin(root) as unknown as {
        closeBundle: () => Promise<void>;
      };
      await plugin.closeBundle();

      const descriptors = pharmacyBuild.pharmacyPageDescriptors();
      const descriptor = descriptors.find((candidate) => candidate.kind === 'duty-week');
      const hubDescriptor = descriptors.find((candidate) => candidate.kind === 'duty-hub');
      expect(descriptor).toBeDefined();
      expect(hubDescriptor).toBeDefined();
      expect(descriptor!.weekStart).toBe(currentDutyWeekStart(buildNow));
      const current = pharmacyBuild.buildPharmacyDirectoryPage(descriptor!, 'it', root, dutiesJson as unknown as PharmacyDutiesDataset, buildNow);
      const nextWeek = new Date(`${descriptor!.weekStart}T00:00:00Z`);
      nextWeek.setUTCDate(nextWeek.getUTCDate() + 7);
      const validDescriptor = { ...descriptor!, weekStart: nextWeek.toISOString().slice(0, 10) };
      const valid = pharmacyBuild.buildPharmacyDirectoryPage(validDescriptor, 'it', root, dutiesJson as unknown as PharmacyDutiesDataset, buildNow);
      expect(valid.indexable).toBe(true);
      expect(robotsOf(valid.html).replace(/\s+/g, '')).toBe('index,follow');
      expect(valid.html).toContain('"@type":"ItemList"');

      const hub = pharmacyBuild.buildPharmacyDirectoryPage(hubDescriptor!, 'it', root, dutiesJson as unknown as PharmacyDutiesDataset, buildNow);
      expect(hub.indexable).toBe(true);
      expect(robotsOf(hub.html).replace(/\s+/g, '')).toBe('index,follow');
      expect(hub.html).toContain('"@type":"ItemList"');

      const sitemap = fs.readFileSync(path.join(root, 'dist', 'sitemap-farmacie.xml'), 'utf8');
      const sitemapRoutes = new Set(
        [...sitemap.matchAll(/<loc>[^<]+<\/loc>/g)].map((match) => new URL(match[0].slice(5, -6)).pathname),
      );
      expect(sitemapRoutes.has(current.path)).toBe(current.indexable);
      expect(sitemapRoutes.has(hub.path)).toBe(true);
      // A listing has no date of its own; a single pharmacy has its verification day.
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${hub.path}</loc><changefreq>`);
      expect(sitemap).toMatch(/<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod><changefreq>/);

      const tampered = {
        ...dutiesJson,
        _release: { ...dutiesJson._release, state: 'partial' },
      } as unknown as PharmacyDutiesDataset;
      const guarded = pharmacyBuild.buildPharmacyDirectoryPage(validDescriptor, 'it', root, tampered, buildNow);
      expect(guarded.indexable).toBe(false);
      expect(robotsOf(guarded.html).replace(/\s+/g, '')).toBe('noindex,follow');
      expect(guarded.html).not.toContain('"@type":"ItemList"');

      const guardedHub = pharmacyBuild.buildPharmacyDirectoryPage(hubDescriptor!, 'it', root, tampered, buildNow);
      expect(guardedHub.indexable).toBe(false);
      expect(robotsOf(guardedHub.html).replace(/\s+/g, '')).toBe('noindex,follow');
      expect(guardedHub.html).not.toContain('"@type":"CollectionPage"');
      expect(guardedHub.html).not.toContain('"@type":"ItemList"');
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('keeps the French weekly artifact aligned with the Italian sitemap across Zurich midnight', async () => {
    const sharedBuildId = Math.max(
      Date.parse(dutiesJson._fetchedAt),
      Date.parse(catalogueJson._fetchedAt),
    ) + 60_000;
    const frenchRoot = makeTempRoot();
    const italianRoot = makeTempRoot();

    vi.useFakeTimers();
    vi.stubEnv('DEPLOY_BUILD_ID', String(sharedBuildId));
    try {
      vi.stubEnv('BUILD_LOCALE', 'fr');
      vi.setSystemTime(new Date('2026-10-04T21:59:59.000Z'));
      vi.resetModules();
      const frenchBuild = await import('../build-plugins/pharmacyDirectoryPagesPlugin');
      const frenchWeek = frenchBuild.pharmacyPageDescriptors().find((page) => page.kind === 'duty-week');
      const frenchItalyWeek = frenchBuild.pharmacyPageDescriptors().find((page) => page.kind === 'italy-duty-week');
      await (frenchBuild.pharmacyDirectoryPagesPlugin(frenchRoot) as unknown as {
        closeBundle: () => Promise<void>;
      }).closeBundle();

      const frenchManifestSitemap = path.join(frenchRoot, 'dist', 'sitemap-farmacie-locale-manifest.xml');
      const frenchManifestXml = fs.readFileSync(frenchManifestSitemap, 'utf8');
      const frenchManifestUrls = [...frenchManifestXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
      expect(frenchManifestUrls.length).toBeGreaterThan(0);
      expect(frenchManifestUrls.every((url) => new URL(url).pathname.startsWith('/fr/'))).toBe(true);
      expect(fs.readFileSync(path.join(frenchRoot, 'dist', 'sitemap.xml'), 'utf8')).toBe('<sitemapindex></sitemapindex>');

      vi.stubEnv('BUILD_LOCALE', 'it');
      vi.setSystemTime(new Date('2026-10-05T02:01:01.000Z'));
      vi.resetModules();
      const italianBuild = await import('../build-plugins/pharmacyDirectoryPagesPlugin');
      const italianWeek = italianBuild.pharmacyPageDescriptors().find((page) => page.kind === 'duty-week');
      const italianItalyWeek = italianBuild.pharmacyPageDescriptors().find((page) => page.kind === 'italy-duty-week');
      await (italianBuild.pharmacyDirectoryPagesPlugin(italianRoot) as unknown as {
        closeBundle: () => Promise<void>;
      }).closeBundle();

      expect(frenchWeek?.weekStart).toBe(italianWeek?.weekStart);
      expect(frenchWeek?.weekStart).toBe(currentDutyWeekStart(new Date(sharedBuildId)));
      expect(frenchItalyWeek?.weekStart).toBe(italianItalyWeek?.weekStart);
      expect(frenchItalyWeek?.weekStart).toBe(currentItalyDutyWeekStart(new Date(sharedBuildId)));

      const sitemap = fs.readFileSync(path.join(italianRoot, 'dist', 'sitemap-farmacie.xml'), 'utf8');
      const sitemapRoutes = new Set(
        [...sitemap.matchAll(/<loc>[^<]+<\/loc>/g)].map((match) => new URL(match[0].slice(5, -6)).pathname),
      );
      const weeklyRoutes = [
        {
          root: frenchRoot,
          route: `/fr/pharmacies-de-garde/semaine/${frenchWeek!.weekStart}/`,
        },
        {
          root: italianRoot,
          route: `/farmacie-di-turno/settimana/${italianWeek!.weekStart}/`,
        },
        {
          root: frenchRoot,
          route: `/fr/pharmacies/italie/de-garde/semaine/${frenchItalyWeek!.weekStart}/`,
        },
        {
          root: italianRoot,
          route: `/farmacie/italia/di-turno/settimana/${italianItalyWeek!.weekStart}/`,
        },
      ];
      for (const { root, route } of weeklyRoutes) {
        const pageFile = path.join(root, 'dist', route.replace(/^\/+/, ''), 'index.html');
        expect(fs.existsSync(pageFile), route).toBe(true);
        const html = fs.readFileSync(pageFile, 'utf8');
        const indexable = robotsOf(html).replace(/\s+/g, '').toLowerCase() === 'index,follow';
        expect(sitemapRoutes.has(route), route).toBe(indexable);
      }

      // The Italian shard writes the shared sitemap while non-Italian shards
      // only provide their own pages. Its entries must still use each locale's
      // word-count/release decision, not the Italian page's decision.
      for (const file of pageFiles(path.join(frenchRoot, 'dist')).filter((entry) => entry.startsWith('fr/'))) {
        const route = routeForPageFile(file);
        const html = fs.readFileSync(path.join(frenchRoot, 'dist', file), 'utf8');
        const indexable = robotsOf(html).replace(/\s+/g, '').toLowerCase() === 'index,follow';
        expect(sitemapRoutes.has(route), route).toBe(indexable);
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('keeps HTML, robots, sitemap and end-of-content ads on one indexability contract', async () => {
    const root = makeTempRoot();
    await runCloseBundle(root);

    const distDir = path.join(root, 'dist');
    const pages = pageFiles(distDir);
    const aliasPaths = pharmacyDutyCityAliasPaths();
    const expectedDirectoryPageCount = pharmacyPageDescriptors().reduce((count, descriptor) => {
      if (descriptor.kind !== 'duty-city') return count + 4;
      return count + (['it', 'en', 'de', 'fr'] as const).filter((locale) => shouldEmitPharmacyDutyCityPage(locale, descriptor.citySlug!, aliasPaths)).length;
    }, 0);
    const expectedPageCount = expectedDirectoryPageCount + pharmacyUrlAliasDescriptors().length + pharmacyDutyCityAliasDescriptors().length;
    expect(pages).toHaveLength(expectedPageCount);

    const sitemap = fs.readFileSync(path.join(distDir, 'sitemap-farmacie.xml'), 'utf8');
    const sitemapRoutes = new Set(
      [...sitemap.matchAll(/<loc>[^<]+<\/loc>/g)].map((match) => new URL(match[0].slice(5, -6)).pathname),
    );
    expect(sitemapRoutes.size).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(distDir, 'sitemap.xml'), 'utf8'))
      .toContain('sitemap-farmacie.xml');

    let indexableCount = 0;
    let noindexCount = 0;
    for (const file of pages) {
      const html = fs.readFileSync(path.join(distDir, file), 'utf8');
      const robots = robotsOf(html);
      const normalizedRobots = robots.replace(/\s+/g, '').toLowerCase();
      const route = routeForPageFile(file);
      if (normalizedRobots === 'index,follow') {
        indexableCount += 1;
        expect(sitemapRoutes.has(route), route).toBe(true);
        expect(html).toContain(`data-ad-slot=${AD_SLOTS.SSG_END_MULTIPLEX.slot}`);
      } else {
        expect(normalizedRobots, `${file} robots=${robots}`).toBe('noindex,follow');
        noindexCount += 1;
        expect(sitemapRoutes.has(route), `${route} must not be sitemapped`).toBe(false);
        expect(html).not.toContain(`data-ad-slot=${AD_SLOTS.SSG_END_MULTIPLEX.slot}`);
      }
    }

    expect(indexableCount + noindexCount).toBe(expectedPageCount);
    expect(indexableCount).toBe(sitemapRoutes.size);
  });
});
