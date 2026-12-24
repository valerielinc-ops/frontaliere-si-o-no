/**
 * Assegni familiari e preavviso: la FAQ diceva 200/250 franchi in Ticino e un articolo tre mesi
 * di preavviso per tutti i frontalieri. Importi: LAFam art. 5 (minimi dal 2025) e tabella UFAS 2027.
 * Preavviso: art. 335c CO. Quando i minimi cambiano, si aggiornano qui e nei testi elencati.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SWISS_CHILD_ALLOWANCE_ANNUAL } from '@/constants';
import { CAREER_LANDING_COPY } from '@/build-plugins/careerLandingsCopy';
import { FAQ_famiglia } from '@/data/faq-hub/category-famiglia';
import itCore from '@/services/locales/it-core';
import enCore from '@/services/locales/en-core';
import deCore from '@/services/locales/de-core';
import frCore from '@/services/locales/fr-core';
import itPayslip from '@/services/locales/it-ns-payslip';
import enPayslip from '@/services/locales/en-ns-payslip';
import dePayslip from '@/services/locales/de-ns-payslip';
import frPayslip from '@/services/locales/fr-ns-payslip';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const CORE = { it: itCore, en: enCore, de: deCore, fr: frCore };
const PAYSLIP = { it: itPayslip, en: enPayslip, de: dePayslip, fr: frPayslip };
const CHILD = SWISS_CHILD_ALLOWANCE_ANNUAL / 12;
const TRAINING = 268;
const francs = (text: string) => [...text.matchAll(/CHF (\d{3})\b|\b(\d{3}) CHF|, (\d{3}) (?:se|if|in|en) /g)].map(m => Number(m[1] ?? m[2] ?? m[3]));

describe('assegni familiari: un solo importo in tutti i testi', () => {
  const entry = FAQ_famiglia.find(item => item.id === 'famiglia-assegni-familiari-lafam')!;

  it.each(LOCALES)('%s: FAQ, voce dei bonus e busta paga dicono 215 e 268', locale => {
    for (const text of [entry.answer[locale], CORE[locale]['bonus.typesDesc.childAllowance'], PAYSLIP[locale]['payslip.anniFiglio']]) {
      expect(francs(text), text).toEqual([CHILD, TRAINING]);
    }
  });

  it('la FAQ cita la LAFam e la tabella UFAS', () => {
    expect(entry.sources).toContain('https://www.fedlex.admin.ch/eli/cc/2008/51/it');
    expect(entry.sources?.some(url => url.includes('bsv.admin.ch') && url.includes('2027'))).toBe(true);
  });
});

describe('preavviso: la scala dell’art. 335c CO', () => {
  it('le pagine carriera danno tre mesi dal decimo anno', () => {
    const text = JSON.stringify(CAREER_LANDING_COPY);
    expect(text).toContain('per legge 1 mese nel primo anno di servizio, 2 dal secondo al nono, 3 dal decimo');
    expect(text).not.toMatch(/settimo anno|2 nel secondo/);
  });
});

describe('articoli corretti', () => {
  // Un worktree sparse non ha questi file: in quel caso si legge la copia committata.
  const body = (dir: string, locale: string, id: string) => {
    const path = `packages/articles/content/${dir}/${locale}/${id}.ts`;
    return existsSync(path) ? readFileSync(path, 'utf8') : execFileSync('git', ['show', `HEAD:${path}`], { encoding: 'utf8' });
  };
  it.each(LOCALES)('%s: il preavviso segue l’anzianità, senza regole speciali per i frontalieri', (locale) => {
    const scale = {
      it: /1 mese nel primo anno di servizio, 2 mesi dal secondo al nono anno e 3 mesi dal decimo/g,
      en: /1 month in the first year of service, 2 months from the second to the ninth year and 3 months from the tenth/g,
      de: /1 Monat im ersten Dienstjahr, 2 Monate vom zweiten bis zum neunten und 3 Monate ab dem zehnten Dienstjahr/g,
      fr: /1 mois pendant la première année de service, 2 mois de la deuxième à la neuvième année et 3 mois dès la dixième/g,
    }[locale];
    const invented = /nuova legge|new law|neue Gesetz|nouvelle loi|primi due anni|first two years|ersten zwei Dienstjahre|deux premières années/i;
    const resignation = body('blog-body', locale, 'frontaliere-disdetta-contratto-lavoro-dimissioni-termini');
    const notice = body('blog-body', locale, 'frontaliere-dimissioni-termine-preavviso');
    expect(resignation.match(scale)).toHaveLength(2);
    expect(notice.match(scale)).toHaveLength(1);
    for (const article of [resignation, notice]) expect(article).not.toMatch(invented);
  });

  // Tabella UFAS 2027: ZH 215 (fino a 12 anni) e 268, GE 311/411 e 415/515. Il minimo federale è 215.
  it.each(LOCALES)('%s: Zurigo e Ginevra non stanno sotto il minimo federale', (locale) => {
    const text = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026').split('.body3')[0];
    const amounts = [...text.matchAll(/CHF (\d{3})\b|\b(\d{3})(?= (?:(?:et|und|and) \d{3} )?CHF)/g)].map(m => Number(m[1] ?? m[2]));
    // 100 e 80 sono tasse consolari.
    const allowances = amounts.filter(amount => amount !== 100);
    expect(new Set(allowances)).toEqual(new Set([CHILD, TRAINING, 311, 411, 415, 515]));
  });

  it.each(LOCALES)('%s: in Ticino gli assegni sono 215 e 268 franchi', (locale) => {
    const wrong = /(?:CHF|francs suisses) ?(?:250|2000|400)\b|\b(?:250|2000|400) (?:CHF|francs suisses)/;
    for (const id of ['assegni-familiari-frontalieri-ticino', 'formazione-riqualifica-frontaliere-figli']) {
      const article = body('blog-body', locale, id);
      expect(article, id).toMatch(/215/);
      expect(article, id).toMatch(/268/);
      expect(article, id).not.toMatch(wrong);
    }
    // Totali ricavati dal vecchio importo di 400 franchi: due figli 9.600 l'anno, tre figli 1.200 al mese.
    // Il separatore delle migliaia cambia con la lingua: in francese era «1 200».
    expect(body('blog-body', locale, 'assegni-familiari-frontalieri-ticino')).not.toMatch(/\b(?:9\W?600|1\W?200) CHF|CHF (?:9\W?600|1\W?200)\b/);
    const ticino = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026')
      .split(/(?<=\.) /).filter((sentence) => /Ticino|Tessin/.test(sentence) && /CHF/.test(sentence));
    expect(ticino).toHaveLength(1);
    expect(ticino[0]).toMatch(/215.*268/);
  });
});
