/**
 * Opening an ad on a page view whose Offerwall is spent is a real page load, and
 * the list comes back as it was (services/jobPageNavigation.ts). The HEAD probe
 * and the gate are real; only the last step (`location.assign`, which jsdom
 * cannot replace) is observed on the module.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

// The real module: the global mock misses exports the detail view reads.
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));

const leaveForJobPage = vi.hoisted(() => vi.fn());
vi.mock('@/services/jobPageNavigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobPageNavigation')>()),
  leaveForJobPage,
}));

const pool = vi.hoisted(() => {
  const make = (n: number) => ({
    id: `job-fixture-${n}`,
    slug: `addetto-logistica-esempio-mendrisio-${n}`,
    slugByLocale: { it: `addetto-logistica-esempio-mendrisio-${n}` },
    title: `Addetto logistica ${n}`,
    titleByLocale: { it: `Addetto logistica ${n}` },
    company: 'Esempio Logistica SA',
    companyKey: 'esempio-logistica',
    location: 'Mendrisio',
    addressLocality: 'Mendrisio',
    canton: 'TI',
    url: `https://jobs.example.ch/addetto-${n}`,
    description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
    descriptionByLocale: { it: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.' },
    category: 'logistics',
    postedDate: new Date().toISOString().slice(0, 10),
    crawledAt: new Date().toISOString(),
  });
  return { jobs: Array.from({ length: 25 }, (_, index) => make(index + 1)) };
});

vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchAllJobs: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const LIST = '/cerca-lavoro-ticino/';
const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const gateWindow = window as Window & { __ftOfferwallGate?: { state: string; release?: () => boolean } };
const fetchMock = vi.fn();
const scrollTo = vi.fn();
let pageExists = true;

// Suspense as in App: the detail view reaches lazy components.
function board(onJobRouteChange: (slug?: string, canton?: string) => void, initialJobSlug?: string) {
  return (
    <NavigationContext.Provider value={navigation}>
      <React.Suspense fallback={null}>
        <JobBoard
          initialJobSlug={initialJobSlug}
          initialFilterCanton="TI"
          authLoading={false}
          isLoggedIn={false}
          authUser={null}
          onJobRouteChange={onJobRouteChange}
        />
      </React.Suspense>
    </NavigationContext.Provider>
  );
}

const cardLinks = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLAnchorElement>('article a[href*="addetto-logistica-esempio"]')];

async function renderList() {
  const onJobRouteChange = vi.fn();
  const view = render(board(onJobRouteChange));
  await waitFor(() => expect(cardLinks(view.container).length).toBeGreaterThan(0), { timeout: 8000 });
  return { ...view, onJobRouteChange };
}

const headCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'HEAD');

const snapshot = (over: Record<string, unknown> = {}) => ({
  listUrl: LIST,
  page: 2,
  mobileJobLimit: 22,
  scrollY: 640,
  query: 'addetto',
  category: 'all',
  contract: 'all',
  company: 'all',
  dateRange: 'all',
  location: 'all',
  sector: 'all',
  newOnly: false,
  sinceLastVisitOnly: false,
  savedOnly: false,
  jobPaths: [],
  at: Date.now(),
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  leaveForJobPage.mockReset();
  pageExists = true;
  // Access already granted by email: Candidati would open the rewarded offer.
  localStorage.setItem('frontaliere_job_email_access', 'reader@example.test');
  localStorage.setItem('frontaliere_ads_consent', 'granted');
  window.history.replaceState({}, '', LIST);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => ({
    ok: init?.method === 'HEAD' ? pageExists : false,
    url: init?.method === 'HEAD' ? String(url) : '',
    status: pageExists ? 200 : 404,
    json: async () => ({}),
    text: async () => '',
    headers: new Headers(),
  }));
  vi.stubGlobal('fetch', fetchMock);
  scrollTo.mockReset();
  vi.stubGlobal('scrollTo', scrollTo);
});
afterEach(() => {
  cleanup();
  // The scroll restore retries for 2 s until the visitor acts: jsdom never
  // scrolls, so without this it would run into the next test.
  window.dispatchEvent(new Event('keydown'));
  delete gateWindow.__ftOfferwallGate;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a click on an ad in the list', () => {
  it('loads the card href when the Offerwall of this page view is spent', async () => {
    gateWindow.__ftOfferwallGate = { state: 'released' };
    const { container, onJobRouteChange } = await renderList();
    const link = cardLinks(container)[0];
    fireEvent.click(link);
    await waitFor(() => expect(leaveForJobPage).toHaveBeenCalledTimes(1));
    const [href, view] = leaveForJobPage.mock.calls[0];
    expect(href).toBe(link.getAttribute('href'));
    expect(view).toMatchObject({ listUrl: LIST, page: 1, query: '' });
    expect(headCalls()).toHaveLength(1);
    expect(onJobRouteChange).not.toHaveBeenCalled();
  });

  it('stays in the SPA while the Offerwall is held', async () => {
    gateWindow.__ftOfferwallGate = { state: 'held', release: () => true };
    const { container, onJobRouteChange } = await renderList();
    fireEvent.click(cardLinks(container)[0]);
    await waitFor(() => expect(onJobRouteChange).toHaveBeenCalledTimes(1));
    expect(leaveForJobPage).not.toHaveBeenCalled();
    expect(headCalls()).toHaveLength(0);
  });

  it('stays in the SPA for an ad whose page is not published yet', async () => {
    gateWindow.__ftOfferwallGate = { state: 'released' };
    pageExists = false;
    const { container, onJobRouteChange } = await renderList();
    fireEvent.click(cardLinks(container)[0]);
    await waitFor(() => expect(onJobRouteChange).toHaveBeenCalledTimes(1));
    expect(leaveForJobPage).not.toHaveBeenCalled();
  });
});

describe('coming back to the list', () => {
  const currentPage = (container: HTMLElement) =>
    container.querySelector('[aria-current="page"]')?.textContent?.trim();

  async function expectRestored(container: HTMLElement) {
    await waitFor(() => expect(currentPage(container)).toBe('2'), { timeout: 8000 });
    expect(screen.queryAllByDisplayValue('addetto').length).toBeGreaterThan(0);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' }));
    expect(new URLSearchParams(window.location.search).get('page')).toBe('2');
  }

  it('puts page, search and position back after the back button loads the list again', async () => {
    sessionStorage.setItem('frontaliere_job_list_return_v1', JSON.stringify(snapshot()));
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'back_forward', name: new URL(LIST, window.location.origin).href } as unknown as PerformanceEntry,
    ]);
    const { container } = await renderList();
    await expectRestored(container);
  });

  it('puts them back on "back to the jobs" from the ad reached with a page load', async () => {
    const slug = pool.jobs[0].slug;
    const jobPath = `${LIST}${slug}/`;
    sessionStorage.setItem('frontaliere_job_list_return_v1', JSON.stringify(snapshot({ jobPaths: [jobPath.slice(0, -1)] })));
    window.history.replaceState({}, '', jobPath);
    const onJobRouteChange = vi.fn();
    const view = render(board(onJobRouteChange, slug));
    await waitFor(() => expect(view.container.querySelector('h1')).not.toBeNull(), { timeout: 8000 });
    window.history.replaceState({}, '', LIST);
    view.rerender(board(onJobRouteChange));
    await expectRestored(view.container);
  });

  it('leaves a list opened afresh alone', async () => {
    sessionStorage.setItem('frontaliere_job_list_return_v1', JSON.stringify(snapshot()));
    const { container } = await renderList();
    expect(currentPage(container)).toBe('1');
    expect(scrollTo).not.toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    expect(screen.queryByDisplayValue('addetto')).toBeNull();
  });
});
