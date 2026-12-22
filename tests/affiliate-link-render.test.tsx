import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Analytics } from '@/services/analytics';
import AffiliateLink from '@/components/shared/AffiliateLink';
import PartnerRecommendations from '@/components/shared/PartnerRecommendations';
import CurrencyExchange from '@/components/comparators/CurrencyExchange';
import BankComparison from '@/components/comparators/BankComparison';
import MobileOperators from '@/components/comparators/MobileOperators';

vi.mock('@/data/exchange-rate-snapshot.json', () => ({ currentRate: 1.078, rateDate: '2026-12-21', source: 'firestore', default: { currentRate: 1.078, rateDate: '2026-12-21', source: 'firestore' } }));
vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, locale: 'it' }), getLocale: () => 'it' }));
vi.mock('@/services/exchangeRateService', () => ({ useExchangeRate: () => ({ rate: 1.05, loading: false, lastUpdate: null, refresh: vi.fn() }), fetchExchangeHistory: async () => [] }));
vi.mock('@/components/shared/DataFreshness', () => ({ default: () => null }));
vi.mock('@/components/shared/RelatedTools', () => ({ default: () => null }));
vi.mock('@/components/shared/LeadMagnetCTA', () => ({ default: () => null }));
vi.mock('@/components/shared/AdSenseBanner', () => ({ default: () => null }));
vi.mock('recharts', () => ({ ResponsiveContainer: () => null }));

const observed: { callback: IntersectionObserverCallback; element?: Element }[] = [];
beforeEach(() => {
 vi.clearAllMocks(); observed.length = 0;
 vi.stubGlobal('IntersectionObserver', class {
  entry: typeof observed[number];
  constructor(callback: IntersectionObserverCallback) { this.entry = { callback }; observed.push(this.entry); }
  observe(element: Element) { this.entry.element = element; }
  unobserve() {} disconnect() {}
 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const attribution = { surface: 'web', position: 'exchange-result', campaign: 'g4-contextual', variant: 'control' };

function showLink(link: Element) {
 const observer = observed.find(entry => entry.element === link)!;
 act(() => observer.callback([{ target: link, isIntersecting: true, intersectionRatio: 0.5 } as IntersectionObserverEntry], {} as IntersectionObserver));
}

describe('referral CTA rendered contract', () => {
 it('records visible impressions once and keeps the network id on keyboard and middle clicks', async () => {
  const user = userEvent.setup();
  render(<AffiliateLink partnerId="wise" context="exchange" attribution={attribution} target="_blank">Check offer</AffiliateLink>);
  const link = screen.getByRole('link');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer sponsored');
  expect(Analytics.trackAffiliateImpression).not.toHaveBeenCalled();
  showLink(link); showLink(link);
  const id = new URL(link.getAttribute('href')!).searchParams.get('pos');
  expect(Analytics.trackAffiliateImpression).toHaveBeenCalledExactlyOnceWith('wise', 'exchange', { ...attribution, attributionId: id, commercialActive: false });
  await user.tab(); await user.keyboard('{Enter}');
  await user.pointer({ target: link, keys: '[MouseMiddle]' });
  expect(Analytics.trackAffiliateClick).toHaveBeenCalledTimes(2);
  expect(Analytics.trackAffiliateClick).toHaveBeenLastCalledWith('wise', 'exchange', { ...attribution, attributionId: id, commercialActive: false });
 });

 it('keeps institutional and disabled links outside the referral funnel', async () => {
  const user = userEvent.setup();
  render(<><AffiliateLink partnerId="priminfo" attribution={attribution}>Official comparator</AffiliateLink><AffiliateLink partnerId="comparis" attribution={attribution} href="https://example.test/">Disabled</AffiliateLink></>);
  for (const link of screen.getAllByRole('link')) {
   expect(link.getAttribute('rel')).toBe('noopener noreferrer');
   await user.click(link);
  }
  expect(Analytics.trackAffiliateClick).not.toHaveBeenCalled();
  expect(observed).toHaveLength(0);
 });

 it('preserves the twelve exchange providers and neutral sponsored links after amount changes', async () => {
  const user = userEvent.setup();
  const view = render(<CurrencyExchange />);
  const providerNames = () => screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent);
  const names = providerNames();
  expect(names).toHaveLength(12);
  expect(names).toContain('Cambiavalute.ch');

  const assertLinks = () => {
   const links = Array.from(view.container.querySelectorAll('a[href*="/go/"]'));
   expect(links.length).toBeGreaterThan(5);
   for (const link of links) {
    expect(link.getAttribute('rel')?.split(' ')).toEqual(expect.arrayContaining(['sponsored', 'noopener', 'noreferrer']));
    expect(link.getAttribute('data-affiliate-id')).toBe(new URL(link.getAttribute('href')!).searchParams.get('pos'));
   }
  };
  assertLinks();
  fireEvent.change(screen.getByLabelText('currency.amount_to_convert'), { target: { value: '5000' } });
  assertLinks();
  expect(providerNames()).toEqual(names);

  const wise = screen.getByRole('link', { name: 'Wise (TransferWise) — currency.visit_provider' });
  expect(wise.getAttribute('href')).toMatch(/\/go\/wise\//);
  expect(screen.getByRole('link', { name: 'Come si finanzia il sito' }).getAttribute('href')).toBe('/chi-siamo/#finanziamento');
  expect(wise.closest('article')?.textContent).toContain('affiliate.referralDisclosure');
  await user.click(wise);
  expect(Analytics.trackExternalLink).toHaveBeenCalledWith(wise.getAttribute('href'), 'Wise (TransferWise)');
  expect(Analytics.trackAffiliateClick).toHaveBeenCalledWith('wise', 'exchange', expect.objectContaining({ surface: 'web' }));
  expect(view.container.textContent).not.toMatch(/currency.best_offer|affiliate\.wise\.(?:tagline|description)/);
 });

 it('keeps the default offer details for callers that do not opt out', () => {
  const view = render(<PartnerRecommendations context="exchange" />);
  expect(view.container.textContent).toContain('affiliate.wise.tagline');
  expect(view.container.textContent).toContain('affiliate.wise.description');
 });

 it('distinguishes reference, blank fee, explicit zero and invalid fee', () => {
  render(<CurrencyExchange />);
  const amount = screen.getByLabelText('currency.amount_to_convert');
  const fee = screen.getByLabelText('currency.optional_fee');
  const currency = screen.getByLabelText('currency.fee_currency');
  const money = (value: number) => new Intl.NumberFormat('it', { style: 'currency', currency: 'EUR' }).format(value);
  const estimate = () => screen.queryByText('currency.estimated_amount')?.nextElementSibling;
  expect(screen.getByText('currency.reference_amount').nextElementSibling?.textContent).toBe(money(1078));
  expect(estimate()).toBeUndefined();
  fireEvent.change(fee, { target: { value: '5' } });
  expect(estimate()?.textContent).toBe(money(1072.61));
  fireEvent.change(currency, { target: { value: 'EUR' } });
  fireEvent.change(fee, { target: { value: '5.39' } });
  expect(estimate()?.textContent).toBe(money(1072.61));
  fireEvent.change(fee, { target: { value: '0' } });
  expect(estimate()?.textContent).toBe(money(1078));
  for (const value of ['1080', '-1']) {
   fireEvent.change(fee, { target: { value } });
   expect(estimate()).toBeUndefined();
   expect(screen.getByText('currency.invalid_fee')).toBeTruthy();
  }
  fireEvent.change(amount, { target: { value: '-1' } });
  expect(screen.queryByText('currency.reference_amount')).toBeNull();
  expect(screen.getByText('currency.invalid_amount')).toBeTruthy();
 });

 it('keeps sponsored bank CTAs separate from the neutral ordering and tariffs', async () => {
  const user = userEvent.setup();
  render(<BankComparison />);
  const headings = screen.getAllByRole('heading', { level: 2 });
  expect(headings[0].textContent).toBe('Neon');
  const link = screen.getByRole('link', { name: /check.*Wise/ });
  expect(link.getAttribute('rel')).toBe('noopener noreferrer sponsored');
  expect(link.getAttribute('href')).toMatch(/\/go\/wise\//);
  expect(screen.getByRole('heading', { name: 'Wise' }).closest('a')).toBeNull();
  await user.click(link);
  expect(Analytics.trackBankComparison).toHaveBeenCalledWith('link_click', 'Wise', 'IT');
  expect(Analytics.trackAffiliateClick).toHaveBeenCalledWith('wise', 'banks', expect.objectContaining({ surface: 'web' }));
 });

 it('keeps the Fastweb comparison editorial without activating a referral', async () => {
  const user = userEvent.setup();
  render(<MobileOperators />);
  const link = screen.getByRole('heading', { name: 'Fastweb Mobile' }).closest('a')!;
  expect(link.href).toBe('https://www.fastweb.it/adsl-fibra-ottica/fastweb-mobile-start/');
  expect(link.rel).not.toContain('sponsored');
  expect(link.textContent).toContain('affiliate.conditions.mobile');
  expect(link.textContent).toContain('10.00');
  await user.click(link);
  expect(Analytics.trackAffiliateClick).not.toHaveBeenCalled();
  expect(Analytics.trackMobileOperator).toHaveBeenCalledWith('link_click', 'Fastweb Mobile', 'IT');
 });
});
