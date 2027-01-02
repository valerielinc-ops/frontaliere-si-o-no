/**
 * F12 PR 2: pagine, FAQ ed esempi alle regole 2026.
 *
 * Fissa che (1) la tabella degli otto esempi esce dal motore con le regole 2027, e
 * il motore con le regole 2026 coincide con la colonna «2026 con LPP coordinata»
 * della scheda F12 (tolleranza 5 EUR), (2) il
 * file derivato delle FAQ e' quello del motore, (3) le FAQ della pagina di
 * simulazione sono senza doppioni e identiche nelle quattro lingue per struttura,
 * (4) i testi corretti dalla scheda (D7) non tornano.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Keep the consumer clock in 2027: the 2026 reference rows must not depend on it.
vi.mock('../services/pensionYear.mjs', async (importOriginal) => {
  const original = await importOriginal<typeof import('../services/pensionYear.mjs')>();
  return {
    ...original,
    pensionEditionForDate: (editions: Parameters<typeof original.pensionEditionForDate>[0]) =>
      original.pensionEditionForDate(editions, new Date('2027-01-01T00:00:00Z')),
  };
});
import examples from '../data/fiscal-examples.json';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { translateFaqPage } from '../services/seo/faq-translations';
import { buildSimulationFaq } from '../services/seo/simulationFaq';
import { OVER20_FAQ } from '../services/seo/over20Faq';
import { LPP_COORDINATION_DEDUCTION_CHF } from '../services/pensionParameters';
import { FISCAL_PARAMS_UPDATED_AT } from '../services/contentDates';
import { FISCAL_EXAMPLES_FX, FISCAL_EXAMPLES_YEAR, buildFiscalExamples } from '../services/fiscalExamples';
import { formatUpdatedDate } from '../build-plugins/shared/humanDate';
import { renderFiscalExamplesTable } from '../build-plugins/shared/fiscalExamplesTable';
import { calculatorLocaleForPath, calculatorMainBlocks, injectCalculatorSeoContent, visibleFaqLimit } from '../build-plugins/staticPagesPlugin';
import { _internal as shell } from '../build-plugins/shared/salaryLandingShell';
import { emitStaticPages } from './utils/emitStaticPages';
import { headlineYear, withYear } from '../services/seo/tariffYearTitle';
import DE from '../services/locales/de-core';
import EN from '../services/locales/en-core';
import FR from '../services/locales/fr-core';

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: Locale[] = ['it', 'en', 'de', 'fr'];

it.each([
 ['it', '/calcola-stipendio/'], ['en', '/en/calculate-salary/'],
 ['de', '/de/gehalt-berechnen/'], ['fr', '/fr/calculer-salaire/'],
])('attiva il contenuto del simulatore per la canonica %s', (locale, path) => {
 expect(calculatorLocaleForPath(path)).toBe(locale);
 expect(calculatorLocaleForPath(path.slice(0, -1))).toBe(locale);
 expect(calculatorLocaleForPath(path + 'scenari/')).toBeNull();
});

/** Colonna «2026 con LPP coordinata» (EUR) della sezione 3 della scheda F12, nell'ordine della tabella. */
const REPORT_NET_EUR = [34261, 43432, 53434, 63690, 54399, 59265, 60502, 46925];

function tableNumbers(html: string): number[][] {
  const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
  return [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<td[^>]*>([^<]*)<\/td>/g)]
      .map((cell) => cell[1])
      .filter((text) => /\d/.test(text) && !/^[RSTU]\d$/.test(text))
      .map((text) => Number(text.replace(/[^\d-]/g, ''))),
  );
}

describe('tabella degli otto esempi', () => {
  it('le regole 2026 danno ancora i netti della scheda dopo il rollover del dataset previdenziale', () => {
    expect(LPP_COORDINATION_DEDUCTION_CHF).toBe(26_880);
    const netEUR = buildFiscalExamples(2026).map((row) => row.netAnnualEUR);
    expect(netEUR).toHaveLength(REPORT_NET_EUR.length);
    netEUR.forEach((net, index) => expect(Math.abs(net - REPORT_NET_EUR[index])).toBeLessThanOrEqual(5));
  });

  it('dal 2027 chi ha figli perde la deduzione cantonale: il netto scende, mentre a un single da 80.000 CHF sale', () => {
    const net = (year: 2026 | 2027, id: string) => buildFiscalExamples(year).find((row) => row.id === id)!.netAnnualCHF;
    for (const id of ['married-dual-income-2kids-80', 'married-single-income-2kids-80', 'lone-parent-1kid-60']) {
      expect(net(2027, id), id).toBeLessThan(net(2026, id) - 100);
    }
    // Secondo scaglione IRPEF fino a 55.000 EUR: il 10% dei 5.000 EUR in più.
    expect(net(2027, 'single-80') - net(2026, 'single-80')).toBeGreaterThan(400);
    expect(net(2027, 'single-80') - net(2026, 'single-80')).toBeLessThan(500 / FISCAL_EXAMPLES_FX);
  });

  it('il file degli esempi coincide col motore, anno compreso', () => {
    const rows = buildFiscalExamples();
    expect(examples.year).toBe(FISCAL_EXAMPLES_YEAR);
    expect(examples.fx).toBe(FISCAL_EXAMPLES_FX);
    expect(examples.rows).toHaveLength(8);
    examples.rows.forEach((row, index) => {
      expect(row.id).toBe(rows[index].id);
      expect(row.tariff).toBe(rows[index].tariff);
      expect(row.sourceTaxCHF).toBe(Math.round(rows[index].sourceTaxCHF));
      expect(row.netAnnualCHF).toBe(Math.round(rows[index].netAnnualCHF));
      expect(row.netAnnualEUR).toBe(Math.round(rows[index].netAnnualEUR));
    });
  });

  it.each(LOCALES)('la tabella %s riporta i netti del motore, l’anno delle regole e le ipotesi', (locale) => {
    const html = renderFiscalExamplesTable(locale);
    const rows = tableNumbers(html);
    expect(rows).toHaveLength(examples.rows.length);
    rows.forEach(([gross, netCHF, netEUR], index) => {
      expect(gross).toBe(examples.rows[index].grossCHF);
      expect(netCHF).toBe(examples.rows[index].netAnnualCHF);
      expect(netEUR).toBe(examples.rows[index].netAnnualEUR);
    });
    const text = html.replace('fiscal-examples-2026', '');
    expect(text.split(String(FISCAL_EXAMPLES_YEAR)).length - 1).toBeGreaterThanOrEqual(2);
    expect(text.replace(formatUpdatedDate(FISCAL_PARAMS_UPDATED_AT, locale), '')).not.toContain('2026');
    const [net, tariff] = buildSimulationFaq(locale).map((entry) => entry.a);
    expect(net).toContain(String(FISCAL_EXAMPLES_YEAR));
    // Gli importi della tariffa vengono dallo stesso file: l'anno scritto accanto è il suo.
    expect(tariff).toMatch(new RegExp(`(?:tariffa|Tarif|barème) ${FISCAL_EXAMPLES_YEAR}|${FISCAL_EXAMPLES_YEAR} tariff`));
    expect(html).toContain(locale === 'en' ? '1.0841' : '1,0841');
    expect(html).toContain(formatUpdatedDate(FISCAL_PARAMS_UPDATED_AT, locale));
    expect(html).toMatch(/R, S, T, U/);
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it.each(LOCALES)('/calcola-stipendio/ (%s): la tabella sta nel main dopo l introduzione, una volta sola', (locale) => {
    const main = calculatorMainBlocks(locale);
    expect(main[0]).toContain('<form method="get"');
    // Il posto del calcolatore sta prima: la tabella non compare nella prima schermata.
    expect(main[1]).toMatch(/^<div aria-hidden="true" data-calculator-reserve style="min-height:100vh">/);
    expect(main[2]).toBe(renderFiscalExamplesTable(locale));
    expect(main[2]).toMatch(/^<section id="fiscal-examples-2026">/);
    expect(main.join('')).not.toMatch(/<(?:aside|details)\b/);
    const out = injectCalculatorSeoContent('<html><body><main></main></body></html>', locale);
    expect(out).toContain('id="calc-seo-block"');
    // Il limite dello scaglione cambia a Capodanno: il testo dà i due anni e non dipende dalla data della build.
    const number = new Intl.NumberFormat(locale);
    const limits = out.slice(out.indexOf('id="calc-seo-block"'));
    expect(limits).toMatch(new RegExp(`${number.format(50_000)}[^)]{0,40}2026[^)]*${number.format(55_000)}[^)]{0,40}2027`));
    expect(out).not.toContain(renderFiscalExamplesTable(locale, { bare: true }));
    expect(out).not.toMatch(/A\/B\/C\/F/);
    expect(out).not.toMatch(/\bF \((?:frontaliere italiano|Italian cross-border|italienischer Grenzgänger|frontalier italien)/);
    expect(out).not.toMatch(/(?:tabella ridotta|reduced table|reduzierten Tabelle|barème réduit)/);
  });
});

describe('blocco del simulatore a cavallo di Capodanno', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  const blocksBuiltAt = async (instant: string) => {
    vi.useFakeTimers({ now: new Date(instant), toFake: ['Date'] });
    vi.resetModules();
    const { BUILD_TARIFF_YEAR } = await import('../build-plugins/shared/buildTariffYear');
    const plugin = await import('../build-plugins/staticPagesPlugin');
    const blocks = LOCALES.map((locale) => {
      const out = plugin.injectCalculatorSeoContent('<html><body><main></main></body></html>', locale);
      return out.slice(out.indexOf('<aside id="calc-seo-block"'));
    });
    return { year: BUILD_TARIFF_YEAR, blocks };
  };

  it('una build del 2026 e una del 2027 danno lo stesso testo, con 50.000 EUR nel 2026 e 55.000 EUR nel 2027', async () => {
    const before = await blocksBuiltAt('2026-12-31T23:59:00+01:00');
    const after = await blocksBuiltAt('2027-01-01T00:00:00+01:00');
    expect([before.year, after.year]).toEqual([2026, 2027]);
    // Il calcolatore passa al 2027 da solo: se la pagina generata nel 2026 e' ancora online, dice gia' il limite giusto.
    expect(after.blocks).toEqual(before.blocks);
    LOCALES.forEach((locale, index) => {
      const number = new Intl.NumberFormat(locale);
      expect(after.blocks[index]).toMatch(new RegExp(`${number.format(50_000)}[^)]{0,40}2026[^)]*${number.format(55_000)}[^)]{0,40}2027`));
    });
  });
});

describe('/calcola-stipendio/: la pagina emessa', () => {
  const ROUTES: Record<Locale, string> = {
    it: 'calcola-stipendio', en: 'en/calculate-salary', de: 'de/gehalt-berechnen', fr: 'fr/calculer-salaire',
  };

  it('porta la tabella, con le tariffe R0 e T2, dentro il main dopo l introduzione, in quattro lingue', async () => {
    const pages = await emitStaticPages('/calcola-stipendio/', Object.values(ROUTES));
    for (const locale of LOCALES) {
      const html = pages[ROUTES[locale]];
      const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
      const table = main.indexOf('fiscal-examples-2026');
      expect(table, locale).toBeGreaterThan(main.indexOf('<form method'));
      expect(table, locale).toBeGreaterThan(main.indexOf('data-calculator-reserve'));
      const section = main.slice(table, main.indexOf('</section>', table));
      expect(section, locale).toContain('R0');
      expect(section, locale).toContain('T2');
      expect(html.split('<table').length - 1, locale).toBeGreaterThanOrEqual(1);
      expect(html.split('fiscal-examples-2026').length - 1, locale).toBe(1);
      expect(main, locale).not.toMatch(/<aside[^>]*>(?:(?!<\/aside>)[\s\S])*fiscal-examples-2026/);
    }

    // The translated pages have no entry of their own in seo-pages.ts: they used
    // to fall back to the slug («Salary Calculator») with a generic description.
    const text = (html: string, pattern: RegExp): string => html.match(pattern)?.[1] ?? '';
    for (const [locale, dictionary] of [['en', EN], ['de', DE], ['fr', FR]] as const) {
      const html = pages[ROUTES[locale]];
      const title = text(html, /<title>([^<]*)<\/title>/);
      expect(title, locale).toContain(String(headlineYear()));
      expect(title, locale).toContain('| Frontaliere Ticino');
      expect(text(html, /<h1[^>]*>([^<]*)<\/h1>/), locale)
        .toBe(withYear((dictionary as Record<string, string>)['seoContent.calculatorIndex.title'], headlineYear()));
      const description = text(html, /<meta name="description" content="([^"]*)"/);
      expect(description, locale).toMatch(/10[.,\s]000/);
      expect(description, locale).not.toContain('…');
    }
  }, 120_000);
});

describe('FAQ della simulazione nuovi frontalieri', () => {
  const entry = (SEO_PAGES_METADATA as Record<string, { structuredData: Array<Record<string, any>> }>).newFrontierTaxSim;
  const faqPage = entry.structuredData.find((node) => node['@type'] === 'FAQPage')!;
  const names: string[] = faqPage.mainEntity.map((item: any) => item.name);

  it('nessun doppione di domanda o di risposta', () => {
    expect(new Set(names).size).toBe(names.length);
    const answers: string[] = faqPage.mainEntity.map((item: any) => item.acceptedAnswer.text);
    expect(new Set(answers).size).toBe(answers.length);
  });

  it('contiene le cinque domande nuove con i numeri del motore', () => {
    for (const { q, a } of buildSimulationFaq('it')) {
      const found = faqPage.mainEntity.find((item: any) => item.name === q);
      expect(found?.acceptedAnswer.text).toBe(a);
    }
    const first = buildSimulationFaq('it')[0].a;
    const single60 = examples.rows.find((row) => row.id === 'single-60')!;
    const formatted = single60.netAnnualEUR.toLocaleString('it-IT').replace(/ /g, '.');
    expect(first.replace(/\./g, '')).toContain(String(single60.netAnnualEUR));
    expect(formatted.length).toBeGreaterThan(0);
  });

  it.each(LOCALES)('imposta sostitutiva R19 (%s): origine D.L. 113/2024, finestra 2018-2023, niente "in vigore dal 2024" per il D.Lgs.', (locale) => {
    const text = buildSimulationFaq(locale)[4].a;
    expect(text).toMatch(/113\/2024/);
    expect(text).toMatch(/art\. 6|Art\. 6/);
    expect(text).toMatch(/221/);
    expect(text).toMatch(/117\/2026/);
    expect(text).toMatch(/Allegato H|Annex H|Anlage H|annexe H/);
    // L. 242/2026, art. 1 c. 385: i comuni di Como e Varese con lavoro nei Grigioni.
    expect(text).toMatch(/Allegato I-bis|Annex I-bis|Anlage I-bis|annexe I-bis/);
    expect(text).toMatch(/242\/2026/);
    expect(text).toMatch(/17\.? (?:luglio|July|Juli|juillet) 2023/);
    expect(text).toMatch(/31\.? (?:dicembre|December|Dezember|décembre) 2018/);
    expect(text).not.toMatch(/in vigore dal 2024|in force since 2024|seit 2024 in Kraft|en vigueur depuis 2024/);
    expect(text).not.toMatch(/già prima del 17|already working before 17|schon vor dem 17|déjà avant le 17/);
  });

  it('francese: importi con spazio non separabile, mai con spazio normale tra le migliaia', () => {
    for (const item of buildSimulationFaq('fr')) expect(item.a).not.toMatch(/\d \d{3}\b/);
    expect(renderFiscalExamplesTable('fr')).not.toMatch(/\d \d{3}\b/);
  });

  it.each(LOCALES)('tabella %s: il cambio 1,0841 e dichiarato illustrativo fisso, senza data di mercato', (locale) => {
    const html = renderFiscalExamplesTable(locale);
    expect(html).toMatch(/illustrativo fisso|fixed illustrative|fester Beispielkurs|illustratif fixe/);
    expect(buildSimulationFaq(locale)[0].a).toMatch(/illustrativo fisso|fixed illustrative|fester Beispielkurs|illustratif fixe/);
  });

  it('il 2027 riporta la legge di bilancio approvata, non più una proposta', () => {
    const text = buildSimulationFaq('it')[3].a;
    expect(text).toMatch(/approvata in via definitiva il 29 dicembre 2026/);
    expect(text).toMatch(/per il solo 2027 il secondo scaglione IRPEF \(33%\) fino a 55\.000 €/);
    expect(text).not.toMatch(/proposta|non legge/);
    expect(text).toMatch(/tariffa ticinese 2027 .* è pubblicata \(AFC, 10 dicembre 2026\)/);
  });

  it.each(['en', 'de', 'fr'] as const)('traduzione %s: stesse domande, nessun doppione, stessi numeri', (locale) => {
    const clone = JSON.parse(JSON.stringify(faqPage));
    translateFaqPage(clone, locale);
    const translated: string[] = clone.mainEntity.map((item: any) => item.name);
    expect(new Set(translated).size).toBe(translated.length);
    expect(translated).toHaveLength(names.length);
    // Ogni domanda e' stata tradotta: nessuna resta in italiano.
    for (const [index, name] of translated.entries()) expect(name).not.toBe(names[index]);
    // Stessi importi (l'ordine delle parole cambia da una lingua all'altra): confronto tra insiemi ordinati.
    const digits = (text: string) =>
      (text.replace(/https?:\/\/\S+/g, '').match(/\d+(?:[.,’ \u00a0]\d{3})*/g) ?? [])
        .map((token) => token.replace(/\D/g, ''))
        .filter((token) => token.length >= 4)
        .sort();
    const itAnswers = buildSimulationFaq('it').map((item) => digits(item.a));
    const localAnswers = buildSimulationFaq(locale).map((item) => digits(item.a));
    expect(localAnswers).toEqual(itAnswers);
  });

  it('nessuna FAQ, HowTo o testo parla di comune di residenza ne di tabelle A/B/C/H per i nuovi', () => {
    const serialized = JSON.stringify(entry.structuredData);
    expect(serialized).not.toMatch(/comune di residenza/i);
    expect(serialized).not.toMatch(/tabella A\/B\/C\/H/);
    expect(serialized).not.toMatch(/\(A, B, C o H\)\./);
    expect(serialized).toMatch(/R, S, T/);
    const model = entry.structuredData.find((node) => node['@type'] === 'CreativeWork');
    expect(model?.dateModified).toBe(FISCAL_PARAMS_UPDATED_AT);
  });

  it('il testo visibile contiene tutte le domande: nessun limite di 5 per questa pagina', () => {
    expect(visibleFaqLimit('/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/')).toBe(Number.POSITIVE_INFINITY);
    expect(visibleFaqLimit('/tasse-e-pensione/credito-imposta/')).toBe(5);
    expect(names.length).toBeGreaterThan(5);
  });
});

describe('correzioni D7 sulle altre pagine', () => {
  it('80.000 sposato 2 figli: titolo, testo e calcolo coerenti (lordo + assegni nella base)', () => {
    const { data } = shell.resolveScenarioData('/calcola-stipendio/stipendio-netto-80000-chf-sposato-2-figli');
    const allowance = 2 * 2580;
    const base = 80000 + allowance;
    const flat = (text: string) => text.replace(/[’'.\s ]/g, '');
    expect(flat(data.advice)).toContain(String(base));
    expect(flat(data.advice)).toContain('80000');
    expect(flat(data.table!.caption)).toContain('80000');
    expect(flat(data.table!.caption)).toContain(String(allowance));
    expect(flat(data.faqs[0].a)).toContain('80000');
    // Le tariffe dei nuovi frontalieri sono R/S/T/U.
    expect(data.tiles.map((tile) => tile.value).join(' ')).toMatch(/R · S · T · U/);
  });

  it('oltre 20 km: nessuna definizione per data di inizio, visibile e dati strutturati identici', () => {
    for (const locale of LOCALES) {
      for (const item of OVER20_FAQ[locale]) expect(item.a).not.toMatch(/17 luglio 2023 in poi|on or after 17 July|ab dem 17\. Juli|dès le 17 juillet/);
    }
    const { data } = shell.resolveScenarioData('/calcola-stipendio/nuovi-frontalieri-oltre-20-km');
    expect(data.faqs.slice(0, 2)).toEqual([...OVER20_FAQ.it]);
    const source = readFileSync(new URL('../services/seo/seo-landing.ts', import.meta.url), 'utf8');
    expect(source).toContain('OVER20_FAQ.it[0].q');
    expect(source).toContain('OVER20_FAQ.it[1].a');
  });

  it('il componente NewFrontierTaxSimHub parla di tariffe R, S, T, U e non chiede il comune', () => {
    const source = readFileSync(new URL('../components/fisco/NewFrontierTaxSimHub.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\(A, B, C o H\)|\(A, B, C or H\)|\(A, B, C ou H\)|\(A, B, C oder H\)/);
    expect(source).not.toMatch(/comune di residenza|and municipality to get|Wohngemeinde ein|commune de residence pour/);
    expect(source.match(/R, S, T/g)!.length).toBeGreaterThanOrEqual(8);
  });

  it('salaryHubArticles usa gli assegni 2.580 del motore, non 3.000', () => {
    const source = readFileSync(new URL('../build-plugins/salaryHubArticles.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/CHF 250|3'000|3,000 per year/);
    expect(source).toContain('SWISS_CHILD_ALLOWANCE_ANNUAL');
  });
});
