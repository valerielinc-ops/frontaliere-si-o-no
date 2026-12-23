// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { articleJobsPath, articleSiteLinks, renderArticleSiteNav } from '../packages/articles/engine/shared/articleSiteNav';
import { CANTON_ARTICLE_SECTION_CORE } from '../packages/articles/engine/shared/cantonArticleSectionCore.generated.mjs';
import { NAV_LABELS } from '../build-plugins/staticPagesPlugin';
import { getJobBoardSlugForCanton } from '../services/jobBoardSlugs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const FRONTALIERE = { kind: 'frontaliere', indexSlug: { it: 'articoli-frontaliere', en: 'cross-border-articles', de: 'grenzgaenger-artikel', fr: 'articles-frontalier' } };

describe('site links at the foot of an article', () => {
  it.each(LOCALES)('%s: jobs first, then the entries of the site menu in the same language', (locale) => {
    const menu = new Map(NAV_LABELS[locale].map(({ href, label }) => [href, label]));
    const links = articleSiteLinks(FRONTALIERE, locale, `${locale === 'it' ? '' : `/${locale}`}/${FRONTALIERE.indexSlug[locale]}/`);
    expect(links).toHaveLength(8);
    expect(links[0].href).toBe(NAV_LABELS[locale][0].href);
    for (const { href, label } of links) expect([href, menu.get(href)]).toEqual([href, label]);
  });

  it('an article of a canton section links the job board of that canton, in every language', () => {
    const cantons = Object.values(CANTON_ARTICLE_SECTION_CORE) as Array<{ kind: string; canton: string; indexSlug: Record<string, string> }>;
    expect(cantons.length).toBeGreaterThanOrEqual(24);
    for (const section of cantons) {
      for (const locale of LOCALES) {
        const prefix = locale === 'it' ? '' : `/${locale}`;
        expect(articleJobsPath(section, locale)).toBe(`${prefix}/${getJobBoardSlugForCanton(section.canton, locale)}/`);
      }
    }
  });

  it('writes no Italian label or address in a page of another language', () => {
    const html = renderArticleSiteNav(FRONTALIERE, 'de', '/de/grenzgaenger-artikel/');
    expect(html).toContain('<a href="/de/jobs-im-tessin/">Jobs</a>');
    expect(html).toContain('Steuern &amp; Vorsorge');
    expect([...html.matchAll(/href="([^"]+)"/g)].every(([, href]) => href.startsWith('/de/'))).toBe(true);
    expect(html).not.toMatch(/Simulatore|Guida|Articoli/);
  });
});
