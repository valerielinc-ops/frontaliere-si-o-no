// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../services/seoService');

import { applyNotFoundSeo, updateMetaTags } from '../services/seoService';

afterEach(() => {
  window.history.replaceState({}, '', '/');
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.documentElement.lang = '';
});

describe('localized runtime 404 metadata', () => {
  it.each([
    ['it', '', 'Pagina non trovata'],
    ['en', '/en', 'Page not found'],
    ['de', '/de', 'Seite nicht gefunden'],
    ['fr', '/fr', 'Page introuvable'],
  ])('keeps the %s 404 head when section metadata is requested', async (locale, prefix, title) => {
    const path = `${prefix}/unknown-test-route-seo-23624`;
    window.history.replaceState({}, '', path);
    document.head.innerHTML = '<title>Home</title><link rel="alternate" hreflang="it" href="/">';

    applyNotFoundSeo(path);
    expect(document.title).toBe(`${title} — Frontaliere Ticino`);
    await updateMetaTags('home');

    expect(document.title).toBe(`${title} — Frontaliere Ticino`);
    expect(document.documentElement.lang).toBe(locale);
    expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(document.title);
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${path}`);
    expect(document.querySelector('link[hreflang]')).toBeNull();
  });

  it('keeps an authoritative static landing classified as an unknown route by the client', async () => {
    const path = '/fr/unknown-test-route-seo-23624';
    window.history.replaceState({}, '', path);
    document.body.innerHTML = '<main class="seo-static-content"></main>';
    document.title = 'Page statique';
    await updateMetaTags('home');
    expect(document.title).toBe('Page statique');
    expect(document.querySelector('meta[name="robots"]')).toBeNull();
  });
});
