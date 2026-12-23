/**
 * «Lavoro» in the main menu (SEO plan 1.1): jobs carry most of the search
 * clicks, so they are a first-level entry — in the hydrated header, in the
 * static HTML and in the mobile bar. The first level stays at six entries:
 * Statistics, the least visited section, moved to the footer.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { injectHomepageSeoContent, injectLocaleMainNav, NAV_LABELS } from '../build-plugins/staticPagesPlugin';
import { buildPath } from '../services/router';

const SHELL = '<html lang="it"><body><div id="root"><main id="main-content"></main></div></body></html>';
const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');

function shellNavHrefs(open: string, close: RegExp): string[] {
  const start = indexHtml.indexOf(open);
  expect(start).toBeGreaterThan(-1);
  const rest = indexHtml.slice(start);
  const nav = rest.slice(0, rest.search(close));
  return [...nav.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1]);
}

describe('static main menu', () => {
  const desktop = () => shellNavHrefs('<div class="sh-nav-links"', /<\/div>/);
  const mobile = () => shellNavHrefs('<nav class="sh-mobile-nav"', /<\/nav>/);

  it.each([['desktop', desktop], ['mobile', mobile]] as const)(
    'the %s shell lists six sections with jobs first and no statistics',
    (_name, hrefs) => {
      expect(hrefs()).toHaveLength(6);
      expect(hrefs()[0]).toBe(buildPath({ activeTab: 'job-board' }, 'it'));
      expect(hrefs()).not.toContain('/statistiche/');
    },
  );

  it.each(['it', 'en', 'de', 'fr'] as const)('the %s static nav links the job hub of its language', (locale) => {
    const href = buildPath({ activeTab: 'job-board' }, locale);
    // First entry and same label as the app menu.
    const label = { it: 'Lavoro', en: 'Jobs', de: 'Jobs', fr: 'Emploi' }[locale];
    expect(NAV_LABELS[locale][0]).toEqual({ href, label });
    expect(injectLocaleMainNav(SHELL, locale)).toContain(`href="${href}"`);
  });

  it('keeps a static link to the statistics section on the Italian home', () => {
    expect(injectHomepageSeoContent(SHELL, 'it')).toContain('href="/statistiche/">Statistiche</a>');
  });
});
