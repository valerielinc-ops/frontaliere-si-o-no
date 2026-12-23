/**
 * The two ad units of the no-account job views never stack: gate, unit under the gate,
 * page content, end multiplex. Both keep their distance from buttons and links.
 *
 * jsdom has no layout, so the distance is pinned on the unit's margin classes. Under the gate
 * of the active and vanished ads the unit ends the rail grid: below xl its bottom margin
 * collapses with the parent's 20px `space-y-5`, from xl the two add up.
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
import JobExpiredView from '@/components/community/JobExpiredView';
import JobOrphanView from '@/components/community/JobOrphanView';
import { NavigationContext } from '@/services/NavigationContext';
import { AD_SLOTS } from '@/services/adsenseSlots';
import type { ExpiredJob } from '@/hooks/useExpiredJob';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

const GATE_UNIT = AD_SLOTS.JOBDETAIL_AUTH_GATE.slot;
const END_UNIT = AD_SLOTS.AUTHGATE_END_MULTIPLEX.slot;

/** 32px below on both layouts of the rail grid. */
const BELOW_RAIL_UNIT = ['mt-8', 'mb-8', 'xl:mb-3'];

const precedes = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** Asserts gate → unit → `between` → multiplex, and returns the two units. */
function expectSeparated(root: HTMLElement, between: Array<Element | null | undefined>) {
  const gate = root.querySelector('#job-auth-gate')!;
  const first = root.querySelectorAll(`[data-unit="${GATE_UNIT}"]`);
  const second = root.querySelectorAll(`[data-unit="${END_UNIT}"]`);
  expect(gate).not.toBeNull();
  expect(first).toHaveLength(1);
  expect(second).toHaveLength(1);
  expect(precedes(gate, first[0])).toBe(true);
  expect(gate.contains(first[0])).toBe(false);
  expect(between.length).toBeGreaterThan(0);
  for (const content of between) {
    expect(content).toBeTruthy();
    expect(precedes(first[0], content!)).toBe(true);
    expect(precedes(content!, second[0])).toBe(true);
    expect(content!.contains(second[0])).toBe(false);
  }
  return { first: first[0], second: second[0] };
}

const expiredJob: ExpiredJob = {
  slug: 'demo-expired-job',
  title: 'Software Engineer Frontaliere',
  titleByLocale: { it: 'Software Engineer Frontaliere' },
  company: 'Acme SA',
  companyKey: 'acme-sa',
  location: 'Lugano',
  addressLocality: 'Lugano',
  expiredAt: new Date(Date.now() - 86400000).toISOString(),
};

const relatedJobs = Array.from({ length: 7 }, (_, index) => ({
  slug: `related-job-${index}`,
  title: `Related role ${index}`,
  company: 'Acme SA',
  location: 'Lugano',
}));

const navigation = new Proxy({}, { get: () => vi.fn() }) as never;

async function renderBoardGate(jobCount: number) {
  pool.jobs = Array.from({ length: jobCount }, (_, index) => pool.make(index + 1));
  const slug = pool.jobs[0].slug;
  window.history.replaceState({}, '', `/cerca-lavoro-ticino/${slug}/`);
  const view = render(
    <NavigationContext.Provider value={navigation}>
      <JobBoard initialJobSlug={slug} authLoading={false} isLoggedIn={false} authUser={null} />
    </NavigationContext.Provider>,
  );
  await waitFor(() => expect(view.container.querySelector('#job-auth-gate')).not.toBeNull(), { timeout: 8000 });
  return view.container;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
});

describe('active job, no account', () => {
  const companyCard = (root: HTMLElement) =>
    screen.getByRole('heading', { name: /jobBoard\.companyHeading|azienda/i }).closest('a');

  it('puts the multiplex after the related jobs', async () => {
    const root = await renderBoardGate(5);
    let related: Element | null = null;
    await waitFor(() => {
      related = screen.getByRole('heading', { name: /jobBoard\.relatedTitle|correlat|simili/i }).closest('section');
      expect(related).not.toBeNull();
    }, { timeout: 8000 });

    const { first, second } = expectSeparated(root, [companyCard(root), related]);
    expect(first).toHaveClass(...BELOW_RAIL_UNIT);
    expect(second).toHaveClass('mt-8');
  });

  it('keeps the company card between the units when there are no related jobs', async () => {
    const root = await renderBoardGate(1);
    expect(screen.queryByRole('heading', { name: /jobBoard\.relatedTitle|correlat|simili/i })).toBeNull();
    expectSeparated(root, [companyCard(root)]);
  });
});

describe('expired job, no account', () => {
  it('has the related jobs between the units, after the last in-feed one', () => {
    const { container } = render(<JobExpiredView job={expiredJob} relatedJobs={relatedJobs} hasAccess={false} />);
    const related = container.querySelector('[data-job-related-grid]');
    const { first, second } = expectSeparated(container, [related, screen.getByTestId('job-alert')]);
    expect(first).toHaveClass('my-8');
    expect(second).toHaveClass('mt-8');

    const lastInfeed = [...related!.querySelectorAll('[data-job-related-ad]')].pop()!;
    const lastCard = [...related!.querySelectorAll('article')].pop()!;
    expect(precedes(lastInfeed, lastCard)).toBe(true);
  });

  it('still has content between the units with no related jobs', () => {
    const { container } = render(<JobExpiredView job={expiredJob} hasAccess={false} />);
    expect(container.querySelector('[data-job-related-grid]')).toBeNull();
    const { first, second } = expectSeparated(container, [screen.getByTestId('job-alert')]);
    expect(first).toHaveClass('my-8');
    expect(second).toHaveClass('mt-8');
  });
});

describe('orphan job, no account', () => {
  // Its related jobs sit above the gate: the alert form and the CTA are what follows it.
  it('puts the multiplex after the alert form and the CTA', () => {
    const { container } = render(<JobOrphanView slug="software-engineer-acme-sa-lugano" hasAccess={false} />);
    expect(container.querySelector('[data-job-related-grid]')).toBeNull();
    const alert = screen.getByTestId('job-alert');
    const cta = alert.nextElementSibling;
    expect(cta?.tagName).toBe('A');

    const { first, second } = expectSeparated(container, [alert, cta]);
    expect(first).toHaveClass(...BELOW_RAIL_UNIT);
    expect(second).toHaveClass('mt-8');
  });
});
