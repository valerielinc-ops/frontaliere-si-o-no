/**
 * The Ticino hub links only the first page of the search index. The other pages,
 * and the saved searches they list, are reached from the Italian home through the
 * search landing of each language: home (0), landing (1), index page (2), saved
 * search (3). `audit:max-bfs-depth` allows four, but it needs a whole `dist/` and
 * runs after the merge: both links of the chain are held here.
 *
 * Imports staticPagesPlugin, so it needs a full checkout, like
 * `localeRootMainNav.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORPHAN_LANDING_SECTION } from '../../build-plugins/orphanQueryData';
import { injectPageIndexIntoOrphanHub } from '../../build-plugins/relatedSearchClustersPlugin';
import { hubPath } from '../../build-plugins/shared/hubDemandLinks';
import { injectHomepageSeoContent } from '../../build-plugins/staticPagesPlugin';

const INDEX_SEGMENT = { it: 'ricerca', en: 'search', de: 'suche', fr: 'recherche' } as const;
const INDEX_PAGES = 530;
const hrefs = (html: string) => new Set([...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]));

let dist: string;
const file = (urlPath: string) => path.join(dist, urlPath, 'index.html');
beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'search-index-reach-'));
});
afterEach(() => fs.rmSync(dist, { recursive: true, force: true }));

describe('search index reach', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('links every %s index page two clicks from the home', (locale) => {
    const landing = `${locale === 'it' ? '' : `/${locale}`}/${ORPHAN_LANDING_SECTION[locale]}/`;
    const index = `${hubPath(locale, 'TI')}${INDEX_SEGMENT[locale]}/`;
    const pages = [index, ...Array.from({ length: INDEX_PAGES - 1 }, (_, i) => `${index}page-${i + 2}/`)];
    for (const page of [landing, ...pages]) {
      fs.mkdirSync(path.dirname(file(page)), { recursive: true });
      fs.writeFileSync(file(page), '<main></main>');
    }

    expect(hrefs(injectHomepageSeoContent('<html><body><main></main></body></html>', 'it'))).toContain(landing);

    injectPageIndexIntoOrphanHub(dist, locale);
    expect([...hrefs(fs.readFileSync(file(landing), 'utf-8'))]).toEqual(pages);
  });

  it('lists the pages on the landing both in a fresh build and from the cache', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../build-plugins/relatedSearchClustersPlugin.ts'), 'utf-8');
    expect(source.match(/^\s+injectPageIndexIntoOrphanHub\(distDir, locale\);$/gm)).toHaveLength(2);
  });
});
