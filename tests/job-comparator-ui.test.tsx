import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import JobComparator from '../components/comparators/JobComparator';
import type { UserProfileData } from '../components/pages/UserProfile';
import itCore from '../services/locales/it-core';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    locale: 'it',
    t: (key: string, params: Record<string, string> = {}) =>
      Object.entries(params).reduce((copy, [name, value]) => copy.replace(`{${name}}`, value), itCore[key] ?? key),
  }),
}));
vi.mock('@/components/pages/UserProfile', () => ({ profileToSimInputs: () => ({}) }));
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

  it('chiede il lordo dell’offerta quando il profilo è disponibile ma il link non lo contiene', () => {
    render(<JobComparator userProfile={profile} />);
    expect(salary('L’offerta').value).toBe('');
    expect(status()).toBe('Scrivi il lordo dell’offerta per vedere la differenza.');
  });
});
