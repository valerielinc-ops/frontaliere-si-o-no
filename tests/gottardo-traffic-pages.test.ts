import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateGottardoTrafficPages } from '../build-plugins/gottardoTrafficPages';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { GOTTARDO_TRAFFIC_PATHS } from '../services/gottardoTrafficPaths';

const SITEMAP_INDEX = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8');

describe('Gotthard and San Bernardino localized traffic pages', () => {
  const pages = generateGottardoTrafficPages();

  it.each(Object.entries(GOTTARDO_TRAFFIC_PATHS))('emits a canonical, translated %s page with indexable prose', (locale, path) => {
    const html = pages[path];

    expect(html).toContain(`<link rel=canonical href="https://frontaliereticino.ch${path}">`);
    expect(html).toContain(`hreflang=${locale}`);
    expect(html).toContain('data-gottardo-road-events-panel');
    expect(html).toContain('A13');
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain(`"item":"https://frontaliereticino.ch${locale === 'it' ? '/' : `/${locale}/`}"`);
    expect(countHtmlBodyWords(html), `${locale} page words`).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
  });

  it('keeps 2027 exceptional-transport restrictions separate from ordinary tunnel closures', () => {
    const italian = pages[GOTTARDO_TRAFFIC_PATHS.it];
    expect(italian).toContain('25–29 marzo 2027');
    expect(italian).toContain('limitazioni per trasporti eccezionali');
    expect(italian).toContain('Non sono chiusure del tunnel per il traffico ordinario');
    expect(italian).toContain('https://www.astra.admin.ch/de/einschraenkungen-fuer-ausnahmefahrten-an-hauptreisetagen');
    expect(italian).toContain('https://www.gotthard-strassentunnel.ch/');
  });

  it('adds the generated border-wait sitemap to the public sitemap index', () => {
    expect(SITEMAP_INDEX).toContain('https://frontaliereticino.ch/sitemap-border-wait.xml');
  });

  it.each(Object.entries(GOTTARDO_TRAFFIC_PATHS))('keeps direction and missing update time explicit for %s readers', (locale, path) => {
    const expected = {
      it: ['Direzione', 'Ora dell’aggiornamento del feed: non disponibile'],
      en: ['Direction', 'Feed update time: unavailable'],
      de: ['Richtung', 'Zeitpunkt der Feed-Aktualisierung: nicht verfügbar'],
      fr: ['direction', 'Heure de mise à jour du flux : indisponible'],
    }[locale as keyof typeof GOTTARDO_TRAFFIC_PATHS];
    const html = pages[path];
    expect(html).toContain(expected[0]);
    expect(html).toContain(expected[1]);
  });
});
