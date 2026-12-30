// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CARNIVAL_PAGE_IDS, buildCarnivalLandingPath } from '../build-plugins/carnivalLandingsData';
import { ticinoFestivalLinkItems } from '../build-plugins/eventsSeoPagesPlugin';
import { SITE_MAP_PAGE_DIR } from '../build-plugins/shared/siteMapPageDir';
import {
  STANDALONE_LINKS_MARKER,
  patchSiteMapPage,
  renderStandaloneLinks,
  standaloneLinkGroups,
} from '../build-plugins/standalonePageLinksPlugin';
import { parsePath } from '../services/router';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const ORIGIN = 'https://frontaliereticino.ch';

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
      paths.forEach((urlPath, index) => write(urlPath, page(urlPath, `Pagina &amp; prova ${String.fromCharCode(65 + index)}`)));
      expect(patchSiteMapPage(distDir, locale)).toBe('inserted');
      const html = siteMap(locale);
      paths.forEach((urlPath, index) => {
        expect(html).toContain(`href="${urlPath}">Pagina &amp; prova ${String.fromCharCode(65 + index)}</a>`);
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
    // A heading without links is not printed.
    expect(html.match(/<h3/g)).toHaveLength(1);
  });

  it('reports a site map that was not emitted and writes nothing without targets', () => {
    expect(patchSiteMapPage(distDir, 'de')).toBe('empty');
    expect(siteMap('de')).not.toContain(STANDALONE_LINKS_MARKER);
    fs.rmSync(path.join(distDir, SITE_MAP_PAGE_DIR.fr, 'index.html'));
    expect(patchSiteMapPage(distDir, 'fr')).toBe('missing-file');
    expect(renderStandaloneLinks('en', () => null)).toBe('');
  });

  it('links the two carnival pages from the Ticino events hub', () => {
    for (const locale of LOCALES) {
      const hrefs = ticinoFestivalLinkItems(locale).map((item) => item.href);
      for (const id of CARNIVAL_PAGE_IDS) expect(hrefs).toContain(buildCarnivalLandingPath(locale, id));
      expect(new Set(hrefs).size).toBe(hrefs.length);
    }
  });
});
