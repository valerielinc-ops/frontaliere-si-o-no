/**
 * Tre difetti visti dai visitatori: interruttore senza testo su telefono, due affitti sommati
 * nel costo della vita, prezzo dell'eBike contato ogni mese.
 */
import React, { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Calendar } from 'lucide-react';
import { SegmentControl } from '@/components/shared/SegmentControl';
import CostOfLiving from '@/components/comparators/CostOfLiving';
import TransportCalculator from '@/components/vita/TransportCalculator';
import itComparatori from '@/services/locales/it-comparatori';
import enComparatori from '@/services/locales/en-comparatori';
import deComparatori from '@/services/locales/de-comparatori';
import frComparatori from '@/services/locales/fr-comparatori';

vi.mock('@/services/transportCarFuel', () => ({
  default: {
    pricePerLitreEUR: 1.945, priceDate: '2026-01-15', chfPerEur: 0.925, monthlyEUR: 151.71, monthlyCHF: 140.33,
    swiss: { pricePerLitreCHF: 1.7328, priceDate: '2026-01-16' },
  },
}));
// Cambio 1:1: i totali in euro si leggono direttamente in franchi.
vi.mock('@/services/exchangeRateService', () => ({ useExchangeRate: () => ({ rate: 1, loading: false }) }));
vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  useTranslation: () => ({ locale: 'it', t: (key: string) => key }),
}));

afterEach(cleanup);

describe('SegmentControl', () => {
  const noop = () => {};

  it('senza icona l’etichetta si vede anche su telefono', () => {
    render(<SegmentControl options={[{ key: 'a', label: 'Entro 20 km' }, { key: 'b', label: 'Oltre 20 km' }]} value="a" onChange={noop} size="sm" />);
    for (const label of ['Entro 20 km', 'Oltre 20 km']) {
      expect(screen.getByText(label).className).not.toMatch(/\bhidden\b/);
    }
  });

  it('con icona l’etichetta resta nascosta sotto sm', () => {
    render(<SegmentControl options={[{ key: 'a', label: 'Scadenze', icon: Calendar }]} value="a" onChange={noop} />);
    expect(screen.getByText('Scadenze').className).toBe('hidden sm:inline');
  });
});

describe('costo della vita', () => {
  const total = (testId: string) => Number(screen.getByTestId(testId).textContent!.match(/€ (\d+)/)![1]);
  // Senza affitto e senza cassa malati. Il premio si legge dalla sua riga, così
  // questo test dice solo quale affitto entra nel totale.
  // Lugano: 180 + 55 + 650 + 30 + 100; Como: 160 + 30 + 380 + 18 + 39 (cassa malati 0).
  const LUGANO_BASE = 1015;
  const COMO_BASE = 627;

  it('nel totale entra un solo affitto, quello scelto', () => {
    render(<Suspense fallback={null}><CostOfLiving /></Suspense>);
    expect(total('col-total-ch')).toBe(LUGANO_BASE + total('col-row-health') + 1450);
    expect(total('col-total-it')).toBe(COMO_BASE + 750);
    expect(screen.getByTestId('col-row-rent1bed').textContent).toContain('costOfLiving.inTotal');
    expect(screen.getByTestId('col-row-rent3bed').textContent).toContain('costOfLiving.notInTotal');

    fireEvent.click(screen.getByRole('button', { name: 'costOfLiving.housing3bed' }));
    expect(total('col-total-ch')).toBe(LUGANO_BASE + total('col-row-health') + 2400);
    expect(total('col-total-it')).toBe(COMO_BASE + 1200);
    expect(screen.getByTestId('col-row-rent1bed').textContent).toContain('costOfLiving.notInTotal');
    expect(screen.getByTestId('col-row-rent3bed').textContent).toContain('costOfLiving.inTotal');
  });
});

describe('costi di trasporto', () => {
  it('ripartisce l’eBike su 60 mesi e parte dai prezzi del giorno', () => {
    const { container } = render(<Suspense fallback={null}><TransportCalculator /></Suspense>);
    // 50 di gestione + 2500 / 60 di acquisto.
    expect(container.textContent).toContain('€ 91.67');
    expect(container.textContent).not.toContain('2550');
    expect(container.querySelector<HTMLInputElement>('#tc-fuel-it')!.value).toBe('1.945');
    expect(container.querySelector<HTMLInputElement>('#tc-fuel-ch')!.value).toBe('1.733');
    expect(screen.getByTestId('tc-price-source').textContent).toContain('transport.priceSourceCH');
  });

  it('somma in euro le spese in franchi del rifornimento in Svizzera', () => {
    const { container } = render(<Suspense fallback={null}><TransportCalculator /></Suspense>);
    // 1.200 km, 6,5 l/100 km = 78 litri a 1,733 CHF, cambio 1 CHF = 1 / 0,925 EUR.
    expect(container.textContent).toContain(`€ ${((78 * 1.733) / 0.925).toFixed(2)}`);
  });
});

describe('testi nuovi', () => {
  const KEYS = [
    'costOfLiving.housing', 'costOfLiving.housing1bed', 'costOfLiving.housing3bed', 'costOfLiving.inTotal', 'costOfLiving.notInTotal',
    'transport.priceSourceIT', 'transport.priceSourceCH', 'transport.priceFallbackIT', 'transport.priceFallbackCH', 'transport.exchangeUsed', 'transport.exchangeFallback',
  ];
  it.each([['it', itComparatori], ['en', enComparatori], ['de', deComparatori], ['fr', frComparatori]] as const)('%s li ha tutti', (_locale, messages) => {
    for (const key of KEYS) expect((messages as Record<string, string>)[key], key).toBeTruthy();
  });
});
