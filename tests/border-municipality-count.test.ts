import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MUNICIPALITIES } from '../data/municipalities';
import { BORDER_MUNICIPALITY_COUNT } from '../services/borderMunicipalityCount';
import de from '../services/locales/de-core';
import en from '../services/locales/en-core';
import fr from '../services/locales/fr-core';
import it_ from '../services/locales/it-core';
import { FAQ_TRANSLATIONS, getFaqTranslation } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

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

  it.each(Object.entries({ it: it_, en, de, fr }))('%s: la descrizione prende il numero dal parametro', (_locale, core) => {
    const description = (core as Record<string, string>)['seo.municipalities.description'];
    expect(description).toContain('{borderMunicipalityCount}');
    expect(description.replace('{borderMunicipalityCount}', COUNT).length).toBeLessThanOrEqual(160);
  });

  it('la FAQ della mappa cita lo stesso numero nelle quattro lingue', () => {
    const question = 'Dove trovo una mappa del confine Italia-Svizzera aggiornata 2026?';
    const italian = JSON.stringify(SEO_PAGES_METADATA).split(question)[1].slice(0, 1200);
    const answers = [italian, ...(['en', 'de', 'fr'] as const).map((locale) => getFaqTranslation(question, locale)!.a)];
    for (const answer of answers) expect(answer).toContain(` ${COUNT} `);
  });

  it('nessun testo conserva il vecchio conteggio', () => {
    for (const texts of [SEO_PAGES_METADATA, FAQ_TRANSLATIONS, it_, en, de, fr]) {
      expect(JSON.stringify(texts)).not.toMatch(/\b146 (?:comuni|ital|communes)/i);
    }
  });
});
