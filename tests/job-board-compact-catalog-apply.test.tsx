/**
 * A job opened from the compact catalogue carries no application address: it
 * comes with job-detail, and «Candidati» waits for it instead of opening an
 * empty or guessed link.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/botPatterns', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/botPatterns')>()),
  isLikelyBot: () => true,
}));
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));
vi.mock('@/services/jobApplicationJourney', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/jobApplicationJourney')>();
  return { ...actual, recordJobJourneyStep: vi.fn(actual.recordJobJourneyStep) };
});
vi.mock('@/services/applicationIntentService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordApplicationIntent: vi.fn(async () => true),
}));

const fixture = vi.hoisted(() => {
  const row = {
    id: 'job-fixture-compact-1',
    slug: 'addetto-logistica-esempio-mendrisio-1',
    title: 'Addetto logistica',
    company: 'Esempio Logistica SA',
    companyKey: 'esempio-logistica',
    location: 'Mendrisio',
    canton: 'TI',
    category: 'logistics',
    postedDate: new Date().toISOString().slice(0, 10),
    crawledAt: new Date().toISOString(),
    addressInDetail: true,
  };
  const detail = {
    description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
    url: 'https://jobs.example.ch/addetto-1',
    applyUrl: 'https://apply.example.ch/addetto-1/form',
  };
  return { row, detail, answer: null as null | ((found?: object) => void) };
});
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...fixture.row }]),
  fetchAllJobs: vi.fn(async () => [{ ...fixture.row }]),
  fetchJobDetailData: vi.fn(() => new Promise((resolve) => {
    fixture.answer = (found = fixture.detail) => resolve({ ...found });
  })),
}));

import JobBoard from '@/components/community/JobBoard';
import { recordJobJourneyStep } from '@/services/jobApplicationJourney';
import { HELD_APPLY_MAX_MS } from '@/services/heldApplyTap';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const opened = vi.fn();

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  opened.mockReset();
  vi.stubGlobal('open', vi.fn((url: string) => {
    opened(url);
    window.dispatchEvent(new Event('blur'));
    return null;
  }));
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: true } });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'userActivation');
});

/** The job page as opened from the list, with job-detail still on its way. */
const openRow = async (id: string) => {
  // A row per test: an answered job-detail stays cached for the whole tab.
  const slug = `addetto-logistica-esempio-mendrisio-${id}`;
  Object.assign(fixture.row, { id: `job-fixture-compact-${id}`, slug });
  fixture.answer = null;
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${slug}/`);
  const view = render(
    <NavigationContext.Provider value={navigation}>
      <JobBoard initialJobSlug={slug} authLoading={false} isLoggedIn authUser={null} />
    </NavigationContext.Provider>,
  );
  const applyButton = () => [...view.container.querySelectorAll('button')]
    .find((button) => /candidat|apply/i.test(button.textContent || ''));
  await waitFor(() => expect(applyButton()).toBeDefined(), { timeout: 8000 });
  await waitFor(() => expect(fixture.answer).not.toBeNull(), { timeout: 8000 });
  return applyButton()!;
};

/** jsdom does not navigate: record the reload instead. */
const stubReload = () => {
  const reload = vi.fn();
  const location = window.location;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...location, reload } });
  return { reload, restore: () => Object.defineProperty(window, 'location', { configurable: true, value: location }) };
};

describe('«Candidati» on a job from the compact catalogue', () => {
  it('holds the tap, showing it, until job-detail brings the address', async () => {
    const button = await openRow('1');

    fireEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(opened).not.toHaveBeenCalled();
    expect(button.getAttribute('aria-busy')).toBe('true');

    fixture.answer!();
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect(opened.mock.calls[0][0]).toContain('https://apply.example.ch/addetto-1/form');
    expect(button.getAttribute('aria-busy')).toBeNull();
  }, 30_000);

  it.each([
    ['job-detail fails', '2', async () => { fixture.answer!({}); }],
    ['job-detail never answers', '3', async () => { await vi.advanceTimersByTimeAsync(HELD_APPLY_MAX_MS); }],
  ])('counts the failed hand-off and reloads the served page when %s', async (_name, id, fail) => {
    const button = await openRow(id);
    vi.mocked(recordJobJourneyStep).mockClear();
    const { reload, restore } = stubReload();
    try {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.click(button);
      await fail();
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 8000 });
      expect(vi.mocked(recordJobJourneyStep).mock.calls.map((call) => call[1])).toContain('handoff_error');
      expect(opened).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      restore();
    }
  }, 30_000);
});
