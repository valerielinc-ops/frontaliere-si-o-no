// @vitest-environment jsdom
/**
 * An ad opened from the first page while the full catalogue is still being
 * committed. The catalogue is a transition: until it lands, React applies again
 * at every render the updates queued after it, job-detail among them. The list
 * must come out of each of those renders as the same object, or the effects that
 * read it set state again and the page redraws itself without a pause.
 */
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => <div />,
}));
vi.mock('@/components/community/JobAlertSection', () => ({ default: () => null }));
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));
vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  saveAuthJobContext: vi.fn(),
}));

const estimate = vi.hoisted(() => ({ calls: [] as Array<[number, number]> }));
vi.mock('@/services/jobNetEstimate', () => ({
  estimateJobNetSalary: (min: number, max: number) => {
    estimate.calls.push([min, max]);
    return { frontaliere: { min: 4000, max: null }, resident: { min: 4500, max: null }, salaryMin: min, salaryMax: max || null };
  },
}));

type Row = Record<string, unknown> & { id: string };
const server = vi.hoisted(() => ({
  catalogue: null as null | ((rows: unknown[]) => void),
  detail: null as null | ((found: object) => void),
}));
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(() => new Promise((resolve) => { server.catalogue = resolve; })),
  fetchAllJobs: vi.fn(async () => []),
  fetchJobDetailData: vi.fn(() => new Promise((resolve) => { server.detail = resolve; })),
}));

// Called by the board with its live list at every render. Here it records each
// committed list, and suspends the render that has the catalogue in it: that is
// what keeps the transition pending for as long as the test needs.
const CATALOGUE_ONLY = 'job-fixture-catalogue-only';
const board = vi.hoisted(() => ({
  lists: [] as Row[][],
  held: 0,
  gate: { promise: Promise.resolve(), open: () => {} },
}));
vi.mock('@/hooks/useSelectedJobChurnProbe', async () => {
  const { use, useEffect } = await import('react');
  return {
    useSelectedJobChurnProbe: (_selected: unknown, jobs: Row[]) => {
      useEffect(() => { board.lists.push(jobs); }, [jobs]);
      if (jobs.some((job) => job.id === CATALOGUE_ONLY)) {
        board.held += 1;
        use(board.gate.promise);
      }
    },
  };
});

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const reader = { uid: 'fixture-user', email: 'lettore@example.com' } as never;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** The ad's description in the last list the board committed. */
const openedDescription = (id: string) => board.lists.at(-1)?.find((job) => job.id === id)?.description;
const DETAIL_TEXT = 'Turni del mattino, patentino per il muletto e controllo delle consegne in uscita.';

function row(id: string, extra: Record<string, unknown> = {}): Row {
  const slug = `addetto-logistica-esempio-mendrisio-${id}`;
  return {
    id,
    slug,
    slugByLocale: { it: slug },
    title: `Addetto logistica ${id}`,
    company: 'Esempio Logistica SA',
    companyKey: 'esempio-logistica',
    location: 'Mendrisio',
    addressLocality: 'Mendrisio',
    canton: 'TI',
    url: `https://jobs.example.ch/${id}`,
    category: 'logistics',
    postedDate: new Date().toISOString().slice(0, 10),
    crawledAt: new Date().toISOString(),
    ...extra,
  };
}

/** The ad on screen with its job-detail, and the catalogue commit still pending behind it. */
async function openAdUnderPendingCatalogue(ad: Row, detail: object) {
  const body = JSON.stringify([ad]);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const found = String(input).includes('jobs-it-index-first.json');
    return {
      ok: found, status: found ? 200 : 404, url: '', headers: new Headers(),
      json: async () => JSON.parse(found ? body : '{}'), text: async () => (found ? body : '{}'),
      arrayBuffer: async () => new TextEncoder().encode(found ? body : '{}').buffer,
    };
  }));
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${ad.slug}/`);
  const page = (onPostJob: () => void) => (
    <NavigationContext.Provider value={navigation}>
      <React.Suspense fallback={null}>
        <JobBoard initialJobSlug={String(ad.slug)} initialFilterCanton="TI" authLoading={false} isLoggedIn authUser={reader} onPostJob={onPostJob} />
      </React.Suspense>
    </NavigationContext.Provider>
  );
  const view = render(page(() => {}));
  await waitFor(() => expect(view.container.querySelector('[data-job-detail-content]')).not.toBeNull(), { timeout: 8000 });
  await waitFor(() => expect(server.catalogue && server.detail).toBeTruthy(), { timeout: 8000 });

  server.catalogue!([ad, row(CATALOGUE_ONLY)]);
  await waitFor(() => expect(board.held).toBeGreaterThan(0), { timeout: 8000 });
  server.detail!(detail);
  await waitFor(() => expect(openedDescription(ad.id)).toBe(DETAIL_TEXT), { timeout: 8000 });
  return { ...view, redraw: () => act(async () => { view.rerender(page(() => {})); }) };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  estimate.calls = [];
  server.catalogue = null;
  server.detail = null;
  board.lists = [];
  board.held = 0;
  let open = () => {};
  const promise = new Promise<void>((done) => { open = done; });
  board.gate = { promise, open };
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('requestIdleCallback', (run: () => void) => window.setTimeout(run, 0));
  vi.stubGlobal('cancelIdleCallback', (handle: number) => window.clearTimeout(handle));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ad open while the catalogue commit is pending', () => {
  it('keeps one job list, whether the page is left alone or redrawn', async () => {
    const view = await openAdUnderPendingCatalogue(row('job-fixture-no-salary'), { description: DETAIL_TEXT });
    await pause(500);

    board.lists = [];
    await pause(1000);
    expect.soft(board.lists.length, 'list changes with nobody touching the page').toBe(0);

    board.lists = [];
    for (let i = 0; i < 20; i += 1) await view.redraw();
    expect.soft(board.lists.length, 'list changes over 20 redraws').toBe(0);

    // The catalogue lands: the list changes once more, with job-detail still in it.
    board.lists = [];
    await act(async () => { board.gate.open(); });
    await waitFor(() => expect(board.lists.length).toBeGreaterThan(0), { timeout: 8000 });
    await pause(300);
    expect(board.lists).toHaveLength(1);
    expect(board.lists[0].map((job) => job.id).sort()).toEqual([CATALOGUE_ONLY, 'job-fixture-no-salary']);
    expect(openedDescription('job-fixture-no-salary')).toBe(DETAIL_TEXT);
  }, 40_000);

  it('computes the net salary once per salary, not once per version of the ad', async () => {
    const view = await openAdUnderPendingCatalogue(
      row('job-fixture-with-salary', { salaryMin: 60000, salaryMax: 70000, currency: 'CHF' }),
      { description: DETAIL_TEXT, salaryMax: 72000 },
    );
    await waitFor(() => expect(estimate.calls.at(-1)).toEqual([60000, 72000]), { timeout: 8000 });
    for (let i = 0; i < 20; i += 1) await view.redraw();
    await pause(500);
    // The first page's range, then the one job-detail corrected.
    expect(estimate.calls).toEqual([[60000, 70000], [60000, 72000]]);
    await waitFor(() => expect(view.container.querySelector('a[href*="reddito=72000"]')).not.toBeNull());
  }, 40_000);
});
