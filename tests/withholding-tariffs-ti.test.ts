/**
 * Imposta alla fonte Ticino 2026: il motore deve coincidere, con scarto 0, con la
 * riga della tariffa ufficiale AFC/ESTV (file tar26ti, variante N).
 *
 * L'oracolo e' `tests/fixtures/withholding-tax/afc-ti-2026-rows.txt`: righe di
 * record `06` copiate VERBATIM dal file AFC da uno script esterno al repository
 * (nessun codice del repo coinvolto), per i 46 codici A, B, C, H, R, S, T, U con
 * 0-5 figli e per una griglia di redditi. Questo test le legge con un parser
 * proprio a posizioni fisse (non quello del generatore) e calcola il valore atteso
 * in aritmetica intera: reddito mensile soggetto = base annua / 12, riga con
 * da <= mensile < da + ampiezza, imposta = base annua x aliquota.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateSimulation, calculateTicinoWithholdingEstimate, defaultTicinoCalculatorTaxYear, getTicinoTaxRate, type TicinoWithholdingEstimateInput } from '@/services/calculationService';
import { ticinoTariffCode, ticinoTariffCodes, ticinoTariffRate, ticinoWithholdingTaxCHF } from '@/services/withholdingTariffTi';
import { calculateTicinoFrontierWithholding2027, type TicinoFrontierProfile2027 } from '@/services/frontierWithholdingTi2027';
import { DEFAULT_INPUTS, SWISS_CHILD_ALLOWANCE_ANNUAL } from '@/constants';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, 'fixtures/withholding-tax/afc-ti-2026-rows.txt');

interface AfcRow { fromCents: number; stepCents: number; rate: number }

const ROWS = new Map<string, AfcRow[]>();
for (const line of readFileSync(FIXTURE, 'latin1').split('\n')) {
  if (!line.startsWith('06')) continue;
  const code = line.slice(6, 16).trim().replace(/N$/, '');
  const row = { fromCents: Number(line.slice(24, 33)), stepCents: Number(line.slice(33, 42)), rate: Number(line.slice(54, 59)) };
  if (!ROWS.has(code)) ROWS.set(code, []);
  ROWS.get(code)!.push(row);
}

/** Aliquota ufficiale (centesimi di punto) della riga che contiene base/12; 0 sotto il primo scaglione. */
function officialRate(code: string, annualBase: number): number {
  const hit = (ROWS.get(code) ?? []).filter((r) => r.fromCents * 12 <= annualBase * 100 && annualBase * 100 < (r.fromCents + r.stepCents) * 12);
  if (hit.length > 1) throw new Error(`fixture ambigua per ${code} a ${annualBase}`);
  return hit.length ? hit[0].rate : 0;
}

// Stessa griglia dello script che ha estratto la fixture (redditi lordi annui in CHF).
const GRID = [1, 3000, 5000, 12000, 20000, 26000, 30000, 36000, 42000, 48000, 52000, 59988, 60000, 60599, 60600, 66666, 72000, 80000, 90000, 100000, 110000, 125000, 140000, 150000, 175000, 200000, 250000, 300000, 400000, 500000];
const LETTERS = ['A', 'B', 'C', 'H', 'R', 'S', 'T', 'U'] as const;
const CODES: Array<{ letter: typeof LETTERS[number]; kids: number; code: string }> = [];
for (const letter of LETTERS) {
  for (let kids = letter === 'H' || letter === 'U' ? 1 : 0; kids <= 5; kids += 1) CODES.push({ letter, kids, code: `${letter}${kids}` });
}

describe('tariffa ufficiale AFC Ticino 2026', () => {
  it('copre esattamente i 46 codici A,B,C,H,R,S,T,U con 0-5 figli (H e U da 1)', () => {
    expect(CODES).toHaveLength(46);
    expect([...ticinoTariffCodes()].sort()).toEqual(CODES.map((c) => c.code).sort());
    expect([...ROWS.keys()].sort()).toEqual(CODES.map((c) => c.code).sort());
  });

  it.each(CODES)('$code: imposta del dato = riga AFC, scarto 0, su tutta la griglia', ({ code, kids }) => {
    for (const gross of GRID) {
      const base = gross + kids * SWISS_CHILD_ALLOWANCE_ANNUAL;
      const expectedRate = officialRate(code, base) / 10000;
      expect(ticinoTariffRate(code, base), `${code} @${base}`).toBe(expectedRate);
      expect(Math.abs(ticinoWithholdingTaxCHF(code, base) - (base * officialRate(code, base)) / 10000), `${code} @${base}`).toBeLessThan(1e-6);
    }
  });

  it('le righe di confine cadono nella riga giusta (60.000/12 = 5.000 esatto, 60.600/12 = 5.050 esatto)', () => {
    for (const code of ['A0', 'B0', 'R0']) {
      expect(ticinoTariffRate(code, 60000)).toBe(officialRate(code, 60000) / 10000);
      expect(ticinoTariffRate(code, 59988)).toBe(officialRate(code, 59988) / 10000);
      expect(ticinoTariffRate(code, 60599)).toBe(officialRate(code, 60599) / 10000);
      expect(ticinoTariffRate(code, 60600)).toBe(officialRate(code, 60600) / 10000);
    }
  });

  it('sotto 1 CHF al mese l\'imposta e\' zero', () => {
    expect(ticinoTariffRate('A0', 1)).toBe(0);
    expect(ticinoWithholdingTaxCHF('A0', 0)).toBe(0);
  });

  it('un codice sconosciuto non produce un\'aliquota silenziosa', () => {
    expect(() => ticinoTariffRate('Z9', 50000)).toThrow(/sconosciuto/);
  });
});

describe('selezione del codice tariffa dal profilo', () => {
  it.each([
    [{ maritalStatus: 'SINGLE', children: 0, spouseWorks: false }, 'A0'],
    [{ maritalStatus: 'SINGLE', children: 2, spouseWorks: false }, 'H2'],
    [{ maritalStatus: 'MARRIED', children: 1, spouseWorks: false }, 'B1'],
    [{ maritalStatus: 'MARRIED', children: 3, spouseWorks: true }, 'C3'],
    [{ maritalStatus: 'SINGLE', children: 0, spouseWorks: false, newFrontierWithin20km: true }, 'R0'],
    [{ maritalStatus: 'SINGLE', children: 1, spouseWorks: false, newFrontierWithin20km: true }, 'U1'],
    [{ maritalStatus: 'MARRIED', children: 2, spouseWorks: false, newFrontierWithin20km: true }, 'S2'],
    [{ maritalStatus: 'MARRIED', children: 0, spouseWorks: true, newFrontierWithin20km: true }, 'T0'],
    [{ maritalStatus: 'MARRIED', children: 9, spouseWorks: false }, 'B5'],
  ])('%j -> %s', (sel, expected) => {
    expect(ticinoTariffCode(sel)).toBe(expected);
  });
});

// Il motore sceglie A/R solo senza figli e H/U con figli: A1-A5 e R1-R5 esistono nel file AFC
// (coperti dai test sul dato sopra) ma nessun profilo del motore li seleziona.
const ENGINE_CODES = CODES.filter(({ letter, kids }) => !((letter === 'A' || letter === 'R') && kids > 0));

describe('il motore applica la riga ufficiale', () => {
  const PROFILE: Record<string, { maritalStatus: 'SINGLE' | 'MARRIED'; spouseWorks: boolean }> = {
    A: { maritalStatus: 'SINGLE', spouseWorks: false }, H: { maritalStatus: 'SINGLE', spouseWorks: false },
    B: { maritalStatus: 'MARRIED', spouseWorks: false }, C: { maritalStatus: 'MARRIED', spouseWorks: true },
  };
  const TWIN: Record<string, string> = { R: 'A', S: 'B', T: 'C', U: 'H' };

  it.each(ENGINE_CODES)('$code: getTicinoTaxRate = riga AFC su tutta la griglia', ({ letter, kids, code }) => {
    const ordinary = PROFILE[TWIN[letter] ?? letter];
    const newFrontier = letter in TWIN;
    for (const gross of GRID) {
      const base = gross + kids * SWISS_CHILD_ALLOWANCE_ANNUAL;
      const got = getTicinoTaxRate(base, ordinary.maritalStatus, kids, ordinary.spouseWorks, newFrontier);
      expect(got.code).toBe(code);
      expect(got.rate, `${code} @${base}`).toBe(officialRate(code, base) / 10000);
    }
  });

  it.each(ENGINE_CODES.filter((c) => !(c.letter in TWIN)))('$code: calculateSimulation (vecchio frontaliere/residente) trattiene la riga AFC su lordo + assegni', ({ letter, kids, code }) => {
    for (const gross of [30000, 52000, 80000, 125000, 200000]) {
      const r = calculateSimulation({
        ...DEFAULT_INPUTS, annualIncomeCHF: gross, children: kids, frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM',
        ...PROFILE[letter],
      } as never);
      const base = gross + kids * SWISS_CHILD_ALLOWANCE_ANNUAL;
      expect(Math.abs(r.chResident.taxes - (base * officialRate(code, base)) / 10000), `${code} @${gross}`).toBeLessThan(1e-6);
    }
  });

  it.each(ENGINE_CODES.filter((c) => c.letter in TWIN))('$code: nuovo frontaliere entro 20 km, senza altro fattore 0,8 sopra la riga R-U', ({ letter, kids, code }) => {
    for (const gross of [30000, 52000, 80000, 125000, 200000]) {
      const r = calculateSimulation({
        ...DEFAULT_INPUTS, annualIncomeCHF: gross, children: kids, frontierWorkerType: 'NEW', distanceZone: 'WITHIN_20KM',
        ...PROFILE[TWIN[letter]],
      } as never);
      const line = r.itResident.breakdown.find((b) => b.label.startsWith('calc.sourceCHPartial|'))!;
      expect(line.label).toBe(`calc.sourceCHPartial|${code}`);
      const base = gross + kids * SWISS_CHILD_ALLOWANCE_ANNUAL;
      expect(Math.abs(-line.amount - (base * officialRate(code, base)) / 10000), `${code} @${gross}`).toBeLessThan(1e-6);
    }
  });

  it('il nuovo frontaliere oltre 20 km usa la tariffa ordinaria, non R-U', () => {
    const r = calculateSimulation({ ...DEFAULT_INPUTS, annualIncomeCHF: 80000, children: 0, frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM', maritalStatus: 'SINGLE', spouseWorks: false } as never);
    const line = r.itResident.breakdown.find((b) => b.label.startsWith('calc.sourceCHPartial|'))!;
    expect(line.label).toBe('calc.sourceCHPartial|A0');
  });
});

describe('selezione esplicita della tariffa AFC 2027', () => {
  it('copre tutti i 113 codici AFC 2027 con i limiti ufficiali per i figli', () => {
    const expected = [...'ABCHRSTUWXYZ'].flatMap(letter => {
      const first = 'HUZ'.includes(letter) ? 1 : 0;
      const last = 'WXYZ'.includes(letter) ? 8 : 9;
      return Array.from({ length: last - first + 1 }, (_, i) => `${letter}${i + first}`);
    });
    expect(expected).toHaveLength(113);
    expect(ticinoTariffCodes(2027).sort()).toEqual(expected.sort());
  });

  // Record 06 AFC per CHF 6.000 imponibili/mese: prima cifra della stima 2027 fuori accordo.
  it.each([
    ['W0', 0.102],
    ['X0', 0.052],
    ['Y0', 0.103],
    ['Z1', 0.049],
  ])('%s coincide con la riga ufficiale', (code, rate) => {
    expect(ticinoTariffRate(code, 72000, 2027)).toBe(rate);
    expect(() => ticinoTariffRate(code, 72000, 2026)).toThrow(/codice tariffa sconosciuto/);
  });


  // Record 06 degli archivi AFC tar26ti e tar27ti, a CHF 6.000 imponibili al mese.
  it.each([
    ['A0', 0.101, 0.102],
    ['R0', 0.080, 0.081],
    ['C0', 0.102, 0.103],
    ['T0', 0.081, 0.082],
  ])('%s mantiene il 2026 come default e usa le nuove aliquote su richiesta', (code, rate2026, rate2027) => {
    expect(ticinoTariffRate(code, 72000)).toBe(rate2026);
    expect(ticinoTariffRate(code, 72000, 2026)).toBe(rate2026);
    expect(ticinoTariffRate(code, 72000, 2027)).toBe(rate2027);
    expect(ticinoWithholdingTaxCHF(code, 72000, 2027)).toBeCloseTo(72000 * rate2027, 6);
  });
});


describe('stima esplicita della sola fonte ticinese', () => {
  const input = {
    year: 2027,
    annualTaxableIncomeCHF: 72000,
    profile: {
      residence: 'IT',
      subjectToSourceTax: true,
      eligibleCrossBorderStatus: true,
      domicileInList1: true,
      returnFrequency: 'DAILY',
      verifiedTransitionalRight: false,
    },
    family: { kind: 'UNMARRIED', qualifyingChildren: 0 },
  } as const satisfies TicinoWithholdingEstimateInput;

  it.each([
    [true, 'DAILY', true, 'OLD_FRONTIER', 'A0'],
    [true, 'DAILY', false, 'NEW_FRONTIER', 'R0'],
    [true, 'WEEKLY', true, 'FOREIGN_NON_AGREEMENT', 'W0'],
    [false, 'DAILY', true, 'FOREIGN_NON_AGREEMENT', 'W0'],
    [false, 'WEEKLY', false, 'FOREIGN_NON_AGREEMENT', 'W0'],
  ] as const)('elenco 1 %s, rientro %s, diritto transitorio %s', (domicileInList1, returnFrequency, verifiedTransitionalRight, regime, code) => {
    expect(calculateTicinoWithholdingEstimate({
      ...input,
      profile: { ...input.profile, domicileInList1, returnFrequency, verifiedTransitionalRight },
    })).toMatchObject({ status: 'estimated', year: 2027, regime, code });
  });

  it('tratta separatamente il dimorante e le situazioni fuori fonte', () => {
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: { residence: 'CH_DIMORANTE', subjectToSourceTax: true },
    })).toMatchObject({ status: 'estimated', regime: 'CH_DIMORANTE', code: 'A0' });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: { residence: 'CH_DIMORANTE', subjectToSourceTax: false },
    })).toEqual({ status: 'outside-scope', year: 2027 });
  });

  it('usa le tabelle estero per un dipendente alla fonte privo dei requisiti dell’accordo', () => {
    const profile = { residence: 'IT', subjectToSourceTax: true, eligibleCrossBorderStatus: false } as const;
    expect(calculateTicinoWithholdingEstimate({ ...input, profile }))
      .toMatchObject({ status: 'estimated', regime: 'FOREIGN_NON_AGREEMENT', code: 'W0', rate: 0.102 });
    expect(calculateTicinoWithholdingEstimate({ ...input, profile, year: 2026 }))
      .toMatchObject({ status: 'estimated', regime: 'FOREIGN_NON_AGREEMENT', code: 'A0', rate: 0.101 });
    expect(calculateTicinoWithholdingEstimate({ ...input, profile: { ...profile, subjectToSourceTax: undefined } }))
      .toEqual({ status: 'incomplete', year: 2027 });
  });

  it('riconosce il profilo fuori accordo quando comune o rientro sono determinanti', () => {
    const profile = { residence: 'IT', subjectToSourceTax: true } as const;
    for (const circumstance of [{ returnFrequency: 'WEEKLY' }, { domicileInList1: false }] as const) {
      expect(calculateTicinoWithholdingEstimate({ ...input, profile: { ...profile, ...circumstance } }))
        .toMatchObject({ status: 'estimated', regime: 'FOREIGN_NON_AGREEMENT', code: 'W0' });
    }
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: { ...input.profile, eligibleCrossBorderStatus: undefined },
    })).toEqual({ status: 'incomplete', year: 2027 });
  });

  it('attende le informazioni mancanti senza restituire una cifra', () => {
    const incomplete = { status: 'incomplete', year: 2027 };
    expect(calculateTicinoWithholdingEstimate({ ...input, profile: { ...input.profile, verifiedTransitionalRight: undefined } })).toEqual(incomplete);
    expect(calculateTicinoWithholdingEstimate({ ...input, profile: { ...input.profile, subjectToSourceTax: undefined } })).toEqual(incomplete);
    expect(calculateTicinoWithholdingEstimate({ ...input, profile: { ...input.profile, returnFrequency: undefined } })).toEqual(incomplete);
    expect(calculateTicinoWithholdingEstimate({ ...input, family: undefined })).toEqual(incomplete);
    expect(calculateTicinoWithholdingEstimate({ ...input, annualTaxableIncomeCHF: undefined })).toEqual(incomplete);
  });

  it('usa le sole tabelle 2026 quando richieste esplicitamente', () => {
    expect(calculateTicinoWithholdingEstimate({
      ...input, year: 2026, profile: { ...input.profile, returnFrequency: 'WEEKLY' },
    })).toMatchObject({ status: 'estimated', year: 2026, regime: 'FOREIGN_NON_AGREEMENT', code: 'A0', rate: 0.101 });
  });

  const foreignProfile = { ...input.profile, domicileInList1: false } as const;
  const cohabitant = { kind: 'UNMARRIED', qualifyingChildren: 1, cohabitsWithPartner: true } as const;

  it('considera redditi del partner e sostentamento nell’attribuzione individuale', () => {
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile,
      family: { kind: 'MARRIED_OR_REGISTERED', qualifyingChildren: 0, partnerHasQualifyingIncome: false },
    })).toMatchObject({ code: 'X0', rate: 0.052 });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile,
      family: { kind: 'MARRIED_OR_REGISTERED', qualifyingChildren: 0, partnerHasQualifyingIncome: true },
    })).toMatchObject({ code: 'Y0', rate: 0.103 });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, family: { ...cohabitant, childIncomeComparisons: ['HIGHER'] },
    })).toEqual({
      status: 'estimated', year: 2027, regime: 'FOREIGN_NON_AGREEMENT', code: 'Z1', rate: 0.049, annualWithholdingCHF: 3528,
    });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, family: { ...cohabitant, childIncomeComparisons: ['LOWER'] },
    })).toMatchObject({ code: 'W0', rate: 0.102 });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, family: cohabitant,
    })).toEqual({ status: 'incomplete', year: 2027 });
  });

  it('attribuisce i figli per cui il confronto con l’altro genitore è superato o non si applica', () => {
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, family: { ...cohabitant, childIncomeComparisons: ['NOT_REQUIRED'] },
    })).toMatchObject({ code: 'Z1' });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile,
      family: { ...cohabitant, qualifyingChildren: 3, childIncomeComparisons: ['NOT_REQUIRED', 'LOWER', 'HIGHER'] },
    })).toMatchObject({ code: 'Z2' });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile,
      family: { ...cohabitant, qualifyingChildren: 2, childIncomeComparisons: ['NOT_REQUIRED', null] },
    })).toEqual({ status: 'incomplete', year: 2027 });
  });

  it('valida il codice da cedolino per anno, famiglia tariffaria e variante', () => {
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, family: undefined, confirmedPayrollCode: ' z1n ',
    })).toMatchObject({ code: 'Z1', rate: 0.049 });
    expect(calculateTicinoWithholdingEstimate({
      ...input, profile: foreignProfile, confirmedPayrollCode: 'W6',
    })).toMatchObject({ code: 'W6', rate: 0.102 });
    for (const confirmedPayrollCode of ['Z0', 'W0Y', 'R0', 'N', ' ', '']) {
      expect(calculateTicinoWithholdingEstimate({ ...input, profile: foreignProfile, confirmedPayrollCode }))
        .toEqual({ status: 'invalid-code', year: 2027 });
    }
  });

  it('accetta W-Z a chi sceglie il 25% in Italia, solo dal 2027 e solo per i nuovi frontalieri', () => {
    const daily = { ...foreignProfile, domicileInList1: true, returnFrequency: 'DAILY', eligibleCrossBorderStatus: true } as const;
    const estimate = (year: 2026 | 2027, verifiedTransitionalRight: boolean, confirmedPayrollCode: string) =>
      calculateTicinoWithholdingEstimate({ ...input, year, family: undefined, confirmedPayrollCode, profile: { ...daily, verifiedTransitionalRight } });
    expect(estimate(2027, false, 'X2N')).toMatchObject({ status: 'estimated', regime: 'FOREIGN_NON_AGREEMENT', code: 'X2' });
    expect(estimate(2027, false, 'S2')).toMatchObject({ status: 'estimated', regime: 'NEW_FRONTIER', code: 'S2' });
    expect(estimate(2026, false, 'X2')).toEqual({ status: 'invalid-code', year: 2026 });
    expect(estimate(2027, true, 'X2')).toEqual({ status: 'invalid-code', year: 2027 });
  });

  it('segnala imponibile o numero di figli fuori perimetro', () => {
    expect(calculateTicinoWithholdingEstimate({ ...input, annualTaxableIncomeCHF: 1200001 }))
      .toEqual({ status: 'invalid-income', year: 2027 });
    expect(calculateTicinoWithholdingEstimate({ ...input, family: { kind: 'UNMARRIED', qualifyingChildren: 6 } }))
      .toEqual({ status: 'unsupported-family', year: 2027 });
  });

  it('propone il 2027 dalla mezzanotte di Zurigo', () => {
    expect(defaultTicinoCalculatorTaxYear(new Date('2026-12-31T22:59:59.999Z'))).toBe(2026);
    expect(defaultTicinoCalculatorTaxYear(new Date('2026-12-31T23:00:00Z'))).toBe(2027);
  });
});


describe('classificazione e ritenuta ticinese 2027', () => {
  // Como, voce 65 dell'Elenco 1 DFE, è anche nell'Elenco 1A.
  // Milano è assente dall'Elenco 1. Le appartenenze sono riscontri sugli elenchi,
  // passati come input al calcolo insieme con lo storico verificato.
  const como: TicinoFrontierProfile2027 = {
    currentDomicile: { municipality: 'Como', elenco1: 'LISTED' },
    currentReturn: 'DAILY',
    currentTitle: 'PERMIT_G',
    history: { status: 'NONE' },
    specialCase: 'NONE',
  };
  const salary = {
    annualGrossCHF: 60000, maritalStatus: 'SINGLE', children: 0, spouseWorks: false,
  } as const;

  // Tabelle DFE 2027 A, R e W, riga CHF 59.401–60.000.
  it.each<{ name: string; profile: TicinoFrontierProfile2027; classification: string; code: string; rate: number; tax: number }>([
    {
      name: 'Como vecchio con rientro giornaliero',
      profile: { ...como, history: {
        status: 'TRANSITION_PERIOD', municipality: 'Como', elenco1A: 'LISTED',
        returnPattern: 'DAILY', qualifyingTitle: 'VERIFIED', employmentCanton: 'TI',
      } },
      classification: 'OLD_FRONTIER', code: 'A0', rate: 0.085, tax: 5100,
    },
    { name: 'Como nuovo giornaliero', profile: como, classification: 'NEW_FRONTIER', code: 'R0', rate: 0.068, tax: 4080 },
    {
      name: 'Como settimanale', profile: { ...como, currentReturn: 'WEEKLY' },
      classification: 'FOREIGN_RESIDENT', code: 'W0', rate: 0.085, tax: 5100,
    },
    {
      name: 'Milano giornaliero', profile: { ...como, currentDomicile: { municipality: 'Milano', elenco1: 'NOT_LISTED' } },
      classification: 'FOREIGN_RESIDENT', code: 'W0', rate: 0.085, tax: 5100,
    },
  ])('$name restituisce $code e CHF $tax', ({ profile, classification, code, rate, tax }) => {
    expect(calculateTicinoFrontierWithholding2027(profile, salary)).toEqual({
      status: 'CALCULATED', year: 2027, classification, code,
      annualTaxableIncomeCHF: 60000, rate, annualWithholdingCHF: tax,
    });
  });

  it.each<Partial<TicinoFrontierProfile2027>>([
    { currentDomicile: { municipality: 'Como', elenco1: 'UNKNOWN' } },
    { currentTitle: 'UNKNOWN' },
    { history: { status: 'UNKNOWN' } },
    { currentReturn: 'UNKNOWN' },
    { specialCase: 'OMNIBUS' },
    { specialCase: 'EXCEPTION' },
    { history: {
      status: 'TRANSITION_PERIOD', municipality: 'Varese', elenco1A: 'LISTED',
      returnPattern: 'DAILY', qualifyingTitle: 'VERIFIED', employmentCanton: 'TI',
    } },
  ])('richiede una verifica manuale per %j', overrides => {
    expect(calculateTicinoFrontierWithholding2027({ ...como, ...overrides }, salary))
      .toMatchObject({ status: 'MANUAL_REVIEW', year: 2027 });
  });

  it('sceglie X, Y e Z per le rispettive situazioni familiari', () => {
    const weekly = { ...como, currentReturn: 'WEEKLY' } as const;
    expect(calculateTicinoFrontierWithholding2027(weekly, { ...salary, maritalStatus: 'MARRIED' }))
      .toMatchObject({ code: 'X0' });
    expect(calculateTicinoFrontierWithholding2027(weekly, { ...salary, maritalStatus: 'MARRIED', spouseWorks: true }))
      .toMatchObject({ code: 'Y0' });
    expect(calculateTicinoFrontierWithholding2027(weekly, { ...salary, children: 1 }))
      .toMatchObject({ code: 'Z1', annualTaxableIncomeCHF: 60000 + SWISS_CHILD_ALLOWANCE_ANNUAL });
  });
});
