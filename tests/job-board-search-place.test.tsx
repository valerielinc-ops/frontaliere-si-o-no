/**
 * «elettromeccanico Zurigo» on the Ticino board: the place is where the job has
 * to be, not one more word to find in the description.
 */
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => null,
}));

// The real module: the global mock misses exports the list reads.
vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
}));

// No test may reach the production database.
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getFirestore: () => { throw new Error('no Firestore in tests'); },
  initializeFirestore: () => { throw new Error('no Firestore in tests'); },
}));

// Invented jobs: one per canton, the role in every title.
const pool = vi.hoisted(() => {
  const make = (slug: string, canton: string, city: string, description: string) => ({
    id: `job-fixture-${slug}`,
    slug,
    slugByLocale: { it: slug },
    title: 'Elettromeccanico',
    titleByLocale: { it: 'Elettromeccanico' },
    company: `Officina Esempio ${canton} SA`,
    companyKey: `officina-esempio-${canton.toLowerCase()}`,
    location: city,
    addressLocality: city,
    canton,
    url: `https://jobs.example.ch/${slug}`,
    description,
    descriptionByLocale: { it: description },
    category: 'engineering',
    postedDate: new Date().toISOString().slice(0, 10),
    crawledAt: new Date().toISOString(),
  });
  const mention = 'Riparazione di motori, con trasferte a Zurigo.';
  const plain = 'Riparazione di motori in officina.';
  return {
    jobs: [
      make('esempio-ticino', 'TI', 'Mendrisio', mention),
      make('esempio-ginevra', 'GE', 'Carouge', mention),
      make('esempio-argovia', 'AG', 'Baden', plain),
      make('esempio-zurigo', 'ZH', 'Zürich', plain),
      // A Ticino job of an employer carrying the canton's name.
      { ...make('esempio-datore', 'TI', 'Lugano', plain), company: 'Zurigo Officina SA' },
    ],
  };
});

vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => pool.jobs.filter((job) => job.canton === 'TI').map((job) => ({ ...job }))),
  fetchAllJobs: vi.fn(async () => pool.jobs.map((job) => ({ ...job }))),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false, status: 404, url: '', headers: new Headers(),
    json: async () => ({}), text: async () => '{}', arrayBuffer: async () => new ArrayBuffer(0),
  })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const listed = (container: HTMLElement) => [...new Set(
  [...container.querySelectorAll('#job-board-results article a[href*="esempio-"]')]
    .map((link) => /esempio-(ticino|ginevra|argovia|zurigo|datore)/.exec(link.getAttribute('href') || '')?.[1]),
)];

describe('a canton named in the search', () => {
  const search = (query: string) => {
    window.history.replaceState({}, '', `/cerca-lavoro-ticino/?q=${query}`);
    return render(
      <NavigationContext.Provider value={navigation}>
        <React.Suspense fallback={null}>
          <JobBoard initialFilterCanton="TI" authLoading={false} isLoggedIn={false} authUser={null} snapshotReleased />
        </React.Suspense>
      </NavigationContext.Provider>,
    );
  };

  it.each(['elettromeccanico+zurigo', 'elettromeccanico+vicino+a+zurigo', 'elettromeccanico+bei+zurigo'])(
    'lists for «%s» the job in that canton first, then its neighbours, and no job of the page canton',
    async (query) => {
      const view = search(query);
      await waitFor(() => expect(listed(view.container)).toEqual(['zurigo', 'argovia', 'ginevra']), { timeout: 8000 });
    },
  );

  it('keeps the page-canton job of an employer the whole query names', async () => {
    const view = search('officina+zurigo');
    await waitFor(() => expect(listed(view.container)).toContain('datore'), { timeout: 8000 });
    expect(listed(view.container)).not.toContain('ticino');
  });
});
