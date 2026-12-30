import { describe, expect, it, vi } from 'vitest';
import { compareNet, generatePageHtml, scenarioMetaTitle, withholdingRates } from '@/build-plugins/salaryHubContent';
import { EVERGREEN_ARTICLES, progressionFigures } from '@/build-plugins/salaryHubArticles';
import { buildTierGroupsForLocale } from '@/build-plugins/salaryHubIndex';
import { TITLE_MAX_CHARS } from '@/build-plugins/shared/titleSuffix';
import { italianPercent } from '@/build-plugins/shared/italianPercent';
import { calculateSimulation } from '@/services/calculationService';
import { generateAllScenarios, scenarioToInputs, type SalaryHubScenario } from '@/build-plugins/salaryHubScenarios';
import type { SimulationResult } from '@/types';

// Cifre attese scritte per la tariffa 2026: la build dei test resta su quell'anno.
vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

const result = (chNet: number, itNet: number): SimulationResult =>
  ({
    chResident: { netIncomeAnnual: chNet },
    itResident: { netIncomeAnnual: itNet },
    exchangeRate: 1.1,
  }) as unknown as SimulationResult;

describe('compareNet', () => {
  it('premia il permesso B quando il residente netta di piu', () => {
    expect(compareNet(result(56440, 47789))).toMatchObject({ winner: 'resident', gapCHF: 8651 });
  });

  it('premia il permesso G quando il frontaliere netta di piu', () => {
    expect(compareNet(result(103160, 115760))).toMatchObject({ winner: 'frontier', gapCHF: 12600 });
  });

  it('dichiara parita sotto il franco', () => {
    expect(compareNet(result(50000, 50000.4))).toEqual({ winner: 'tie', gapCHF: 0, gapEUR: 0 });
  });

  it('converte il divario in euro al cambio della simulazione', () => {
    expect(compareNet(result(100, 200)).gapEUR).toBeCloseTo(110);
  });
});

describe('salary hub withholding FAQ', () => {
  it.each([
    ['it', 'Imposta alla fonte Ticino'],
    ['en', 'Ticino tax at source'],
    ['de', 'Tessiner Quellensteuer'],
    ['fr', 'Impôt à la source tessinois'],
  ] as const)('ties both ordinary and cross-border rates to table amounts in %s', (locale, rowLabel) => {
    const scenario: SalaryHubScenario = {
      salary: 80_000,
      frontierType: 'NEW',
      maritalStatus: 'SINGLE',
      children: 0,
      distanceZone: 'WITHIN_20KM',
    };
    const result = calculateSimulation(scenarioToInputs(scenario));
    const html = generatePageHtml(scenario, result, locale, generateAllScenarios(), '/tmp');
    const faqScripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    const faq = faqScripts
      .map((match) => JSON.parse(match[1]))
      .find((json) => json['@type'] === 'FAQPage');
    const answer = faq.mainEntity.find((item: { acceptedAnswer: { text: string } }) =>
      item.acceptedAnswer.text.includes(locale === 'en' ? 'ordinary Ticino tax at source' : locale === 'de' ? 'ordentliche Tessiner Quellensteuer' : locale === 'fr' ? "impôt ordinaire à la source tessinois" : 'imposta ordinaria alla fonte ticinese'),
    ).acceptedAnswer.text as string;

    const withholdingRow = [...html.matchAll(/<tr>\s*<td>\s*([^<]*?)\s*<\/td>\s*<td class=(?:"num"|num)>\s*([^<]*)\s*<\/td>\s*<td class=(?:"num"|num)>\s*([^<]*)\s*<\/td>\s*<\/tr>/g)]
      .find((match) => match[1].toLowerCase().includes(rowLabel.toLowerCase()));
    expect(withholdingRow).toBeDefined();
    const rowAmounts = [withholdingRow![2], withholdingRow![3]].map((cell) => Number(cell.replace(/[^\d]/g, '')));
    // The cross-border tariff (R, from the official AFC TI 2026 file) embeds the 80% cap of
    // the 2020 agreement (art. 3): the amount is at most 80% of the ordinary one, not exactly
    // 80% (R0N 8.90% vs A0N 11.20% at CHF 6'667/month: 7'120 vs 8'960 = 79.5%).
    expect(rowAmounts[1]).toBeLessThanOrEqual(Math.round(rowAmounts[0] * 0.8));
    expect(rowAmounts[1]).toBe(7120);
    expect(rowAmounts[0]).toBe(8960);
    const faqAmounts = [...answer.matchAll(/CHF\s*([\d][\d.,’'\u202f ]*)\s*\((\d{1,2}[.,]\d{2})\s*%\)/g)];
    expect(faqAmounts).toHaveLength(2);

    for (const [index, match] of faqAmounts.entries()) {
      const faqAmount = Number(match[1].replace(/[^\d]/g, ''));
      const statedRate = Number(match[2].replace(',', '.'));
      const tableAmount = rowAmounts[index];
      expect(faqAmount).toBe(tableAmount);
      expect(statedRate).toBeCloseTo((tableAmount / scenario.salary) * 100, 2);
    }
  });
});

describe('salary hub: la meta dice la stessa imposta alla fonte del corpo', () => {
  const scenarios = generateAllScenarios();
  // Ogni fascia, ogni famiglia: la meta stampava il carico totale (27,7% a
  // 80.000 CHF) sotto il nome di «aliquota», contro l'11,2% della tabella.
  const sample = scenarios.filter((s) => [40_000, 75_000, 80_000, 150_000].includes(s.salary));

  const metaOf = (html: string) =>
    /<meta[^>]*name="?description"?[^>]*content="([^"]*)"/.exec(html)?.[1] ?? '';
  const withholdingCell = (html: string) => {
    const row = [...html.matchAll(/<tr>\s*<td>\s*([^<]*?)\s*<\/td>\s*<td class=(?:"num"|num)>\s*([^<]*)\s*<\/td>\s*<td class=(?:"num"|num)>\s*([^<]*)\s*<\/td>\s*<\/tr>/g)]
      .find((match) => match[1].includes('Imposta alla fonte Ticino'));
    return Number(row![3].replace(/[^\d]/g, ''));
  };

  it('in tutti gli scenari delle fasce campione', () => {
    expect(sample.length).toBeGreaterThan(80);
    for (const scenario of sample) {
      const result = calculateSimulation(scenarioToInputs(scenario));
      const html = generatePageHtml(scenario, result, 'it', scenarios, '/tmp');
      const meta = metaOf(html);
      const stated = /Imposta alla fonte (\d{1,2},\d)%( con assegni)? \(tabella ([ABHRSU])\)/.exec(meta);
      const label = JSON.stringify(scenario);
      expect(stated, `${label}: ${meta}`).not.toBeNull();
      // Gli assegni familiari fanno parte del salario imponibile: base unica, e dichiarata.
      const base = scenario.salary + result.chResident.familyAllowance;
      expect(Math.abs(Number(stated![1].replace(',', '.')) - (withholdingCell(html) / base) * 100), label)
        .toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Boolean(stated![2]), label).toBe(scenario.children > 0);
      expect(html.includes('del lordo, assegni familiari compresi'), label).toBe(scenario.children > 0);
      expect(['R', 'S', 'U'].includes(stated![3]), label)
        .toBe(scenario.frontierType === 'NEW' && scenario.distanceZone === 'WITHIN_20KM');
      expect(meta, label).not.toMatch(/\b1 figli\b/);
      // Il peso di tutte le imposte compare solo con il suo nome, e solo per chi paga anche in Italia.
      const total = `${result.itResident.details.effectiveRate.toFixed(1).replace('.', ',')}%`;
      const labelled = `Imposte totali tra Svizzera e Italia: circa ${total}`;
      expect(html.includes(labelled), label).toBe(scenario.frontierType === 'NEW');
      if (scenario.frontierType === 'NEW') expect(html.split(labelled).join(''), label).not.toContain(total);
    }
  });

  // File AFC tar26ti: aliquota di tabella sul lordo annuo; con un figlio la base
  // comprende gli assegni familiari (65.000 + 2.580 e 75.000 + 2.580).
  it.each([
    [80_000, 'SINGLE', 0, 'NEW', 'R', 8.9],
    [80_000, 'SINGLE', 0, 'OLD', 'A', 11.2],
    [80_000, 'MARRIED', 0, 'NEW', 'S', 4.9],
    [80_000, 'MARRIED', 0, 'OLD', 'B', 6.2],
    [75_000, 'SINGLE', 0, 'NEW', 'R', 8.4],
    [75_000, 'SINGLE', 1, 'NEW', 'U', 3.5],
    [75_000, 'SINGLE', 1, 'OLD', 'H', 4.4],
    [100_000, 'SINGLE', 0, 'NEW', 'R', 10.4],
    [100_000, 'MARRIED', 0, 'NEW', 'S', 6.8],
    [150_000, 'SINGLE', 0, 'NEW', 'R', 13.6],
    [150_000, 'SINGLE', 0, 'OLD', 'A', 17.1],
  ] as const)('%i CHF %s con %i figli, %s: tabella %s al %f%', (salary, maritalStatus, children, frontierType, table, rate) => {
    const scenario: SalaryHubScenario = { salary, maritalStatus, children, frontierType, distanceZone: 'WITHIN_20KM' };
    const { actualPct, actualTariff } = withholdingRates(scenario, calculateSimulation(scenarioToInputs(scenario, 2026)));
    expect(actualTariff).toBe(table);
    expect(Math.round(actualPct * 10) / 10).toBe(rate);
  });

  it('ogni meta, in quattro lingue, porta l aliquota e sta intera nel limite', () => {
    for (const scenario of sample) {
      const result = calculateSimulation(scenarioToInputs(scenario));
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const meta = metaOf(generatePageHtml(scenario, result, locale, scenarios, '/tmp'));
        expect(meta, `${locale} ${JSON.stringify(scenario)}`).toMatch(/\d[.,]\d ?%/);
        expect(meta).not.toContain('…');
      }
    }
  });

  it('dal 2027 avvisa i nuovi frontalieri con figli, e solo loro', () => {
    for (const scenario of scenarios.filter((s) => s.salary === 75_000)) {
      const html = generatePageHtml(scenario, calculateSimulation(scenarioToInputs(scenario)), 'it', scenarios, '/tmp');
      const applies = scenario.frontierType === 'NEW' && scenario.children > 0;
      const within = scenario.distanceZone === 'WITHIN_20KM';
      expect(html.includes('i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono.'), JSON.stringify(scenario)).toBe(applies && within);
      expect(html.includes("da 715 a 2'730 franchi l'anno"), JSON.stringify(scenario)).toBe(applies && !within);
      expect(html.includes('Di solito una parte dell\'aumento si recupera'), JSON.stringify(scenario)).toBe(applies);
    }
  });

  it('nel testo delle quattro lingue l aliquota del frontaliere e quella della tabella', () => {
    const scenario = scenarios.find((s) => s.salary === 80_000 && s.children === 0
      && s.maritalStatus === 'SINGLE' && s.frontierType === 'NEW' && s.distanceZone === 'WITHIN_20KM')!;
    const result = calculateSimulation(scenarioToInputs(scenario));
    const { actualPct, ordinaryPct, actualTariff, ordinaryTariff } = withholdingRates(scenario, result);
    expect([actualTariff, ordinaryTariff]).toEqual(['R', 'A']);
    for (const [locale, sentence] of [
      ['it', /si usa la tabella R, cioè l'(\d+,\d+)% del lordo; un residente in Svizzera paga l'(\d+,\d+)% con la tabella A/],
      ['en', /table R for this cross-border worker takes (\d+\.\d+)% of gross pay, while a Swiss resident pays (\d+\.\d+)% under table A/],
      ['de', /gilt Tarif R mit (\d+,\d+)% des Bruttolohns, für Einwohner der Schweiz Tarif A mit (\d+,\d+)%/],
      ['fr', /relève du barème R, soit (\d+,\d+) % du salaire brut, et un résident suisse du barème A, soit (\d+,\d+) %/],
    ] as const) {
      const html = generatePageHtml(scenario, result, locale, scenarios, '/tmp').replace(/&#39;|&#x27;/g, "'");
      const match = sentence.exec(html);
      expect(match, locale).not.toBeNull();
      expect(Number(match![1].replace(',', '.'))).toBeCloseTo(actualPct, 2);
      expect(Number(match![2].replace(',', '.'))).toBeCloseTo(ordinaryPct, 2);
    }
  });

  it('l indice dichiara per ogni fascia le aliquote dei suoi scenari', () => {
    const results = new Map(scenarios.map((s) => [s, calculateSimulation(scenarioToInputs(s))]));
    for (const tier of buildTierGroupsForLocale(scenarios, 'it', results)) {
      const rates = scenarios.filter((s) => s.salary === tier.salary)
        .map((s) => withholdingRates(s, results.get(s)!).actualPct);
      const stated = [...tier.methodology.matchAll(/(\d+,\d) % (?=al|del)/g)].map((m) => Number(m[1].replace(',', '.')));
      expect(stated).toEqual([Math.min(...rates), Math.max(...rates)].map((n) => Math.round(n * 10) / 10));
    }
    expect(buildTierGroupsForLocale(scenarios, 'it', results).map((t) => t.methodology).join())
      .not.toContain('tra l’8 % e il 13 %');
  });

  it('l articolo sulla progressione usa le cifre del motore e non dichiara un pareggio', () => {
    const results = new Map(scenarios.map((s) => [s, calculateSimulation(scenarioToInputs(s))]));
    const figures = progressionFigures({ scenarios, results });
    expect(figures.regimeGaps.every(({ gap }) => gap > 1000)).toBe(true);
    const article = EVERGREEN_ARTICLES.find((a) => a.titles.it.startsWith('Da 50.000'))!;
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const text = article.body(locale, { scenarios, results })
        + JSON.stringify(article.faqItems(locale, { scenarios, results }));
      expect(text).not.toMatch(/60[.,'’ ]?000-70|5-7 ?%|15-20 ?%/);
      expect(text).toContain(Math.round(figures.steps[0].net).toLocaleString('de-CH'));
    }
  });
});

describe('italianPercent', () => {
  it.each([
    [8.9, 'il', "l'8,9 %"],
    [11.2, 'dal', "dall'11,2 %"],
    [1.8, 'al', "all'1,8 %"],
    [0.4, 'dal', 'dallo 0,4 %'],
    [10.4, 'del', 'del 10,4 %'],
    [18, 'il', 'il 18,0 %'],
  ] as const)('%s con «%s» diventa «%s»', (value, preposition, expected) => {
    expect(italianPercent(value, preposition)).toBe(expected);
  });
});

describe('titolo degli scenari', () => {
  const scenarios = generateAllScenarios();

  it.each(['it', 'en', 'de', 'fr'] as const)('%s: a parole, unico per scenario e intero nei risultati di ricerca', (locale) => {
    const titles = scenarios.map((scenario) => scenarioMetaTitle(scenario, locale));
    expect(new Set(titles).size).toBe(scenarios.length);
    for (const title of titles) {
      expect(title.length, title).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(title).not.toMatch(/[≤>]|\b\d[cefK]\b|verh\./);
    }
  });

  it('dice importo, regime e famiglia', () => {
    const scenario: SalaryHubScenario = {
      salary: 100_000, frontierType: 'OLD', maritalStatus: 'MARRIED', children: 2, distanceZone: 'WITHIN_20KM',
    };
    expect(scenarioMetaTitle(scenario, 'it')).toBe("Stipendio netto 100'000 CHF: vecchio frontaliere sposato, 2 figli");
    expect(scenarioMetaTitle({ ...scenario, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0 }, 'de'))
      .toBe("Nettolohn CHF 100'000: neuer Grenzgänger");
    expect(scenarioMetaTitle({ ...scenario, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone: 'OVER_20KM' }, 'fr'))
      .toBe("Salaire net CHF 100'000 : à plus de 20 km de la frontière");
  });
});
