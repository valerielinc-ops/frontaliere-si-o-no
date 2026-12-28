import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOME_LATEST_ARTICLES_ID,
  HOME_LATEST_ARTICLES_LIMIT,
  applyHomeLatestArticlesBlock,
  renderHomeLatestArticlesBlock,
  selectHomeLatestArticles,
} from '../build-plugins/shared/homeLatestArticles';
import { patchHomeFile } from '../build-plugins/homeNewJobsPlugin';
import type { LinkArticle, LinkLocale } from '../build-plugins/shared/relevantArticleLinks';

const LOCALES: readonly LinkLocale[] = ['it', 'en', 'de', 'fr'];
const SECTION_SLUG: Record<LinkLocale, string> = {
  it: 'articoli-frontaliere',
  en: 'cross-border-articles',
  de: 'grenzgaenger-artikel',
  fr: 'articles-frontalier',
};
const HEADING: Record<LinkLocale, string> = {
  it: 'Ultime dal confine',
  en: 'Latest from the border',
  de: 'Aktuelles für Grenzgänger',
  fr: 'Actualités frontalières',
};
const article = (id: string, locale: LinkLocale, extra: Partial<LinkArticle> = {}): LinkArticle => ({
  id,
  section: 'frontaliere',
  canton: null,
  title: 'Articolo ' + id + ' ' + locale,
  date: '2026-12-28T09:00:00.000Z',
  href: (locale === 'it' ? '' : '/' + locale) + '/' + SECTION_SLUG[locale] + '/' + id + '/',
  ...extra,
});

describe('selectHomeLatestArticles', () => {
  it('keeps only published cross-border links with a localized title and canonical path', () => {
    const rows = [
      article('svizzera', 'it', { section: 'svizzera' }),
      article('senza-titolo', 'it', { title: '  ' }),
      article('url-esterna', 'it', { href: 'https://frontaliereticino.ch/articoli-frontaliere/url-esterna/' }),
      article('senza-slash', 'it', { href: '/articoli-frontaliere/senza-slash' }),
      article('primo', 'it', { title: '  Primo   articolo  ' }),
      article('secondo', 'it'),
    ];
    expect(selectHomeLatestArticles(rows)).toEqual([
      { title: 'Primo articolo', href: '/articoli-frontaliere/primo/' },
      { title: 'Articolo secondo it', href: '/articoli-frontaliere/secondo/' },
    ]);
  });

  it('caps the panel at ten', () => {
    const rows = Array.from({ length: 12 }, (_, i) => article('a' + i, 'it'));
    const picked = selectHomeLatestArticles(rows);
    expect(HOME_LATEST_ARTICLES_LIMIT).toBe(10);
    expect(picked).toHaveLength(10);
    expect(picked.map((row) => row.href)).toEqual(
      Array.from({ length: 10 }, (_, i) => '/articoli-frontaliere/a' + i + '/'),
    );
  });

  it('keeps only one entry per canonical URL', () => {
    const rows = [
      article('a', 'it'),
      article('duplicate', 'it', { href: '/articoli-frontaliere/a/' }),
      article('b', 'it'),
    ];
    expect(selectHomeLatestArticles(rows).map((row) => row.href)).toEqual([
      '/articoli-frontaliere/a/',
      '/articoli-frontaliere/b/',
    ]);
  });
});
describe('renderHomeLatestArticlesBlock and applyHomeLatestArticlesBlock', () => {
  const rows = [article('primo', 'it')];
  const homepage = '<html><body><main id="root"></main>'
    + '<section id="homepage-discovery"><nav id="hp-lang-switch"></nav>'
    + '<aside id="hp-new-jobs">Jobs</aside><aside id="hp-directory-hubs">Hub</aside>'
    + '</section></body></html>';

  it.each(LOCALES)('%s uses translated copy, article links and no image', (locale) => {
    const href = article('primo', locale).href;
    const html = renderHomeLatestArticlesBlock({
      locale,
      articles: [{ title: 'Titolo <sicuro> & utile', href }],
    });
    expect(html).toContain('id="' + HOME_LATEST_ARTICLES_ID + '"');
    expect(html).toContain('<h2 class="hp-discovery-heading" id="hpLatestArticlesTitle">' + HEADING[locale] + '</h2>');
    expect(html).toContain('hp-discovery-pill');
    expect(html).toContain('href="' + href + '"');
    expect(html).toContain('Titolo &lt;sicuro&gt; &amp; utile');
    expect(html).not.toContain('<img');
    expect(html).not.toContain(' style=');
  });

  it('inserts immediately after the new jobs block and remains idempotent', () => {
    const block = renderHomeLatestArticlesBlock({ locale: 'it', articles: rows });
    const once = applyHomeLatestArticlesBlock(homepage, block);
    expect(once.outcome).toBe('inserted');
    expect(once.html.indexOf('id="hp-new-jobs"')).toBeLessThan(once.html.indexOf(HOME_LATEST_ARTICLES_ID));
    expect(once.html.indexOf(HOME_LATEST_ARTICLES_ID)).toBeLessThan(once.html.indexOf('hp-directory-hubs'));
    expect(applyHomeLatestArticlesBlock(once.html, block)).toEqual({ html: once.html, outcome: 'unchanged' });
  });

  it('replaces an older panel, removes an empty one, and reports a missing anchor', () => {
    const block = renderHomeLatestArticlesBlock({ locale: 'it', articles: rows });
    const once = applyHomeLatestArticlesBlock(homepage, block).html;
    const newer = block.replace('/primo/', '/secondo/');
    const replaced = applyHomeLatestArticlesBlock(once, newer);
    expect(replaced.outcome).toBe('replaced');
    expect(replaced.html).toContain('/secondo/');
    expect(replaced.html).not.toContain('/primo/');
    expect(applyHomeLatestArticlesBlock(replaced.html, '').outcome).toBe('cleared');
    expect(applyHomeLatestArticlesBlock('<html></html>', block).outcome).toBe('no-anchor');
  });
});

describe('patchHomeFile', () => {
  const scratch: string[] = [];
  afterEach(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes both home blocks in one ordered patch', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'home-latest-articles-'));
    scratch.push(root);
    const indexPath = path.join(root, 'index.html');
    fs.writeFileSync(indexPath, '<html><section id="homepage-discovery"><nav id="hp-lang-switch"></nav>'
      + '<aside id="hp-directory-hubs"></aside></section></html>');
    const jobs = '<aside id="hp-new-jobs">Jobs</aside>';
    const latest = renderHomeLatestArticlesBlock({ locale: 'it', articles: [article('nuovo', 'it')] });
    expect(patchHomeFile(indexPath, jobs, latest)).toBe('inserted');
    const html = fs.readFileSync(indexPath, 'utf8');
    expect(html.indexOf('hp-new-jobs')).toBeLessThan(html.indexOf(HOME_LATEST_ARTICLES_ID));
    expect(html.indexOf(HOME_LATEST_ARTICLES_ID)).toBeLessThan(html.indexOf('hp-directory-hubs'));
  });
});
