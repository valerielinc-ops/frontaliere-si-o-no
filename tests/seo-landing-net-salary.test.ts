/**
 * I netti e le aliquote scritti nelle descrizioni delle pagine «stipendio netto»
 * devono venire dal calcolatore: nuovo frontaliere single senza figli entro 20 km.
 */
import { describe, expect, it } from 'vitest';
import entries from '@/services/seo/seo-landing';
import { calculateSimulation } from '@/services/calculationService';
import { scenarioToInputs } from '@/build-plugins/salaryHubScenarios';
import { ticinoTariffRateForMonthly } from '@/services/withholdingTariffTi';

const TIERS = [40_000, 60_000, 80_000, 100_000, 120_000];

const figure = (salary: number) => {
  const result = calculateSimulation(scenarioToInputs(
    { salary, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone: 'WITHIN_20KM' }, 2026));
  return {
    eurMonth: result.itResident.netIncomeMonthly * result.exchangeRate,
    ratePct: (ticinoTariffRateForMonthly('R0', salary / 12) * 100).toFixed(1).replace('.', ','),
  };
};

describe.each(TIERS)('descrizioni «stipendio netto %i CHF»', (salary) => {
  const entry = Object.values(entries).find((e) => e.canonicalPath === `/calcola-stipendio/stipendio-netto-${salary}-chf/`)!;
  const { eurMonth, ratePct } = figure(salary);

  it.each(['description', 'ogDescription'] as const)('%s: il netto mensile del calcolatore sta nella forbice', (field) => {
    const range = /(\d\.\d{3})–(\d\.\d{3}) €\/mese/.exec(entry[field]!)!;
    const [low, high] = [range[1], range[2]].map((v) => Number(v.replace('.', '')));
    expect(eurMonth).toBeGreaterThanOrEqual(low);
    expect(eurMonth).toBeLessThanOrEqual(high);
    expect(entry[field]!.length).toBeLessThanOrEqual(160);
  });

  it('l’aliquota alla fonte è quella della tabella R0', () => {
    expect(entry.description).toContain(`imposta alla fonte (${ratePct}%)`);
  });
});
