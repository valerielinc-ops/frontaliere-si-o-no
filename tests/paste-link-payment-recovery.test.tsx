// @vitest-environment jsdom
/**
 * «Incolla link» with the real card panel: after an uncertain answer from SumUp the pay button stays locked,
 * and the way out is the same status check as the board and the order page, decided by the server.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  checkout: vi.fn(),
  resume: vi.fn(),
  submit: vi.fn(),
  answer: (() => {}) as (type: string, body?: unknown) => void,
}));

vi.mock('@/services/firebase', () => ({ fetchAndActivate: async () => false, getPublicConfigValue: vi.fn(async () => 'on') }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ locale: 'it', t: (key: string) => key }),
  useLocale: () => ['it', () => {}],
}));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: (load: () => Promise<any>) => React.lazy(load) }));
vi.mock('@/services/externalPostingPreview', () => ({ previewExternalPosting: mocks.preview }));
vi.mock('@/services/assistedApplicationCheckout', () => ({
  createAssistedApplicationCheckout: mocks.checkout,
  getAssistedApplicationCheckoutErrorCode: () => 'unknown',
  isAssistedPaymentStartedResponse: (type: string) => ['auth-screen', 'sent', 'success'].includes(type),
}));
vi.mock('@/services/assistedApplicationPaymentRecovery', () => ({
  resumeAssistedApplicationPayment: mocks.resume,
  getAssistedApplicationPaymentRecoveryErrorCode: (error: { code?: string } | null) => error?.code || 'unknown',
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 399,
  getAssistedApplicationSumUpResponseReason: () => 'unknown',
  trackAssistedApplicationEvent: vi.fn(),
  trackAssistedApplicationExitQuestion: vi.fn(),
}));
vi.mock('@/components/community/preloadSumUpPaymentWidget', () => ({ preloadSumUpPaymentWidget: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));
vi.mock('@/components/community/AssistedApplicationUpload', () => ({ default: () => <div data-testid="upload" /> }));
// SumUp's form: `mocks.answer` is what it reports, by itself (a wallet) or after our submit.
vi.mock('@/components/community/SumUpPaymentWidget', () => ({
  default: ({ checkoutId, onReady, onResponse, submitRef }: Record<string, any>) => {
    mocks.answer = (type, body = {}) => onResponse(type, body);
    React.useEffect(() => {
      submitRef.current = mocks.submit;
      // As the real widget: ready only after the panel's own reset effect.
      const timer = window.setTimeout(() => onReady?.(), 0);
      return () => window.clearTimeout(timer);
    }, []);
    return <div data-testid="sumup-form">{checkoutId}</div>;
  },
}));

import PasteLinkApplicationPage from '@/components/community/PasteLinkApplicationPage';
import { savePendingPasteLink } from '@/services/pasteLinkApplication';

const LINK = 'https://jobs.example.ch/addetto';
const user = { uid: 'user-42', getIdToken: async () => 'token', isAnonymous: false };
const open = { ok: true, status: 'open', paymentProvider: 'sumup', orderId: 'order-1', checkoutId: 'checkout-1', recoveryState: 'retryable' };
const pending = { ok: true, status: 'pending', paymentProvider: 'sumup', orderId: 'order-1', recoveryState: 'pending' };

// Two turns: `act` draws what an answer changed only when it ends, and a form mounted there reports that it is
// ready on a later timer. After both, a disabled pay button is a locked one, not a form still loading.
async function settle() {
  for (let turn = 0; turn < 2; turn += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
}
const payButton = () => screen.getByTestId('assisted-application-card-submit');
const checkButton = () => screen.getByTestId('assisted-application-card-check-payment');
const answers = (type: string, body?: unknown) => act(() => mocks.answer(type, body));
async function click(element: HTMLElement) {
  fireEvent.click(element);
  await settle();
}

async function openPayment() {
  savePendingPasteLink(LINK);
  render(<PasteLinkApplicationPage authUser={user} />);
  await screen.findByTestId('sumup-form');
  await settle();
  expect(payButton()).toBeEnabled();
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.submit.mockReset();
  mocks.resume.mockReset();
  mocks.preview.mockReset();
  mocks.preview.mockResolvedValue({
    status: 'accepted',
    posting: { source: 'external', jobId: 'ext-0123456789abcdef01234567', jobUrl: LINK, title: 'Addetto logistica', company: 'Esempio Logistica SA', location: 'Mendrisio', state: 'open', host: 'jobs.example.ch' },
  });
  mocks.checkout.mockReset();
  mocks.checkout.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PasteLinkApplicationPage: a payment without a certain outcome', () => {
  it.each(['fail', 'error', 'timeout'])('after a wallet %s it asks the server, and only its confirmation frees the pay button', async (type) => {
    await openPayment();
    answers(type);
    expect(payButton()).toBeDisabled();

    mocks.resume.mockResolvedValueOnce(pending);
    await click(checkButton());
    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('order-1', user, { verifyPaymentStatus: true, expectedCheckoutId: 'checkout-1' });
    expect(payButton()).toBeDisabled();
    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.paymentProcessing');

    mocks.resume.mockRejectedValueOnce(new Error('network_error'));
    await click(checkButton());
    expect(payButton()).toBeDisabled();

    mocks.resume.mockResolvedValueOnce(open);
    await click(checkButton());
    expect(payButton()).toBeEnabled();
    expect(screen.queryByTestId('assisted-application-card-error')).toBeNull();
    expect(screen.queryByTestId('assisted-application-card-check-payment')).toBeNull();
    expect(mocks.submit).not.toHaveBeenCalled();
    await click(payButton());
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it('does not take «no attempt known» as a confirmation once our own button has submitted', async () => {
    await openPayment();
    await click(payButton());
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    answers('fail');

    mocks.resume.mockResolvedValueOnce(open);
    await click(checkButton());
    expect(payButton()).toBeDisabled();
    expect(checkButton()).toBeEnabled();
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it('lets the candidate try another card once SumUp refused our press and the server finds it ended', async () => {
    await openPayment();
    await click(payButton());
    mocks.resume.mockResolvedValueOnce(open);
    answers('fail', { status: 'FAILED' });
    await settle();
    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('order-1', user, { verifyPaymentStatus: true, expectedCheckoutId: 'checkout-1' });
    expect(payButton()).toBeDisabled();

    mocks.resume.mockResolvedValueOnce({ ...open, attemptEnded: true });
    await click(checkButton());
    expect(payButton()).toBeEnabled();
    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorRefused');
    await click(payButton());
    expect(mocks.submit).toHaveBeenCalledTimes(2);
  });

  it('says that the posting closed when nothing but a wallet has answered, and stays locked after our own submit', async () => {
    const closed = Object.assign(new Error('job_unavailable'), { code: 'job_unavailable' });
    await openPayment();
    answers('fail');
    mocks.resume.mockRejectedValueOnce(closed);
    await click(checkButton());
    expect(screen.getByTestId('paste-link-message')).toHaveTextContent('jobBoard.assisted.paymentJobUnavailable');
    expect(screen.getByTestId('assisted-posting-closed-link')).toHaveAttribute('href', '/cerca-lavoro-ticino/');
    expect(screen.queryByTestId('sumup-form')).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    cleanup();

    await openPayment();
    await click(payButton());
    answers('fail');
    mocks.resume.mockRejectedValueOnce(closed);
    await click(checkButton());
    expect(payButton()).toBeDisabled();
    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.paymentProcessing');
    expect(screen.queryByTestId('paste-link-message')).toBeNull();
  });

  it('stays locked when SumUp answers again while the server is being asked', async () => {
    await openPayment();
    answers('fail');
    let reply: (value: unknown) => void = () => {};
    mocks.resume.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    await click(checkButton());
    answers('sent');
    await act(async () => { reply(open); });
    await settle();
    expect(payButton()).toBeDisabled();
  });

  it('keeps a failed checkout locked, and replaces an expired one only through the retry button', async () => {
    await openPayment();
    answers('fail');
    mocks.resume.mockResolvedValueOnce({ ...open, status: 'terminal', recoveryState: 'terminal', terminalStatus: 'FAILED' });
    await click(checkButton());
    expect(payButton()).toBeDisabled();
    expect(mocks.checkout).toHaveBeenCalledTimes(1);

    mocks.resume.mockResolvedValueOnce({ ...open, status: 'terminal', recoveryState: 'terminal', terminalStatus: 'EXPIRED' });
    await click(checkButton());
    expect(screen.queryByTestId('sumup-form')).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledTimes(1);

    mocks.checkout.mockResolvedValueOnce({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-2', orderId: 'order-1' });
    await click(screen.getByRole('button', { name: 'jobBoard.assisted.checkoutRetry' }));
    expect(screen.getByTestId('sumup-form')).toHaveTextContent('checkout-2');
    expect(payButton()).toBeEnabled();
  });

  it('goes to the order page when the server says the payment went through', async () => {
    await openPayment();
    answers('timeout');
    mocks.resume.mockResolvedValueOnce({ ok: true, status: 'paid', orderId: 'order-1' });

    const assign = vi.fn();
    const page = window;
    vi.stubGlobal('window', new Proxy(page, {
      get: (target, key) => (key === 'location'
        ? { origin: page.location.origin, pathname: page.location.pathname, search: page.location.search, href: page.location.href, assign }
        : Reflect.get(target, key, target)),
    }));
    await click(checkButton());
    vi.unstubAllGlobals();

    expect(assign).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\?assisted_application_order_id=order-1$/));
    expect(payButton()).toBeDisabled();
  });
});
