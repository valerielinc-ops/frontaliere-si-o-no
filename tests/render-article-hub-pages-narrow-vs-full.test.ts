// Byte-equivalence gate for the fast-publish hub renderer (issue #4881 Fase 1).
//
// The risk this pins down: `renderArticleHubPages` is a SECOND entry point
// into the article-hub rendering logic — it resolves its own fs/path/SPA-
// bundle info and writes through its own `WriteCollector` instead of the
// `qw`/`entryJs`/`entryCss` a full `vite build` hands `emitSeoHubs`. Both
// ultimately delegate to the same synchronous `renderArticleHubPagesCore`,
// but the wrapper's own plumbing (SPA-bundle resolution, path joining,
// locale defaulting) could still silently diverge from what the full build
// emits. If it did, every fast-published article's `/tutti/` archive +
// pagination would differ from what the next full `deploy.yml` build later
// overwrites it with — churn that would only ever surface in production.
//
// Uses BOTH article sections (frontaliere and svizzera) since #4881
// consolidated their formerly-separate emitters into one shared core — a
// regression could plausibly hit just one section.
//
// Same rationale as tests/render-article-pages-single-vs-full.test.ts: this
// compares two renders from the SAME working tree at the SAME commit, so any
// difference is a real defect, not corpus drift or edge-injected content.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { emitSeoHubs, renderArticleHubPages } from '../build-plugins/seoHubsPlugin';
import { resolveSpaBundle } from '../build-plugins/spaBundleResolver';
import type { ArticleSection } from '../services/articleSections';

const rootDir = process.cwd();

function readIfPresent(base: string, rel: string): string | null {
  const abs = path.join(base, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null;
}

// The full-build side writes eagerly and synchronously (no batching/skip
// logic) so every page lands on disk unconditionally — the narrow side still
// goes through the real `WriteCollector`, so any divergence there also gets
// exercised, not bypassed.
function writeSync(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}

it('emits matching canonical routes, editorial typography and ItemList data in both archives', async () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'seohubs-routes-'));
  const origin = 'https://frontaliereticino.ch';
  const sections = [
    { section: 'frontaliere', router: 'routerBlogData', slugConst: 'BLOG_SLUGS', body: 'blog-body', meta: 'blog-meta',
      overrides: 'packages/articles/engine/shared/frontaliere-article-canonical-overrides.json' },
    { section: 'svizzera', router: 'routerSwissData', slugConst: 'SWISS_SLUGS', body: 'blog-body-ch', meta: 'blog-meta-ch',
      overrides: 'data/swiss-article-canonical-overrides.json' },
  ] as const;
  const write = (file: string, content: string) => writeSync(path.join(fixtureRoot, file), content);
  const translation = (entries: Record<string, string>) =>
    `const entries: Record<string, string> = ${JSON.stringify(entries)}; export default entries;`;

  try {
    write('services/jobDataNormalization.ts', 'const CRAWLED_COMPANY_LOGOS = {};');
    const redirects: Record<string, string> = {};
    for (const { section, router, slugConst, body, meta, overrides } of sections) {
      const base = `/articoli-${section}`;
      const slugs = {
        redirected: { it: 'previous-leaf', en: 'latest-cross-border', de: 'aktuell-grenzgaenger', fr: 'dernier-frontalier' },
        consolidated: { it: 'shadowed-leaf', en: 'older-cross-border', de: 'aelter-grenzgaenger', fr: 'plus-ancien-frontalier' },
      };
      write(`services/${router}.ts`, `export const ${slugConst} = ${JSON.stringify(slugs)};`);
      const titles = {
        it: { redirected: 'Articolo **aggiornato** a 91\u202fkm', consolidated: 'Articolo consolidato' },
        en: { redirected: 'Latest cross-border article', consolidated: 'Older cross-border article' },
        de: { redirected: 'Neuester Grenzgängerartikel', consolidated: 'Älterer Grenzgängerartikel' },
        fr: { redirected: 'Dernier article frontalier', consolidated: 'Article frontalier précédent' },
      };
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const localeEntries: Record<string, string> = {
          'blog.article.redirected.title': titles[locale].redirected,
          'blog.article.consolidated.title': titles[locale].consolidated,
        };
        if (locale === 'it') {
          localeEntries['blog.article.redirected.excerpt'] = 'Il tragitto è di 91\u202fkm e costa 10\u00a0franchi.';
          localeEntries['blog.article.consolidated.excerpt'] = 'Il permesso vale <<non ancora specificato>>.';
        }
        write(`services/locales/${meta}-${locale}.ts`, translation(localeEntries));
        for (const id of Object.keys(slugs)) {
          write(`services/locales/${body}/${locale}/${id}.ts`, translation({ [`blog.article.${id}.body1`]: 'Testo di prova.' }));
        }
      }
      redirects[`${base}/previous-leaf/`] = `${base}/current-leaf/`;
      write(overrides, JSON.stringify({ overrides: { 'shadowed-leaf': `${origin}${base}/canonical-leaf/` } }));
    }
    write('data/article-redirects.json', JSON.stringify(redirects));
    write('data/blog-articles-data.ts', `export const BLOG_ARTICLES = ${JSON.stringify([
      { id: 'redirected', date: '2026-12-02T00:00:00.000Z' },
      { id: 'consolidated', date: '2026-12-01T00:00:00.000Z' },
    ])};`);

    const fullDir = path.join(fixtureRoot, 'full');
    emitSeoHubs({ rootDir: fixtureRoot, distDir: fullDir, fs, np: path, ...resolveSpaBundle(fullDir), qw: writeSync });
    for (const { section } of sections) {
      const narrowDir = path.join(fixtureRoot, `narrow-${section}`);
      const narrow = await renderArticleHubPages({ rootDir: fixtureRoot, distDir: narrowDir, section });
      const archivePath = `articoli-${section}/tutti/index.html`;
      expect(narrow.pathsByLocale.it).toContain(archivePath);
      const fullHtml = fs.readFileSync(path.join(fullDir, archivePath), 'utf8');
      const narrowHtml = fs.readFileSync(path.join(narrowDir, archivePath), 'utf8');
      for (const leaf of ['current-leaf', 'canonical-leaf']) {
        const href = `/articoli-${section}/${leaf}/`;
        for (const html of [fullHtml, narrowHtml]) {
          expect(html).toContain(`href="${href}"`);
          expect(html).toContain(`"url":"${origin}${href}"`);
        }
      }
      for (const html of [fullHtml, narrowHtml]) {
        expect(html).toContain('Articolo aggiornato a 91\u202fkm</span>');
        expect(html).toContain('Il tragitto è di 91\u202fkm e costa 10\u00a0franchi.');
        expect(html).toContain('"name":"Articolo aggiornato a 91\u202fkm"');
        expect(html).toContain('Articolo consolidato</a>');
        expect(html).not.toContain('non ancora specificato');
      }
      const englishArchivePath = narrow.pathsByLocale.en[0];
      const fullEnglishHtml = fs.readFileSync(path.join(fullDir, englishArchivePath), 'utf8');
      const narrowEnglishHtml = fs.readFileSync(path.join(narrowDir, englishArchivePath), 'utf8');
      for (const html of [fullEnglishHtml, narrowEnglishHtml]) {
        if (section === 'svizzera') {
          expect(html).toContain('id="hp-latest-articles"');
          expect(html).toContain('Latest from the border');
          expect(html).toContain('href="/en/cross-border-articles/latest-cross-border/"');
          expect(html).toContain('Latest cross-border article');
        } else {
          expect(html).not.toContain('id="hp-latest-articles"');
        }
      }
      expect(narrowHtml === fullHtml, `byte mismatch in ${archivePath}`).toBe(true);
      expect(narrowEnglishHtml === fullEnglishHtml, `byte mismatch in ${englishArchivePath}`).toBe(true);
    }
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

describe('renderArticleHubPages — narrow fast-publish render equals full emitSeoHubs render', () => {
  let fullDir: string;

  beforeAll(() => {
    fullDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seohubs-full-'));
    const { entryJs, entryCss, hasSpaBundle } = resolveSpaBundle(fullDir);

    // Full build path: the real emitSeoHubs, exercising every hub kind
    // (jobs/sectors/companies + both article sections) exactly like a
    // production `vite build` closeBundle() hook would.
    emitSeoHubs({
      rootDir,
      distDir: fullDir,
      fs,
      np: path,
      entryJs,
      entryCss,
      hasSpaBundle,
      qw: writeSync,
    });
    // seoHubsPlugin-hub-locale-reciprocity.test.ts measured full-suite runs at
    // ~360s wall on a loaded CI shard; mirror its raised hook budget so real
    // work under load isn't misread as a failure.
  }, 600_000);

  afterAll(() => {
    fs.rmSync(fullDir, { recursive: true, force: true });
  });

  it('does not present the rebuild clock as a content update in hub headers or statistic tiles', () => {
    const htmlFiles = fs.readdirSync(fullDir, { recursive: true }).filter((file) => String(file).endsWith('.html'));
    expect(htmlFiles.length).toBeGreaterThan(0);
    let inspectedFragments = 0;
    for (const file of htmlFiles) {
      const html = fs.readFileSync(path.join(fullDir, String(file)), 'utf-8');
      const updateLabel = /Aggiornato|Updated|Aktualisiert|Mis à jour/;
      const summaries = html.match(/<p\b[^>]*class=(?:"s-Sn0UIv"|s-Sn0UIv)[^>]*>[\s\S]*?<\/p>/g) || [];
      const tileLabels = html.match(/<div\b[^>]*class=(?:"s-tlbl"|s-tlbl)[^>]*>[\s\S]*?<\/div>/g) || [];
      inspectedFragments += summaries.length + tileLabels.length;
      for (const fragment of [...summaries, ...tileLabels]) {
        expect(fragment, String(file)).not.toMatch(updateLabel);
      }
    }
    expect(inspectedFragments).toBeGreaterThan(0);
  });

  it.each(['frontaliere', 'svizzera'] as const)(
    'emits byte-identical %s hub HTML to the full-build emitter',
    async (section: ArticleSection) => {
      const narrowDir = fs.mkdtempSync(path.join(os.tmpdir(), `seohubs-narrow-${section}-`));
      try {
        const narrow = await renderArticleHubPages({ rootDir, distDir: narrowDir, section });
        const allPaths = Object.values(narrow.pathsByLocale).flat();

        // Sanity: a real render, not a silent no-op. Each section emits at
        // least a page-1 per locale (4), even against an empty registry (the
        // core's documented empty-state behaviour — it EMITS-EMPTY, never
        // skips).
        expect(allPaths.length).toBeGreaterThanOrEqual(4);
        expect(narrow.written).toBe(allPaths.length);
        // Every emitted path is grouped under the locale its own directory
        // prefix implies (it: no prefix, en/de/fr: `<loc>/...`) — proves
        // onPageEmitted's locale argument tracks the loop it fires inside.
        for (const [locale, rels] of Object.entries(narrow.pathsByLocale)) {
          for (const rel of rels) {
            const expectedPrefix = locale === 'it' ? '' : `${locale}/`;
            if (expectedPrefix) expect(rel.startsWith(expectedPrefix), rel).toBe(true);
          }
        }

        for (const rel of allPaths) {
          const fromFull = readIfPresent(fullDir, rel);
          const fromNarrow = readIfPresent(narrowDir, rel);
          expect(fromFull, `full-build render missing ${rel}`).not.toBeNull();
          expect(fromNarrow, `narrow render missing ${rel}`).not.toBeNull();
          expect(fromNarrow === fromFull, `byte mismatch in ${rel}`).toBe(true);
        }
      } finally {
        fs.rmSync(narrowDir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
