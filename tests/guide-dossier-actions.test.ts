import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MAP_PATH } from '../build-plugins/borderWaitMapPlugin';
import { buildGuideDossierIndexData, resolveStaticGuideAction, type GuideDossierLocale } from '../build-plugins/shared/guideDossier';

const ROOTS: Record<GuideDossierLocale, string> = {
  it: '/guida-frontaliere/',
  en: '/en/cross-border-guide/',
  de: '/de/grenzgaenger-ratgeber/',
  fr: '/fr/guide-frontalier/',
};

// staticPagesPlugin emette le pagine elencate in questa sitemap e le loro varianti hreflang;
// la mappa live dei valichi la emette borderWaitMapPlugin.
const sitemap = readFileSync(path.resolve(__dirname, '../public/sitemap-pages.xml'), 'utf-8');
const emittedRoutes = new Set([
  ...[...sitemap.matchAll(/(?:<loc>|href=")https:\/\/frontaliereticino\.ch([^<"]*)/g)].map(([, route]) => `${route.replace(/\/+$/, '')}/`),
  ...Object.entries(MAP_PATH).map(([locale, route]) => (locale === 'it' ? `/${route}/` : `/${locale}/${route}/`)),
]);

const guidePages = (locale: GuideDossierLocale): string[] => [
  ROOTS[locale],
  ...buildGuideDossierIndexData(ROOTS[locale], locale, [])!.groups.flatMap(({ links }) => links.map(({ href }) => href)),
];

describe('azione principale delle guide', () => {
  it.each(Object.keys(ROOTS) as GuideDossierLocale[])('%s: ogni link porta a una rotta emessa, diversa dalla pagina', (locale) => {
    const actions = guidePages(locale).flatMap((page) => {
      const action = resolveStaticGuideAction(page, locale);
      return action ? [{ page, href: action.href }] : [];
    });

    expect(actions.length).toBeGreaterThanOrEqual(6);
    for (const { page, href } of actions) {
      expect(emittedRoutes.has(href), `${page} -> ${href}`).toBe(true);
      expect(href, page).not.toBe(page);
    }
  });

  it('permessi e trasferimento auto rimandano allo strumento, che non rimanda a se stesso', () => {
    expect(resolveStaticGuideAction('/guida-frontaliere/permessi-di-lavoro/', 'it')?.href).toBe('/guida-frontaliere/confronta-permesso-g-vs-b/');
    expect(resolveStaticGuideAction('/fr/guide-frontalier/transferer-voiture-suisse/', 'fr')?.href).toBe('/fr/guide-frontalier/cout-voiture-pendulaire/');
    expect(resolveStaticGuideAction('/guida-frontaliere/costo-auto-pendolare', 'it')).toBeNull();
    expect(resolveStaticGuideAction('/de/grenzgaenger-ratgeber/bewilligung-g-vs-b/', 'de')).toBeNull();
  });
});
