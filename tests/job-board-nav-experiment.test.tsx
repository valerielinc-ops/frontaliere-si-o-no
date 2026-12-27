/**
 * nav-v1 on the job surfaces: off = the in-app navigation; `document` arm = a
 * job link is left to the browser when its page is published, and the list
 * comes back as it was. The navigation itself is jsdom's to refuse.
 */
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

// The real module: the global mock misses exports the detail view reads.
vi.mock('@/services/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/analytics')>();
  return {
    ...actual,
    // Firebase never loads here: say that events could leave with the page.
    Analytics: { ...actual.Analytics, canLeaveDocument: () => true },
  };
});

const rc = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock('@/services/firebase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/firebase')>();
  return {
    ...actual,
    getConfigValue: vi.fn(async (key: string) => (key.startsWith('ADS_NAV_') ? rc.values[key] ?? '' : actual.getConfigValue(key))),
  };
});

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
  return { jobs: Array.from({ length: 8 }, (_, index) => make(index + 1)) };
});

const loadRuntime = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/hooks/useJobDetailRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useJobDetailRuntime')>()),
  // Only the board's own preload goes through this export.
  loadJobDetailRuntime: loadRuntime,
}));

vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchAllJobs: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import JobExpiredView from '@/components/community/JobExpiredView';
import JobOrphanView from '@/components/community/JobOrphanView';
import { NavigationContext } from '@/services/NavigationContext';
import { resetNavExperimentForTests } from '@/services/navExperiment';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const LIST = '/cerca-lavoro-ticino/';
const PARKED_KEY = 'frontaliere_job_list_return_v1';
const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const fetchMock = vi.fn();
const scrollTo = vi.fn();
let pageExists = true;
/** False = the links are observed but never scrolled into view. */
let linksInView = true;

class InView {
  constructor(private readonly callback: (entries: unknown[], self: InView) => void) {}
  observe(target: Element) { if (linksInView) this.callback([{ isIntersecting: true, target }], this); }
  unobserve() {}
  disconnect() {}
}

function board(onJobRouteChange: (slug?: string, canton?: string) => void, initialJobSlug?: string, loggedIn = false) {
  return (
    <NavigationContext.Provider value={navigation}>
      <React.Suspense fallback={null}>
        <JobBoard
          initialJobSlug={initialJobSlug}
          initialFilterCanton="TI"
          authLoading={false}
          isLoggedIn={loggedIn}
          authUser={null}
          onJobRouteChange={onJobRouteChange}
        />
      </React.Suspense>
    </NavigationContext.Provider>
  );
}

const jobLinks = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLAnchorElement>('article a[href*="addetto-logistica-esempio"]')];
const headCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'HEAD');
const parked = () => JSON.parse(sessionStorage.getItem(PARKED_KEY) ?? 'null');

async function renderList() {
  const onJobRouteChange = vi.fn();
  const view = render(board(onJobRouteChange));
  await waitFor(() => expect(jobLinks(view.container).length).toBeGreaterThan(0), { timeout: 8000 });
  return { ...view, onJobRouteChange };
}

/** The `document` arm is ready once the links in view have been asked about. */
async function renderDocumentList() {
  rc.values = { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"document":100}' };
  const view = await renderList();
  await waitFor(() => expect(headCalls().length).toBeGreaterThan(0), { timeout: 8000 });
  await Promise.resolve();
  return view;
}

/** `false` when the app took the click over (preventDefault). */
const tap = (link: HTMLAnchorElement, init?: MouseEventInit) => fireEvent.click(link, init);

beforeEach(() => {
  resetNavExperimentForTests();
  localStorage.clear();
  sessionStorage.clear();
  leaveForJobPage.mockReset();
  loadRuntime.mockClear();
  rc.values = {};
  pageExists = true;
  linksInView = true;
  localStorage.setItem('frontaliere_job_email_access', 'reader@example.test');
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
  vi.stubGlobal('IntersectionObserver', InView);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1');
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: query === '(max-width: 767px)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }) as unknown as MediaQueryList);
});
afterEach(() => {
  cleanup();
  // Stops the scroll restore that would otherwise run into the next test.
  window.dispatchEvent(new Event('keydown'));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('test off', () => {
  it.each([
    ['nothing in Remote Config', {}],
    ['the control arm', { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"control":100}' }],
  ])('keeps the in-app navigation with %s', async (_case, values) => {
    rc.values = values;
    const { container, onJobRouteChange } = await renderList();
    expect(tap(jobLinks(container)[0])).toBe(false);
    await waitFor(() => expect(onJobRouteChange).toHaveBeenCalledTimes(1));
    expect(headCalls()).toHaveLength(0);
    expect(parked()).toBeNull();
    expect(leaveForJobPage).not.toHaveBeenCalled();
    expect(loadRuntime).toHaveBeenCalledTimes(1);
  });
});

describe('`document` arm, list', () => {
  it('leaves a published ad to the browser and keeps the list', async () => {
    window.history.replaceState({}, '', `${LIST}?q=addetto`);
    const { container, onJobRouteChange } = await renderDocumentList();
    const link = jobLinks(container)[0];
    expect(tap(link)).toBe(true);
    expect(onJobRouteChange).not.toHaveBeenCalled();
    expect(leaveForJobPage).not.toHaveBeenCalled();
    expect(parked()).toMatchObject({ listUrl: `${LIST}?q=addetto`, query: 'addetto', page: 1 });
    expect(parked().jobPaths).toContain(new URL(link.href).pathname.replace(/\/$/, ''));
    expect(loadRuntime).not.toHaveBeenCalled();
  });

  it('leaves a modified click to the browser too', async () => {
    const { container, onJobRouteChange } = await renderDocumentList();
    expect(tap(jobLinks(container)[0], { ctrlKey: true })).toBe(true);
    expect(tap(jobLinks(container)[0], { metaKey: true })).toBe(true);
    expect(onJobRouteChange).not.toHaveBeenCalled();
  });

  it('stays in the app for an ad without a published page', async () => {
    pageExists = false;
    const { container, onJobRouteChange } = await renderDocumentList();
    expect(tap(jobLinks(container)[0])).toBe(false);
    await waitFor(() => expect(onJobRouteChange).toHaveBeenCalledTimes(1));
    expect(leaveForJobPage).not.toHaveBeenCalled();
    expect(loadRuntime).toHaveBeenCalled();
  });

  it('asks before loading the page of a link not asked about yet', async () => {
    linksInView = false;
    rc.values = { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"document":100}' };
    const { container } = await renderList();
    await waitFor(() => {
      expect(tap(jobLinks(container)[0])).toBe(false);
      expect(leaveForJobPage).toHaveBeenCalled();
    }, { timeout: 8000 });
    expect(headCalls().length).toBeGreaterThan(0);
    // The app took the click over and still loaded a new document: nothing to preload here.
    expect(loadRuntime).not.toHaveBeenCalled();
  });

  it('still follows the link when session storage is denied', async () => {
    const { container, onJobRouteChange } = await renderDocumentList();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(tap(jobLinks(container)[0])).toBe(true);
    expect(onJobRouteChange).not.toHaveBeenCalled();
  });

  it('puts the list back once when the back button loads it again', async () => {
    window.history.replaceState({}, '', `${LIST}?q=addetto`);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(640);
    const first = await renderDocumentList();
    tap(jobLinks(first.container)[0]);
    cleanup();

    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'back_forward', name: new URL(`${LIST}?q=addetto`, window.location.origin).href } as unknown as PerformanceEntry,
    ]);
    const restored = () => scrollTo.mock.calls.filter(([to]) => to?.top === 640).length;
    await renderList();
    await waitFor(() => expect(restored()).toBeGreaterThan(0), { timeout: 8000 });
    cleanup();
    window.dispatchEvent(new Event('keydown'));
    scrollTo.mockClear();

    await renderList();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(restored()).toBe(0);
  });
});

describe('`document` arm, similar ads', () => {
  const slug = pool.jobs[0].slug;
  const similar = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLAnchorElement>('a[href*="addetto-logistica-esempio"]')].filter((link) => !link.getAttribute('href')!.endsWith(`${slug}/`));

  it.each([
    ['without access', false],
    ['signed in', true],
  ])('are links left to the browser, %s', async (_case, loggedIn) => {
    if (!loggedIn) localStorage.clear();
    rc.values = { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"document":100}' };
    window.history.replaceState({}, '', `${LIST}${slug}/`);
    const onJobRouteChange = vi.fn();
    const { container } = render(board(onJobRouteChange, slug, loggedIn));
    await waitFor(() => expect(headCalls().length).toBeGreaterThan(0), { timeout: 8000 });
    await Promise.resolve();
    expect(tap(similar(container)[0])).toBe(true);
    expect(onJobRouteChange).not.toHaveBeenCalled();
  });

  it('are the same links, handled in the app, with the test off', async () => {
    window.history.replaceState({}, '', `${LIST}${slug}/`);
    const onJobRouteChange = vi.fn();
    const { container } = render(board(onJobRouteChange, slug, true));
    await waitFor(() => expect(similar(container).length).toBeGreaterThan(0), { timeout: 8000 });
    expect(tap(similar(container)[0])).toBe(false);
    await waitFor(() => expect(onJobRouteChange).toHaveBeenCalledTimes(1));
  });
});

describe('ads that are gone', () => {
  const activeJobs = pool.jobs.slice(0, 3);
  const views = [
    ['expired', (onNavigateToJob: () => void) => (
      <JobExpiredView
        job={{ slug: 'annuncio-scaduto', title: 'Annuncio scaduto', company: 'Esempio SA' }}
        relatedJobs={activeJobs.map((job) => ({ ...job, href: `${LIST}${job.slug}/` }))}
        hasAccess
        onNavigateToJob={onNavigateToJob}
      />
    )],
    ['orphan', (onNavigateToJob: () => void) => (
      <JobOrphanView
        slug="annuncio-sparito"
        canton="TI"
        findActiveJob={() => undefined}
        activeJobs={activeJobs}
        hasAccess
        onNavigateToJob={onNavigateToJob}
      />
    )],
  ] as const;

  it.each(views)('%s: similar ads stay in the app with the test off', async (_name, view) => {
    const onNavigateToJob = vi.fn();
    const { container } = render(view(onNavigateToJob));
    await waitFor(() => expect(jobLinks(container).length).toBeGreaterThan(0), { timeout: 8000 });
    expect(tap(jobLinks(container)[0])).toBe(false);
    expect(onNavigateToJob).toHaveBeenCalledTimes(1);
    expect(headCalls()).toHaveLength(0);
  });

  it.each(views)('%s: similar ads are left to the browser in the `document` arm', async (_name, view) => {
    rc.values = { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"document":100}' };
    const onNavigateToJob = vi.fn();
    const { container } = render(view(onNavigateToJob));
    await waitFor(() => expect(headCalls().length).toBeGreaterThan(0), { timeout: 8000 });
    await Promise.resolve();
    expect(tap(jobLinks(container)[0])).toBe(true);
    expect(onNavigateToJob).not.toHaveBeenCalled();
  });
});
