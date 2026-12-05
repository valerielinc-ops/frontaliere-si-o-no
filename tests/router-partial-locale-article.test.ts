/**
 * SPA side of the partial publication of an article (owner decision
 * 2026-12-05): an article published without one language has a slug row
 * without that locale. The router must keep working for the whole module, point
 * a missing language at the section hub (never at the id, never at another
 * language's slug), not resolve a URL for it, and tell the language selector
 * and the hreflang writer which locales really have a page.
 */
import { describe, expect, it, vi } from 'vitest';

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
  isArticleRouteAvailableInLocale,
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

  it('treats every non-article route, and an unknown article, as available in every language', async () => {
    await preloadBlogData();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(isArticleRouteAvailableInLocale({ activeTab: 'dashboard' } as unknown as AppRoute, locale)).toBe(true);
      expect(isArticleRouteAvailableInLocale(article('not-in-the-registry'), locale)).toBe(true);
    }
  });
});
