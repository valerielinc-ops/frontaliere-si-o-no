import { describe, expect, it } from 'vitest';
import { compareNet, generatePageHtml, withholdingRates } from '@/build-plugins/salaryHubContent';
import { EVERGREEN_ARTICLES, progressionFigures } from '@/build-plugins/salaryHubArticles';
import { buildTierGroupsForLocale } from '@/build-plugins/salaryHubIndex';
import { italianPercent } from '@/build-plugins/shared/italianPercent';
import { calculateSimulation } from '@/services/calculationService';
import { generateAllScenarios, scenarioToInputs, type SalaryHubScenario } from '@/build-plugins/salaryHubScenarios';
import type { SimulationResult } from '@/types';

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
    ['en', 'Ticino withholding tax'],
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
      item.acceptedAnswer.text.includes(locale === 'en' ? 'ordinary Ticino withholding tax' : locale === 'de' ? 'ordentliche Tessiner Quellensteuer' : locale === 'fr' ? "impôt ordinaire à la source tessinois" : 'imposta ordinaria alla fonte ticinese'),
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
      const stated = /Imposta alla fonte (\d{1,2},\d{2})% \(tariffa ([ABHRSU])\)/.exec(meta);
      const label = JSON.stringify(scenario);
      expect(stated, `${label}: ${meta}`).not.toBeNull();
      expect(Number(stated![1].replace(',', '.')), label)
        .toBeCloseTo((withholdingCell(html) / scenario.salary) * 100, 2);
      expect(['R', 'S', 'U'].includes(stated![2]), label)
        .toBe(scenario.frontierType === 'NEW' && scenario.distanceZone === 'WITHIN_20KM');
      expect(meta, label).not.toMatch(/\b1 figli\b/);
      // Il carico totale non deve piu' comparire come percentuale fiscale.
      expect(html, label).not.toContain(`${result.itResident.details.effectiveRate.toFixed(1)}%`);
    }
  });

  it('nel testo delle quattro lingue l aliquota del frontaliere e quella della tabella', () => {
    const scenario = scenarios.find((s) => s.salary === 80_000 && s.children === 0
      && s.maritalStatus === 'SINGLE' && s.frontierType === 'NEW' && s.distanceZone === 'WITHIN_20KM')!;
    const result = calculateSimulation(scenarioToInputs(scenario));
    const { actualPct, ordinaryPct, actualTariff, ordinaryTariff } = withholdingRates(scenario, result);
    expect([actualTariff, ordinaryTariff]).toEqual(['R', 'A']);
    for (const [locale, sentence] of [
      ['it', /si usa la tariffa R, cioè l'(\d+,\d+)% del lordo; un residente in Svizzera paga l'(\d+,\d+)% con la tariffa A/],
      ['en', /tariff R for this cross-border worker takes (\d+\.\d+)% of gross pay, while a Swiss resident pays (\d+\.\d+)% under tariff A/],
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
