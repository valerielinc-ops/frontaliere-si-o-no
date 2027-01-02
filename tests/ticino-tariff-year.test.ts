import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_INPUTS } from '@/constants';
import { buildFiscalExamples } from '@/services/fiscalExamples';
import { calculateMunicipalityTaxImpact, calculateSeasonalScenario, calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear, TI_WITHHOLDING_TARIFF_YEAR } from '@/services/ticinoTariffYear';
import { ticinoTariffCode } from '@/services/withholdingTariffTi';
import { getPermitGSwissTaxRate } from '@/components/guide/PermitCompare';
import { getWithholdingRate } from '@/components/calculator/PayslipSimulator';
import { getRalComparatorSwissTaxRate } from '@/components/calculator/RalComparator';
import { buildChecklist } from '@/components/shared/leadMagnetChecklists';

/** Ultimo istante del 2026 e primo del 2027 in Svizzera (CET, UTC+1). */
const LAST_OF_2026 = '2026-12-31T22:59:59.999Z';
const FIRST_OF_2027 = '2026-12-31T23:00:00Z';

const at = <T,>(instant: string, run: () => T): T => {
  vi.setSystemTime(new Date(instant));
  return run();
};
const both = <T,>(run: () => T): [T, T] => [at(LAST_OF_2026, run), at(FIRST_OF_2027, run)];

afterEach(() => { vi.useRealTimers(); });

const family = {
  ...DEFAULT_INPUTS, annualIncomeCHF: 65_000, maritalStatus: 'MARRIED' as const, spouseWorks: false, children: 2, familyMembers: 4,
};
const withheld = (result: ReturnType<typeof calculateSimulation>) => {
  const row = result.itResident.breakdown.find(({ label }) => /^calc\.source(CHPartial|ChFull)/.test(label))!;
  return { code: row.label.split('|')[1], chf: Math.round(-row.amount) };
};

describe('anno della tariffa ticinese', () => {
  it('cambia alla mezzanotte svizzera e resta sull\'ultima tariffa pubblicata', () => {
    expect(defaultTicinoCalculatorTaxYear(new Date(LAST_OF_2026))).toBe(2026);
    expect(defaultTicinoCalculatorTaxYear(new Date(FIRST_OF_2027))).toBe(2027);
    expect(defaultTicinoCalculatorTaxYear(new Date('2028-06-01T12:00:00Z'))).toBe(2027);
  });

  const year = () => ({ ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear() });

  it('chi non passa un anno resta sul 2026 dichiarato nei testi', () => {
    expect(TI_WITHHOLDING_TARIFF_YEAR).toBe(2026);
    const [before, after] = both(() => calculateSimulation(family));
    expect(after).toEqual(before);
    expect(after.ticinoWithholdingTaxYear).toBe(2026);
  });

  it('il confronto principale passa al 2027 e dichiara l\'anno usato', () => {
    const [before, after] = both(() => calculateSimulation({ ...family, ...year(), frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM' }));
    expect([before.ticinoWithholdingTaxYear, after.ticinoWithholdingTaxYear]).toEqual([2026, 2027]);
    // Nuovo frontaliere, coniuge senza reddito, due figli: dal 2027 niente deduzione cantonale per figli.
    expect(withheld(before)).toEqual({ code: 'S2', chf: 702 });
    expect(withheld(after)).toEqual({ code: 'S2', chf: 2596 });
    expect(before.chResident.details.notes).toContain('calc.notes.standardRates|2026');
    expect(after.chResident.details.notes).toContain('calc.notes.standardRates|2027');
  });

  it.each(['NEW', 'OLD'] as const)('%s fuori dall\'Accordo: tabella ordinaria nel 2026, W/X/Y/Z dal 2027', (frontierWorkerType) => {
    const [before, after] = both(() => calculateSimulation({ ...family, ...year(), frontierWorkerType, distanceZone: 'OVER_20KM' }));
    expect(withheld(before)).toEqual({ code: 'B2', chf: 912 });
    expect(withheld(after)).toEqual({ code: 'X2', chf: 3298 });
    // Chi risiede in Svizzera resta in tabella B, con la deduzione per figli.
    expect(after.chResident.details.notes).toContain('calc.notes.taxTable|B');
    expect(Math.round(after.chResident.taxes)).toBe(912);
  });

  it('80.000 franchi oltre 20 km, coniuge a carico e due figli: 5.450 franchi nel 2027', () => {
    const [, after] = both(() => calculateSimulation({ ...family, ...year(), annualIncomeCHF: 80_000, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM' }));
    expect(withheld(after)).toEqual({ code: 'X2', chf: 5450 });
  });

  it('l\'esempio delle note sui figli torna inserendo 59\'840 franchi nel simulatore', () => {
    const amounts = (distanceZone: 'WITHIN_20KM' | 'OVER_20KM') =>
      both(() => withheld(calculateSimulation({ ...family, ...year(), annualIncomeCHF: 59_840, frontierWorkerType: 'NEW', distanceZone })).chf);
    expect(amounts('WITHIN_20KM')).toEqual([520, 2145]);
    expect(amounts('OVER_20KM')).toEqual([715, 2730]);
    const notes = fs.readFileSync(path.resolve('build-plugins/salaryHubContent.ts'), 'utf8');
    expect(notes.match(/59['’, ]840/g)).toHaveLength(8);
  });

  it('il vecchio frontaliere entro 20 km resta sulla tabella ordinaria', () => {
    const [before, after] = both(() => calculateSimulation({ ...family, ...year(), frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' }));
    expect([withheld(before).chf, withheld(after).chf]).toEqual([912, 912]);
  });

  it('sceglie la lettera per stato civile, posizione e anno', () => {
    const code = (over: object, year: 2026 | 2027) =>
      ticinoTariffCode({ maritalStatus: 'SINGLE', children: 0, spouseWorks: false, abroadOutsideAgreement: true, ...over }, year);
    const cases: [object, string, string][] = [
      [{}, 'A0', 'W0'],
      [{ maritalStatus: 'MARRIED', children: 1 }, 'B1', 'X1'],
      [{ maritalStatus: 'MARRIED', spouseWorks: true }, 'C0', 'Y0'],
      [{ children: 3 }, 'H3', 'Z3'],
      [{ children: 3, abroadOutsideAgreement: false }, 'H3', 'H3'],
      [{ abroadOutsideAgreement: false, newFrontierWithin20km: true }, 'R0', 'R0'],
    ];
    for (const [over, in2026, in2027] of cases) expect([code(over, 2026), code(over, 2027)]).toEqual([in2026, in2027]);
  });

  it.each<[string, () => number]>([
    ['busta paga', () => getWithholdingRate(60_000, 'single', 0)],
    ['confronto RAL', () => getRalComparatorSwissTaxRate(60_000, 'SINGLE')],
    ['permesso G', () => getPermitGSwissTaxRate(60_000, 'new_beyond_20km')],
  ])('%s: segue la data', (_name, run) => {
    const [before, after] = both(run);
    expect(after).toBeGreaterThan(before);
  });
});

/** File del browser che chiamano il motore: ognuno deve passare l'anno in vigore. */
describe('ogni calcolatore passa l\'anno', () => {
  const engine = /\b(calculateSimulation|calculateMunicipalityTaxImpact|calculateSeasonalScenario|getTicinoTaxRate|buildReferenceNetScenario|ticinoTariffRate(?:ForMonthly)?)\(/;
  // Ricevono l'anno: dal risultato mostrato accanto o dalla pagina 2026/2027.
  const yearFromProps: Record<string, string> = {
    'components/calculator/ComparisonChart.tsx': 'ticinoWithholdingTaxYear, annualIncomeCHF',
    'components/calculator/WhatIfSimulator.tsx': 'baseResult.ticinoWithholdingTaxYear',
    'components/shared/leadMagnetChecklists.ts': 'defaultTicinoCalculatorTaxYear(now)',
    'components/fisco/WithholdingRatesHub.tsx': 'computeRate(scenario.code, income, year)',
  };
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });
  const callers = [...walk('components'), ...walk('hooks'), 'services/jobNetEstimate.ts'].filter((file) => engine.test(fs.readFileSync(file, 'utf8')));

  it('nessun calcolatore usa il predefinito 2026', () => {
    expect(callers.length).toBeGreaterThan(12);
    const missing = callers.filter((file) => !fs.readFileSync(file, 'utf8').includes(yearFromProps[file] ?? 'defaultTicinoCalculatorTaxYear()'));
    expect(missing).toEqual([]);
  });

  it('nessun calcolatore applica gli scaglioni IRPEF senza dire l\'anno', () => {
    const files = [...walk('components'), ...walk('hooks'), 'services/offerComparison.ts'];
    const calls = files.flatMap((file) => {
      const source = fs.readFileSync(file, 'utf8');
      const gross = source.match(/\b(?:calculateIrpefGross|irpefMarginalRate)\([^;]*/g) ?? [];
      const full = [...source.matchAll(/\bcalculateItalianFrontierTax\(\{[\s\S]*?\n\s*\}\)/g)].map(([call]) => call);
      return [...gross.map((call) => [file, /Year\(\)|, year\)/.test(call)] as const), ...full.map((call) => [file, /\btaxYear\b/.test(call)] as const)];
    });
    expect(calls.length).toBeGreaterThan(6);
    expect(calls.filter(([, passesYear]) => !passesYear)).toEqual([]);
  });
});

describe('testi e cifre dello stesso anno', () => {
  it('la checklist del nuovo frontaliere cambia anno e aliquote insieme', () => {
    const [before, after] = both(() => JSON.stringify([buildChecklist('tax_checklist', 'it'), buildChecklist('salary_guide', 'it')]));
    expect(before).toContain('nel 2026, senza coniuge');
    expect(after).toContain('nel 2027, senza coniuge');
  });

  it('gli esempi restano sull’anno dichiarato, qualunque sia la data', () => {
    const [before, after] = both(() => [buildFiscalExamples(2026), buildFiscalExamples()]);
    expect(after).toEqual(before);
  });

  /** Le pagine generate leggono l'anno una volta per build: serve un modulo nuovo per ogni data. */
  const buildAt = async (instant: string) => {
    vi.setSystemTime(new Date(instant));
    vi.resetModules();
    const [{ scenarioToInputs }, { calculateSimulation: run }, { generatePageHtml }, { buildSalaryLandingBody }, { buildScenarioIndexHtml }] = await Promise.all([
      import('../build-plugins/salaryHubScenarios'), import('@/services/calculationService'), import('../build-plugins/salaryHubContent'),
      import('../build-plugins/shared/salaryLandingShell'), import('../build-plugins/salaryHubIndex'),
    ]);
    const page = (distanceZone: 'WITHIN_20KM' | 'OVER_20KM', locale: 'it' | 'en' | 'de' | 'fr') => {
      const scenario = { salary: 65_000, frontierType: 'NEW' as const, maritalStatus: 'MARRIED' as const, children: 2, distanceZone };
      return generatePageHtml(scenario, run(scenarioToInputs(scenario)), locale, [scenario], 'dist');
    };
    return {
      page,
      landing: buildSalaryLandingBody({ canonicalPath: '/calcola-stipendio/stipendio-netto-60000-chf-residenza-oltre-20km/', h1Text: 'x', seoDesc: 'x', editorialHtml: '', navHtml: '' }),
      index: buildScenarioIndexHtml({ locale: 'it', allScenarios: [{ salary: 60_000, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone: 'OVER_20KM' }] }),
    };
  };

  it('il confronto fra permessi cambia premi, netti e anno insieme, in quattro lingue', async () => {
    const permitsAt = async (instant: string) => {
      vi.setSystemTime(new Date(instant));
      vi.resetModules();
      const [permits, comparison, { buildSalaryLandingBody }] = await Promise.all([
        import('../build-plugins/shared/permitBreakEven'), import('../build-plugins/comparisons/permitComparison'), import('../build-plugins/shared/salaryLandingShell'),
      ]);
      return {
        breakEven: Object.values(permits.PERMIT_BREAK_EVEN),
        landing: buildSalaryLandingBody({ canonicalPath: '/calcola-stipendio/simula-cambio-residenza/', h1Text: 'x', seoDesc: 'x', editorialHtml: '', navHtml: '' }),
        text: (['it', 'en', 'de', 'fr'] as const).map((locale) => JSON.stringify([
          comparison.renderPermitComparison(`${comparison.PERMIT_COMPARISON_PATH}/`, locale)!,
          permits.permitBreakEvenCopy(locale, 'WITHIN_20KM'), permits.permitBreakEvenCopy(locale, 'OVER_20KM'),
        ])),
      };
    };
    // I premi 2027 partono alle 00:00 UTC, un'ora dopo la tariffa: in quell'ora tutto resta 2026.
    const before = await permitsAt('2026-12-31T23:59:59.999Z');
    const after = await permitsAt('2027-01-01T00:00:00Z');
    before.text.forEach((old, index) => {
      expect(old).toMatch(/2026/);
      expect(after.text[index]).not.toEqual(old);
      expect(after.text[index]).toMatch(/2027/);
      expect(after.text[index]).not.toMatch(/UFSP 2026|FOPH premiums 2026|BAG-Prämien 2026|OFSP 2026/);
    });
    expect(before.landing).toContain('512-769 CHF/mese');
    expect(after.landing).toContain('541-803 CHF/mese');
    // I testi dicono che con la famiglia il pareggio sale e con la LAMal da frontaliere scende.
    for (const { single, singleLamal, family } of after.breakEven) {
      expect(single.low).toBeLessThan(single.high);
      expect(family.low).toBeGreaterThan(single.high);
      expect(singleLamal.low).toBeLessThan(single.low);
      expect(singleLamal.high).toBeLessThan(single.high);
    }
  });

  it('le pagine di stipendio cambiano cifra, tabella e anno insieme, in quattro lingue', async () => {
    const before = await buildAt(LAST_OF_2026);
    const after = await buildAt(FIRST_OF_2027);
    for (const [locale, label] of [['it', 'Imposta alla fonte Ticino'], ['en', 'Ticino tax at source'], ['de', 'Tessiner Quellensteuer'], ['fr', 'Impôt à la source tessinois']] as const) {
      const old = before.page('WITHIN_20KM', locale);
      const next = after.page('WITHIN_20KM', locale);
      expect(old).toContain(`${label} 2026</td>`);
      expect(next).toContain(`${label} 2027</td>`);
      expect(next).not.toContain(`${label} 2026</td>`);
      expect(old).toMatch(/CHF -702</);
      expect(next).toMatch(/CHF -2[’'.]596</);
    }
    expect(before.page('OVER_20KM', 'it')).toContain('la tabella B');
    expect(after.page('OVER_20KM', 'it')).toContain('tabella X, cioè');
    // Con i figli la ritenuta entro 20 km supera l'ordinaria: la FAQ non dice piu' «inferiore».
    expect(before.page('WITHIN_20KM', 'it')).toContain("quindi inferiore all'importo ordinario");
    expect(after.page('WITHIN_20KM', 'it')).toContain("Supera l'importo ordinario");
    expect(before.landing).toContain('Frontaliere Ticino 2026');
    expect(before.landing).toContain('A · B · C · H');
    expect(after.landing).toContain('Frontaliere Ticino 2027');
    expect(after.landing).toContain('W · X · Y · Z');
    expect(before.index).toContain('imposta alla fonte ticinese 2026');
    expect(after.index).toContain('imposta alla fonte ticinese 2027');
    expect(after.index).not.toMatch(/indice 2026|Simulazione 2026|\{year\}/);
  });

  it('busta paga e «cosa cambia se» scrivono l\'anno della tariffa con cui sono calcolate', async () => {
    for (const [instant, year, tax] of [[LAST_OF_2026, 2026, 606], [FIRST_OF_2027, 2027, 612]] as const) {
      vi.setSystemTime(new Date(instant));
      vi.resetModules();
      const { _internal, buildSalaryLandingBody } = await import('../build-plugins/shared/salaryLandingShell');
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const row = _internal.payslipRows(locale)[4].cells;
        expect(row[0]).toContain(`A0N ${year}`);
        expect(row[2]).toBe(`-${tax}`);
        expect(_internal.whatIfRows(locale)[1].cells[2]).toMatch(year === 2026 ? /^\+CHF 2[., ]650$/ : /^\+CHF 2[., ]370$/);
      }
      const other = year === 2026 ? 2027 : 2026;
      for (const slug of ['calcola-stipendio/simula-busta-paga', 'calcola-stipendio/cosa-cambia-se', 'en/calculate-salary/what-if-scenarios', 'de/gehalt-berechnen/was-waere-wenn']) {
        const body = buildSalaryLandingBody({ canonicalPath: `/${slug}`, h1Text: 'x', seoDesc: 'x', editorialHtml: '', navHtml: '' });
        expect(body, slug).toMatch(new RegExp(`(Ticino|Tarifen) ${year}`));
        expect(body, slug).not.toMatch(new RegExp(`(Ticino|Tarifen) ${other}`));
      }
    }
  });
});
