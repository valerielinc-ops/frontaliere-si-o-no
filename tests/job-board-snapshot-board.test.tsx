/**
 * What the job board, mounted hidden under the static listing, asks of App:
 * nothing while the reader only reads, the page when the URL needs it.
 */
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

// The real module: the global mock misses exports the list reads. Its methods
// are frozen, so the two the tests read are replaced on a copy.
const tracked = vi.hoisted(() => ({ select: vi.fn(), impression: vi.fn() }));
vi.mock('@/services/analytics', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/services/analytics')>();
  return {
    ...real,
    Analytics: { ...real.Analytics, trackSelectContent: tracked.select, trackJobMatchImpression: tracked.impression },
  };
});

// No test may reach the production database.
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getFirestore: () => { throw new Error('no Firestore in tests'); },
  initializeFirestore: () => { throw new Error('no Firestore in tests'); },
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
  return { jobs: Array.from({ length: 14 }, (_, index) => make(index + 1)) };
});

const fetchJobsForCanton = vi.hoisted(() => vi.fn());
const fetchAllJobs = vi.hoisted(() => vi.fn());
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton,
  fetchAllJobs,
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { parsePath } from '@/services/router';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const LIST = '/cerca-lavoro-ticino/';
const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
let serveFirstPage = false;

const onBoardRequested = vi.fn();

function board(snapshotReleased = false) {
  return (
    <NavigationContext.Provider value={navigation}>
      <React.Suspense fallback={null}>
        <JobBoard
          initialFilterCanton="TI"
          authLoading={false}
          isLoggedIn={false}
          authUser={null}
          onBoardRequested={onBoardRequested}
          snapshotReleased={snapshotReleased}
        />
      </React.Suspense>
    </NavigationContext.Provider>
  );
}

const cards = (container: HTMLElement) =>
  container.querySelectorAll('article a[href*="addetto-logistica-esempio"]');

const listReturn = () => ({
  listUrl: LIST, page: 1, mobileJobLimit: 12, scrollY: 640, query: '', category: 'all', contract: 'all',
  company: 'all', dateRange: 'all', location: 'all', sector: 'all', newOnly: false, sinceLastVisitOnly: false,
  savedOnly: false, jobPaths: [], at: Date.now(),
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', LIST);
  // A phone: the board waits for the reader before it takes the page.
  vi.stubGlobal('innerWidth', 393);
  serveFirstPage = false;
  onBoardRequested.mockClear();
  fetchJobsForCanton.mockReset();
  fetchJobsForCanton.mockImplementation(async () => pool.jobs.map((job) => ({ ...job })));
  fetchAllJobs.mockReset();
  fetchAllJobs.mockImplementation(async () => pool.jobs.map((job) => ({ ...job })));
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const ok = serveFirstPage && String(url).includes('index-first');
    const body = ok ? JSON.stringify(pool.jobs) : '{}';
    return {
      ok, status: ok ? 200 : 404, url: '', headers: new Headers(),
      json: async () => JSON.parse(body), text: async () => body,
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    };
  }));
  vi.stubGlobal('scrollTo', vi.fn());
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('keydown'));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the board under the static listing', () => {
  it('keeps a plain listing in place when results become ready', async () => {
    const view = render(board());
    await waitFor(() => expect(cards(view.container).length).toBeGreaterThan(0), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onBoardRequested).not.toHaveBeenCalled();
  });

  it.each(['?q=addetto', '?ordina=data', '?periodo=30d', '?page=2'])('asks for the board when the URL is %s', async (search) => {
    window.history.replaceState({}, '', `${LIST}${search}`);
    render(board());
    await waitFor(() => expect(onBoardRequested).toHaveBeenCalled(), { timeout: 8000 });
  });

  it('asks for the board when a list has to be put back where the reader left it', async () => {
    sessionStorage.setItem('frontaliere_job_list_return_v1', JSON.stringify(listReturn()));
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'back_forward', name: new URL(LIST, window.location.origin).href } as unknown as PerformanceEntry,
    ]);
    render(board());
    await waitFor(() => expect(onBoardRequested).toHaveBeenCalled(), { timeout: 8000 });
  });

  // Page 2 then Back has to give page 1 of the same search, not the page that
  // came before the search.
  it('keeps the search when Back leaves page 2', async () => {
    vi.stubGlobal('innerWidth', 1280);
    window.history.pushState({}, '', `${LIST}?q=addetto`);
    const view = render(board(true));
    const pageButton = (n: number) => view.container.querySelector<HTMLButtonElement>(
      `nav button[aria-label="Pagina ${n}"]`,
    );
    await waitFor(() => expect(pageButton(2)).not.toBeNull(), { timeout: 8000 });

    fireEvent.click(pageButton(2) as HTMLButtonElement);
    await waitFor(() => expect(window.location.search).toContain('page=2'));

    window.history.back();
    await waitFor(() => expect(window.location.search).toBe('?q=addetto'));
    await waitFor(() => expect(pageButton(1)?.getAttribute('aria-current')).toBe('page'));
    expect(view.container.querySelector<HTMLInputElement>('#job-board-search input')?.value).toBe('addetto');
  });

  // The controls of the static listing take the reader to these two blocks: a
  // tap before the first jobs are in must find them already there.
  it('draws the search and results blocks while the jobs are still loading', async () => {
    fetchJobsForCanton.mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const view = render(board(true));
    await waitFor(() => expect(view.container.querySelector('#job-board-search input')).not.toBeNull(), { timeout: 8000 });
    expect(view.container.querySelector('#job-board-results')).not.toBeNull();
    expect(cards(view.container).length).toBe(0);
  });

  it('shows the loader, not the first page, when released before the catalog', async () => {
    serveFirstPage = true;
    fetchJobsForCanton.mockImplementation(() => new Promise(() => {}));
    const view = render(board());
    await waitFor(() => expect(cards(view.container).length).toBeGreaterThan(0), { timeout: 8000 });

    view.rerender(board(true));
    await waitFor(() => expect(cards(view.container).length).toBe(0));
    expect(view.container.querySelector('#job-board-results [aria-busy="true"]')).not.toBeNull();
    expect(view.container.querySelector('#job-board-search input')).not.toBeNull();
  });
});

describe('the national catalogue under the static listing', () => {
  const NATIONAL = '/cerca-lavoro-svizzera/';

  // By default App releases the board the moment the listing gives way.
  const national = (
    owns: boolean,
    canton = '_AGGREGATE_',
    enablePersonalization = false,
    released = !owns,
    requestBoard: () => void = onBoardRequested,
  ) => (
    <NavigationContext.Provider value={navigation}>
      <React.Suspense fallback={null}>
        <JobBoard
          initialFilterCanton={canton}
          authLoading={false}
          isLoggedIn={false}
          authUser={null}
          onBoardRequested={requestBoard}
          snapshotOwnsBody={owns}
          snapshotReleased={released}
          enablePersonalization={enablePersonalization}
        />
      </React.Suspense>
    </NavigationContext.Provider>
  );

  // The background wait is over at once: a catalogue not asked for by now is
  // one that waits for the reader, not one that is merely late.
  const settled = async (container: HTMLElement) => {
    await waitFor(() => expect(cards(container).length).toBeGreaterThan(0), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
  };

  beforeEach(() => {
    window.history.replaceState({}, '', NATIONAL);
    serveFirstPage = true;
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => window.setTimeout(callback, 0));
    vi.stubGlobal('cancelIdleCallback', (handle: number) => window.clearTimeout(handle));
  });

  it('is not asked for while the static listing holds the page, and once when it gives way', async () => {
    const view = render(national(true));
    await settled(view.container);
    expect(fetchJobsForCanton).not.toHaveBeenCalled();
    expect(fetchAllJobs).not.toHaveBeenCalled();

    view.rerender(national(false));
    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled(), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fetchJobsForCanton).toHaveBeenCalledTimes(1);
  });

  it('is never asked for by a reader who leaves before asking', async () => {
    const view = render(national(true));
    await settled(view.container);
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fetchJobsForCanton).not.toHaveBeenCalled();
    expect(fetchAllJobs).not.toHaveBeenCalled();
  });

  it('is loaded at once, with no first page to wait after, when the URL already searches', async () => {
    window.history.replaceState({}, '', `${NATIONAL}?q=addetto`);
    render(national(true));
    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled(), { timeout: 8000 });
  });

  it('releases the static listing and shows matching results on direct navigation with ?q=nurse', async () => {
    window.history.replaceState({}, '', `${NATIONAL}?q=nurse`);
    const { route } = parsePath(window.location.pathname);
    expect(route.activeTab).toBe('job-board');
    const nurseJob = {
      ...pool.jobs[0],
      id: 'nurse-fixture',
      slug: 'nurse-ward',
      slugByLocale: { it: 'nurse-ward' },
      title: 'Nurse – reparto di medicina',
      titleByLocale: { it: 'Nurse – reparto di medicina' },
      url: 'https://jobs.example.ch/nurse-ward',
    };
    let deliverCatalog = () => {};
    const catalog = new Promise<typeof pool.jobs>((resolve) => {
      deliverCatalog = () => resolve([nurseJob, ...pool.jobs]);
    });
    fetchJobsForCanton.mockReturnValue(catalog);

    function SnapshotListing() {
      const [released, setReleased] = React.useState(false);
      const requestBoard = React.useCallback(() => setReleased(true), []);
      return (
        <>
          {!released && <div data-testid="static-listing" />}
          {national(!released, route.jobBoardCanton, false, released, requestBoard)}
        </>
      );
    }

    const view = render(<SnapshotListing />);
    await waitFor(() => expect(view.queryByTestId('static-listing')).toBeNull());
    expect(view.container.querySelector('#job-board-results [aria-busy="true"]')).not.toBeNull();

    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled());
    deliverCatalog();
    await waitFor(() => {
      const result = view.container.querySelector('#job-board-results article a[href*="nurse-ward"]');
      expect(result?.textContent).toContain(nurseJob.title);
    }, { timeout: 8000 });
    expect(cards(view.container)).toHaveLength(0);
  });

  it.each(['?localita=Mendrisio', '?periodo=30d'])(
    'is asked for by a URL already filtered (%s), with the listing still in place',
    async (search) => {
      window.history.replaceState({}, '', `${NATIONAL}${search}`);
      render(national(true));
      await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalledTimes(1), { timeout: 8000 });
    },
  );

  // A sort is not a filter: it asks App for the page, and App gives it.
  it('waits for the page to give way when the URL only sorts', async () => {
    window.history.replaceState({}, '', `${NATIONAL}?ordina=data`);
    const view = render(national(true));
    await settled(view.container);
    expect(onBoardRequested).toHaveBeenCalled();
    expect(fetchJobsForCanton).not.toHaveBeenCalled();

    view.rerender(national(false));
    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalledTimes(1), { timeout: 8000 });
  });

  describe('personalization events', () => {
    const selected = () => tracked.select.mock.calls.map(([event]) => event);
    const viewedOne = () => localStorage.setItem('frontaliere_job_personalization', JSON.stringify({
      version: 1, lastVisit: null, searches: [], syncedAt: null,
      filterUsage: { category: {}, location: {}, contract: {} },
      viewedJobs: [{ slug: 'un-altro-annuncio', category: 'logistics', company: 'Esempio Logistica SA', location: 'Mendrisio', ts: Date.now() }],
    }));

    beforeEach(() => {
      tracked.select.mockClear();
      tracked.impression.mockClear();
    });

    it('are recorded under the Ticino listing, whose catalogue is not held', async () => {
      viewedOne();
      render(national(true, 'TI', true));
      await waitFor(() => expect(selected()).toContain('personalization_active'), { timeout: 8000 });
      expect(tracked.impression).toHaveBeenCalledWith(14);
    });

    it('count no matches on the first page alone, and count them once the catalogue is in', async () => {
      viewedOne();
      let deliver = () => {};
      fetchJobsForCanton.mockImplementation(() => new Promise((resolve) => {
        // More than the first page holds: the count must be the catalogue's.
        deliver = () => resolve([...pool.jobs, ...pool.jobs.slice(0, 2).map((job) => ({
          ...job, id: `${job.id}-bis`, slug: `${job.slug}-bis`, slugByLocale: { it: `${job.slug}-bis` }, url: `${job.url}-bis`,
        }))].map((job) => ({ ...job })));
      }));
      const view = render(national(true, '_AGGREGATE_', true));
      await settled(view.container);
      expect(selected()).not.toContain('personalization_active');

      view.rerender(national(false, '_AGGREGATE_', true));
      await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled(), { timeout: 8000 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(selected()).not.toContain('personalization_active');
      expect(tracked.impression).not.toHaveBeenCalled();

      deliver();
      await waitFor(() => expect(tracked.impression).toHaveBeenCalled(), { timeout: 8000 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(tracked.impression.mock.calls).toEqual([[16]]);
      expect(selected()).toContain('personalization_active');
    });

    it('record a cold start once, held catalogue or not', async () => {
      const view = render(national(true, '_AGGREGATE_', true));
      await settled(view.container);
      expect(selected().filter((event) => event === 'personalization_cold_start')).toHaveLength(1);

      view.rerender(national(false, '_AGGREGATE_', true));
      await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled(), { timeout: 8000 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(selected().filter((event) => event === 'personalization_cold_start')).toHaveLength(1);
    });
  });

  it.each([
    ['without a static listing', false, 393, '_AGGREGATE_'],
    ['on a desktop', true, 1280, '_AGGREGATE_'],
    ['on the Ticino listing', true, 393, 'TI'],
  ])('is still loaded in the background %s', async (_case, owns, width, canton) => {
    vi.stubGlobal('innerWidth', width);
    render(national(owns, canton, false, false));
    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalledTimes(1), { timeout: 8000 });
  });
});
