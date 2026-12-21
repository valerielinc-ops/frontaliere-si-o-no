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
import { calculateSimulation, getTicinoTaxRate } from '@/services/calculationService';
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
  it('copre tutti i codici AFC 2027 delle tre famiglie, con i limiti ufficiali per i figli', () => {
    const expected = [...'ABCHRSTUWXYZ'].flatMap(letter => {
      const first = 'HUZ'.includes(letter) ? 1 : 0;
      const last = 'WXYZ'.includes(letter) ? 8 : 9;
      return Array.from({ length: last - first + 1 }, (_, i) => `${letter}${i + first}`);
    });
    expect(ticinoTariffCodes(2027).sort()).toEqual(expected.sort());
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
