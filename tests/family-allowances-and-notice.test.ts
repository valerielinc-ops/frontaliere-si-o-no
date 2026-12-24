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
// Vecchi importi scambiati per assegni. 200, 180, 300 e simili ricorrono anche in cifre legittime
// (aumento di stipendio, buono pasto, franchigia LAMal): contano solo se legati a un assegno o a un figlio.
const STALE = '(?:180|200|220|250|260|300|350|400|2000)';
const MONEY = `(?:(?:CHF|francs suisses) ?${STALE}(?![\\d.,’])|(?<![\\d.,’–-])${STALE} ?(?:CHF|francs suisses|franchi|Franken))`;
const PER_CHILD = '(?:(?:per|pro|par) (?:(?:ogni|ciascun|each) )?(?:figlio|child|Kind|enfant)|(?:für jedes|pour chaque) (?:Kind|enfant))';
const staleAllowance = [
  new RegExp(`${MONEY}[^.\\n]{0,20}?${PER_CHILD}`, 'i'),
  new RegExp(`(?:assegn[io]|allowances?|zulagen?|beihilfe|allocations?)[^.\\n\\d]{0,30}${MONEY}`, 'i'),
];
const hasStaleAllowance = (raw: string) => staleAllowance.some(pattern => pattern.test(raw.replace(/\\n/g, '\n')));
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

  // LAFam art. 3 cpv. 1 lett. b; Reg. 883/2004: art. 67 per i familiari altrove, art. 68 per il differenziale.
  it.each(LOCALES)('%s: la FAQ dice da quando parte la formazione e cita l’art. 68 per il differenziale', (locale) => {
    const answer = entry.answer[locale];
    expect(answer).toMatch(/(?:art\.|Art\.) 3 (?:LAFam|FamZG)/);
    expect(answer).toMatch(/\b15(?:th)?\b[\s\S]{0,140}?\b16\b/);
    expect(answer).toMatch(/\((?:art|Art)\. 68\)/);
  });
});

describe('il controllo sui vecchi importi', () => {
  it.each([
    'un assegno familiare di circa 200 CHF al mese per ogni figlio',
    'Assegni familiari: CHF 180/mese',
    'Family allowances: CHF 200/month',
    'etwa 200 CHF pro Monat für jedes Kind',
    'CHF 180/mois par enfant',
    'Familienzulagen Schweiz: bis CHF 250/Monat pro Kind',
  ])('intercetta «%s»', text => expect(hasStaleAllowance(text)).toBe(true));

  it.each([
    'Aumento salario: CHF 200/mese (CHF 2.400 annui)',
    'pari a CHF 170–180/mese aggiuntivi oltre l’assegno familiare.',
    'Buoni pasto esenti fino a CHF 180/mese in Svizzera.',
    'una sola franchigia: 300 franchi l’anno.',
    'Assegni familiari: CHF 215/mese × 2 figli = CHF 430/mese',
    'un reddito di 80.000 CHF per figlio',
  ])('lascia passare «%s»', text => expect(hasStaleAllowance(text)).toBe(false));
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

  // CO art. 335: nessuna forma di legge. Art. 335c cpv. 2: accordo scritto, contratto normale o collettivo.
  it.each(LOCALES)('%s: la forma scritta non è un obbligo di legge e il contratto normale è fra le deroghe', (locale) => {
    const mandatory = /deve essere (?:scritta|comunicata per iscritto)|must be (?:in writing|communicated in writing)|muss schriftlich erfolgen|hat schriftlich zu erfolgen|doit être (?:écrite|communiquée par écrit)/i;
    const standard = { it: /contratto normale/, en: /standard employment contract/, de: /Normalarbeitsvertrag/, fr: /contrat-type/ }[locale];
    for (const id of ['frontaliere-disdetta-contratto-lavoro-dimissioni-termini', 'frontaliere-dimissioni-termine-preavviso']) {
      const article = body('blog-body', locale, id);
      expect(article, id).not.toMatch(mandatory);
      expect(article, id).toMatch(standard);
    }
  });

  it.each(LOCALES)('%s: nascita, niente consolato francese, tariffe o indirizzi senza fonte', (locale) => {
    const article = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026');
    expect(article).not.toMatch(/consolato francese|French consulate|französischen Konsulat|consulat français/i);
    expect(article).not.toMatch(/Bahnhofstrasse|Hôtel-de-Ville|CHF (?:100|80)\b|\b(?:100|80) CHF/);
    expect(article).toContain('fedlex.admin.ch/eli/cc/2004/362/');
    expect(article).toContain('esteri.it');
  });

  // Tabella UFAS 2027: ZH 215 (fino a 12 anni) e 268, GE 311/411 e 415/515. Il minimo federale è 215.
  it.each(LOCALES)('%s: Zurigo e Ginevra non stanno sotto il minimo federale', (locale) => {
    const text = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026').split('.body3')[0];
    const amounts = [...text.matchAll(/CHF (\d{3})\b|\b(\d{3})(?= (?:(?:et|und|and) \d{3} )?CHF)/g)].map(m => Number(m[1] ?? m[2]));
    expect(new Set(amounts)).toEqual(new Set([CHILD, TRAINING, 311, 411, 415, 515]));
  });

  it.each(LOCALES)('%s: in Ticino gli assegni sono 215 e 268 franchi', (locale) => {
    const wrong = /(?:CHF|francs suisses) ?(?:250|2000|400)\b|\b(?:250|2000|400) (?:CHF|francs suisses)/;
    // Con un pagamento sospeso manca la differenza svizzera, non il totale degli assegni.
    const totalAsLoss = /perdere fino a|perdite fino a|lose up to|losses of up to|CHF pro Monat verlieren|Verlusten von bis zu|perdre jusqu|pertes possibles jusqu/i;
    for (const id of ['assegni-familiari-frontalieri-ticino', 'formazione-riqualifica-frontaliere-figli']) {
      const article = body('blog-body', locale, id);
      expect(article, id).toMatch(/215/);
      expect(article, id).toMatch(/268/);
      expect(article, id).not.toMatch(wrong);
      expect(hasStaleAllowance(article), id).toBe(false);
    }
    expect(body('blog-body', locale, 'assegni-familiari-frontalieri-ticino')).not.toMatch(totalAsLoss);
    // Totali ricavati dal vecchio importo di 400 franchi: due figli 9.600 l'anno, tre figli 1.200 al mese.
    // Il separatore delle migliaia cambia con la lingua: in francese era «1 200».
    expect(body('blog-body', locale, 'assegni-familiari-frontalieri-ticino')).not.toMatch(/\b(?:9\W?600|1\W?200) CHF|CHF (?:9\W?600|1\W?200)\b/);
    const ticino = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026')
      .split(/(?<=\.) /).filter((sentence) => /Ticino|Tessin/.test(sentence) && /CHF/.test(sentence));
    expect(ticino).toHaveLength(1);
    expect(ticino[0]).toMatch(/215.*268/);
  });

  // USTAT è l'ufficio di statistica; il certificato di lavoro è nell'art. 330a CO, non nella LAVS.
  // Disoccupazione totale del frontaliere: paga lo Stato di residenza (Reg. 883/2004 art. 65 par. 5).
  it.each(LOCALES)('%s: preavviso senza enti sbagliati, con le fonti di certificato e disoccupazione', (locale) => {
    const notice = body('blog-body', locale, 'frontaliere-dimissioni-termine-preavviso');
    expect(notice).not.toMatch(/USTAT|LAVS/);
    expect(notice).toMatch(/330a/);
    for (const id of ['frontaliere-dimissioni-termine-preavviso', 'frontaliere-disdetta-contratto-lavoro-dimissioni-termini']) {
      expect(body('blog-body', locale, id), id).toContain('CELEX%3A32004R0883');
    }
  });

  // Curia Vista 26.3206, depositata il 18-03-2026. In Svizzera non c'è una scadenza annuale.
  it.each(LOCALES)('%s: la mozione ha la sua data e non ci sono scadenze o percentuali senza fonte', (locale) => {
    const article = body('blog-body', locale, 'assegni-familiari-frontalieri-ticino');
    expect(article).toContain('AffairId=20263206');
    expect(article).not.toMatch(/(?:gennaio|January|Januar|janvier) 2023/);
    expect(article).not.toMatch(/30 ?%|30 aprile|April 30|30\. April|30 avril/);
  });

  // L. 91/1992 art. 4 c. 1-bis: entro tre anni (L. 199/2025 art. 1 c. 513), oppure due anni di residenza.
  it.each(LOCALES)('%s: nascita, la cittadinanza ha due strade e le sue fonti', (locale) => {
    const article = body('blog-body-ch', locale, 'nascita-figlio-frontaliere-2026');
    expect(article).toContain('199/2025');
    expect(article).toContain('legge:1992-02-05;91~art4');
    expect(article).toMatch(/250 [Ee]uro/);
  });
});
