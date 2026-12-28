/**
 * Tests for border-wait SEO pages (F8).
 *
 * Covers:
 *  - Slug tables + path builders for all 4 locales × (root + regional hubs + crossings)
 *  - Route enumeration (BORDER_WAIT_ROUTES = locales × (1 + regions + crossings), derived
 *    from the live registries — see borderWaitData.ts, expanded to the full
 *    160-crossing dataset by BORDER2 (Grigioni/Vallese–Italy plus BL/SO/BS/JU
 *    additions) across 20 regions)
 *  - Page generation: ≥50 words per page (MIN_INDEXABLE_WORDS), JSON-LD
 *    present & parseable, canonical self-referent, webcam section renders
 *    conditionally, related-links block present
 *  - isBorderWaitPath + parseBorderWaitPath router helpers
 *  - Degradation (no history → no archives, leaf pages still render)
 *  - Internal linking: leaf page has link to /prezzi-diesel/{zone}/oggi/
 *    (F8 ↔ F6 bidirectional link)
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BORDER_CROSSING_DISPLAY,
  BORDER_WAIT_CROSSINGS,
  BORDER_WAIT_LOCALES,
  BORDER_WAIT_REGIONS,
  BORDER_WAIT_ROUTES,
  BORDER_WAIT_SECTION,
  BORDER_WAIT_TODAY_SLUG,
  TOP_5_CROSSINGS,
  buildArchivePath,
  buildOggiPath,
  buildRegionalHubPath,
  buildRootHubPath,
  isBorderWaitArchivePath,
  isBorderWaitPath,
  parseBorderWaitPath,
} from '../build-plugins/borderWaitData';
import {
  generateBorderWaitArchives,
  generateBorderWaitPages,
  buildEmbedWidgetSnapshot,
  buildBorderWaitLeafDescription,
  buildBorderWaitLeafTitle,
  renderFastestCrossingCard,
  type BorderWaitCurrent,
  type BorderWaitHistoryDay,
} from '../build-plugins/borderWaitPagesPlugin';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { htmlHasIndexableRobots } from '../build-plugins/shared/incrementalHtmlReuse.mjs';

const BORDER_WAIT_WIDGET_SOURCE = readFileSync(
  new URL('../public/embed/border-wait-widget.html', import.meta.url),
  'utf8',
);

const MINIMAL_CURRENT: BorderWaitCurrent = {
  updatedAt: '2026-04-21T06:00:00.000Z',
  perCrossing: {
    'chiasso-brogeda': {
      waitTimeMinutes: 18,
      source: 'tomtom',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'red',
    },
    // HERE live-routing reading — must render the 'here' source badge, NOT the
    // 'static' historical-data fallback (regression: 'here' was missing from the
    // WaitSource union/switch and fell through to the missing-reading label).
    'chiasso-centro': {
      waitTimeMinutes: 8,
      source: 'here',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'yellow',
    },
    gaggiolo: {
      waitTimeMinutes: 22,
      source: 'tomtom',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'red',
    },
    'ponte-tresa': {
      waitTimeMinutes: 4,
      source: 'google-maps',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'green',
    },
    // Webcam-sourced reading (live image analysis) — must render the
    // 'webcam' source badge, NOT the 'static' historical-data fallback.
    'san-pietro': {
      waitTimeMinutes: 6,
      source: 'webcam',
      lastUpdate: '2026-04-21T06:00:00.000Z',
      waitQuality: 'live',
      crossingProvider: 'tomtom',
      status: 'green',
    },
  },
};

// ── Slug / path tests ─────────────────────────────────────────────

describe('borderWaitData — slug tables + path builders', () => {
  it('exports exactly 160 crossings, all unique (BORDER2 full dataset)', () => {
    expect(BORDER_WAIT_CROSSINGS).toHaveLength(160);
    expect(new Set(BORDER_WAIT_CROSSINGS).size).toBe(160);
  });

  it('TOP_5_CROSSINGS is a strict subset of 5 crossings', () => {
    expect(TOP_5_CROSSINGS).toHaveLength(5);
    for (const c of TOP_5_CROSSINGS) {
      expect(BORDER_WAIT_CROSSINGS).toContain(c);
    }
  });

  it('builds canonical paths with trailing slash in every locale', () => {
    for (const loc of BORDER_WAIT_LOCALES) {
      const p = buildOggiPath(loc, 'chiasso-brogeda');
      expect(p.endsWith('/')).toBe(true);
      expect(p.startsWith('/')).toBe(true);
      expect(p).toContain(BORDER_WAIT_SECTION[loc]);
      expect(p).toContain(BORDER_WAIT_TODAY_SLUG[loc]);
      expect(p).toContain('chiasso-brogeda');
    }
  });

  it('Italian URLs have no locale prefix, others have /{lang}/', () => {
    expect(buildOggiPath('it', 'chiasso-brogeda')).toMatch(/^\/traffico-dogane\//);
    expect(buildOggiPath('en', 'chiasso-brogeda')).toMatch(/^\/en\/border-wait\//);
    expect(buildOggiPath('de', 'chiasso-brogeda')).toMatch(/^\/de\/wartezeit-grenze\//);
    expect(buildOggiPath('fr', 'chiasso-brogeda')).toMatch(/^\/fr\/temps-attente-douane\//);
  });

  it('root + regional + crossing routes total 724 (4 locales × (1 + 20 regions + 160 crossings))', () => {
    const expected = BORDER_WAIT_LOCALES.length * (1 + BORDER_WAIT_REGIONS.length + BORDER_WAIT_CROSSINGS.length);
    expect(BORDER_WAIT_ROUTES).toHaveLength(expected);
    expect(expected).toBe(724);
    expect(new Set(BORDER_WAIT_ROUTES).size).toBe(expected);
  });

  it('archive path uses YYYY-MM slug', () => {
    expect(buildArchivePath('it', 'chiasso-brogeda', '2026-04')).toBe(
      '/traffico-dogane/chiasso-brogeda/2026-04/',
    );
    expect(buildArchivePath('en', 'chiasso-brogeda', '2026-04')).toBe(
      '/en/border-wait/chiasso-brogeda/2026-04/',
    );
  });

  it('regional hub and root path have no trailing crossing segment', () => {
    expect(buildRootHubPath('it')).toBe('/traffico-dogane/');
    expect(buildRegionalHubPath('it', 'ticino-como')).toBe('/traffico-dogane/ticino-como/');
  });
});

describe('borderWaitData — router helpers', () => {
  it('isBorderWaitPath matches canonical routes (with or without trailing slash)', () => {
    expect(isBorderWaitPath('/traffico-dogane/chiasso-brogeda/oggi/')).toBe(true);
    expect(isBorderWaitPath('/traffico-dogane/chiasso-brogeda/oggi')).toBe(true);
    expect(isBorderWaitPath('/en/border-wait/gaggiolo/today/')).toBe(true);
    expect(isBorderWaitPath('/fr/temps-attente-douane/')).toBe(true);
  });

  it('isBorderWaitPath matches monthly archives by shape', () => {
    expect(isBorderWaitPath('/traffico-dogane/chiasso-brogeda/2026-03/')).toBe(true);
    expect(isBorderWaitPath('/en/border-wait/gaggiolo/2026-02/')).toBe(true);
    expect(isBorderWaitArchivePath('/traffico-dogane/chiasso-brogeda/2026-03/')).toBe(true);
  });

  it('isBorderWaitPath rejects unrelated paths', () => {
    expect(isBorderWaitPath('/prezzi-diesel/chiasso/oggi/')).toBe(false);
    expect(isBorderWaitPath('/traffico-dogane/nonexistent-crossing/oggi/')).toBe(false);
    expect(isBorderWaitPath('/traffico-dogane/chiasso-brogeda/notamonth/')).toBe(false);
  });

  it('parseBorderWaitPath extracts locale, crossing, region, archive', () => {
    expect(parseBorderWaitPath('/traffico-dogane/')).toEqual({ locale: 'it', isRoot: true });
    expect(parseBorderWaitPath('/traffico-dogane/ticino-como/')).toEqual({
      locale: 'it',
      region: 'ticino-como',
      isRegional: true,
    });
    expect(parseBorderWaitPath('/en/border-wait/chiasso-brogeda/today/')).toEqual({
      locale: 'en',
      crossing: 'chiasso-brogeda',
      isToday: true,
    });
    expect(parseBorderWaitPath('/de/wartezeit-grenze/gaggiolo/2026-03/')).toEqual({
      locale: 'de',
      crossing: 'gaggiolo',
      monthKey: '2026-03',
      isArchive: true,
    });
    expect(parseBorderWaitPath('/anything-else/')).toBeNull();
  });
});

// ── Page-generator tests ──────────────────────────────────────────

describe('borderWaitPagesPlugin — page generation', () => {
  it('keeps a valid zero-minute crossing in a mixed fastest-crossing hero', () => {
    const html = renderFastestCrossingCard([
      { slug: 'zero-crossing', labelIt: 'Zero crossing', waitTimeMinutes: 0 },
      { slug: 'slow-crossing', labelIt: 'Slow crossing', waitTimeMinutes: 5 },
    ], 'it');

    expect(html).toContain('Zero crossing');
    expect(html).toContain('0 min');
  });

  it('keeps an unavailable reading distinct from green in the embed snapshot', () => {
    const snapshot = buildEmbedWidgetSnapshot({ updatedAt: null, perCrossing: {} });

    expect(snapshot.crossings).toHaveLength(TOP_5_CROSSINGS.length);
    expect(snapshot.crossings.every((crossing) => (
      crossing.waitMinutes === null && crossing.status === null
    ))).toBe(true);
  });

  it('keeps an unavailable widget reading out of the green status branch', () => {
    expect(BORDER_WAIT_WIDGET_SOURCE).toContain(
      "var status = isCurrent && STATUS_LABEL[c.status] ? c.status : 'unknown';",
    );
    expect(BORDER_WAIT_WIDGET_SOURCE).toContain("unknown: 'non disponibile'");
  });

  const today = new Date('2026-04-21T06:00:00.000Z');
  const pages = generateBorderWaitPages({ current: MINIMAL_CURRENT, history: [], today });

  it('describes a crossing page the same way whatever the reading of the build, in every language', () => {
    const descriptionOf = (html: string) => /<meta name="?description"? content="([^"]*)"/.exec(html)?.[1] ?? '';
    // A day later the same readings are out of date, and Anières has none: most crossings, when the monthly quota runs out.
    const unmeasured = { ...MINIMAL_CURRENT, perCrossing: { ...MINIMAL_CURRENT.perCrossing, anieres: { waitTimeMinutes: null, waitQuality: 'unavailable', lastUpdate: MINIMAL_CURRENT.updatedAt } } } as BorderWaitCurrent;
    const later = generateBorderWaitPages({ current: unmeasured, history: [], today: new Date(today.getTime() + 86_400_000) });
    for (const locale of BORDER_WAIT_LOCALES) {
      const seen = new Set<string>();
      for (const crossing of BORDER_WAIT_CROSSINGS) {
        const route = buildOggiPath(locale, crossing);
        const description = descriptionOf(pages[route]);
        expect(description).toBe(descriptionOf(later[route]));
        expect(description).not.toMatch(/\d{1,2}:\d{2}|20\d{2}|scaduto|outdated|veraltet|périmée|…/i);
        seen.add(description);
      }
      expect(seen.size).toBe(BORDER_WAIT_CROSSINGS.length);
    }
    // The lede is never updated in the browser: no date, whatever the reading. The card keeps it.
    const route = buildOggiPath('it', 'gaggiolo');
    const lede = (html: string) => /<h1[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
    expect(lede(pages[route])).toContain('Tempi di attesa alla dogana Gaggiolo');
    expect(lede(pages[route]).split('</h1>')[1]).not.toMatch(/\d{1,2}:\d{2}|20\d{2}/);
    expect(lede(later[route])).toBe(lede(pages[route]));
    expect(later[route]).toContain('Dato scaduto');
    expect(pages[route]).toContain('non i controlli doganali');
    // No minutes promised where there are none, and no filler sentence added.
    expect(descriptionOf(later[buildOggiPath('it', 'anieres')])).toBe(
      'Tempi di attesa alla dogana Anières: ultima misura con l’ora, se disponibile, valichi vicini a confronto e domande frequenti.',
    );
  }, 60_000);

  it('names in the description only the sections the page has, within the length of a search result', () => {
    const name = BORDER_CROSSING_DISPLAY['chiasso-brogeda'];
    expect(buildBorderWaitLeafDescription('it', name, { webcam: true, hourly: true, nearby: true }))
      .toBe('Tempi di attesa alla dogana Chiasso Brogeda: ultima misura con l’ora, se disponibile, webcam, orari più scorrevoli e valichi vicini a confronto.');
    expect(buildBorderWaitLeafDescription('it', name, { webcam: false, hourly: false, nearby: true })).not.toMatch(/webcam|orari/);
    for (const locale of BORDER_WAIT_LOCALES) {
      for (const crossing of BORDER_WAIT_CROSSINGS) {
        const text = buildBorderWaitLeafDescription(locale, BORDER_CROSSING_DISPLAY[crossing], { webcam: true, hourly: true, nearby: true });
        expect(text.length).toBeLessThanOrEqual(150);
        expect(text).toMatch(/\.$/);
        // About 120 characters: below that a generic sentence is added.
        expect(buildBorderWaitLeafDescription(locale, BORDER_CROSSING_DISPLAY[crossing], { webcam: false, hourly: false, nearby: true }).length, `${locale} ${crossing}`).toBeGreaterThanOrEqual(115);
      }
    }
  });

  it('describes Swiss checkpoints without foreign locality or unsupported tourism/coverage claims', () => {
    let places = 0;
    for (const html of Object.values(pages)) {
      const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
      for (const schema of schemas) {
        if (schema['@type'] !== 'Place') continue;
        places++;
        expect(schema.address.addressCountry).toBe('CH');
        if (schema.address.addressLocality) {
          expect(schema.address.addressLocality).not.toMatch(
            /Leymen|Neuwiller|Hégenheim|Biederthal|Kiffis|Saint-Louis|Bourgfelden|Huningue|Courtavon|Taufers/i,
          );
        }
        expect(schema.amenityFeature.some((item: { name: string }) => item.name.includes('BAZG'))).toBe(false);
      }
      expect(html).not.toContain('"TouristAttraction"');
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]*>/g, ' ');
      expect(text).not.toMatch(/Firestore|hydration|Hydration|\bREST\b|traffic-scheduler\.yml/);
    }
    expect(places).toBeGreaterThan(0);
  });

  it('generates a page for every canonical route', () => {
    for (const route of BORDER_WAIT_ROUTES) {
      expect(pages[route]).toBeDefined();
      expect(pages[route].length).toBeGreaterThan(500);
    }
  });

  it('keeps each real road/checkpoint discriminator in leaf titles', () => {
    for (const locale of BORDER_WAIT_LOCALES) {
      const allTitles = BORDER_WAIT_CROSSINGS.map((crossing) => (
        buildBorderWaitLeafTitle(locale, BORDER_CROSSING_DISPLAY[crossing])
      ));
      expect(new Set(allTitles).size, `duplicate leaf title(s) for ${locale}`).toBe(
        BORDER_WAIT_CROSSINGS.length,
      );
      for (const title of allTitles) {
        expect([...title].length, `${locale}: ${title}`).toBeLessThanOrEqual(66);
      }
    }

    const roadCrossings = [
      'basel-weil-am-rhein-autostrada-a2-a5',
      'basel-weil-am-rhein-freiburgerstrasse',
      'basel-weil-am-rhein-hiltalingerstrasse',
    ] as const;

    for (const locale of BORDER_WAIT_LOCALES) {
      const titles = roadCrossings.map((crossing) => (
        buildBorderWaitLeafTitle(locale, BORDER_CROSSING_DISPLAY[crossing])
      ));
      expect(new Set(titles).size).toBe(roadCrossings.length);
      for (const title of titles) {
        expect([...title].length).toBeLessThanOrEqual(66);
      }
      expect(titles.join('\n')).toContain('A2/A5');
      expect(titles.join('\n')).toContain('Freiburgerstrasse');
      expect(titles.join('\n')).toContain('Hiltalingerstrasse');
    }

    const oversizedRouteTitle = buildBorderWaitLeafTitle(
      'it',
      `Road, ${'R'.repeat(70)}`,
    );
    expect([...oversizedRouteTitle].length).toBeLessThanOrEqual(66);

    const alphaCorridorTitle = buildBorderWaitLeafTitle(
      'en',
      `Corridor Alpha ${'A'.repeat(70)}, A2`,
    );
    const betaCorridorTitle = buildBorderWaitLeafTitle(
      'en',
      `Corridor Beta ${'A'.repeat(70)}, A2`,
    );
    expect(alphaCorridorTitle).not.toBe(betaCorridorTitle);
  });

  it('uses the Chiasso webcam title only for a leaf that has a webcam', () => {
    const expected: Record<(typeof BORDER_WAIT_LOCALES)[number], string> = {
      it: 'Traffico dogana Chiasso Brogeda: webcam e attesa',
      en: 'Chiasso border traffic: webcam and wait time',
      de: 'Stau Chiasso Grenze: Webcam und Wartezeit',
      fr: 'Trafic douane Chiasso : webcam et attente',
    };
    const crossingDisplay = BORDER_CROSSING_DISPLAY['chiasso-brogeda'];

    for (const locale of BORDER_WAIT_LOCALES) {
      const title = buildBorderWaitLeafTitle(locale, crossingDisplay, true);
      expect(title).toBe(expected[locale]);
      expect([...title].length).toBeLessThanOrEqual(66);
      expect(buildBorderWaitLeafTitle(locale, crossingDisplay)).not.toBe(expected[locale]);

      const renderedChiassoTitle = pages[buildOggiPath(locale, 'chiasso-brogeda')]
        .match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(renderedChiassoTitle).toContain(expected[locale]);

      const renderedNoWebcamTitle = pages[buildOggiPath(locale, 'crociale-dei-mulini')]
        .match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(renderedNoWebcamTitle.toLowerCase()).not.toContain('webcam');
    }
  });

  it('emits a hidden, zero-flow FEDRO panel slot after the reading only on Chiasso Brogeda leaves', () => {
    const expectedHeading: Record<(typeof BORDER_WAIT_LOCALES)[number], string> = {
      it: 'Avvisi stradali ufficiali',
      en: 'Official road notices',
      de: 'Offizielle Verkehrsmeldungen',
      fr: 'Avis routiers officiels',
    };

    for (const locale of BORDER_WAIT_LOCALES) {
      const html = pages[buildOggiPath(locale, 'chiasso-brogeda')];
      const currentIndex = html.indexOf('data-bw-crossing="chiasso-brogeda"');
      const panelIndex = html.indexOf('data-chiasso-road-events-panel');
      const followingContentIndex = html.indexOf('<p class="mt-2 mb-4 text-sm text-body">', panelIndex);
      expect(panelIndex).toBeGreaterThan(currentIndex);
      expect(followingContentIndex).toBeGreaterThan(panelIndex);
      expect(html).toMatch(/<section[^>]*data-chiasso-road-events-panel[^>]*\shidden(?:\s|>)/);
      expect(html).toContain(expectedHeading[locale]);
      expect(html).toContain('data-chiasso-road-events-content');
      expect(html).not.toContain('Data source: Federal Roads Office');
    }

    expect(pages[buildOggiPath('it', 'chiasso-centro')]).not.toContain('data-chiasso-road-events-panel');
  });

  it('emits one final title per localized crossing leaf', () => {
    for (const locale of BORDER_WAIT_LOCALES) {
      const titles = BORDER_WAIT_CROSSINGS.map((crossing) => {
        const html = pages[buildOggiPath(locale, crossing)];
        const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
        expect(title, `${locale}/${crossing}`).not.toBe('');
        return title;
      });
      expect(new Set(titles).size, `duplicate rendered title(s) for ${locale}`).toBe(
        BORDER_WAIT_CROSSINGS.length,
      );
    }
  });

  it('every generated page clears the 50-word indexable gate', () => {
    for (const [route, html] of Object.entries(pages)) {
      const words = countHtmlBodyWords(html);
      expect(
        words,
        `route ${route} has only ${words} body words (< ${MIN_INDEXABLE_WORDS})`,
      ).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    }
  });

  it('leaf pages have a self-referencing canonical and 4 hreflang alternates', () => {
    const path = buildOggiPath('it', 'chiasso-brogeda');
    const html = pages[path];
    expect(html).toMatch(new RegExp(`<link\\s+rel=["']?canonical["']?\\s+href=["']?https://frontaliereticino\\.ch${path}["']?>`));
    for (const loc of BORDER_WAIT_LOCALES) {
      expect(html).toMatch(new RegExp(`\\bhreflang=["']?${loc}["']?`));
    }
  });

  it('leaf pages emit valid JSON-LD (WebPage + FAQPage + BreadcrumbList + Place)', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    const ldBlocks = Array.from(html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g));
    expect(ldBlocks.length).toBeGreaterThanOrEqual(3);
    const types: string[] = [];
    for (const m of ldBlocks) {
      const obj = JSON.parse(m[1]);
      types.push(obj['@type']);
    }
    expect(types).toContain('WebPage');
    expect(types).toContain('FAQPage');
    expect(types).toContain('BreadcrumbList');
  });

  it('Brogeda leaf page defers the crawler-blocked frame while keeping the live embed and official link', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('<figure');
    expect(html).toMatch(/\bloading=["']?lazy["']?/);
    expect(html).toMatch(/\brel=["']?noopener["']?/);
    expect(html).not.toMatch(/\bsrc=["']?https:\/\/www4\.ti\.ch\/fileadmin\/DT\/temi\/webcams\/wct_immagini\/(?:03\.3S|04\.4N)\.gif/);
    expect(html).toMatch(/data-webcam-base-url=["']?https:\/\/www4\.ti\.ch\/fileadmin\/DT\/temi\/webcams\/wct_immagini\/03\.3S\.gif/);
    expect(html).toContain('data-webcam-refresh=');
    expect(html).toMatch(/\bwidth=["']?640["']?/);
    expect(html).toMatch(/\bheight=["']?360["']?/);
    expect(html).toContain('setInterval');
    expect(html).toContain('https://www.ti.ch/webcam');
  });

  it('link-only webcam is rendered as an external link without an image or refresh script', () => {
    const html = pages[buildOggiPath('it', 'basel-saint-louis-a35')];
    expect(html).toContain('Apri la webcam ufficiale esterna');
    expect(html).toContain('inforoute.alsace.eu');
    expect(html).not.toContain('data-webcam-refresh=');
    expect(html).not.toContain('Live webcam — Basel');
  });

  it('link-only webcam is discoverable from the root and regional hubs', () => {
    const root = pages[buildRootHubPath('it')];
    const regional = pages[buildRegionalHubPath('it', 'basilea-francia')];
    for (const html of [root, regional]) {
      expect(html).toContain('Apri la webcam ufficiale esterna: A35 – Saint-Louis');
      expect(html).toContain('https://inforoute.alsace.eu/');
      expect(html).not.toContain('data-webcam-refresh=');
    }
  });

  it('a crossing WITHOUT configured webcams renders graceful fallback notice (no <figure>)', () => {
    // 'crociale-dei-mulini' has no webcam entry in data/borderCrossings.ts
    const html = pages[buildOggiPath('it', 'crociale-dei-mulini')];
    // No <figure> and no refresh JS, but a visible notice is shown
    expect(html).not.toContain('data-webcam-refresh');
    expect(html).not.toContain('<figure');
    expect(html).toContain('Webcam non disponibile per questo valico');
  });

  it('leaf page shows the source-badge label according to the snapshot source', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('TomTom');
  });

  it('a webcam-sourced reading renders the webcam source badge, not the static fallback', () => {
    const html = pages[buildOggiPath('it', 'san-pietro')];
    // The webcam-derived wait is live, so the snapshot badge must read the
    // webcam estimate label and NOT degrade to the missing-reading copy.
    expect(html).toContain('Stima da webcam (analisi immagine live)');
    expect(html).not.toContain('Nessuna misura disponibile');
  });

  it('a HERE live-routing reading renders the HERE badge, not the static fallback', () => {
    const html = pages[buildOggiPath('it', 'chiasso-centro')];
    expect(html).toContain('Stima percorso live (HERE)');
    expect(html).not.toContain('Nessuna misura disponibile');
  });

  it('the webcam source label is translated in every locale', () => {
    expect(pages[buildOggiPath('en', 'san-pietro')]).toContain('Webcam estimate (live image analysis)');
    expect(pages[buildOggiPath('de', 'san-pietro')]).toContain('Webcam-Schätzung (Live-Bildanalyse)');
    expect(pages[buildOggiPath('fr', 'san-pietro')]).toContain("Estimation par webcam (analyse d'image en direct)");
  });

  it('Brogeda leaf page contains bidirectional link to /prezzi-diesel/chiasso/oggi/', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('/prezzi-diesel/chiasso/oggi/');
  });

  it('English leaf page links to the English fuel-daily sibling', () => {
    const html = pages[buildOggiPath('en', 'chiasso-brogeda')];
    expect(html).toContain('/en/diesel-price-switzerland/chiasso/today/');
  });

  it('hub page lists every crossing in the region', () => {
    const comoHub = pages[buildRegionalHubPath('it', 'ticino-como')];
    expect(comoHub).toContain('Chiasso Brogeda');
    expect(comoHub).toContain('Chiasso Centro');
    // Check the table (before the related-links block) does NOT list Varese crossings
    const endOfTable = comoHub.indexOf('seoRelatedLinks');
    expect(endOfTable).toBeGreaterThan(0);
    const mainBody = comoHub.slice(0, endOfTable);
    // Only Como crossings appear in the table
    expect(mainBody).not.toContain('/traffico-dogane/gaggiolo/oggi/');
    expect(mainBody).not.toContain('/traffico-dogane/san-pietro/oggi/');
    expect(mainBody).not.toContain('/traffico-dogane/ponte-tresa/oggi/');
  });

  it('root hub page lists every registered crossing', () => {
    const root = pages[buildRootHubPath('it')];
    for (const c of BORDER_WAIT_CROSSINGS) {
      expect(root).toContain(buildOggiPath('it', c));
    }
  });

  it('renders each localized root hub with the crossing-list markup', () => {
    for (const locale of BORDER_WAIT_LOCALES) {
      expect(pages[buildRootHubPath(locale)]).toMatch(/<ul\s+class=["']?bw-crossings(?:["'\s>])/);
    }
  });

  it('a crossing without live data says that there is no recent reading', () => {
    // 'crociale-dei-mulini' is not in MINIMAL_CURRENT.perCrossing
    const html = pages[buildOggiPath('it', 'crociale-dei-mulini')];
    expect(html).toContain('Per questo valico non c’è una misura recente');
    expect(html).toContain('Tempi di attesa non disponibili');
  });

  // The status blocks ship every variant as an inert <template> for the live
  // hydration, so "the page contains X" no longer says what is SHOWN: read the
  // build-time variant rendered inside `[data-bw-swap-out]`.
  const swapOut = (html: string, kind: 'hub' | 'advice'): string => {
    const host = html.search(new RegExp(`data-bw-swap=["']?${kind}["' >]`));
    expect(host, `data-bw-swap=${kind} host`).toBeGreaterThan(-1);
    const start = html.indexOf('data-bw-swap-out', host);
    return html.slice(start, html.indexOf('<template', start));
  };

  it('says how many crossings were measured when partial coverage reads all zero', () => {
    // Only chiasso-brogeda has a reading (0 min). «Non abbiamo una lettura» was
    // false here — there IS a reading — and «fluido su tutti i valichi» would be
    // a claim about unmeasured crossings: the banner scopes «fluido» to the
    // measured ones and says the rest are missing.
    const partialCurrent: BorderWaitCurrent = {
      updatedAt: '2026-04-21T06:00:00.000Z',
      perCrossing: {
        'chiasso-brogeda': {
          waitTimeMinutes: 0,
          source: 'tomtom',
          lastUpdate: '2026-04-21T06:00:00.000Z',
          waitQuality: 'live',
          crossingProvider: 'tomtom',
          status: 'green',
        },
      },
    };
    const partialPages = generateBorderWaitPages({ current: partialCurrent, history: [], today });

    for (const hub of [buildRootHubPath('it'), buildRegionalHubPath('it', 'ticino-como')]) {
      const shown = swapOut(partialPages[hub], 'hub');
      expect(shown).toContain('Traffico fluido sui valichi misurati');
      expect(shown).toMatch(/data-bw-slot=["']?measured["']?>1</);
      expect(shown).not.toContain('Tempi di attesa non disponibili');
      expect(shown).not.toContain('Traffico fluido su tutti i valichi');
    }
    expect(swapOut(partialPages[buildOggiPath('it', 'crociale-dei-mulini')], 'advice')).toContain(
      'Tempi di attesa non disponibili',
    );

    // The leaf current card stays on the unknown tone without a reading.
    const leaf = partialPages[buildOggiPath('it', 'crociale-dei-mulini')];
    const currentStatusMarker = 'aria-labelledby=currentStatus';
    const currentCard = leaf.slice(
      leaf.indexOf(currentStatusMarker),
      leaf.indexOf('</section>', leaf.indexOf(currentStatusMarker)),
    );
    expect(currentCard).toContain('background:var(--color-surface-alt)');
    expect(currentCard).not.toContain('background:var(--color-success-subtle)');
  }, 30_000);

  it('keeps the unavailable banner for a hub with no reading at all', () => {
    // MINIMAL_CURRENT only has Ticino readings: the Geneva corridor has none.
    const shown = swapOut(pages[buildRegionalHubPath('it', 'geneve-francia')], 'hub');
    expect(shown).toContain('Tempi di attesa non disponibili');
    expect(shown).not.toContain('Traffico fluido');
  });

  it('ships every live variant as an inert template that the word gate ignores', () => {
    const root = pages[buildRootHubPath('it')];
    for (const state of ['fastest', 'fluid', 'fluid-measured', 'unavailable']) {
      expect(root).toMatch(new RegExp(`<template data-bw-state=["']?${state}["' >]`));
    }
    const leaf = pages[buildOggiPath('it', 'chiasso-brogeda')];
    for (const state of ['ok', 'warn', 'bad', 'unavailable']) {
      expect(leaf).toMatch(new RegExp(`<template data-bw-state=["']?${state}["' >]`));
    }
    expect(countHtmlBodyWords(root)).toBe(countHtmlBodyWords(root.replace(/<template[\s\S]*?<\/template>/g, '')));
    expect(countHtmlBodyWords('<p>uno due</p><template><p>tre quattro cinque</p></template>')).toBe(2);
  });

  it('leaf pages without history show the "storico in accumulo" notice', () => {
    const html = pages[buildOggiPath('it', 'chiasso-brogeda')];
    expect(html).toContain('Storico in accumulo');
  });

  it('keeps the Italian Gaggiolo leaf concise and keyword-aligned', () => {
    const html = pages[buildOggiPath('it', 'gaggiolo')];
    const paragraphCount = (html.match(/<p(?:\s|>)/g) || []).length;

    expect(html).toContain(
      '>Tempi di attesa dogana Gaggiolo (Cantello-Stabio): ultimo valore rilevato</h1>',
    );
    expect(html).not.toMatch(/live oggi|coda live/);
    expect(html).toContain('webcam');
    expect(html).toContain('frontalieri');
    expect(html).not.toContain('Nuovo Accordo Fiscale Italia–Svizzera');
    expect((html.match(/<h2(?:\s|>)/g) || []).length).toBeLessThanOrEqual(7);
    expect((html.match(/<h3(?:\s|>)/g) || []).length).toBeLessThanOrEqual(3);
    expect(paragraphCount).toBeLessThanOrEqual(30);
  });

  it('every locale has a root hub, every regional hub, and every crossing leaf', () => {
    for (const loc of BORDER_WAIT_LOCALES) {
      expect(pages[buildRootHubPath(loc)]).toBeDefined();
      for (const r of BORDER_WAIT_REGIONS) {
        expect(pages[buildRegionalHubPath(loc, r)]).toBeDefined();
      }
      for (const c of BORDER_WAIT_CROSSINGS) {
        expect(pages[buildOggiPath(loc, c)]).toBeDefined();
      }
    }
  });
});

// ── Archive tests ─────────────────────────────────────────────────

describe('borderWaitPagesPlugin — archives', () => {
  it('does not emit archives when history is empty', () => {
    const archives = generateBorderWaitArchives({ history: [], today: new Date('2026-05-02') });
    expect(Object.keys(archives)).toHaveLength(0);
  });

  it('emits archives only for past months (not current or future)', () => {
    const history: BorderWaitHistoryDay[] = [
      // March has data, should be archived when current month is April
      {
        date: '2026-03-15',
        perCrossing: {
          'chiasso-brogeda': Array.from({ length: 24 }, (_, h) => ({
            min: 0,
            avg: h === 7 ? 25 : 5,
            max: 40,
            samples: 3,
          })),
        },
      },
      // April has data → current month → must NOT produce archive yet
      {
        date: '2026-04-10',
        perCrossing: {
          'chiasso-brogeda': Array.from({ length: 24 }, (_, h) => ({
            min: 0,
            avg: h === 7 ? 30 : 4,
            max: 40,
            samples: 3,
          })),
        },
      },
    ];
    const today = new Date('2026-04-21T06:00:00.000Z');
    const archives = generateBorderWaitArchives({ history, today });
    // March → 4 locales × 5 top crossings = 20 pages
    expect(Object.keys(archives).length).toBe(4 * TOP_5_CROSSINGS.length);
    expect(archives['/traffico-dogane/chiasso-brogeda/2026-03/']).toBeDefined();
    expect(archives['/traffico-dogane/chiasso-brogeda/2026-04/']).toBeUndefined();
  });

  it('links each indexable archive sitemap URL from its matching crossing leaf', () => {
    const today = new Date('2026-04-21T06:00:00.000Z');
    const indexableArchiveHtml = `<html><head><meta name="robots" content="index,follow"></head><body>${'archive '.repeat(80)}</body></html>`;
    const archives = Object.fromEntries(
      BORDER_WAIT_LOCALES.flatMap((locale) => TOP_5_CROSSINGS.map((crossing) => [
        buildArchivePath(locale, crossing, '2026-03'),
        indexableArchiveHtml,
      ])),
    );
    const noindexPath = buildArchivePath('it', 'chiasso-brogeda', '2026-02');
    const archivePages = {
      ...archives,
      [noindexPath]: `<html><head><meta name="robots" content="noindex,follow"></head><body>${'archive '.repeat(80)}</body></html>`,
    };
    const pages = generateBorderWaitPages({
      current: MINIMAL_CURRENT,
      history: [],
      archivePages,
      today,
    });

    let linkedSitemapArchives = 0;
    for (const locale of BORDER_WAIT_LOCALES) {
      for (const crossing of TOP_5_CROSSINGS) {
        const archivePath = buildArchivePath(locale, crossing, '2026-03');
        const archiveHtml = archivePages[archivePath];
        if (!archiveHtml || countHtmlBodyWords(archiveHtml) < MIN_INDEXABLE_WORDS || !htmlHasIndexableRobots(archiveHtml)) {
          continue;
        }
        expect(pages[buildOggiPath(locale, crossing)]).toContain(`href="${archivePath}"`);
        linkedSitemapArchives++;
      }
    }
    expect(linkedSitemapArchives).toBeGreaterThan(0);
    expect(pages[buildOggiPath('it', 'chiasso-brogeda')]).not.toContain(noindexPath);
  });
});
