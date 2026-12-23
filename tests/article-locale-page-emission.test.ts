/**
 * One decision on whether the page of an article exists in a language: the
 * slug AND, outside Italian, the body (`isArticleLocaleEmitted`). og-pages
 * already refused to write a page for a slug without a body; the surfaces that
 * LINK pages (RSS, ticker, archives, canton lists, related links, hub cards)
 * used to judge by the slug alone and kept advertising that missing page.
 *
 * Fixture: `alpha-complete` has the four languages; `delta-no-de-body` has the
 * four slugs and the four meta rows but NO German body, and is the newest, so
 * a surface that wrongly keeps it is visible at the top of every list.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { articleBodyPartsFromStaticArticle } from '../services/runtimeArticleResolution';
import { resolveArticleLayoutExposure } from '../packages/articles/engine/shared/articleLayoutExperiment';

import '../build-plugins/articlesSiteShellBootstrap';
import { renderArticlePages } from '../packages/articles/engine/ogPagesPlugin';
import { renderArticleHubPages } from '../packages/articles/engine/articleHubPagesPlugin';
import { renderArticleHubCards } from '../packages/articles/engine/articlesHubCards';
import { computeTickerArticles } from '../packages/articles/engine/newsTickerDataPlugin';
import { readCantonSectionLandingArticles } from '../packages/articles/engine/cantonSectionPages';
import {
  articleArchivePageCount,
  readArticleArchiveUnionSlugs,
  readArticleSectionBodyIds,
} from '../packages/articles/engine/shared/articleArchiveUnion';
import { readBlogUrlSlugs } from '../packages/articles/engine/shared/articleReaders';
import {
  isArticleLocaleEmitted,
  isArticleLocalePageEmitted,
  parseLegacyFallbackBodyArticles,
  readArticleBodyIds,
  readLegacyFallbackBodyArticleIds,
} from '../packages/articles/engine/shared/articleReaderSource.mjs';
import {
  ARTICLE_SECTION_CORE_ALL,
  configureActiveCantonSections,
} from '../packages/articles/engine/shared/articleSectionCore.mjs';
import { buildSectionFeeds, RSS_SECTIONS } from '../packages/articles/engine/rssFeeds.mjs';
import { repairSerpSnippet } from '../build-plugins/shared/clauseTail.mjs';

configureActiveCantonSections(['TI']);

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];
const HUB: Record<Locale, string> = {
  it: 'articoli-frontaliere',
  en: 'cross-border-articles',
  de: 'grenzgaenger-artikel',
  fr: 'articles-frontalier',
};

interface FixtureArticle {
  id: string;
  date: string;
  slugs: Record<Locale, string>;
  bodies: readonly Locale[];
}

const ALPHA: FixtureArticle = {
  id: 'alpha-complete',
  date: '2026-11-03',
  slugs: { it: 'alpha-it', en: 'alpha-en', de: 'alpha-de', fr: 'alpha-fr' },
  bodies: LOCALES,
};
const DELTA: FixtureArticle = {
  id: 'delta-no-de-body',
  date: '2026-11-04',
  slugs: { it: 'delta-it', en: 'delta-en', de: 'delta-de', fr: 'delta-fr' },
  bodies: ['it', 'en', 'fr'],
};
const DELTA_COMPLETE: FixtureArticle = { ...DELTA, bodies: LOCALES };
/** Slugs and meta rows, no body in any language. */
const ORPHAN: FixtureArticle = {
  id: 'orphan-no-body',
  date: '2026-11-05',
  slugs: { it: 'orphan-it', en: 'orphan-en', de: 'orphan-de', fr: 'orphan-fr' },
  bodies: [],
};

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

function record(values: Record<string, string>): string {
  const rows = Object.entries(values).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  return `const translations: Record<string, string> = {\n${rows.join('\n')}\n};\nexport default translations;\n`;
}

function makeRoot(articles: readonly FixtureArticle[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-page-emission-'));
  roots.push(root);
  const write = (relativePath: string, value: string) => {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  write('data/blog-articles-data.ts', `const RAW_ARTICLES = [${articles
    .map((a) => `{ id: '${a.id}', category: 'pratico', date: '${a.date}' }`).join(',')}];`);
  write('services/seo/seo-blog.ts', `export const entries = {${articles.map((a) => `
  'blog-${a.id}': {
    title: 'Titolo ${a.id}', description: 'Descrizione italiana dell’articolo ${a.id}.', keywords: 'frontalieri, fisco',
    ogTitle: 'Titolo ${a.id}', ogDescription: 'Descrizione italiana dell’articolo ${a.id}.',
    canonicalPath: '/articoli-frontaliere/${a.slugs.it}/',
    structuredData: {"@context":"https://schema.org","@type":"Article","headline":"Titolo ${a.id}","datePublished":"${a.date}","description":"Descrizione italiana dell’articolo ${a.id}."},
  },`).join('')}\n};`);
  write('services/routerBlogData.ts', `export const BLOG_SLUGS = ${JSON.stringify(Object.fromEntries(articles.map((a) => [a.id, a.slugs])))};\n`);
  for (const locale of LOCALES) {
    const meta: Record<string, string> = {};
    for (const a of articles) {
      meta[`blog.article.${a.id}.title`] = `Titolo ${a.id} ${locale}`;
      meta[`blog.article.${a.id}.excerpt`] = `Estratto ${a.id} ${locale}`;
    }
    write(`services/locales/blog-meta-${locale}.ts`, record(meta));
    for (const a of articles) {
      if (!a.bodies.includes(locale)) continue;
      const text = locale === 'it'
        ? `Testo italiano riconoscibile ${a.id}.`
        : `Body of ${a.id} written in ${locale}. `.repeat(3);
      write(`services/locales/blog-body/${locale}/${a.id}.ts`, record({ [`blog.article.${a.id}.body1`]: text }));
    }
  }
  return root;
}

const read = (distDir: string, relative: string) => fs.readFileSync(path.join(distDir, relative), 'utf8');

/** Every `<a href>` of an HTML string. */
const hrefs = (html: string): string[] => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const linksTo = (html: string, needle: string): boolean => hrefs(html).some((h) => h.includes(needle));


function assertSummaryBodyRecovery(html: string, locale: Locale) {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  try {
    // The shard parses an inert document before reading the article.
    const parser = new dom.window.DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const article = doc.querySelector('article.ft-blog-article')!;
    const source = article.querySelector('[data-ft-layout-summary-source]')!;
    const baseline = article.cloneNode(true) as Element;
    const baselineSource = baseline.querySelector('[data-ft-layout-summary-source]')!;
    baseline.querySelector('template[data-ft-layout-summary-origin]')?.remove();
    baselineSource.replaceWith(...baselineSource.childNodes);
    const expected = articleBodyPartsFromStaticArticle(baseline);
    expect(expected[1]).toContain(`Editorial ${locale}.`);
    if (locale === 'de') expect(expected[1]).toContain('### Kurz gesagt');
    expect(articleBodyPartsFromStaticArticle(article)).toEqual(expected);

    const root = doc.documentElement;
    const bootstrap = doc.querySelector('script[data-ft-article-layout-bootstrap]')!;
    const decide = new dom.window.Function('document', 'sessionStorage', 'matchMedia', bootstrap.textContent!);
    decide(doc, { getItem: () => JSON.stringify({ enabled: false }) }, () => ({ matches: true }));
    expect(root.getAttribute('data-ft-article-layout-preview')).toBe('control');
    expect(articleBodyPartsFromStaticArticle(article)).toEqual(expected);

    const commit = article.querySelector('script[data-ft-layout-prefix-commit]')!;
    Object.defineProperty(doc, 'currentScript', { value: commit });
    const execute = new dom.window.Function('document', 'performance', commit.textContent!);
    const published = article.outerHTML;
    // Flag off: the commit script leaves the published article as it is.
    execute(doc, { now: () => 0 });
    expect(article.outerHTML).toBe(published);
    expect(resolveArticleLayoutExposure(root)).toBeNull();

    // Assigned control: same article and same deadline as the treatment, only counted.
    const assign = new dom.window.Function(
      'document', 'localStorage', 'sessionStorage', 'matchMedia', 'performance', 'setTimeout', bootstrap.textContent!);
    const openControl = (commitAt: number) => {
      root.removeAttribute('data-ft-article-layout-preview');
      assign(doc, { getItem: () => JSON.stringify({ analytics: true }) }, { getItem: () => JSON.stringify({
        enabled: true, variant: 'control', fetchedAt: Date.now() - 1000, expiresAt: Date.now() + 60_000,
      }) }, () => ({ matches: true }), { now: () => 0 }, () => 0);
      expect(root.getAttribute('data-ft-article-layout-preview')).toBe('control');
      expect(resolveArticleLayoutExposure(root)).toBeNull();
      execute(doc, { now: () => commitAt });
      expect(root.getAttribute('data-ft-article-layout-preview')).toBe('control');
      expect(root.hasAttribute('data-ft-article-layout-deadline')).toBe(false);
      expect(article.outerHTML).toBe(published);
    };
    openControl(60);
    expect(resolveArticleLayoutExposure(root)).toBeNull();
    openControl(59);
    expect(resolveArticleLayoutExposure(root)).toBe('control');
    root.removeAttribute('data-ft-article-layout-arm');

    root.setAttribute('data-ft-article-layout-preview', 'pending');
    root.setAttribute('data-ft-article-layout-deadline', '60');
    execute(doc, { now: () => 60 });
    expect(root.getAttribute('data-ft-article-layout-preview')).toBe('control');
    expect(articleBodyPartsFromStaticArticle(article)).toEqual(expected);

    root.setAttribute('data-ft-article-layout-preview', 'pending');
    root.setAttribute('data-ft-article-layout-deadline', '60');
    execute(doc, { now: () => 59 });
    expect(root.getAttribute('data-ft-article-layout-preview')).toBe('eligible');
    expect(resolveArticleLayoutExposure(root)).toBe('treatment');
    expect(article.querySelector('[data-ft-layout-header] > h1 + [data-ft-layout-summary]')).toBe(source);
    expect(Array.from(source.querySelectorAll('h2, h3, h4'), h => h.tagName)).toEqual(['H2', 'H3', 'H4']);
    expect(article.querySelectorAll('[data-ft-layout-summary], [data-ft-layout-summary-source]')).toHaveLength(1);
    expect(articleBodyPartsFromStaticArticle(article)).toEqual(expected);
  } finally {
    dom.window.close();
  }
}

function assertCopyLink(html: string, locale: Locale) {
  const doc = new JSDOM(html).window.document;
  const button = doc.querySelector<HTMLButtonElement>('[data-ft-layout-share] button')!;
  const labels = {
    it: ['Copia link', 'Copiato!'], en: ['Copy link', 'Copied!'],
    de: ['Link kopieren', 'Kopiert!'], fr: ['Copier le lien', 'Copié !'],
  }[locale];
  expect([button.textContent, button.dataset.copied]).toEqual(labels);
  expect(button.value).toBe(doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')!.href);
  expect(button.getAttribute('onclick')).not.toMatch(/[<>]/);
}

it('emits the editorial summary candidate and WhatsApp canonical for each article locale', async () => {
  const rootDir = makeRoot([ALPHA, DELTA_COMPLETE]);
  const distDir = path.join(rootDir, 'dist');
  const labels = { it: 'In breve', en: 'In short', de: 'Kurz gesagt', fr: 'En bref' };
  for (const locale of LOCALES) {
    for (const article of [ALPHA, DELTA_COMPLETE]) {
      const bodies = Object.fromEntries([1, 2, 3].map(index => {
        const prose = `Testo di prova ${locale} ${index} `.repeat(50);
        const text = article === ALPHA && index === 2
          ? `${locale === 'de' ? '###' : '##'} ${labels[locale]}\n\nEditorial ${locale}.\n\n${locale === 'de' ? '####' : '###'} Vincoli\n\nCondizioni.\n\n${locale === 'de' ? '#####' : '####'} Dettagli\n\nApprofondimento.\n\n## Context\n\n${prose}`
          : prose;
        return [`blog.article.${article.id}.body${index}`, text];
      }));
      fs.writeFileSync(path.join(rootDir, 'services/locales/blog-body', locale, `${article.id}.ts`), record(bodies));
    }
  }
  const exportDir = process.env.X1_SSR_FIXTURE_OUTPUT;
  const variants = ['control', 'atf'];
  const variantKey = 'ARTICLE_DETAIL_ATF_AD_TEST_VARIANT';
  const previous = process.env[variantKey];
  try {
    for (const variant of variants) {
      process.env[variantKey] = variant;
      const result = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
      for (const locale of LOCALES) {
        for (const article of [ALPHA, DELTA_COMPLETE]) {
          const route = result.entries.find(({ articleId }) => articleId === article.id)!.paths[locale];
          const html = read(distDir, route);
          if (exportDir) fs.writeFileSync(path.join(exportDir, `${locale}-${variant}-${article.id}.html`), html);
          expect(html).toContain('data-ft-layout-static');
          expect(html).toContain('https://wa.me/?text=');
          assertCopyLink(html, locale);
          expect((html.match(/<div data-ft-layout-summary-source>/g) ?? []).length).toBe(article === ALPHA ? 1 : 0);
          expect((html.match(/data-ft-layout-prefix-commit/g) ?? []).length).toBe(article === ALPHA ? 1 : 0);
          expect((html.match(/ data-ft-x1-reflow/g) ?? []).length).toBe(article === ALPHA ? 4 : 0);
          expect(html).toContain(`data-ad-variant="${variant}"`);
          if (article === ALPHA) assertSummaryBodyRecovery(html, locale);
        }
      }
    }
  } finally {
    if (previous === undefined) delete process.env[variantKey];
    else process.env[variantKey] = previous;
  }
}, 120_000);

describe('isArticleLocaleEmitted · the one rule', () => {
  const row = { it: 'a-it', en: 'a-en', de: 'a-de', fr: 'a-fr' };
  const ids = (it: string[], en: string[], de: string[], fr: string[]) => ({
    it: new Set(it), en: new Set(en), de: new Set(de), fr: new Set(fr),
  });

  it('needs the slug and, outside Italian, the body', () => {
    // German owns bodies in the tree (another article's), but not this article's.
    const bodies = ids(['a'], ['a'], ['b'], ['a']);
    expect(isArticleLocaleEmitted(row, 'it', 'a', bodies)).toBe(true);
    expect(isArticleLocaleEmitted(row, 'en', 'a', bodies)).toBe(true);
    expect(isArticleLocaleEmitted(row, 'de', 'a', bodies)).toBe(false);
    expect(isArticleLocaleEmitted(row, 'fr', 'a', bodies)).toBe(true);
    // No slug, even with a body: no page.
    expect(isArticleLocaleEmitted({ it: 'a-it', en: 'a-en' }, 'de', 'a', ids(['a'], ['a'], ['a'], ['a']))).toBe(false);
    expect(isArticleLocaleEmitted({ it: 'a-it', de: '  ' }, 'de', 'a', ids(['a'], [], ['a'], []))).toBe(false);
  });

  it('a complete tree: an article without its own body in a locale has no page there, even with no body at all', () => {
    // EN body, no IT and no FR body: the FR slug has no page behind it.
    const bodies = ids([], ['a'], [], []);
    expect(isArticleLocaleEmitted({ en: 'a-en', fr: 'a-fr' }, 'fr', 'a', ids(['b'], ['a'], ['b'], ['b']))).toBe(false);
    expect(isArticleLocaleEmitted({ en: 'a-en', fr: 'a-fr' }, 'en', 'a', bodies)).toBe(true);
    // No body of this article in ANY locale while the others are present: nothing
    // is emitted outside Italian (the slug-only fallback is not per article).
    const others = ids(['b'], ['b'], ['b'], ['b']);
    for (const locale of ['en', 'de', 'fr'] as const) {
      expect(isArticleLocaleEmitted({ it: 'a-it', en: 'a-en', de: 'a-de', fr: 'a-fr' }, locale, 'a', others), locale).toBe(false);
    }
    // Italian: og-pages writes the page from the SEO entry with or without an
    // Italian body, so the slug is enough.
    expect(isArticleLocaleEmitted({ it: 'a-it', en: 'a-en' }, 'it', 'a', others)).toBe(true);
  });

  it('the slug alone answers only for a tree with no body at all, not for one missing locale', () => {
    // IT/EN/FR bodies of other articles, no German directory: still a tree with
    // bodies, so a German slug without its body is not a page.
    const noGerman = ids(['a', 'b'], ['a', 'b'], [], ['a', 'b']);
    expect(isArticleLocaleEmitted(row, 'de', 'a', noGerman)).toBe(false);
    expect(isArticleLocaleEmitted(row, 'en', 'z', noGerman)).toBe(false);
    expect(isArticleLocaleEmitted(row, 'en', 'a', noGerman)).toBe(true);
    expect(isArticleLocaleEmitted(row, 'de', 'a', ids([], [], [], []))).toBe(true);
  });

  it('reads the ids from the body directory listing, per locale, and tolerates missing directories', () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const bodyIds = readArticleBodyIds(fs, path, path.join(rootDir, 'services/locales/blog-body'));
    expect([...bodyIds.it].sort()).toEqual([ALPHA.id, DELTA.id]);
    expect([...bodyIds.de]).toEqual([ALPHA.id]);
    const none = readArticleBodyIds(fs, path, path.join(rootDir, 'nowhere'));
    expect(LOCALES.map((l) => none[l].size)).toEqual([0, 0, 0, 0]);
    expect([...readArticleSectionBodyIds(fs, path, rootDir, 'frontaliere').de]).toEqual([ALPHA.id]);
  });
});

describe('an article with no body in any language', () => {
  const tickerOf = (rootDir: string) => computeTickerArticles(fs, path, rootDir, [
    { id: ORPHAN.id, date: ORPHAN.date }, { id: ALPHA.id, date: ALPHA.date },
  ] as never, { hubLocales: LOCALES }).map((item) => item.id);

  it('complete tree: the ticker leaves it out and og-pages writes only the Italian page', async () => {
    const rootDir = makeRoot([ALPHA, ORPHAN]);
    expect(tickerOf(rootDir)).toEqual([ALPHA.id]);
    const result = await renderArticlePages({ rootDir, distDir: path.join(rootDir, 'dist'), section: 'frontaliere' });
    const orphan = result.entries.find((entry) => entry.articleId === ORPHAN.id)!;
    expect(Object.keys(orphan.paths)).toEqual(['it']);
  }, 120_000);

  it('empty tree (no body of any article): cannot be judged, the slugs decide as before', () => {
    const rootDir = makeRoot([ALPHA, ORPHAN]);
    fs.rmSync(path.join(rootDir, 'services/locales/blog-body'), { recursive: true });
    expect(tickerOf(rootDir)).toEqual([ORPHAN.id, ALPHA.id]);
  });

  it('a tree holding the bodies of one article only judges every other article without a body', () => {
    // The contract of the rule: a tree with bodies is judged complete. No build
    // runs on a partial tree (see DIAGNOSI in the PR body).
    const rootDir = makeRoot([ALPHA, ORPHAN]);
    const bodyIds = readArticleBodyIds(fs, path, path.join(rootDir, 'services/locales/blog-body'));
    const row = ORPHAN.slugs;
    expect(LOCALES.map((l) => isArticleLocaleEmitted(row, l, ORPHAN.id, bodyIds))).toEqual([true, false, false, false]);
  });
});

const LEGACY_IDS = ['permesso-g-pro-contro-2026', 'iniziativa-salari-ticino', 'cantieri-traffico-a9-ticino'];

describe('the closed legacy list: no body in any language, served by the fallback renderer', () => {
  const ids = (it: string[], en: string[], de: string[], fr: string[]) => ({
    it: new Set(it), en: new Set(en), de: new Set(de), fr: new Set(fr),
  });
  const LEGACY: FixtureArticle = {
    id: LEGACY_IDS[2],
    date: '2026-11-06',
    slugs: { it: 'a9-it', en: 'a9-en', de: 'a9-de', fr: 'a9-fr' },
    bodies: [],
  };

  it('the file holds the three articles, each with a reason', () => {
    expect([...readLegacyFallbackBodyArticleIds()].sort()).toEqual([...LEGACY_IDS].sort());
    const raw = fs.readFileSync(
      path.resolve(__dirname, '../packages/articles/engine/shared/legacy-fallback-body-articles.json'), 'utf8',
    );
    for (const row of JSON.parse(raw).articles) expect(row.reason.length, row.id).toBeGreaterThan(20);
  });

  it('validates the file: array, id and reason on every row, no duplicates', () => {
    expect(() => parseLegacyFallbackBodyArticles('{}')).toThrow(/articles/);
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":"a"}]}')).toThrow(/id\/reason/);
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":"a","reason":"x"},{"id":"a","reason":"y"}]}')).toThrow(/duplicate/);
    expect([...parseLegacyFallbackBodyArticles('{"articles":[{"id":"a","reason":"x"}]}')]).toEqual(['a']);
    // Non-canonical ids would pass trim() and never match: rejected as a file error.
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":" a","reason":"x"}]}')).toThrow(/non-canonical/);
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":"a ","reason":"x"}]}')).toThrow(/non-canonical/);
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":"Articolo-A","reason":"x"}]}')).toThrow(/non-canonical/);
    expect(() => parseLegacyFallbackBodyArticles('{"articles":[{"id":"articolo_a","reason":"x"}]}')).toThrow(/non-canonical/);
    expect([...parseLegacyFallbackBodyArticles('{"articles":[{"id":"articolo-a-2026","reason":"x"}]}')]).toEqual(['articolo-a-2026']);
  });

  it('a legacy article with no body follows the slug in every language; another one does not', () => {
    const row = { it: 'a-it', en: 'a-en', de: 'a-de', fr: 'a-fr' };
    const full = ids(['b'], ['b'], ['b'], ['b']);
    const legacy = new Set(['a']);
    for (const locale of LOCALES) {
      expect(isArticleLocaleEmitted(row, locale, 'a', full, legacy), `legacy ${locale}`).toBe(true);
    }
    expect(LOCALES.map((l) => isArticleLocaleEmitted(row, l, 'a', full, new Set()))).toEqual([true, false, false, false]);
    // The list never lends a slug that is not there.
    expect(isArticleLocaleEmitted({ it: 'a-it' }, 'de', 'a', full, legacy)).toBe(false);
    expect(isArticleLocalePageEmitted('a-de', false, true, true)).toBe(true);
    expect(isArticleLocalePageEmitted(undefined, false, true, true)).toBe(false);
    expect(isArticleLocalePageEmitted('a-de', false, true)).toBe(false);
  });

  it('through the real list: pages in four languages for the legacy article, only Italian for the others', async () => {
    const rootDir = makeRoot([ALPHA, LEGACY, ORPHAN]);
    const result = await renderArticlePages({ rootDir, distDir: path.join(rootDir, 'dist'), section: 'frontaliere' });
    const pathsOf = (id: string) => Object.keys(result.entries.find((entry) => entry.articleId === id)!.paths).sort();
    expect(pathsOf(LEGACY.id)).toEqual(['de', 'en', 'fr', 'it']);
    expect(pathsOf(ORPHAN.id)).toEqual(['it']);
    expect(pathsOf(ALPHA.id)).toEqual(['de', 'en', 'fr', 'it']);
    const ticker = computeTickerArticles(fs, path, rootDir, [
      { id: ORPHAN.id, date: ORPHAN.date }, { id: LEGACY.id, date: LEGACY.date }, { id: ALPHA.id, date: ALPHA.date },
    ] as never, { hubLocales: LOCALES });
    expect(ticker.map((item) => item.id)).toEqual([LEGACY.id, ALPHA.id]);
  }, 120_000);

  const root = path.resolve(__dirname, '..');
  const registry = path.join(root, 'packages/articles/content/blog-articles-data.ts');
  const bodyRoot = path.join(root, 'packages/articles/content/blog-body');
  const hasRealData = fs.existsSync(registry) && fs.existsSync(path.join(bodyRoot, 'it'))
    && fs.readdirSync(path.join(bodyRoot, 'it')).length > 1000;

  it.skipIf(!hasRealData)('real data: every listed id is in the registry and has no body in any language', () => {
    const source = fs.readFileSync(registry, 'utf8');
    const bodies = readArticleBodyIds(fs, path, bodyRoot);
    for (const id of readLegacyFallbackBodyArticleIds()) {
      expect(source, `${id} in blog-articles-data`).toContain(`'${id}'`);
      for (const locale of LOCALES) expect(bodies[locale].has(id), `${id} has a ${locale} body: take it off the list`).toBe(false);
    }
  });
});

describe('readArticleBodyIds · memoized per body root', () => {
  it('returns the same listing while the directories are unchanged and re-reads when one changes', () => {
    const rootDir = makeRoot([ALPHA]);
    const bodyRoot = path.join(rootDir, 'services/locales/blog-body');
    const first = readArticleBodyIds(fs, path, bodyRoot);
    expect(readArticleBodyIds(fs, path, bodyRoot)).toBe(first);

    // A body that appears (dev server, new article): the directory mtime moves.
    fs.writeFileSync(path.join(bodyRoot, 'de', 'late.ts'), record({ 'blog.article.late.body1': 'x'.repeat(40) }));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(bodyRoot, 'de'), later, later);
    const second = readArticleBodyIds(fs, path, bodyRoot);
    expect(second).not.toBe(first);
    expect([...second.de].sort()).toEqual([ALPHA.id, 'late']);
    expect([...second.en]).toEqual([ALPHA.id]);

    // A locale directory that disappears is noticed too.
    fs.rmSync(path.join(bodyRoot, 'fr'), { recursive: true });
    expect(readArticleBodyIds(fs, path, bodyRoot).fr.size).toBe(0);
  });

  it('keeps separate listings for separate roots', () => {
    const a = makeRoot([ALPHA]);
    const b = makeRoot([ALPHA, DELTA]);
    const read = (root: string) => readArticleBodyIds(fs, path, path.join(root, 'services/locales/blog-body'));
    expect(read(a).it.size).toBe(1);
    expect(read(b).it.size).toBe(2);
    expect(read(a).it.size).toBe(1);
  });
});

describe('a German slug without a German body is not a page: no surface links it', () => {
  it('RSS: left out of the German feed, kept in the others', () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const section = RSS_SECTIONS[0];
    fs.mkdirSync(path.join(rootDir, 'seo'), { recursive: true });
    const seo = fs.readFileSync(path.join(rootDir, 'services/seo/seo-blog.ts'), 'utf8')
      .replace(/structuredData: \{/g, 'structuredData: { "articleSection": "Pratico", ');
    fs.writeFileSync(path.join(rootDir, 'seo', section.seoFiles[0]), seo);
    const { feeds } = buildSectionFeeds({
      fs, path, rootDir, section, repairSerpSnippet,
      indexExclusions: new Set<string>(),
      layout: { seoDir: 'seo', localesDir: 'services/locales' },
    });
    const byFile = new Map<string, string>(feeds as Array<[string, string]>);
    const feed = (locale: Locale) => byFile.get(section.feedFile(locale))!;
    for (const locale of ['it', 'en', 'fr'] as const) {
      expect(feed(locale), locale).toContain(`${locale === 'it' ? '' : `/${locale}`}/${HUB[locale]}/delta-${locale}/`);
    }
    expect(feed('de')).toContain('alpha-de');
    for (const forbidden of ['delta-de', 'delta-it', 'delta-en', 'delta-fr']) {
      expect(feed('de'), forbidden).not.toContain(forbidden);
    }
  });

  it('ticker: the article stays out until it is complete, and the next one takes its place', () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const articles = [{ id: DELTA.id, date: DELTA.date }, { id: ALPHA.id, date: ALPHA.date }] as never;
    const ticker = computeTickerArticles(fs, path, rootDir, articles, { hubLocales: LOCALES });
    expect(ticker.map((item) => item.id)).toEqual([ALPHA.id]);

    // A layout that keeps the bodies elsewhere (the articles repository) says where.
    const corpusRoot = makeRoot([ALPHA, DELTA]);
    fs.renameSync(path.join(corpusRoot, 'services/locales/blog-body'), path.join(corpusRoot, 'bodies'));
    const viaLayout = computeTickerArticles(fs, path, corpusRoot, articles, { hubLocales: LOCALES, bodyDir: 'bodies' });
    expect(viaLayout.map((item) => item.id)).toEqual([ALPHA.id]);
  });

  it('archives: the German archive and its page count leave it out; the others list it', async () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticleHubPages({ rootDir, distDir, section: 'frontaliere' });
    const archive = (locale: Locale) => {
      const page = result.pathsByLocale[locale].find((file) => /\/tutti\/index\.html$|\/(all|alle|tous)\/index\.html$/.test(file));
      expect(page, `${locale} archive page`).toBeTruthy();
      return read(distDir, page!);
    };
    expect(linksTo(archive('it'), '/delta-it/')).toBe(true);
    expect(linksTo(archive('en'), '/delta-en/')).toBe(true);
    expect(linksTo(archive('fr'), '/delta-fr/')).toBe(true);
    const de = archive('de');
    expect(linksTo(de, '/alpha-de/')).toBe(true);
    for (const forbidden of ['delta-partial', 'delta-no-de-body', 'delta-it', 'delta-en', 'delta-fr', 'delta-de']) {
      expect(de, forbidden).not.toContain(forbidden);
    }

    // The page count is the one the emitter uses, on the filtered archive.
    const union = readArticleArchiveUnionSlugs(fs, path, rootDir, 'frontaliere');
    const slugs = readBlogUrlSlugs(fs, path, rootDir);
    const bodyIds = readArticleSectionBodyIds(fs, path, rootDir, 'frontaliere');
    expect(union.size).toBe(2);
    expect(articleArchivePageCount(union, slugs, 'de', bodyIds, 1)).toBe(1);
    expect(articleArchivePageCount(union, slugs, 'en', bodyIds, 1)).toBe(2);
    expect(articleArchivePageCount(union, slugs, 'it', bodyIds, 1)).toBe(2);
    expect(articleArchivePageCount(new Set(), slugs, 'de', bodyIds, 1)).toBe(1);
  }, 120_000);

  it('related links: the complete article links it where it has a page, never in German', async () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
    const alpha = result.entries.find((entry) => entry.articleId === ALPHA.id)!;
    const delta = result.entries.find((entry) => entry.articleId === DELTA.id)!;
    expect(Object.keys(delta.paths).sort()).toEqual(['en', 'fr', 'it']);
    for (const locale of ['it', 'en', 'fr'] as const) {
      expect(linksTo(read(distDir, alpha.paths[locale]!), `/${HUB[locale]}/delta-${locale}/`), locale).toBe(true);
    }
    const alphaDe = read(distDir, alpha.paths.de!);
    for (const forbidden of ['delta-no-de-body', 'delta-it', 'delta-en', 'delta-fr', 'delta-de']) {
      expect(alphaDe, forbidden).not.toContain(forbidden);
    }
  }, 120_000);

  it('canton list: a slug without its body is not listed', () => {
    const section = 'canton-ti';
    const core = ARTICLE_SECTION_CORE_ALL[section];
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-page-emission-canton-'));
    roots.push(rootDir);
    const write = (relativePath: string, value: string) => {
      const target = path.join(rootDir, relativePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, value);
    };
    const articles = [ALPHA, DELTA];
    write(core.registryFile, `export const CANTON_ARTICLES = [\n${articles.map((a) => `  { id: '${a.id}', category: 'pratico', date: '${a.date}', image: '/images/blog/${a.id}.webp' },`).join('\n')}\n];\n`);
    write(core.slugDataFile, `export const CANTON_SLUGS = ${JSON.stringify(Object.fromEntries(articles.map((a) => [a.id, a.slugs])))};\n`);
    for (const locale of LOCALES) {
      const meta: Record<string, string> = {};
      for (const a of articles) {
        meta[`blog.article.${a.id}.title`] = `Titolo ${a.id} ${locale}`;
        meta[`blog.article.${a.id}.excerpt`] = `Estratto ${a.id} ${locale}`;
      }
      write(`services/locales/${core.metaPrefix}-${locale}.ts`, record(meta));
      for (const a of articles) {
        if (a.bodies.includes(locale)) write(`services/locales/${core.bodyDir}/${locale}/${a.id}.ts`, record({ [`blog.article.${a.id}.body1`]: 'x'.repeat(80) }));
      }
    }
    const listed = (locale: Locale) => readCantonSectionLandingArticles(fs, path, rootDir, section, locale).map((a) => a.id);
    expect(listed('it').sort()).toEqual([ALPHA.id, DELTA.id].sort());
    expect(listed('en').sort()).toEqual([ALPHA.id, DELTA.id].sort());
    expect(listed('fr').sort()).toEqual([ALPHA.id, DELTA.id].sort());
    expect(listed('de')).toEqual([ALPHA.id]);
  });
});

describe('hub cards: a locale without a page gets no card and never an id link', () => {
  const articles = ['a', 'b', 'c'].map((id) => ({ id, category: 'pratico', date: '2026-10-01', image: `/img/${id}.webp` }));
  const render = (over: Partial<Parameters<typeof renderArticleHubCards>[0]> = {}) => renderArticleHubCards({
    articles, locale: 'de', sectionSlug: HUB.de, localePrefix: 'de', resolveMeta: () => null,
    resolveSlug: (id) => (id === 'b' ? undefined : `${id}-de`),
    ...over,
  });

  it('default (no predicate): an article without a slug is omitted, not linked by its id', () => {
    expect(hrefs(render())).toEqual([`/de/${HUB.de}/a-de/`, `/de/${HUB.de}/c-de/`]);
    expect(hrefs(render({ resolveSlug: () => undefined }))).toEqual([]);
    expect(hrefs(render({ resolveSlug: (id) => (id === 'a' ? '  ' : `${id}-de`) }))).toEqual([`/de/${HUB.de}/b-de/`, `/de/${HUB.de}/c-de/`]);
  });

  it('a predicate can only narrow further, never re-admit a card with no slug', () => {
    expect(hrefs(render({ hasLocalePage: (id) => id !== 'a' }))).toEqual([`/de/${HUB.de}/c-de/`]);
    expect(hrefs(render({ hasLocalePage: () => true }))).toEqual([`/de/${HUB.de}/a-de/`, `/de/${HUB.de}/c-de/`]);
  });

  it('the page rule as predicate: slug without body leaves no card and the next one takes its place', () => {
    const rows: Record<string, Record<Locale, string>> = Object.fromEntries(
      ['a', 'b', 'c'].map((id) => [id, { it: `${id}-it`, en: `${id}-en`, de: `${id}-de`, fr: `${id}-fr` }]),
    );
    const bodyIds = { it: new Set(['a', 'b', 'c']), en: new Set(['a', 'b', 'c']), de: new Set(['a', 'c']), fr: new Set(['a', 'b', 'c']) };
    const html = render({
      limit: 2,
      resolveSlug: (id) => rows[id].de,
      hasLocalePage: (id) => isArticleLocaleEmitted(rows[id], 'de', id, bodyIds),
    });
    expect(hrefs(html)).toEqual([`/de/${HUB.de}/a-de/`, `/de/${HUB.de}/c-de/`]);
  });
});

describe('a complete article is unchanged on every surface', () => {
  it('lists all four languages in RSS, ticker, archives, related links and hub cards', async () => {
    const rootDir = makeRoot([ALPHA, DELTA_COMPLETE]);
    const distDir = path.join(rootDir, 'dist');

    const ticker = computeTickerArticles(fs, path, rootDir, [
      { id: DELTA.id, date: DELTA.date }, { id: ALPHA.id, date: ALPHA.date },
    ] as never, { hubLocales: LOCALES });
    expect(ticker.map((item) => item.id)).toEqual([DELTA.id, ALPHA.id]);
    expect(ticker[0].slug).toEqual(DELTA.slugs);

    const hub = await renderArticleHubPages({ rootDir, distDir, section: 'frontaliere' });
    for (const locale of LOCALES) {
      const page = hub.pathsByLocale[locale].find((file) => /\/tutti\/index\.html$|\/(all|alle|tous)\/index\.html$/.test(file))!;
      const html = read(distDir, page);
      expect(linksTo(html, `/delta-${locale}/`), `archive ${locale}`).toBe(true);
      expect(linksTo(html, `/alpha-${locale}/`), `archive ${locale}`).toBe(true);
    }

    const articlesResult = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
    for (const entry of articlesResult.entries) {
      expect(Object.keys(entry.paths).sort(), entry.articleId).toEqual(['de', 'en', 'fr', 'it']);
      const sibling = entry.articleId === ALPHA.id ? 'delta' : 'alpha';
      for (const locale of LOCALES) {
        expect(linksTo(read(distDir, entry.paths[locale]!), `/${HUB[locale]}/${sibling}-${locale}/`), `${entry.articleId} ${locale}`).toBe(true);
      }
    }

    const union = readArticleArchiveUnionSlugs(fs, path, rootDir, 'frontaliere');
    const slugs = readBlogUrlSlugs(fs, path, rootDir);
    const bodyIds = readArticleSectionBodyIds(fs, path, rootDir, 'frontaliere');
    for (const locale of LOCALES) expect(articleArchivePageCount(union, slugs, locale, bodyIds, 1), locale).toBe(2);
  }, 120_000);
});
