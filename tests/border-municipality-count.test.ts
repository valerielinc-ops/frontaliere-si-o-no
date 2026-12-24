import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MUNICIPALITIES } from '../data/municipalities';
import { BORDER_MUNICIPALITY_COUNT } from '../services/borderMunicipalityCount';
import de from '../services/locales/de-core';
import deGuide from '../services/locales/de-guide';
import en from '../services/locales/en-core';
import enGuide from '../services/locales/en-guide';
import fr from '../services/locales/fr-core';
import frGuide from '../services/locales/fr-guide';
import it_ from '../services/locales/it-core';
import itGuide from '../services/locales/it-guide';
import { FAQ_TRANSLATIONS, getFaqTranslation } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { PROVINCE_NAMES } from '../services/provinceList';
import { emitStaticPages } from './utils/emitStaticPages';

const COUNT = String(MUNICIPALITIES.length);

describe('numero dei comuni di frontiera', () => {
  it('ogni comune dell’elenco è nella fascia entro 20 km', () => {
    // La lista è l’elenco fiscale dei comuni totalmente o parzialmente entro 20 km:
    // un «2» (oltre 20 km) farebbe dare a calcolatore e simulatori esiti diversi.
    expect(MUNICIPALITIES.filter((m) => m.fascia === '2').map((m) => m.name)).toEqual([]);
  });

  it('la costante coincide col dataset e con l’elenco ufficiale in CSV', () => {
    const officialRows = readFileSync(path.resolve(__dirname, '../comuni-frontiera.csv'), 'utf-8').split('\n').filter((line) => /^\d+,/.test(line));
    expect(BORDER_MUNICIPALITY_COUNT).toBe(MUNICIPALITIES.length);
    expect(officialRows).toHaveLength(MUNICIPALITIES.length);
  });

  it('meta e dati strutturati della pagina dichiarano il numero del dataset', () => {
    const page = SEO_PAGES_METADATA.municipalities as unknown as Record<string, string> & { structuredData: Record<string, unknown>[] };
    for (const field of ['title', 'description', 'ogTitle', 'ogDescription']) {
      expect(page[field].match(/\d+(?= comuni)/i)?.[0], field).toBe(COUNT);
    }
    const list = page.structuredData.find((node) => node['@type'] === 'ItemList');
    expect(list?.numberOfItems).toBe(MUNICIPALITIES.length);
  });

  // L'elenco strutturato citava «Chiasso (confine)», città svizzera, e «Ponte Tresa», che in
  // Italia si chiama Lavena Ponte Tresa: nessuno dei due è fra i comuni dell'elenco ufficiale.
  it('nelle quattro lingue l’elenco strutturato cita i comuni più popolosi del dataset', async () => {
    const routes = {
      it: '/vivere-in-ticino/comuni-di-frontiera/',
      en: '/en/living-in-ticino/border-municipalities/',
      de: '/de/leben-im-tessin/grenzgemeinden/',
      fr: '/fr/vivre-au-tessin/communes-frontiere/',
    };
    const expected = [...MUNICIPALITIES]
      .sort((a, b) => b.population - a.population)
      .slice(0, 5)
      .map((m, index) => ({ position: index + 1, name: m.name, province: PROVINCE_NAMES[m.province] }));
    type ListNode = { '@type': string; itemListElement: { position: number; item: { '@type': string; name: string; containedInPlace: { name: string } } }[] };
    const pages = await emitStaticPages(routes.it, Object.values(routes));
    for (const [locale, route] of Object.entries(routes)) {
      const nodes = [...pages[route].matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
        .flatMap(([, json]) => { const parsed = JSON.parse(json); return (parsed['@graph'] ?? [parsed].flat()) as ListNode[]; });
      const cities = nodes.filter((node) => node['@type'] === 'ItemList' && node.itemListElement[0]?.item?.['@type'] === 'City');
      expect(cities, locale).toHaveLength(1);
      expect(cities[0].itemListElement.map(({ position, item }) => ({ position, name: item.name, province: item.containedInPlace.name })), locale).toEqual(expected);
    }
  });

  it.each(Object.entries({ it: it_, en, de, fr }))('%s: la descrizione prende il numero dal parametro', (_locale, core) => {
    const description = (core as Record<string, string>)['seo.municipalities.description'];
    expect(description).toContain('{borderMunicipalityCount}');
    expect(description.replace('{borderMunicipalityCount}', COUNT).length).toBeLessThanOrEqual(160);
  });

  it('la FAQ della mappa cita lo stesso numero nelle quattro lingue', () => {
    const question = 'Dove trovo una mappa del confine Italia-Svizzera aggiornata 2027?';
    const italian = JSON.stringify(SEO_PAGES_METADATA).split(question)[1].slice(0, 1200);
    const answers = [italian, ...(['en', 'de', 'fr'] as const).map((locale) => getFaqTranslation(question, locale)!.a)];
    for (const answer of answers) expect(answer).toContain(` ${COUNT} `);
  });

  // «Lista completa dei 115 comuni frontalieri lombardi (… Verbania …)»: Verbania è in Piemonte
  // e l'elenco copre quattro regioni. I testi della sezione non lo riducono più alla Lombardia.
  it.each(Object.entries({ it: itGuide, en: enGuide, de: deGuide, fr: frGuide }))('%s: la sezione dei comuni non è solo lombarda e non dà altri numeri', (_locale, guide) => {
    const REGIONS = { Lombardia: 'CO VA LC SO MB BG BS', Piemonte: 'VB VC', 'Valle d’Aosta': 'AO', 'Trentino-Alto Adige': 'TN BZ' };
    const counts = Object.entries(REGIONS).map(([region, codes]) => [region, MUNICIPALITIES.filter((m) => codes.split(' ').includes(m.province)).length] as const);
    expect(counts.reduce((sum, [, count]) => sum + count, 0)).toBe(MUNICIPALITIES.length);
    for (const [region, count] of counts) expect(count, region).toBeGreaterThan(0);

    const texts = Object.entries(guide as Record<string, string>).filter(([key]) => /^guide\.municipalities\.(title|subtitle|mapTitle|mapPageNote|note\d)$/.test(key));
    expect(texts.length).toBeGreaterThanOrEqual(8);
    for (const [key, text] of texts) {
      expect(text, key).not.toMatch(/lombard/i);
      for (const [, number] of text.matchAll(/(\d+) (?:[\p{L}’']+ ){0,3}(?:comuni|municipalities|\p{L}*gemeinden|communes)/giu)) expect(number, key).toBe(COUNT);
    }
  });

  it('nessun testo conserva il vecchio conteggio', () => {
    for (const texts of [SEO_PAGES_METADATA, FAQ_TRANSLATIONS, it_, en, de, fr]) {
      expect(JSON.stringify(texts)).not.toMatch(/\b146 (?:comuni|ital|communes)/i);
    }
  });
});
