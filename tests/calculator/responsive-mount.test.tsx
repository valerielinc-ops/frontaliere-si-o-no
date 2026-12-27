import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_INPUTS } from '@/constants';
import { itReady, t } from '@/services/i18n';
import CalcolatoreTabContent from '@/components/tabs/CalcolatoreTabContent';
import CalculatorAboveFold from '@/components/tabs/CalculatorAboveFold';

const viewport = vi.hoisted(() => ({ desktop: false, setInputs: vi.fn(), setInputsAutomatic: vi.fn(), fetchRate: vi.fn(async () => 1.07123) }));
vi.mock('@/services/exchangeRateService', () => ({ fetchExchangeRate: viewport.fetchRate }));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => viewport.desktop }));
vi.mock('@/services/NavigationContext', () => ({ useNavigation: () => ({ calcolatoreSubTab: 'calculator' }) }));
vi.mock('@/services/TabContentContext', () => ({ useTabContent: () => ({
 inputs: DEFAULT_INPUTS, setInputs: viewport.setInputs, setInputsAutomatic: viewport.setInputsAutomatic, result: {}, isResultStale: false, handleCalculate: vi.fn(),
 showDeferredHomeWidgets: false, seoLanding: null, userProfile: null, navigateTo: vi.fn(),
}) }));
vi.mock('@/components/calculator/MobileCalcLayout', () => ({ default: () => <div data-testid="mobile-calculator" /> }));
vi.mock('@/components/calculator/InputCard', () => ({ InputCard: () => <div data-testid="desktop-input" /> }));
vi.mock('@/components/calculator/ResultsView', () => ({ ResultsView: () => <div data-testid="desktop-result" /> }));
vi.mock('@/components/shared/DesktopTopBanner', () => ({ default: () => null }));
vi.mock('@/components/shared/AdSenseBanner', () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.clearAllMocks(); history.replaceState(null, '', '/'); });

describe('calculator responsive mounting', () => {
 it.each([false, true])('shows the salary controls before the job link on the dedicated index (desktop=%s)', async desktop => {
  await itReady;
  history.replaceState(null, '', '/calcola-stipendio/');
  viewport.desktop = desktop;
  const { container } = render(<CalcolatoreTabContent />);
  const controls = await screen.findByTestId(desktop ? 'desktop-input' : 'mobile-calculator');
  expect(screen.getAllByText(t('calc.ticinoWithholding.title'))).toHaveLength(1);
  const jobs = container.querySelector('a[href="/cerca-lavoro-ticino/"]')!;
  expect(controls.compareDocumentPosition(jobs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await waitFor(() => expect(viewport.setInputsAutomatic).toHaveBeenCalled());
 });

 it.each([false, true])('carries the examples table from the first commit and never unmounts it (desktop=%s)', async desktop => {
  await itReady;
  history.replaceState(null, '', '/calcola-stipendio/');
  viewport.desktop = desktop;
  const { container, rerender } = render(<CalcolatoreTabContent />);
  // Synchronous on purpose: a lazy chunk here would blank the table the static page shows.
  const table = container.querySelector('#fiscal-examples-2026 table');
  expect(table).not.toBeNull();
  await screen.findByTestId(desktop ? 'desktop-input' : 'mobile-calculator');
  viewport.desktop = !desktop;
  rerender(<CalcolatoreTabContent />);
  await screen.findByTestId(desktop ? 'mobile-calculator' : 'desktop-input');
  expect(container.querySelector('#fiscal-examples-2026 table')).toBe(table);
  await waitFor(() => expect(viewport.setInputsAutomatic).toHaveBeenCalled());
 });

 it('links the homepage to the dedicated calculator index', async () => {
  history.replaceState(null, '', '/');
  const { container } = render(
   <>
    <CalculatorAboveFold />
    <CalcolatoreTabContent />
   </>,
  );
  expect(container.querySelector('a[href="/calcola-stipendio/"]')).toHaveAccessibleName();
  await waitFor(() => expect(viewport.setInputsAutomatic).toHaveBeenCalled());
 });

 it('keeps the desktop calculation subtree unmounted on mobile and restores it on resize', async () => {
  viewport.desktop = false;
  const { rerender } = render(<CalcolatoreTabContent />);
  await screen.findByTestId('mobile-calculator');
  await waitFor(() => expect(viewport.setInputsAutomatic).toHaveBeenCalled());
  // The downloaded rate is not an edit by the visitor: it must not count as a calculation.
  expect(viewport.setInputs).not.toHaveBeenCalled();
  const updateRate = viewport.setInputsAutomatic.mock.calls[0][0];
  expect(updateRate(DEFAULT_INPUTS).customExchangeRate).toBe(1.07123);
  expect(viewport.fetchRate).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('desktop-input')).not.toBeInTheDocument();
  expect(screen.queryByTestId('desktop-result')).not.toBeInTheDocument();
  viewport.desktop = true;
  rerender(<CalcolatoreTabContent />);
  await screen.findByTestId('desktop-result');
  expect(screen.getByTestId('desktop-input')).toBeInTheDocument();
  expect(screen.queryByTestId('mobile-calculator')).not.toBeInTheDocument();
  viewport.desktop = false;
  rerender(<CalcolatoreTabContent />);
  await waitFor(() => expect(screen.getByTestId('mobile-calculator')).toBeInTheDocument());
  expect(screen.queryByTestId('desktop-result')).not.toBeInTheDocument();
  expect(viewport.fetchRate).toHaveBeenCalledTimes(1);
 });
});
