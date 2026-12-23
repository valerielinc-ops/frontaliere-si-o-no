/**
 * Partial publication of an article's languages (owner decision, 2026-12-05):
 * when a translation keeps failing, the article goes out in Italian plus the
 * languages that are already verified, and the missing language has NO page and
 * NO hreflang until a background resume completes it.
 *
 * The fixture is a synthetic corpus: `alpha-complete` has all four languages,
 * `beta-partial` has no German (no slug, body or meta), `gamma-no-fr-body` has
 * a French slug but no French body while the Italian body exists. Every
 * assertion is about what the SITE emits; the corpus side (writing a row
 * without the language) is a separate change.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderArticlePages } from '../build-plugins/ogPagesPlugin';
import { articleBodySectionLabel, buildArticleSeoSections } from '../build-plugins/articleSeoFallback';
import { renderArticleHubPages } from '../packages/articles/engine/articleHubPagesPlugin';
import { renderArticleHubCards } from '../packages/articles/engine/articlesHubCards';
import { computeTickerArticles } from '../packages/articles/engine/newsTickerDataPlugin';
import {
  readArticleArchiveUnionSlugs,
  countArticleArchivePages,
  readArticleSectionBodyIds,
} from '../build-plugins/shared/articleArchiveUnion';
import { readBlogUrlSlugs } from '../build-plugins/shared/articleReaders';
import { buildSectionFeeds, RSS_SECTIONS } from '../packages/articles/engine/rssFeeds.mjs';
import { buildLocaleRows } from '../build-plugins/topicClusterHubsPlugin';
import { repairSerpSnippet } from '../build-plugins/shared/clauseTail.mjs';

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
  slugs: Partial<Record<Locale, string>>;
  /** Locales that carry a body file. */
  bodies: readonly Locale[];
  /** Locales that carry meta (title + excerpt). */
  meta: readonly Locale[];
}

const ALPHA: FixtureArticle = {
  id: 'alpha-complete',
  date: '2026-11-03',
  slugs: { it: 'alpha-it', en: 'alpha-en', de: 'alpha-de', fr: 'alpha-fr' },
  bodies: LOCALES,
  meta: LOCALES,
};
const BETA: FixtureArticle = {
  id: 'beta-partial',
  date: '2026-11-02',
  slugs: { it: 'beta-it', en: 'beta-en', fr: 'beta-fr' },
  bodies: ['it', 'en', 'fr'],
  meta: ['it', 'en', 'fr'],
};
const GAMMA: FixtureArticle = {
  id: 'gamma-no-fr-body',
  date: '2026-11-01',
  slugs: { it: 'gamma-it', en: 'gamma-en', de: 'gamma-de', fr: 'gamma-fr' },
  bodies: ['it', 'en', 'de'],
  meta: LOCALES,
};

const ITALIAN_SENTENCE = 'Testo italiano riconoscibile che non deve mai comparire sotto un indirizzo di un’altra lingua.';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

function record(values: Record<string, string>): string {
  const rows = Object.entries(values).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  return `const translations: Record<string, string> = {\n${rows.join('\n')}\n};\nexport default translations;\n`;
}

function slugRows(articles: readonly FixtureArticle[]): string {
  return `export const BLOG_SLUGS = ${JSON.stringify(Object.fromEntries(articles.map((a) => [a.id, a.slugs])))};\n`;
}

function makeRoot(articles: readonly FixtureArticle[], opts: { slugsSource?: string } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-locale-'));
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
  write('services/routerBlogData.ts', opts.slugsSource ?? slugRows(articles));
  for (const locale of LOCALES) {
    const meta: Record<string, string> = {};
    for (const a of articles) {
      if (!a.meta.includes(locale)) continue;
      meta[`blog.article.${a.id}.title`] = `Titolo ${a.id} ${locale}`;
      meta[`blog.article.${a.id}.excerpt`] = `Estratto ${a.id} ${locale}`;
    }
    write(`services/locales/blog-meta-${locale}.ts`, record(meta));
    for (const a of articles) {
      if (!a.bodies.includes(locale)) continue;
      const text = locale === 'it'
        ? `${ITALIAN_SENTENCE} ${a.id}.`
        : `Body of ${a.id} written in ${locale}. `.repeat(3);
      write(`services/locales/blog-body/${locale}/${a.id}.ts`, record({ [`blog.article.${a.id}.body1`]: text }));
    }
  }
  return root;
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
  ));
}

const read = (distDir: string, relative: string) => fs.readFileSync(path.join(distDir, relative), 'utf8');
const hreflangs = (html: string): Array<string | null> => (
  Array.from(new JSDOM(html).window.document.querySelectorAll('link[rel="alternate"][hreflang]')) as Element[]
).map((el) => el.getAttribute('hreflang'));

describe('partial publication · article pages (renderArticlePages)', () => {
  it('emits no page, hreflang, locale-nav link or related link for the language that is not published', async () => {
    const rootDir = makeRoot([ALPHA, BETA]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });

    const beta = result.entries.find((entry) => entry.articleId === BETA.id)!;
    expect(Object.keys(beta.paths).sort()).toEqual(['en', 'fr', 'it']);
    expect(Object.keys(beta.urls).sort()).toEqual(['en', 'fr', 'it']);
    expect(Object.keys(beta.flatPaths).sort()).toEqual(['en', 'fr', 'it']);

    // No German page of the partial article exists on disk, in either form.
    const files = walk(distDir).map((file) => path.relative(distDir, file));
    expect(files.filter((file) => file.startsWith('de/') && file.includes('beta'))).toEqual([]);
    expect(files.filter((file) => file.includes('beta-'))).toHaveLength(6); // it/en/fr × (dir + flat)

    for (const locale of ['it', 'en', 'fr'] as const) {
      const html = read(distDir, beta.paths[locale]!);
      expect(hreflangs(html).sort(), `${locale} hreflang set`).toEqual(['en', 'fr', 'it', 'x-default']);
      expect(html, `${locale} must not link the German page`).not.toContain('beta-de');
      expect(html).not.toContain('/de/grenzgaenger-artikel/beta');
    }

    // The complete article keeps all four languages ...
    const alpha = result.entries.find((entry) => entry.articleId === ALPHA.id)!;
    expect(Object.keys(alpha.paths).sort()).toEqual(['de', 'en', 'fr', 'it']);
    // ... links the partial one where it exists ...
    expect(read(distDir, alpha.paths.en!)).toContain(`/en/${HUB.en}/beta-en/`);
    expect(read(distDir, alpha.paths.fr!)).toContain(`/fr/${HUB.fr}/beta-fr/`);
    // ... and never where it does not: no link to its id, to its Italian slug
    // or to a made-up German address.
    const alphaDe = read(distDir, alpha.paths.de!);
    for (const forbidden of ['beta-partial', 'beta-it', 'beta-en', 'beta-fr', 'beta-de']) {
      expect(alphaDe, `German page of the complete article links ${forbidden}`).not.toContain(forbidden);
    }
  }, 120_000);

  it('never ships Italian text under the URL of another language', async () => {
    const rootDir = makeRoot([ALPHA, GAMMA]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });

    const gamma = result.entries.find((entry) => entry.articleId === GAMMA.id)!;
    // French has a slug but no body while the Italian body exists: not published.
    expect(Object.keys(gamma.paths).sort()).toEqual(['de', 'en', 'it']);
    expect(hreflangs(read(distDir, gamma.paths.en!)).sort()).toEqual(['de', 'en', 'it', 'x-default']);

    for (const file of walk(distDir)) {
      const relative = path.relative(distDir, file);
      if (!relative.endsWith('.html') || relative.startsWith('en/') === false && relative.startsWith('de/') === false && relative.startsWith('fr/') === false) continue;
      expect(fs.readFileSync(file, 'utf8'), `${relative} carries Italian body text`).not.toContain(ITALIAN_SENTENCE);
    }
  }, 120_000);

  it('does not change the output for articles that have all four languages', async () => {
    const rootDir = makeRoot([ALPHA, { ...BETA, id: 'delta-complete', slugs: { it: 'delta-it', en: 'delta-en', de: 'delta-de', fr: 'delta-fr' }, bodies: LOCALES, meta: LOCALES }]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });

    for (const entry of result.entries) {
      expect(Object.keys(entry.paths).sort(), entry.articleId).toEqual(['de', 'en', 'fr', 'it']);
      for (const locale of LOCALES) {
        const html = read(distDir, entry.paths[locale]!);
        expect(hreflangs(html).sort(), `${entry.articleId} ${locale}`).toEqual(['de', 'en', 'fr', 'it', 'x-default']);
      }
      // Each page links the sibling article in its own language, by slug.
      const siblingSlug = entry.articleId === ALPHA.id ? 'delta' : 'alpha';
      for (const locale of LOCALES) {
        expect(read(distDir, entry.paths[locale]!)).toContain(`${locale === 'it' ? '' : `/${locale}`}/${HUB[locale]}/${siblingSlug}-${locale}/`);
      }
    }
  }, 120_000);
});

describe('short article pages (#23007)', () => {
  const DELTA: FixtureArticle = {
    ...ALPHA, id: 'delta-complete', date: '2026-11-02',
    slugs: { it: 'delta-it', en: 'delta-en', de: 'delta-de', fr: 'delta-fr' },
  };
  const BODYLESS: FixtureArticle = {
    ...ALPHA, id: 'omega-bodyless', date: '2026-11-01', bodies: [],
    slugs: { it: 'omega-it', en: 'omega-en', de: 'omega-de', fr: 'omega-fr' },
  };
  const headings = (html: string) => (
    Array.from(new JSDOM(html).window.document.querySelectorAll('article h2')) as Element[]
  ).map((el) => el.textContent);

  it('never pads a short body with generic prose, and titles related links in the page language', async () => {
    const rootDir = makeRoot([ALPHA, DELTA]);
    const distDir = path.join(rootDir, 'dist');
    const { entries } = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
    const alpha = entries.find((entry) => entry.articleId === ALPHA.id)!;
    for (const locale of LOCALES) {
      const html = read(distDir, alpha.paths[locale]!);
      const found = headings(html);
      expect(found, locale).toContain(articleBodySectionLabel(locale, 1));
      for (const { heading } of buildArticleSeoSections(locale, 'x', 'x', '')) {
        expect(found, `${locale} filler`).not.toContain(heading);
      }
      const related = new JSDOM(html).window.document.querySelector(`[data-article-related] a[href*="/delta-${locale}/"]`);
      expect(related?.textContent, `${locale} related title`).toBe(`Titolo delta-complete ${locale}`);
    }
  }, 120_000);

  it('still renders the generic prose for an article without any body', async () => {
    const rootDir = makeRoot([ALPHA, BODYLESS]);
    const distDir = path.join(rootDir, 'dist');
    const { entries } = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
    const page = entries.find((entry) => entry.articleId === BODYLESS.id)!;
    expect(headings(read(distDir, page.paths.it!))).toContain(buildArticleSeoSections('it', 'x', 'x', '')[0].heading);
  }, 120_000);
});

describe('partial publication · hubs, archive, feeds, cards, ticker', () => {
  it('lists the partial article only in the archives of the languages that have it', async () => {
    const rootDir = makeRoot([ALPHA, BETA]);
    const distDir = path.join(rootDir, 'dist');
    const result = await renderArticleHubPages({ rootDir, distDir, section: 'frontaliere' });

    const archiveHtml = (locale: Locale) => {
      const page = result.pathsByLocale[locale].find((file) => /\/tutti\/index\.html$|\/(all|alle|tous)\/index\.html$/.test(file));
      expect(page, `${locale} archive page`).toBeTruthy();
      return read(distDir, page!);
    };
    expect(archiveHtml('it')).toContain('/beta-it/');
    expect(archiveHtml('en')).toContain('/beta-en/');
    expect(archiveHtml('fr')).toContain('/beta-fr/');
    const de = archiveHtml('de');
    expect(de).toContain('/alpha-de/');
    for (const forbidden of ['beta-partial', 'beta-it', 'beta-en', 'beta-fr', 'beta-de']) {
      expect(de, `German archive links ${forbidden}`).not.toContain(forbidden);
    }
  }, 120_000);

  it('counts the archive pages of a language without the unpublished articles', () => {
    const many: FixtureArticle[] = Array.from({ length: 3 }, (_, i) => ({
      id: `bulk-${i}`, date: `2026-10-0${i + 1}`,
      slugs: i === 0 ? { it: 'bulk-0-it', en: 'bulk-0-en' } : { it: `bulk-${i}-it`, en: `bulk-${i}-en`, de: `bulk-${i}-de` },
      bodies: LOCALES, meta: LOCALES,
    }));
    const rootDir = makeRoot(many);
    const union = readArticleArchiveUnionSlugs(fs, path, rootDir, 'frontaliere');
    expect([...union].sort()).toEqual(['bulk-0', 'bulk-1', 'bulk-2']);
    expect([...readArticleArchiveUnionSlugs(fs, path, rootDir, 'frontaliere', 'de')].sort()).toEqual(['bulk-1', 'bulk-2']);
    expect([...readArticleArchiveUnionSlugs(fs, path, rootDir, 'frontaliere', 'en')].sort()).toEqual(['bulk-0', 'bulk-1', 'bulk-2']);
    expect(countArticleArchivePages(fs, path, rootDir, 'frontaliere', 'de')).toBe(1);
  });

  it('reads a partial slug row as a partial row and keeps it out of the topic hubs of the missing language', () => {
    const rootDir = makeRoot([ALPHA, BETA]);
    const slugs = readBlogUrlSlugs(fs, path, rootDir);
    expect(slugs[BETA.id]).toEqual({ it: 'beta-it', en: 'beta-en', fr: 'beta-fr' });
    const titles = new Map([[ALPHA.id, 'Alpha'], [BETA.id, 'Beta']]);
    const rowsFor = (locale: Locale) => buildLocaleRows({
      locale, itTitles: titles, itExcerpts: new Map(), localeTitles: titles, localeExcerpts: new Map(),
      urlSlugs: slugs, bodyIds: readArticleSectionBodyIds(fs, path, rootDir, 'frontaliere'), dates: new Map(),
    });
    expect([...rowsFor('de').keys()]).toEqual([ALPHA.id]);
    expect([...rowsFor('en').keys()]).toEqual([ALPHA.id, BETA.id]);
    expect(rowsFor('fr').get(BETA.id)?.urlSlug).toBe('beta-fr');
  });

  it('leaves the partial article out of the RSS feed of the missing language, and out of nothing else', () => {
    const rootDir = makeRoot([ALPHA, BETA]);
    const section = RSS_SECTIONS[0];
    fs.mkdirSync(path.join(rootDir, 'seo'), { recursive: true });
    // The feed reads its own layout: reuse the fixture's SEO file there.
    fs.copyFileSync(path.join(rootDir, 'services/seo/seo-blog.ts'), path.join(rootDir, 'seo', section.seoFiles[0]));
    const rewritten = fs.readFileSync(path.join(rootDir, 'seo', section.seoFiles[0]), 'utf8')
      .replace(/structuredData: \{/g, 'structuredData: { "articleSection": "Pratico", ');
    fs.writeFileSync(path.join(rootDir, 'seo', section.seoFiles[0]), rewritten);
    const { feeds } = buildSectionFeeds({
      fs, path, rootDir, section, repairSerpSnippet,
      indexExclusions: new Set<string>(),
      layout: { seoDir: 'seo', localesDir: 'services/locales' },
    });
    const byFile = new Map<string, string>(feeds as Array<[string, string]>);
    const items = (locale: Locale) => (byFile.get(section.feedFile(locale)) ?? '').match(/<item>/g)?.length ?? 0;
    expect(items('it')).toBe(2);
    expect(items('en')).toBe(2);
    expect(items('fr')).toBe(2);
    expect(items('de')).toBe(1);
    const german = byFile.get(section.feedFile('de'))!;
    expect(german).toContain('alpha-de');
    for (const forbidden of ['beta-it', 'beta-en', 'beta-fr', 'beta-de', 'beta-partial']) {
      expect(german).not.toContain(forbidden);
    }
    expect(byFile.get(section.feedFile('en'))).toContain('/en/cross-border-articles/beta-en/');
  });

  it('gives the hub grid the next article instead of a card without a page', () => {
    const articles = ['a', 'b', 'c', 'd'].map((id) => ({ id, category: 'pratico', date: '2026-10-01', image: `/img/${id}.webp` }));
    const render = (hasLocalePage?: (id: string) => boolean) => renderArticleHubCards({
      articles, locale: 'de', sectionSlug: HUB.de, localePrefix: 'de', limit: 2,
      resolveSlug: (id) => `${id}-de`, resolveMeta: () => null, hasLocalePage,
    });
    const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs(render())).toEqual([`/de/${HUB.de}/a-de/`, `/de/${HUB.de}/b-de/`]);
    expect(hrefs(render((id) => id !== 'a'))).toEqual([`/de/${HUB.de}/b-de/`, `/de/${HUB.de}/c-de/`]);
  });

  it('keeps an article without every language out of the ticker, whose payload has one slug per language', () => {
    const rootDir = makeRoot([ALPHA, BETA]);
    const ticker = computeTickerArticles(fs, path, rootDir, [
      { id: ALPHA.id, date: ALPHA.date }, { id: BETA.id, date: BETA.date },
    ] as never, { hubLocales: LOCALES });
    expect(ticker.map((item) => item.id)).toEqual([ALPHA.id]);
    expect(ticker[0].slug).toEqual({ it: 'alpha-it', en: 'alpha-en', de: 'alpha-de', fr: 'alpha-fr' });
  });
});
