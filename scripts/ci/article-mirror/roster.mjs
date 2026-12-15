import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { isInvokedDirectly } from '../../lib/is-invoked-directly.mjs';

const site = (path) => import(pathToFileURL(resolve(path)).href);

export async function articleMirrorRoles() {
  const { ARTICLE_SECTION_CORE_ALL } = await site('build-plugins/shared/articleSectionCore.mjs');
  const { LINK_LOCALES } = await site('build-plugins/shared/relevantArticleLinks.ts');
  const roles = {
    'manifest.json': { kind: 'manifest' },
    'slugs.json': { kind: 'slugs', cantons: Object.values(ARTICLE_SECTION_CORE_ALL).filter((s) => s.canton).map((s) => s.section) },
  };
  for (const { section, indexSlug } of Object.values(ARTICLE_SECTION_CORE_ALL)) {
    const sitemap = section === 'frontaliere' ? 'sitemap-blog.xml'
      : section === 'svizzera' ? 'sitemap-blog-ch.xml' : `sitemap-articles-${section}.xml`;
    const prefixes = Object.fromEntries(LINK_LOCALES.map((locale) => [locale, `${locale === 'it' ? '' : '/' + locale}/${indexSlug[locale]}/`]));
    roles[sitemap] = {
      kind: 'sitemap',
      prefixes: Object.values(prefixes),
    };
    for (const locale of LINK_LOCALES) {
      roles[`data/blog-index-${section}-${locale}.json`] = { kind: 'index', section, locale, sitemap, prefix: prefixes[locale] };
    }
  }
  return roles;
}

if (isInvokedDirectly(import.meta.url)) {
  console.log(JSON.stringify(await articleMirrorRoles()));
}
