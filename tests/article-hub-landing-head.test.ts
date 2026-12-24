// @vitest-environment jsdom
/**
 * Le pagine «articoli frontaliere» e «articoli Svizzera» hanno un titolo solo:
 * lo leggono la build e il rinfresco che parte dalla copia già online.
 */
import { describe, expect, it } from 'vitest';
import '../build-plugins/articlesSiteShellBootstrap';
import { clampMetaDescription, TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { ARTICLE_HUB_LANDING_HEAD, applyArticleHubLandingHead } from '../packages/articles/engine/shared/articleHubLandingHead';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { emitStaticPages } from './utils/emitStaticPages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const PATHS = {
  frontaliere: { it: '/articoli-frontaliere/', en: '/en/cross-border-articles/', de: '/de/grenzgaenger-artikel/', fr: '/fr/articles-frontalier/' },
  svizzera: { it: '/articoli-svizzera/', en: '/en/swiss-articles/', de: '/de/schweiz-artikel/', fr: '/fr/articles-suisse/' },
} as const;
const CASES = (['frontaliere', 'svizzera'] as const).flatMap((section) => LOCALES.map((locale) => ({ section, locale })));

/** Copia online rimasta al 2026, con i tag che la build scrive davvero. */
const STALE = `<head><title>Articoli Frontaliere 2026 | Guide</title>
<meta name="description" content="Updated 2026."><meta property="og:title" content="Articoli 2026">
<meta property="og:description" content="Mis à jour 2026."><meta property="og:image" content="/hero-2026.webp">
<meta name="twitter:title" content="Articoli 2026"><meta name=twitter:description content="Aktualisiert 2026."></head>
<body><article><h1 class="s-lHdmvf">Articoli 2026</h1><p class="s-zvDmuv">Guide 2026.</p><p>Tariffa 2026</p></article></body>`;

describe('titolo e descrizioni delle pagine articoli', () => {
  it('in italiano coincidono con la voce SEO che usa l’app', () => {
    const { title, ogTitle, description, ogDescription } = ARTICLE_HUB_LANDING_HEAD.frontaliere.it;
    expect(SEO_PAGES_METADATA.blog).toMatchObject({ title, ogTitle, description, ogDescription });
  });

  it.each(CASES)('$section/$locale: entra nei limiti, H1 diverso dal titolo, niente 2026', ({ section, locale }) => {
    const copy = ARTICLE_HUB_LANDING_HEAD[section][locale];
    expect(copy.title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    expect(copy.h1).not.toBe(copy.title.replace(/ \| Frontaliere Ticino$/, ''));
    expect(clampMetaDescription(copy.description, undefined, locale)).toBe(copy.description);
    expect(clampMetaDescription(copy.ogDescription, undefined, locale)).toBe(copy.ogDescription);
    expect(JSON.stringify(copy)).not.toContain('2026');
  });

  it.each(CASES)('$section/$locale: aggiorna una copia ferma al 2026 e lascia il resto', ({ section, locale }) => {
    const copy = ARTICLE_HUB_LANDING_HEAD[section][locale];
    const html = applyArticleHubLandingHead(STALE, section, locale);
    const page = new DOMParser().parseFromString(html, 'text/html');
    const meta = (key: string) => page.querySelector(`meta[name="${key}"], meta[property="${key}"]`)?.getAttribute('content');
    expect(page.title).toBe(copy.title);
    expect(page.querySelector('h1')?.textContent).toBe(copy.h1);
    expect(page.querySelector('.s-zvDmuv')?.textContent).toBe(copy.description);
    expect(meta('description')).toBe(copy.description);
    expect(meta('og:title')).toBe(copy.ogTitle);
    expect(meta('og:description')).toBe(copy.ogDescription);
    expect(meta('twitter:title')).toBe(copy.title);
    expect(meta('twitter:description')).toBe(copy.ogDescription);
    expect(meta('og:image')).toBe('/hero-2026.webp');
    expect(html).toContain('<p>Tariffa 2026</p>');
    expect(applyArticleHubLandingHead(html, section, locale)).toBe(html);
  });

  it('non tocca le sezioni che scrivono da sole il proprio titolo', () => {
    expect(applyArticleHubLandingHead(STALE, 'ticino', 'it')).toBe(STALE);
  });

  it.each(['frontaliere', 'svizzera'] as const)('la build scrive lo stesso titolo nelle quattro lingue (%s)', async (section) => {
    const pages = await emitStaticPages(PATHS[section].it, Object.values(PATHS[section]));
    for (const locale of LOCALES) {
      const copy = ARTICLE_HUB_LANDING_HEAD[section][locale];
      const page = new DOMParser().parseFromString(pages[PATHS[section][locale]], 'text/html');
      expect(page.title, locale).toBe(copy.title);
      expect(page.querySelector('h1')?.textContent, locale).toBe(copy.h1);
      expect(page.querySelector('.s-zvDmuv')?.textContent, locale).toBe(copy.description);
      expect(page.querySelector('meta[name="description"]')?.getAttribute('content'), locale).toBe(copy.description);
      expect(page.querySelector('meta[property="og:title"]')?.getAttribute('content'), locale).toBe(copy.ogTitle);
    }
  }, 120_000);
});
