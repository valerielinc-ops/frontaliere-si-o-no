/**
 * One tap on the served apply link, one action: the real job view (JobBoard) takes over from the
 * served offer and answers the tap made during the session check, whatever the apply path of the
 * visitor and however long the check took.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ outsideExperiment: false, killSwitch: false }));

vi.mock('@/services/botPatterns', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/botPatterns')>()),
  isLikelyBot: () => state.outsideExperiment,
}));
vi.mock('@/hooks/useKillSwitches', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/hooks/useKillSwitches')>();
  return { ...original, useKillSwitches: () => ({ ...original.useKillSwitches(), rewardedApplicationAd: state.killSwitch }) };
});
vi.mock('@/services/assistedApplicationExperiment', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/assistedApplicationExperiment')>();
  return {
    ...original,
    trackAssistedApplicationEvent: vi.fn(original.trackAssistedApplicationEvent),
    useAssistedApplicationLayoutVariant: () => ({ ...original.useAssistedApplicationLayoutVariant(false), ready: true }),
    useAssistedApplicationPriceVariant: () => ({ ...original.useAssistedApplicationPriceVariant(false), ready: true }),
  };
});
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));
vi.mock('@/services/applicationIntentService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordApplicationIntent: vi.fn(async () => true),
}));

const job = vi.hoisted(() => ({
  id: 'job-fixture-1',
  slug: 'addetto-logistica-esempio-mendrisio-1',
  slugByLocale: { it: 'addetto-logistica-esempio-mendrisio-1' },
  title: 'Addetto logistica',
  titleByLocale: { it: 'Addetto logistica' },
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: 'https://jobs.example.ch/addetto-1',
  description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
  category: 'logistics',
  postedDate: new Date().toISOString().slice(0, 10),
  crawledAt: new Date().toISOString(),
}));
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...job }]),
  fetchAllJobs: vi.fn(async () => [{ ...job }]),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { StaticPageFrameProvider } from '@/components/shared/StaticPageFrame';
import { NavigationContext } from '@/services/NavigationContext';
import { dropHeldApplyTap, HELD_APPLY_MAX_MS } from '@/services/heldApplyTap';
import { trackAssistedApplicationEvent } from '@/services/assistedApplicationExperiment';
import { grantRewardedApplicationAccess } from '@/services/rewardedApplicationAccess';
import type { StaticPageFrame } from '@/services/staticPageFrame';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const servedLink = () => document.querySelector<HTMLElement>('[data-static-page="view"] a.mab-cta');
const openCard = () => screen.queryByTestId('rewarded-application-handoff');
const opened = vi.fn();
let scrolledToGate = 0;

/** The browser: a new tab takes the foreground, unless its popup blocker says no. */
function browser({ isActive, blocks = false }: { isActive: boolean | undefined; blocks?: boolean }) {
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    value: isActive === undefined ? undefined : { isActive },
  });
  vi.stubGlobal('open', vi.fn((url: string) => {
    if (!blocks) {
      opened(url);
      window.dispatchEvent(new Event('blur'));
    }
    return null;
  }));
}

function servedOffer(): StaticPageFrame {
  const section = document.createElement('section');
  section.innerHTML = '<h1>Addetto logistica</h1><a class="mab-cta" href="https://jobs.example.ch/addetto-1">Vai alla candidatura</a>';
  return { kind: 'job-detail', paths: [], heading: null, view: { nodes: [section], className: '' }, body: null, bodyAfterView: null };
}

/** Lands on the offer while the session is being checked, and taps the served link. */
async function tapServedLink(deadlineOnly = false) {
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${job.slug}/`);
  const frame = servedOffer();
  const tree = (session: { authLoading: boolean; isLoggedIn: boolean }) => (
    <NavigationContext.Provider value={navigation}>
      <StaticPageFrameProvider value={frame}>
        <JobBoard initialJobSlug={job.slug} authUser={null} {...session} />
      </StaticPageFrameProvider>
    </NavigationContext.Provider>
  );
  const view = render(tree({ authLoading: true, isLoggedIn: false }));
  await waitFor(() => expect(servedLink()).not.toBeNull(), { timeout: 8000 });
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  if (deadlineOnly) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  act(() => { servedLink()!.dispatchEvent(click); });
  expect(click.defaultPrevented).toBe(true);
  const show = async (session: { authLoading: boolean; isLoggedIn: boolean }) => {
    view.rerender(tree(session));
    await act(async () => { await Promise.resolve(); });
  };
  return { decide: (isLoggedIn: boolean) => show({ authLoading: false, isLoggedIn }) };
}

const pressOpenCard = async () => {
  await waitFor(() => expect(openCard()).not.toBeNull(), { timeout: 8000 });
  expect(opened).not.toHaveBeenCalled();
  browser({ isActive: true });
  fireEvent.click(screen.getByTestId('rewarded-application-handoff-open'));
  await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  opened.mockReset();
  vi.mocked(trackAssistedApplicationEvent).mockClear();
  scrolledToGate = 0;
  Object.assign(state, { outsideExperiment: false, killSwitch: false });
  HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Element.prototype.scrollIntoView = function record(this: Element) { if (this.id === 'job-auth-gate') scrolledToGate += 1; };
});
afterEach(() => {
  cleanup();
  dropHeldApplyTap();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'userActivation');
});

/** The paths on which "Candidati" goes straight to the employer. */
const PATHS = [
  ['with the reward access', 'rewarded_application_entitlement', () => { grantRewardedApplicationAccess(); }],
  ['with the rewarded ad switched off', 'job_board_apply', () => { state.killSwitch = true; }],
  ['outside the experiment', 'job_board_apply', () => { state.outsideExperiment = true; }],
] as const;

describe.each(PATHS)('one tap on the served apply link, %s', (_name, surface, prepare) => {
  beforeEach(() => prepare());
  // Opened at once, from the card, or from the card after a blocked tab: one exit, one count.
  afterEach(() => {
    const exits = vi.mocked(trackAssistedApplicationEvent).mock.calls.filter(([name]) => name === 'external_apply_redirected');
    expect(exits.map(([, detail]) => (detail as { surface?: string }).surface)).toEqual([surface]);
  });

  it('opens the employer once while the browser still allows a new tab', async () => {
    browser({ isActive: true });
    const { decide } = await tapServedLink();
    await decide(true);
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(opened.mock.calls[0][0]).toContain('https://jobs.example.ch/addetto-1');
    await decide(true);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(openCard()).toBeNull();
  });

  it('shows the "open" card when the tap is too old for a new tab', async () => {
    browser({ isActive: false });
    const { decide } = await tapServedLink();
    await decide(true);
    await pressOpenCard();
  });

  it('shows the "open" card when the browser blocks the new tab without saying so', async () => {
    browser({ isActive: undefined, blocks: true });
    const { decide } = await tapServedLink();
    await decide(true);
    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1));
    await pressOpenCard();
  });
});

describe('one tap on the served apply link', () => {
  it('brings the access form on screen, once, without access', async () => {
    browser({ isActive: true });
    const { decide } = await tapServedLink();
    await decide(false);
    expect(scrolledToGate).toBe(1);
    await decide(false);
    expect(scrolledToGate).toBe(1);
    expect(opened).not.toHaveBeenCalled();
    expect(openCard()).toBeNull();
  });

  it('asks for the offer once when the ad comes first', async () => {
    browser({ isActive: true });
    const { decide } = await tapServedLink();
    await decide(true);
    await decide(true);
    const steps = vi.mocked(trackAssistedApplicationEvent).mock.calls.map(([name]) => name);
    expect(steps.filter((name) => name === 'rewarded_application_offer_requested')).toHaveLength(1);
    // No ad on this host: the offer itself sends to the employer, once.
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  });

  // Last: past the deadline the served link of this document works by itself again.
  it('is answered however late the session check ends', async () => {
    grantRewardedApplicationAccess();
    browser({ isActive: false });
    const { decide } = await tapServedLink(true);
    act(() => { vi.advanceTimersByTime(HELD_APPLY_MAX_MS + 1000); });
    expect(servedLink()!.hasAttribute('aria-busy')).toBe(false);
    vi.useRealTimers();
    await decide(true);
    await pressOpenCard();
  });
});
