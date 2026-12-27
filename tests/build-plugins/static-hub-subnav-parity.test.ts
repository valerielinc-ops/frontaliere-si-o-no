/**
 * The app draws a second bar (SubTabNav or the article section bar) above the
 * body of a static page. A page served without it, or with another one, moves
 * under the reader when the app mounts (CLS 0.09 on /cambio-franco-euro/). The
 * served bar must be the one the route of that page gets.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CRITICAL_CSS } from '@/build-plugins/shared/criticalCss';
import { renderHubChromeSplit, type HubKey, type HubLocale } from '@/build-plugins/shared/hubChrome';
import { lookupStaticOverlayHubChrome } from '@/build-plugins/staticPagesPlugin';
import { TOPIC_CLUSTERS } from '@/packages/articles/engine/topicTaxonomy';
import { buildTopicHubPath, buildTopicIndexPath, TOPIC_HUB_LOCALES, TOPIC_HUB_SECTIONS } from '@/build-plugins/topicClusterHubsData';
import { buildPath, parsePath, type AppRoute } from '@/services/router';

const ROOT = resolve(__dirname, '..', '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf-8');
const LOCALES: readonly HubLocale[] = ['it', 'en', 'de', 'fr'];

const SUB_TAB_FIELD = {
  calculator: ['calcolatoreSubTab', 'calculator'],
  confronti: ['confrontiSubTab', 'exchange'],
  fisco: ['fiscoSubTab', 'tax-return'],
  guida: ['guidaSubTab', 'first-day'],
  vita: ['vitaSubTab', 'living-ch'],
  stats: ['statsSubTab', 'overview'],
} as const;

/** `hub/active-tab` of the bar the app draws on this URL. */
function appBar(path: string): string {
  const { route, notFoundPath } = parsePath(path);
  expect(notFoundPath, path).toBeUndefined();
  expect(route.staticOverlay, path).toBe(true);
  if (route.activeTab === 'blog') return 'blog/frontaliere';
  const [field, fallback] = SUB_TAB_FIELD[route.activeTab as keyof typeof SUB_TAB_FIELD];
  return `${route.activeTab}/${route[field] ?? fallback}`;
}

/** The label of a key in the locale files, `{canton}` filled as the app fills it for Ticino. */
function translations(locale: HubLocale, key: string): string[] {
  const dir = resolve(ROOT, 'services/locales');
  const pattern = new RegExp(`['"]${key.replace(/\./g, '\\.')}['"]\\s*:\\s*(?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)")`, 'g');
  return readdirSync(dir)
    .filter((file) => file === `${locale}.ts` || file.startsWith(`${locale}-`))
    .flatMap((file) => [...readFileSync(resolve(dir, file), 'utf-8').matchAll(pattern)])
    .map((match) => (match[1] ?? match[2]).replace(/\\(.)/g, '$1').replace('{canton}', 'Ticino'));
}

const withoutSlash = (path: string): string => path.replace(/\/$/, '');
const unescapeHtml = (text: string): string => text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

describe('served hub bar = bar of the app', () => {
  const app = read('App.tsx');

  it.each(Object.keys(SUB_TAB_FIELD) as (keyof typeof SUB_TAB_FIELD)[])('%s: same tabs, labels and links', (hub) => {
    const block = app.split('<SubTabNav').find((chunk) => chunk.includes(`hubKey="${hub}"`)) ?? '';
    const items = [...block.slice(0, block.indexOf('satisfies')).matchAll(/key: '([^']+)' as const, icon: \w+, label: t\('([^']+)'/g)];
    expect(items).toHaveLength(8);

    for (const locale of LOCALES) {
      const { subnavHtml } = renderHubChromeSplit({ hubKey: hub, activeSubTab: '', locale, innerHtml: '' });
      const served = [...subnavHtml.matchAll(/<a href="([^"]+)"[^>]*data-subtab-key="([^"]+)">[\s\S]*?<span[^>]*>([^<]*)<\/span>/g)];
      expect(served.map((m) => m[2]), `${hub} ${locale}`).toEqual(items.map((m) => m[1]));
      served.forEach(([, href, key, label], index) => {
        expect(translations(locale, items[index][2]), `${hub} ${locale} ${key}`).toContain(unescapeHtml(label));
        // Two served links name the tab's own page where the app links the root: another URL, same bar.
        if (key === 'calculator' || key === 'first-day') return;
        const route = { activeTab: hub, [SUB_TAB_FIELD[hub][0]]: key } as AppRoute;
        expect(withoutSlash(href), `${hub} ${locale} ${key}`).toBe(withoutSlash(buildPath(route, locale)));
      });
    }
  });

  it('article pages: the two section links of ArticleSectionNav', () => {
    for (const locale of LOCALES) {
      const { subnavHtml } = renderHubChromeSplit({ hubKey: 'blog', activeSubTab: 'frontaliere', locale, innerHtml: '' });
      const served = [...subnavHtml.matchAll(/<a href="([^"]+)"[^>]*data-article-section="([^"]+)"[^>]*><span[^>]*>([^<]*)<\/span>/g)];
      expect(served.map((m) => m[2])).toEqual(['frontaliere', 'svizzera']);
      expect(withoutSlash(served[0][1])).toBe(withoutSlash(buildPath({ activeTab: 'blog' }, locale)));
      expect(withoutSlash(served[1][1])).toBe(withoutSlash(buildPath({ activeTab: 'blog', blogSection: 'svizzera' }, locale)));
      expect(translations(locale, 'blog.section.frontalieri')).toContain(served[0][3]);
      expect(translations(locale, 'blog.section.svizzera')).toContain(served[1][3]);
    }
  });

  /** Generator and one URL it emits. */
  const GENERATORS: ReadonlyArray<[string, string]> = [
    ['annualReportPlugin', '/report/frontalieri-2026/'],
    ['austrianBorderMunicipalityPagesPlugin', '/vivere-in-austria-lavorare-in-svizzera/'],
    ['bfsSalaryLandingsPlugin', '/stipendio-medio-svizzera-20-anni/'],
    ['borderMunicipalityPagesPlugin', '/vivere-in-ticino/comuni-di-frontiera/albavilla/'],
    ['borderWaitMapPlugin', '/guida-frontaliere/mappa-live-valichi/'],
    ['borderWaitPagesPlugin', '/traffico-dogane/'],
    ['comparisonsHubPlugin', '/confronti-frontalieri/'],
    ['costOfLivingLandingsPlugin', '/costo-vita-lugano-ticino/'],
    ['eventsSeoPagesPlugin', '/eventi/'],
    ['eventsSeoPagesPlugin', '/eventi/altri-cantoni/'],
    ['exchangeRatePagesPlugin', '/cambio-franco-euro/'],
    ['faqHubPlugin', '/domande-frequenti-frontalieri/'],
    ['fiscalMunicipalityPagesPlugin', '/tasse-frontalieri-comune/'],
    ['frSalaireNetLandingPlugin', '/fr/calculer-salaire/calcul-salaire-net-frontalier-suisse/'],
    ['frenchBorderMunicipalityPagesPlugin', '/vivere-in-francia-lavorare-in-svizzera/'],
    ['fuelStationIndexPages', '/prezzi-diesel/stazioni-svizzere/'],
    ['germanBorderMunicipalityPagesPlugin', '/vivere-in-germania-lavorare-in-svizzera/'],
    ['healthPremiumsLandingPlugin', '/premi-cassa-malati/'],
    ['holidaysLandingsPlugin', '/giorni-festivi-ticino/'],
    ['jobMarketSnapshotPlugin', '/mercato-lavoro-ticino/'],
    ['liechtensteinBorderMunicipalityPagesPlugin', '/vivere-in-liechtenstein-lavorare-in-svizzera/'],
    ['marketReportPlugin', '/reports/mercato-lavoro-frontalieri-ticino-2026/'],
    ['minimumWageLandingsPlugin', '/salario-minimo/'],
    ['salaryHubArticles', '/guida-frontaliere/guida-completa-calcolo-stipendio-frontaliere-2026/'],
    ['salaryHubContent', '/calcola-stipendio/stipendio-netto-40000-chf/'],
    ['salaryHubIndex', '/calcola-stipendio/scenari/'],
    ['salaryProfessionCantonPages', '/stipendio-ingegnere-argovia/'],
    ['salaryStatsChCantonPages', '/stipendi-argovia/'],
    ['schoolCalendarLandingsPlugin', '/vita-in-ticino/vacanze-scolastiche-ticino-2027/'],
    ['sectionPagesPlugin', '/fisco/'],
    ['selfCertificationFormsPlugin', '/moduli/autocertificazione-candidatura/'],
    ['weatherAlertPagesPlugin', '/allerte-meteo/'],
    ['weatherCityPagesPlugin', '/meteo-frontalieri/'],
  ];

  it.each(GENERATORS)('%s serves the bar of %s', (generator, path) => {
    const source = read(`build-plugins/${generator}.ts`);
    const declared = [...source.matchAll(/hubChrome:\s*\{\s*hubKey:\s*'([a-z-]+)',\s*activeSubTab:\s*'([a-z0-9-]+)'/g)]
      .map((match) => `${match[1]}/${match[2]}`);
    // A new page renderer in the same file needs its bar too.
    expect(declared.length).toBeGreaterThanOrEqual(source.split('buildSeoPageHtml({').length - 1);
    expect([...new Set(declared)]).toEqual([appBar(path)]);
  });

  // One renderer serves both article sections, so the bar it declares is a variable.
  it('topicClusterHubsPlugin serves the bar of the section of each page', () => {
    const source = read('build-plugins/topicClusterHubsPlugin.ts');
    const declared = [...source.matchAll(/hubChrome:\s*\{\s*hubKey:\s*'blog',\s*activeSubTab:\s*([^,}\s]+)/g)].map((m) => m[1]);
    expect(declared).toEqual(Array(source.split('buildSeoPageHtml({').length - 1).fill('section'));

    for (const section of TOPIC_HUB_SECTIONS) {
      for (const locale of TOPIC_HUB_LOCALES) {
        const paths = [
          buildTopicIndexPath(locale, section),
          buildTopicHubPath(locale, section, TOPIC_CLUSTERS[0].key),
          buildTopicHubPath(locale, section, TOPIC_CLUSTERS[0].key, 2),
        ];
        const { subnavHtml } = renderHubChromeSplit({ hubKey: 'blog', activeSubTab: section, locale, innerHtml: '' });
        const current = [...subnavHtml.matchAll(/aria-current="page" data-article-section="([a-z]+)"/g)].map((m) => m[1]);
        for (const path of paths) {
          const { route } = parsePath(path);
          expect([route.activeTab, route.blogSection ?? 'frontaliere'], path).toEqual(['blog', section]);
          expect(current, path).toEqual([section]);
        }
      }
    }
  });

  it('article bar: every class that sizes or places a box is in the render-blocking sheet', () => {
    // Colours, corners, rings and states repaint in place: they may wait for index.css.
    const paintOnly = /^(seo-hub-subnav|z-40|rounded-xl|(hover|focus-visible):|transition-|text-tab-|bg-tab-|ring-)/;
    const { subnavHtml } = renderHubChromeSplit({ hubKey: 'blog', activeSubTab: 'svizzera', locale: 'it', innerHtml: '' });
    const classes = new Set([...subnavHtml.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)));
    const missing = [...classes].filter((name) => !paintOnly.test(name)
      && !CRITICAL_CSS.includes(`.${name.replace(/[:.\[\]]/g, '\\$&')}{`));
    expect(missing).toEqual([]);
  });

  it('served bars are plain links, so every one is reachable with Tab', () => {
    // Nothing handles the arrow keys until the app mounts its own bar, and on the job board this one stays.
    for (const hubKey of [...Object.keys(SUB_TAB_FIELD), 'job-board'] as HubKey[]) {
      const { subnavHtml } = renderHubChromeSplit({ hubKey, activeSubTab: 'jobs', locale: 'it', innerHtml: '' });
      expect(subnavHtml.match(/<a href=/g), hubKey).toHaveLength(8);
      expect(subnavHtml, hubKey).not.toMatch(/tabindex|role="tab|aria-selected/);
    }
    const { subnavHtml } = renderHubChromeSplit({ hubKey: 'job-board', activeSubTab: 'jobs', locale: 'it', innerHtml: '' });
    expect(subnavHtml).toMatch(/data-subtab-active="true" aria-current="page"[^>]*data-subtab-key="jobs"/);
  });

  it('every class of the bar is declared for the first paint and for the loaded page', () => {
    const indexCss = read('index.css');
    const { subnavHtml } = renderHubChromeSplit({ hubKey: 'vita', activeSubTab: 'places', locale: 'it', innerHtml: '' });
    const classes = [...new Set([...subnavHtml.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)))]
      .filter((name) => name !== 'seo-hub-subnav');
    expect(classes).toEqual(['hn', 'hn-w', 'hn-r', 'hn-l', 'hn-a']);
    for (const name of classes) {
      expect(CRITICAL_CSS, name).toContain(`.${name}{`);
      expect(indexCss, name).toMatch(new RegExp(`^\\s*\\.${name} \\{`, 'm'));
    }
  });

  // The bar is repeated on tens of thousands of pages with an audited text-to-HTML
  // floor: with utility classes and lucide markup it weighed 9 KB.
  it('stays under 3.4 KB on every hub and locale', () => {
    for (const hubKey of [...Object.keys(SUB_TAB_FIELD), 'job-board'] as HubKey[]) {
      for (const locale of LOCALES) {
        const { subnavHtml } = renderHubChromeSplit({ hubKey, activeSubTab: '', locale, innerHtml: '' });
        expect(Buffer.byteLength(subnavHtml), `${hubKey} ${locale}`).toBeLessThan(3400);
      }
    }
  });

  it.each([
    '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/',
    '/calcola-stipendio/stipendio-netto-120000-chf/',
    '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/',
    '/guida-frontaliere/lamal-frontalieri/',
    '/de/grenzgaenger-ratgeber/gesundheitsabgabe-grenzgaenger/',
  ])('staticPagesPlugin serves the bar of %s', (path) => {
    const chrome = lookupStaticOverlayHubChrome(path);
    expect(chrome && `${chrome.hubKey}/${chrome.activeSubTab}`).toBe(appBar(path));
  });

  it.each([
    '/aziende-che-assumono/ticino/settimana-corrente/',
    '/ricerca/case-anziani-ticino-offerte-di-lavoro/',
    '/lavoro-ticino-infermiere/',
  ])('%s is a job board page, whose served bar App.tsx keeps', (path) => {
    const { route } = parsePath(path);
    expect([route.activeTab, route.staticOverlay]).toEqual(['job-board', true]);
    const hubKey: HubKey = 'job-board';
    expect(renderHubChromeSplit({ hubKey, activeSubTab: 'jobs', locale: 'it', innerHtml: '' }).subnavHtml).toContain('<nav class="seo-hub-subnav');
  });
});
