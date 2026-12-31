// @vitest-environment node
/**
 * Static internal links must point at the final URL, never at a legacy path
 * that the redirect map sends elsewhere: a 301 or a «Pagina spostata» page in
 * between costs the reader a hop and the crawler a request.
 *
 * The map is the same one the apex Worker answers with, so a link added here to
 * a retired path, or a path retired while a link still points at it, fails.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FAQ_HUB_LOCALES } from '../data/faq-hub';
import { __renderFaqHubPageForTest } from '../build-plugins/faqHubPlugin';
import { BLOG_CONTEXTUAL_LINKS } from '../build-plugins/blogContextualLinksData';
import { corridorMunicipalities } from '../build-plugins/borderMunicipalityData';
import { renderPage as renderMunicipalityPage } from '../build-plugins/borderMunicipalityPagesPlugin';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';
import { canonicalizeBorderWaitLinks } from '../build-plugins/shared/borderWaitLegacyRedirects';
import { buildEdgeLegacyStubRedirects } from '../build-plugins/shared/edgeLegacyStubRedirects';
import SEO_PAGES from '../services/seo/seo-pages';

const ORIGIN = 'https://frontaliereticino.ch';
const REDIRECTS = new Map(Object.entries(buildEdgeLegacyStubRedirects(path.resolve(__dirname, '..'))));

/** `path -> target` for every internal href that is a source of the redirect map. */
function redirectedLinks(hrefs: Iterable<string>): string[] {
  const found = new Set<string>();
  for (const href of hrefs) {
    const url = new URL(href, ORIGIN);
    if (url.origin !== ORIGIN) continue;
    const from = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
    const to = REDIRECTS.get(from);
    if (to) found.add(`${from} -> ${to}`);
  }
  return [...found].sort();
}

const hrefsOf = (html: string): string[] => [...html.matchAll(/<a\b[^>]*?\shref="([^"]+)"/g)].map((m) => m[1]);

describe('static links point at the final URL', () => {
  it('recognises a link to a redirected path', () => {
    expect(redirectedLinks(['/contatti/', `${ORIGIN}/contatti?x=1`, '/', 'https://example.org/contatti/']))
      .toEqual(['/contatti/ -> /chi-siamo/']);
  });

  it.each([...FAQ_HUB_LOCALES])('FAQ hub (%s)', (locale) => {
    const hrefs = hrefsOf(__renderFaqHubPageForTest(locale, undefined, new Set(FAQ_HUB_LOCALES)).html);
    expect(hrefs.length).toBeGreaterThan(0);
    expect(redirectedLinks(hrefs)).toEqual([]);
  });

  it.each(Object.keys(BLOG_CONTEXTUAL_LINKS) as Array<keyof typeof BLOG_CONTEXTUAL_LINKS>)('contextual links in articles (%s)', (locale) => {
    expect(redirectedLinks(BLOG_CONTEXTUAL_LINKS[locale].map((rule) => rule.targetUrl))).toEqual([]);
  });

  it('border municipality pages', () => {
    const hrefs = corridorMunicipalities().flatMap((municipality) => hrefsOf(renderMunicipalityPage({
      municipality,
      locale: 'it',
      dateStamp: '2026-12-31',
      distDir: '/nonexistent',
      waitSnapshot: {} as never,
    }).html));
    expect(hrefs).toContain('/traffico-dogane/campione-d-italia-bissone/oggi/');
    expect(redirectedLinks(hrefs)).toEqual([]);
  });

  it('section editorials, as the static pages render them', () => {
    const hrefs = Object.values(SECTION_EDITORIAL)
      .flatMap((byLocale) => Object.values(byLocale).flat())
      .flatMap((block) => hrefsOf(canonicalizeBorderWaitLinks(block)));
    expect(hrefs).toContain('/fr/temps-attente-douane/gaggiolo/aujourd-hui/');
    expect(redirectedLinks(hrefs)).toEqual([]);
  });

  it('the Ticino job board lists its towns at their canonical URL', () => {
    const page = Object.values(SEO_PAGES as Record<string, { canonicalPath?: string; structuredData?: unknown }>)
      .find((entry) => entry.canonicalPath === '/cerca-lavoro-ticino/');
    const graph = (Array.isArray(page?.structuredData) ? page.structuredData : [page?.structuredData]) as Array<{
      mainEntity?: { itemListElement?: Array<{ url: string }> };
    }>;
    expect(graph.flatMap((node) => node?.mainEntity?.itemListElement ?? []).map((item) => item.url)).toEqual(
      ['lugano', 'mendrisio', 'bellinzona', 'locarno', 'chiasso'].map((town) => `${ORIGIN}/cerca-lavoro-ticino/${town}/`),
    );
  });
});
