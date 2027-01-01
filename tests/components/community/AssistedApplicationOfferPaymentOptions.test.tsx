// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';

const mocks = vi.hoisted(() => ({
  trackAssistedApplicationEvent: vi.fn(),
  locale: 'it',
}));

vi.mock('@/services/i18n', () => ({
  getLocale: () => mocks.locale,
  useLocale: () => [mocks.locale],
  // Keys, with the values: the wording belongs to the locale files.
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => (
      values ? `${key}|${Object.values(values).join('|')}` : key
    ),
  }),
}));

vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 399,
  getAssistedApplicationCountdownDisclosure: vi.fn().mockResolvedValue(''),
  trackAssistedApplicationEvent: mocks.trackAssistedApplicationEvent,
}));

import AssistedApplicationOffer from '@/components/community/AssistedApplicationOffer';

const noop = () => undefined;
const POSTING_TEXT = `Acme è una ditta di 40 persone.
- Gestione di ordini e fatture
- Buona conoscenza del tedesco, inglese B2
- Almeno 3 anni di esperienza
`;

function renderOffer(overrides: Partial<ComponentProps<typeof AssistedApplicationOffer>> = {}) {
  const onSelect = vi.fn();
  const onPrepare = vi.fn();
  const props: ComponentProps<typeof AssistedApplicationOffer> = {
    jobId: 'job-42',
    companyId: 'company-acme',
    companyName: 'Acme',
    jobTitle: 'Responsabile operativo',
    variant: 'assisted_application',
    layoutVariant: 'variant_7',
    unifiedCheckout: true,
    paymentWidget: <div data-testid="widget-slot">modulo carta</div>,
    paymentOptions: { enabled: true, selected: 'now', onSelect, onPrepare },
    jobDetails: {
      location: 'Mendrisio',
      salary: 'CHF 68’000–76’000',
      contract: 'Tempo indeterminato',
      posted: 'jobBoard.today',
      description: POSTING_TEXT,
    },
    onChooseExternal: vi.fn(),
    onChoosePaid: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<AssistedApplicationOffer {...props} />);
  return { props, onSelect, onPrepare };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.locale = 'it';
});

describe('AssistedApplicationOffer, two ways to pay', () => {
  it('shows today\'s offer when the choice is off', () => {
    renderOffer({ paymentOptions: undefined });

    expect(screen.queryByTestId('assisted-application-payment-options')).toBeNull();
    expect(screen.queryByTestId('assisted-application-two-options')).toBeNull();
    expect(screen.getByTestId('assisted-application-price-presentation')).toHaveTextContent('3,99');
    expect(mocks.trackAssistedApplicationEvent).not.toHaveBeenCalledWith(
      'assisted_application_payment_options_shown',
      expect.anything(),
    );
  });

  it('also keeps today\'s offer with the flag object present but off, or without the unified checkout', () => {
    const { onSelect } = renderOffer({ paymentOptions: { enabled: false, selected: 'now', onSelect: vi.fn() } });
    expect(screen.queryByTestId('assisted-application-payment-options')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    cleanup();

    renderOffer({ unifiedCheckout: false });
    expect(screen.queryByTestId('assisted-application-payment-options')).toBeNull();
  });

  it('offers "Subito" preselected and "Solo a candidatura inviata" as a radio group', () => {
    renderOffer();

    const group = screen.getByRole('group', { name: 'jobBoard.assisted.payWhen' });
    const now = within(group).getByRole('radio', { name: /jobBoard\.assisted\.payNow\.title/ });
    const later = within(group).getByRole('radio', { name: /jobBoard\.assisted\.payLater\.title/ });
    expect(now).toBeChecked();
    expect(later).not.toBeChecked();
    expect(group).toHaveTextContent('3,99');
    expect(group).toHaveTextContent('7,99');
    expect(screen.getByTestId('assisted-application-today')).toHaveTextContent('jobBoard.assisted.bar.today');
    expect(screen.getByTestId('assisted-application-today')).toHaveTextContent('3,99');
    expect(screen.getByTestId('widget-slot')).toBeInTheDocument();
    expect(mocks.trackAssistedApplicationEvent).toHaveBeenCalledWith(
      'assisted_application_payment_options_shown',
      expect.objectContaining({ payment_option: 'now', jobId: 'job-42' }),
    );
  });

  it('chooses with the keyboard, once, and tells the analytics which option was picked', async () => {
    const user = userEvent.setup();
    const { onSelect } = renderOffer();

    await user.tab();
    const now = screen.getByRole('radio', { name: /payNow/ });
    now.focus();
    await user.keyboard('{ArrowDown}');

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('on_submission');
    expect(mocks.trackAssistedApplicationEvent).toHaveBeenCalledWith(
      'assisted_application_payment_option_selected',
      expect.objectContaining({ payment_option: 'on_submission', price_eur_cents: 799 }),
    );
  });

  it('does not select the option that is already selected', () => {
    const { onSelect } = renderOffer();

    fireEvent.click(screen.getByRole('radio', { name: /payNow/ }));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('prepares the card registration when the pointer or the focus reaches the second option', () => {
    const { onPrepare } = renderOffer();
    const later = screen.getByTestId('assisted-application-option-on_submission');

    fireEvent.pointerEnter(later);
    fireEvent.focus(screen.getByRole('radio', { name: /payLater/ }));

    expect(onPrepare).toHaveBeenCalledTimes(2);
  });

  it('says today\'s payment in the bar for each option', () => {
    renderOffer({ paymentOptions: { enabled: true, selected: 'on_submission', onSelect: noop } });

    const bar = screen.getByTestId('assisted-application-today');
    expect(bar).toHaveTextContent('0');
    expect(bar).toHaveTextContent('jobBoard.assisted.bar.later|7,99');
    expect(bar).not.toHaveTextContent('3,99');
    expect(screen.getByTestId('assisted-application-offer-external')).toBeInTheDocument();
  });

  it('disables the second option and explains why when two orders already wait to be sent', () => {
    const { onSelect } = renderOffer({ paymentOptions: { enabled: true, selected: 'now', onSelect: vi.fn(), laterBlocked: 'limit' } });

    const later = screen.getByRole('radio', { name: /payLater/ });
    expect(later).toBeDisabled();
    expect(screen.getByTestId('assisted-application-option-limit')).toHaveTextContent('jobBoard.assisted.payLater.limit');
    fireEvent.click(later);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each([
    ['control', null, null],
    ['discount_reference', '7,99', 'jobBoard.assisted.discount.reference'],
    ['discount_percent', '7,99', 'jobBoard.assisted.discount.percent'],
    ['discount_savings', '7,99', 'jobBoard.assisted.discount.savings'],
  ] as const)('the %s price arm changes only the "Subito" card', (priceVariant, strike, pill) => {
    renderOffer({ priceVariant, priceExperimentActive: true });

    const now = screen.getByTestId('assisted-application-option-now');
    const later = screen.getByTestId('assisted-application-option-on_submission');
    expect(now).toHaveTextContent('3,99');
    if (strike) expect(now.querySelector('del')).toHaveTextContent(strike);
    else expect(now.querySelector('del')).toBeNull();
    if (pill) expect(now).toHaveTextContent(pill);
    // The second option is the same in every arm.
    expect(later.querySelector('del')).toBeNull();
    expect(later).toHaveTextContent('7,99');
    expect(later).not.toHaveTextContent('jobBoard.assisted.discount');
  });

  it('opens with the focus on the title (no ring on the close button), and keeps the pay slot in the fixed bar', () => {
    renderOffer();

    const title = screen.getByRole('heading', { level: 2 });
    expect(title).toHaveAttribute('tabindex', '-1');
    expect(document.activeElement).toBe(title);
    const bar = screen.getByTestId('assisted-application-offer-actions');
    expect(bar.querySelector('[data-testid="assisted-application-pay-slot"]')).not.toBeNull();
    // Today row, then the pay button's place, then «apply alone».
    expect(bar.textContent).toContain('jobBoard.assisted.bar.today');
    expect(bar.querySelector('[data-testid="assisted-application-offer-external"]')).not.toBeNull();
  });

  it('sums up the ad in facts and never shows its text', () => {
    renderOffer({ jobTitle: 'Responsabile operativo 80-100%' });

    const facts = [...screen.getByTestId('assisted-application-job-facts').children]
      .map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]);
    expect(facts).toEqual([
      ['jobBoard.assisted.jobLocation', 'Mendrisio'],
      ['jobBoard.assisted.jobSalary', 'CHF 68’000–76’000'],
      ['jobBoard.assisted.jobContract', 'Tempo indeterminato · 80-100%'],
      ['jobBoard.assisted.jobLanguages', 'Tedesco, Inglese B2'],
      ['jobBoard.assisted.jobExperience', 'jobBoard.assisted.jobExperienceYears|3'],
      ['jobBoard.assisted.jobPosted', 'jobBoard.today'],
    ]);
    expect(screen.getByTestId('assisted-application-job-details')).not.toHaveTextContent('Gestione di ordini');
  });

  it('leaves out the facts the ad does not state', () => {
    renderOffer({ jobDetails: { location: 'Lugano', salary: null, contract: null, description: '' } });

    expect(screen.getByTestId('assisted-application-job-facts').children).toHaveLength(1);
    expect(screen.getByTestId('assisted-application-job-summary')).toHaveTextContent(/^Acme · Lugano$/);
    cleanup();

    renderOffer({ jobDetails: { location: null, salary: null, contract: null, description: '' } });
    expect(screen.queryByTestId('assisted-application-job-facts')).toBeNull();
  });

  it('says what is being bought, and keeps the rule on a refused charge out of the option', () => {
    renderOffer();

    const steps = screen.getByTestId('assisted-application-service-steps');
    expect([...steps.querySelectorAll('li')].map((step) => step.textContent)).toEqual([
      'jobBoard.assisted.service.prepare', 'jobBoard.assisted.service.approve', 'jobBoard.assisted.service.send',
    ]);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-describedby', steps.id);
    const rule = screen.getByTestId('assisted-application-charge-failed-rule');
    expect(rule.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByTestId('assisted-application-payment-options')).not.toContainElement(rule);
  });

  it('keeps the disclaimer in the left column, which stays put while the payment scrolls', () => {
    renderOffer();

    const aside = screen.getByTestId('assisted-application-offer-aside');
    expect(aside).toContainElement(screen.getByTestId('assisted-application-job-details'));
    expect(aside).toContainElement(screen.getByTestId('assisted-application-charge-failed-rule'));
    expect(aside).not.toContainElement(screen.getByTestId('assisted-application-offer-actions'));
    // On a phone the column dissolves into the single stack.
    expect(aside).toHaveClass('contents', 'md:sticky');
  });

  it('puts the benefits under the prices when the payment is only a button in the bar', () => {
    renderOffer();
    const benefits = () => screen.getByTestId('assisted-application-supporting-benefits');
    expect(screen.getByTestId('assisted-application-offer-aside')).toContainElement(benefits());
    cleanup();

    renderOffer({ paymentInBar: true });
    expect(screen.getByTestId('assisted-application-offer-aside')).not.toContainElement(benefits());
    expect(screen.getByTestId('assisted-application-payment-options').compareDocumentPosition(benefits()))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Same place as before in the single stack of a phone.
    expect(benefits()).toHaveClass('order-5');
  });

  it('on a phone sums up company, place, pay and contract on two lines and keeps the prices', () => {
    renderOffer();

    expect(screen.getByTestId('assisted-application-job-summary')).toHaveTextContent('Acme · Mendrisio');
    expect(screen.getByTestId('assisted-application-job-summary')).toHaveTextContent('CHF 68’000–76’000 · Tempo indeterminato');
    expect(screen.getByTestId('assisted-application-option-now')).toHaveTextContent('3,99');
    expect(screen.getByTestId('assisted-application-option-on_submission')).toHaveTextContent('7,99');
  });

  const shownEvent = (name: string) => mocks.trackAssistedApplicationEvent.mock.calls
    .find(([eventName]) => eventName === name)?.[1];

  // 3,99 € against 7,99 €: half the price, 4,00 € saved.
  it.each([
    ['it', '3,99 €', '7,99 €', '50%', '4,00 €'],
    ['en', '€3.99', '€7.99', '50%', '€4.00'],
    ['de', '3,99 €', '7,99 €', '50 %', '4,00 €'],
    ['fr', '3,99 €', '7,99 €', '50 %', '4,00 €'],
  ])('%s: the four price presentations show 3,99 € against the price of the second option', (locale, now, later, percent, saved) => {
    mocks.locale = locale;
    for (const priceVariant of ['control', 'discount_reference', 'discount_percent', 'discount_savings'] as const) {
      renderOffer({ priceVariant, priceExperimentActive: true });
      const card = screen.getByTestId('assisted-application-option-now');
      expect(card).toHaveTextContent(now);
      expect(screen.getByTestId('assisted-application-option-on_submission')).toHaveTextContent(later);
      if (priceVariant === 'control') expect(card.querySelector('del')).toBeNull();
      else expect(card.querySelector('del')).toHaveTextContent(later);
      if (priceVariant === 'discount_percent') expect(card).toHaveTextContent(`jobBoard.assisted.discount.percent|${percent}`);
      if (priceVariant === 'discount_savings') expect(card).toHaveTextContent(`jobBoard.assisted.discount.savings|${saved}`);
      cleanup();
    }
  });

  it.each([
    ['the second option is blocked', { paymentOptions: { enabled: true, selected: 'now' as const, onSelect: noop, laterBlocked: 'limit' as const } }],
    ['the second option is off', { paymentOptions: { enabled: false, selected: 'now' as const, onSelect: noop } }],
    ['there is no unified checkout', { unifiedCheckout: false }],
    ['the open card registration asks another price', { orderLaterAmountCents: 599 }],
  ])('shows the plain price, and counts no arm, when %s', (_why, overrides) => {
    renderOffer({ priceVariant: 'discount_percent', priceExperimentActive: true, ...overrides });

    const offer = screen.getByTestId('assisted-application-offer');
    expect(offer).toHaveTextContent('3,99');
    expect(offer.querySelector('del')).toBeNull();
    expect(offer).not.toHaveTextContent('jobBoard.assisted.discount');
    expect(shownEvent('assisted_application_offer_viewed')).not.toHaveProperty('price_variant');
  });

  it('counts the control arm where the arms differ', () => {
    renderOffer({ priceVariant: 'control', priceExperimentActive: true });

    expect(shownEvent('assisted_application_offer_viewed')).toMatchObject({ price_variant: 'control', price_eur_cents: 399 });
    expect(shownEvent('assisted_application_payment_options_shown')).toMatchObject({ price_variant: 'control' });
  });

  it('shows the amounts of an order opened before the price change', () => {
    renderOffer({ orderAmountCents: 299, orderLaterAmountCents: 599 });

    expect(screen.getByTestId('assisted-application-option-now')).toHaveTextContent('2,99');
    expect(screen.getByTestId('assisted-application-option-on_submission')).toHaveTextContent('5,99');
    expect(shownEvent('assisted_application_offer_viewed')).toMatchObject({ price_eur_cents: 299 });
  });
});
