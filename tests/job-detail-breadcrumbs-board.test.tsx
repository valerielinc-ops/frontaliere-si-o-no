// @vitest-environment jsdom
/**
 * The mounted ad view keeps the breadcrumb of the static page, signed in or not.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: ({ adSlot, className }: { adSlot?: string; className?: string }) => (
    <div data-unit={adSlot} className={className} />
  ),
}));

// Behind a Remote Config flag; here it stands for the form it renders when the flag is on.
vi.mock('@/components/community/JobAlertSection', () => ({
  default: () => <form data-testid="job-alert" />,
}));

vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  signInWithLinkedIn: vi.fn().mockResolvedValue(undefined),
  saveAuthJobContext: vi.fn(),
}));

vi.mock('@/services/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/analytics')>()),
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
  return { jobs: [] as ReturnType<typeof make>[], make };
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

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

function mountAd(signedIn: boolean) {
  pool.jobs = [pool.make(1)];
  const slug = pool.jobs[0].slug;
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${slug}/`);
  const authUser = signedIn ? ({ uid: 'fixture-user', email: 'lettore@example.com' } as never) : null;
  return render(
    <NavigationContext.Provider value={navigation}>
      <JobBoard initialJobSlug={slug} authLoading={false} isLoggedIn={signedIn} authUser={authUser} />
    </NavigationContext.Provider>,
  ).container;
}

const trailLinks = () =>
  [...screen.getByRole('navigation', { name: 'breadcrumb' }).querySelectorAll('a')].map((a) => a.getAttribute('href'));

const EXPECTED = ['/', '/cerca-lavoro-ticino/', '/cerca-lavoro-ticino/mendrisio/'];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
});

describe('breadcrumb of the mounted ad view', () => {
  it('stays above the gate for a visitor without an account', async () => {
    const root = mountAd(false);
    await waitFor(() => expect(root.querySelector('#job-auth-gate')).not.toBeNull(), { timeout: 8000 });
    expect(trailLinks()).toEqual(EXPECTED);
    const nav = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect(nav.compareDocumentPosition(root.querySelector('#job-auth-gate')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain('Addetto logistica 1');
  });

  it('stays on the open ad of a signed-in reader', async () => {
    const root = mountAd(true);
    await waitFor(() => expect(root.querySelector('[data-job-detail-content]')).not.toBeNull(), { timeout: 8000 });
    expect(root.querySelector('#job-auth-gate')).toBeNull();
    expect(trailLinks()).toEqual(EXPECTED);
  });
});
