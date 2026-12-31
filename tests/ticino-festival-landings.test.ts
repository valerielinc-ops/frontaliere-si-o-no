// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildEventSitemaps,
  renderHubPage,
  renderTicinoFestivalPage,
  ticinoFestivalPath,
} from '../build-plugins/eventsSeoPagesPlugin';
import { TICINO_FESTIVAL_LANDINGS } from '../build-plugins/ticinoFestivalLandingsData';
import { parsePath } from '../services/router';
import { sitemapLocs } from '../scripts/lib/event-demand-retained.mjs';

const ORIGIN = 'https://frontaliereticino.ch';
const LOCALES = ['it', 'de', 'fr', 'en'] as const;
const expectedItalianSlugs = [
  'fiera-san-martino', 'sagra-dell-uva', 'castagnate', 'mercatini-natale', 'locarno-film-festival',
];

describe('permanent Ticino festival guides', () => {
  it('publishes all five guides with indexable, localised content and stable routes', () => {
    expect(TICINO_FESTIVAL_LANDINGS.map((festival) => festival.copy.it.slug)).toEqual(expectedItalianSlugs);
    const allPaths = new Set<string>();
    for (const festival of TICINO_FESTIVAL_LANDINGS) {
      for (const locale of LOCALES) {
        const { urlPath, html, wordCount } = renderTicinoFestivalPage(locale, festival, '/unused-dist');
        expect(allPaths.has(urlPath)).toBe(false);
        allPaths.add(urlPath);
        expect(urlPath).not.toMatch(/\d{4}/);
        expect(urlPath.endsWith('/')).toBe(true);
        expect(parsePath(urlPath)).toMatchObject({ locale, route: { activeTab: 'vita', staticOverlay: true } });
        expect(wordCount).toBeGreaterThanOrEqual(50);
        expect(html).toMatch(/<meta name="?robots"? content="index, follow(?:,|")/);
        expect(html).toMatch(/<link rel="?canonical"?[^>]*>/);
        expect(html.match(/<link rel="?canonical"?[^>]*>/)?.[0]).toContain(ORIGIN + urlPath);
        expect(html).toContain(festival.source);
        expect(html).toContain('"@type":"BreadcrumbList"');
        expect(html).toContain(`"position":4,"name":${JSON.stringify(festival.copy[locale].title)},"item":"${ORIGIN}${urlPath}"`);
        for (const alternate of LOCALES) {
          expect(html).toMatch(new RegExp(`hreflang="?${alternate}"? href="${ORIGIN}${ticinoFestivalPath(alternate, festival)}"`));
        }
      }
    }
    expect(allPaths.size).toBe(20);
  });

  it('states uncertainty for unpublished dates and attributes confirmed dates', () => {
    for (const festival of TICINO_FESTIVAL_LANDINGS) {
      for (const locale of LOCALES) {
        const { html } = renderTicinoFestivalPage(locale, festival, '/unused-dist');
        const dateStatus = festival.confirmedDates?.[locale] ?? {
          it: 'Le date per il 2027 non sono ancora note.',
          de: 'Die Termine für 2027 stehen noch aus.',
          fr: 'Les dates de 2027 restent à annoncer.',
          en: 'The 2027 dates are still to be announced.',
        }[locale];
        expect(html).toContain(dateStatus);
        expect(html).not.toContain('"@type":"Event"');
      }
    }
    expect(TICINO_FESTIVAL_LANDINGS.flatMap((festival) => festival.confirmedDates?.it ?? [])).toEqual([
      'Ascona: Sagra d’autunno il 9 ottobre 2027 e Festa delle castagne il 16 ottobre 2027. Le date delle altre castagnate ticinesi non sono ancora note.',
      '80ª edizione: dal 4 al 14 agosto 2027.',
    ]);
  });

  it('links the guides from each Ticino hub and lists every locale in the event sitemap', () => {
    const xml = buildEventSitemaps([{ canton: 'TI', comuni: [], digests: [] }]).get('sitemap-eventi.xml')!;
    const published = new Set(sitemapLocs(xml));
    for (const locale of LOCALES) {
      const hub = renderHubPage({
        locale, canton: 'TI', events: [], byComune: new Map(), dateStamp: '2026-12-28',
        weekendDays: new Set(), distDir: '/unused-dist', ladders: [],
      });
      for (const festival of TICINO_FESTIVAL_LANDINGS) {
        const pathname = ticinoFestivalPath(locale, festival);
        expect(hub.html).toContain(`href="${pathname}"`);
        expect(published.has(ORIGIN + pathname)).toBe(true);
        expect(xml).toContain(`hreflang="${locale}" href="${ORIGIN}${pathname}"`);
      }
    }
  });
});
