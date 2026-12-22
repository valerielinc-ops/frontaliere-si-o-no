import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BankComparison from '../components/comparators/BankComparison';
import { renderBankComparisonEditorial } from '../build-plugins/editorialContent';
import { getBankComparisonContent, type BankComparisonLocale } from '../services/bankComparisonData';
import de from '../services/locales/de-comparatori';
import en from '../services/locales/en-comparatori';
import fr from '../services/locales/fr-comparatori';
import itCopy from '../services/locales/it-comparatori';

const testingLocale = vi.hoisted(() => ({ value: 'it' as BankComparisonLocale }));
const dictionary = { it: itCopy, en, de, fr };

vi.mock('@/services/i18n', () => ({
  getLocale: () => testingLocale.value,
  useTranslation: () => ({
    locale: testingLocale.value,
    t: (key: string) => dictionary[testingLocale.value][key] ?? key,
  }),
}));
vi.mock('@/components/shared/RelatedTools', () => ({ default: () => null }));
vi.mock('@/components/shared/LeadMagnetCTA', () => ({ default: () => null }));
vi.mock('@/components/shared/PartnerRecommendations', () => ({ default: () => null }));

afterEach(cleanup);

const article = (name: string) => {
  const card = screen.getByRole('heading', { name, exact: true }).closest('article');
  if (!card) throw new Error(`Scheda assente per ${name}`);
  return within(card);
};

describe('comparatore banche interattivo', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('mostra le stesse voci datate della tabella statica in %s', language => {
    testingLocale.value = language;
    const { container } = render(<BankComparison />);
    const localized = getBankComparisonContent(language);
    const ssr = renderBankComparisonEditorial('/compara-servizi/confronta-banche/', language)!.join('');
    expect(container.textContent).not.toMatch(/\bbanks\.[a-z]/);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(localized.copy.title);
    for (const plan of localized.plans) {
      const card = article(plan.name);
      expect(card.getByRole('img', { name: plan.name })).toBeTruthy();
      expect(card.getByRole('link').getAttribute('href')).toBe(plan.source.url);
      for (const label of new Set(plan.fees)) {
        expect(card.getAllByText(label, { exact: true }).length).toBeGreaterThan(0);
        expect(ssr).toContain(label);
      }
      expect(card.getByText(localized.formatDate(plan.source.date)).getAttribute('datetime')).toBe(plan.source.date);
    }
    expect(article('PostFinance Smart').getByText(/CHF 30/)).toBeTruthy();
    expect(article('PostFinance SmartPlus').getByText(/CHF 35/)).toBeTruthy();
    expect(article('UBS').getByText(localized.ubsTerms).textContent).toContain('CHF 500');
    expect(article('UBS').queryByText(/CHF 0/)).toBeNull();
    expect(article('Intesa Sanpaolo XME Conto Silver').getByText(localized.intesaTerms)).toBeTruthy();
    expect(article('UniCredit Genius').getByText(localized.geniusTerms).textContent).toContain('EUR 750');
    expect(screen.queryByRole('heading', { name: 'Credit Suisse' })).toBeNull();
    expect(screen.getByRole('img', { name: 'Credit Suisse' })).toBeTruthy();
  });

  it('combina il paese con lo stato e preserva le CTA dei partner', async () => {
    testingLocale.value = 'it';
    const user = userEvent.setup();
    render(<BankComparison />);
    const availability = screen.getByRole('combobox', { name: 'Disponibilità per residenti in Italia' });
    const names = () => screen.queryAllByRole('heading', { level: 2 }).map(element => element.textContent);
    expect(article('Fineco').getByRole('link').getAttribute('rel')).toContain('sponsored');
    expect(article('Wise').getByRole('link').getAttribute('rel')).toContain('sponsored');
    await user.click(screen.getByRole('button', { name: 'CH' }));
    await user.selectOptions(availability, 'documented');
    expect(names()).toEqual(['PostFinance Smart', 'PostFinance SmartPlus']);
    await user.selectOptions(availability, 'verify');
    expect(names()).toEqual(['Neon', 'Raiffeisen', 'UBS']);
    await user.selectOptions(availability, 'paused');
    expect(names()).toEqual(['Yuh']);
    expect(article('Yuh').getByRole('link').getAttribute('href')).toBe('https://www.yuh.com/it/help/faq/');
    await user.click(screen.getByRole('button', { name: 'IT' }));
    expect(screen.getByRole('status').textContent).toContain('Nessun conto corrisponde');
    await user.selectOptions(availability, 'documented');
    expect(names()).toEqual(['Intesa Sanpaolo XME Conto Silver', 'UniCredit Genius']);
  });
});
