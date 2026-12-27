/**
 * The national catalogue does not arrive: the first page stays on screen, the
 * requests stop, and the reader can ask again.
 */
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));
// No test may reach the production database.
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getFirestore: () => { throw new Error('no Firestore in tests'); },
  initializeFirestore: () => { throw new Error('no Firestore in tests'); },
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
const firstPage = Array.from({ length: 14 }, (_, index) => ({
  id: `job-fixture-${index + 1}`,
  slug: `addetto-logistica-esempio-mendrisio-${index + 1}`,
  title: `Addetto logistica ${index + 1}`,
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  canton: 'TI',
  url: `https://jobs.example.ch/addetto-${index + 1}`,
  category: 'logistics',
  postedDate: new Date().toISOString().slice(0, 10),
  crawledAt: new Date().toISOString(),
}));
let inventoryUp = false;
let inventoryRequests: string[] = [];
// While set, inventory requests wait for it: the retry is «on its way».
let inventoryGate: Promise<void> | null = null;

const respond = (status: number, payload: unknown) => {
  const body = JSON.stringify(payload);
  return {
    ok: status === 200, status, url: '', headers: new Headers(),
    json: async () => JSON.parse(body), text: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  };
};

const cards = (container: HTMLElement) =>
  container.querySelectorAll('article a[href*="addetto-logistica-esempio"]');
const notice = (container: HTMLElement) => container.querySelector('[data-testid="job-board-catalog-failed"]');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/cerca-lavoro-svizzera/');
  vi.stubGlobal('innerWidth', 393);
  inventoryUp = false;
  inventoryRequests = [];
  inventoryGate = null;
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('jobs-it-index-first.json')) return respond(200, firstPage);
    if (/jobs-it-(board|index)\.json/.test(url)) {
      inventoryRequests.push(url.split('/data/')[1]);
      await inventoryGate;
      // Up again, but without the compact file: the index answers.
      if (!inventoryUp) return respond(503, {});
      return url.includes('-index.json') ? respond(200, firstPage) : respond(404, {});
    }
    if (url.includes('expired-jobs-index.json')) return respond(200, []);
    return respond(404, {});
  }));
  vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('keydown'));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const board = (props: Partial<React.ComponentProps<typeof JobBoard>>) => render(
  <NavigationContext.Provider value={navigation}>
    <React.Suspense fallback={null}>
      <JobBoard authLoading={false} isLoggedIn={false} authUser={null} {...props} />
    </React.Suspense>
  </NavigationContext.Provider>,
);
const retry = (container: HTMLElement) => fireEvent.click(notice(container)!.querySelector('button')!);

describe('national catalogue that never arrives', () => {
  // No first page (only TI and the national listing have one) and no snapshot:
  // nothing is on screen while the second attempt is out.
  it('waits on retry instead of answering «no results» when nothing was loaded', async () => {
    window.history.replaceState({}, '', '/cerca-lavoro-zurigo/');
    const view = board({ initialFilterCanton: 'ZH' });
    await waitFor(() => expect(notice(view.container)).not.toBeNull(), { timeout: 12_000 });

    let answer = () => {};
    inventoryGate = new Promise<void>((resolve) => { answer = resolve; });
    const asked = inventoryRequests.length;
    retry(view.container);
    await waitFor(() => expect(inventoryRequests.length).toBeGreaterThan(asked), { timeout: 12_000 });
    expect(notice(view.container)).toBeNull();
    expect(view.container.textContent).not.toMatch(/Nessuna offerta trovata|jobBoard\.noResults/);
    expect(view.container.querySelector('#job-board-results [aria-busy="true"], [class*="animate-pulse"]')).not.toBeNull();
    answer();
  }, 30_000);

  it('says so, with «Riprova», on an editorial landing too', async () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/oggi/');
    const view = board({ initialJobSlug: 'oggi', initialFilterCanton: 'TI' });
    await waitFor(() => expect(notice(view.container)).not.toBeNull(), { timeout: 12_000 });
    // The landing, not the main list.
    expect(view.container.querySelector('#job-board-results')).toBeNull();

    const asked = inventoryRequests.length;
    retry(view.container);
    await waitFor(() => expect(inventoryRequests.length).toBeGreaterThan(asked), { timeout: 12_000 });
  }, 30_000);

  // Last: it is the one that leaves a loaded inventory in the service cache.
  it('keeps the first page, stops asking, and loads it on retry', async () => {
    const view = render(
      <NavigationContext.Provider value={navigation}>
        <React.Suspense fallback={null}>
          <JobBoard initialFilterCanton="_AGGREGATE_" authLoading={false} isLoggedIn={false} authUser={null} snapshotReleased />
        </React.Suspense>
      </NavigationContext.Provider>,
    );
    await waitFor(() => expect(notice(view.container)).not.toBeNull(), { timeout: 12_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(inventoryRequests).toEqual(['jobs-it-board.json', 'jobs-it-index.json']);
    expect(cards(view.container).length).toBeGreaterThan(0);
    expect(view.container.querySelector('#job-board-results [aria-busy="true"]')).toBeNull();

    inventoryUp = true;
    fireEvent.click(notice(view.container)!.querySelector('button')!);
    await waitFor(() => expect(inventoryRequests).toHaveLength(4), { timeout: 12_000 });
    // The loader stands in while the second attempt is out, then the jobs come back.
    await waitFor(() => expect(cards(view.container).length).toBeGreaterThan(0), { timeout: 12_000 });
    expect(notice(view.container)).toBeNull();
  }, 30_000);
});
