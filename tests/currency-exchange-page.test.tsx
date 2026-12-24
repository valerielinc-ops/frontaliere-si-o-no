/** Pagina del cambio CHF/EUR: fonte leggibile e solo operatori che esistono ancora. */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import CurrencyExchange from '@/components/comparators/CurrencyExchange';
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
const state = vi.hoisted(() => ({ locale: 'it' }));

vi.mock('@/data/exchange-rate-snapshot.json', () => {
  const snapshot = { currentRate: 1.0777, rateDate: '2026-10-30', source: 'firestore' };
  return { ...snapshot, default: snapshot };
});
vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  useTranslation: () => ({
    locale: state.locale,
    t: (key: string, params: Record<string, string> = {}) =>
      (TEXTS[state.locale][key] ?? key).replace(/\{(\w+)\}/g, (all, name) => String(params[name] ?? all)),
  }),
}));

afterEach(cleanup);

describe.each(['it', 'en', 'de', 'fr'])('pagina del cambio (%s)', (locale) => {
  it('dice chi pubblica il tasso e non nomina il nostro archivio', () => {
    state.locale = locale;
    const text = render(<CurrencyExchange />).container.textContent!;
    expect(text).not.toMatch(/Firestore|currency\.source_/);
    expect(text.match(/TwelveData/g)).toHaveLength(2);
    expect(TEXTS[locale]['currency.source_ecb']).toMatch(/BCE|ECB|EZB/);
    expect(TEXTS[locale]['fuelPrices.sourceFirestore']).not.toMatch(/firestore/i);
  });

  it('non elenca Credit Suisse, assorbita da UBS nel 2024', () => {
    state.locale = locale;
    const names = Array.from(render(<CurrencyExchange />).container.querySelectorAll('article h3'), (node) => node.textContent);
    expect(names).toContain('UBS');
    expect(names.join(' ')).not.toMatch(/Credit Suisse/);
  });
});
