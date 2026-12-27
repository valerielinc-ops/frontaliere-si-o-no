/**
 * The app draws a second bar (SubTabNav or the article section bar) above the
 * body of a static page. A page served without it, or with another one, moves
 * under the reader when the app mounts (CLS 0.09 on /cambio-franco-euro/). The
 * served bar must be the one the route of that page gets.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderHubChromeSplit, type HubKey, type HubLocale } from '@/build-plugins/shared/hubChrome';
import { lookupStaticOverlayHubChrome } from '@/build-plugins/staticPagesPlugin';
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
    ['topicClusterHubsPlugin', '/articoli-frontaliere/argomenti/'],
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
