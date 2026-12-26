import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'it' as const }),
  useLocale: () => ['it' as const, vi.fn()],
  t: (key: string) => key,
  getLocale: () => 'it' as const,
  onLocaleChange: vi.fn(() => vi.fn()),
  getCantonI18nParams: () => ({} as Record<string, string>),
}));

// La versione compatta (mobile) mostra solo tre campi: qui serve il modulo completo.
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => true }));

import { InputCard } from '@/components/calculator/InputCard';
import { DEFAULT_INPUTS } from '@/constants';
import { readSavedInputs, writeSavedInputs } from '@/components/calculator/savedInputs';
import type { SimulationInputs } from '@/types';

const renderCard = (overrides: Partial<SimulationInputs>) => {
  const setInputs = vi.fn();
  render(
    <InputCard
      inputs={{ ...DEFAULT_INPUTS, ...overrides }}
      setInputs={setInputs}
      onCalculate={vi.fn()}
      exchangeRate={{ fetchRate: vi.fn(), loadingRate: false, lastRateUpdate: null } as unknown as React.ComponentProps<typeof InputCard>['exchangeRate']}
    />,
  );
  return setInputs;
};

describe('InputCard: fascia di confine', () => {
  it.each(['NEW', 'OLD'] as const)('la scelta dei 20 km compare per %s', (frontierWorkerType) => {
    const setInputs = renderCard({ frontierWorkerType });
    fireEvent.click(screen.getByRole('button', { name: 'input.over20km' }));
    expect(setInputs).toHaveBeenCalled();
  });

  it('il contributo SSN dei vecchi frontalieri si propone solo entro 20 km', () => {
    renderCard({ frontierWorkerType: 'OLD', distanceZone: 'OVER_20KM' });
    expect(screen.queryByText('input.experimentalFeatures')).toBeNull();
    renderCard({ frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM' });
    expect(screen.queryByText('input.experimentalFeatures')).not.toBeNull();
  });
});

describe('InputCard: «Resetta Tutto»', () => {
  it('cancella i dati ricordati anche quando il salvataggio è spento', () => {
    writeSavedInputs({ ...DEFAULT_INPUTS, annualIncomeCHF: 70_000 });
    renderCard({ annualIncomeCHF: 91_000 });
    fireEvent.click(screen.getByRole('button', { name: 'input.resetAll' }));
    expect(readSavedInputs()).toEqual({});
  });
});
