/**
 * Otto profili «Esempi lordo CHF -> netto annuo» (scheda F12, sezione 3), fissati a
 * cambio 1,0841. Valori attesi = colonna «2026 con LPP coordinata», calcolata dallo
 * script di riproduzione della scheda (tariffa ufficiale AFC tar26ti + regole TUIR
 * art. 12-13 + LPP minimo legale) e ricontrollata con un secondo calcolo indipendente
 * scritto a mano fuori dal repository, che ha dato gli stessi euro per tutti gli
 * otto profili.
 *
 * Ipotesi della scheda: 30 anni, nuovo frontaliere entro 20 km, 12 mensilita',
 * nessun premio sanitario ne' spesa, addizionale 2%, figli minorenni, LAINF 0,7% e
 * IGM 0,8%.
 *
 * Tolleranza: 5 EUR, come da brief. Le differenze residue (non oltre 1 EUR / 1 CHF)
 * vengono dagli arrotondamenti dei valori della scheda (tabella in euro interi e CHF
 * interi) e non da regole lette diversamente: nessun valore atteso e' stato
 * adattato al risultato del motore.
 */
import { describe, expect, it } from 'vitest';
import { calculateSimulation } from '@/services/calculationService';
import { DEFAULT_INPUTS as CURRENT_INPUTS } from '@/constants';
import { federal as federal2026 } from '../data/pension-parameters/2026.json';

const FX = 1.0841;

/** The report is about 2026: without this the engine moves to the edition in force on the day of the run. */
const DEFAULT_INPUTS = {
  ...CURRENT_INPUTS,
  avsRate: federal2026.contributions.employeePct / 100,
  acRate: federal2026.unemployment.employeePct / 100,
  unemploymentSalaryCapCHF: federal2026.unemployment.salaryCapCHF,
  lppSalaryLimits: federal2026.lpp,
};

interface Example {
  name: string;
  grossCHF: number;
  maritalStatus: 'SINGLE' | 'MARRIED';
  children: number;
  spouseWorks: boolean;
  /** Netto annuo EUR, colonna «2026 con LPP coordinata». */
  reportNetEUR: number;
  /** Netto annuo CHF della stessa colonna. */
  reportNetCHF: number;
  /** Imposta alla fonte svizzera ufficiale (CHF) e relativo codice tariffa AFC. */
  sourceTaxCHF: number;
  tariff: string;
}

const EXAMPLES: Example[] = [
  { name: 'Single 40.000', grossCHF: 40000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false, reportNetEUR: 34261, reportNetCHF: 31603, sourceTaxCHF: 1480, tariff: 'R0' },
  { name: 'Single 60.000', grossCHF: 60000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false, reportNetEUR: 43432, reportNetCHF: 40063, sourceTaxCHF: 4020, tariff: 'R0' },
  { name: 'Single 80.000', grossCHF: 80000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false, reportNetEUR: 53434, reportNetCHF: 49289, sourceTaxCHF: 7120, tariff: 'R0' },
  { name: 'Single 100.000', grossCHF: 100000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false, reportNetEUR: 63690, reportNetCHF: 58749, sourceTaxCHF: 10400, tariff: 'R0' },
  { name: 'Coniugato monoreddito 80.000', grossCHF: 80000, maritalStatus: 'MARRIED', children: 0, spouseWorks: false, reportNetEUR: 54399, reportNetCHF: 50179, sourceTaxCHF: 3920, tariff: 'S0' },
  { name: 'Coniugato 2 redditi, 2 figli, 80.000', grossCHF: 80000, maritalStatus: 'MARRIED', children: 2, spouseWorks: true, reportNetEUR: 59265, reportNetCHF: 54667, sourceTaxCHF: 5024, tariff: 'T2' },
  { name: 'Coniugato monoreddito, 2 figli, 80.000', grossCHF: 80000, maritalStatus: 'MARRIED', children: 2, spouseWorks: false, reportNetEUR: 60502, reportNetCHF: 55809, sourceTaxCHF: 1448, tariff: 'S2' },
  { name: 'Genitore solo, 1 figlio, 60.000', grossCHF: 60000, maritalStatus: 'SINGLE', children: 1, spouseWorks: false, reportNetEUR: 46925, reportNetCHF: 43285, sourceTaxCHF: 1314, tariff: 'U1' },
];

describe('esempi lordo -> netto 2026 (LPP sul salario coordinato), cambio 1,0841', () => {
  it.each(EXAMPLES)('$name', (ex) => {
    const r = calculateSimulation({
      ...DEFAULT_INPUTS,
      annualIncomeCHF: ex.grossCHF,
      healthInsuranceCHF: 0,
      maritalStatus: ex.maritalStatus,
      children: ex.children,
      spouseWorks: ex.spouseWorks,
      age: 30,
      frontierWorkerType: 'NEW',
      distanceZone: 'WITHIN_20KM',
      customExchangeRate: FX,
    } as never);
    const netCHF = r.itResident.netIncomeAnnual;
    expect(Math.abs(netCHF * FX - ex.reportNetEUR)).toBeLessThanOrEqual(5);
    expect(Math.abs(netCHF - ex.reportNetCHF)).toBeLessThanOrEqual(5 / FX + 1);

    const source = r.itResident.breakdown.find((b) => b.label.startsWith('calc.sourceCHPartial|'))!;
    expect(source.label).toBe(`calc.sourceCHPartial|${ex.tariff}`);
    // Imposta svizzera = riga AFC: scarto 0 (franchi interi per questi redditi).
    expect(Math.round(-source.amount)).toBe(ex.sourceTaxCHF);
  });

  it('gli assegni familiari entrano nella base svizzera ma non nell\'IRPEF', () => {
    const base = { ...DEFAULT_INPUTS, annualIncomeCHF: 80000, healthInsuranceCHF: 0, maritalStatus: 'MARRIED' as const, spouseWorks: false, customExchangeRate: FX, age: 30 };
    const noKids = calculateSimulation({ ...base, children: 0 } as never);
    const twoKids = calculateSimulation({ ...base, children: 2 } as never);
    // 2 x 2.580 CHF di assegni sono lordo svizzero ...
    expect(twoKids.itResident.grossIncome + twoKids.itResident.familyAllowance).toBe(80000 + 2 * 2580);
    // ... ma la base IRPEF e' identica (figli minorenni: nessuna detrazione, nessun assegno in base).
    expect(twoKids.itResident.details.irpefDetails!.taxableBaseEUR).toBeCloseTo(noKids.itResident.details.irpefDetails!.taxableBaseEUR, 6);
  });
});
