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
import { renderPage } from '@/build-plugins/legacyAliasPlugin';
import { TOPIC_CLUSTERS } from '@/packages/articles/engine/topicTaxonomy';
import { buildTopicHubPath, buildTopicIndexPath, TOPIC_HUB_LOCALES, TOPIC_HUB_SECTIONS } from '@/build-plugins/topicClusterHubsData';
import { CAREER_LANDING_ROUTES } from '@/build-plugins/careerLandingsData';
import '@/build-plugins/articlesSiteShellBootstrap';
import { getSiteShell } from '@/packages/articles/engine/siteShell';
import { renderArticleSectionNavHtml } from '@/packages/articles/engine/shared/articleSectionNav.mjs';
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

  it.each(['frontaliere', 'svizzera'])('article archives of %s: the engine serves the same bar', (activeSection) => {
    const { blogIndexSlugs, swissBlogIndexSlugs } = getSiteShell();
    for (const locale of LOCALES) {
      const { subnavHtml } = renderHubChromeSplit({ hubKey: 'blog', activeSubTab: activeSection, locale, innerHtml: '' });
      expect(renderArticleSectionNavHtml({
        locale, activeSection, indexSlugs: blogIndexSlugs, swissIndexSlugs: swissBlogIndexSlugs,
      }), locale).toBe(subnavHtml);
    }
    // Between `#root` and the archive, where the app finds and removes it.
    const engine = read('packages/articles/engine/articleHubPagesPlugin.ts');
    expect(engine).toMatch(/\$\{rootShell\(hasSpaBundle\)\}\$\{sectionNavHtml && [^\n]+\s+\$\{railGutters/);
  });

  /** Generator and one URL it emits. */
  const GENERATORS: ReadonlyArray<[string, string]> = [
    ['annualReportPlugin', '/report/frontalieri-2026/'],
    ['austrianBorderMunicipalityPagesPlugin', '/vivere-in-austria-lavorare-in-svizzera/'],
    ['bfsSalaryLandingsPlugin', '/stipendio-medio-svizzera-20-anni/'],
    ['borderMunicipalityPagesPlugin', '/vivere-in-ticino/comuni-di-frontiera/albavilla/'],
    ['borderWaitMapPlugin', '/guida-frontaliere/mappa-live-valichi/'],
    ['borderWaitPagesPlugin', '/traffico-dogane/'],
    ['carnivalLandingsPlugin', '/rabadan-2027/'],
    ['carnivalLandingsPlugin', '/carnevali-ticino-2027/'],
    ['comparisonsHubPlugin', '/confronti-frontalieri/'],
    ['costOfLivingLandingsPlugin', '/costo-vita-lugano-ticino/'],
    ['eventsSeoPagesPlugin', '/eventi/'],
    ['eventsSeoPagesPlugin', '/eventi/altri-cantoni/'],
    ['exchangeRatePagesPlugin', '/cambio-franco-euro/'],
    ['faqHubPlugin', '/domande-frequenti-frontalieri/'],
    ['fiscalMunicipalityPagesPlugin', '/tasse-frontalieri-comune/'],
    ['frSalaireNetLandingPlugin', '/fr/calculer-salaire/calcul-salaire-net-frontalier-suisse/'],
    ['frontalierePillarPlugin', '/frontaliere/'],
    ['frenchBorderMunicipalityPagesPlugin', '/vivere-in-francia-lavorare-in-svizzera/'],
    ['fuelDailyPagesPlugin', '/prezzi-benzina/chiasso/oggi/'],
    ['fuelStationIndexPages', '/prezzi-diesel/stazioni-svizzere/'],
    ['germanBorderMunicipalityPagesPlugin', '/vivere-in-germania-lavorare-in-svizzera/'],
    ['gottardoTrafficPages', '/traffico-gottardo/'],
    ['healthPremiumsLandingPlugin', '/premi-cassa-malati/'],
    ['holidaysLandingsPlugin', '/giorni-festivi-ticino/'],
    ['jobMarketSnapshotChCantonPages', '/cerca-lavoro-zurigo/snapshot/'],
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

  /**
   * Callers of the page shell whose pages need no served bar, with a URL that
   * shows why: on the job board the app draws none and keeps the served one, on
   * other tabs it draws none, and outside `staticOverlay` it redraws the body.
   */
  const NO_BAR: Readonly<Record<string, string>> = {
    autoSectorHubPagesPlugin: '/cerca-lavoro-ticino/settore/meccanica/',
    calculatorLegacyAliasPlugin: '/en/calcola-stipendio/', // not an overlay
    communicationsPagePlugin: '/comunicazioni/', // privacy tab
    companyHubBridgePlugin: '/cerca-lavoro-ticino/azienda-acme/',
    employerProfilePagesPlugin: '/aziende/acme/',
    expiredArchiveIndexPlugin: '/archivio-annunci-scaduti/',
    healthFacilitiesPlugin: '/strutture-sanitarie/hirslanden/',
    jobOrphanBridgePlugin: '/cerca-lavoro-ticino/annuncio-acme/',
    jobsSeoPagesPlugin: '/cerca-lavoro-ticino/',
    locationHubBridgePlugin: '/cerca-lavoro-ticino/localita-lugano/',
    newsletterPreferencesPagesPlugin: '/preferenze-newsletter/', // its own tab
    nursingLandingsPlugin: '/lavoro-infermieri-svizzera/',
    orphanQueryLandingPlugin: '/ricerca/case-anziani-ticino-offerte-di-lavoro/',
    pharmacyDirectoryPagesPlugin: '/farmacie/italia/', // not an overlay
    pharmacyHubPlugin: '/farmacie/', // not an overlay
    plateAuctionsPagesPlugin: '/aste-targhe-svizzera/', // its own tab
    professionCantonLandings: '/lavoro-zurigo-infermiere/',
    professionCityLandings: '/lavoro-lugano-infermiere/',
    professionLandingsPlugin: '/lavoro-ticino-infermiere/',
    publicAdminCantonPages: '/cerca-lavoro-zurigo/amministrazione-pubblica/',
    publisherAdPagesPlugin: '/lavoro/annuncio-acme/',
    relatedSearchClustersPlugin: '/cerca-lavoro-ticino/infermiere-lugano/',
    seoHubsPlugin: '/cerca-lavoro-ticino/tutti/',
    'shared/locationFilterRoutes': '/cerca-lavoro-ticino/localita-lugano/',
    socialHubPlugin: '/social/', // its own tab
    weeklyEmployersChCantonPages: '/cerca-lavoro-zurigo/aziende-che-assumono/',
    weeklyEmployersPlugin: '/aziende-che-assumono/ticino/settimana-corrente/',
  };
  /** Their pages load no app (no `distDir`), so nothing is ever drawn above them. */
  const NO_APP = ['videoPageShell'];
  /** Checked by their own test below. */
  const OWN_TEST = ['careerLandingsPlugin', 'legacyAliasPlugin', 'topicClusterHubsPlugin'];

  const withoutComments = (source: string): string => source.replace(/^\s*(\/\/|\/\*|\*).*$/gm, '');

  it('every caller of the page shell declares its bar or says why it needs none', () => {
    const callers = (readdirSync(resolve(ROOT, 'build-plugins'), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.ts') && file !== 'shared/seoPageShell.ts')
      .filter((file) => /buildSeoPageHtml\(/.test(withoutComments(read(`build-plugins/${file}`))))
      .map((file) => file.replace(/\.ts$/, ''));
    const listed = [...new Set(GENERATORS.map(([generator]) => generator)), ...Object.keys(NO_BAR), ...NO_APP, ...OWN_TEST];
    expect(callers.sort()).toEqual(listed.sort());
  });

  it.each(Object.entries(NO_BAR))('%s needs no served bar: %s', (_generator, path) => {
    const { route, notFoundPath } = parsePath(path);
    expect(notFoundPath, path).toBeUndefined();
    const appDrawsBarAboveServedBody = route.staticOverlay === true
      && (route.activeTab === 'blog' || route.activeTab in SUB_TAB_FIELD);
    expect(appDrawsBarAboveServedBody, path).toBe(false);
  });

  it('careerLandingsPlugin keeps the served jobs bar on every career landing', () => {
    const source = withoutComments(read('build-plugins/careerLandingsPlugin.ts'));
    const declarations = [...source.matchAll(/hubChrome:\s*\{\s*hubKey:\s*'([^']+)',\s*activeSubTab:\s*'([^']+)'/g)]
      .map(([, hub, tab]) => [hub, tab]);
    expect(declarations).toHaveLength(source.split('buildSeoPageHtml({').length - 1);
    expect(declarations.length).toBeGreaterThan(0);
    for (const declaration of declarations) expect(declaration).toEqual(['job-board', 'jobs']);
    for (const path of CAREER_LANDING_ROUTES) {
      const { route, notFoundPath } = parsePath(path);
      expect(notFoundPath, path).toBeUndefined();
      expect(route, path).toMatchObject({ activeTab: 'job-board', staticOverlay: true });
    }
  });

  it.each(NO_APP)('%s gives the page shell no distDir', (generator) => {
    expect(withoutComments(read(`build-plugins/${generator}.ts`))).not.toMatch(/\bdistDir\b/);
  });

  it('legacyAliasPlugin serves the bar of the page a station alias rewrites to', () => {
    const alias = {
      orphanPath: '/prezzi-benzina/chiasso/stazioni/acme/', locale: 'it', kind: 'matched',
      canonicalPath: '/prezzi-benzina/chiasso/oggi/', cohort: 'fuelStation',
    } as const;
    const html = renderPage(alias, resolve(ROOT, 'no-dist'));
    expect(appBar(alias.canonicalPath)).toBe('stats/fuel-prices');
    expect(html).toMatch(/aria-current="?page"?[^>]*data-subtab-key="?fuel-prices/);
    expect(renderPage({ ...alias, kind: 'unmatched' }, resolve(ROOT, 'no-dist'))).not.toContain('seo-hub-subnav');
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

  // Without the `.hn-*` rules (cached critical.css of the previous deploy) an
  // unsized svg grows to its container.
  it('every icon keeps its size without any stylesheet', () => {
    const { subnavHtml } = renderHubChromeSplit({ hubKey: 'vita', activeSubTab: 'places', locale: 'it', innerHtml: '' });
    expect(subnavHtml.match(/<svg width="16" height="16" /g)).toHaveLength(8);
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
