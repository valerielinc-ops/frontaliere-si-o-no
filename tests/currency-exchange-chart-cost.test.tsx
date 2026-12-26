/** Il grafico del cambio non deve misurare un'etichetta per punto: ogni misura ricalcola il layout di tutta la pagina. */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import CurrencyExchange from '@/components/comparators/CurrencyExchange';

// Il costo si misura su recharts vero, non sul sostituto del setup comune.
vi.unmock('recharts');
vi.mock('@/services/exchangeRateService', () => ({
  fetchExchangeHistory: vi.fn(async () => Array.from({ length: 180 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    rate: 1.05 + (i % 9) / 1000,
  }))),
}));

afterEach(cleanup);

describe('costo del grafico della serie storica', () => {
  it('con 180 punti scrive poche date, senza linee verticali e con poche misure', async () => {
    let measured = 0;
    // jsdom non fa layout: diamo al contenitore le misure che servono a recharts per disegnare.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const label = this.id === 'recharts_measurement_span';
      if (label) measured += 1;
      const [width, height] = label ? [30, 12] : [600, 280];
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
    });
    const view = render(<CurrencyExchange />);
    await waitFor(() => expect(view.container.querySelector('.recharts-area-curve')).toBeTruthy(), { timeout: 20_000 });
    const dates = view.container.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick').length;
    expect(dates).toBeGreaterThan(0);
    expect(dates).toBeLessThanOrEqual(6);
    expect(view.container.querySelector('.recharts-cartesian-grid-vertical')).toBeNull();
    expect(measured).toBeGreaterThan(0);
    expect(measured).toBeLessThan(40);
  }, 30_000);
});
