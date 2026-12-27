import { describe, expect, it } from 'vitest';
import { DEFAULT_INPUTS } from '../constants';
import { compareJob, readOfferPrefill, type ComparedJob, type OfferTaxProfile } from '../services/offerComparison';
import { calculateSimulation } from '../services/calculationService';

const job: ComparedJob = {
  country: 'IT', canton: 'TI', company: '', salary: 0,
  distanceKm: 0, travelMinutes: 0, remoteDays: 0, tollsEUR: 0, parking: 0,
  dailyMeal: 0, monthlyBenefits: 0,
};
const old: OfferTaxProfile = { ...DEFAULT_INPUTS, frontierWorkerType: 'OLD' };
const ch: ComparedJob = { ...job, country: 'CH', salary: 12_000 };

describe('offer comparison', () => {
  it('handles zero pay on both sides, even with children', () => {
    expect(compareJob(job, DEFAULT_INPUTS, 1.1, 6, null).remainingEUR).toBe(0);
    expect(compareJob({ ...ch, salary: 0 }, { ...old, children: 2 }, 1.1, 6, null).remainingEUR).toBe(0);
  });

  it('applies 2026 IRPEF brackets and 2% addizionali to the Italian taxable base', () => {
    // INPS 4,595. Base 45,405. IRPEF 6,440 + 5,743.65 − 398.9295.
    // Addizionali 908.10. Annual net 32,712.1795.
    const result = compareJob({ ...job, salary: 50_000 }, DEFAULT_INPUTS, 1.1, 6, null);
    expect(result.netEUR).toBeCloseTo(32_712.17954545 / 12, 6);
  });

  it('includes the tax-free employee allowance at low Italian incomes', () => {
    // 10,000 − 919 INPS; 2,088.63 IRPEF − 1,955 deduction, 181.62 addizionali,
    // 481.293 tax-free allowance and 1,200 trattamento integrativo.
    expect(compareJob({ ...job, salary: 10_000 }, DEFAULT_INPUTS, 1.1, 6, null).netEUR)
      .toBeCloseTo(10_447.043 / 12, 6);
  });

  it('models a qualifying existing frontaliere using the Ticino tariff', () => {
    // A0 at 1,000 CHF/mo is 0.30% (951–1,350), below the LPP entry threshold.
    // 79 CHF/mo in contributions and 3 CHF in tax: 918 CHF or 1,009.80 EUR.
    expect(compareJob(ch, old, 1.1, 6, null).netEUR).toBeCloseTo(1009.8, 6);
  });

  it('lascia fuori l’assegno svizzero quando il coniuge lavora, come il calcolatore', () => {
    const family = { ...DEFAULT_INPUTS, maritalStatus: 'MARRIED' as const, children: 2 };
    const oneIncome = compareJob({ ...ch, salary: 80_000 }, family, 1.1, 6, null);
    const twoIncomes = compareJob({ ...ch, salary: 80_000 }, { ...family, spouseWorks: true }, 1.1, 6, null);
    expect(oneIncome.allowancePending).toBe(false);
    expect(twoIncomes.allowancePending).toBe(true);
    // L'assegno resta fuori dal confronto fra offerte: il netto italiano non ha l'assegno unico.
    const simulated = calculateSimulation({ ...DEFAULT_INPUTS, ...family, spouseWorks: true, otherParentWork: 'IT', annualIncomeCHF: 80_000, customExchangeRate: 1.1, ticinoWithholdingTaxYear: 2026 });
    expect(simulated.itResident.familyAllowance).toBeGreaterThan(0);
    expect(twoIncomes.netEUR).toBeCloseTo((simulated.itResident.netIncomeAnnual - simulated.itResident.familyAllowance) / simulated.monthsBasis * 1.1, 6);
    expect(twoIncomes.netEUR!).toBeLessThan(oneIncome.netEUR!);
  });

  it('compares two Swiss jobs and consistently converts benefits and parking', () => {
    const current = compareJob(ch, old, 1.2, 6, null);
    const offer = compareJob({ ...ch, monthlyBenefits: 200, parking: 50 }, old, 1.2, 6, null);
    expect(offer.benefitsEUR).toBe(240);
    expect(offer.parkingEUR).toBe(60);
    expect(offer.remainingEUR! - current.remainingEUR!).toBeCloseTo(180, 6);
  });

  it('calculates fuel, manual tolls, meal vouchers and travel time independently', () => {
    // 12 office days, 480 km, 28.8 L × 2 EUR + 12 × 3 EUR; 18 hours and 96 EUR meals.
    const result = compareJob({ ...job, distanceKm: 20, travelMinutes: 45, remoteDays: 2, tollsEUR: 3, dailyMeal: 8 }, old, 1.2, 6, 2);
    expect(result.commuteEUR).toBeCloseTo(93.6, 6);
    expect(result.travelHours).toBe(18);
    expect(result.remainingEUR).toBeCloseTo(2.4, 6);
  });

  it('does not present a tax estimate outside Ticino or silently assume free fuel', () => {
    expect(compareJob({ ...ch, canton: 'GR' }, old, 1.1, 6, 2)).toMatchObject({ remainingEUR: null, outsideAgreement: false });
    expect(compareJob({ ...ch, canton: 'GE' }, old, 1.1, 6, 2)).toMatchObject({ remainingEUR: null, outsideAgreement: true });
    expect(compareJob({ ...ch, distanceKm: 20 }, old, 1.1, 6, null).remainingEUR).toBeNull();
  });

  it('prefills the first offer using validated deep-link fields', () => {
    expect(readOfferPrefill('?salary=64000&canton=ti', '#salary=75000.25&company=Azienda%20SA'))
      .toEqual({ salary: 75000.25, canton: 'TI', company: 'Azienda SA' });
    expect(readOfferPrefill('?salary=1e5&canton=XX&company=foo%0Abar', '')).toEqual({});
    expect(readOfferPrefill('', '#salary=-1&canton=GR')).toEqual({ canton: 'GR' });
  });
  it.each(['', '-1', '1e5'])('usa la query se lo stipendio nel frammento è invalido (%s)', salary => {
    expect(readOfferPrefill('?salary=64000', `#salary=${salary}`)).toEqual({ salary: 64000 });
  });

});
