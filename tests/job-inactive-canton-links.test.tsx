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
import { buildPath, parsePath } from '@/services/router';
import { AGGREGATE_KEY, ALL_CANTON_CODES, resolveCantonSection, resolveKnownJobCanton } from '@/build-plugins/shared/cantonSection';
import { landingRoute, UnresolvedJobLandings } from '@/build-plugins/shared/unresolvedJobLanding';
import { getCantonCities, resolveCantonCityHub } from '@/build-plugins/shared/cantonCities';
import { setLocale } from '@/services/i18n';
import { __resetEmployerHubCounts, fetchEmployerHubCounts } from '@/hooks/useEmployerHub';
import type { ExpiredJob } from '@/hooks/useExpiredJob';
import { muteLateActWarnings } from './helpers/muteLateActWarnings';

muteLateActWarnings();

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
    // A declared alias opens the page that lists the ads of its employer.
    expect(jobCompanyTarget({ company: 'Coop Genossenschaft', canton: 'TI' }, [], 'it').href)
      .toBe('/cerca-lavoro-ticino/azienda-coop/');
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

  // One URL, two writers: the build when it has a page, the view when it is opened
  // in the app. Same heading, same «all jobs» page, and a list inside that scope.
  describe.each(LOCALES)('has the scope the build gives the same URL in %s', (locale) => {
    const pool = ['TI', 'ZH', 'BE'].flatMap((canton) => [1, 2, 3].map((n) => ({
      company: `Ditta ${canton}${n}`, canton, location: '', slug: `posto-${canton.toLowerCase()}-${n}`, title: `Posto ${canton} ${n}`,
    })));
    const boardPath = (canton: string | null) => buildPath({ activeTab: 'job-board', jobBoardCanton: canton ?? AGGREGATE_KEY }, locale);
    const landings = new UnresolvedJobLandings({
      locales: [locale],
      jobs: pool,
      titleFor: (job) => job.title,
      hrefFor: (job) => buildPath({ activeTab: 'job-board', jobBoardCanton: job.canton, jobSlug: job.slug }, locale),
      linkAttrsFor: () => '',
      cantonFor: (job) => resolveKnownJobCanton(job),
      boardPathFor: (_, canton) => boardPath(canton),
      esc: String,
    });

    it.each([
      // The historic Ticino section once held every canton: it proves none.
      ['Ticino', 'TI', null],
      ['a canton', 'ZH', 'ZH'],
      ['Switzerland', AGGREGATE_KEY, null],
    ])('for the section of %s', (_, section, scope) => {
      setLocale(locale);
      const slug = 'annuncio-senza-ruolo-e-luogo';
      const url = buildPath({ activeTab: 'job-board', jobBoardCanton: section, jobSlug: slug }, locale);
      expect(url).toContain(`/${resolveCantonSection(locale, section)}/${slug}/`);
      const route = landingRoute(locale, url);
      expect(route).toEqual({ slug, routeCanton: scope });
      const built = landings.page(locale, slug, { routeCanton: route.routeCanton, hasDemand: true });

      const { container } = render(<JobOrphanView slug={slug} canton={parsePath(url).route.jobBoardCanton} activeJobs={pool} />);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(built.heading);
      expect(container.querySelector(`a[href="${built.boardPath}"]`)).not.toBeNull();
      expect(built.boardPath).toBe(boardPath(scope));
      const listed = [...container.querySelectorAll('[data-job-orphan-related-grid] a')].map((card) => card.getAttribute('href')!);
      const inScope = pool.filter((job) => !scope || job.canton === scope)
        .map((job) => buildPath({ activeTab: 'job-board', jobBoardCanton: job.canton, jobSlug: job.slug }, locale));
      expect(listed).toEqual(inScope.slice(0, 6));
      for (const href of listed) expect(built.sectionsHtml).toContain(`href="${href}"`);
    });
  });

  // The board loads the ads of the section it is in: under «Lavoro in Svizzera»
  // the Ticino section lists Ticino only, and the list has to say so.
  it.each([
    ['it', 'Lavoro in Svizzera: offerte attive', 'Posizioni attive simili', 'nel Canton Ticino'],
    ['en', 'Jobs in Switzerland: open positions', 'Similar active jobs', 'in the canton of Ticino'],
    ['de', 'Stellen in der Schweiz: offene Angebote', 'Ähnliche offene Stellen', 'im Kanton Tessin'],
    ['fr', 'Emploi en Suisse : offres ouvertes', 'Postes similaires ouverts', 'dans le canton du Tessin'],
  ] as const)('names the only canton its list holds in %s', (locale, heading, list, where) => {
    setLocale(locale);
    const ads = (...cantons: string[]) => cantons.map((canton, n) => (
      { company: `Ditta ${n}`, canton, location: '', slug: `posto-${n}`, title: `Posto ${n}` }));
    const listTitle = (activeJobs: ReturnType<typeof ads>) => {
      const { container, unmount } = render(<JobOrphanView slug="annuncio-senza-luogo" canton="TI" activeJobs={activeJobs} />);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(heading);
      const title = container.querySelector('[data-job-orphan-related-grid]')!.parentElement!.querySelector('h2')!.textContent;
      unmount();
      return title;
    };
    expect(listTitle(ads('TI', 'TI', 'TI'))).toBe(`${list} ${where}`);
    expect(listTitle(ads('TI', 'ZH', 'TI'))).toBe(list);
    // Only the six ads on the page count.
    expect(listTitle(ads('TI', 'TI', 'TI', 'TI', 'TI', 'TI', 'ZH'))).toBe(`${list} ${where}`);
  });

  it('takes the canton of a page the build wrote from that page', () => {
    const seeded = window as unknown as { __STATIC_BODY_HTML__?: string };
    const listing = (h1: string) => {
      seeded.__STATIC_BODY_HTML__ = `${h1}<section><ul><li><a href="/cerca-lavoro-ticino/x/">X</a> — Lugano</li></ul></section>`;
      const { container, unmount } = render(<JobOrphanView slug="cuoco-lugano" canton="TI" />);
      const hrefs = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'));
      unmount();
      return hrefs;
    };
    try {
      expect(listing('<h1 data-job-landing="TI">Lavoro da cuoco a Lugano: offerte attive</h1>')).toContain('/cerca-lavoro-ticino/');
      expect(listing('<h1 data-job-landing="">Lavoro in Svizzera: offerte attive</h1>')).toContain('/cerca-lavoro-svizzera/');
      // The page of a proven ad keeps the listing of its section.
      expect(listing('<h1>Cuoco, Osteria Uno</h1>')).toContain('/cerca-lavoro-ticino/');
    } finally { delete seeded.__STATIC_BODY_HTML__; }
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
