/**
 * I netti e le aliquote scritti nelle descrizioni delle pagine «stipendio netto»
 * devono venire dal calcolatore: nuovo frontaliere single senza figli entro 20 km.
 */
import { describe, expect, it } from 'vitest';
import entries from '@/services/seo/seo-landing';
import { calculateSimulation } from '@/services/calculationService';
import { scenarioToInputs } from '@/build-plugins/salaryHubScenarios';
import { FISCAL_EXAMPLES_YEAR } from '@/services/fiscalExamples';
import { ticinoTariffRateForMonthly } from '@/services/withholdingTariffTi';

const TIERS = [40_000, 60_000, 80_000, 100_000, 120_000];

const figure = (salary: number) => {
  const result = calculateSimulation(scenarioToInputs(
    { salary, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone: 'WITHIN_20KM' }, FISCAL_EXAMPLES_YEAR));
  return {
    eurMonth: result.itResident.netIncomeMonthly * result.exchangeRate,
    // I contributi sono gli stessi per residente e frontaliere: la riga LPP sta nel primo.
    lpp: -(result.chResident.breakdown.find((row) => row.label === 'calc.pension')?.amount ?? 0),
    ratePct: (ticinoTariffRateForMonthly('R0', salary / 12, FISCAL_EXAMPLES_YEAR) * 100).toFixed(1).replace('.', ','),
  };
};

describe.each(TIERS)('descrizioni «stipendio netto %i CHF»', (salary) => {
  const entry = Object.values(entries).find((e) => e.canonicalPath === `/calcola-stipendio/stipendio-netto-${salary}-chf/`)!;
  const { eurMonth, lpp, ratePct } = figure(salary);

  it.each(['description', 'ogDescription'] as const)('%s: il netto mensile del calcolatore sta nella forbice', (field) => {
    const range = /(\d\.\d{3})–(\d\.\d{3}) €\/mese/.exec(entry[field]!)!;
    const [low, high] = [range[1], range[2]].map((v) => Number(v.replace('.', '')));
    expect(eurMonth).toBeGreaterThanOrEqual(low);
    expect(eurMonth).toBeLessThanOrEqual(high);
    expect(entry[field]!.length).toBeLessThanOrEqual(150);
  });

  it.each(['description', 'ogDescription'] as const)('%s: dichiara le ipotesi e la LPP che il calcolo trattiene', (field) => {
    expect(entry[field]).toContain('celibe senza figli entro 20 km');
    expect(lpp).toBeGreaterThan(0);
    expect(entry[field]).toContain('LPP');
  });

  it('l’aliquota alla fonte è quella della tabella R0', () => {
    expect(entry.description).toContain(`imposta alla fonte (${ratePct}%)`);
  });
});

it('nessuna pagina di stipendio dichiara le regole di un altro anno', () => {
  const years = Object.values(entries).flatMap((entry) =>
    [...JSON.stringify(entry).matchAll(/\((?:regole(?: fiscali)? )?(\d{4})\)/g)]
      .map((match) => match[1])
      // L'anno fra parentesi nel titolo social lo aggiorna `seoEntryForTariffYear` alla data della build.
      .filter((year) => entry.ogTitle?.includes(`(${year})`) !== true));
  expect(years.length).toBeGreaterThan(0);
  expect(new Set(years)).toEqual(new Set([String(FISCAL_EXAMPLES_YEAR)]));
});
