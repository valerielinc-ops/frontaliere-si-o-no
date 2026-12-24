// @vitest-environment jsdom
/**
 * Le pagine «articoli frontaliere» e «articoli Svizzera» hanno un titolo solo:
 * lo leggono la build e il rinfresco che parte dalla copia già online.
 */
import { describe, expect, it, vi } from 'vitest';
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
<body><article><h1 class="s-lHdmvf">Articoli 2026</h1><p class="s-zvDmuv">Guide 2026.</p><div><p>Tariffa 2026</p></div></article></body>`;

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
    expect(page.querySelector('h1 + p')?.textContent).toBe(copy.description);
    expect(meta('description')).toBe(copy.description);
    expect(meta('og:title')).toBe(copy.ogTitle);
    expect(meta('og:description')).toBe(copy.ogDescription);
    expect(meta('twitter:title')).toBe(copy.title);
    expect(meta('twitter:description')).toBe(copy.ogDescription);
    expect(meta('og:image')).toBe('/hero-2026.webp');
    expect(html).toContain('<p>Tariffa 2026</p>');
    expect(applyArticleHubLandingHead(html, section, locale)).toBe(html);
  });

  it('trova il testo introduttivo dalla posizione, anche se la classe cambia', () => {
    const onMissing = vi.fn();
    const shell = STALE.replace('class="s-zvDmuv"', 'class="s-Qw3rTy"').replace('</h1>', '</h1><!-- hero -->');
    const html = applyArticleHubLandingHead(shell, 'frontaliere', 'it', onMissing);
    expect(html).toContain(`<p class="s-Qw3rTy">${ARTICLE_HUB_LANDING_HEAD.frontaliere.it.description}</p>`);
    expect(html).toContain('<p>Tariffa 2026</p>');
    expect(onMissing).not.toHaveBeenCalled();
  });

  it.each([
    ['<title>', /<title>.*?<\/title>/],
    ['<h1>', /<h1[^>]*>.*?<\/h1>/],
    ['paragrafo dopo <h1>', /<p class="s-zvDmuv">.*?<\/p>/],
    ['<meta description>', /<meta name="description"[^>]*>/],
    ['<meta og:title>', /<meta property="og:title"[^>]*>/],
  ])('segnala %s assente e scrive comunque gli altri', (tag, pattern) => {
    const onMissing = vi.fn();
    const copy = ARTICLE_HUB_LANDING_HEAD.frontaliere.it;
    const shell = STALE.replace(pattern, '');
    expect(shell).not.toBe(STALE);
    const html = applyArticleHubLandingHead(shell, 'frontaliere', 'it', onMissing);
    // Senza H1 manca anche l'aggancio del paragrafo.
    expect(onMissing.mock.calls.flat()).toEqual(tag === '<h1>' ? ['<h1>', 'paragrafo dopo <h1>'] : [tag]);
    expect(html).toContain(`<meta name="twitter:title" content="${copy.title}">`);
    expect(html).toContain('<p>Tariffa 2026</p>');
  });

  it('non scambia la firma dell’autore per il testo introduttivo', () => {
    const onMissing = vi.fn();
    const shell = STALE.replace('<p class="s-zvDmuv">Guide 2026.</p>', '<p itemprop="author">Redazione</p>');
    expect(applyArticleHubLandingHead(shell, 'frontaliere', 'it', onMissing)).toContain('<p itemprop="author">Redazione</p>');
    expect(onMissing).toHaveBeenCalledWith('paragrafo dopo <h1>');
  });

  it('senza un gestore proprio scrive l’errore nel log', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    applyArticleHubLandingHead(STALE.replace(/<title>.*?<\/title>/, ''), 'svizzera', 'de');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('svizzera/de: manca <title>'));
    error.mockRestore();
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
      expect(page.querySelector('h1 + p')?.textContent, locale).toBe(copy.description);
      expect(page.querySelector('meta[name="description"]')?.getAttribute('content'), locale).toBe(copy.description);
      expect(page.querySelector('meta[property="og:title"]')?.getAttribute('content'), locale).toBe(copy.ogTitle);
    }
  }, 120_000);
});
