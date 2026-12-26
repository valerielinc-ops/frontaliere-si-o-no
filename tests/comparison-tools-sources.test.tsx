/**
 * Premio cassa malati, tabella permessi, contributo SSN e verso del cambio: si controlla
 * quello che si vede, montando i componenti con i testi veri nelle quattro lingue.
 */
import React, { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import CostOfLiving from '@/components/comparators/CostOfLiving';
import LamalSsnBreakeven from '@/components/comparators/LamalSsnBreakeven';
import PermitCompare from '@/components/guide/PermitCompare';
import WorkPermitsGuide from '@/components/guide/WorkPermitsGuide';
import { DEFAULT_EXCHANGE_RATE } from '@/constants';
import { loadAllTranslations, setLocale, type Locale } from '@/services/i18n';
import { TICINO_ADULT_AVERAGE_PREMIUM_CHF, ticinoAdultAveragePremium } from '@/services/ticinoAveragePremium';
import itComparatori from '@/services/locales/it-comparatori';
import enComparatori from '@/services/locales/en-comparatori';
import deComparatori from '@/services/locales/de-comparatori';
import frComparatori from '@/services/locales/fr-comparatori';
import itVita from '@/services/locales/it-vita';
import enVita from '@/services/locales/en-vita';
import deVita from '@/services/locales/de-vita';
import frVita from '@/services/locales/fr-vita';
import itFisco from '@/services/locales/it-fisco';
import enFisco from '@/services/locales/en-fisco';
import deFisco from '@/services/locales/de-fisco';
import frFisco from '@/services/locales/fr-fisco';

// Cambio 1:1: gli importi in euro si leggono direttamente in franchi.
vi.mock('@/services/exchangeRateService', () => ({ useExchangeRate: () => ({ rate: 1, loading: false }) }));

const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];
const premium = ticinoAdultAveragePremium();

const loadTexts = async (locale: Locale): Promise<void> => {
  setLocale(locale);
  await loadAllTranslations(locale);
};

const optionValues = (select: HTMLElement): string[] =>
  within(select).getAllByRole('option').map((option) => (option as HTMLOptionElement).value);

/** La cella di una tabella, trovata per intestazione di riga e di colonna. */
const cell = (rowLabel: string, columnLabel: string): string => {
  for (const table of screen.getAllByRole('table')) {
    const [head, ...rows] = within(table).getAllByRole('row');
    const column = [...head.children].findIndex((th) => th.textContent?.trim().includes(columnLabel));
    const row = rows.find((tr) => tr.children[0]?.textContent?.trim() === rowLabel);
    if (column >= 0 && row) return row.children[column].textContent!.trim();
  }
  throw new Error(`cella non trovata: ${rowLabel} / ${columnLabel}`);
};

beforeEach(() => loadTexts('it'));
afterEach(async () => {
  cleanup();
  await loadTexts('it');
});

describe('premio medio ticinese: una sola fonte', () => {
  it('passa al premio 2027 il 1° gennaio', () => {
    expect(ticinoAdultAveragePremium(new Date(2026, 11, 31))).toEqual({ year: 2026, chf: 582.3 });
    expect(ticinoAdultAveragePremium(new Date(2027, 0, 1))).toEqual({ year: 2027, chf: 603.6 });
    expect(TICINO_ADULT_AVERAGE_PREMIUM_CHF).toEqual({ 2026: 582.3, 2027: 603.6 });
  });

  it('il costo della vita mostra lo stesso premio in ogni città ticinese, con anno e fonte', () => {
    const { container } = render(<Suspense fallback={null}><CostOfLiving /></Suspense>);
    const citySelect = container.querySelector<HTMLSelectElement>('#col-ch-city')!;
    const cities = optionValues(citySelect);
    expect(cities.length).toBeGreaterThan(1);
    for (const city of cities) {
      fireEvent.change(citySelect, { target: { value: city } });
      expect(container.textContent, city).toContain(`${premium.chf.toFixed(0)} CHF≈ € ${premium.chf.toFixed(0)}`);
    }
    expect(screen.getByRole('link', { name: new RegExp(`${premium.year}.*CHF ${premium.chf.toFixed(2)}`) }))
      .toBeTruthy();
  });

  it('il confronto permessi usa lo stesso premio per ogni città del permesso B', () => {
    const { container } = render(<Suspense fallback={null}><PermitCompare /></Suspense>);
    const citySelect = container.querySelector<HTMLSelectElement>('#pc-swiss')!;
    const cities = optionValues(citySelect);
    expect(cities.length).toBeGreaterThan(1);
    const yearly = `€ ${Math.round(premium.chf * 12).toLocaleString()}`;
    for (const city of cities) {
      fireEvent.change(citySelect, { target: { value: city } });
      expect(cell('Assicurazione Sanitaria', 'Permesso B'), city).toBe(yearly);
    }
    expect(screen.getByRole('link', { name: new RegExp(`${premium.year}.*CHF ${premium.chf.toFixed(2)}`) }))
      .toBeTruthy();
  });
});

const PERMIT_TABLE = {
  it: { g: 'Permesso G', l: 'Permesso L', job: ['Cambio lavoro', 'Libero'], self: ['Lavoro autonomo', 'Sì'], pillar: ['3° pilastro', 'Sì, deduzione non automatica', 'Sì'] },
  en: { g: 'Permit G', l: 'Permit L', job: ['Job change', 'Free'], self: ['Self-employment', 'Yes'], pillar: ['3rd pillar', 'Yes, deduction not automatic', 'Yes'] },
  de: { g: 'Ausweis G', l: 'Ausweis L', job: ['Stellenwechsel', 'Frei'], self: ['Selbstständigkeit', 'Ja'], pillar: ['3. Säule', 'Ja, Abzug nicht automatisch', 'Ja'] },
  fr: { g: 'Permis G', l: 'Permis L', job: ['Changement d\'emploi', 'Libre'], self: ['Travail indépendant', 'Oui'], pillar: ['3ème pilier', 'Oui, déduction non automatique', 'Oui'] },
} as const;

describe('tabella permessi', () => {
  it.each(LOCALES)('%s: con il G mobilità professionale e versamento al 3a', async (locale) => {
    await loadTexts(locale);
    render(<WorkPermitsGuide />);
    const { g, l, job, self, pillar } = PERMIT_TABLE[locale];
    expect(cell(job[0], g)).toBe(job[1]);
    expect(cell(self[0], g)).toBe(self[1]);
    expect(cell(pillar[0], g)).toBe(pillar[1]);
    expect(cell(pillar[0], l)).toBe(pillar[2]);
  });
});

const SSN_TEXT = {
  it: ['riguarda solo i vecchi frontalieri', 'Contributo SSN (vecchi frontalieri)'],
  en: ['applies only to old cross-border workers', 'SSN contribution (old cross-border workers)'],
  de: ['betrifft nur alte Grenzgänger', 'SSN-Beitrag (alte Grenzgänger)'],
  fr: ['ne concerne que les anciens frontaliers', 'Contribution SSN (anciens frontaliers)'],
} as const;

describe('contributo SSN', () => {
  it.each(LOCALES)('%s: dice chi paga e scrive il cambio nel verso giusto', async (locale) => {
    await loadTexts(locale);
    const { container } = render(
      <LamalSsnBreakeven
        defaultAge={35}
        franchisesAdult={[300]}
        franchisesChild={[0]}
        computeCheapestPremium={() => ({ premium: 300, insurerName: 'Cassa di prova' })}
      />,
    );
    const [whoPays, costLabel] = SSN_TEXT[locale];
    expect(container.textContent).toContain(whoPays);
    expect(screen.getByText(costLabel)).toBeTruthy();
    expect(container.textContent).toContain(`1 CHF = ${DEFAULT_EXCHANGE_RATE} EUR`);
    expect(container.textContent).not.toContain('EUR/CHF');
  });
});

describe('verso del cambio nei testi', () => {
  it.each([
    ['it', itComparatori, itVita, itFisco, 'Tasso di cambio CHF → EUR'],
    ['en', enComparatori, enVita, enFisco, 'CHF to EUR exchange rate'],
    ['de', deComparatori, deVita, deFisco, 'Wechselkurs CHF → EUR'],
    ['fr', frComparatori, frVita, frFisco, 'Taux de change CHF → EUR'],
  ] as const)('%s: nessuna etichetta «EUR/CHF» su un valore 1 CHF = x EUR', (_locale, comparatori, vita, fisco, expected) => {
    const inverted = Object.values(comparatori as Record<string, string>).filter((text) => text.includes('{rate} EUR/CHF'));
    expect(inverted).toEqual([]);
    for (const [messages, key] of [[vita, 'profile.widget.fxRate'], [fisco, 'taxCredit.exchangeRate']] as const) {
      expect((messages as Record<string, string>)[key], key).toBe(expected);
    }
    // Vale anche per ogni altra etichetta di cambio degli stessi moduli.
    for (const [key, text] of [...Object.entries(vita), ...Object.entries(fisco)]) {
      if (/(fxRate|exchangeRate)$/.test(key)) expect(text, key).not.toContain('EUR/CHF');
    }
  });
});
