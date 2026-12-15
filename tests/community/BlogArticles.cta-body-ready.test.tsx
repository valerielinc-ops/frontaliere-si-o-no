import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';

const fixture = vi.hoisted(() => ({
  id: 'fixture-lazy-body-cta',
  nextId: 'fixture-lazy-body-next',
  absentId: 'fixture-lazy-body-missing-registry',
  locale: 'it',
  translations: {} as Record<string, string>,
  loadBody: vi.fn(),
  reloadPublishedArticle: vi.fn(),
  publishedIndex: vi.fn(),
  provePublishedArticle: vi.fn(),
  runtimeArticles: vi.fn(),
  fetchOverlay: vi.fn(),
  resilientImport: vi.fn(),
}));

vi.mock('@/data/blog-articles-data', () => ({
  ARTICLES: [fixture.id, fixture.nextId].map((id) => ({
    id, category: 'pratico', date: '',
    image: '/images/blog/fixture-lazy-body-cta.webp', hasCalculator: false,
  })),
}));

vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  getLocale: () => fixture.locale,
  useLocale: () => [fixture.locale],
  // Body chunks populate the store without replacing the translator function.
  useTranslation: () => ({ t: translate }),
  loadBlogMeta: vi.fn(async () => {}),
  loadArticleBody: fixture.loadBody,
}));
vi.mock('@/services/router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/router')>()),
  preloadBlogData: vi.fn(async () => {}),
  // The slug maps are not what these tests count: `resilientImport` calls here
  // are the Swiss registry bootstrap only.
  preloadSwissData: vi.fn(async () => {}),
}));
vi.mock('@/services/articleBodyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/articleBodyApi')>()),
  loadArticlePublicationIndex: fixture.publishedIndex,
}));
vi.mock('@/services/runtimeArticleResolution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/runtimeArticleResolution')>()),
  reloadVerifiedPublishedArticle: fixture.reloadPublishedArticle,
  hasVerifiedPublishedArticleDocument: fixture.provePublishedArticle,
  runtimeArticleRecords: fixture.runtimeArticles,
}));
vi.mock('@/services/articlesOverlay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/articlesOverlay')>()),
  fetchArticleOverlay: fixture.fetchOverlay,
}));
vi.mock('@/services/resilientImport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/resilientImport')>()),
  resilientImport: fixture.resilientImport,
}));
vi.mock('@/services/authorProfileService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/authorProfileService')>()),
  getArticleAuthorOverride: vi.fn(async () => null),
}));
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));
vi.mock('@/components/shared/AdSenseBanner', () => ({ default: () => null }));
vi.mock('@/components/shared/ArticleRailAdStack', () => ({ default: () => null }));
vi.mock('@/components/shared/GptPocSlot', () => ({ default: () => null }));
vi.mock('@/components/shared/LeadMagnetCTA', () => ({ default: () => null }));
vi.mock('@/components/shared/PreferredSourceCTA', () => ({ default: () => null }));
vi.mock('@/components/community/PreferredSourcePopup', () => ({ default: () => null }));
vi.mock('@/components/calculator/ConsultingCTA', () => ({ ConsultingCTA: () => null }));

import BlogArticles from '@/components/community/BlogArticles';
import NavigationContext, { type NavigationContextType } from '@/services/NavigationContext';
import { stashStaticArticleFallback, __resetStaticArticleFallback } from '@/services/staticArticleFallback';

function translate(key: string): string {
  return fixture.translations[key] ?? key;
}

beforeEach(() => {
  fixture.translations = {
    [`blog.article.${fixture.id}.title`]: 'Aggiornamento / Update / Aktuelles / Actualités',
    [`blog.article.${fixture.id}.excerpt`]: 'Informazioni / Information / Informationen / Informations',
    [`blog.article.${fixture.nextId}.title`]: 'Titolo successivo non verificato',
    [`blog.article.${fixture.nextId}.excerpt`]: 'Estratto successivo non verificato',
  };
  fixture.loadBody.mockReset();
  fixture.reloadPublishedArticle.mockReset().mockResolvedValue(false);
  fixture.publishedIndex.mockReset().mockResolvedValue(null);
  fixture.provePublishedArticle.mockReset().mockResolvedValue(false);
  fixture.runtimeArticles.mockReset().mockReturnValue([]);
  fixture.fetchOverlay.mockReset().mockResolvedValue([]);
  fixture.resilientImport.mockReset().mockImplementation((factory: () => Promise<unknown>) => factory());
  sessionStorage.setItem(`viewed_${fixture.id}`, '1');
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

const entryUrl = window.location.href;
const entryLang = document.documentElement.lang;

afterEach(() => {
  cleanup();
  __resetStaticArticleFallback();
  fixture.locale = 'it';
  for (const el of document.querySelectorAll('[data-fixture-static-article]')) el.remove();
  window.history.replaceState(null, '', entryUrl);
  document.documentElement.lang = entryLang;
  vi.unstubAllGlobals();
});

function mountStaticArticleFixture(options: { wrongPath?: boolean; thin?: boolean; wrongLocale?: boolean; wrongCanonical?: boolean; duplicateCanonical?: boolean; missingCanonical?: boolean; hidden?: boolean; replacedOwner?: boolean; emptiedOwner?: boolean } = {}) {
  const path = `/articoli-frontaliere/${fixture.id}/`;
  window.history.replaceState(null, '', path);
  document.documentElement.lang = options.wrongLocale ? 'fr' : 'it';
  const link = document.createElement('link');
  link.rel = 'canonical';
  link.href = options.wrongCanonical ? `/articoli-frontaliere/${fixture.nextId}/` : path;
  link.dataset.fixtureStaticArticle = 'true';
  if (!options.missingCanonical) document.head.append(link);
  const duplicate = options.duplicateCanonical ? link.cloneNode(true) : null;
  if (duplicate) document.head.append(duplicate);
  const main = document.createElement('main');
  main.className = 'seo-static-content';
  main.hidden = options.hidden ?? false;
  main.dataset.fixtureStaticArticle = 'true';
  main.innerHTML = `
    <article class="ft-blog-article">
      <h1>Articolo statico pubblicato</h1>
      <section><p>${options.thin ? '…' : 'Il testo pubblicato resta leggibile con il titolo e la fonte originali. '.repeat(6)}</p></section>
    </article>`;
  document.body.append(main);
  stashStaticArticleFallback(main, options.wrongPath ? `/articoli-frontaliere/${fixture.nextId}/` : path);
  // Simulate the SPA head writer. It can repair metadata for navigation,
  // but those changes cannot prove the identity of the original snapshot.
  link.href = path;
  document.head.append(link);
  duplicate?.parentNode?.removeChild(duplicate);
  document.documentElement.lang = 'it';
  if (options.replacedOwner) main.replaceWith(main.cloneNode(true));
  if (options.emptiedOwner) main.querySelector('section')?.replaceChildren('…');
  return main;
}

describe('article CTAs after asynchronous body loading', () => {
  it('does not paint the previous article title or body while a new identity is loading', async () => {
    fixture.loadBody
      .mockImplementationOnce(async () => {
        fixture.translations[`blog.article.${fixture.id}.body1`] = 'Corpo del primo articolo.';
        fixture.translations[`blog.article.${fixture.id}.body2`] = 'Secondo paragrafo del primo articolo.';
        fixture.translations[`blog.article.${fixture.id}.body3`] = 'Terzo paragrafo del primo articolo.';
        return { status: 'loaded' };
      })
      .mockReturnValueOnce(new Promise(() => {}));
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const view = render(
      <BlogArticles selectedArticle={fixture.id as never} section="frontaliere" />,
      { wrapper },
    );

    await waitFor(() => expect(view.container.textContent).toContain('Corpo del primo articolo.'));
    view.rerender(<BlogArticles selectedArticle={fixture.nextId as never} section="frontaliere" />);

    expect(view.container.textContent).not.toContain('Corpo del primo articolo.');
    expect(view.container.textContent).not.toContain('Aggiornamento / Update / Aktuelles / Actualités');
    expect(view.container.textContent).not.toContain('Titolo successivo non verificato');
  });

  it('releases a deferred static snapshot to an accessible retry state after authoritative API failure', async () => {
    fixture.translations[`blog.article.${fixture.id}.title`] = 'Titolo compilato obsoleto';
    fixture.loadBody.mockResolvedValue({
      status: 'error', reason: 'network', authoritative: true,
    });
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const onArticleReady = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const { container, getByRole } = render(
      <BlogArticles
        selectedArticle={fixture.id as never}
        section="frontaliere"
        articleReadyKey="fixture-static-owner"
        onArticleReady={onArticleReady}
        deferUntilArticleReady
      />,
      { wrapper },
    );

    await waitFor(() => expect(container.textContent).toContain('Non è stato possibile caricare il testo.'));
    expect(getByRole('alert').textContent).toContain('Non è stato possibile caricare il testo.');
    expect(getByRole('button', { name: 'Riprova' })).toBeTruthy();
    expect(onArticleReady).toHaveBeenCalledWith('fixture-static-owner');
    expect(container.textContent).not.toContain('Titolo compilato obsoleto');
  });

  it.each([
    { status: 'error', reason: 'network', authoritative: true },
    { status: 'missing' },
  ])('keeps the owned published body when the authoritative API reports $status', async (result) => {
    const main = mountStaticArticleFixture();
    fixture.translations[`blog.article.${fixture.id}.body1`] = 'Corpo compilato obsoleto';
    fixture.loadBody.mockResolvedValue(result);
    const onArticleReady = vi.fn();
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const { container, queryByRole } = render(
      <NavigationContext.Provider value={nav}>
        <BlogArticles
          selectedArticle={fixture.id as never}
          section="frontaliere"
          articleReadyKey="fixture-static-owner"
          onArticleReady={onArticleReady}
          deferUntilArticleReady
        />
      </NavigationContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    expect(fixture.loadBody).toHaveBeenCalled();
    expect(main.isConnected).toBe(true);
    expect(main.textContent).toContain('Il testo pubblicato resta leggibile');
    expect(onArticleReady).not.toHaveBeenCalled();
    expect(queryByRole('alert')).toBeNull();
    expect(container.textContent).not.toContain('Corpo compilato obsoleto');
  });

  it.each([
    { wrongPath: true },
    { wrongCanonical: true },
    { duplicateCanonical: true },
    { missingCanonical: true },
    { wrongLocale: true },
    { thin: true },
    { hidden: true },
    { replacedOwner: true },
    { emptiedOwner: true },
  ])('keeps the retry alert when the static HTML lacks article proof: %j', async (options) => {
    mountStaticArticleFixture(options);
    fixture.loadBody.mockResolvedValue({ status: 'missing' });
    const onArticleReady = vi.fn();
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const view = render(
      <NavigationContext.Provider value={nav}>
        <BlogArticles
          selectedArticle={fixture.id as never}
          section="frontaliere"
          articleReadyKey="fixture-static-owner"
          onArticleReady={onArticleReady}
          deferUntilArticleReady
        />
      </NavigationContext.Provider>,
    );
    expect((await view.findByRole('alert')).textContent).toContain('Il testo di questo articolo non è disponibile');
    expect(view.getByRole('button', { name: 'Riprova' })).toBeTruthy();
    expect(onArticleReady).toHaveBeenCalledWith('fixture-static-owner');
  });

  it.each([true, false])('recovers the clicked list article once only with an authoritative error (%s)', async (authoritative) => {
    fixture.loadBody.mockResolvedValue({ status: 'error', reason: 'network', authoritative });
    fixture.reloadPublishedArticle.mockResolvedValue(true);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const path = `/articoli-frontaliere/${fixture.id}/`;
    function ArticleEntry({ direct }: { direct: boolean }) {
      const [selected, setSelected] = useState<string | null>(direct ? fixture.id : null);
      return (
        <NavigationContext.Provider value={nav}>
          <BlogArticles selectedArticle={selected as never} section="frontaliere" onSelectArticle={(id) => {
            window.history.pushState(null, '', `/articoli-frontaliere/${id}/`);
            setSelected(id);
          }} />
        </NavigationContext.Provider>
      );
    }
    const list = render(<ArticleEntry direct={false} />);
    let link: HTMLAnchorElement | null = null;
    await waitFor(() => {
      link = list.container.querySelector<HTMLAnchorElement>(`a[href="${path}"]`);
      expect(link).not.toBeNull();
    });
    fireEvent.click(link!);
    if (!authoritative) {
      expect((await list.findByRole('alert')).textContent).toContain('Non è stato possibile caricare il testo.');
      expect(fixture.reloadPublishedArticle).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => expect(fixture.reloadPublishedArticle).toHaveBeenCalledExactlyOnceWith(path, 'it', expect.any(Function)));
    expect(list.queryByRole('alert')).toBeNull();
    window.history.replaceState(null, '', `${path}?fixture=query`);
    list.rerender(<ArticleEntry direct={false} />);
    expect(fixture.reloadPublishedArticle).toHaveBeenCalledTimes(1);

    fixture.locale = 'fr';
    window.history.replaceState(null, '', `/fr/articles-frontalier/${fixture.id}/`);
    list.rerender(<ArticleEntry direct={false} />);
    await list.findByRole('alert');
    expect(fixture.reloadPublishedArticle).toHaveBeenCalledTimes(1);
    list.unmount();
    fixture.locale = 'it';

    // The next document (or an ordinary direct arrival) has no list click,
    // even when a query changes and the API reports the same failure.
    window.history.replaceState(null, '', `${path}?fixture=query`);
    const direct = render(<ArticleEntry direct />);
    expect((await direct.findByRole('alert')).textContent).toContain('Non è stato possibile caricare il testo.');
    expect(fixture.reloadPublishedArticle).toHaveBeenCalledTimes(1);
  });

  it('uses the one-time static archive click for the exact article body request', async () => {
    fixture.loadBody.mockResolvedValue({ status: 'missing', authoritative: true });
    fixture.reloadPublishedArticle.mockResolvedValue(true);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const path = `/articoli-frontaliere/${fixture.id}/`;
    window.history.replaceState({}, '', path);
    const originalEntry = window.history.state;
    const consumeClick = vi.fn().mockReturnValueOnce(() => originalEntry === window.history.state).mockReturnValue(null);
    const view = render(
      <NavigationContext.Provider value={nav}>
        <BlogArticles selectedArticle={fixture.id as never} section="frontaliere" consumeStaticArticleListClick={consumeClick} />
      </NavigationContext.Provider>,
    );
    await waitFor(() => expect(fixture.reloadPublishedArticle).toHaveBeenCalledExactlyOnceWith(path, 'it', expect.any(Function)));
    expect(consumeClick).toHaveBeenCalledExactlyOnceWith(`frontaliere:${fixture.id}:it`, path);
    expect(view.queryByRole('alert')).toBeNull();
    const stillSelected = fixture.reloadPublishedArticle.mock.calls[0][2];
    expect(stillSelected()).toBe(true);
    window.history.pushState({}, '', path);
    expect(stillSelected()).toBe(false);
  });

  it('consumes the list click even if Back cancels the body before Forward restores the route', async () => {
    let failBody!: (value: object) => void;
    const failure = { status: 'error', reason: 'network', authoritative: true };
    fixture.loadBody.mockReturnValueOnce(new Promise((resolve) => { failBody = resolve; })).mockResolvedValue(failure);
    fixture.reloadPublishedArticle.mockResolvedValue(true);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const path = `/articoli-frontaliere/${fixture.id}/`;
    let selectFromHistory!: (id: string | null) => void;
    function ArticleFromList() {
      const [selected, setSelected] = useState<string | null>(null);
      selectFromHistory = setSelected;
      return (
        <NavigationContext.Provider value={nav}>
          <BlogArticles selectedArticle={selected as never} section="frontaliere" onSelectArticle={(id) => {
            window.history.pushState(null, '', path);
            setSelected(id);
          }} />
        </NavigationContext.Provider>
      );
    }
    const view = render(<ArticleFromList />);
    let link: HTMLAnchorElement | null = null;
    await waitFor(() => {
      link = view.container.querySelector<HTMLAnchorElement>(`a[href="${path}"]`);
      expect(link).not.toBeNull();
    });
    fireEvent.click(link!);
    await waitFor(() => expect(fixture.loadBody).toHaveBeenCalledTimes(1));

    act(() => {
      window.history.replaceState(null, '', '/articoli-frontaliere/');
      selectFromHistory(null);
    });
    await act(async () => failBody(failure));
    act(() => {
      window.history.replaceState(null, '', path);
      selectFromHistory(fixture.id);
    });
    expect((await view.findByRole('alert')).textContent).toContain('Non è stato possibile caricare il testo.');
    expect(fixture.loadBody).toHaveBeenCalledTimes(2);
    expect(fixture.reloadPublishedArticle).not.toHaveBeenCalled();
  });

  it('does not release a deferred static snapshot while the article body is loading', async () => {
    let resolveBody!: (result: { status: 'loaded' }) => void;
    fixture.loadBody.mockReturnValue(new Promise((resolve) => {
      resolveBody = resolve;
    }));
    fixture.translations[`blog.article.${fixture.id}.body1`] = 'Corpo verificato.';

    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const onArticleReady = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    render(
      <BlogArticles
        selectedArticle={fixture.id as never}
        section="frontaliere"
        articleReadyKey="fixture-static-owner-loading"
        onArticleReady={onArticleReady}
        deferUntilArticleReady
      />,
      { wrapper },
    );

    await waitFor(() => expect(fixture.loadBody).toHaveBeenCalled());
    expect(onArticleReady).not.toHaveBeenCalled();

    await act(async () => {
      resolveBody({ status: 'loaded' });
    });
    await waitFor(() => expect(onArticleReady).toHaveBeenCalledWith('fixture-static-owner-loading'));
  });

  it('keeps a deferred static snapshot when a loaded body has no registry record', async () => {
    fixture.translations[`blog.article.${fixture.absentId}.title`] = 'Articolo recuperato dal registry';
    fixture.translations[`blog.article.${fixture.absentId}.body1`] = 'Testo recuperato dopo il retry.';
    fixture.loadBody
      .mockResolvedValueOnce({ status: 'loaded' })
      .mockResolvedValueOnce({ status: 'loaded' });
    fixture.fetchOverlay
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: fixture.absentId,
        title: 'Articolo recuperato dal registry',
        image: '/images/blog/fixture-lazy-body-cta.webp',
      }]);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const onArticleReady = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const { container, getByRole } = render(
      <BlogArticles
        selectedArticle={fixture.absentId as never}
        section="frontaliere"
        articleReadyKey="fixture-missing-registry"
        onArticleReady={onArticleReady}
        deferUntilArticleReady
      />,
      { wrapper },
    );

    expect(getByRole('status').getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(fixture.loadBody).toHaveBeenCalled());
    expect(onArticleReady).not.toHaveBeenCalled();
    await waitFor(() => expect(getByRole('alert').textContent).toContain('Non è stato possibile trovare questo articolo nell’indice aggiornato.'));
    expect(fixture.fetchOverlay).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('Titolo successivo non verificato');

    fireEvent.click(getByRole('button', { name: 'Riprova' }));
    await waitFor(() => expect(container.textContent).toContain('Testo recuperato dopo il retry.'));
    expect(fixture.fetchOverlay).toHaveBeenCalledTimes(2);
    expect(fixture.loadBody).toHaveBeenCalledTimes(2);
  });

  it('shows retry when the Swiss registry bootstrap rejects, then recovers on the next attempt', async () => {
    fixture.translations[`blog.article.${fixture.absentId}.title`] = 'Articolo recuperato dal registry';
    fixture.translations[`blog.article.${fixture.absentId}.body1`] = 'Testo recuperato dopo il bootstrap.';
    fixture.resilientImport
      .mockRejectedValueOnce(new Error('Swiss registry unavailable'))
      .mockResolvedValueOnce({ SWISS_ARTICLES: [] });
    fixture.fetchOverlay.mockResolvedValueOnce([{
      id: fixture.absentId,
      title: 'Articolo recuperato dal registry',
      image: '/images/blog/fixture-lazy-body-cta.webp',
    }]);
    fixture.loadBody
      .mockResolvedValueOnce({ status: 'loaded' })
      .mockResolvedValueOnce({ status: 'loaded' });
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const onArticleReady = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const { container, getByRole } = render(
      <BlogArticles
        selectedArticle={fixture.absentId as never}
        section="svizzera"
        articleReadyKey="fixture-swiss-registry"
        onArticleReady={onArticleReady}
        deferUntilArticleReady
      />,
      { wrapper },
    );

    await waitFor(() => expect(getByRole('alert').textContent).toContain('Non è stato possibile trovare questo articolo nell’indice aggiornato.'));
    expect(fixture.resilientImport).toHaveBeenCalledTimes(1);
    expect(onArticleReady).not.toHaveBeenCalled();

    fireEvent.click(getByRole('button', { name: 'Riprova' }));
    await waitFor(() => expect(container.textContent).toContain('Testo recuperato dopo il bootstrap.'));
    expect(fixture.resilientImport).toHaveBeenCalledTimes(2);
    expect(fixture.fetchOverlay).toHaveBeenCalledTimes(1);
  });

  it('ignores an older registry response after the selected section changes', async () => {
    fixture.translations[`blog.article.${fixture.absentId}.title`] = 'Titolo da registry precedente';
    fixture.translations[`blog.article.${fixture.absentId}.body1`] = 'Body da registry precedente';
    fixture.loadBody.mockResolvedValue({ status: 'loaded' });
    fixture.resilientImport.mockResolvedValue({ SWISS_ARTICLES: [] });
    let finishOldOverlay!: (articles: Array<{ id: string; title: string; image: string }>) => void;
    const oldOverlay = new Promise<Array<{ id: string; title: string; image: string }>>((resolve) => {
      finishOldOverlay = resolve;
    });
    fixture.fetchOverlay
      .mockReturnValueOnce(oldOverlay)
      .mockResolvedValueOnce([]);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const view = render(
      <BlogArticles selectedArticle={fixture.absentId as never} section="frontaliere" />,
      { wrapper },
    );

    await waitFor(() => expect(fixture.fetchOverlay).toHaveBeenCalledTimes(1));
    view.rerender(<BlogArticles selectedArticle={fixture.absentId as never} section="svizzera" />);
    await waitFor(() => expect(fixture.fetchOverlay).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.getByRole('alert').textContent).toContain('Non è stato possibile trovare questo articolo nell’indice aggiornato.'));

    await act(async () => {
      finishOldOverlay([{
        id: fixture.absentId,
        title: 'Titolo da registry precedente',
        image: '/images/blog/fixture-lazy-body-cta.webp',
      }]);
    });
    await act(async () => {});
    expect(view.getByRole('alert').textContent).toContain('Non è stato possibile trovare questo articolo nell’indice aggiornato.');
    expect(view.container.textContent).not.toContain('Body da registry precedente');
  });

  it('shows a localized retry state instead of compiled text after an API failure', async () => {
    fixture.translations[`blog.article.${fixture.id}.body1`] = 'Corpo compilato non aggiornato.';
    fixture.translations[`blog.article.${fixture.id}.body2`] = 'Secondo paragrafo compilato.';
    fixture.translations[`blog.article.${fixture.id}.body3`] = 'Terzo paragrafo compilato.';
    fixture.loadBody
      .mockResolvedValueOnce({ status: 'error', reason: 'network' })
      .mockImplementationOnce(async () => {
        fixture.translations[`blog.article.${fixture.id}.body1`] = 'Testo API aggiornato.';
        return { status: 'loaded' };
      });
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const { container, getByRole } = render(
      <BlogArticles selectedArticle={fixture.id as never} section="frontaliere" />,
      { wrapper },
    );

    await waitFor(() => expect(container.textContent).toContain('Non è stato possibile caricare il testo.'));
    expect(container.textContent).not.toContain('Corpo compilato non aggiornato.');

    fireEvent.click(getByRole('button', { name: 'Riprova' }));
    await waitFor(() => expect(container.textContent).toContain('Testo API aggiornato.'));
    expect(fixture.loadBody).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['it', 'Il tasso di cambio aiuta a confrontare le valute.', '/compara-servizi/cambio-franco-euro/'],
    ['en', 'The exchange rate helps compare currencies.', '/en/service-comparison/chf-eur-exchange-rate/'],
    ['de', 'Der Wechselkurs hilft beim Vergleich von Währungen.', '/de/service-vergleich/chf-eur-wechselkurs/'],
    ['fr', 'Le taux de change aide à comparer les devises.', '/fr/comparaison-services/taux-change-chf-eur/'],
  ])('uses the newly loaded %s body to select a localized CTA', async (locale, body, href) => {
    fixture.locale = locale;
    let finishLoading!: () => void;
    const pendingBody = new Promise<{ status: 'loaded' }>((resolve) => {
      finishLoading = () => resolve({ status: 'loaded' });
    });
    fixture.loadBody.mockReturnValue(pendingBody);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationContext.Provider value={nav}>{children}</NavigationContext.Provider>
    );
    const { container } = render(
      <BlogArticles selectedArticle={fixture.id as never} section="frontaliere" />,
      { wrapper },
    );
    await waitFor(() => expect(fixture.loadBody).toHaveBeenCalled());
    // Flush metadata/registry work while the body request is still pending.
    await act(async () => {});
    expect(container.querySelector('a.mt-3')).toBeNull();

    await act(async () => {
      fixture.translations[`blog.article.${fixture.id}.body1`] = body;
      finishLoading();
      await pendingBody;
    });
    await waitFor(() => expect(container.textContent).toContain(body));
    const ctas = [...container.querySelectorAll<HTMLAnchorElement>('a.mt-3')];
    expect(ctas.map((link) => link.getAttribute('href'))).toEqual([href]);
  });

  it('keeps known Swiss cards and requires exact HTML for newer unmatched cards', async () => {
    const old = 'fixture-swiss-established-card';
    const broken = 'fixture-swiss-stale-overlay';
    const verified = 'fixture-swiss-published-html';
    const indexed = 'fixture-swiss-published-index';
    const backdated = 'fixture-swiss-backdated-overlay';
    const alias = 'fixture-swiss-overlay-alias';
    const aliasSlug = 'fixture-swiss-unverified-alias-slug';
    const now = Date.now();
    const article = (id: string, age: number) => ({
      id, category: 'pratico', date: new Date(now - age).toISOString(),
      image: '/images/blog/fixture-lazy-body-cta.webp', hasCalculator: false, title: id,
    });
    fixture.resilientImport.mockResolvedValue({ SWISS_ARTICLES: [article(old, 200_000), article(broken, 2_000)] });
    fixture.publishedIndex.mockResolvedValue({ publishedAt: now - 100_000, ids: new Set([indexed, alias]) });
    fixture.fetchOverlay.mockResolvedValue([
      article(broken, 2_000), article(verified, 3_000), article(indexed, 4_000),
      { ...article(alias, 5_000), slug: aliasSlug }, article(backdated, 150_000),
    ]);
    fixture.provePublishedArticle.mockImplementation(async (path: string) => path.endsWith(`/${verified}/`));
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const view = render(
      <NavigationContext.Provider value={nav}><BlogArticles section="svizzera" /></NavigationContext.Provider>,
    );
    const link = (id: string) => view.container.querySelector(`a[href="/articoli-svizzera/${id}/"]`);
    await waitFor(() => expect(link(verified)).not.toBeNull());
    expect(link(old)).not.toBeNull();
    expect(link(indexed)).not.toBeNull();
    expect(link(broken)).toBeNull();
    expect(link(aliasSlug)).toBeNull();
    expect(link(backdated)).toBeNull();
    expect(fixture.provePublishedArticle.mock.calls.map(([path]) => path)).toEqual(expect.arrayContaining([
      `/articoli-svizzera/${broken}/`, `/articoli-svizzera/${verified}/`,
      `/articoli-svizzera/${aliasSlug}/`, `/articoli-svizzera/${backdated}/`,
    ]));
    expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(4);
    expect(fixture.publishedIndex).toHaveBeenCalledExactlyOnceWith('svizzera', 'it', expect.any(AbortSignal));
    expect(fixture.loadBody).not.toHaveBeenCalled();

    fixture.locale = 'fr';
    const list = <NavigationContext.Provider value={nav}><BlogArticles section="svizzera" onPageChange={() => {}} /></NavigationContext.Provider>;
    view.rerender(list);
    await waitFor(() => expect(fixture.fetchOverlay).toHaveBeenCalledTimes(2));
    fixture.locale = 'it';
    fixture.publishedIndex.mockResolvedValue(null);
    fixture.runtimeArticles.mockReturnValue([{ ...article(alias, 5_000), slug: aliasSlug }]);
    view.rerender(<NavigationContext.Provider value={nav}><BlogArticles section="svizzera" /></NavigationContext.Provider>);
    await waitFor(() => expect(fixture.fetchOverlay).toHaveBeenCalledTimes(3));
    await waitFor(() => {
      expect(link(indexed)).not.toBeNull();
      expect(link(verified)).not.toBeNull();
      expect(link(broken)).toBeNull();
      expect(link(aliasSlug)).toBeNull();
      expect(link(backdated)).toBeNull();
    });
    expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(4);
  });

  it('shows established Swiss cards while publication is pending and retains its overlay on an initial outage', async () => {
    const bundled = 'fixture-swiss-outage-bundled';
    const overlay = 'fixture-swiss-outage-overlay';
    const article = (id: string) => ({
      id, category: 'pratico', date: '', image: '/images/blog/fixture-lazy-body-cta.webp', hasCalculator: false, title: id,
    });
    let failIndex!: () => void;
    fixture.publishedIndex.mockReturnValueOnce(new Promise((resolve) => { failIndex = () => resolve(null); }));
    fixture.resilientImport.mockResolvedValue({ SWISS_ARTICLES: [article(bundled)] });
    fixture.fetchOverlay.mockResolvedValue([article(overlay)]);
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const view = render(
      <NavigationContext.Provider value={nav}><BlogArticles section="svizzera" /></NavigationContext.Provider>,
    );
    const link = (id: string) => view.container.querySelector(`a[href="/articoli-svizzera/${id}/"]`);
    await waitFor(() => expect(link(bundled)).not.toBeNull());
    expect(link(overlay)).toBeNull();
    await act(async () => failIndex());
    await waitFor(() => expect(link(overlay)).not.toBeNull());
    expect(fixture.provePublishedArticle).not.toHaveBeenCalled();
  });

  it.each(['leave', 'finish'])('bounds Swiss home document probes when visitors %s', async (action) => {
    const now = Date.now();
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `fixture-swiss-unmatched-${i}`, category: 'pratico', date: new Date(now - i * 1000).toISOString(),
      title: `Fixture article ${i}`, image: '/images/blog/fixture-lazy-body-cta.webp', hasCalculator: false,
    }));
    fixture.resilientImport.mockResolvedValue({ SWISS_ARTICLES: rows });
    fixture.publishedIndex.mockResolvedValue({ publishedAt: now - 100_000, ids: new Set<string>() });
    const finish: Array<() => void> = [];
    fixture.provePublishedArticle.mockImplementation((_path: string, _locale: string, signal: AbortSignal) => (
      new Promise<boolean>((resolve) => {
        finish.push(() => resolve(false));
        signal.addEventListener('abort', () => resolve(false), { once: true });
      })
    ));
    const nav = { navigateTo: vi.fn() } as unknown as NavigationContextType;
    const view = render(
      <NavigationContext.Provider value={nav}><BlogArticles section="svizzera" /></NavigationContext.Provider>,
    );
    await waitFor(() => expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(2));
    await act(async () => { finish[0](); finish[1](); });
    await waitFor(() => expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(4));
    if (action === 'leave') {
      view.unmount();
      await act(async () => {});
      expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(4);
      expect(fixture.provePublishedArticle.mock.calls.every(([, , signal]) => signal.aborted)).toBe(true);
    } else {
      await act(async () => { finish[2](); finish[3](); });
      await waitFor(() => expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(6));
      await act(async () => { finish[4](); finish[5](); });
      await waitFor(() => expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(7));
      await act(async () => { finish[6](); });
      expect(fixture.provePublishedArticle).toHaveBeenCalledTimes(7);
    }
  });
});
