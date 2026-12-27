// @vitest-environment jsdom
/**
 * The mounted ad view while its detail runtime is still on the way: the served JobPosting stays,
 * and the desktop sidebar waits for postal code and crossings instead of growing under the reader.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import itStrings from '@/services/locales/it-core';

const gate = vi.hoisted(() => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open: () => open(), opened };
});
vi.mock('@/services/jobs/jobDetailRuntime', async (importOriginal) => {
  // Loaded before the gate: after it, only the gate stands between the view and the file.
  const actual = await importOriginal();
  await gate.opened;
  return actual;
});

vi.mock('@/components/shared/AdSenseBanner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/AdSenseBanner')>()),
  default: () => <div />,
}));
vi.mock('@/components/community/JobAlertSection', () => ({ default: () => <form /> }));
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

const job = vi.hoisted(() => ({
  id: 'job-fixture-1',
  slug: 'addetto-logistica-esempio-mendrisio-1',
  slugByLocale: { it: 'addetto-logistica-esempio-mendrisio-1' },
  title: 'Addetto logistica',
  titleByLocale: { it: 'Addetto logistica' },
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: 'https://jobs.example.ch/addetto-1',
  description: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.',
  descriptionByLocale: { it: 'Preparazione degli ordini in magazzino e controllo delle consegne in uscita.' },
  category: 'logistics',
  postedDate: new Date().toISOString().slice(0, 10),
  crawledAt: new Date().toISOString(),
}));
vi.mock('@/services/jobsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/jobsService')>()),
  fetchJobsForCanton: vi.fn(async () => [{ ...job }]),
  fetchAllJobs: vi.fn(async () => [{ ...job }]),
  fetchJobDetailData: vi.fn(async () => ({})),
}));

import JobBoard from '@/components/community/JobBoard';
import { NavigationContext } from '@/services/NavigationContext';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;
// The detail column, not the ad rails beside it.
const sidebar = (root: HTMLElement) => root.querySelector('aside[class~="lg:col-span-4"] > .sticky')!;
const postings = () => [...document.querySelectorAll('script[type="application/ld+json"]')]
  .filter((script) => script.textContent!.includes('"JobPosting"'));

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
});

describe('ad view and its detail runtime', () => {
  it('keeps the served JobPosting and holds the sidebar until the runtime is there', async () => {
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: query.includes('min-width'), media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    document.head.innerHTML = '<script id="served-posting" type="application/ld+json">{"@type":"JobPosting"}</script>';
    window.history.replaceState({}, '', `/cerca-lavoro-ticino/${job.slug}/`);
    const { container } = render(
      <NavigationContext.Provider value={navigation}>
        <JobBoard initialJobSlug={job.slug} authLoading={false} isLoggedIn authUser={{ uid: 'fixture-user', email: 'lettore@example.com' } as never} />
      </NavigationContext.Provider>,
    );
    await waitFor(() => expect(container.querySelector('[data-job-detail-content]')).not.toBeNull(), { timeout: 8000 });
    expect(postings().map((script) => script.id)).toEqual(['served-posting']);
    expect(sidebar(container).classList.contains('invisible')).toBe(true);
    expect(screen.queryByText(itStrings['jobBoard.faq.title'])).toBeNull();

    gate.open();

    await waitFor(() => expect(sidebar(container).classList.contains('invisible')).toBe(false), { timeout: 8000 });
    await waitFor(() => expect(postings().map((script) => script.id)).toEqual(['jobposting-structured-data']));
    expect(sidebar(container).textContent).toContain('6850');
    await waitFor(() => expect(screen.getByText(itStrings['jobBoard.faq.title'])).toBeTruthy());
  });
});
