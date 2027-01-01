import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import { householdSize, withDerivedHousehold, effectiveOtherParentWork, withOtherParentDefault } from '@/services/calculatorHousehold';
import { decodeSimulationParams, encodeSimulationParams } from '@/services/urlStateService';
import { formatAmount, parseAmount } from '@/components/calculator/amount';
import AmountInput from '@/components/calculator/AmountInput';
import { verdictState } from '@/components/calculator/verdict';
import { readSavedInputs, savedDelta, SAVED_INPUTS_KEY, writeSavedInputs } from '@/components/calculator/savedInputs';
import TaxYearNotice from '@/components/calculator/TaxYearNotice';
import { TICINO_CHILD_AVERAGE_PREMIUM_CHF, ticinoAdultAveragePremium } from '@/services/ticinoAveragePremium';
import { getWithholdingRate } from '@/components/calculator/PayslipSimulator';
import { useSimulationState } from '@/hooks/useSimulationState';
import type { SimulationInputs, SimulationResult } from '@/types';

// Il contatore «simulazioni» parte dopo il disegno: senza Firebase finisce in un
// console.warn e, se arriva a file ormai chiuso, Vitest esce con errore.
vi.mock('@/services/firestoreService', () => ({ registerSimulationForSocialProof: vi.fn(async () => {}) }));

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${Object.values(params).join(' ')}` : key), locale: 'it' }),
  useLocale: () => ['it', vi.fn()],
  loadNamespaceTranslations: vi.fn(),
  getCantonI18nParams: () => ({}),
}));

const family: SimulationInputs = {
  ...DEFAULT_INPUTS,
  annualIncomeCHF: 85_000,
  maritalStatus: 'MARRIED',
  children: 1,
  familyMembers: 3,
  spouseWorks: false,
};

beforeEach(() => {
  // Svuota anche la copia in memoria di storageAvailability, poi lo storage.
  writeSavedInputs(DEFAULT_INPUTS);
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('imposta alla fonte 2027 accanto al netto', () => {
  it('caso di controllo: 2.978 CHF nel 2026 e 4.642 nel 2027, in entrambi gli anni di calcolo', () => {
    for (const year of [2026, 2027] as const) {
      const result = calculateSimulation({ ...family, ticinoWithholdingTaxYear: year });
      expect(result.sourceTaxByYearCHF![2026]).toBeCloseTo(2978, 0);
      // 87.580 x 5,3%. Il rapporto dei visitatori riporta 4.641,53: e' lo stesso
      // conto del pannello, dove l'imponibile mensile si scrive senza centesimi.
      expect(result.sourceTaxByYearCHF![2027]).toBeCloseTo(4641.74, 1);
    }
  });

  it('prima del 2027 annuncia il cambio, dopo lo confronta con l’anno prima', () => {
    const result = { sourceTaxByYearCHF: { 2026: 2978, 2027: 4641.74 }, ticinoWithholdingTaxYear: 2026 } as SimulationResult;
    const { rerender } = render(<TaxYearNotice result={result} />);
    expect(screen.getByTestId('tax-year-notice').textContent).toContain('calc.taxYear.next 4642 +CHF 1664');
    expect(screen.getByTestId('tax-year-notice').textContent).toContain('calc.taxYear.creditNext');
    rerender(<TaxYearNotice result={{ ...result, ticinoWithholdingTaxYear: 2027 }} />);
    expect(screen.getByTestId('tax-year-notice').textContent).toContain('calc.taxYear.current');
    expect(screen.getByTestId('tax-year-notice').textContent).toContain('calc.taxYear.creditCurrent');
  });
});

describe('nucleo familiare e altro genitore', () => {
  it('il nucleo segue coniuge e figli finché non lo si modifica', () => {
    const married = withDerivedHousehold(DEFAULT_INPUTS, { ...DEFAULT_INPUTS, maritalStatus: 'MARRIED' });
    expect(married.familyMembers).toBe(2);
    expect(withDerivedHousehold(married, { ...married, children: 2 }).familyMembers).toBe(4);
    const manual = withDerivedHousehold(married, { ...married, familyMembers: 6 });
    expect(withDerivedHousehold(manual, { ...manual, children: 2 }).familyMembers).toBe(6);
    expect(householdSize({ maritalStatus: 'DIVORCED', children: 2 })).toBe(3);
  });

  it('il default cambia solo i casi con coniuge che lavora', () => {
    expect(effectiveOtherParentWork(family)).toBe('NONE');
    expect(effectiveOtherParentWork({ ...family, spouseWorks: true })).toBe('IT');
    expect(effectiveOtherParentWork({ ...family, maritalStatus: 'SINGLE' })).toBe('NONE');
    expect(effectiveOtherParentWork({ ...family, children: 0, spouseWorks: true })).toBe('NONE');
    // Dove la domanda non si pone, al motore arrivano i dati di prima.
    expect(withOtherParentDefault(DEFAULT_INPUTS)).toBe(DEFAULT_INPUTS);
  });

  it('se l’altro genitore lavora in Italia conta l’assegno alla famiglia, non alla busta paga', () => {
    const working = { ...family, spouseWorks: true };
    for (const frontierWorkerType of ['NEW', 'OLD'] as const) {
      const profile = { ...working, frontierWorkerType };
      const inItaly = calculateSimulation(withOtherParentDefault(profile));
      const inSwitzerland = calculateSimulation({ ...profile, otherParentWork: 'CH' });
      const { itResident } = inItaly;
      // Prudente: meno dell'importo svizzero (ritenuta massima tolta) e mai sopra il caso CH.
      expect(itResident.familyAllowance).toBeGreaterThan(0.6 * inItaly.chResident.familyAllowance);
      expect(itResident.familyAllowance).toBeLessThan(inItaly.chResident.familyAllowance);
      // Coi valori 2027 i due netti possono coincidere: mezzo centesimo copre la somma in virgola mobile.
      expect(itResident.netIncomeAnnual).toBeLessThanOrEqual(inSwitzerland.itResident.netIncomeAnnual + 0.005);
      expect(inSwitzerland.itResident.netIncomeAnnual - itResident.netIncomeAnnual).toBeLessThan(600);
      // Le righe tornano col netto, e la busta svizzera non contiene l'assegno.
      const rows = itResident.breakdown.filter((item) => item.label !== 'calc.netAnnualIncome' && item.label !== 'calc.grossIncome');
      expect(itResident.grossIncome + rows.reduce((sum, item) => sum + item.amount, 0)).toBeCloseTo(itResident.netIncomeAnnual, 6);
      expect(itResident.swissNetIncomeMonthlyCHF! * inItaly.monthsBasis)
        .toBeLessThan(inSwitzerland.itResident.swissNetIncomeMonthlyCHF! * inItaly.monthsBasis);
      expect(itResident.details.notes).toContain('calc.notes.familyAllowanceHousehold');
      // Chi abita in Svizzera non e' toccato; senza risposta il motore resta com'era.
      expect(inItaly.chResident.familyAllowance).toBe(inSwitzerland.chResident.familyAllowance);
      expect(calculateSimulation(profile).itResident.familyAllowance).toBe(inSwitzerland.itResident.familyAllowance);
    }
  });

  it('il link condiviso conserva la risposta e il nucleo, anche se torna a 1', () => {
    expect(encodeSimulationParams(DEFAULT_INPUTS)).toBe('');
    expect(decodeSimulationParams(encodeSimulationParams(family)).familyMembers).toBe(3);
    const manual = encodeSimulationParams({ ...family, familyMembers: 1, otherParentWork: 'CH' });
    expect(decodeSimulationParams(manual)).toMatchObject({ familyMembers: 1, otherParentWork: 'CH' });
    expect(decodeSimulationParams('?altro-genitore=XX').otherParentWork).toBeUndefined();
  });
});

describe('importi e verdetto', () => {
  it.each([
    ['85000,50', 85000.5],
    ['85000.50', 85000.5],
    ["85'000", 85000],
    ['85’000,5', 85000.5],
    ['85.000', 85000],
    ['85,000', 85000],
    ['1.234.567', 1234567],
    ['85000,', 85000],
    ['', 0],
  ])('%s → %d', (text, value) => {
    expect(parseAmount(text)).toBe(value);
  });

  it('il campo tiene la virgola mentre si scrive e formatta all’uscita', () => {
    function Field() {
      const [value, setValue] = useState(75_000);
      return <><AmountInput aria-label="salario" value={value} onValueChange={setValue} /><output>{value}</output></>;
    }
    render(<Field />);
    const input = screen.getByLabelText('salario') as HTMLInputElement;
    expect(input.value).toBe('75.000');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '85000,' } });
    expect(input.value).toBe('85000,');
    fireEvent.change(input, { target: { value: '85000,50' } });
    expect(screen.getByRole('status').textContent).toBe('85000.5');
    fireEvent.blur(input);
    expect(input.value).toBe(formatAmount(85000.5));
  });

  // Entrando con il Tab il browser seleziona tutto; il passaggio al testo senza
  // punti perdeva la selezione e «85000» si accodava a «75000» (1.000.000).
  it('entrando da tastiera il contenuto resta selezionato, con un clic no', () => {
    const Field = () => {
      const [value, setValue] = useState(75_000);
      return <AmountInput aria-label="salario" value={value} onValueChange={setValue} />;
    };
    render(<Field />);
    const input = screen.getByLabelText('salario') as HTMLInputElement;
    act(() => input.focus());
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['75000', 0, 5]);

    act(() => input.blur());
    fireEvent.pointerDown(input);
    act(() => input.focus());
    expect(input.selectionStart).toBe(input.selectionEnd);
  });

  it('nessun vincitore senza stipendio o senza affitto in Svizzera', () => {
    const rent = [{ id: '1', label: 'expenses.ch.rentPreset', amount: 1800, frequency: 'MONTHLY' as const }];
    expect(verdictState({ annualIncomeCHF: 0, expensesCH: rent })).toBe('noSalary');
    expect(verdictState({ annualIncomeCHF: 80_000, expensesCH: [] })).toBe('beforeHousing');
    expect(verdictState({ annualIncomeCHF: 80_000 })).toBe('beforeHousing');
    expect(verdictState({ annualIncomeCHF: 80_000, expensesCH: rent })).toBe('ready');
    expect(verdictState({ annualIncomeCHF: 80_000, expensesCH: [{ ...rent[0], label: 'Loyer Lugano' }] })).toBe('ready');
    expect(verdictState({ annualIncomeCHF: 80_000, expensesCH: [{ ...rent[0], label: 'Palestra' }] })).toBe('beforeHousing');
  });
});

describe('dati ricordati nel browser', () => {
  // Il calcolo chiesto da un test finisce dentro quel test: lasciati in coda,
  // partono insieme a file concluso e uno riceve il modulo vero.
  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    await vi.dynamicImportSettled();
  });

  it('salva le sole differenze, scarta i valori non validi e non si rompe su JSON guasto', () => {
    expect(savedDelta({ ...DEFAULT_INPUTS, customExchangeRate: 1.2 })).toEqual({});
    writeSavedInputs({ ...DEFAULT_INPUTS, annualIncomeCHF: 92_000.5, children: 2 });
    expect(readSavedInputs()).toEqual({ annualIncomeCHF: 92_000.5, children: 2 });
    window.localStorage.setItem(SAVED_INPUTS_KEY, JSON.stringify({ age: 'x', maritalStatus: 'BOH', expensesCH: [{}] }));
    expect(readSavedInputs()).toEqual({});
    window.localStorage.setItem(SAVED_INPUTS_KEY, '{');
    expect(readSavedInputs()).toEqual({});
  });

  it('ripristina alla visita dopo, ma non sopra un preset o un link', () => {
    const first = renderHook(() => useSimulationState('calculator', null));
    act(() => first.result.current.setInputs((prev) => ({ ...prev, annualIncomeCHF: 91_000, children: 1 })));
    first.unmount();

    const again = renderHook(() => useSimulationState('calculator', null));
    expect(again.result.current.inputs).toMatchObject({ annualIncomeCHF: 91_000, children: 1, familyMembers: 2 });
    again.unmount();

    window.history.replaceState(null, '', '/?reddito=60000');
    const shared = renderHook(() => useSimulationState('calculator', null));
    expect(shared.result.current.inputs).toMatchObject({ annualIncomeCHF: 60_000, children: 0 });
    shared.unmount();
    // Aprire il link non riscrive quello che la persona aveva inserito.
    expect(readSavedInputs()).toMatchObject({ annualIncomeCHF: 91_000 });
  });

  it('precompilato dal profilo ricalcola ma non salva, nemmeno dopo una modifica a mano', async () => {
    const visit = renderHook(() => useSimulationState('calculator', null));
    act(() => visit.result.current.applyProfileInputs((prev) => ({ ...prev, annualIncomeCHF: 91_000, children: 1 })));
    expect(visit.result.current.inputs).toMatchObject({ annualIncomeCHF: 91_000, familyMembers: 2 });
    await waitFor(() => expect(visit.result.current.result?.sourceTaxByYearCHF)
      .toEqual(calculateSimulation(visit.result.current.inputs).sourceTaxByYearCHF));
    expect(window.localStorage.getItem(SAVED_INPUTS_KEY)).toBeNull();

    act(() => visit.result.current.setInputs((prev) => ({ ...prev, age: 44 })));
    expect(visit.result.current.inputs.age).toBe(44);
    expect(window.localStorage.getItem(SAVED_INPUTS_KEY)).toBeNull();
  });

  it('il profilo non tocca quello che era salvato da anonimo', () => {
    writeSavedInputs({ ...DEFAULT_INPUTS, annualIncomeCHF: 70_000 });
    const visit = renderHook(() => useSimulationState('calculator', null));
    act(() => visit.result.current.applyProfileInputs((prev) => ({ ...prev, annualIncomeCHF: 91_000 })));
    act(() => visit.result.current.setInputs((prev) => ({ ...prev, age: 44 })));
    expect(readSavedInputs()).toEqual({ annualIncomeCHF: 70_000 });
  });
});

describe('premi cassa malati del residente', () => {
  const paid = (inputs: Partial<SimulationInputs>) => calculateSimulation({ ...family, ...inputs }).chResident.healthInsurance;

  it('parte dalla media UFSP di un adulto in Ticino', () => {
    expect(DEFAULT_INPUTS.healthInsuranceCHF).toBe(ticinoAdultAveragePremium().chf);
    expect(ticinoAdultAveragePremium(new Date(2026, 11, 31)).chf).toBe(582.3);
    expect(ticinoAdultAveragePremium(new Date(2027, 0, 1)).chf).toBe(603.6);
  });

  it('conta i figli al premio dei minorenni, mai più di quello adulto', () => {
    const child = TICINO_CHILD_AVERAGE_PREMIUM_CHF[2026];
    // L'anno e' quello del calcolo, non quello dell'orologio.
    expect(paid({ children: 1, familyMembers: 3, healthInsuranceCHF: 500, ticinoWithholdingTaxYear: 2027 }))
      .toBeCloseTo((2 * 500 + TICINO_CHILD_AVERAGE_PREMIUM_CHF[2027]) * 12, 6);
    expect(paid({ children: 2, familyMembers: 4, healthInsuranceCHF: 500 })).toBeCloseTo((2 * 500 + 2 * child) * 12, 6);
    expect(paid({ children: 1, familyMembers: 3, healthInsuranceCHF: 100 })).toBe(3 * 100 * 12);
    expect(paid({ children: 2, familyMembers: 4, healthInsuranceCHF: 0 })).toBe(0);
    // Un nucleo scritto a mano più piccolo dei figli lascia almeno un adulto.
    expect(paid({ children: 3, familyMembers: 1, healthInsuranceCHF: 500 })).toBe(500 * 12);
  });
});

describe('busta paga', () => {
  it('usa la tariffa del tipo di frontaliere scelto', () => {
    const newNear = getWithholdingRate(85_000, 'single', 0, 2026);
    const oldNear = getWithholdingRate(85_000, 'single', 0, 2026, { frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' });
    const newFar = getWithholdingRate(85_000, 'single', 0, 2026, { frontierWorkerType: 'NEW', distanceZone: 'OVER_20KM' });
    expect(oldNear).toBeGreaterThan(newNear);
    expect(newFar).toBe(oldNear);
  });
});
