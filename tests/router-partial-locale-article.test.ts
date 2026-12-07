/**
 * SPA side of the partial publication of an article (owner decision
 * 2026-12-05): an article published without one language has a slug row
 * without that locale. The router must keep working for the whole module, point
 * a missing language at the section hub (never at the id, never at another
 * language's slug), not resolve a URL for it, and tell the language selector
 * and the hreflang writer which locales really have a page.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/routerBlogData', () => ({
  BLOG_SLUGS: {
    'complete-one': { it: 'completo-uno', en: 'complete-one-en', de: 'komplett-eins', fr: 'complet-un' },
    'partial-one': { it: 'parziale-uno', en: 'partial-one-en', fr: 'partiel-un' },
  },
  // What a generator that stringified a missing locale would also emit.
  REVERSE_BLOG: {
    it: { 'completo-uno': 'complete-one', 'parziale-uno': 'partial-one' },
    en: { 'complete-one-en': 'complete-one', 'partial-one-en': 'partial-one' },
    de: { 'komplett-eins': 'complete-one', undefined: 'partial-one' },
    fr: { 'complet-un': 'complete-one', 'partiel-un': 'partial-one' },
  },
}));

import {
  buildPath,
  ensureArticleSlugData,
  isArticleRouteAvailableInLocale,
  learnRuntimeCantonSlugs,
  parsePath,
  preloadBlogData,
  type AppRoute,
} from '@/services/router';

const article = (id: string): AppRoute => ({ activeTab: 'blog', blogArticle: id } as unknown as AppRoute);

describe('router with an article that has no German translation', () => {
  it('accepts the module (a partial row used to make it be rejected as malformed)', async () => {
    await expect(preloadBlogData()).resolves.toBeUndefined();
  });

  it('builds the article URL in the languages that exist', async () => {
    await preloadBlogData();
    expect(buildPath(article('partial-one'), 'it')).toBe('/articoli-frontaliere/parziale-uno/');
    expect(buildPath(article('partial-one'), 'en')).toBe('/en/cross-border-articles/partial-one-en/');
    expect(buildPath(article('partial-one'), 'fr')).toBe('/fr/articles-frontalier/partiel-un/');
  });

  it('points the missing language at the section hub, not at the id or another language', async () => {
    await preloadBlogData();
    const de = buildPath(article('partial-one'), 'de');
    expect(de).toBe('/de/grenzgaenger-artikel/');
    expect(de).not.toContain('partial-one');
    expect(de).not.toContain('parziale');
  });

  it('does not resolve an address for the missing language', async () => {
    await preloadBlogData();
    expect(parsePath('/de/grenzgaenger-artikel/undefined/').route.blogArticle).toBeUndefined();
    expect(parsePath('/de/grenzgaenger-artikel/partial-one/').route.blogArticle).toBeUndefined();
  });

  it('reports which locales have a page, for the selector and the hreflang tags', async () => {
    await preloadBlogData();
    const partial = article('partial-one');
    expect(isArticleRouteAvailableInLocale(partial, 'it')).toBe(true);
    expect(isArticleRouteAvailableInLocale(partial, 'en')).toBe(true);
    expect(isArticleRouteAvailableInLocale(partial, 'fr')).toBe(true);
    expect(isArticleRouteAvailableInLocale(partial, 'de')).toBe(false);
  });

  it('keeps an article with all four languages exactly as before', async () => {
    await preloadBlogData();
    const complete = article('complete-one');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale(complete, locale)).toBe(true);
    }
    expect(buildPath(complete, 'de')).toBe('/de/grenzgaenger-artikel/komplett-eins/');
    expect(parsePath('/de/grenzgaenger-artikel/komplett-eins/').route.blogArticle).toBe('complete-one');
  });

  it('treats every non-article route as available in every language', async () => {
    await preloadBlogData();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale({ activeTab: 'dashboard' } as unknown as AppRoute, locale)).toBe(true);
    }
  });

  it('does not declare a language for an article the slug maps do not know (it may be a partial one)', async () => {
    await preloadBlogData();
    const unknown = article('not-in-the-registry');
    expect(isArticleRouteAvailableInLocale(unknown, 'it')).toBe(true);
    for (const locale of ['en', 'de', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale(unknown, locale)).toBe(false);
    }
  });
});

describe('before the slug module is resolved', () => {
  it('declares no other language for any article, partial or not, and then lets the module settle it', async () => {
    vi.resetModules();
    const fresh = await import('@/services/router');
    const partial = article('partial-one');
    const complete = article('complete-one');
    for (const route of [partial, complete]) {
      expect(fresh.isArticleRouteAvailableInLocale(route, 'it')).toBe(true);
      for (const locale of ['en', 'de', 'fr'] as const) {
        expect(fresh.isArticleRouteAvailableInLocale(route, locale), `${locale} before load`).toBe(false);
      }
    }

    await fresh.ensureArticleSlugData(partial);

    expect(fresh.isArticleRouteAvailableInLocale(partial, 'de')).toBe(false);
    for (const locale of ['it', 'en', 'fr'] as const) {
      expect(fresh.isArticleRouteAvailableInLocale(partial, locale)).toBe(true);
    }
    // A complete article keeps all four languages once the module is resolved.
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(fresh.isArticleRouteAvailableInLocale(complete, locale)).toBe(true);
    }
  });

  it('never rejects when the module cannot be loaded', async () => {
    await expect(ensureArticleSlugData({ activeTab: 'dashboard' } as unknown as AppRoute)).resolves.toBeUndefined();
  });
});

describe('canton article whose language row omits German', () => {
  const canton = (id: string): AppRoute =>
    ({ activeTab: 'blog', blogSection: 'canton-zh', cantonArticle: id } as unknown as AppRoute);

  it('has no German option, card or URL, and keeps the languages that exist', () => {
    learnRuntimeCantonSlugs('canton-zh' as never, 'zh-partial', { it: 'zh-parziale', en: 'zh-partial-en', fr: 'zh-partiel' });
    learnRuntimeCantonSlugs('canton-zh' as never, 'zh-complete', {
      it: 'zh-completo', en: 'zh-complete-en', de: 'zh-komplett', fr: 'zh-complet',
    });
    const partial = canton('zh-partial');
    expect(isArticleRouteAvailableInLocale(partial, 'de')).toBe(false);
    for (const locale of ['it', 'en', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale(partial, locale)).toBe(true);
    }
    const de = buildPath(partial, 'de');
    expect(de).not.toContain('zh-partial');
    expect(de).not.toContain('zh-parziale');
    // The section hub, not the id or another language's slug.
    expect(de).toBe(buildPath({ activeTab: 'blog', blogSection: 'canton-zh' } as unknown as AppRoute, 'de'));
    expect(buildPath(partial, 'en')).toContain('/zh-partial-en/');

    const complete = canton('zh-complete');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale(complete, locale)).toBe(true);
    }
    expect(buildPath(complete, 'de')).toContain('/zh-komplett/');
  });

  it('is not declared available in a language while the section has not learned the article', () => {
    expect(isArticleRouteAvailableInLocale(canton('zh-not-learned-yet'), 'de')).toBe(false);
    expect(isArticleRouteAvailableInLocale(canton('zh-not-learned-yet'), 'it')).toBe(true);
  });
});

describe('hreflang written by the SPA for an article', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });

  const hreflangSet = async (id: string, locale: 'it' | 'en' | 'de' | 'fr'): Promise<string[]> => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => '' }));
    document.head.innerHTML = '<title>Previous page</title>';
    const i18n = await import('@/services/i18n');
    const router = await import('@/services/router');
    const { updateMetaTags } = await vi.importActual<typeof import('@/services/seoService')>('@/services/seoService');
    // seoService's locale-ready guard uses the core `nav.simulator` key; the
    // hreflang contract does not depend on every page's translation bundle.
    await i18n.loadLocalePageChunk(locale, 'core');
    i18n.setLocale(locale);
    // As in the app: the slug module is resolved before the URL is parsed.
    await router.preloadBlogData();
    window.history.replaceState({}, '', router.buildPath(article(id), locale));
    await updateMetaTags(`blog-${id}`);
    return Array.from(document.querySelectorAll('link[hreflang]'))
      .map((el) => `${el.getAttribute('hreflang')} ${el.getAttribute('href')}`)
      .sort();
  };

  it('has no German alternate and no /de/ URL for an article translated in part', async () => {
    const entries = await hreflangSet('partial-one', 'en');
    const langs = entries.map((entry) => entry.split(' ')[0]);
    expect(langs).toEqual(['en', 'fr', 'it', 'x-default']);
    expect(entries.join('\n')).not.toContain('/de/');
  });

  it('keeps the four languages of a complete article', async () => {
    const entries = await hreflangSet('complete-one', 'en');
    expect(entries.map((entry) => entry.split(' ')[0])).toEqual(['de', 'en', 'fr', 'it', 'x-default']);
    expect(entries.join('\n')).toContain('/de/grenzgaenger-artikel/komplett-eins/');
  });
});
