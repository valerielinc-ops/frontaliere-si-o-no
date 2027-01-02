import { afterEach, describe, expect, it, vi } from 'vitest';
import { Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { headlineYear } from '@/services/seo/tariffYearTitle';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { tables2027Notice } from '@/services/fisco/tables2027Notice';
import CalculatorAboveFold from '@/components/tabs/CalculatorAboveFold';
import VitaTabContent from '@/components/tabs/VitaTabContent';
import JobComparator from '@/components/comparators/JobComparator';
import {
  CALCULATOR_SCOPE_NOTICE_CLASS,
  CALCULATOR_SCOPE_NOTICE_ID,
  adoptCalculatorScopeNotice,
} from '@/services/staticFallbackHandoff';

const state = vi.hoisted(() => ({ vitaSubTab: 'living-ch', calcolatoreSubTab: 'calculator' }));

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    locale: 'it',
    t: (key: string) => ({
      'seoContent.vita.title': 'Vita Quotidiana del Frontaliere',
      'seoContent.calculator.title': 'Calcolatore Stipendio Frontaliere Svizzera 2026',
      'seoContent.calculatorIndex.title': 'Simulatore stipendio netto per frontalieri 2026',
      'jobs.v2.title': 'Mi conviene questa offerta?',
    }[key] ?? key),
  }),
  useLocale: () => ['it'],
}));
vi.mock('@/services/NavigationContext', () => ({
  useNavigation: () => ({ vitaSubTab: state.vitaSubTab, calcolatoreSubTab: state.calcolatoreSubTab }),
}));
vi.mock('@/services/TabContentContext', () => ({
  useTabContent: () => ({ userProfile: null, authUser: null, seoLanding: null }),
}));
vi.mock('@/components/shared/DataFreshness', () => ({ default: () => null }));
vi.mock('@/components/shared/SeoContentBlock', () => ({ default: () => null }));
vi.mock('@/components/guide/FrontierGuide', () => ({ default: () => null }));
vi.mock('@/components/shared/AdSenseBanner', () => ({ default: () => null }));
vi.mock('@/components/shared/DesktopTopBanner', () => ({ default: () => null }));
vi.mock('@/services/exchangeRateService', () => ({ useExchangeRate: () => ({ rate: 1 }) }));
vi.mock('@/components/shared/RelatedTools', () => ({ default: () => null }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  state.vitaSubTab = 'living-ch';
  state.calcolatoreSubTab = 'calculator';
  history.replaceState(null, '', '/');
});

describe('VitaTabContent headline year', () => {
  it('shows the current headline year on /vivere-in-ticino/ and preserves subpage copy', async () => {
    history.replaceState(null, '', '/vivere-in-ticino/');
    expect(window.location.pathname).toBe('/vivere-in-ticino/');
    const { rerender } = render(<Suspense fallback={null}><VitaTabContent /></Suspense>);
    const landingHeading = await screen.findByRole('heading', { level: 1 });
    expect(landingHeading.textContent).toBe('Vita Quotidiana del Frontaliere ' + headlineYear());

    history.replaceState(null, '', '/vivere-in-ticino/vivere-in-svizzera/');
    expect(window.location.pathname).toBe('/vivere-in-ticino/vivere-in-svizzera/');
    rerender(<Suspense fallback={null}><VitaTabContent /></Suspense>);
    const subpageHeading = await screen.findByRole('heading', { level: 1 });
    expect(subpageHeading.textContent).toBe('Vita Quotidiana del Frontaliere');
  });
});

describe('CalculatorAboveFold tariff period', () => {
  it.each([
    ['2026-12-31T22:59:59.000Z', 2026, true],
    ['2026-12-31T23:00:00.000Z', 2027, false],
  ] as const)('renders headline and tariff period at %s', (instant, calculatorYear, hasTransition) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    history.replaceState(null, '', '/');
    const { container } = render(<CalculatorAboveFold />);
    const notice = tables2027Notice('it', defaultTicinoCalculatorTaxYear());

    expect(defaultTicinoCalculatorTaxYear()).toBe(calculatorYear);
    expect(container.querySelector('h1')?.textContent).toContain('2027');
    expect(headlineYear()).toBe(2027);
    expect(container.querySelector('[data-tables-2027-notice]')?.textContent).toContain(notice.effective);
    expect(container.querySelector('[data-tables-2027-notice] a')?.getAttribute('href')).toBe(notice.href);
    if (hasTransition) {
      expect(notice.transition).toBeDefined();
      expect(container.querySelector('[data-tables-2027-notice]')?.textContent).toContain(notice.transition);
    } else {
      expect(notice.transition).toBeUndefined();
      expect(container.querySelector('[data-tables-2027-notice]')?.textContent).not.toContain('fino al 31 dicembre 2026');
    }
  });
});

describe('CalculatorAboveFold regime notice', () => {
  const key = 'calculator.regimeScope.notice';

  it('holds the place of the notice the static shell still shows, then receives it', () => {
    const shell = document.createElement('div');
    shell.id = 'loading-shell';
    const painted = document.createElement('p');
    painted.id = CALCULATOR_SCOPE_NOTICE_ID;
    painted.textContent = key;
    shell.append(painted);
    document.body.append(shell);
    const { container } = render(<CalculatorAboveFold />);

    const held = container.querySelector<HTMLElement>('[data-calculator-scope-host] > p')!;
    expect(held.textContent).toBe(key);
    expect(held.className).toBe(CALCULATOR_SCOPE_NOTICE_CLASS);
    expect(held.style.visibility).toBe('hidden');
    expect(held.getAttribute('aria-hidden')).toBe('true');

    adoptCalculatorScopeNotice(shell, container);
    shell.remove();
    expect([...container.querySelectorAll('[data-calculator-scope-host] > *')]).toEqual([painted]);
  });

  it('draws one visible notice when the page opens inside the app', () => {
    const { container } = render(<CalculatorAboveFold />);
    expect(container.querySelector('[data-calculator-scope-host]')).toBeNull();
    expect(screen.getAllByText(key)).toHaveLength(1);
  });
});

describe('JobComparator headline year', () => {
  it.each([
    ['2026-12-31T22:59:59.000Z', 2026],
    ['2026-12-31T23:00:00.000Z', 2027],
  ] as const)('uses the calculator tariff year at %s', (instant, tariffYear) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    const { container } = render(<JobComparator />);

    expect(defaultTicinoCalculatorTaxYear()).toBe(tariffYear);
    expect(container.querySelector('h1')?.textContent).toBe('Mi conviene questa offerta? ' + tariffYear);
  });
});
