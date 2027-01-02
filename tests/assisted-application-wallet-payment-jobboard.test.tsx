/**
 * Apple Pay and Google Pay on the real JobBoard with the real card panel and widget: SumUp draws their buttons
 * inside its form, so the board learns about them only from the widget's answers, never from our pay button.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkout: vi.fn(),
  track: vi.fn(),
  markPaymentAttempt: vi.fn(async () => true),
  resume: vi.fn(),
}));

const job = vi.hoisted(() => ({
  id: 'job-fixture-1',
  slug: 'addetto-logistica-esempio-mendrisio',
  slugByLocale: { it: 'addetto-logistica-esempio-mendrisio' },
  title: 'Addetto logistica',
  titleByLocale: { it: 'Addetto logistica' },
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: 'https://jobs.example.ch/addetto',
  description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
  descriptionByLocale: { it: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.' },
  category: 'logistics',
  postedDate: new Date().toISOString().slice(0, 10),
  crawledAt: new Date().toISOString(),
}));

// The shared setup mocks only the `Analytics` object; JobBoard also uses the module's helpers.
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));

vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...job }]),
  fetchAllJobs: vi.fn(async () => [{ ...job }]),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

vi.mock('@/services/assistedApplicationExperiment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistedApplicationExperiment')>()),
  useAssistedApplicationPaymentProvider: () => ({ provider: 'sumup', ready: true }),
  useOfferwallPaidFallback: () => true,
  useAssistedApplicationBoardSingleScreen: () => true,
  useAssistedApplicationPayOnSubmission: () => ({ enabled: false, ready: true }),
  trackAssistedApplicationEvent: mocks.track,
}));

vi.mock('@/services/assistedApplicationCheckout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistedApplicationCheckout')>()),
  createAssistedApplicationCheckout: mocks.checkout,
  preloadAssistedApplicationAuth: vi.fn(async () => undefined),
  warmAssistedApplicationCheckout: vi.fn(),
}));

vi.mock('@/services/assistedApplicationPaymentRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistedApplicationPaymentRecovery')>()),
  markAssistedApplicationPaymentAttempt: mocks.markPaymentAttempt,
  resumeAssistedApplicationPayment: mocks.resume,
}));

vi.mock('@/services/sumUpPaymentWidgetResources', () => ({
  preloadSumUpPaymentWidgetResources: vi.fn(),
  loadSumUpPaymentWidgetResources: vi.fn(async () => ({
    googlePay: { merchantId: 'merchant-test', merchantName: 'Frontaliere Ticino' },
  })),
}));

// The offer's own behaviour has its tests; here only the payment form the board hands it matters.
vi.mock('@/components/community/RewardedApplicationOffer', () => ({
  default: (props: Record<string, any>) => {
    React.useEffect(() => { props.paidChoice?.onChoiceVisible?.(); });
    return (
      <div data-testid="rewarded-offer">
        {props.paidChoice?.paymentWidget}
        <p data-testid="offer-error">{props.paidChoice?.error}</p>
      </div>
    );
  },
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';

type MountOptions = {
  checkoutId: string;
  amount: string;
  googlePay?: unknown;
  showSubmitButton?: boolean;
  onResponse: (type: string, body?: unknown) => void;
  onLoad?: () => void;
};

const submit = vi.fn();
const mount = vi.fn((_options: MountOptions) => ({ submit, unmount: vi.fn() }));
const account = { uid: 'account-fixture', email: 'candidate@example.com', isAnonymous: false, getIdToken: vi.fn(async () => 'token') };
const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

async function settle(ms = 50) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

const payButton = () => screen.getByTestId('assisted-application-card-submit');
const sdk = () => mount.mock.calls[mount.mock.calls.length - 1][0];
/** What SumUp's form answers by itself: a wallet button never goes through ours. */
const walletAnswers = (type: string, body: unknown = {}) => act(() => { sdk().onResponse(type, body); });
const eventParams = (name: string) => mocks.track.mock.calls.filter(([event]) => event === name).map(([, params]) => params);

async function openPaymentForm() {
  render(
    <NavigationContext.Provider value={navigation}>
      <JobBoard key={account.uid} initialJobSlug={job.slug} authLoading={false} isLoggedIn authUser={account as never} />
    </NavigationContext.Provider>,
  );
  const [apply] = await screen.findAllByRole('button', { name: /jobBoard\.apply|jobBoard\.adviceCta|Candidati/i }, { timeout: 8000 });
  fireEvent.click(apply);
  await screen.findByTestId('assisted-application-card-form-now', {}, { timeout: 8000 });
  await vi.waitFor(() => expect(mount).toHaveBeenCalled(), { timeout: 5000 });
  act(() => sdk().onLoad?.());
  expect(payButton()).toBeEnabled();
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem('frontaliere_job_email_access', 'candidate@example.com');
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${job.slug}/`);
  (window as unknown as { SumUpCard: { mount: typeof mount } }).SumUpCard = { mount };
  mocks.checkout.mockReset();
  mocks.checkout.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1', amountCents: 399 });
  mocks.markPaymentAttempt.mockReset();
  mocks.markPaymentAttempt.mockResolvedValue(true);
  mocks.resume.mockReset();
  mocks.track.mockClear();
  mount.mockClear();
  submit.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { SumUpCard?: unknown }).SumUpCard;
});

describe('wallet payments on the board', () => {
  it('offers Google Pay next to our own pay button', async () => {
    await openPaymentForm();
    expect(sdk()).toMatchObject({
      checkoutId: 'checkout-1',
      amount: '3.99',
      showSubmitButton: false,
      googlePay: { merchantId: 'merchant-test', merchantName: 'Frontaliere Ticino' },
    });
  });

  it.each([
    ['a closed wallet sheet', { error_code: 'PAYMENT_CANCELLED' }, 'payment_cancelled'],
    ['no payment method chosen', { message: 'Please select a payment method' }, 'no_payment_method'],
  ])('lets the candidate pay at once after %s, when nothing was sent', async (_label, body, reason) => {
    await openPaymentForm();
    walletAnswers('invalid', body);
    await settle();

    expect(eventParams('checkout_invalid')).toEqual([expect.objectContaining({ reason })]);
    expect(payButton()).toBeEnabled();
    expect(payButton()).toHaveAttribute('aria-busy', 'false');
    expect(screen.queryByTestId('assisted-application-card-check-payment')).toBeNull();

    fireEvent.click(payButton());
    await settle();
    expect(mocks.markPaymentAttempt).toHaveBeenCalledExactlyOnceWith('order-1', 'checkout-1', 'now', 'it', account);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each(['sent', 'auth-screen', 'fail', 'error'])('keeps «Paga» locked after a wallet %s, also when a late invalid follows', async (type) => {
    await openPaymentForm();
    walletAnswers(type);
    expect(payButton()).toBeDisabled();
    fireEvent.click(payButton());
    walletAnswers('invalid', { error_code: 'PAYMENT_CANCELLED' });
    await settle();

    expect(payButton()).toBeDisabled();
    expect(screen.getByTestId('assisted-application-card-check-payment')).toBeEnabled();
    expect(submit).not.toHaveBeenCalled();
    expect(mocks.markPaymentAttempt).not.toHaveBeenCalled();
  });

  it('opens the form again for another card when SumUp refuses the payment, without leaving the page', async () => {
    await openPaymentForm();
    mocks.resume.mockResolvedValue({
      ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-1', checkoutId: 'checkout-1',
      amountCents: 399, recoveryState: 'retryable', attemptEnded: true,
    });
    walletAnswers('sent');
    walletAnswers('success', { status: 'FAILED' });
    await settle();
    act(() => sdk().onLoad?.());

    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('order-1', account, { verifyPaymentStatus: true, expectedCheckoutId: 'checkout-1' });
    expect(eventParams('checkout_failed')).toEqual([expect.objectContaining({ reason: 'payment_failed' })]);
    expect(mount).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent(/errorRefused|rifiutato/);
    expect(payButton()).toBeEnabled();

    fireEvent.click(payButton());
    await settle();
    expect(mocks.markPaymentAttempt).toHaveBeenCalledExactlyOnceWith('order-1', 'checkout-1', 'now', 'it', account);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('goes to the order page when a wallet payment succeeds', async () => {
    await openPaymentForm();
    walletAnswers('sent');
    await settle();

    const assign = vi.fn();
    const page = window;
    vi.stubGlobal('window', new Proxy(page, {
      get: (target, key) => (key === 'location'
        ? { origin: page.location.origin, pathname: page.location.pathname, search: page.location.search, href: page.location.href, assign }
        : Reflect.get(target, key, target)),
    }));
    walletAnswers('success');
    vi.unstubAllGlobals();

    expect(assign).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/\?assisted_application_order_id=order-1$/));
    expect(payButton()).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('an ad the employer closed', () => {
  const closed = () => Object.assign(new Error('job_unavailable'), { code: 'job_unavailable', status: 409 });
  const CLOSED_TEXT = /paymentJobUnavailable|appena stato chiuso/;
  const openOffer = async () => {
    render(
      <NavigationContext.Provider value={navigation}>
        <JobBoard key={account.uid} initialJobSlug={job.slug} authLoading={false} isLoggedIn authUser={account as never} />
      </NavigationContext.Provider>,
    );
    const [apply] = await screen.findAllByRole('button', { name: /jobBoard\.apply|jobBoard\.adviceCta|Candidati/i }, { timeout: 8000 });
    fireEvent.click(apply);
    await screen.findByTestId('rewarded-offer', {}, { timeout: 8000 });
  };

  it('shows no payment form, card or wallet, and asks the server once', async () => {
    mocks.checkout.mockRejectedValue(closed());
    await openOffer();
    await vi.waitFor(() => expect(screen.getByTestId('offer-error').textContent).toMatch(CLOSED_TEXT));
    await settle();
    expect(mount).not.toHaveBeenCalled();
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(eventParams('checkout_failed')).toEqual([expect.objectContaining({ reason: 'job_unavailable', error_code: 'job_unavailable' })]);
    expect(eventParams('checkout_started')).toEqual([]);
  });

  it('takes the form away, with nothing submitted, when it closed before the tap on «Paga»', async () => {
    await openPaymentForm();
    mocks.markPaymentAttempt.mockRejectedValue(closed());
    fireEvent.click(payButton());
    await vi.waitFor(() => expect(screen.getByTestId('offer-error').textContent).toMatch(CLOSED_TEXT));
    expect(screen.queryByTestId('assisted-application-card-form-now')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    expect(eventParams('checkout_failed')).toEqual([expect.objectContaining({ reason: 'job_unavailable', payment_option: 'now' })]);
  });

  it('leaves a wallet payment under way alone when its order can no longer be marked as asked for', async () => {
    await openPaymentForm();
    mocks.checkout.mockRejectedValue(closed());
    walletAnswers('sent');
    await settle();
    expect(mocks.checkout).toHaveBeenLastCalledWith(expect.objectContaining({ checkoutInitiation: 'explicit' }), account);
    expect(screen.getByTestId('assisted-application-card-form-now')).toBeTruthy();
    expect(screen.getByTestId('offer-error').textContent).toBe('');
    expect(eventParams('checkout_failed')).toEqual([]);
  });
});
