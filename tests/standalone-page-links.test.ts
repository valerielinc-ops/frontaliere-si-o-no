// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CARNIVAL_PAGE_IDS, buildCarnivalLandingPath } from '../build-plugins/carnivalLandingsData';
import { ticinoFestivalLinkItems } from '../build-plugins/eventsSeoPagesPlugin';
import { AGGREGATE_KEY } from '../build-plugins/shared/cantonSection';
import { SITE_MAP_PAGE_DIR } from '../build-plugins/shared/siteMapPageDir';
import {
  HUB_LISTING_LINKS_MARKER,
  STANDALONE_LINKS_MARKER,
  TICINO_SEARCH_LINKS_MARKER,
  hubListingPaths,
  patchJobHubPage,
  patchSearchIndexPage,
  patchSiteMapPage,
  standaloneLinkGroups,
} from '../build-plugins/standalonePageLinksPlugin';
import { parsePath } from '../services/router';
import { VIDEO_INDEX_PATH } from '../build-plugins/videoPageShell';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const ORIGIN = 'https://frontaliereticino.ch';
const HUBS: Record<(typeof LOCALES)[number], { swiss: string; ticino: string }> = {
  it: { swiss: '/cerca-lavoro-svizzera/', ticino: '/cerca-lavoro-ticino/' }, // cathedral-allow: Ticino hub under test
  en: { swiss: '/en/find-jobs-switzerland/', ticino: '/en/find-jobs-ticino/' }, // cathedral-allow: Ticino hub under test
  de: { swiss: '/de/jobs-in-schweiz/', ticino: '/de/jobs-im-tessin/' }, // cathedral-allow: Ticino hub under test
  fr: { swiss: '/fr/trouver-emploi-suisse/', ticino: '/fr/trouver-emploi-tessin/' }, // cathedral-allow: Ticino hub under test
};

const page = (urlPath: string, h1: string, robots = 'index, follow'): string =>
  `<html><head><meta name=robots content="${robots}"><link rel=canonical href="${ORIGIN}${urlPath}"></head>`
  + `<body><main><h1 class="x">${h1}</h1></main></body></html>`;

describe('standalone page links', () => {
  let distDir: string;
  const write = (urlPath: string, html: string): void => {
    const file = path.join(distDir, urlPath, 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  };
  const siteMap = (locale: (typeof LOCALES)[number]): string =>
    fs.readFileSync(path.join(distDir, SITE_MAP_PAGE_DIR[locale], 'index.html'), 'utf-8');

  beforeEach(() => {
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-links-'));
    for (const locale of LOCALES) write(`/${SITE_MAP_PAGE_DIR[locale]}/`, page(`/${SITE_MAP_PAGE_DIR[locale]}/`, 'Map'));
  });
  afterEach(() => fs.rmSync(distDir, { recursive: true, force: true }));

  it('lists canonical routes of the locale, each one once', () => {
    for (const locale of LOCALES) {
      const paths = standaloneLinkGroups(locale).flatMap((group) => group.paths);
      expect(new Set(paths).size).toBe(paths.length);
      for (const urlPath of paths) {
        expect(urlPath).toMatch(/^\/.*[^/]\/$/);
        expect(urlPath.startsWith(`/${locale}/`)).toBe(locale !== 'it');
        expect(parsePath(urlPath)?.locale, urlPath).toBe(locale);
      }
    }
  });

  it('links every emitted page with its own H1, before the end of main', () => {
    for (const locale of LOCALES) {
      const paths = standaloneLinkGroups(locale).flatMap((group) => group.paths);
      const label = (index: number): string => `Pagina &amp; prova ${String.fromCharCode(65 + (index % 26)).repeat(1 + Math.floor(index / 26))}`;
      paths.forEach((urlPath, index) => write(urlPath, page(urlPath, label(index))));
      expect(patchSiteMapPage(distDir, locale)).toBe('inserted');
      const html = siteMap(locale);
      paths.forEach((urlPath, index) => {
        expect(html).toContain(`href="${urlPath}">${label(index)}</a>`);
      });
      expect(html.indexOf(STANDALONE_LINKS_MARKER)).toBeGreaterThan(html.indexOf('</h1>'));
      expect(html.indexOf(STANDALONE_LINKS_MARKER)).toBeLessThan(html.indexOf('</main>'));
      expect(patchSiteMapPage(distDir, locale)).toBe('duplicate');
      expect(siteMap(locale)).toBe(html);
    }
  });

  it('does not link a page that is missing, noindex or canonical elsewhere', () => {
    write('/fisco/', page('/fisco/', 'Fisco'));
    write('/salari/', page('/salari/', 'Salari', 'noindex, follow'));
    write('/dogana/', page('/traffico-dogane/', 'Dogana'));
    expect(patchSiteMapPage(distDir, 'it')).toBe('inserted');
    const html = siteMap('it');
    expect(html).toContain('href="/fisco/"');
    expect(html).not.toContain('href="/salari/"');
    expect(html).not.toContain('href="/dogana/"');
    expect(html).not.toContain('href="/pensioni/"');
    // A heading without links is not printed: only the topics and the video section have one.
    expect(html.match(/<h3/g)).toHaveLength(2);
  });

  it('links the video section, published outside the build, from the Italian site map only', () => {
    for (const locale of LOCALES) {
      const [target] = standaloneLinkGroups(locale)[0].paths;
      write(target, page(target, 'Tema'));
      expect(patchSiteMapPage(distDir, locale)).toBe('inserted');
      expect(siteMap(locale).split(`href="${VIDEO_INDEX_PATH}"`).length - 1, locale).toBe(locale === 'it' ? 1 : 0);
    }
  });

  it('reports a site map that was not emitted and writes nothing without targets', () => {
    expect(patchSiteMapPage(distDir, 'de')).toBe('empty');
    expect(siteMap('de')).not.toContain(STANDALONE_LINKS_MARKER);
    fs.rmSync(path.join(distDir, SITE_MAP_PAGE_DIR.fr, 'index.html'));
    expect(patchSiteMapPage(distDir, 'fr')).toBe('missing-file');
  });

  it('lists the small Ticino towns in every language', () => {
    const towns: Record<(typeof LOCALES)[number], string> = {
      it: '/cerca-lavoro-ticino/aranno/', // cathedral-allow: Ticino town page
      en: '/en/find-jobs-ticino/aranno/', // cathedral-allow: Ticino town page
      de: '/de/jobs-im-tessin/aranno/', // cathedral-allow: Ticino town page
      fr: '/fr/trouver-emploi-tessin/aranno/', // cathedral-allow: Ticino town page
    };
    for (const locale of LOCALES) {
      expect(standaloneLinkGroups(locale).flatMap((group) => group.paths)).toContain(towns[locale]);
    }
  });

  it('adds to the search index the advertised Ticino searches it does not list', () => {
    const section = '/de/jobs-im-tessin/'; // cathedral-allow: Ticino section under test
    const index = `${section}suche/`;
    const [listed, listedMinified, missing, hidden] = ['suche-koch-tessin', 'suche-arzt-tessin', 'suche-lugano-praktikum', 'suche-alt']
      .map((slug) => `${section}${slug}/`);
    write(index, page(index, 'Alle Stellensuchen')
      .replace('</main>', `<a href="${listed}">Koch</a><a class=x href=${listedMinified}>Arzt</a></main>`));
    write(listed, page(listed, 'Koch Tessin'));
    write(listedMinified, page(listedMinified, 'Arzt Tessin'));
    write(missing, page(missing, 'Praktikum in Lugano'));
    write(hidden, page(hidden, 'Alt', 'noindex, follow'));
    const loc = (urlPath: string): string => `<url><loc>${ORIGIN}${urlPath}</loc></url>`;
    fs.writeFileSync(path.join(distDir, 'sitemap-jobs.xml'), `<urlset>${loc(listed)}${loc(listedMinified)}${loc(hidden)}${loc('/de/jobs-in-zuerich/suche-koch/')}</urlset>`);
    fs.writeFileSync(path.join(distDir, 'sitemap-jobs-legacy-001.xml'), `<urlset>${loc(missing)}${loc(`${section}suche-ohne-seite/`)}</urlset>`);

    expect(patchSearchIndexPage(distDir, 'de')).toBe('inserted');
    const html = fs.readFileSync(path.join(distDir, index, 'index.html'), 'utf-8');
    const block = html.slice(html.indexOf(TICINO_SEARCH_LINKS_MARKER));
    expect(block.match(/<a [^>]*>/g)).toHaveLength(1);
    expect(block).toContain(`href="${missing}">Praktikum in Lugano</a>`);
    expect(patchSearchIndexPage(distDir, 'de')).toBe('duplicate');
    // The other locales have no search index in this dist.
    expect(patchSearchIndexPage(distDir, 'fr')).toBe('missing-file');
  });

  it('gives the two job hubs links to the listing pages they do not have yet', () => {
    const listing = (urlPath: string, h1: string, items = 30): string =>
      page(urlPath, h1).replace('</main>', `<script type="application/ld+json">{"@type":"ItemList","numberOfItems":${items}}</script></main>`);
    for (const locale of LOCALES) {
      for (const [hub, home] of [[AGGREGATE_KEY, HUBS[locale].swiss], ['TI', HUBS[locale].ticino]] as const) {
        const paths = hubListingPaths(locale, hub);
        expect(new Set(paths).size).toBe(paths.length);
        for (const urlPath of paths) expect(urlPath.startsWith(home), urlPath).toBe(true);
        const [linked, empty, hidden, ...others] = paths;
        write(home, page(home, 'Hub').replace('</main>', `<a href=${linked}>x</a></main>`));
        write(linked, listing(linked, 'Linked'));
        write(empty, listing(empty, 'Empty', 0));
        write(hidden, page(hidden, 'Hidden', 'noindex, follow'));
        // The last page was not emitted by this build.
        others.slice(0, -1).forEach((urlPath) => write(urlPath, listing(urlPath, 'Listing page')));
        expect(patchJobHubPage(distDir, locale, hub)).toBe('inserted');
        const html = fs.readFileSync(path.join(distDir, home, 'index.html'), 'utf-8');
        const block = html.slice(html.indexOf(HUB_LISTING_LINKS_MARKER));
        const hrefs = [...block.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, href]) => href);
        expect(hrefs).toEqual(others.slice(0, -1));
        expect(patchJobHubPage(distDir, locale, hub)).toBe('duplicate');
      }
    }
  });

  it('links the two carnival pages from the Ticino events hub', () => {
    for (const locale of LOCALES) {
      const hrefs = ticinoFestivalLinkItems(locale).map((item) => item.href);
      for (const id of CARNIVAL_PAGE_IDS) expect(hrefs).toContain(buildCarnivalLandingPath(locale, id));
      expect(new Set(hrefs).size).toBe(hrefs.length);
    }
  });
});
