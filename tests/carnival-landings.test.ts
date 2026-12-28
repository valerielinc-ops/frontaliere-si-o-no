import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CARNIVAL_LANDING_ROUTES,
  CARNIVAL_LOCALES,
  CARNIVAL_PAGE_IDS,
  buildCarnivalLandingPath,
  isCarnivalLandingPath,
  parseCarnivalLandingPath,
} from '@/build-plugins/carnivalLandingsData';
import { __renderCarnivalPageForTest } from '@/build-plugins/carnivalLandingsPlugin';
import { holidaysLandingsPlugin } from '@/build-plugins/holidaysLandingsPlugin';
import { MIN_INDEXABLE_WORDS } from '@/build-plugins/constants';
import { parsePath } from '@/services/router';

const tempRoots: string[] = [];

function expectCanonical(html: string, url: string): void {
  const tag = html.match(/<link\b[^>]*rel=["']?canonical["']?[^>]*>/i)?.[0];
  expect(tag).toBeDefined();
  expect(tag).toContain(url);
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('carnival landings — routes and router', () => {
  it('defines eight distinct canonical routes with trailing slashes', () => {
    expect(CARNIVAL_LANDING_ROUTES).toHaveLength(8);
    expect(new Set(CARNIVAL_LANDING_ROUTES).size).toBe(8);
    for (const route of CARNIVAL_LANDING_ROUTES) {
      expect(route.startsWith('/')).toBe(true);
      expect(route.endsWith('/')).toBe(true);
      expect(route).not.toMatch(/[?#]/);
    }
  });

  it('round-trips every locale and page through the page router', () => {
    for (const locale of CARNIVAL_LOCALES) {
      for (const page of CARNIVAL_PAGE_IDS) {
        const path = buildCarnivalLandingPath(locale, page);
        expect(parseCarnivalLandingPath(path)).toEqual({ locale, page });
        expect(isCarnivalLandingPath(path)).toBe(true);
        expect(parsePath(path)).toMatchObject({ locale, route: { activeTab: 'guida', staticOverlay: true } });
      }
    }
    expect(parseCarnivalLandingPath('/rabadan-2027')).toEqual({ locale: 'it', page: 'rabadan' });
    expect(parseCarnivalLandingPath('/carnevale-inesistente/')).toBeNull();
  });

  it('uses stable localized page slugs', () => {
    expect(buildCarnivalLandingPath('it', 'rabadan')).toBe('/rabadan-2027/');
    expect(buildCarnivalLandingPath('it', 'guide')).toBe('/carnevali-ticino-2027/');
    expect(buildCarnivalLandingPath('en', 'guide')).toBe('/en/ticino-carnivals-2027/');
    expect(buildCarnivalLandingPath('de', 'guide')).toBe('/de/fasnacht-tessin-2027/');
    expect(buildCarnivalLandingPath('fr', 'guide')).toBe('/fr/carnavals-tessin-2027/');
  });
});

describe('carnival landings — content and metadata', () => {
  it('renders all eight localized pages above the indexable-content floor', () => {
    for (const locale of CARNIVAL_LOCALES) {
      for (const page of CARNIVAL_PAGE_IDS) {
        const rendered = __renderCarnivalPageForTest({
          locale,
          page,
          dateStamp: '2026-12-28',
          eligibleLocales: new Set(CARNIVAL_LOCALES),
        });
        const url = `https://frontaliereticino.ch${buildCarnivalLandingPath(locale, page)}`;
        expect(rendered.wordCount, `${locale}/${page}`).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
        expectCanonical(rendered.html, url);
        expect(rendered.html, `${locale}/${page}`).toContain('<h1');
        for (const alternate of CARNIVAL_LOCALES) {
          expect(rendered.html).toMatch(new RegExp(`hreflang=["']?${alternate}["']?`));
        }
        expect(rendered.html).toMatch(/hreflang=["']?x-default["']?/);
      }
    }
  });

  it('uses the official source for each dated programme and links the existing Nebiopoli page', () => {
    const rabadan = __renderCarnivalPageForTest({ locale: 'it', page: 'rabadan', dateStamp: '2026-12-28' }).html;
    expect(rabadan).toContain('https://rabadan.ch/wp-content/uploads/2026/12/20261209Comunicato-stampa-prevendita.pdf');
    expect(rabadan).toContain('https://rabadan.ch/area-stampa/');

    const guide = __renderCarnivalPageForTest({ locale: 'it', page: 'guide', dateStamp: '2026-12-28' }).html;
    expect(guide).toContain('https://www.nebiopoli.ch/programma');
    expect(guide).toContain('/eventi/ticino/chiasso/carnevale-nebiopoli-2027-01-20/');
    expect(guide).toContain('/rabadan-2027/');
  });

  it('keeps the Nebiopoli event link aligned with the published locale routes', () => {
    const expected = {
      it: { href: '/eventi/ticino/chiasso/carnevale-nebiopoli-2027-01-20/', label: 'Scheda Nebiopoli nel calendario eventi' },
      en: { href: '/en/events/ticino/chiasso/carnevale-nebiopoli-2027-01-20/', label: 'Nebiopoli event listing' },
      de: { href: '/de/veranstaltungen/tessin/chiasso/carnevale-nebiopoli-2027-01-20/', label: 'Nebiopoli im Veranstaltungskalender' },
      fr: { href: '/fr/evenements/tessin/chiasso/carnevale-nebiopoli-2027-01-20/', label: 'Fiche Nebiopoli dans le calendrier des événements' },
    } as const;
    for (const locale of CARNIVAL_LOCALES) {
      const html = __renderCarnivalPageForTest({ locale, page: 'guide', dateStamp: '2026-12-28' }).html;
      expect(html).toContain(expected[locale].href);
      expect(html).toContain(expected[locale].label);
    }
  });
});

describe('carnival landings — sitemap emission', () => {
  it('writes all canonical pages and reciprocal hreflang entries to its sitemap', async () => {
    const root = mkdtempSync(join(tmpdir(), 'carnival-landings-'));
    tempRoots.push(root);
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'dist', 'sitemap.xml'), '<?xml version="1.0"?><sitemapindex></sitemapindex>');
    vi.stubEnv('SKIP_HOLIDAYS', '0');

    await (holidaysLandingsPlugin(root).closeBundle as () => Promise<void>)();

    const sitemap = readFileSync(join(root, 'dist', 'sitemap-holidays.xml'), 'utf8');
    const sitemapIndex = readFileSync(join(root, 'dist', 'sitemap.xml'), 'utf8');
    expect(sitemapIndex).toContain('<loc>https://frontaliereticino.ch/sitemap-holidays.xml</loc>');
    expect(sitemapIndex.match(/sitemap-holidays\.xml/g)).toHaveLength(1);
    expect(sitemapIndex).not.toContain('sitemap-carnivals.xml');
    for (const route of CARNIVAL_LANDING_ROUTES) {
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${route}</loc>`);
      expectCanonical(readFileSync(join(root, 'dist', route, 'index.html'), 'utf8'), `https://frontaliereticino.ch${route}`);
    }
    expect((sitemap.match(/hreflang="x-default"/g) ?? [])).toHaveLength(16);
    expect((sitemap.match(/hreflang="it"/g) ?? [])).toHaveLength(16);
    expect((sitemap.match(/hreflang="en"/g) ?? [])).toHaveLength(16);
    expect((sitemap.match(/hreflang="de"/g) ?? [])).toHaveLength(16);
    expect((sitemap.match(/hreflang="fr"/g) ?? [])).toHaveLength(16);
    const canonicals = [...sitemap.matchAll(/<loc>(https:\/\/frontaliereticino\.ch[^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(canonicals).toHaveLength(16);
    expect(new Set(canonicals).size).toBe(16);
  });
});
