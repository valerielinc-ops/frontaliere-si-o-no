import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { headlineYear } from '@/services/seo/tariffYearTitle';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { tables2027Notice } from '@/services/fisco/tables2027Notice';
import CalculatorAboveFold from '@/components/tabs/CalculatorAboveFold';
import VitaTabContent from '@/components/tabs/VitaTabContent';

const state = vi.hoisted(() => ({ vitaSubTab: 'living-ch', calcolatoreSubTab: 'calculator' }));

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ locale: 'it', t: () => 'Vita Quotidiana del Frontaliere' }),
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
vi.mock('@/components/shared/StaticPageFrame', () => ({
  TitledSection: ({ title, children }: { title: React.ReactNode; children: React.ReactNode }) => <section>{title}{children}</section>,
  ToolSuspense: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  state.vitaSubTab = 'living-ch';
  state.calcolatoreSubTab = 'calculator';
  history.replaceState(null, '', '/');
});

describe('VitaTabContent headline year', () => {
  it('shows the current headline year on /vivere-in-ticino/ and preserves subpage copy', () => {
    history.replaceState(null, '', '/vivere-in-ticino/');
    const { container, rerender } = render(<VitaTabContent />);
    expect(container.querySelector('h1')?.textContent).toContain(String(headlineYear()));

    history.replaceState(null, '', '/vivere-in-ticino/vivere-in-svizzera/');
    rerender(<VitaTabContent />);
    expect(container.querySelector('h1')?.textContent).not.toContain(String(headlineYear()));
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
