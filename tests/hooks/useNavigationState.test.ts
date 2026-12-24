import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('@/services/router', () => ({
  parsePath: vi.fn(() => ({
    route: { activeTab: 'calculator' as const },
    locale: 'it' as const,
  })),
  parseHashToPath: vi.fn(() => null),
  pushRoute: vi.fn(),
  preservedSearch: vi.fn(() => ''),
  replaceRoute: vi.fn(),
  getSeoSection: vi.fn(() => 'home'),
  updatePathForLocale: vi.fn(),
  scrollToAnchor: vi.fn(() => false),
  preloadBlogData: vi.fn(() => Promise.resolve()),
  resolveBlogSlug: vi.fn(() => null),
  getLocalizedJobSlug: vi.fn((slug: string) => slug),
  preloadSwissData: vi.fn(() => Promise.resolve()),
  resolveSwissSlug: vi.fn(() => null),
  learnRuntimeBlogSlugs: vi.fn(),
  learnRuntimeSwissSlugs: vi.fn(),
  // The resolver is told WHICH URL it is recovering a body for, so it never has
  // to infer it from a document that may already have navigated away.
  buildPath: vi.fn((route: { blogSlug?: string; blogArticle?: string }) =>
    `/articoli-frontaliere/${route.blogSlug ?? route.blogArticle ?? ''}/`),
}));

// Dynamically imported by the hook, so the mock has to be registered here.
vi.mock('@/services/runtimeArticleResolution', () => ({
  adoptRuntimeArticle: vi.fn(() => Promise.resolve(null)),
}));

vi.mock('@/services/i18n', () => ({
  setLocale: vi.fn(),
  onLocaleChange: vi.fn(() => vi.fn()), // returns unsubscribe fn
  getCantonI18nParams: () => ({} as Record<string, string>),
}));

vi.mock('@/services/prefetch', () => ({
  prefetchTab: vi.fn(),
}));

vi.mock('@/hooks/seoHelpers', () => ({
  enableRuntimeSeo: vi.fn(),
  updateMetaTags: vi.fn(),
  trackSectionView: vi.fn(),
  loadSeoService: vi.fn(() => Promise.resolve({ applyNotFoundSeo: vi.fn() })),
}));

// seoService is mocked globally in tests/setup.tsx (includes applyNotFoundSeo).
// No local override needed — setup.tsx mock is sufficient.

vi.mock('@/services/analyticsProxy', () => ({
  Analytics: {
    trackTabNavigation: vi.fn(),
    trackFunnelStep: vi.fn(),
  },
  unlockAchievement: vi.fn(),
}));

const navExperiment = vi.hoisted(() => ({
  followsPublishedPage: vi.fn(() => false),
  loadNavArm: vi.fn(async () => null),
}));
vi.mock('@/services/navExperiment', () => navExperiment);

import { useNavigationState } from '@/hooks/useNavigationState';
import { buildPath, preservedSearch, pushRoute, parseHashToPath, parsePath, preloadBlogData, resolveBlogSlug, learnRuntimeBlogSlugs, getSeoSection } from '@/services/router';
import { adoptRuntimeArticle } from '@/services/runtimeArticleResolution';
import { adoptStaticFallbackIntoRoot, shouldAdoptStaticFallbackIntoRoot } from '@/services/staticFallbackHandoff';
import { __resetStaticArticleFallback, stashStaticArticleFallback } from '@/services/staticArticleFallback';
import { prefetchTab } from '@/services/prefetch';
import { updateMetaTags, trackSectionView } from '@/hooks/seoHelpers';
import { Analytics, unlockAchievement } from '@/services/analyticsProxy';

describe('useNavigationState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('scrolls to the top when the section changes, not over a page just opened', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { result } = renderHook(() => useNavigationState());
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => result.current.setActiveTab('guida'));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    scrollTo.mockRestore();
  });

  it('still opens an offer from its top', () => {
    const parse = vi.mocked(parsePath);
    const original = parse.getMockImplementation()!;
    parse.mockImplementation(() => ({ route: { activeTab: 'job-board', jobSlug: 'custode' }, locale: 'it' }));
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      renderHook(() => useNavigationState());
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    } finally {
      parse.mockImplementation(original);
      scrollTo.mockRestore();
    }
  });

  it.each(['trusted', 'programmatic', 'query', 'different-section', 'different-entry'] as const)(
    'consumes an exact archive link only once for %s navigation',
    (navigation) => {
      const archive = '/articoli-svizzera/tutti/';
      const path = '/articoli-svizzera/known-article/';
      const route = { activeTab: 'blog', blogSection: 'svizzera', swissArticle: 'known-id' } as ReturnType<typeof parsePath>['route'];
      const parse = vi.mocked(parsePath);
      const build = vi.mocked(buildPath);
      const push = vi.mocked(pushRoute);
      const originalParse = parse.getMockImplementation()!;
      const originalBuild = build.getMockImplementation()!;
      const originalPush = push.getMockImplementation()!;
      parse.mockImplementation((pathname) => pathname === path ? { route, locale: 'it' } : {
        route: { activeTab: 'blog', staticOverlay: true, blogSection: navigation === 'different-section' ? 'frontaliere' : 'svizzera' },
        locale: 'it',
      });
      build.mockImplementation((destination, locale) => destination.swissArticle ? path : originalBuild(destination, locale));
      push.mockImplementation((destination) => {
        if (destination.swissArticle && window.location.pathname !== path) window.history.pushState({ route }, '', path);
      });
      window.history.replaceState({}, '', archive);
      const listen = vi.spyOn(document, 'addEventListener');
      const link = document.createElement('a');
      link.href = navigation === 'query' ? path + '?utm_source=test' : path;
      try {
        const { result } = renderHook(() => useNavigationState());
        const click = [...listen.mock.calls].reverse().find(([event]) => event === 'click')?.[1] as EventListener;
        const preventDefault = vi.fn();
        act(() => click({
          target: link, button: 0, isTrusted: navigation !== 'programmatic', preventDefault,
        } as unknown as Event));
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(window.location.pathname).toBe(path);
        if (navigation === 'different-entry') window.history.pushState({ route }, '', path);
        const isCurrentEntry = result.current.consumeStaticArticleListClick('svizzera:known-id:it', path);
        if (navigation === 'trusted') {
          expect(isCurrentEntry?.()).toBe(true);
          window.history.pushState({ route }, '', path);
          expect(isCurrentEntry?.()).toBe(false);
        } else {
          expect(isCurrentEntry).toBeNull();
        }
        expect(result.current.consumeStaticArticleListClick('svizzera:known-id:it', path)).toBeNull();
      } finally {
        listen.mockRestore();
        parse.mockImplementation(originalParse);
        build.mockImplementation(originalBuild);
        push.mockImplementation(originalPush);
      }
    },
  );

  it.each(['resolved', 'different-canonical', 'unknown', 'different-entry', 'entry-before-resolution'] as const)(
    'carries the original archive click through runtime resolution only when %s matches',
    async (outcome) => {
      const archive = '/articoli-frontaliere/tutti/';
      const slug = 'fixture-archive-published-slug';
      const id = 'fixture-archive-runtime-id';
      const path = `/articoli-frontaliere/${slug}/`;
      const route = { activeTab: 'blog' as const, blogSlug: slug };
      const parse = vi.mocked(parsePath);
      const build = vi.mocked(buildPath);
      const push = vi.mocked(pushRoute);
      const resolveRuntime = vi.mocked(adoptRuntimeArticle);
      const originalParse = parse.getMockImplementation()!;
      const originalBuild = build.getMockImplementation()!;
      const originalPush = push.getMockImplementation()!;
      parse.mockImplementation((pathname) => pathname === path ? { route, locale: 'it' } : {
        route: { activeTab: 'blog', staticOverlay: true }, locale: 'it',
      });
      build.mockImplementation((destination, locale) => destination.blogArticle
        ? outcome === 'different-canonical' ? '/articoli-frontaliere/another-published-slug/' : path
        : originalBuild(destination, locale));
      push.mockImplementation((destination) => {
        if (destination.blogSlug && window.location.pathname !== path) window.history.pushState({ route }, '', path);
      });
      let finishResolution!: (value: Awaited<ReturnType<typeof adoptRuntimeArticle>>) => void;
      if (outcome !== 'entry-before-resolution') {
        resolveRuntime.mockReturnValueOnce(new Promise((resolve) => { finishResolution = resolve; }));
      }
      window.history.replaceState({}, '', archive);
      const listen = vi.spyOn(document, 'addEventListener');
      const link = document.createElement('a');
      link.href = path;
      try {
        const { result } = renderHook(() => useNavigationState());
        let finishPreload!: () => void;
        if (outcome === 'entry-before-resolution') {
          vi.mocked(preloadBlogData).mockReturnValueOnce(new Promise((resolve) => { finishPreload = resolve; }));
        }
        const click = [...listen.mock.calls].reverse().find(([event]) => event === 'click')?.[1] as EventListener;
        await act(async () => click({
          target: link, button: 0, isTrusted: true, preventDefault: vi.fn(),
        } as unknown as Event));
        if (outcome === 'entry-before-resolution') {
          window.history.pushState({ route }, '', path);
          await act(async () => finishPreload());
          expect(resolveRuntime).not.toHaveBeenCalled();
          expect(result.current.blogArticle).toBeNull();
          return;
        }
        await vi.waitFor(() => expect(resolveRuntime).toHaveBeenCalledExactlyOnceWith(
          'frontaliere', 'it', slug, { path, deferBodyToArticleView: true },
        ));
        expect(result.current.blogArticle).toBeNull();
        if (outcome === 'different-entry') window.history.pushState({ route }, '', path);
        await act(async () => finishResolution(outcome === 'unknown' ? null : {
          id, slugs: { it: slug }, renderable: false, bodyDeferred: true,
        }));
        const recovery = result.current.consumeStaticArticleListClick(`frontaliere:${id}:it`, path);
        if (outcome === 'resolved') {
          expect(result.current.blogArticle).toBe(id);
          expect(recovery?.()).toBe(true);
        } else {
          expect(result.current.blogArticle).toBeNull();
          expect(recovery).toBeNull();
        }
        expect(result.current.consumeStaticArticleListClick(`frontaliere:${id}:it`, path)).toBeNull();
      } finally {
        listen.mockRestore();
        parse.mockImplementation(originalParse);
        build.mockImplementation(originalBuild);
        push.mockImplementation(originalPush);
      }
    },
  );

  it('initializes from parsePath result', () => {
    const { result } = renderHook(() => useNavigationState());

    expect(result.current.activeTab).toBe('calculator');
    expect(result.current.calcolatoreSubTab).toBe('calculator');
    expect(result.current.confrontiSubTab).toBe('exchange');
    expect(result.current.fiscoSubTab).toBe('tax-return');
    expect(result.current.guidaSubTab).toBe('first-day');
    expect(result.current.vitaSubTab).toBe('living-ch');
    expect(result.current.statsSubTab).toBe('overview');
  });

  it('deep-link state starts as null', () => {
    const { result } = renderHook(() => useNavigationState());

    expect(result.current.blogArticle).toBeNull();
    expect(result.current.seoLanding).toBeNull();
    expect(result.current.glossaryTerm).toBeNull();
    expect(result.current.borderCrossing).toBeNull();
    expect(result.current.jobSlug).toBeNull();
    expect(result.current.showApiStatus).toBe(false);
  });

  describe('nav-v1: job links of a phone', () => {
    const clickLink = () => {
      const link = document.createElement('a');
      link.href = '/cerca-lavoro-ticino/magazziniere-esempio-chiasso/';
      document.body.appendChild(link);
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      // Observed after the hook's own document listener, then stops jsdom navigating.
      let takenByApp = false;
      const seen = (e: Event) => { takenByApp = e.defaultPrevented; e.preventDefault(); };
      window.addEventListener('click', seen);
      act(() => { link.dispatchEvent(event); });
      window.removeEventListener('click', seen);
      link.remove();
      return takenByApp;
    };

    it('leaves a link the test hands to the browser', () => {
      navExperiment.followsPublishedPage.mockReturnValueOnce(true);
      renderHook(() => useNavigationState());
      expect(clickLink()).toBe(false);
      expect(pushRoute).not.toHaveBeenCalled();
    });

    it('takes the same link into the app otherwise', () => {
      renderHook(() => useNavigationState());
      expect(clickLink()).toBe(true);
      expect(pushRoute).toHaveBeenCalledTimes(1);
    });

    it('enrols only where the prerendered job list is on screen', () => {
      renderHook(() => useNavigationState()).unmount();
      expect(navExperiment.loadNavArm).not.toHaveBeenCalled();
      const main = document.createElement('main');
      main.className = 'seo-static-content job-board-static-content';
      document.body.appendChild(main);
      renderHook(() => useNavigationState()).unmount();
      main.remove();
      expect(navExperiment.loadNavArm).toHaveBeenCalledTimes(1);
    });
  });

  describe('clicks to a calculator index page', () => {
    function clickFrom(start: string, href: string) {
      window.history.replaceState({}, '', start);
      const listen = vi.spyOn(document, 'addEventListener');
      const link = document.createElement('a');
      link.href = href;
      const preventDefault = vi.fn();
      try {
        renderHook(() => useNavigationState());
        const click = [...listen.mock.calls].reverse().find(([event]) => event === 'click')?.[1] as EventListener;
        act(() => click({ target: link, button: 0, isTrusted: true, preventDefault } as unknown as Event));
      } finally {
        listen.mockRestore();
      }
      return Object.assign(preventDefault, { link });
    }

    it.each([
      ['/', '/calcola-stipendio/'],
      ['/articoli-frontaliere/fixture/', '/calcola-stipendio/'],
      ['/en/cross-border-articles/fixture/', '/en/calculate-salary/'],
      ['/de/grenzgaenger-artikel/fixture/', '/de/gehalt-berechnen/'],
      ['/fr/articles-frontalier/fixture/', '/fr/calculer-salaire/'],
    ])('leaves the click from %s to %s to the browser', (start, target) => {
      expect(clickFrom(start, `${target}?utm_source=test`)).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe(start);
    });

    it.each([
      ['/calcola-stipendio/', '?ne=x&ac=abc'],
      ['/calcola-stipendio/?utm_source=test', '?utm_source=test&ne=x&ac=abc'],
    ])('carries the preserved query of the current page onto %s', (href, expected) => {
      vi.mocked(preservedSearch).mockReturnValueOnce('?ne=x&ac=abc');
      expect(clickFrom('/?ne=x&ac=abc', href).link.getAttribute('href')).toContain(`/calcola-stipendio/${expected}`);
    });

    it('lets the link win over a carried key and leaves a plain link untouched', () => {
      vi.mocked(preservedSearch).mockReturnValueOnce('?utm_source=old');
      expect(clickFrom('/?utm_source=old', '/calcola-stipendio/?utm_source=new').link.getAttribute('href'))
        .toBe('/calcola-stipendio/?utm_source=new');
      expect(clickFrom('/', '/calcola-stipendio/').link.getAttribute('href')).toBe('/calcola-stipendio/');
    });

    it('keeps in-page clicks on the index inside the app', () => {
      expect(clickFrom('/calcola-stipendio/', '/calcola-stipendio/')).toHaveBeenCalledOnce();
      expect(window.location.pathname).toBe('/calcola-stipendio/');
    });
  });

  describe('query-only navigation', () => {
    it.each([
      ['/automatizza-ricerca-lavoro-svizzera/', '?application_concierge_service_id=service-1', '&application_concierge_application_id=child-1', '&application_concierge_application_id=child-2'],
      ['/cerca-lavoro-zurigo/example/', '?concierge_service=service-1', '&concierge_proposal=proposal-1', '&concierge_proposal=proposal-2'],
    ])('updates the view when reopening or switching a query detail on %s', (pathname, parent, first, second) => {
      window.history.replaceState({}, '', pathname + parent);
      const { result } = renderHook(() => useNavigationState());
      expect(result.current.locationSearch).toBe(parent);

      for (const search of [parent + first, parent, parent + first, parent + second]) {
        const link = document.createElement('a');
        link.href = pathname + search;
        document.body.appendChild(link);
        try {
          act(() => { link.click(); });
          expect(window.location.search).toBe(search);
          expect(result.current.locationSearch).toBe(search);
        } finally {
          link.remove();
        }
      }
    });

    it('updates query-driven views on back/forward even when the pathname does not change', () => {
      const pathname = '/automatizza-ricerca-lavoro-svizzera/';
      const parent = '?application_concierge_service_id=service-1';
      const child = parent + '&application_concierge_application_id=child-1';
      window.history.replaceState({}, '', pathname + child);
      const { result } = renderHook(() => useNavigationState());

      for (const search of [parent, child, '']) {
        act(() => {
          window.history.replaceState({}, '', pathname + search);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        expect(result.current.locationSearch).toBe(search);
      }
    });
  });

  it('prefetches active tab on mount', () => {
    renderHook(() => useNavigationState());
    expect(prefetchTab).toHaveBeenCalledWith('calculator');
  });

  it('exports all required setters and handlers', () => {
    const { result } = renderHook(() => useNavigationState());

    // Setters
    expect(typeof result.current.setActiveTab).toBe('function');
    expect(typeof result.current.setCalcolatoreSubTab).toBe('function');
    expect(typeof result.current.setConfrontiSubTab).toBe('function');
    expect(typeof result.current.setFiscoSubTab).toBe('function');
    expect(typeof result.current.setGuidaSubTab).toBe('function');
    expect(typeof result.current.setVitaSubTab).toBe('function');
    expect(typeof result.current.setStatsSubTab).toBe('function');
    expect(typeof result.current.setBlogArticle).toBe('function');
    expect(typeof result.current.setSeoLanding).toBe('function');
    expect(typeof result.current.setGlossaryTerm).toBe('function');
    expect(typeof result.current.setBorderCrossing).toBe('function');
    expect(typeof result.current.setJobSlug).toBe('function');
    expect(typeof result.current.setTaxReturnCountry).toBe('function');
    expect(typeof result.current.setShowApiStatus).toBe('function');

    // Handlers
    expect(typeof result.current.handleTabChange).toBe('function');
    expect(typeof result.current.handleSearchNavigate).toBe('function');

    // Refs
    expect(result.current.suppressNextRouteSyncForTabRef).toBeDefined();
    expect(result.current.suppressNextRouteSyncForTabRef.current).toBeNull();
  });

  describe('handleTabChange', () => {
    it('updates activeTab and pushes route', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => {
        result.current.handleTabChange('confronti');
      });

      expect(result.current.activeTab).toBe('confronti');
      expect(Analytics.trackTabNavigation).toHaveBeenCalledWith('calculator', 'confronti');
      expect(pushRoute).toHaveBeenCalled();
      expect(updateMetaTags).toHaveBeenCalled();
      expect(trackSectionView).toHaveBeenCalled();
    });

    it('tracks funnel step for confronti tab', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => {
        result.current.handleTabChange('confronti');
      });

      expect(Analytics.trackFunnelStep).toHaveBeenCalledWith('compare', { from_tab: 'calculator' });
    });

    it('unlocks achievements for specific tabs', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => { result.current.handleTabChange('guida'); });
      expect(unlockAchievement).toHaveBeenCalledWith('guide_reader');

      act(() => { result.current.handleTabChange('stats'); });
      expect(unlockAchievement).toHaveBeenCalledWith('stats_checker');

      act(() => { result.current.handleTabChange('fisco'); });
      expect(unlockAchievement).toHaveBeenCalledWith('pension_planner');
    });

    it('opens the job board root from an open posting', () => {
      const { result } = renderHook(() => useNavigationState());
      act(() => { result.current.setJobSlug('software-engineer-lugano'); });

      act(() => { result.current.handleTabChange('job-board'); });

      expect(result.current.jobSlug).toBeNull();
      expect(pushRoute).toHaveBeenLastCalledWith({ activeTab: 'job-board' });
    });

    it('clears seoLanding when navigating away from calculator', () => {
      const { result } = renderHook(() => useNavigationState());

      // Set a seoLanding value
      act(() => { result.current.setSeoLanding('salary-60000' as any); });

      // Navigate away
      act(() => { result.current.handleTabChange('confronti'); });

      expect(result.current.seoLanding).toBeNull();
    });
  });

  describe('handleSearchNavigate', () => {
    it('navigates to tab with subTab', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => {
        result.current.handleSearchNavigate('confronti', 'health');
      });

      expect(result.current.activeTab).toBe('confronti');
      expect(result.current.confrontiSubTab).toBe('health');
      expect(pushRoute).toHaveBeenCalled();
    });

    it('sets suppressNextRouteSyncForTabRef then clears it in sub-tab effect', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => {
        result.current.handleSearchNavigate('fisco', 'pension');
      });

      // The ref is set to 'fisco' by handleSearchNavigate, then the fisco
      // sub-tab effect fires and clears it to null. That's correct behavior:
      // the ref prevents the sub-tab effect from pushing a duplicate route.
      expect(result.current.suppressNextRouteSyncForTabRef.current).toBeNull();
      expect(result.current.fiscoSubTab).toBe('pension');
    });
  });

  it('updates SEO when navigating to a pharmacy route in the SPA', () => {
    const { result } = renderHook(() => useNavigationState());
    const pharmacyRoute = {
      activeTab: 'vita' as const,
      pharmacyPath: { kind: 'hub' as const, locale: 'it' as const },
      staticOverlay: false,
    };
    vi.mocked(parsePath).mockReturnValue({ route: pharmacyRoute, locale: 'it' } as never);
    vi.mocked(getSeoSection).mockReturnValue('pharmacy-hub');

    act(() => {
      window.history.pushState({}, '', '/farmacie/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(result.current.pharmacyPath).toEqual(pharmacyRoute.pharmacyPath);
    expect(updateMetaTags).toHaveBeenCalledWith('pharmacy-hub');
    expect(trackSectionView).toHaveBeenCalledWith('pharmacy-hub');
  });

  // Regression: legacy-redirect useEffect must not drop ?ne=…&ac=… autologin
  // params when canonicalizing legacy paths on mount. See commit 315e2ac0e.
  describe('legacy-redirect query string preservation', () => {
    const AUTOLOGIN_SEARCH = '?ne=user%40example.com&ac=deadbeef&utm_medium=newsletter';

    it('preserves search when rewriting /calculator → /', () => {
      window.history.replaceState({}, '', '/calculator' + AUTOLOGIN_SEARCH);
      renderHook(() => useNavigationState());
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe(AUTOLOGIN_SEARCH);
    });

    it('preserves search when rewriting /stats → /statistiche', () => {
      window.history.replaceState({}, '', '/stats' + AUTOLOGIN_SEARCH);
      renderHook(() => useNavigationState());
      expect(window.location.pathname).toBe('/statistiche');
      expect(window.location.search).toBe(AUTOLOGIN_SEARCH);
    });

    it('preserves search when rewriting /guide → /guida-frontaliere', () => {
      window.history.replaceState({}, '', '/guide' + AUTOLOGIN_SEARCH);
      renderHook(() => useNavigationState());
      expect(window.location.pathname).toBe('/guida-frontaliere');
      expect(window.location.search).toBe(AUTOLOGIN_SEARCH);
    });

    // Le pagine indice del calcolatore hanno un URL e un canonical propri: se
    // l'hook le riporta alla home, il pannello che vive solo lì non si monta.
    it.each(['/calcola-stipendio/', '/en/calculate-salary/', '/de/gehalt-berechnen/', '/fr/calculer-salaire/'])(
      'keeps %s and its search on mount',
      (path) => {
        window.history.replaceState({}, '', path + AUTOLOGIN_SEARCH);
        renderHook(() => useNavigationState());
        expect(window.location.pathname).toBe(path);
        expect(window.location.search).toBe(AUTOLOGIN_SEARCH);
      },
    );

    it('preserves search when migrating legacy hash URL', () => {
      vi.mocked(parseHashToPath).mockReturnValueOnce('/compara-servizi/cambio-franco-euro');
      window.history.replaceState({}, '', '/' + AUTOLOGIN_SEARCH + '#/comparatori/cambio-valuta');
      renderHook(() => useNavigationState());
      expect(window.location.pathname).toBe('/compara-servizi/cambio-franco-euro');
      expect(window.location.search).toBe(AUTOLOGIN_SEARCH);
    });
  });

  describe('state setters', () => {
    it('setActiveTab updates state', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => { result.current.setActiveTab('blog'); });
      expect(result.current.activeTab).toBe('blog');
    });

    it('setBlogArticle updates state', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => { result.current.setBlogArticle('test-article' as any); });
      expect(result.current.blogArticle).toBe('test-article');
    });

    it('setJobSlug updates state', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => { result.current.setJobSlug('some-job-slug'); });
      expect(result.current.jobSlug).toBe('some-job-slug');
    });
  });

  // Issue #4974 item 3. An article published after the last deploy is missing
  // from the compiled slug map, so parsePath hands back `blogSlug` and never
  // `blogArticle`. The SPA then rendered the hub list over a correct article
  // page — measured 2026-08-04 on 17 live URLs, h1 going from the article
  // title to "Guida Frontaliere" on hydration.
  describe('unresolved article slug', () => {
    const useFakeArticleTimers = () => vi.useFakeTimers();
    const interactWithStaticArticle = async () => {
      await act(async () => {
        // Bubble a keyboard event from the page to the window-level listener.
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await vi.advanceTimersByTimeAsync(50);
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    const settleArticleResolution = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    const STATIC_ARTICLE = '<div id="root"></div>'
      + '<main class="seo-static-content"><article class="ft-blog-article">'
      + '<h1>Poste Italiane cerca consulenti finanziari in Varese</h1>'
      + '<section><h2>Contesto</h2><p>Testo.</p></section>'
      + '</article></main>';

    const pendingArticleRoute = () => {
      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'blog' as const, blogSlug: 'poste-italiane-consulenti-finanziari-varese' },
        locale: 'it' as const,
      } as never);
    };

    beforeEach(() => {
      document.body.innerHTML = STATIC_ARTICLE;
      pendingArticleRoute();
      vi.mocked(resolveBlogSlug).mockReturnValue(null as never);
    });

    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = '';
      __resetStaticArticleFallback();
      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'calculator' as const },
        locale: 'it' as const,
      } as never);
    });

    it('hands the page to the static article instead of the hub list, from the first frame', () => {
      const { result } = renderHook(() => useNavigationState());
      const root = document.getElementById('root')!;
      const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
      // staticOverlay is what makes App.tsx skip its own <main> and leave the
      // shard's article visible. It must be true synchronously — a value set
      // only after the async resolution would still flash the hub list.
      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.blogArticle).toBeNull();
      expect(result.current.articleStaticFallbackKey).toBe(
        'frontaliere:poste-italiane-consulenti-finanziari-varese:it',
      );

      // This is the same startup sequence as index.tsx: the shared decision
      // must leave the real DOM article outside #root before the hook owns it.
      const { route } = parsePath(window.location.pathname);
      expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'article', true)).toBe(false);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
      expect(root.contains(fallback)).toBe(false);
    });

    it('keeps the static article outside #root while the initial owner is unresolved', () => {
      const { result } = renderHook(() => useNavigationState());
      const root = document.getElementById('root')!;
      const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;

      expect(result.current.staticOverlay).toBe(true);
      const { route } = parsePath(window.location.pathname);
      const shouldAdopt = shouldAdoptStaticFallbackIntoRoot(route, false, 'article', true);
      if (shouldAdopt) adoptStaticFallbackIntoRoot(root, fallback);

      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
      expect(root.contains(fallback)).toBe(false);
    });

    it('keeps the static article visible without interaction or takeover', async () => {
      useFakeArticleTimers();
      const { result } = renderHook(() => useNavigationState());

      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

      const fallback = document.querySelector<HTMLElement>('main.seo-static-content article.ft-blog-article');
      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.blogArticle).toBeNull();
      expect(fallback).not.toBeNull();
      expect(fallback!.isConnected).toBe(true);
      expect(document.getElementById('root')!.contains(fallback)).toBe(false);
      expect(adoptRuntimeArticle).not.toHaveBeenCalled();
    });

    it('resolves an SPA article route without a static snapshot or interaction', async () => {
      const articleId = 'poste-italiane-consulenti-finanziari-varese';
      document.body.innerHTML = '<div id="root"></div>';
      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'calculator' as const },
        locale: 'it' as const,
      } as never);
      const { result } = renderHook(() => useNavigationState());

      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'blog' as const, blogSlug: articleId },
        locale: 'it' as const,
      } as never);
      vi.mocked(resolveBlogSlug).mockReturnValue(null as never);
      vi.mocked(adoptRuntimeArticle).mockResolvedValue({
        id: articleId,
        slugs: { it: articleId },
        renderable: true,
      });

      await act(async () => {
        window.history.pushState({}, '', `/articoli-frontaliere/${articleId}/`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });

      expect(result.current.staticOverlay).toBe(false);
      await vi.waitFor(() => expect(result.current.blogArticle).toBe(articleId));
      expect(adoptRuntimeArticle).toHaveBeenCalledWith(
        'frontaliere',
        'it',
        articleId,
        { path: `/articoli-frontaliere/${articleId}/` },
      );
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).toBeNull();
    });

    it('does not stamp the hub\'s SEO over the article\'s own head', () => {
      renderHook(() => useNavigationState());
      expect(updateMetaTags).not.toHaveBeenCalled();
      expect(trackSectionView).not.toHaveBeenCalled();
    });

    it('stays on the static article when the corpus API cannot resolve the slug', async () => {
      useFakeArticleTimers();
      vi.mocked(adoptRuntimeArticle).mockResolvedValue(null);
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.blogArticle).toBeNull();
    });

    it('stays on the static article when the corpus API throws', async () => {
      useFakeArticleTimers();
      vi.mocked(adoptRuntimeArticle).mockRejectedValue(new Error('offline'));
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.blogArticle).toBeNull();
    });

    it('stays on the static article when the id resolves but the page cannot be drawn', async () => {
      useFakeArticleTimers();
      vi.mocked(adoptRuntimeArticle).mockResolvedValue({
        id: 'poste-italiane-consulenti-finanziari-varese',
        slugs: { it: 'poste-italiane-consulenti-finanziari-varese' },
        renderable: false,
      });
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.blogArticle).toBeNull();
      // The pair is still learned: canonical URLs and the language switcher
      // point at the real article even when the SPA does not render it.
      expect(learnRuntimeBlogSlugs).toHaveBeenCalledWith(
        'poste-italiane-consulenti-finanziari-varese',
        { it: 'poste-italiane-consulenti-finanziari-varese' },
      );
    });

    it('tells the resolver WHICH url it is resolving, so no body can be misattributed', async () => {
      useFakeArticleTimers();
      vi.mocked(adoptRuntimeArticle).mockResolvedValue(null);
      renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      // Without this the resolver falls back to reading `location`/the stash,
      // which after a client-side navigation describes the PREVIOUS article —
      // how the daily brief became the body of everything opened after it.
      expect(adoptRuntimeArticle).toHaveBeenCalledWith(
        'frontaliere',
        'it',
        'poste-italiane-consulenti-finanziari-varese',
        { path: '/articoli-frontaliere/poste-italiane-consulenti-finanziari-varese/' },
      );
    });

    it('takes over only once the article is fully resolved', async () => {
      useFakeArticleTimers();
      const adoptedArticle = {
        id: 'poste-italiane-consulenti-finanziari-varese',
        slugs: { it: 'poste-italiane-consulenti-finanziari-varese' },
        renderable: true,
      };
      let resolveAdoption!: (article: typeof adoptedArticle) => void;
      vi.mocked(adoptRuntimeArticle).mockReturnValueOnce(new Promise((resolve) => {
        resolveAdoption = resolve;
      }));
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      expect(adoptRuntimeArticle).toHaveBeenCalledTimes(1);
      expect(result.current.blogArticle).toBeNull();
      expect(result.current.staticOverlay).toBe(true);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();

      await act(async () => { resolveAdoption(adoptedArticle); });

      expect(result.current.blogArticle).toBe('poste-italiane-consulenti-finanziari-varese');
      expect(result.current.staticOverlay).toBe(false);
      expect(result.current.articleStaticFallbackKey).toBe(
        'frontaliere:poste-italiane-consulenti-finanziari-varese:it',
      );
      const fallback = document.querySelector<HTMLElement>('main.seo-static-content article.ft-blog-article');
      expect(fallback).not.toBeNull();
      expect(document.getElementById('root')!.contains(fallback)).toBe(false);
    });

    it('never reaches the network for an article this build already ships', async () => {
      useFakeArticleTimers();
      vi.mocked(resolveBlogSlug).mockReturnValue('poste-italiane-consulenti-finanziari-varese' as never);
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();

      expect(result.current.blogArticle).toBe('poste-italiane-consulenti-finanziari-varese');
      expect(result.current.staticOverlay).toBe(false);
      expect(result.current.articleStaticFallbackKey).toBe(
        'frontaliere:poste-italiane-consulenti-finanziari-varese:it',
      );
      expect(adoptRuntimeArticle).not.toHaveBeenCalled();
    });

    it('starts SPA resolution after interaction and keeps the static article until it settles', async () => {
      useFakeArticleTimers();
      vi.mocked(adoptRuntimeArticle).mockResolvedValue(null);
      const { result } = renderHook(() => useNavigationState());

      expect(result.current.staticOverlay).toBe(true);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
      expect(adoptRuntimeArticle).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(result.current.staticOverlay).toBe(true);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
      expect(adoptRuntimeArticle).not.toHaveBeenCalled();

      await interactWithStaticArticle();
      expect(result.current.staticOverlay).toBe(true);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
      await settleArticleResolution();
      expect(adoptRuntimeArticle).toHaveBeenCalledTimes(1);
      expect(result.current.staticOverlay).toBe(true);
      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
    });

    it('removes the landing article before a client-side navigation', () => {
      const { result } = renderHook(() => useNavigationState());

      act(() => { result.current.handleTabChange('calculator'); });

      expect(document.querySelector('main.seo-static-content article.ft-blog-article')).toBeNull();
      expect(result.current.articleStaticFallbackKey).toBeNull();
      expect(result.current.staticOverlay).toBe(false);
    });

    it('does not hold the article view back behind a clone that is not on the page', async () => {
      // A return to the landing URL with the back button: the live node was
      // removed on the way out, the clone is still stashed for this path.
      // Holding the view back here would leave an empty page, with neither the
      // static article nor the SPA's loading state.
      const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
      stashStaticArticleFallback(fallback, window.location.pathname);
      fallback.remove();
      vi.mocked(resolveBlogSlug).mockReturnValue('poste-italiane-consulenti-finanziari-varese' as never);

      const { result } = renderHook(() => useNavigationState());
      expect(result.current.articleStaticFallbackKey).toBeNull();
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });

      expect(result.current.blogArticle).toBe('poste-italiane-consulenti-finanziari-varese');
      expect(result.current.staticOverlay).toBe(false);
      expect(result.current.articleStaticFallbackKey).toBeNull();
    });

    it('releases the static article only for the owner that asked, and never while #root is faded out', async () => {
      useFakeArticleTimers();
      vi.mocked(resolveBlogSlug).mockReturnValue('poste-italiane-consulenti-finanziari-varese' as never);
      const { result } = renderHook(() => useNavigationState());
      await interactWithStaticArticle();
      await settleArticleResolution();
      const key = result.current.articleStaticFallbackKey!;
      expect(key).toBe('frontaliere:poste-italiane-consulenti-finanziari-varese:it');

      // Someone else's key releases nothing.
      act(() => { result.current.markStaticArticleReady('frontaliere:another-article:it'); });
      expect(result.current.articleStaticFallbackKey).toBe(key);

      // The mount's fade has #root transparent: the article a reader can see
      // must not be swapped for one they cannot.
      const root = document.getElementById('root')!;
      root.style.opacity = '0';
      act(() => { result.current.markStaticArticleReady(key); });
      expect(result.current.articleStaticFallbackKey).toBe(key);

      root.style.opacity = '1';
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(result.current.articleStaticFallbackKey).toBeNull();
    });

    it('does not blank the page when there is no static article to fall back to', async () => {
      // No `main.seo-static-content` — a client-side arrival, or a URL the
      // shard never emitted. Overlay mode here would show nothing at all.
      document.body.innerHTML = '<div id="root"></div>';
      vi.mocked(adoptRuntimeArticle).mockResolvedValue(null);
      const { result } = renderHook(() => useNavigationState());
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });

      expect(result.current.staticOverlay).toBe(false);
    });
  });

  describe('employer profile /aziende/<slug>/ fallback without static HTML', () => {
    it('hydrates JobBoard company filter when /aziende/<slug>/ has no static main in DOM', () => {
      document.body.innerHTML = '<div id="root"></div>';
      window.history.replaceState({}, '', '/aziende/comune-di-minusio/');
      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'job-board', staticOverlay: true },
        locale: 'it',
      } as never);

      const { result } = renderHook(() => useNavigationState());
      expect(result.current.activeTab).toBe('job-board');
      expect(result.current.staticOverlay).toBe(false);
      expect(result.current.jobSlug).toBe('azienda-comune-di-minusio');
    });

    it('keeps staticOverlay=true when /aziende/<slug>/ has main.seo-static-content in DOM', () => {
      document.body.innerHTML = '<div id="root"></div><main class="seo-static-content"><h1>Comune di Minusio</h1></main>';
      window.history.replaceState({}, '', '/aziende/comune-di-minusio/');
      vi.mocked(parsePath).mockReturnValue({
        route: { activeTab: 'job-board', staticOverlay: true },
        locale: 'it',
      } as never);

      const { result } = renderHook(() => useNavigationState());
      expect(result.current.activeTab).toBe('job-board');
      expect(result.current.staticOverlay).toBe(true);
      expect(result.current.jobSlug).toBeNull();
    });
  });
});
