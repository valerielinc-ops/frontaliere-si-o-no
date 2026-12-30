// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { esc } from '../../build-plugins/shared/seoContentTokensPure';
import { FISCO_LOCALE_SEO_SOURCE_PATHS, resolveFiscoLocaleSeoByPath } from '../../build-plugins/shared/fiscoLocaleSeo';
import { GUIDE_LOCALE_SEO_SOURCE_PATHS, resolveGuideLocaleSeoByPath } from '../../build-plugins/shared/guideLocaleSeo';
import { resolveStaticLocaleSeo, STATIC_LOCALE_SEO_SOURCE_PATHS } from '../../build-plugins/shared/staticLocaleSeo';
import { clampMetaDescription, TITLE_MAX_CHARS } from '../../build-plugins/shared/titleSuffix';
import {
  resolveToolLocaleSeo,
  TOOL_LOCALE_SEO_SOURCE_PATHS,
  toolSectionForSourcePath,
} from '../../build-plugins/shared/toolLocaleSeo';
import { loadAllLocaleChunks, setLocale } from '../../services/i18n';
import { buildPath, getSeoSection, parsePath } from '../../services/router';
import { EVERGREEN_FULL, EVERGREEN_HEADLINE, usesHeadlineYear, withHeadlineYear } from '../../services/seo/tariffYearTitle';
import { emitStaticPages } from '../utils/emitStaticPages';

const LOCALES = ['en', 'de', 'fr'] as const;
const SALARY_PATHS = ['60000', '80000', '100000'].flatMap((amount) => [
  'sposato-2-figli', 'nuovo-frontaliere-2026', 'vecchio-frontaliere', 'residenza-oltre-20km', 'residenza-entro-20km',
].map((scenario) => `/calcola-stipendio/stipendio-netto-${amount}-chf-${scenario}/`));
const PATHS = [...STATIC_LOCALE_SEO_SOURCE_PATHS, ...SALARY_PATHS];

const titleOf = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];
const descriptionOf = (html: string) => /<meta name="description" content="([^"]*)"/.exec(html)?.[1];
const h1sOf = (html: string) => [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((match) => match[1].replace(/<[^>]+>/g, '').trim());

describe('EN/DE/FR title, description and H1 of the pages with an Italian SEO entry only', () => {
  it.each(LOCALES)('%s: every page has its own copy, within the SERP budgets', (locale) => {
    const seen = new Map<string, string>();
    for (const path of PATHS) {
      const seo = resolveStaticLocaleSeo(path, locale);
      expect(seo, path).toBeTruthy();
      const title = usesHeadlineYear(path) ? withHeadlineYear(seo!.title, 2027) : seo!.title;
      expect(esc(title).length, `${path}: ${title}`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      // Neither cut with an ellipsis nor padded with a filler sentence.
      expect(clampMetaDescription(seo!.description, undefined, locale), path).toBe(seo!.description);
      expect(`${seo!.title} ${seo!.h1} ${seo!.description}`, path).not.toMatch(/[{}]|undefined/);
      expect(seo!.h1.toLowerCase(), path).not.toBe(seo!.title.toLowerCase());
      for (const text of [seo!.title, seo!.description, seo!.h1]) {
        expect(seen.get(text), `${path}: «${text}»`).toBeUndefined();
        seen.set(text, path);
      }
    }
  });

  it('has nothing to say about Italian pages or pages it does not know', () => {
    expect(resolveStaticLocaleSeo('/dialetto-ticinese/', 'it')).toBeNull();
    expect(resolveStaticLocaleSeo('/pagina-inesistente/', 'en')).toBeNull();
    expect(resolveStaticLocaleSeo('/calcola-stipendio/stipendio-netto-80000-chf-altro/', 'en')).toBeNull();
    expect(resolveToolLocaleSeo('constructor', 'en')).toBeNull();
  });

  it('names the tool pages with the section the SPA gives to the same address', () => {
    for (const path of TOOL_LOCALE_SEO_SOURCE_PATHS) {
      expect(getSeoSection(parsePath(path).route), path).toBe(toolSectionForSourcePath(path));
    }
  });
});

describe('H1 of the tax and guide pages', () => {
  it.each(LOCALES)('%s: says something else than the title, once per page', (locale) => {
    const headings = [
      ...FISCO_LOCALE_SEO_SOURCE_PATHS.map((path) => [path, resolveFiscoLocaleSeoByPath(path, locale)] as const),
      ...GUIDE_LOCALE_SEO_SOURCE_PATHS.map((path) => [path, resolveGuideLocaleSeoByPath(path, locale)] as const),
    ].filter(([, seo]) => seo?.h1);
    expect(headings.length).toBeGreaterThan(20);
    for (const [path, seo] of headings) expect(seo!.h1!.toLowerCase(), path).not.toBe(seo!.title.toLowerCase());
    expect(new Set(headings.map(([, seo]) => seo!.h1)).size).toBe(headings.length);
  });
});

describe('H1 of the yearly pages', () => {
  const headingOf = (path: string, locale: string) =>
    (resolveGuideLocaleSeoByPath(path, locale) ?? resolveFiscoLocaleSeoByPath(path, locale) ?? resolveStaticLocaleSeo(path, locale))?.h1;

  it.each(LOCALES)('%s: name one year, the current one, this year and the next', (locale) => {
    const headings = [...EVERGREEN_FULL, ...EVERGREEN_HEADLINE].map((path) => headingOf(path, locale)).filter((h1) => h1 !== undefined);
    expect(headings.length).toBeGreaterThan(15);
    for (const h1 of headings) {
      for (const year of [2027, 2028]) expect(withHeadlineYear(h1, year).match(/\b20\d{2}\b/g), h1).toEqual([String(year)]);
    }
  });
});

describe('static pages', () => {
  it.each([
    ['/tasse-e-pensione/quiz-fiscale/', 'de', '/de/steuern-und-vorsorge/steuer-quiz/', 'Steuerquiz für Grenzgänger', 'Quiz zu den Steuerregeln 2027 für Grenzgänger'],
    ['/calcola-stipendio/', 'fr', '/fr/calculer-salaire/', 'Calcul du salaire net en Suisse 2027', 'Simulateur de salaire net pour frontaliers 2027'],
    ['/guida-frontaliere/permessi-di-lavoro/', 'en', '/en/cross-border-guide/work-permits-guide/', 'Work Permits in Switzerland', 'Swiss work permits for cross-border workers'],
    ['/dialetto-ticinese/', 'de', '/de/tessiner-dialekt/', 'Tessiner Dialekt: 64 Wörter und Ausdrücke', 'Wörter im Tessiner Dialekt'],
    ['/compara-servizi/confronta-prezzi-spesa/', 'en', '/en/service-comparison/compare-grocery-prices/', 'Grocery Prices: Switzerland vs Italy Compared', 'Compare grocery prices in Switzerland and Italy'],
    ['/vita-in-ticino/lavoro-a-lugano/', 'fr', '/fr/travail-a-lugano/', 'Travailler à Lugano : emplois, salaires et trajet 2027', 'Travailler à Lugano en 2027 comme frontalier'],
    ['/calcola-stipendio/stipendio-netto-100000-chf-sposato-2-figli/', 'en', '/en/calculate-salary/net-salary-100000-chf-married-2-children/', 'Net Salary on CHF 100,000: Married, 2 Children', 'CHF 100,000 gross in Ticino: net pay married with two children'],
  ] as const)('%s in %s (%s) carries its title, description and H1', async (path, locale, route, title, h1) => {
    vi.useFakeTimers({ now: new Date('2027-01-05T12:00:00Z'), toFake: ['Date'] });
    try {
      const html = (await emitStaticPages(path, [route]))[route];
      expect(titleOf(html)).toContain(title);
      const own = resolveStaticLocaleSeo(path, locale);
      if (own) expect(descriptionOf(html)).toBe(esc(own.description));
      expect(h1sOf(html)).toContain(esc(h1));
      expect(html).not.toMatch(/free tools and expert guides|kostenlose Tools und Expertenratgeber|outils gratuits et guides experts/);
      expect(html).not.toMatch(/\((?:cross-border guide|Grenzgänger-Leitfaden|guide frontalier)\)/);
    } finally {
      vi.useRealTimers();
    }
  }, 90_000);
});

describe('SPA head after an in-app navigation', () => {
  beforeAll(async () => {
    await Promise.all(LOCALES.map((locale) => loadAllLocaleChunks(locale)));
  });

  it.each([
    ['/dialetto-ticinese/', 'de'],
    ['/calcola-stipendio/cosa-cambia-se/', 'en'],
    ['/calcola-stipendio/simula-cambio-residenza/', 'fr'],
  ] as const)('%s in %s gets the title of the static page, not the menu label', async (path, locale) => {
    const { updateMetaTags } = await vi.importActual<typeof import('../../services/seoService')>('../../services/seoService');
    const { route } = parsePath(path);
    document.head.innerHTML = '<title>Previous page</title>';
    window.history.pushState({}, '', buildPath(route, locale));
    setLocale(locale);
    await updateMetaTags(getSeoSection(route));
    const seo = resolveStaticLocaleSeo(path, locale)!;
    expect(document.title).toContain(seo.title);
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(seo.description);
  });
});
