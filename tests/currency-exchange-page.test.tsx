/** Pagina del cambio CHF/EUR: fonte vera per ogni provenienza del tasso, e solo operatori che esistono ancora. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import CurrencyExchange from '@/components/comparators/CurrencyExchange';
import { resolveSnapshotRate } from '../scripts/lib/exchange-rate-provider.mjs';
import itCore from '@/services/locales/it-core';
import enCore from '@/services/locales/en-core';
import deCore from '@/services/locales/de-core';
import frCore from '@/services/locales/fr-core';
import itCompare from '@/services/locales/it-comparatori';
import enCompare from '@/services/locales/en-comparatori';
import deCompare from '@/services/locales/de-comparatori';
import frCompare from '@/services/locales/fr-comparatori';

const TEXTS = {
  it: { ...itCore, ...itCompare }, en: { ...enCore, ...enCompare },
  de: { ...deCore, ...deCompare }, fr: { ...frCore, ...frCompare },
} as unknown as Record<string, Record<string, string>>;
const state = vi.hoisted(() => ({
  locale: 'it',
  source: 'twelvedata',
  history: [] as Array<{ date: string; rate: number }>,
}));

vi.mock('@/data/exchange-rate-snapshot.json', () => {
  const snapshot = { currentRate: 1.0777, rateDate: '2026-10-30', get source() { return state.source; } };
  return {
    currentRate: snapshot.currentRate,
    rateDate: snapshot.rateDate,
    get source() { return state.source; },
    default: snapshot,
  };
});
vi.mock('@/services/exchangeRateService', () => ({ fetchExchangeHistory: vi.fn(async () => state.history) }));
vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  useTranslation: () => ({
    locale: state.locale,
    t: (key: string, params: Record<string, string> = {}) =>
      (TEXTS[state.locale][key] ?? key).replace(/\{(\w+)\}/g, (all, name) => String(params[name] ?? all)),
  }),
}));

beforeEach(() => {
  state.source = 'twelvedata';
  state.history = [{ date: '2026-10-29', rate: 1.076 }, { date: '2026-10-30', rate: 1.0777 }];
});
afterEach(cleanup);

const PROVIDERS = /TwelveData|Frankfurter|BCE|ECB|EZB|Firestore/;

describe.each(['it', 'en', 'de', 'fr'])('pagina del cambio (%s)', (locale) => {
  const open = (source: string) => {
    state.locale = locale;
    state.source = source;
    const view = render(<CurrencyExchange />);
    // Il tasso del momento è detto in due punti: sotto il campo e nel riquadro della data in fondo.
    const badge = view.container.querySelector(`time[datetime="2026-10-30"]`)!.closest('div')!.textContent!;
    return { ...view, badge, rate: within(view.container).getByTestId('exchange-rate-panel').textContent! };
  };

  it.each([
    ['twelvedata', 'TwelveData', /Frankfurter|BCE|ECB|EZB/],
    ['frankfurter', 'Frankfurter', /TwelveData|BCE|ECB|EZB/],
  ])('tasso del momento da %s: nomina quel fornitore e nessun altro', (source, named, others) => {
    const { rate, badge, container } = open(source);
    expect(rate).toContain('30/10/2026');
    for (const text of [rate, badge]) {
      expect(text).toContain(named);
      expect(text).not.toMatch(others);
    }
    expect(container.textContent).not.toMatch(/Firestore|currency\.(source|reference|history)_/);
  });

  it('tasso senza fornitore registrato: resta la data, senza etichetta di fonte', () => {
    const { rate, badge } = open('firestore');
    expect(rate).toContain(TEXTS[locale]['currency.reference_date'].replace('{date}', '30/10/2026'));
    expect(rate).not.toMatch(PROVIDERS);
    expect(badge).not.toMatch(PROVIDERS);
  });

  it.each(['twelvedata', 'frankfurter', 'firestore'])('serie storica: Frankfurter, qualunque sia il tasso del momento (%s)', async (source) => {
    const history = (await within(open(source).container).findByTestId('exchange-history-source')).textContent!;
    expect(history).toBe(TEXTS[locale]['currency.history_source']);
    expect(history).toContain('Frankfurter');
    expect(history).not.toContain('TwelveData');
  });

  it('senza punti della serie non attribuisce nessuna serie', async () => {
    state.history = [];
    const { container } = open('twelvedata');
    await waitFor(() => expect(container.textContent).toContain(TEXTS[locale]['currency.no_data_available']));
    expect(within(container).queryByTestId('exchange-history-source')).toBeNull();
  });

  it('non elenca Credit Suisse, acquisita da UBS il 12 giugno 2023', () => {
    const names = Array.from(open('twelvedata').container.querySelectorAll('article h3'), (node) => node.textContent);
    expect(names).toContain('UBS');
    expect(names.join(' ')).not.toMatch(/Credit Suisse/);
    expect(TEXTS[locale]['fuelPrices.sourceFirestore']).not.toMatch(/firestore/i);
  });
});

describe('grafico della serie storica', () => {
  it('lontano dallo schermo riserva il posto e non monta il grafico; fonte e min/max ci sono già', async () => {
    // La pagina ha altri osservatori (annuncio, pannelli in fondo): si fanno scattare tutti.
    const observers: IntersectionObserverCallback[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    });
    state.locale = 'it';
    const view = render(<CurrencyExchange />);
    await within(view.container).findByTestId('exchange-history-source');
    expect(view.container.textContent).toContain('Min: 1.0760');
    expect(view.container.textContent).toContain('Max: 1.0777');
    expect(within(view.container).queryByRole('img', { name: 'Grafico tasso di cambio CHF/EUR' })).toBeNull();
    expect(view.container.querySelector('div[aria-hidden="true"][style*="height: 280px"]')).toBeTruthy();

    act(() => {
      for (const reach of observers) reach([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(within(view.container).getByRole('img', { name: 'Grafico tasso di cambio CHF/EUR' })).toBeTruthy();
  });
});

describe('fornitore scritto nello snapshot del cambio', () => {
  const plausible = (rate: number) => Number.isFinite(rate) && rate >= 0.6 && rate <= 1.6;

  it.each([
    ['tasso scritto dall’app da TwelveData', { rate: 1.0822, source: 'twelvedata' }, { currentRate: 1.0822, source: 'twelvedata' }],
    ['documento non letto', null, { currentRate: 1.0806, source: 'frankfurter' }],
    ['tasso fuori banda', { rate: 0.1, source: 'twelvedata' }, { currentRate: 1.0806, source: 'frankfurter' }],
    ['tasso senza provenienza', { rate: 1.0822 }, { currentRate: 1.0822, source: 'firestore' }],
  ])('%s', (_case, config, expected) => {
    expect(resolveSnapshotRate(config, 1.0806, plausible)).toEqual(expected);
  });
});
