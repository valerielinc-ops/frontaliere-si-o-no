import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import MobileCalcLayout from '@/components/calculator/MobileCalcLayout';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        'mobileCalc.salary': 'Stipendio',
        'input.frontierType': 'Tipo frontaliere',
        'input.newFrontier': 'Nuovo frontaliere',
        'input.postDate': 'Post 2024',
        'input.oldFrontier': 'Vecchio frontaliere',
        'input.preDate': 'Pre 2024',
        'input.within20km': 'Entro 20km',
        'input.over20km': 'Oltre 20km',
        'mobileCalc.betterIT': 'Meglio in Italia',
        'mobileCalc.betterCH': 'Meglio in Svizzera',
        'mobileCalc.savings': 'Risparmio',
        'mobileCalc.perMonth': '/mese',
        'mobileCalc.liveInCH': 'Vivo in CH',
        'mobileCalc.crossBorderIT': 'Frontaliere IT',
        'mobileCalc.viewFullAnalysis': 'Analisi completa',
        'mobileCalc.customize': 'Personalizza',
        'mobileCalc.adjustParams': 'Modifica parametri',
      };
      return map[key] || key;
    },
  }),
  getCantonI18nParams: () => ({} as Record<string, string>),
}));

const { remoteConfig } = vi.hoisted(() => ({ remoteConfig: { analysisGate: 'off' } }));
vi.mock('@/services/firebase', () => ({
  getConfigValue: vi.fn(async () => remoteConfig.analysisGate),
  getApp: vi.fn(),
}));

vi.mock('@/services/analytics', () => ({
  Analytics: { trackEvent: vi.fn() },
}));

vi.mock('@/services/authService', () => ({
  useAuth: () => ({ user: null, signIn: vi.fn() }),
  renderGoogleButtonWithReadiness: vi.fn().mockResolvedValue(false),
  signInWithLinkedIn: vi.fn(),
}));

vi.mock('@/hooks/useLinkedInSignInAvailable', () => ({
  useLinkedInSignInAvailable: () => false,
  linkedInPendingClass: () => '',
}));

vi.mock('@/services/newsletterSubscribers', () => ({
  upsertNewsletterSubscriber: vi.fn(),
  markNewsletterSubscribedLocally: vi.fn(),
}));

vi.mock('@/services/lazyRetry', () => ({
  lazyRetry: (loader: any) => {
    const React = require('react');
    return React.lazy(loader);
  },
}));

vi.mock('@/components/shared/ShareableResultCard', () => ({
  default: () => <div data-testid="share-card" />,
}));

vi.mock('@/components/shared/SubscriptionCTA', () => ({
  default: () => <div data-testid="subscription-cta" />,
}));

function buildResult(chMonthly: number, itMonthly: number) {
  return {
    chResident: {
      swissNetIncomeMonthlyCHF: chMonthly,
      netIncomeMonthly: chMonthly,
      netIncomeAnnual: chMonthly * 12,
    },
    itResident: {
      netIncomeMonthly: itMonthly,
      netIncomeAnnual: itMonthly * 12,
      taxes: 0,
    },
    savingsCHF: chMonthly - itMonthly,
    savingsEUR: (chMonthly - itMonthly) * 0.92 * 12,
    ticinoWithholdingTaxYear: 2026,
    monthsBasis: 12,
    exchangeRate: 0.92,
  } as any;
}

const baseInputs = {
  annualIncomeCHF: 80000,
  frontierWorkerType: 'NEW',
  distanceZone: 'WITHIN_20KM',
  age: 30,
  maritalStatus: 'SINGLE',
  spouseWorks: false,
  children: 0,
};

describe('MobileCalcLayout net delta badge', () => {
  it('shows temporary-style delta badges on the mobile result card when net values change', () => {
    const setInputs = vi.fn();
    const { rerender } = render(
      <MobileCalcLayout
        inputs={baseInputs as any}
        setInputs={setInputs}
        onCalculate={vi.fn()}
        result={buildResult(5000, 4700)}
      />,
    );

    expect(screen.queryByText(/\+CHF/i)).toBeNull();

    rerender(
      <MobileCalcLayout
        inputs={{ ...baseInputs, annualIncomeCHF: 85000 } as any}
        setInputs={setInputs}
        onCalculate={vi.fn()}
        result={buildResult(5300, 4900)}
      />,
    );

    expect(screen.getByText('+CHF 300')).toBeInTheDocument();
    expect(screen.getByText('+CHF 200')).toBeInTheDocument();
  });
});

describe('MobileCalcLayout distance zone', () => {
  it.each(['NEW', 'OLD'])('offers the 20 km choice to %s frontier workers', (frontierWorkerType) => {
    const setInputs = vi.fn();
    render(
      <MobileCalcLayout
        inputs={{ ...baseInputs, frontierWorkerType } as any}
        setInputs={setInputs}
        onCalculate={vi.fn()}
        result={buildResult(5000, 4700)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Oltre 20km' }));
    expect(setInputs).toHaveBeenCalled();
  });
});

describe('MobileCalcLayout analysis gate', () => {
  it('shows the requested analysis with no window in front of it', async () => {
    render(
      <MobileCalcLayout
        inputs={baseInputs as any}
        setInputs={vi.fn()}
        onCalculate={vi.fn()}
        result={buildResult(5000, 4700)}
        renderResultView={() => <p>analisi</p>}
      />,
    );
    const button = screen.getByRole('button', { name: 'Analisi completa (Vivo in CH)' });
    fireEvent.pointerDown(button);
    await act(async () => { await vi.dynamicImportSettled(); });
    fireEvent.click(button);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('analisi')).toBeInTheDocument();
  });

  it('keeps the gate, when Remote Config turns it on, usable with storage blocked', async () => {
    remoteConfig.analysisGate = 'on';
    const realStorage = window.localStorage;
    const blockedStorage: Storage = {
      getItem: () => { throw new DOMException('storage blocked', 'SecurityError'); },
      setItem: () => { throw new DOMException('storage blocked', 'SecurityError'); },
      removeItem: () => { throw new DOMException('storage blocked', 'SecurityError'); },
      clear: () => { throw new DOMException('storage blocked', 'SecurityError'); },
      key: () => null,
      get length() { return 0; },
    };
    Object.defineProperty(window, 'localStorage', { value: blockedStorage, configurable: true });

    try {
      expect(() => render(
        <MobileCalcLayout
          inputs={baseInputs as any}
          setInputs={vi.fn()}
          onCalculate={vi.fn()}
          result={buildResult(5000, 4700)}
        />,
      )).not.toThrow();
      const button = screen.getByRole('button', { name: 'Analisi completa (Vivo in CH)' });
      fireEvent.pointerDown(button);
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(() => fireEvent.click(button)).not.toThrow();

      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(() => fireEvent.click(screen.getByRole('button', { name: 'newsletterGate.skip' }))).not.toThrow();
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      Object.defineProperty(window, 'localStorage', { value: realStorage, configurable: true });
    }
  });
});
