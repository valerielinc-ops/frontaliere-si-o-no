// @vitest-environment jsdom
/**
 * The mounted board fetches two heavy chunks only for the view that shows them: the tax
 * tables for an ad with a salary, the curated copy for one of the seven company pages.
 * While that copy is on its way, or lost, the company page keeps what it already did.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => <div />,
}));
vi.mock('@/components/community/JobAlertSection', () => ({ default: () => null }));
// The global setup mocks analytics with a subset of its exports.
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));
vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  saveAuthJobContext: vi.fn(),
}));

const estimate = vi.hoisted(() => ({ loaded: 0, calls: [] as number[] }));
vi.mock('@/services/jobNetEstimate', () => {
  estimate.loaded += 1;
  return {
    estimateJobNetSalary: (min: number) => {
      estimate.calls.push(min);
      return { frontaliere: { min: 4000 }, resident: { min: 4500 }, salaryMin: min };
    },
  };
});

// The curated copy arrives when the test says so, after the jobs.
const brandChunk = vi.hoisted(() => {
  let open = () => {};
  const arrived = new Promise<void>((done) => { open = done; });
  return { arrived, open: () => open() };
});
vi.mock('@/services/employerBrands', async (importOriginal) => {
  await brandChunk.arrived;
  return importOriginal<typeof import('@/services/employerBrands')>();
});
const brandLoad = vi.hoisted(() => ({ fails: false }));
vi.mock('@/services/resilientImport', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/resilientImport')>();
  return {
    ...original,
    resilientImport: (...args: Parameters<typeof original.resilientImport>) =>
      brandLoad.fails && String(args[0]).includes('employerBrands')
        ? Promise.reject(new Error('chunk gone'))
        : original.resilientImport(...args),
  };
});

const pool = vi.hoisted(() => ({ jobs: [] as Array<Record<string, unknown>> }));
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchAllJobs: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { parkJobList } from '@/services/jobPageNavigation';
import { fetchJobsForCanton } from '@/services/jobsService';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

function job(extra: Record<string, unknown> = {}) {
  const slug = 'addetto-logistica-esempio-mendrisio';
  return {
    id: 'job-fixture-1',
    slug,
    slugByLocale: { it: slug },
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
    ...extra,
  };
}

function mount(slug: string, props: Partial<React.ComponentProps<typeof JobBoard>> = {}) {
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${slug}/`);
  return render(
    <NavigationContext.Provider value={navigation}>
      <JobBoard initialJobSlug={slug} authLoading={false} isLoggedIn authUser={{ uid: 'fixture-user', email: 'lettore@example.com' } as never} {...props} />
    </NavigationContext.Provider>,
  ).container;
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function openAd(extra: Record<string, unknown> = {}) {
  pool.jobs = [job(extra)];
  const root = mount('addetto-logistica-esempio-mendrisio');
  await waitFor(() => expect(root.querySelector('[data-job-detail-content]')).not.toBeNull(), { timeout: 8000 });
  // Long enough for a dynamic import started by the detail to have run.
  await pause(500);
  return root;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  brandLoad.fails = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('tax tables of the salary box', () => {
  // Order matters: the module registry keeps the estimate chunk once one case has loaded it.
  it('are not fetched for an ad without a salary', async () => {
    await openAd();
    expect(estimate.loaded).toBe(0);
  });

  it('are fetched, and fill the box, for an ad with a salary', async () => {
    const root = await openAd({ salaryMin: 60000, currency: 'CHF' });
    await waitFor(() => expect(estimate.calls).toContain(60000));
    await waitFor(() => expect(root.querySelector('a[href*="reddito=60000"]')).not.toBeNull());
  });
});

describe('curated employer page', () => {
  // The back button loads the company page again: its scroll position comes back.
  function parkListReturn(path: string, scrollY: number) {
    parkJobList('/cerca-lavoro-ticino/annuncio-esempio/', {
      listUrl: path, page: 1, mobileJobLimit: 10, scrollY, query: '', category: 'all', contract: 'all',
      company: 'all', dateRange: 'all', location: 'all', sector: 'all',
      newOnly: false, sinceLastVisitOnly: false, savedOnly: false,
    });
    const entry = { type: 'back_forward', name: new URL(path, window.location.origin).href };
    vi.spyOn(window.performance, 'getEntriesByType').mockImplementation(
      (type) => (type === 'navigation' ? [entry as unknown as PerformanceEntry] : []),
    );
  }

  it('releases the static snapshot, and scrolls back, only with the curated hero on screen', async () => {
    pool.jobs = [job({ company: 'Lidl Svizzera', companyKey: 'lidl' })];
    parkListReturn('/cerca-lavoro-ticino/azienda-lidl/', 1200);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      vi.stubGlobal('scrollY', 1200);
    });
    const scrolledBack = () => scrollTo.mock.calls.some(([to]) => (to as unknown as ScrollToOptions).top === 1200);
    let h1AtRelease: string | null = null;
    const root = mount('azienda-lidl', {
      onInitialContentReady: () => { h1AtRelease = document.querySelector('h1')?.textContent ?? ''; },
    });
    await waitFor(() => expect(fetchJobsForCanton).toHaveBeenCalled(), { timeout: 8000 });
    await pause(500);
    // Jobs are in, the copy is not: still the skeleton, and the static page keeps the screen.
    expect(root.querySelector('[data-page-loading]')).not.toBeNull();
    expect(h1AtRelease).toBeNull();
    expect(scrolledBack()).toBe(false);

    brandChunk.open();
    await waitFor(() => expect(h1AtRelease).not.toBeNull(), { timeout: 8000 });
    const { EMPLOYER_BRANDS } = await import('@/services/employerBrands');
    expect(h1AtRelease).toBe(EMPLOYER_BRANDS.lidl.copy.it.h1);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(EMPLOYER_BRANDS.lidl.copy.it.h1);
    await waitFor(() => expect(scrolledBack()).toBe(true));
  });

  it('still names a curated employer with no active ad when its copy cannot be loaded', async () => {
    brandLoad.fails = true;
    pool.jobs = [job()];
    mount('azienda-lidl');
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Lidl Svizzera'), { timeout: 8000 });
  });
});
