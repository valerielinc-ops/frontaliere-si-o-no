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
  return { row, detail, answer: null as null | (() => void) };
});
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...fixture.row }]),
  fetchAllJobs: vi.fn(async () => [{ ...fixture.row }]),
  fetchJobDetailData: vi.fn(() => new Promise((resolve) => { fixture.answer = () => resolve({ ...fixture.detail }); })),
}));

import JobBoard from '@/components/community/JobBoard';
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

describe('«Candidati» on a job from the compact catalogue', () => {
  it('holds the tap until job-detail brings the address', async () => {
    window.history.replaceState({}, '', `/cerca-lavoro-ticino/${fixture.row.slug}/`);
    const view = render(
      <NavigationContext.Provider value={navigation}>
        <JobBoard initialJobSlug={fixture.row.slug} authLoading={false} isLoggedIn authUser={null} />
      </NavigationContext.Provider>,
    );
    const applyButton = () => [...view.container.querySelectorAll('button')]
      .find((button) => /candidat|apply/i.test(button.textContent || ''));
    await waitFor(() => expect(applyButton()).toBeDefined(), { timeout: 8000 });
    await waitFor(() => expect(fixture.answer).not.toBeNull(), { timeout: 8000 });

    fireEvent.click(applyButton()!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(opened).not.toHaveBeenCalled();

    fixture.answer!();
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1), { timeout: 8000 });
    expect(opened.mock.calls[0][0]).toContain('https://apply.example.ch/addetto-1/form');
  }, 30_000);
});
