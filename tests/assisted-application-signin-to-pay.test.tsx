/**
 * «Accedi e paga» on the real JobBoard: without an account the single-screen offer opens no order and shows
 * the sign-in button instead of the form; the tap signs in on the spot; with the account the board comes back
 * on the same offer and the order is opened as asked by the candidate.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkout: vi.fn(),
  restore: vi.fn(async () => null),
  track: vi.fn(),
  markPaymentAttempt: vi.fn(async () => true),
  choiceProps: null as null | Record<string, any>,
  paidChosen: (() => false) as () => boolean,
  rewardedProps: null as null | Record<string, any>,
  deferRewardedChoiceVisible: false,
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
  restoreAssistedApplicationSession: mocks.restore,
  preloadAssistedApplicationAuth: vi.fn(async () => undefined),
  warmAssistedApplicationCheckout: vi.fn(),
}));

vi.mock('@/services/assistedApplicationPaymentRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/assistedApplicationPaymentRecovery')>()),
  markAssistedApplicationPaymentAttempt: mocks.markPaymentAttempt,
}));

// The offer's own behaviour has its tests; here only what JobBoard hands it matters.
vi.mock('@/components/community/RewardedApplicationOffer', () => ({
  default: (props: Record<string, any>) => {
    mocks.choiceProps = props.paidChoice;
    mocks.paidChosen = props.paidChosen;
    mocks.rewardedProps = props;
    React.useEffect(() => {
      if (!mocks.deferRewardedChoiceVisible) props.paidChoice?.onChoiceVisible?.();
    });
    return (
      <div data-testid="rewarded-offer">
        {props.paidChoice?.paymentWidget}
        <button type="button" data-testid="offerwall-unavailable" onClick={() => props.onUnavailable?.('offerwall_not_shown')}>
          offerwall unavailable
        </button>
      </div>
    );
  },
}));
vi.mock('@/components/community/AssistedApplicationCardPanel', () => ({
  default: (props: Record<string, any>) => (
    <div data-testid="card-panel" data-checkout={props.checkoutId || ''}>
      <button type="button" data-testid="card-submit" onClick={async () => props.onSubmitStart?.({
        option: props.option,
        checkoutId: props.checkoutId || '',
        widgetResetKey: props.widgetResetKey || 0,
      })}>pay</button>
      <button type="button" data-testid="wallet-pay" onClick={() => props.onResponse?.('sent')}>wallet</button>
    </div>
  ),
}));
vi.mock('@/components/community/preloadSumUpPaymentWidget', () => ({ preloadSumUpPaymentWidget: vi.fn(async () => undefined) }));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';

const account = { uid: 'account-fixture', email: 'candidate@example.com', isAnonymous: false, getIdToken: vi.fn(async () => 'token') };
const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

function board(props: Partial<React.ComponentProps<typeof JobBoard>>) {
  return (
    <NavigationContext.Provider value={navigation}>
      {/* App remounts the board when the account changes (key={authUser?.uid}). */}
      <JobBoard
        key={props.authUser?.uid ?? 'anonymous'}
        initialJobSlug={job.slug}
        authLoading={false}
        isLoggedIn={Boolean(props.authUser)}
        {...props}
      />
    </NavigationContext.Provider>
  );
}

async function settle(ms = 50) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

const events = () => mocks.track.mock.calls.map(([name]) => name as string);
const eventParams = (name: string) => mocks.track.mock.calls.filter(([event]) => event === name).map(([, params]) => params);

// The detail's apply buttons all go through JobBoard's `handleApply`.
const findApply = () => screen.findAllByRole('button', { name: /jobBoard\.apply|jobBoard\.adviceCta|Candidati/i }, { timeout: 8000 });

async function openOffer() {
  const [apply] = await findApply();
  fireEvent.click(apply);
  await screen.findByTestId('rewarded-offer', {}, { timeout: 5000 });
  await settle();
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  // Who reaches the offer without an account: the job gate's email access unlocks the board, with no uid.
  localStorage.setItem('frontaliere_job_email_access', 'candidate@example.com');
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${job.slug}/`);
  mocks.checkout.mockReset();
  mocks.checkout.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1' });
  mocks.markPaymentAttempt.mockReset();
  mocks.markPaymentAttempt.mockResolvedValue(true);
  mocks.restore.mockReset();
  mocks.restore.mockResolvedValue(null);
  mocks.track.mockClear();
  mocks.choiceProps = null;
  mocks.rewardedProps = null;
  mocks.deferRewardedChoiceVisible = false;
});
afterEach(() => {
  cleanup();
});

describe('single-screen offer without an account', () => {
  it('opens no order, shows no error and navigates nowhere: the sign-in button replaces the form', async () => {
    const onRequireAuth = vi.fn();
    const onGoogleAuthRequired = vi.fn();
    render(board({ authUser: null, onRequireAuth, onGoogleAuthRequired }));
    await openOffer();

    expect(screen.getByTestId('assisted-application-sign-in')).toBeTruthy();
    expect(screen.queryByTestId('card-panel')).toBeNull();
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(onRequireAuth).not.toHaveBeenCalled();
    expect(onGoogleAuthRequired).not.toHaveBeenCalled();
    expect(events()).not.toContain('checkout_failed');
    expect(events()).not.toContain('assisted_application_choose_paid');
    expect(mocks.choiceProps?.error).toBeFalsy();
  });

  it('signs in on the spot on the tap and reopens the offer with the order ready after the login', async () => {
    const onRequireAuth = vi.fn();
    let finishSignIn: (user: unknown) => void = () => {};
    const onGoogleAuthRequired = vi.fn(() => new Promise((resolve) => { finishSignIn = resolve; }));
    const view = render(board({ authUser: null, onRequireAuth, onGoogleAuthRequired }));
    await openOffer();

    expect(mocks.paidChosen()).toBe(false);
    fireEvent.click(screen.getByTestId('assisted-application-sign-in'));
    expect(onGoogleAuthRequired).toHaveBeenCalledTimes(1);
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
    // Closing the choice from here on is not a dismissal.
    expect(mocks.paidChosen()).toBe(true);
    await act(async () => { finishSignIn(account); });
    mocks.restore.mockResolvedValue(account as never);
    view.rerender(board({ authUser: account, onRequireAuth, onGoogleAuthRequired }));
    await screen.findByTestId('rewarded-offer', {}, { timeout: 5000 });
    await screen.findByTestId('card-panel', {}, { timeout: 5000 });

    expect(screen.queryByTestId('assisted-application-sign-in')).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(mocks.checkout.mock.calls[0][0]).toMatchObject({ jobId: job.id, checkoutInitiation: 'explicit' });
    expect(mocks.checkout.mock.calls[0][1]).toBe(account);
    expect(events()).toContain('checkout_resumed');
    // The reopened offer remembers the choice made before the sign-in.
    expect(mocks.paidChosen()).toBe(true);
    expect(eventParams('checkout_started')).toEqual([expect.objectContaining({ details: 'tap' })]);
    // The choice went out with the tap: neither the resumed order nor its form repeats it.
    fireEvent.click(screen.getByTestId('card-submit'));
    await settle();
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(onRequireAuth).not.toHaveBeenCalled();
  });

  it('keeps the authenticated sign-in resume when an Offerwall failure opens the paid fallback', async () => {
    mocks.deferRewardedChoiceVisible = true;
    let finishSignIn: (user: unknown) => void = () => {};
    const onGoogleAuthRequired = vi.fn(() => new Promise((resolve) => { finishSignIn = resolve; }));
    const view = render(board({ authUser: null, onRequireAuth: vi.fn(), onGoogleAuthRequired }));
    await openOffer();

    fireEvent.click(screen.getByTestId('assisted-application-sign-in'));
    await act(async () => { finishSignIn(account); });
    mocks.restore.mockResolvedValue(account as never);
    view.rerender(board({ authUser: account, onRequireAuth: vi.fn(), onGoogleAuthRequired }));
    await screen.findByTestId('rewarded-offer');
    await settle();

    // The login effect has restored the same job, but the delayed Offerwall callback arrives
    // before its paid-choice visibility callback starts a checkout.
    expect(mocks.checkout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('offerwall-unavailable'));
    await settle();

    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(mocks.checkout.mock.calls[0][0]).toMatchObject({ jobId: job.id, checkoutInitiation: 'explicit' });
    expect(events()).toContain('checkout_resumed');
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
  });

  it('opens Google within the tap on the other pay buttons too, before any wait', async () => {
    const onGoogleAuthRequired = vi.fn(async () => null);
    render(board({ authUser: null, onRequireAuth: vi.fn(), onGoogleAuthRequired }));
    await openOffer();
    mocks.restore.mockClear();

    let calledWithinTheTap = 0;
    await act(async () => {
      mocks.choiceProps?.onChoosePaid();
      calledWithinTheTap = onGoogleAuthRequired.mock.calls.length;
    });
    expect(calledWithinTheTap).toBe(1);
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  it('goes to the email access only when Google refuses, after the tap', async () => {
    const onRequireAuth = vi.fn();
    const onGoogleAuthRequired = vi.fn(async (_attribution?: null, onError?: () => void) => { onError?.(); return null; });
    render(board({ authUser: null, onRequireAuth, onGoogleAuthRequired }));
    await openOffer();

    await act(async () => { fireEvent.click(screen.getByTestId('assisted-application-sign-in')); });
    expect(onRequireAuth).toHaveBeenCalledTimes(1);
  });

  it('stays on the ad when the sign-in is closed, and a later login reopens nothing', async () => {
    const onRequireAuth = vi.fn();
    const onGoogleAuthRequired = vi.fn(async () => null);
    const view = render(board({ authUser: null, onRequireAuth, onGoogleAuthRequired }));
    await openOffer();

    await act(async () => { fireEvent.click(screen.getByTestId('assisted-application-sign-in')); });
    expect(onRequireAuth).not.toHaveBeenCalled();
    expect(screen.getByTestId('assisted-application-sign-in')).toBeTruthy();

    view.rerender(board({ authUser: account, onRequireAuth, onGoogleAuthRequired }));
    await findApply();
    await settle(200);
    expect(screen.queryByTestId('rewarded-offer')).toBeNull();
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
});

describe('single-screen offer with an account', () => {
  it('opens the order by itself as automatic, and the tap on the form promotes it once', async () => {
    render(board({ authUser: account }));
    await openOffer();
    await screen.findByTestId('card-panel', {}, { timeout: 5000 });

    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    const automatic = mocks.checkout.mock.calls[0][0];
    expect(automatic).toMatchObject({ checkoutInitiation: 'auto' });
    expect(eventParams('checkout_started')).toEqual([expect.objectContaining({ details: 'auto' })]);
    expect(events()).not.toContain('assisted_application_choose_paid');
    // An order opened by itself is no choice.
    expect(mocks.paidChosen()).toBe(false);

    fireEvent.click(screen.getByTestId('card-submit'));
    await settle();
    expect(mocks.paidChosen()).toBe(true);
    expect(mocks.markPaymentAttempt).toHaveBeenCalledWith('order-1', 'checkout-1', 'now', 'it', account);
    // The same request, promoted: same identity, so the same order and the same form.
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    expect(mocks.checkout.mock.calls[1][0]).toEqual({ ...automatic, checkoutInitiation: 'explicit' });
    expect(screen.getByTestId('card-panel').getAttribute('data-checkout')).toBe('checkout-1');
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('card-submit'));
    await settle();
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
  });

  it('takes an asked-for single-screen checkout as the choice to pay, before anything is submitted', async () => {
    render(board({ authUser: account }));
    await openOffer();
    await screen.findByTestId('card-panel', {}, { timeout: 5000 });
    expect(mocks.paidChosen()).toBe(false);

    await act(async () => { mocks.choiceProps?.onChoosePaid(); });

    expect(mocks.paidChosen()).toBe(true);
    await settle();
  });

  it('counts a wallet payment, seen only through the widget answer, once per checkout', async () => {
    render(board({ authUser: account }));
    await openOffer();
    await screen.findByTestId('card-panel', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('wallet-pay'));
    fireEvent.click(screen.getByTestId('wallet-pay'));
    await settle();
    expect(eventParams('assisted_application_choose_paid')).toHaveLength(1);
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    expect(mocks.checkout.mock.calls[1][0]).toMatchObject({ checkoutInitiation: 'explicit' });
  });
});
