import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INPUTS, SWISS_CHILD_ALLOWANCE_ANNUAL } from '@/constants';
import { calculateSimulation, calculateTicinoWithholdingEstimate, calculateTransitionalFrontierNet } from '@/services/calculationService';
import type { SimulationInputs } from '@/types';
import TicinoWithholdingPanel from '@/components/calculator/TicinoWithholdingPanel';
import { itReady, loadLocalePageChunk, setLocale, t, type Locale } from '@/services/i18n';

const label = (key: string) => t('calc.ticinoWithholding.' + key);

function choose(key: string, value: string) {
 fireEvent.change(screen.getByLabelText(label(key)), { target: { value } });
}

function fillIncome(value: string) {
 fireEvent.change(screen.getByLabelText(label('monthlyTaxable')), { target: { value } });
}

function start(residence = 'it', comparisonInputs?: SimulationInputs) {
 render(<TicinoWithholdingPanel comparisonInputs={comparisonInputs} />);
 fireEvent.click(screen.getByText(label('title')));
 choose('subject', 'yes');
 choose('stableYear', 'yes');
 choose('noChurchTax', 'yes');
 choose('residence', residence);
}

function italy(domicile: string, frequency: string, eligible: string, transitional?: string) {
 choose('domicile', domicile);
 choose('return', frequency);
 choose('eligible', eligible);
 if (transitional !== undefined) choose('transitional', transitional);
}

function unmarried(children: string) {
 choose('method', 'family');
 choose('familyKind', 'unmarried');
 choose('children', children);
}

const status = () => screen.getByRole('status');

beforeEach(async () => {
 vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
 await itReady;
 setLocale('it');
});

afterEach(() => {
 cleanup();
 vi.useRealTimers();
});

describe('stima della sola ritenuta ticinese', () => {
 it.each([
  ['2026-12-31T22:59:59Z', '2026'],
  ['2026-12-31T23:00:00Z', '2027'],
 ])('propone l’anno di Zurigo a %s', (instant, year) => {
  vi.setSystemTime(new Date(instant));
  render(<TicinoWithholdingPanel />);
  expect(screen.getByLabelText(label('year'))).toHaveValue(year);
 });

 it.each([
  ['ch', '', '', '', undefined, 'A0'],
  ['it', 'yes', 'daily', 'yes', 'yes', 'A0'],
  ['it', 'yes', 'daily', 'yes', 'no', 'R0'],
  ['it', 'yes', 'weekly', 'yes', undefined, 'W0'],
  ['it', 'no', 'daily', 'yes', undefined, 'W0'],
  ['it', 'yes', 'daily', 'no', undefined, 'W0'],
 ])('risolve il gruppo tariffario %s/%s/%s/%s/%s', (residence, domicile, frequency, eligible, transitional, code) => {
  start(residence);
  if (residence === 'it') italy(domicile, frequency, eligible, transitional);
  fillIncome('6000');
  unmarried('0');
  expect(status()).toHaveTextContent('2027, tariffa ' + code);
  expect(status()).toHaveTextContent(/CHF/);
 });

 it('ricorda le tabelle W-Z a chi sceglie il 25% in Italia, solo dal 2027 e solo per chi abita in Italia', () => {
  start('it');
  expect(screen.getByText(label('substituteTax'))).toHaveTextContent(/25 ?%.*W, X, Y o Z/);
  choose('year', '2026');
  expect(screen.queryByText(label('substituteTax'))).toBeNull();
  choose('year', '2027');
  choose('residence', 'ch');
  expect(screen.queryByText(label('substituteTax'))).toBeNull();
 });

 it('ricalcola il fuori accordo sulla tariffa ordinaria dopo la selezione manuale del 2026', () => {
  start();
  italy('no', 'daily', 'yes');
  fillIncome('6000');
  unmarried('0');
  expect(status()).toHaveTextContent('2027, tariffa W0');
  choose('year', '2026');
  expect(status()).toHaveTextContent('2026, tariffa A0');
 });

 it('usa la tariffa per due redditi quando il partner percepisce reddito sostitutivo', () => {
  start('ch');
  fillIncome('6000');
  choose('method', 'family');
  choose('familyKind', 'married');
  choose('children', '0');
  expect(screen.getByLabelText(label('partnerIncome'))).toHaveAccessibleName(/indennità sostitutive/);
  expect(status()).toHaveTextContent(label('incomplete'));
  choose('partnerIncome', 'yes');
  expect(status()).toHaveTextContent('2027, tariffa C0');
  choose('partnerIncome', 'no');
  expect(status()).toHaveTextContent('2027, tariffa B0');
 });

 it('toglie la cifra in caso di parità, conta solo i figli accreditati e gestisce la separazione', () => {
  start();
  italy('yes', 'daily', 'yes', 'no');
  fillIncome('6000');
  unmarried('2');
  choose('cohabits', 'no');
  expect(status()).toHaveTextContent('2027, tariffa U2');
  choose('cohabits', 'yes');
  const compare = (number: number, value: string) => fireEvent.change(screen.getByLabelText(
   t('calc.ticinoWithholding.comparison', { number }),
  ), { target: { value } });
  compare(1, 'notRequired');
  expect(status()).toHaveTextContent(label('incomplete'));
  compare(2, 'lower');
  expect(status()).toHaveTextContent('2027, tariffa U1');
  compare(2, 'higher');
  expect(status()).toHaveTextContent('2027, tariffa U2');
  compare(2, 'unknown');
  expect(status()).toHaveTextContent(label('incomplete'));
  expect(status()).not.toHaveTextContent(/CHF/);
  choose('children', '6');
  expect(status()).toHaveTextContent(label('unsupported-family'));
 });

 it('ritira la cifra quando l’imponibile manca, il profilo cambia o il periodo è parziale', () => {
  start('ch');
  unmarried('0');
  expect(status()).toHaveTextContent(label('incomplete'));
  fillIncome('6000');
  expect(status()).toHaveTextContent('2027, tariffa A0');
  fillIncome('');
  expect(status()).toHaveTextContent(label('incomplete'));
  fillIncome('6000');
  choose('residence', 'it');
  expect(status()).toHaveTextContent(label('incomplete'));
  italy('yes', 'daily', 'yes');
  expect(status()).toHaveTextContent(label('incomplete'));
  choose('stableYear', 'no');
  expect(status()).toHaveTextContent(label('outside-scope'));
  expect(status()).not.toHaveTextContent(/CHF/);
 });

 it('protegge i campi e il risultato nelle registrazioni di sessione', () => {
  start('ch');
  fillIncome('6000');
  unmarried('0');
  expect(status()).toHaveTextContent('2027, tariffa A0');
  for (const element of [status(), screen.getByLabelText(label('monthlyTaxable'))]) {
   expect(element.closest('.ph-no-capture')).toHaveAttribute('data-clarity-mask', 'true');
  }
 });

 it('controlla il codice da cedolino e chiede conferma dopo un cambio anno', () => {
  start();
  italy('no', 'weekly', 'yes');
  fillIncome('6000');
  choose('method', 'payroll');
  const code = screen.getByLabelText(label('payrollCode'));
  fireEvent.change(code, { target: { value: ' r0 ' } });
  expect(status()).toHaveTextContent(label('invalid-code'));
  fireEvent.change(code, { target: { value: ' w0n ' } });
  expect(status()).toHaveTextContent('2027, tariffa W0');
  choose('year', '2026');
  expect(code).toHaveValue('');
  expect(status()).toHaveTextContent(label('incomplete'));
  fireEvent.change(code, { target: { value: 'A0' } });
  expect(status()).toHaveTextContent('2026, tariffa A0');
 });

 it.each([
  ['it', 'Stima dell’imposta alla fonte in Ticino', 'Ritenuta stimata'],
  ['en', 'Ticino withholding tax estimate', 'Estimated withholding'],
  ['de', 'Schätzung der Quellensteuer im Tessin', 'Geschätzte Quellensteuer'],
  ['fr', 'Estimation de l’impôt à la source au Tessin', 'Retenue estimée'],
 ] as const)('localizza il pannello e la stima in %s', async (locale: Locale, title, result) => {
  await loadLocalePageChunk(locale, 'calculator');
  setLocale(locale);
  start('ch');
  unmarried('0');
  fillIncome('6000');
  expect(screen.getByText(title)).toBeVisible();
  expect(within(status()).getByText(new RegExp(result))).toBeVisible();
  expect(status()).not.toHaveTextContent(/\{(?:code|annual|year|monthly)\}/);
 });
});

describe('proiezione esplicita del netto transitorio', () => {
 const oldInputs = { ...DEFAULT_INPUTS, frontierWorkerType: 'OLD' as const, annualIncomeCHF: 72_000, customExchangeRate: 1.1 };
 const oldProfile = {
  residence: 'IT' as const, subjectToSourceTax: true, domicileInList1: true,
  returnFrequency: 'DAILY' as const, eligibleCrossBorderStatus: true, verifiedTransitionalRight: true,
 };
 const a0 = (year: 2026 | 2027) => calculateTicinoWithholdingEstimate({
  year, annualTaxableIncomeCHF: 72_000, profile: oldProfile, confirmedPayrollCode: 'A0',
 });

 it('applica una sola ritenuta agli importi CHF ed EUR, con le due colonne sullo stesso anno', () => {
  const simulated = (ticinoWithholdingTaxYear: 2026 | 2027) => calculateSimulation({ ...oldInputs, ticinoWithholdingTaxYear });
  const a = calculateTransitionalFrontierNet(oldInputs, a0(2026), 72_000, true)!.comparison;
  const b = calculateTransitionalFrontierNet(oldInputs, a0(2027), 72_000, true)!.comparison;
  expect(a).toEqual(simulated(2026));
  expect([a.ticinoWithholdingTaxYear, b.ticinoWithholdingTaxYear]).toEqual([2026, 2027]);
  expect(a.itResident.taxes).toBeCloseTo(7272);
  expect(b.itResident.taxes).toBeCloseTo(7344);
  expect(a.itResident.netIncomeAnnual - b.itResident.netIncomeAnnual).toBeCloseTo(72);
  expect(a.itResident.netIncomeMonthly - b.itResident.netIncomeMonthly).toBeCloseTo(6);
  expect(b.chResident).toEqual(simulated(2027).chResident);
  expect(b.itResident.details.irpefDetails).toBeUndefined();
  expect(b.itResident.breakdown.filter(row => row.label === 'calc.sourceChFull')).toEqual([
   expect.objectContaining({ amount: expect.closeTo(-7344), amountEUR: expect.closeTo(-8078.4) }),
  ]);
  expect(b.itResident.breakdown.filter(row => row.label !== 'calc.netAnnualIncome')
   .reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(b.itResident.netIncomeAnnual);
  expect(b.savingsEUR).toBeCloseTo(b.savingsCHF * oldInputs.customExchangeRate);
 });

 it.each([[70_000, 5833.33], [80_000, 6666.67]])(
  'accetta il mensile al centesimo per CHF %i annui e conserva la ritenuta stimata',
  (annualIncomeCHF, matchingMonthlyCHF) => {
   const inputs = { ...oldInputs, annualIncomeCHF };
   const project = (monthlyCHF: number) => {
    const annualTaxableIncomeCHF = monthlyCHF * 12;
    const estimate = calculateTicinoWithholdingEstimate({
     year: 2027, annualTaxableIncomeCHF, profile: oldProfile, confirmedPayrollCode: 'A0',
    });
    if (estimate.status !== 'estimated') throw new Error('Ritenuta attesa per A0');
    return { estimate, projection: calculateTransitionalFrontierNet(inputs, estimate, annualTaxableIncomeCHF, true) };
   };

   const { estimate, projection } = project(matchingMonthlyCHF);
   expect(projection?.comparison.itResident.taxes).toBe(estimate.annualWithholdingCHF);
   expect(project(matchingMonthlyCHF - 0.01).projection).toBeUndefined();
   expect(project(matchingMonthlyCHF + 0.01).projection).toBeUndefined();
   expect(project(matchingMonthlyCHF + 1).projection).toBeUndefined();
  },
 );

 it('include gli assegni imponibili nella base e separa la quota sanitaria', () => {
  const inputs = { ...oldInputs, maritalStatus: 'MARRIED' as const, children: 1, enableOldFrontierHealthTax: true };
  const withholding = calculateTicinoWithholdingEstimate({
   year: 2027, annualTaxableIncomeCHF: 72_000 + SWISS_CHILD_ALLOWANCE_ANNUAL, profile: oldProfile, confirmedPayrollCode: 'B1',
  });
  const { itResident } = calculateTransitionalFrontierNet(inputs, withholding, 72_000 + SWISS_CHILD_ALLOWANCE_ANNUAL, true)!.comparison;
  expect(itResident.familyAllowance).toBe(SWISS_CHILD_ALLOWANCE_ANNUAL);
  const tax = itResident.breakdown.find(row => row.label === 'calc.sourceChFull')!;
  const health = itResident.breakdown.find(row => row.label === 'calc.ssnHealthTax')!;
  expect(health.amount).toBeLessThan(0);
  expect(itResident.taxes).toBeCloseTo(-tax.amount - health.amount);
  expect(itResident.details.irpefDetails).toBeUndefined();
 });

 it('ferma il netto con reddito non confermato, profilo diverso o basi divergenti', () => {
  const estimate = a0(2027);
  expect(calculateTransitionalFrontierNet(oldInputs, estimate, 72_000, false)).toBeUndefined();
  expect(calculateTransitionalFrontierNet({ ...oldInputs, annualIncomeCHF: 73_000 }, estimate, 72_000, true)).toBeUndefined();
  expect(calculateTransitionalFrontierNet({ ...oldInputs, maritalStatus: 'MARRIED' }, estimate, 72_000, true)).toBeUndefined();
  expect(calculateTransitionalFrontierNet({ ...oldInputs, frontierWorkerType: 'NEW' }, estimate, 72_000, true)).toBeUndefined();

  for (const [profile, code] of [
   [{ ...oldProfile, verifiedTransitionalRight: false }, 'R0'],
   [{ ...oldProfile, returnFrequency: 'WEEKLY' as const }, 'W0'],
   [{ ...oldProfile, domicileInList1: false }, 'W0'],
   [{ ...oldProfile, residence: 'CH_DIMORANTE' as const }, 'A0'],
  ] as const) {
   const unsupported = calculateTicinoWithholdingEstimate({
    year: 2027, annualTaxableIncomeCHF: 72_000, profile, confirmedPayrollCode: code,
   });
   expect(unsupported.status).toBe('estimated');
   expect(calculateTransitionalFrontierNet(oldInputs, unsupported, 72_000, true)).toBeUndefined();
  }
 });

 it('mostra il netto nel pannello privato e lo ritira al cambio di imponibile o di regime', () => {
  start('it', oldInputs);
  italy('yes', 'daily', 'yes', 'yes');
  fillIncome('6000');
  unmarried('0');
  expect(screen.queryByText(t('calc.ticinoWithholding.netItaly', { year: 2027 }))).toBeNull();
  expect(screen.getByText(t('calc.ticinoWithholding.scope', { year: 2027 }))).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(label('netConfirm')));
  const net = screen.getByText(t('calc.ticinoWithholding.netItaly', { year: 2027 }));
  expect(net.closest('.ph-no-capture')).toHaveAttribute('data-clarity-mask', 'true');
  const postedWithholding = within(net.closest('section')!).getByText(t('calc.sourceChFull'));
  expect(within(net.closest('section')!).getByText(t('calc.ticinoWithholding.netSwiss', { year: 2027 }))).toBeInTheDocument();
  expect(postedWithholding.nextElementSibling).toHaveTextContent(/7[’'\s]?344/);
  expect(postedWithholding.nextElementSibling).toHaveTextContent(/8078,40/);
  choose('year', '2026');
  expect(screen.getByText(t('calc.ticinoWithholding.netItaly', { year: 2026 }))).toBeInTheDocument();
  fillIncome('6100');
  expect(screen.getByText(label('netMismatch'))).toBeInTheDocument();
  expect(status()).toHaveTextContent('2026, tariffa A0');
  fillIncome('6000');
  choose('transitional', 'no');
  expect(screen.queryByText(label('netTitle'))).toBeNull();
  expect(status()).toHaveTextContent('2026, tariffa R0');
 });
});
