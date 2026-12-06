/**
 * Partial publication, the consumers that used to judge a language by its slug
 * alone (decision 17, site half): one rule, `isArticleLocaleEmitted` (the
 * locale's slug AND, outside Italian, its body). A language without a page does
 * not exist: no page, no hreflang, no card, no link, no topic-hub row, and
 * nothing that stands in for it (the article id or the Italian text).
 *
 * Fixture (synthetic): `alpha-complete` has the four languages;
 * `epsilon-no-de` has `it`+`en`+`fr` and nothing German (no slug, body or
 * meta); `zeta-de-slug-only` has a German slug but no German body.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderArticlePages } from '../build-plugins/ogPagesPlugin';
import { renderArticleHubPages } from '../packages/articles/engine/articleHubPagesPlugin';
import { computeTickerArticles } from '../packages/articles/engine/newsTickerDataPlugin';
import { readArticleSectionBodyIds } from '../build-plugins/shared/articleArchiveUnion';
import { readBlogUrlSlugs } from '../build-plugins/shared/articleReaders';
import { buildLocaleRows } from '../build-plugins/topicClusterHubsPlugin';
import { renderAllSectionPages } from '../build-plugins/sectionPagesPlugin';
import { BLOG_SLUGS } from '../services/routerBlogData';
import { readLegacyFallbackBodyArticleIds } from '../packages/articles/engine/shared/articleReaderSource.mjs';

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
  bodies: readonly Locale[];
  meta: readonly Locale[];
}

const ALPHA: FixtureArticle = {
  id: 'alpha-complete',
  date: '2026-11-03',
  slugs: { it: 'alpha-it', en: 'alpha-en', de: 'alpha-de', fr: 'alpha-fr' },
  bodies: LOCALES,
  meta: LOCALES,
};
const EPSILON: FixtureArticle = {
  id: 'epsilon-no-de',
  date: '2026-11-02',
  slugs: { it: 'epsilon-it', en: 'epsilon-en', fr: 'epsilon-fr' },
  bodies: ['it', 'en', 'fr'],
  meta: ['it', 'en', 'fr'],
};
const ZETA: FixtureArticle = {
  id: 'zeta-de-slug-only',
  date: '2026-11-01',
  slugs: { it: 'zeta-it', en: 'zeta-en', de: 'zeta-de', fr: 'zeta-fr' },
  bodies: ['it', 'en', 'fr'],
  meta: LOCALES,
};

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

function record(values: Record<string, string>): string {
  const rows = Object.entries(values).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  return `const translations: Record<string, string> = {\n${rows.join('\n')}\n};\nexport default translations;\n`;
}

function makeRoot(articles: readonly FixtureArticle[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-consumers-'));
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
      if (!a.meta.includes(locale)) continue;
      meta[`blog.article.${a.id}.title`] = `Titolo ${a.id} ${locale}`;
      meta[`blog.article.${a.id}.excerpt`] = `Estratto ${a.id} ${locale}`;
    }
    write(`services/locales/blog-meta-${locale}.ts`, record(meta));
    for (const a of articles) {
      if (!a.bodies.includes(locale)) continue;
      write(`services/locales/blog-body/${locale}/${a.id}.ts`, record({
        [`blog.article.${a.id}.body1`]: `Body of ${a.id} written in ${locale}. `.repeat(3),
      }));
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
const alternates = (html: string): Record<string, string> => Object.fromEntries(
  (Array.from(new JSDOM(html).window.document.querySelectorAll('link[rel="alternate"][hreflang]')) as Element[])
    .map((el) => [el.getAttribute('hreflang') ?? '', el.getAttribute('href') ?? '']),
);

describe('an article with it+en+fr and no German: the whole site build', () => {
  it('writes no German file, no German hreflang, and links the German side nowhere', async () => {
    const rootDir = makeRoot([ALPHA, EPSILON]);
    const distDir = path.join(rootDir, 'dist');
    const pages = await renderArticlePages({ rootDir, distDir, section: 'frontaliere' });
    const hubs = await renderArticleHubPages({ rootDir, distDir, section: 'frontaliere' });
    expect(hubs.pathsByLocale.de.length).toBeGreaterThan(0);

    const files = walk(distDir).map((file) => path.relative(distDir, file));
    expect(files.filter((file) => file.startsWith('de/') && file.includes('epsilon'))).toEqual([]);

    // Not a single German file mentions the article (page, nav, related, hub, archive).
    for (const file of files.filter((f) => f.startsWith('de/') && f.endsWith('.html'))) {
      expect(read(distDir, file), `${file} mentions the article without a German page`).not.toContain('epsilon');
    }
    // Nor does any page of any language point at a German address of it.
    for (const file of files.filter((f) => f.endsWith('.html'))) {
      expect(read(distDir, file), `${file} links a German address of the article`).not.toContain(`/de/${HUB.de}/epsilon`);
    }

    const epsilon = pages.entries.find((entry) => entry.articleId === EPSILON.id)!;
    expect(Object.keys(epsilon.paths).sort()).toEqual(['en', 'fr', 'it']);
    const en = alternates(read(distDir, epsilon.paths.en!));
    const fr = alternates(read(distDir, epsilon.paths.fr!));
    const it = alternates(read(distDir, epsilon.paths.it!));
    for (const set of [en, fr, it]) {
      expect(Object.keys(set).sort()).toEqual(['en', 'fr', 'it', 'x-default']);
    }
    // Reciprocal: every present language declares the same three addresses.
    expect(en).toEqual(fr);
    expect(en).toEqual(it);
    expect(en.en).toContain(`/en/${HUB.en}/epsilon-en/`);
    expect(en.fr).toContain(`/fr/${HUB.fr}/epsilon-fr/`);
    expect(en.de).toBeUndefined();

    // The languages that exist list it; the complete article still has four pages.
    const archive = (locale: Locale) => read(distDir, hubs.pathsByLocale[locale].find((f) => /\/(tutti|all|alle|tous)\/index\.html$/.test(f))!);
    for (const locale of ['it', 'en', 'fr'] as const) {
      expect(archive(locale), `${locale} archive`).toContain(`/epsilon-${locale}/`);
    }
    expect(Object.keys(pages.entries.find((entry) => entry.articleId === ALPHA.id)!.paths).sort()).toEqual(['de', 'en', 'fr', 'it']);
  }, 120_000);

  it('ticker: leaves out an article that does not have the four languages', () => {
    const rootDir = makeRoot([ALPHA, EPSILON]);
    const ticker = computeTickerArticles(fs, path, rootDir, [
      { id: ALPHA.id, date: ALPHA.date }, { id: EPSILON.id, date: EPSILON.date },
    ] as never, { hubLocales: LOCALES });
    expect(ticker.map((item) => item.id)).toEqual([ALPHA.id]);
  });
});

describe('topic hubs: a locale row needs the slug AND the body', () => {
  it('leaves out the language without a slug and the one with a slug but no body, never listing the id', () => {
    const rootDir = makeRoot([ALPHA, EPSILON, ZETA]);
    const slugs = readBlogUrlSlugs(fs, path, rootDir);
    const bodyIds = readArticleSectionBodyIds(fs, path, rootDir, 'frontaliere');
    const titles = new Map([[ALPHA.id, 'Alpha'], [EPSILON.id, 'Epsilon'], [ZETA.id, 'Zeta']]);
    const rowsFor = (locale: Locale) => buildLocaleRows({
      locale, itTitles: titles, itExcerpts: new Map(), localeTitles: titles, localeExcerpts: new Map(),
      urlSlugs: slugs, bodyIds, dates: new Map(),
    });
    expect([...rowsFor('it').keys()]).toEqual([ALPHA.id, EPSILON.id, ZETA.id]);
    expect([...rowsFor('en').keys()]).toEqual([ALPHA.id, EPSILON.id, ZETA.id]);
    expect([...rowsFor('fr').keys()]).toEqual([ALPHA.id, EPSILON.id, ZETA.id]);
    // German: no slug for epsilon, a slug without a body for zeta.
    expect([...rowsFor('de').keys()]).toEqual([ALPHA.id]);
    for (const locale of LOCALES) {
      for (const row of rowsFor(locale).values()) {
        expect(row.urlSlug, `${locale} ${row.id}`).not.toBe(row.id);
      }
    }
  });
});

const ARCHIVE_SEGMENTS = new Set(['tutti', 'all', 'alle', 'tous']);

describe('section pages (Google News topics): the page rule, not the slug alone', () => {
  const sectionLinks = (pages: ReturnType<typeof renderAllSectionPages>, locale: Locale) => {
    const hrefs = new Set<string>();
    for (const page of pages.filter((p) => (locale === 'it' ? !/^\/(en|de|fr)\//.test(p.urlPath) : p.urlPath.startsWith(`/${locale}/`)))) {
      for (const m of page.html.matchAll(/href="(\/(?:(?:en|de|fr)\/)?(?:articoli-frontaliere|cross-border-articles|grenzgaenger-artikel|articles-frontalier)\/[^"/]+\/)"/g)) {
        if (!ARCHIVE_SEGMENTS.has(m[1].split('/').filter(Boolean).pop()!)) hrefs.add(m[1]);
      }
    }
    return hrefs;
  };

  it('lists an article in a language only when that language has its body', () => {
    const emptyRoot = makeRoot([]);
    const dist = path.join(emptyRoot, 'dist');
    // A tree without any body cannot judge: the slugs decide, as they always did.
    const baseline = renderAllSectionPages(dist, '2026-12-06', emptyRoot);
    const baselineDe = sectionLinks(baseline, 'de');
    expect(baselineDe.size).toBeGreaterThan(0);

    // A tree that holds the Italian, English and French bodies of every
    // article that the German pages list, and no German body: German lists nothing.
    const deSlugToId = new Map(Object.entries(BLOG_SLUGS).map(([id, row]) => [`/de/${HUB.de}/${(row as Record<string, string>).de}/`, id]));
    const root = makeRoot([]);
    for (const href of baselineDe) {
      const id = deSlugToId.get(href)!;
      expect(id, href).toBeTruthy();
      for (const locale of ['it', 'en', 'fr']) {
        const target = path.join(root, 'services/locales/blog-body', locale, `${id}.ts`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, record({ [`blog.article.${id}.body1`]: `Body ${locale}` }));
      }
    }
    const judged = renderAllSectionPages(path.join(root, 'dist'), '2026-12-06', root);
    // The closed legacy list (no body in any language, served by the fallback
    // renderer) follows the slug in every language: it is the only German link left.
    const legacy = readLegacyFallbackBodyArticleIds();
    for (const href of sectionLinks(judged, 'de')) {
      expect(legacy.has(deSlugToId.get(href)!), `${href} listed in German without a German body`).toBe(true);
    }
    expect(sectionLinks(judged, 'de').size).toBeLessThan(baselineDe.size);
    expect(sectionLinks(judged, 'en').size).toBeGreaterThan(0);
    expect(sectionLinks(judged, 'fr').size).toBeGreaterThan(0);
  }, 120_000);
});

describe('one rule for every consumer', () => {
  const SCAN_DIRS = ['build-plugins', 'packages/articles/engine', 'scripts', 'services', 'components', 'hooks', 'src'];
  const rootDir = path.resolve(__dirname, '..');
  // `fs.existsSync` follows symlinks: a link into a part the sparse checkout leaves out is skipped.
  const files = SCAN_DIRS.flatMap((dir) => walk(path.join(rootDir, dir)))
    .filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && fs.existsSync(file));

  it('no consumer re-implements the slug-only check: the predicate is private to the rule', () => {
    const offenders = files
      .filter((file) => !file.endsWith(`${path.sep}shared${path.sep}articleReaderSource.mjs`))
      .filter((file) => /\bisArticleLocalePublished\s*\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(rootDir, file));
    expect(offenders).toEqual([]);
  });
});
