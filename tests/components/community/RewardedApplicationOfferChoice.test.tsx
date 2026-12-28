// @vitest-environment jsdom
/**
 * The paid application first, the Offerwall prepared hidden behind it (owner
 * decision 2026-10-03): with `paidChoice`, a click whose Offerwall is held
 * shows the paid choice while the Offerwall is released off screen; the free
 * path reveals it, and a failure after that goes to the employer without a
 * second paid offer.
 */
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type ReleaseResult = { outcome: string; reason?: string };
type ReleaseOptions = {
  onReleased?: () => void;
  staged?: boolean;
  appearTimeoutMs?: number;
  onStaged?: (info: { elapsedMs: number; root: string }) => void;
  onShown?: (info: { shownMs: number; root: string }) => void;
};

const mocks = vi.hoisted(() => ({
  status: 'held' as 'held' | 'released' | 'suppressed' | 'off_board' | 'absent',
  parked: null as HTMLElement | null,
  releaseHeldOfferwall: vi.fn(),
  showParkedOfferwall: vi.fn(),
  revealStagedOfferwall: vi.fn(),
  trackAssistedApplicationEvent: vi.fn(),
}));

vi.mock('@/components/shared/GptRewardedAd', () => ({
  default: () => <div data-testid="mock-google-rewarded" />,
}));
vi.mock('@/services/rewardedWebAd', () => ({
  ASSISTED_APPLICATION_REWARDED_AD_UNIT_PATH: '/23355151813/rewarded-application-video',
  REWARDED_WEB_AD_FORMAT: 'rewarded_web',
  disposeRewardedWebAd: vi.fn(),
  isRewardedWebAdEligible: () => false,
}));
vi.mock('@/services/rewardedApplicationAccess', () => ({
  grantRewardedApplicationAccess: vi.fn(() => 1_900_000_000_000),
  REWARDED_APPLICATION_ACCESS_TTL_HOURS: 1,
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  OFFERWALL_FIRST_UNIFIED_TRIGGER: 'offerwall_first_unified',
  getAssistedApplicationCountdownDisclosure: vi.fn().mockResolvedValue(''),
  trackAssistedApplicationEvent: mocks.trackAssistedApplicationEvent,
}));
vi.mock('@/services/offerwallClickGate', () => ({
  offerwallGateStatus: () => mocks.status,
  releaseHeldOfferwall: mocks.releaseHeldOfferwall,
  revealStagedOfferwall: mocks.revealStagedOfferwall,
  parkedOfferwallRoot: () => mocks.parked,
  showParkedOfferwall: mocks.showParkedOfferwall,
  OFFERWALL_STAGED_APPEAR_TIMEOUT_MS: 6000,
}));

import RewardedApplicationOffer from '@/components/community/RewardedApplicationOffer';
import { setAdsConsent } from '@/services/adsConsent';
import { rememberOfferwallTimeout, takeOfferwallResume } from '@/services/offerwallRecovery';
import { itReady } from '@/services/i18n';
import { hasTransientUserActivation, watchNewTabOpened } from '@/services/userActivation';
import { setUserActivation } from '../../helpers/userActivation';

const tracked = (name: string) => mocks.trackAssistedApplicationEvent.mock.calls
  .filter(([eventName]) => eventName === name)
  .map(([, params]) => params);

const props = () => ({
  jobId: 'job-1',
  companyId: 'company-1',
  companyName: 'EOC',
  jobTitle: 'Fisioterapista diplomato',
  onContinue: vi.fn(),
  onUnavailable: vi.fn(),
  onDismiss: vi.fn(),
  onReload: vi.fn(),
  paidChoice: { onChoosePaid: vi.fn() },
});

let settleRelease: (result: ReleaseResult) => void = () => {};
const releaseOptions = (): ReleaseOptions => mocks.releaseHeldOfferwall.mock.calls[0][0] as ReleaseOptions;

beforeAll(async () => {
  await itReady;
});

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem('frontaliere_ads_consent', 'granted');
  mocks.status = 'held';
  mocks.parked = null;
  mocks.releaseHeldOfferwall.mockImplementation((options: ReleaseOptions) => new Promise<ReleaseResult>((resolve) => {
    options.onReleased?.();
    settleRelease = resolve;
  }));
  mocks.showParkedOfferwall.mockImplementation((options: ReleaseOptions) => {
    options.onReleased?.();
    return new Promise<ReleaseResult>(() => {});
  });
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
  delete (window as unknown as { googlefc?: unknown }).googlefc;
});

describe('RewardedApplicationOffer — paid choice first', () => {
  it('shows the paid choice and releases the Offerwall hidden behind it', () => {
    render(<RewardedApplicationOffer {...props()} />);

    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(screen.getByTestId('assisted-application-offer-paid')).toBeInTheDocument();
    expect(screen.queryByTestId('assisted-application-unified-payment')).not.toBeInTheDocument();
    expect(screen.getByTestId('assisted-application-offer-external'))
      .toHaveTextContent('Candidati da solo, gratis con un breve video');
    expect(screen.queryByTestId('rewarded-application-loading')).not.toBeInTheDocument();
    expect(mocks.releaseHeldOfferwall).toHaveBeenCalledTimes(1);
    expect(releaseOptions().staged).toBe(true);
    // The wait after the free click is short (owner decision 2026-10-05).
    expect(releaseOptions().appearTimeoutMs).toBe(6000);
    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
    expect(tracked('assisted_application_offer_viewed')).toEqual([
      expect.objectContaining({ variant: 'rewarded_ad', jobId: 'job-1', trigger: 'offerwall_first' }),
    ]);
    expect(tracked('rewarded_offerwall_released')).toHaveLength(1);
  });

  it.each([false, true])('opens the integrated payment and keeps the free path available (two options: %s)', (twoOptions) => {
    const offer = props();
    const onChoiceVisible = vi.fn();
    const onChooseFree = vi.fn();
    render(<RewardedApplicationOffer {...offer} paidChoice={{
      ...offer.paidChoice,
      unifiedCheckout: true,
      onChoiceVisible,
      onChooseFree,
      paymentWidget: <div data-testid="mock-payment-widget" />,
      paymentOptions: twoOptions ? { enabled: true, selected: 'now', onSelect: vi.fn() } : undefined,
    }} />);

    expect(onChoiceVisible).toHaveBeenCalledTimes(1);
    expect(offer.paidChoice.onChoosePaid).not.toHaveBeenCalled();
    expect(screen.queryByTestId('assisted-application-offer-paid')).not.toBeInTheDocument();
    expect(screen.getByTestId('assisted-application-unified-payment')).toContainElement(screen.getByTestId('mock-payment-widget'));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-layout-variant', 'variant_7');
    if (twoOptions) {
      expect(screen.getAllByRole('radio')).toHaveLength(2);
      expect(tracked('assisted_application_payment_options_shown')).toEqual([
        expect.objectContaining({ trigger: 'offerwall_first_unified' }),
      ]);
    } else {
      expect(screen.queryByTestId('assisted-application-payment-options')).not.toBeInTheDocument();
    }
    expect(releaseOptions().staged).toBe(true);

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(onChooseFree).toHaveBeenCalledTimes(1);
    expect(mocks.revealStagedOfferwall).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('mock-payment-widget')).not.toBeInTheDocument();
    expect(screen.getByTestId('rewarded-application-loading')).toBeInTheDocument();
    expect(onChoiceVisible).toHaveBeenCalledTimes(1);
  });

  it('reports the hidden Offerwall once it is ready', () => {
    render(<RewardedApplicationOffer {...props()} />);

    act(() => {
      releaseOptions().onStaged?.({ elapsedMs: 1900, root: 'fc-message-root' });
    });

    expect(tracked('rewarded_offerwall_staged')).toEqual([
      expect.objectContaining({ shown_ms: 1900, fc_root: 'fc-message-root', gate_status: 'held' }),
    ]);
    // Still the choice: nothing comes on screen before the visitor asks.
    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
  });

  it('reveals the ready Offerwall on the free path and steps out of its way', () => {
    render(<RewardedApplicationOffer {...props()} />);
    act(() => {
      releaseOptions().onStaged?.({ elapsedMs: 1900, root: 'fc-message-root' });
    });

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(mocks.revealStagedOfferwall).toHaveBeenCalledTimes(1);
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_ready', gate_status: 'held' }),
    ]);
    expect(screen.queryByTestId('assisted-application-offer')).not.toBeInTheDocument();
    // Until Google's dialog is on screen the neutral loading line stays.
    expect(screen.getByTestId('rewarded-application-loading')).toBeInTheDocument();

    act(() => {
      releaseOptions().onShown?.({ shownMs: 120, root: 'fc-message-root' });
    });
    expect(screen.queryByTestId('rewarded-application-offer')).not.toBeInTheDocument();
    expect(tracked('rewarded_offerwall_shown')).toEqual([expect.objectContaining({ shown_ms: 120 })]);
  });

  it('reveals an Offerwall still rendering, and says so', () => {
    render(<RewardedApplicationOffer {...props()} />);

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(mocks.revealStagedOfferwall).toHaveBeenCalledTimes(1);
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_pending' }),
    ]);
  });

  it('goes to the employer without a second paid offer when the Offerwall then fails', async () => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    expect(p.onUnavailable).toHaveBeenCalledWith('offerwall_not_shown', { paidOfferShown: true });
  });

  it('starts the checkout from the paid button, leaving the Offerwall hidden', () => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    fireEvent.click(screen.getByTestId('assisted-application-offer-paid'));

    expect(p.paidChoice.onChoosePaid).toHaveBeenCalledTimes(1);
    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
  });

  it('shows the checkout state the parent passes', () => {
    const p = props();
    const { rerender } = render(<RewardedApplicationOffer {...p} />);

    rerender(<RewardedApplicationOffer {...p} paidChoice={{ ...p.paidChoice, paidLoading: true, error: 'Pagamento non disponibile' }} />);

    expect(screen.getByTestId('assisted-application-offer-paid')).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Pagamento non disponibile');
  });

  it('closes from its X and from Escape, never revealing the Offerwall', () => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    fireEvent.click(screen.getByTestId('assisted-application-offer-close'));
    expect(p.onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(p.onDismiss).toHaveBeenCalledTimes(2);
    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
  });

  it('keeps one body scroll lock, restored when the offer closes', () => {
    document.body.style.overflow = 'auto';
    const { unmount } = render(<RewardedApplicationOffer {...props()} />);
    expect(document.body.style.overflow).toBe('hidden');

    unmount();
    expect(document.body.style.overflow).toBe('auto');
  });

  it('keeps the choice up when the hidden release did not happen, and goes on without the Offerwall', async () => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'release_refused' });
    });
    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(tracked('rewarded_offerwall_not_shown')).toEqual([
      expect.objectContaining({ reason: 'release_refused' }),
    ]);

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_unavailable' }),
    ]);
    // The GPT path, which reports itself unavailable while the video is off;
    // that report then carries `paidOfferShown` (previous test).
    expect(screen.getByTestId('mock-google-rewarded')).toBeInTheDocument();
  });

  it('opens the consent message first, then the paid choice once the answer lets the Offerwall through', () => {
    window.localStorage.removeItem('frontaliere_ads_consent');
    const showRevocationMessage = vi.fn();
    (window as unknown as { googlefc?: unknown }).googlefc = { callbackQueue: [], showRevocationMessage };
    render(<RewardedApplicationOffer {...props()} />);

    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('assisted-application-offer')).not.toBeInTheDocument();
    expect(mocks.releaseHeldOfferwall).not.toHaveBeenCalled();

    act(() => {
      setAdsConsent('granted');
    });

    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(releaseOptions().staged).toBe(true);
  });

  it('releases the Offerwall on screen at once without a paid choice, as before', () => {
    const { paidChoice: _paidChoice, ...withoutChoice } = props();
    render(<RewardedApplicationOffer {...withoutChoice} />);

    expect(screen.queryByTestId('assisted-application-offer')).not.toBeInTheDocument();
    expect(releaseOptions().staged).toBe(false);
  });

  it('shows the paid choice at once when only a reload can hold the Offerwall, and reloads only on the free path', () => {
    mocks.status = 'released';
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(p.onReload).not.toHaveBeenCalled();
    expect(mocks.releaseHeldOfferwall).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(p.onReload).toHaveBeenCalledTimes(1);
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_reload' }),
    ]);
    // The resumed click goes straight to the Offerwall.
    expect(takeOfferwallResume('job-1')).toEqual({
      reason: 'already_released',
      gate_status: 'released',
      consent_state: 'granted',
      choice: 'free',
    });
  });

  it('never reloads when the visitor pays or closes the choice', () => {
    mocks.status = 'released';
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    fireEvent.click(screen.getByTestId('assisted-application-offer-paid'));
    fireEvent.click(screen.getByTestId('assisted-application-offer-close'));

    expect(p.paidChoice.onChoosePaid).toHaveBeenCalledTimes(1);
    expect(p.onDismiss).toHaveBeenCalledTimes(1);
    expect(p.onReload).not.toHaveBeenCalled();
  });

  it('reuses the Offerwall parked by a choice closed earlier on this page', () => {
    mocks.status = 'released';
    mocks.parked = document.createElement('div');
    const p = props();
    render(<RewardedApplicationOffer {...p} />);

    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(mocks.releaseHeldOfferwall).not.toHaveBeenCalled();
    expect(mocks.showParkedOfferwall).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(p.onReload).not.toHaveBeenCalled();
    expect(mocks.showParkedOfferwall).toHaveBeenCalledTimes(1);
    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_ready', gate_status: 'released' }),
    ]);
    expect(tracked('rewarded_offerwall_released')).toEqual([
      expect.objectContaining({ reason: 'parked_reuse' }),
    ]);
  });

  it('sends a resumed free click to the employer without a second paid offer when the Offerwall fails', async () => {
    const { paidChoice: _paidChoice, ...withoutChoice } = props();
    render(<RewardedApplicationOffer {...withoutChoice} resumed paidOfferSeen />);

    expect(screen.queryByTestId('assisted-application-offer')).not.toBeInTheDocument();
    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    expect(withoutChoice.onUnavailable).toHaveBeenCalledWith('offerwall_not_shown', { paidOfferShown: true });
  });

  it('counts no release when the gate refuses it', async () => {
    mocks.releaseHeldOfferwall.mockImplementation(() => Promise.resolve({ outcome: 'not_shown', reason: 'release_refused' }));
    await act(async () => {
      render(<RewardedApplicationOffer {...props()} />);
    });

    expect(tracked('rewarded_offerwall_released')).toEqual([]);
  });

  it('sends a confirmed blocker to the employer inside the free click, with no GPT request', async () => {
    const p = props();
    const onUnavailable = vi.fn();
    render(<RewardedApplicationOffer {...p} onUnavailable={onUnavailable} />);
    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'ad_blocked' });
    });
    // The verdict alone hands nothing off: the choice stays up.
    expect(screen.getByTestId('assisted-application-offer')).toBeInTheDocument();
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(tracked('rewarded_offerwall_not_shown')).toEqual([expect.objectContaining({ reason: 'ad_blocked' })]);

    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('ad_blocked', { paidOfferShown: true });
    expect(mocks.revealStagedOfferwall).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mock-google-rewarded')).not.toBeInTheDocument();
  });

  it('hands off at once when the blocker verdict arrives after the free click', async () => {
    const onUnavailable = vi.fn();
    render(<RewardedApplicationOffer {...props()} onUnavailable={onUnavailable} />);
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));
    expect(onUnavailable).not.toHaveBeenCalled();

    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'ad_blocked' });
    });

    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('ad_blocked', { paidOfferShown: true });
    expect(screen.queryByTestId('mock-google-rewarded')).not.toBeInTheDocument();
  });
});

// The board's own hand-off handlers, compiled from JobBoard.tsx (no test can
// render the whole board) and wired to the real offer: what navigates, and how
// many times the exit to the employer is counted.
const JOB_BOARD_SOURCE = readFileSync(resolvePath(process.cwd(), 'components/community/JobBoard.tsx'), 'utf-8');
const EMPLOYER_URL = 'https://employer.example/jobs/1';

const slice = (from: string, to: string) => {
  const start = JOB_BOARD_SOURCE.indexOf(from);
  const end = JOB_BOARD_SOURCE.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`JobBoard.tsx no longer holds ${from}`);
  return JOB_BOARD_SOURCE.slice(start, end);
};

function boardHandoff(options: {
  resumedJobId?: string | null;
  submissionLocked?: boolean;
  recoveryStatus?: 'idle' | 'checking' | 'pending';
} = {}) {
  const page = { open: vi.fn(), location: { assign: vi.fn() } };
  const trackJobApplyHandoff = vi.fn();
  const setRewardedApplicationJob = vi.fn();
  const assistedResumeJobRef = { current: options.resumedJobId ?? null };
  const invalidateAssistedCheckout = vi.fn(() => {
    assistedResumeJobRef.current = null;
    return true;
  });
  const sumUpPaymentSubmissionLockRef = { current: options.submissionLocked ?? false };
  const sumUpPaymentRecoveryStatusRef = { current: options.recoveryStatus ?? 'idle' as const };
  const deps = {
    window: page,
    buildReferralUrl: () => EMPLOYER_URL,
    Analytics: { trackJobApplicationStep: vi.fn(), trackJobApplyHandoff },
    trackAssistedApplicationEvent: mocks.trackAssistedApplicationEvent,
    assistedApplicationJobContext: () => ({ jobId: 'job-1' }),
    assistedApplicationVariant: 'rewarded_ad',
    createPublisherApplyEventId: () => 'emission-1',
    setAppliedJobId: vi.fn(),
    setAuthError: vi.fn(),
    t: (key: string) => key,
    rewardedApplicationJob: { id: 'job-1', slug: 'job-1' },
    rewardedApplicationOpenCardOnly: false,
    assistedResumeJobRef,
    sumUpPaymentSubmissionLockRef,
    sumUpPaymentRecoveryStatusRef,
    rewardedDirectHandoffReasonRef: { current: null },
    rewardedExitCountedRef: { current: false },
    setRewardedApplicationJob,
    watchNewTabOpened,
    hasTransientUserActivation,
    offerwallPaidFallbackEnabled: true,
    shouldOfferPaidFallback: () => true,
    invalidateAssistedCheckout,
    setAssistedOfferSource: vi.fn(),
    setAssistedApplicationJob: vi.fn(),
    ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  };
  const source = [
    slice('const redirectExternalApplication = async (', 'const handleAssistedExternal = () => {'),
    slice('const handleRewardedApplicationContinue = ', '// Only a fresh page load can hold the Offerwall'),
    slice('const handleRewardedApplicationUnavailable = (', '// «Candidatura spontanea»'),
  ].join('\n');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const handlers = new Function(...Object.keys(deps), `${outputText}
    return { onContinue: handleRewardedApplicationContinue, onUnavailable: handleRewardedApplicationUnavailable };`)(
    ...Object.values(deps),
  ) as { onContinue: () => Promise<boolean>; onUnavailable: (reason: string) => Promise<boolean | 'needs_click'> | undefined };
  const exits = () => tracked('external_apply_redirected');
  return {
    handlers,
    page,
    exits,
    trackJobApplyHandoff,
    setRewardedApplicationJob,
    assistedResumeJobRef,
    invalidateAssistedCheckout,
    sumUpPaymentSubmissionLockRef,
    sumUpPaymentRecoveryStatusRef,
    setAssistedApplicationJob: deps.setAssistedApplicationJob,
    setAssistedOfferSource: deps.setAssistedOfferSource,
  };
}

describe('RewardedApplicationOffer with the board hand-off — Offerwall not shown after the free click', () => {
  afterEach(() => setUserActivation(null));

  const freeClickThenTimeout = async (board: ReturnType<typeof boardHandoff>, activationAtTimeout: boolean) => {
    render(<RewardedApplicationOffer {...props()} {...board.handlers} />);
    setUserActivation(true);
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));
    // The appear timeout is 6 s: the click's activation (about 5 s) is gone.
    setUserActivation(activationAtTimeout);
    await act(async () => {
      settleRelease({ outcome: 'not_shown', reason: 'appear_timeout' });
    });
  };

  const clickOpenCard = () => {
    setUserActivation(true);
    fireEvent.click(screen.getByTestId('rewarded-application-handoff-open'));
  };

  it('asks for a click without leaving the page, and counts the exit on that click only', async () => {
    const board = boardHandoff();
    await freeClickThenTimeout(board, false);

    const card = screen.getByTestId('rewarded-application-handoff');
    expect(card).toHaveTextContent('Apri «Fisioterapista diplomato»');
    expect(card).toHaveTextContent('L’offerta si apre in una nuova scheda e questa pagina resta aperta.');
    expect(card).not.toHaveTextContent(/video|sbloccat/i);
    expect(board.page.open).not.toHaveBeenCalled();
    expect(board.page.location.assign).not.toHaveBeenCalled();
    expect(board.exits()).toEqual([]);
    expect(board.trackJobApplyHandoff).not.toHaveBeenCalled();
    expect(board.setRewardedApplicationJob).not.toHaveBeenCalled();

    clickOpenCard();
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });

    expect(board.page.open).toHaveBeenCalledExactlyOnceWith(EMPLOYER_URL, '_blank', 'noopener,noreferrer');
    expect(board.page.location.assign).not.toHaveBeenCalled();
    expect(board.exits()).toEqual([expect.objectContaining({
      surface: 'rewarded_application_inline_unavailable',
      handoff: 'direct_external',
      reason: 'offerwall_not_shown',
    })]);
    expect(board.trackJobApplyHandoff).toHaveBeenCalledTimes(1);
    expect(board.setRewardedApplicationJob).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('opens the new tab at once while the activation still holds', async () => {
    const board = boardHandoff();
    await freeClickThenTimeout(board, true);
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });

    expect(board.page.open).toHaveBeenCalledExactlyOnceWith(EMPLOYER_URL, '_blank', 'noopener,noreferrer');
    expect(board.page.location.assign).not.toHaveBeenCalled();
    expect(screen.queryByTestId('rewarded-application-handoff')).not.toBeInTheDocument();
    expect(board.exits()).toHaveLength(1);
    expect(board.trackJobApplyHandoff).toHaveBeenCalledTimes(1);
  });

  it('retries a blocked tab from the open card without counting the exit twice', async () => {
    const board = boardHandoff();
    await freeClickThenTimeout(board, true);
    // Nothing takes the foreground: the card comes back after the watch.
    await screen.findByTestId('rewarded-application-handoff', {}, { timeout: 4000 });

    clickOpenCard();

    expect(board.page.open).toHaveBeenCalledTimes(2);
    expect(board.exits()).toHaveLength(1);
    expect(board.trackJobApplyHandoff).toHaveBeenCalledTimes(1);
  });

  it('keeps the sign-in resume ID when an Offerwall failure switches to the paid fallback', () => {
    // The sign-in resume effect set this ref before the Offerwall reported its delayed failure.
    const board = boardHandoff({ resumedJobId: 'job-1' });

    expect(board.handlers.onUnavailable('offerwall_not_shown')).toBeUndefined();

    // invalidateAssistedCheckout clears the ref; the fallback restores the ID so its next checkout
    // remains the explicit order the candidate asked for before signing in.
    expect(board.invalidateAssistedCheckout).toHaveBeenCalledTimes(1);
    expect(board.assistedResumeJobRef.current).toBe('job-1');
    expect(board.setRewardedApplicationJob).toHaveBeenCalledExactlyOnceWith(null);
    expect(board.setAssistedOfferSource).toHaveBeenCalledExactlyOnceWith('offerwall_fallback');
    expect(board.setAssistedApplicationJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'job-1' }),
    );
  });

  it('does not clear or replace an uncertain payment when the Offerwall reports unavailable', () => {
    const board = boardHandoff({
      resumedJobId: 'job-1',
      submissionLocked: true,
      recoveryStatus: 'pending',
    });

    expect(board.handlers.onUnavailable('offerwall_not_shown')).toBeUndefined();

    expect(board.invalidateAssistedCheckout).not.toHaveBeenCalled();
    expect(board.assistedResumeJobRef.current).toBe('job-1');
    expect(board.setAssistedApplicationJob).not.toHaveBeenCalled();
  });
});

describe('RewardedApplicationOffer — the paid choice closed with neither path taken', () => {
  const dismissed = () => tracked('assisted_application_choice_dismissed');

  it.each([
    ['its X', () => fireEvent.click(screen.getByTestId('assisted-application-offer-close'))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('is reported once when closed from %s', (_label, close) => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);
    close();
    close();

    expect(dismissed()).toEqual([
      expect.objectContaining({ variant: 'rewarded_ad', jobId: 'job-1', trigger: 'candidate_click', gate_status: 'held' }),
    ]);
    expect(p.onDismiss).toHaveBeenCalledTimes(2);
    expect(p.onDismiss).toHaveBeenCalledWith(true);
  });

  it('is reported once when closed from the backdrop', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    const p = props();
    render(<RewardedApplicationOffer {...p} />);
    // Past the grace that swallows the second click of a double click.
    clock.mockReturnValue(5_000);
    fireEvent.click(screen.getByTestId('assisted-application-offer'));
    clock.mockRestore();

    expect(p.onDismiss).toHaveBeenCalledExactlyOnceWith(true);
    expect(dismissed()).toHaveLength(1);
  });

  it('carries the single-screen trigger', () => {
    render(<RewardedApplicationOffer {...props()} paidChoice={{ onChoosePaid: vi.fn(), unifiedCheckout: true }} />);
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(dismissed()).toEqual([expect.objectContaining({ trigger: 'offerwall_first_unified' })]);
  });

  it('is not reported once the visitor asked to pay', () => {
    let chosen = false;
    const p = props();
    render(<RewardedApplicationOffer {...p} paidChoice={{ onChoosePaid: () => { chosen = true; } }} paidChosen={() => chosen} />);
    fireEvent.click(screen.getByTestId('assisted-application-offer-paid'));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(p.onDismiss).toHaveBeenCalledExactlyOnceWith(true);
    expect(dismissed()).toEqual([]);
  });

  it('is not reported when the free path was taken', () => {
    const p = props();
    render(<RewardedApplicationOffer {...p} />);
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(dismissed()).toEqual([]);
    expect(p.onDismiss).not.toHaveBeenCalledWith(true);
  });

  it('sends the free click after a timed-out release straight to the employer, with no reload', () => {
    rememberOfferwallTimeout(true, 'job-1');
    mocks.status = 'released';
    const p = props();
    render(<RewardedApplicationOffer {...p} />);
    fireEvent.click(screen.getByTestId('assisted-application-offer-external'));

    expect(p.onReload).not.toHaveBeenCalled();
    expect(p.onUnavailable).toHaveBeenCalledExactlyOnceWith('offerwall_timed_out_before', { paidOfferShown: true });
    expect(tracked('assisted_application_choose_external')).toEqual([
      expect.objectContaining({ reason: 'offerwall_unavailable' }),
    ]);
    expect(dismissed()).toEqual([]);
  });
});
