/**
 * Employer and place links of an inactive ad follow the ad's canton, and only
 * point at pages the build publishes; otherwise at the canton listing.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import JobExpiredView from '@/components/community/JobExpiredView';
import JobOrphanView from '@/components/community/JobOrphanView';
import { jobCompanyTarget, jobLocationTarget } from '@/services/jobCantonListing';
import { parsePath } from '@/services/router';
import { ALL_CANTON_CODES } from '@/build-plugins/shared/cantonSection';
import { getCantonCities, resolveCantonCityHub } from '@/build-plugins/shared/cantonCities';
import { setLocale } from '@/services/i18n';
import { __resetEmployerHubCounts, fetchEmployerHubCounts } from '@/hooks/useEmployerHub';
import type { ExpiredJob } from '@/hooks/useExpiredJob';

vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  signInWithLinkedIn: vi.fn().mockResolvedValue(undefined),
  saveAuthJobContext: vi.fn(),
}));

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const zurichJob: ExpiredJob = {
  slug: 'infermiera-acme-winterthur',
  title: 'Infermiera diplomata',
  company: 'Acme Spital',
  canton: 'ZH',
  location: 'Winterthur',
  addressLocality: 'Winterthur',
};
const colleague = { company: 'Acme Spital', canton: 'ZH', location: 'Uster' };

afterEach(() => {
  cleanup();
  setLocale('it');
  localStorage.clear();
});

const anchor = (name: string) => screen.getAllByRole('link', { name })[0];
/** Click and report whether the view took the navigation over from the browser. */
const taken = (element: HTMLElement, init: MouseEventInit = {}) => {
  const event = createEvent.click(element, { button: 0, ...init });
  fireEvent(element, event);
  return event.defaultPrevented;
};

describe('place link', () => {
  it('opens the city hub of the ad canton', () => {
    expect(LOCALES.map((l) => jobLocationTarget({ canton: 'ZH', location: 'Winterthur' }, l).href)).toEqual([
      '/cerca-lavoro-zurigo/winterthur/', '/en/find-jobs-zurich/winterthur/',
      '/de/jobs-in-zurich/winterthur/', '/fr/trouver-emploi-zurich/winterthur/',
    ]);
    expect(jobLocationTarget({ canton: 'TI', location: 'Lugano' }, 'it').href).toBe('/cerca-lavoro-ticino/lugano/');
    expect(jobLocationTarget({ canton: 'BS', location: 'Pratteln BL' }, 'it').canton).toBe('BASILEA');
  });

  it('falls back to the canton listing when no page is certain', () => {
    const href = (canton: string | undefined, location: string) =>
      jobLocationTarget({ canton, location }, 'it').href;
    expect(href('ZH', 'Zona industriale')).toBe('/cerca-lavoro-zurigo/');
    expect(href('ZH', 'Lugano')).toBe('/cerca-lavoro-zurigo/');
    // A Ticino municipality without a routed hub.
    expect(href('TI', 'Paradiso')).toBe('/cerca-lavoro-ticino/');
    expect(href(undefined, 'Nowhere-on-earth')).toBe('/cerca-lavoro-svizzera/');
  });

  // A hub the router reads as an ad slug would be replaced by «ad not found».
  it('only links city URLs the router treats as city pages', () => {
    for (const canton of ALL_CANTON_CODES) {
      for (const city of getCantonCities(canton)) {
        const target = jobLocationTarget({ canton, location: city }, 'it');
        if (!target.slug) continue;
        expect(resolveCantonCityHub(canton, city)?.slug).toBe(target.slug);
        const { route } = parsePath(target.href);
        expect(route.jobBoardCity, target.href).toBe(target.slug);
        if (canton !== 'TI') expect(route.staticOverlay, target.href).toBe(true);
      }
    }
  });
});

describe('employer link', () => {
  it('keeps the Ticino employer page', () => {
    expect(jobCompanyTarget({ company: 'Acme SA', canton: 'TI' }, [], 'de').href)
      .toBe('/de/jobs-im-tessin/unternehmen-acme-sa/');
  });

  it('opens the employer page of another canton only when an active job proves it', () => {
    expect(jobCompanyTarget(zurichJob, [colleague], 'it')).toEqual({
      slug: 'azienda-acme-spital', canton: 'ZH', href: '/cerca-lavoro-zurigo/azienda-acme-spital/',
    });
    for (const pool of [[], [{ ...colleague, canton: 'BE' }], [{ ...colleague, company: 'Altra SA' }]]) {
      expect(jobCompanyTarget(zurichJob, pool, 'it'))
        .toEqual({ slug: '', canton: 'ZH', href: '/cerca-lavoro-zurigo/' });
    }
  });
});

describe('expired ad view', () => {
  it('leaves the city hub to the browser, plain or modified click', () => {
    const toJob = vi.fn();
    render(<JobExpiredView job={zurichJob} onNavigateToJob={toJob} />);
    const link = anchor('Winterthur');
    expect(link.getAttribute('href')).toBe('/cerca-lavoro-zurigo/winterthur/');
    expect(taken(link)).toBe(false);
    expect(taken(link, { metaKey: true })).toBe(false);
    expect(toJob).not.toHaveBeenCalled();
  });

  it('opens in-app the same canton listing as the fallback href', () => {
    const toJob = vi.fn();
    render(<JobExpiredView job={{ ...zurichJob, addressLocality: 'Zona industriale' }} onNavigateToJob={toJob} />);
    const link = anchor('Zona industriale');
    expect(link.getAttribute('href')).toBe('/cerca-lavoro-zurigo/');
    expect(taken(link)).toBe(true);
    expect(toJob).toHaveBeenCalledWith('', 'ZH');
  });

  it('passes the canton with the employer page, and lists the canton without one', () => {
    const toCompany = vi.fn();
    const toJob = vi.fn();
    const view = render(
      <JobExpiredView job={zurichJob} activeJobs={[colleague]} onNavigateToCompany={toCompany} onNavigateToJob={toJob} />,
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Acme Spital' })[0]);
    expect(toCompany).toHaveBeenCalledWith('azienda-acme-spital', 'ZH');
    expect(toJob).not.toHaveBeenCalled();
    view.rerender(<JobExpiredView job={zurichJob} onNavigateToCompany={toCompany} onNavigateToJob={toJob} />);
    toCompany.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: 'Acme Spital' })[0]);
    expect(toCompany).not.toHaveBeenCalled();
    expect(toJob).toHaveBeenCalledWith('', 'ZH');
  });
});

describe('vanished ad view', () => {
  const openJobs = [
    { ...colleague, slug: 'cuoco-acme-uster', title: 'Cuoco' },
    { company: 'Altra SA', canton: 'TI', location: 'Lugano', slug: 'cuoco-altra-lugano', title: 'Pizzaiolo' },
  ];

  // Nothing but the section of the URL is proven: no title, employer or place
  // read from the slug may be shown as the ad's.
  it.each([
    ['it', 'Lavoro nel Canton Zurigo: offerte attive', '/cerca-lavoro-zurigo/cuoco-acme-uster/'],
    ['en', 'Jobs in the canton of Zürich: open positions', '/en/find-jobs-zurich/cuoco-acme-uster/'],
    ['de', 'Stellen im Kanton Zürich: offene Angebote', '/de/jobs-in-zurich/cuoco-acme-uster/'],
    ['fr', 'Emploi dans le canton de Zurich : offres ouvertes', '/fr/trouver-emploi-zurich/cuoco-acme-uster/'],
  ] as const)('is the open vacancies of the canton of its URL in %s', (locale, heading, href) => {
    setLocale(locale);
    const { container } = render(<JobOrphanView slug="infermiera-migros-winterthur" canton="ZH" activeJobs={openJobs} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(heading);
    expect(container.textContent).not.toMatch(/Infermiera|Migros|Winterthur|Pizzaiolo/);
    const cards = [...container.querySelectorAll('[data-job-orphan-related-grid] a')];
    expect(cards.map((card) => card.getAttribute('href'))).toEqual([href]);
    const gate = container.querySelector('#job-auth-gate')!;
    expect(gate.compareDocumentPosition(cards[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe('the employer its address suggests', () => {
    beforeEach(() => {
      __resetEmployerHubCounts();
      // The build emitted a hub for Migros: only the view decides whether to link it.
      vi.stubGlobal('fetch', vi.fn(async (url: unknown) => (
        String(url).includes('employer-job-counts') ? { ok: true, json: async () => ({ migros: 50 }) } : { ok: false, json: async () => null })));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      __resetEmployerHubCounts();
    });
    const links = (container: HTMLElement) => ({
      follow: container.querySelector('[data-company-follow-inline]'),
      hub: container.querySelector('a[href*="/aziende/"]'),
    });

    it('is not shown, before or after access, while no open vacancy names it', async () => {
      const { container, rerender } = render(<JobOrphanView slug="infermiera-migros-winterthur" canton="ZH" activeJobs={openJobs} />);
      expect(container.querySelector('#job-auth-gate')).not.toBeNull();
      await act(async () => { await fetchEmployerHubCounts(); });
      expect(links(container)).toEqual({ follow: null, hub: null });
      expect(container.textContent).not.toMatch(/Migros|non è più disponibile/i);
      rerender(<JobOrphanView slug="infermiera-migros-winterthur" canton="ZH" activeJobs={openJobs} hasAccess />);
      await act(async () => { await fetchEmployerHubCounts(); });
      expect(links(container)).toEqual({ follow: null, hub: null });
      expect(container.textContent).not.toMatch(/Migros/i);
    });

    it('gets its hub and its alert from an open vacancy that names it', async () => {
      const proof = { company: 'Migros', companyKey: 'migros', canton: 'ZH', location: 'Zürich', slug: 'cassa-migros-zurich', title: 'Cassa' };
      const { container } = render(<JobOrphanView slug="infermiera-migros-winterthur" canton="ZH" activeJobs={[...openJobs, proof]} />);
      await waitFor(() => expect(links(container).hub).not.toBeNull());
      expect(links(container).hub!.getAttribute('href')).toBe('/aziende/migros/');
      expect(links(container).follow!.getAttribute('data-company-follow-inline')).toBe('migros');
    });
  });

  it('opens a listed vacancy in-app', () => {
    const toJob = vi.fn();
    render(<JobOrphanView slug="infermiera-migros-winterthur" canton="ZH" activeJobs={openJobs} onNavigateToJob={toJob} />);
    fireEvent.click(screen.getByRole('link', { name: /Cuoco/ }));
    expect(toJob).toHaveBeenCalledWith('cuoco-acme-uster');
  });

  // The board owns the canton of the in-app route: it must not drop it.
  it('receives the canton and the active jobs from the board', () => {
    const board = readFileSync('components/community/JobBoard.tsx', 'utf8');
    expect(board.match(/onNavigateToCompany=\{\(slug, canton\) => \{ onJobRouteChange\?\.\(slug, canton\);/g)).toHaveLength(1);
    expect(board.match(/activeJobs=\{sortedJobs\}/g)).toHaveLength(2);
  });
});
