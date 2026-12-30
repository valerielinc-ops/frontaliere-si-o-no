import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { CAREER_LANDING_COPY } from '@/build-plugins/careerLandingsCopy';
import { SECTION_EDITORIAL } from '@/build-plugins/editorialContent';
import { FRONTALIERE_PILLAR_COPY } from '@/build-plugins/frontalierePillarCopy';
import { CLINICS, ROCA } from '@/build-plugins/nursingPayFigures';
import { buildHubClosingHtml, buildHubFaqHtml, buildHubMethodologyHtml } from '@/build-plugins/seoHubsPlugin';
import { regionWageSentence } from '@/build-plugins/shared/lseSentences';
import { LSE_WAGES } from '@/build-plugins/shared/lseWages.generated';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation, getTicinoTaxRate } from '@/services/calculationService';
import { EMPLOYER_BRANDS } from '@/services/employerBrands';
import { FAQ_TRANSLATIONS } from '@/services/seo/faq-translations';

/**
 * Salary figures written by hand in the FAQ answers: seo-pages.ts is read as
 * source text by the static pages, so the numbers cannot be imported there and
 * this test keeps them tied to the official survey.
 */
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
const SEPARATOR: Record<Locale, string> = { it: '.', en: ',', de: '.', fr: ' ' };

/**
 * Exchange rate of the printed net figures. DEFAULT_INPUTS carries the rate of
 * the day, refreshed by a bot every afternoon: recomputing with it turned these
 * tests red with the franc at 1.0859, while the texts state 1.08 themselves.
 */
const PRINTED_FX = 1.08;
const PRINTED_INPUTS = { ...DEFAULT_INPUTS, customExchangeRate: PRINTED_FX };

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
    ['Qual è lo stipendio mediano in Ticino?', [ticino.total, position('5'), position('0'), sector('26'), sector('64')]],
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
    expect(amounts(italian('Qual è lo stipendio mediano in Ticino?'))).toContain(lowest);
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

  it('i benefit da chiedere non portano percentuali o budget senza fonte', () => {
    const source = readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    expect(source).not.toMatch(/8-12 %|5-15 %|1[',]500-3[',]500/);
  });

  it('la pagina di un’azienda cita la regione del suo cantone', () => {
    expect(regionWageSentence('TI', 'it')).toContain('CHF 5.708 (Ticino)');
    expect(regionWageSentence('ZH', 'en')).toContain(`CHF ${grouped(LSE_WAGES.regions.zurich.total, 'en')}`);
    expect(regionWageSentence('BASILEA', 'de')).toContain(`CHF ${grouped(LSE_WAGES.regions.nordwest.total, 'de')}`);
    expect(regionWageSentence('??', 'fr')).toContain(`CHF ${grouped(LSE_WAGES.regions.switzerland.total, 'fr')} (Suisse)`);
  });
});

describe('«quanto guadagna in media un frontaliere»', () => {
  const gross = ticino.total * 12;
  const yearly = (type: 'NEW' | 'OLD') => Math.round(calculateSimulation({ ...PRINTED_INPUTS, annualIncomeCHF: gross, frontierWorkerType: type, expensesIT: [], expensesCH: [], ticinoWithholdingTaxYear: 2026 }).itResident.netIncomeAnnual / 1000) * 1000;

  it('mediana UST e netti del calcolatore, in quattro lingue', () => {
    const article = readFileSync('packages/articles/content/seo/seo-blog-3.ts', 'utf8');
    const italianText = /"name": "Quanto guadagna in media un frontaliere\?"[^\n]*?"text": "([^"]*)"/.exec(article)![1];
    const texts = [italianText, ...(['en', 'de', 'fr'] as const).map((l) => FAQ_TRANSLATIONS['Quanto guadagna in media un frontaliere?'][l].a)];
    const monthly = (value: number) => Math.round(value / 12 / 100) * 100;
    for (const text of texts) {
      expect(amounts(text)).toEqual([ticino.total, gross, yearly('NEW'), monthly(yearly('NEW')), yearly('OLD'), monthly(yearly('OLD'))]);
    }
  });
});

describe('schede delle aziende', () => {
  const allowed: Record<string, number[]> = {
    'eoc-ente-ospedaliero-cantonale': [sector('86')],
    lidl: [4650, 4700, 4750],
    'aldi-suisse': [4760],
    'mcdonald-s-switzerland': [sector('56')],
    'lis-lugano-istituti-sociali': [sector('87')],
    'manor-ag': [sector('47')],
    'medacta-international-sa': [ticino.total],
  };

  it.each(Object.keys(EMPLOYER_BRANDS))('%s: solo cifre con una fonte, in ogni lingua', (key) => {
    for (const locale of LOCALES) {
      const answers = EMPLOYER_BRANDS[key].copy[locale].faqs.map((f) => f.a).join(' ');
      expect([...new Set(amounts(answers))], `${key} ${locale}`).toEqual(allowed[key]);
      expect(answers).not.toMatch(/\d ?(mila|kCHF|Tsd|k)\b/);
    }
  });
});

describe('concorsi cantonali, pagina pilastro e hub', () => {
  it('la scala degli stipendi è quella ufficiale 2026, senza forbici di stage', () => {
    const text = JSON.stringify(CAREER_LANDING_COPY);
    expect(text).not.toMatch(/25[- ]?(classi|class salary|Klassen|classes)|3[.,]500-5[.,]000/);
    for (const value of [41834, 228534, 63297, 99178]) {
      expect(text).toContain(`CHF ${grouped(value, 'it')}`);
      expect(text).toContain(`CHF ${grouped(value, 'en')}`);
    }
  });

  it('la pagina pilastro cita le mediane UST', () => {
    for (const locale of LOCALES) {
      const text = JSON.stringify(FRONTALIERE_PILLAR_COPY[locale]);
      expect(text).toContain(`CHF ${grouped(ticino.total, locale)}`);
      expect(text).not.toMatch(/54[.,' \\]{0,2}000/);
    }
  });

  it('gli hub non ripartono i frontalieri per branca senza una tabella', () => {
    const hubs = readFileSync('build-plugins/seoHubsPlugin.ts', 'utf8');
    expect(hubs).not.toMatch(/\(22 ?%|13[.,'\\]{0,2}500 (datori|distinct|verschiedene|employeurs)/);
    expect(hubs).toContain('79.384');
  });
});

describe('pagine hub: le cifre nel testo stampato, in quattro lingue', () => {
  const HUBS = ['jobs', 'sectors', 'companies', 'articles'] as const;
  const net = (gross: number) => Math.round(calculateSimulation({ ...PRINTED_INPUTS, annualIncomeCHF: gross, frontierWorkerType: 'NEW', expensesIT: [], expensesCH: [], ticinoWithholdingTaxYear: 2026 }).itResident.netIncomeAnnual / 100) * 100;
  /** Ticino figures of the UST survey, and the calculator profiles with their gross salaries. */
  const pay = [ticino.total, ...Object.values(ticino.sectors).map((c) => c.chf), ...Object.values(ticino.positions).map((c) => c.chf), 60000, net(60000), 80000, net(80000)];
  /** Published recognition fees (SERI, Swiss Red Cross, MEBEKO), December 2026. */
  const fees = [350, 550, 130, 800, 1000];
  /** Every CHF amount, written before or after the currency, ranges included. */
  const money = (html: string): number[] => {
    const number = "\\d+(?:[.,'’ \\u00A0\\u202F]\\d{3})*";
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&#39;|&apos;/g, "'");
    const found = [
      ...text.matchAll(new RegExp(`CHF\\s?(${number})(?:\\s?[-–]\\s?(${number}))?`, 'g')),
      ...text.matchAll(new RegExp(`(${number})(?:\\s?[-–]\\s?(${number}))?\\s?(?:CHF|franchi|Franken|francs)`, 'g')),
    ];
    return found.flatMap((m) => [m[1], m[2]]).filter(Boolean).map((v) => Number(v.replace(/\D/g, '')));
  };
  const faqs = (locale: Locale) => HUBS.flatMap((hub) =>
    [...buildHubFaqHtml(locale, hub).matchAll(/<h3[^>]*>(.*?)<\/h3>\s*<p[^>]*>(.*?)<\/p>/gs)].map((m) => ({ hub, q: m[1], a: m[2] })));
  const SALARY_QUESTION = /guadagna|stipendi|salar|salary|earn|verdien|Lohn|Löhne|gagne|salaire/i;

  it.each(LOCALES)('%s: le FAQ sugli stipendi usano solo la mediana UST e i netti del calcolatore', (locale) => {
    const salary = faqs(locale).filter((f) => SALARY_QUESTION.test(f.q));
    expect(salary.length).toBeGreaterThan(0);
    for (const { q, a } of salary) {
      for (const value of money(a)) expect(pay, `${q}: CHF ${value}`).toContain(value);
      expect(a, q).not.toMatch(/EUR|€/);
    }
    expect(salary.flatMap((f) => money(f.a))).toContain(ticino.total);
    // An answer that prints a net amount says at which rate it was computed.
    const withNet = salary.filter((f) => money(f.a).includes(net(60000)));
    expect(withNet.length).toBeGreaterThan(0);
    for (const { q, a } of withNet) expect(a.toLowerCase(), q).toContain(`${PRINTED_FX.toFixed(2).replace('.', locale === 'en' ? '.' : ',')} euro`);
  });

  it.each(LOCALES)('%s: nessun altro importo senza fonte in metodo, FAQ e chiusura', (locale) => {
    const text = HUBS.map((hub) => buildHubMethodologyHtml(locale, hub) + buildHubFaqHtml(locale, hub)).join('\n') + buildHubClosingHtml(locale);
    for (const value of money(text)) expect([...pay, ...fees], `CHF ${value}`).toContain(value);
    expect(text).not.toMatch(/(EUR|€)\s?\d|\d\s?(EUR\b|€)/);
    expect(text).not.toMatch(/[≈~] ?\d+ ?%|60 ?%|\b[39]-(6|13) ?%/);
  });
});

describe('risparmi sulla spesa e 3a: niente percentuali senza fonte e niente deduzione incondizionata', () => {
  it.each<[string, RegExp]>([
    ['services/seo/faq-translations.ts', /35\s?(–|-|à)\s?42 ?%|30(–|-)40 ?%|Aldi.{0,80}20(–|-)30 ?%/],
    ['services/seo/seo-pages.ts', /35-42 ?%|fino al 42 ?%|deducibilità fiscale, proiezione/],
    ['services/locales/it-comparatori.ts', /35-42 ?%/],
    ['services/locales/en-comparatori.ts', /35-42 ?%/],
    ['services/locales/de-comparatori.ts', /35-42 ?%/],
    ['services/locales/fr-comparatori.ts', /35 à 42 ?%/],
    ['services/locales/it-guide.ts', /30-40 ?%/],
    ['services/locales/en-guide.ts', /30-40 ?%/],
    ['services/locales/de-guide.ts', /30-40 ?%/],
    ['services/locales/fr-guide.ts', /30-40 ?%/],
    ['build-plugins/costOfLivingLandingsCopy.ts', /40(–|-)55 ?%/],
    ['build-plugins/editorialContent.ts', /15-25 ?%|800-1[.,\s]?200/],
    ['services/newsletter-seasonal.mjs', /deduzione 3a per il 2026 arriva|3a deduction goes up to|3a-Abzug 2026 geht bis|déduction 3a 2026 va jusqu/],
    ['build-plugins/sectionPagesPlugin.ts', /3a deducibile|deductible pillar 3a|abzugsfähigen Säule 3a|3e pilier déductible/],
    ['build-plugins/shared/fiscoLocaleSeo.ts', /tax deductions, 2026|Steuerabzüge, Grenzen 2026|déductions fiscales, limites 2026/],
  ])('%s', (file, banned) => {
    expect(readFileSync(file, 'utf8')).not.toMatch(banned);
  });
});
