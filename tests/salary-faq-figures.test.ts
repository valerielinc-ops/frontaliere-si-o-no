import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { SECTION_EDITORIAL } from '@/build-plugins/editorialContent';
import { CLINICS, ROCA } from '@/build-plugins/nursingPayFigures';
import { regionWageSentence } from '@/build-plugins/shared/lseSentences';
import { LSE_WAGES } from '@/build-plugins/shared/lseWages.generated';
import { getTicinoTaxRate } from '@/services/calculationService';
import { FAQ_TRANSLATIONS } from '@/services/seo/faq-translations';

/**
 * Salary figures written by hand in the FAQ answers: seo-pages.ts is read as
 * source text by the static pages, so the numbers cannot be imported there and
 * this test keeps them tied to the official survey.
 */
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
const SEPARATOR: Record<Locale, string> = { it: '.', en: ',', de: '.', fr: ' ' };

const ticino = LSE_WAGES.regions.ticino;
const sector = (code: string) => ticino.sectors[code].chf;
const position = (code: string) => ticino.positions[code].chf;
const grouped = (value: number, locale: Locale) => String(value).replace(/\B(?=(\d{3})+$)/g, SEPARATOR[locale]);

const pages = readFileSync('services/seo/seo-pages.ts', 'utf8');
const italian = (question: string): string => {
  const at = pages.search(new RegExp(`name"?: ["']${question.replace(/[?()]/g, '\\$&')}["']`));
  expect(at, question).toBeGreaterThan(-1);
  const found = /text"?:\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/.exec(pages.slice(at));
  return found![2].replace(/\\(.)/g, '$1');
};
const answer = (question: string, locale: Locale): string =>
  locale === 'it' ? italian(question) : FAQ_TRANSLATIONS[question][locale].a;

/** Every CHF amount of a text, without its grouping separator. */
const amounts = (text: string): number[] =>
  [...text.matchAll(/CHF (\d{1,3}(?:[.,' \u00A0\u202F]\d{3})*)/g)].map((m) => Number(m[1].replace(/\D/g, '')));

describe('FAQ sugli stipendi: le cifre vengono dalla rilevazione UST o dalle scale dei contratti collettivi', () => {
  it.each<[string, number[]]>([
    ['Quali sono i vantaggi di lavorare come frontaliere in Svizzera?', [ticino.total]],
    ['Quali sono gli stipendi medi in Ticino nel 2026?', [ticino.total, position('5'), position('0'), sector('26'), sector('64')]],
    ['Quanto guadagna un informatico frontaliere in Svizzera?', [sector('62')]],
    ['Quali settori pagano di più in Ticino?', [sector('64'), sector('85'), sector('65'), sector('84'), sector('62')]],
    ['Quanti frontalieri lavorano in Canton Ticino e quanto guadagnano?', [ticino.total]],
    ['Qual è lo stipendio di un OSS in Svizzera?', [ROCA.oss.min.chf, ROCA.oss.max.chf, CLINICS.oss.min.chf, CLINICS.oss.max.chf]],
    ['Quali sono le differenze tra OSS, ASSC e infermiere in Ticino?', [ROCA.oss.min.chf, ROCA.oss.max.chf, ROCA.nurse.min.chf, ROCA.nurse.max.chf]],
  ])('%s', (question, expected) => {
    for (const locale of LOCALES) {
      const text = answer(question, locale);
      expect(amounts(text), locale).toEqual(expected);
      for (const value of expected) expect(text).toContain(`CHF ${grouped(value, locale)}`);
    }
  });

  it('«più alte» vuol dire in ordine e senza saltare una divisione', () => {
    const highest = Object.values(ticino.sectors).map((cell) => cell.chf).sort((a, b) => b - a).slice(0, 5);
    expect(amounts(italian('Quali settori pagano di più in Ticino?'))).toEqual(highest);
    const lowest = Math.min(...Object.values(ticino.sectors).map((cell) => cell.chf));
    expect(amounts(italian('Quali sono gli stipendi medi in Ticino nel 2026?'))).toContain(lowest);
  });

  it('le traduzioni di una risposta senza cifre non ne aggiungono', () => {
    for (const question of [
      'Quanto guadagna un frontaliere in Ticino?',
      'Qual è lo stipendio medio a Lugano per un frontaliere?',
      'Quanto pagherò in più rispetto al vecchio regime?',
      "Quanto vale il potere d'acquisto reale dei salari svizzeri?",
      'Il costo della vita a Lugano è più alto di Milano?',
      'In quali ruoli non conviene diventare frontaliere?',
    ]) {
      expect(amounts(italian(question)), question).toEqual([]);
      for (const locale of ['en', 'de', 'fr'] as const) expect(amounts(answer(question, locale)), question).toEqual([]);
    }
  });

  it('il confronto per settore non inventa percentuali in nessuna lingua', () => {
    for (const locale of LOCALES) {
      expect(answer('Quali settori hanno il differenziale più ampio?', locale), locale).not.toMatch(/\d ?%/);
    }
  });

  it('le trattenute citate su CHF 70.000 sono quelle della tariffa', () => {
    const percent = (marital: 'SINGLE' | 'MARRIED', children: number) =>
      Math.round(getTicinoTaxRate(70000, marital, children, false, false, 2026).rate * 100);
    expect([percent('SINGLE', 0), percent('MARRIED', 2)]).toEqual([10, 1]);
    const text = readFileSync('build-plugins/editorialContent.ts', 'utf8');
    expect(text).toContain('pays about 10% withholding tax (2026)');
    expect(text).toContain('(Table B2) at the same salary pays about 1%');
    expect(text).not.toMatch(/(Table|Tabelle|barème) C2/);
  });

  it('i settori più richiesti hanno le mediane della rilevazione, non una forbice inventata', () => {
    for (const locale of ['en', 'de', 'fr'] as const) {
      const text = SECTION_EDITORIAL['/cerca-lavoro-ticino'][locale].join('\n');
      for (const code of ['56', '21', '62', '64']) expect(text, locale).toContain(`CHF ${grouped(sector(code), locale)}`);
      expect(text).not.toMatch(/55[.,' ]000/);
    }
  });

  it('la guida di Lugano stampa le mediane del Ticino e la pagina ASSC le scale pubblicate', () => {
    for (const locale of LOCALES) {
      const lugano = SECTION_EDITORIAL['/vita-in-ticino/lavoro-a-lugano'][locale].join('\n');
      expect(amounts(lugano)).toEqual([...['64', '65', '62', '86', '71', '49', '47'].map(sector), ticino.total]);
      expect(lugano).toContain(`CHF ${grouped(sector('64'), locale)}`);
      const assc = SECTION_EDITORIAL['/vita-in-ticino/oss-svizzera'][locale].join('\n');
      expect(amounts(assc).slice(0, 4)).toEqual([ROCA.oss.min.chf, ROCA.oss.max.chf, CLINICS.oss.min.chf, CLINICS.oss.max.chf]);
      expect(assc).not.toMatch(/55[.,' ]000|65[.,' ]000|2\.900-3\.400|2,900-3,400/);
    }
  });

  it('nessun testo dice che la tredicesima è obbligatoria per legge', () => {
    const wrong = /sempre obbligatoria in CH|mandatory in CH|in CH obligatorisch|obligatoire en CH|obbligatoria in Svizzera nei settori|mandatory in Switzerland for sectors|in Branchen mit Gesamtarbeitsvertrag \(GAV\) obligatorisch|obligatoire en Suisse dans les secteurs/;
    for (const file of ['services/seo/seo-pages.ts', 'services/seo/faq-translations.ts', 'build-plugins/editorialContent.ts']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(wrong);
    }
  });
});

describe('fasce salariali nelle pagine generate', () => {
  it('nessuna forbice scritta a mano resta nel job board, negli hub e nelle pagine aziendali', () => {
    const invented = /8\\?'200-9\\?'500|8,200-9,500|60[.,' ]000-72[.,' ]000|4[,']200 (e|and|und|et) CHF 5[,']400|35-45 ?%|15[-–]25 ?% (sulla|over|über|sur)/;
    for (const file of ['build-plugins/seoHubsPlugin.ts', 'build-plugins/staticPagesPlugin.ts', 'build-plugins/jobsSeoPagesPlugin.ts']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(invented);
    }
  });

  it('la pagina di un’azienda cita la regione del suo cantone', () => {
    expect(regionWageSentence('TI', 'it')).toContain('CHF 5.708 (Ticino)');
    expect(regionWageSentence('ZH', 'en')).toContain(`CHF ${grouped(LSE_WAGES.regions.zurich.total, 'en')}`);
    expect(regionWageSentence('BASILEA', 'de')).toContain(`CHF ${grouped(LSE_WAGES.regions.nordwest.total, 'de')}`);
    expect(regionWageSentence('??', 'fr')).toContain(`CHF ${grouped(LSE_WAGES.regions.switzerland.total, 'fr')} (Suisse)`);
  });
});
