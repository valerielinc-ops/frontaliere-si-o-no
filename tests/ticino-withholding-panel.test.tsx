import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TicinoWithholdingPanel from '@/components/calculator/TicinoWithholdingPanel';
import { itReady, loadLocalePageChunk, setLocale, t, type Locale } from '@/services/i18n';

const label = (key: string) => t('calc.ticinoWithholding.' + key);

function choose(key: string, value: string) {
 fireEvent.change(screen.getByLabelText(label(key)), { target: { value } });
}

function fillIncome(value: string) {
 fireEvent.change(screen.getByLabelText(label('monthlyTaxable')), { target: { value } });
}

function start(residence = 'it') {
 render(<TicinoWithholdingPanel />);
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
