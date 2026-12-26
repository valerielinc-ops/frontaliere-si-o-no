import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import JobComparator from '../components/comparators/JobComparator';
import { profileToSimInputs, type UserProfileData } from '../components/pages/UserProfile';
import { DEFAULT_INPUTS } from '../constants';
import { compareJob } from '../services/offerComparison';
import { defaultTicinoCalculatorTaxYear } from '../services/ticinoTariffYear';
import itCore from '../services/locales/it-core';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    locale: 'it',
    t: (key: string, params: Record<string, string> = {}) =>
      Object.entries(params).reduce((copy, [name, value]) => copy.replace(`{${name}}`, value), itCore[key] ?? key),
  }),
}));
vi.mock('@/components/pages/UserProfile', () => ({ profileToSimInputs: vi.fn(() => ({})) }));
vi.mock('@/components/shared/StaticPageFrame', () => ({ ToolTitle: () => null }));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: () => () => null }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackJobComparison: vi.fn() } }));
vi.mock('@/services/exchangeRateService', () => ({ useExchangeRate: () => ({ rate: 1.1 }) }));

const profile: UserProfileData = {
  workPosition: '', age: '', gender: '', familySituation: '', frontaliereType: '',
  municipality: '', children: '', familyMembers: '', workplace: '', preferredDogana: '',
  preferredLanguage: 'it', grossSalary: '35000', permitExpiry: '',
};
const salary = (group: string) => within(screen.getAllByRole('group', { name: group })[0])
  .getByRole<HTMLInputElement>('spinbutton', { name: /lordo annuo/i });
const linkOffer = () => window.history.replaceState(null, '', '?salary=68000&canton=TI');
const status = () => screen.getByRole('status').textContent;

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('stipendi del comparatore offerte', () => {
  it('chiede lo stipendio attuale e mostra solo i valori dell’offerta precompilata', () => {
    linkOffer();
    render(<JobComparator />);
    expect(salary('Oggi').value).toBe('');
    expect(salary('L’offerta').value).toBe('68000');
    expect(status()).toBe('Scrivi quanto prendi oggi per vedere la differenza.');
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      const [today, offer] = within(row).getAllByRole('cell');
      expect(today.textContent).toBe('—');
      expect(offer.textContent).not.toBe('—');
    }
  });

  it('calcola il confronto dopo che la persona digita zero e torna all’invito quando lo cancella', async () => {
    linkOffer();
    const user = userEvent.setup();
    render(<JobComparator />);
    await user.clear(salary('Oggi'));
    await user.type(salary('Oggi'), '0');
    expect(salary('Oggi').value).toBe('0');
    expect(status()).toMatch(/Ti restano circa .* in più al mese/);
    await user.clear(salary('Oggi'));
    expect(status()).toBe('Scrivi quanto prendi oggi per vedere la differenza.');
  });

  it('precompila il lordo dal profilo arrivato dopo il primo render', () => {
    linkOffer();
    const { rerender } = render(<JobComparator />);
    expect(salary('Oggi').value).toBe('');
    rerender(<JobComparator userProfile={profile} />);
    expect(salary('Oggi').value).toBe('35000');
    expect(status()).toMatch(/Ti restano circa .* al mese/);
  });

  it('usa il coniuge occupato del profilo nel netto ticinese', () => {
    const tax = { ...DEFAULT_INPUTS, maritalStatus: 'MARRIED' as const, spouseWorks: true };
    vi.mocked(profileToSimInputs).mockReturnValue(tax);
    try {
      linkOffer();
      render(<JobComparator userProfile={profile} />);
      const result = compareJob({
        country: 'CH', canton: 'TI', company: '', salary: 68000, distanceKm: 0,
        travelMinutes: 0, remoteDays: 0, tollsEUR: 0, parking: 0, dailyMeal: 0, monthlyBenefits: 0,
      }, tax, 1.1, 6.5, null, defaultTicinoCalculatorTaxYear());
      const netRow = screen.getByRole('rowheader', { name: 'Netto tasse' }).closest('tr')!;
      const shown = within(netRow).getAllByRole('cell')[1].textContent;
      const euros = new Intl.NumberFormat('it', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
      expect((screen.getByRole('checkbox', { name: itCore['jobs.v2.spouse'] }) as HTMLInputElement).checked).toBe(true);
      expect(shown).toContain(euros.format(result.netEUR!));
    } finally {
      vi.mocked(profileToSimInputs).mockReturnValue({});
    }
  });

  it('ripristina il lordo esatto dopo ripetuti cambi di paese', async () => {
    const user = userEvent.setup();
    render(<JobComparator />);
    await user.type(salary('Oggi'), '35000.42');
    const country = screen.getByRole('combobox', { name: 'Paese posizione' });
    await user.selectOptions(country, 'CH');
    expect(salary('Oggi').value).toBe('31819');
    await user.selectOptions(country, 'IT');
    await user.selectOptions(country, 'CH');
    await user.selectOptions(country, 'IT');
    expect(salary('Oggi').value).toBe('35000.42');
  });

  it('chiede il lordo dell’offerta quando il profilo è disponibile ma il link non lo contiene', () => {
    render(<JobComparator userProfile={profile} />);
    expect(salary('L’offerta').value).toBe('');
    expect(status()).toBe('Scrivi il lordo dell’offerta per vedere la differenza.');
  });
});
