/**
 * Switching language: rewrite the address in place, or load the other page.
 *
 * `updatePathForLocale` translates the current address from the slug maps this
 * build ships. Two kinds of page are not covered by them:
 *  - an article published after the last deploy has no bundled slug, so the
 *    address kept the Italian slug under a German section and the body had to
 *    be fetched in place ("the article text could not be loaded");
 *  - a page whose body is static HTML (border crossing, company, …) stayed in
 *    the old language, because rewriting the address does not change it.
 * For those the published page of the other language is loaded instead.
 */
import { type Locale, getLocale, setLocale } from './i18n';
import {
  type AppRoute,
  buildPath,
  ensureJobSlugMapForPath,
  learnRuntimeBlogSlugs,
  learnRuntimeCantonSlugs,
  learnRuntimeSwissSlugs,
  parsePath,
  preloadBlogData,
  preloadSwissData,
  resolveBlogSlug,
  resolveCantonSlug,
  resolveSwissSlug,
  updatePathForLocale,
} from './router';
import type { ArticleSection } from './articleSections';

const withSlash = (path: string): string => (path.endsWith('/') ? path : `${path}/`);

function alternatePathInHead(lang: Locale): string | null {
  const href = document.head
    .querySelector(`link[rel="alternate"][hreflang="${lang}"]`)
    ?.getAttribute('href');
  if (!href) return null;
  try {
    return new URL(href, window.location.origin).pathname;
  } catch {
    return null;
  }
}

/**
 * The hreflang alternate of the page on screen, only when the head tags prove
 * they describe this page: the alternate of the current language is its path.
 */
function documentAlternatePath(lang: Locale): string | null {
  const own = alternatePathInHead(getLocale());
  if (!own || withSlash(own) !== withSlash(window.location.pathname)) return null;
  return alternatePathInHead(lang);
}

interface ArticleOnScreen {
  section: ArticleSection;
  id?: string;
  slug?: string;
}

function articleOnScreen(route: AppRoute): ArticleOnScreen | null {
  if (route.activeTab !== 'blog') return null;
  const section = route.blogSection ?? 'frontaliere';
  const article: ArticleOnScreen = section === 'svizzera'
    ? { section, id: route.swissArticle, slug: route.swissSlug }
    : section === 'frontaliere'
      ? { section, id: route.blogArticle, slug: route.blogSlug }
      : { section, id: route.cantonArticle, slug: route.cantonSlug };
  return article.id || article.slug ? article : null;
}

/** Address of the article in `lang`, from the published slug maps. */
async function publishedArticlePath(article: ArticleOnScreen, lang: Locale): Promise<string | null> {
  const { section, slug } = article;
  const from = getLocale();
  if (section === 'frontaliere') await preloadBlogData().catch(() => undefined);
  if (section === 'svizzera') await preloadSwissData().catch(() => undefined);

  const { publishedSlugsForIds, resolveArticleBySlug } = await import('./runtimeArticleResolution');
  const resolve = (value: string, locale: Locale): string | undefined => (section === 'frontaliere'
    ? resolveBlogSlug(value, locale)
    : section === 'svizzera' ? resolveSwissSlug(value, locale) : resolveCantonSlug(section, value, locale));
  const id = article.id
    ?? (slug ? resolve(slug, from) ?? (await resolveArticleBySlug(section, from, slug))?.id : undefined);
  if (!id) return null;

  const route = (section === 'svizzera'
    ? { activeTab: 'blog', blogSection: section, swissArticle: id }
    : section === 'frontaliere'
      ? { activeTab: 'blog', blogSection: section, blogArticle: id }
      : { activeTab: 'blog', blogSection: section, cantonArticle: id }) as AppRoute;
  // `buildPath` falls back to the raw id when it has no slug, which is a
  // missing page: keep its answer only when the maps resolve it back.
  const provenPath = (): string | null => {
    const path = buildPath(route, lang);
    const last = path.split('/').filter(Boolean).pop();
    return last && resolve(last, lang) === id ? path : null;
  };
  const bundled = provenPath();
  if (bundled) return bundled;
  for (const [articleId, slugs] of await publishedSlugsForIds(section, [id])) {
    if (section === 'frontaliere') learnRuntimeBlogSlugs(articleId, slugs);
    else if (section === 'svizzera') learnRuntimeSwissSlugs(articleId, slugs);
    else learnRuntimeCantonSlugs(section, articleId, slugs);
  }
  return provenPath();
}

/** The page to load for `lang`, or null when rewriting the address is enough. */
export async function localeSwitchPageUrl(lang: Locale): Promise<string | null> {
  if (lang === getLocale()) return null;
  const { pathname, search, hash } = window.location;
  const { route } = parsePath(pathname);
  const article = articleOnScreen(route);
  const staticMain = document.querySelector('main.seo-static-content');
  const staticPage = Boolean(route.staticOverlay || (staticMain && !staticMain.closest('#root')));

  let path = article || staticPage ? documentAlternatePath(lang) : null;
  // Until the app knows an article's id it rewrites the alternates itself by
  // repeating the slug of the address: that is no proof of a page.
  if (path && article?.slug && !article.id && withSlash(path).endsWith(`/${article.slug}/`)) path = null;
  if (!path && article) path = await publishedArticlePath(article, lang);
  if (!path || withSlash(path) === withSlash(pathname)) return null;
  return path + search + hash;
}

/** Everything a language menu does when a language is picked. */
export async function switchSiteLanguage(lang: Locale): Promise<void> {
  try {
    // Per-slug shard fetch (~16 KB br) covering the current URL's job slug,
    // if any — updatePathForLocale / getLocalizedJobSlug only ever translate
    // the CURRENT slug, so the full slug-map monolith is not needed here
    // (issue #3526).
    await ensureJobSlugMapForPath();
  } catch {
    // Non-blocking
  }
  const pageUrl = await localeSwitchPageUrl(lang).catch(() => null);
  if (pageUrl) {
    // No setLocale first: its listeners would rewrite the address before the
    // browser leaves. The page that loads stores the choice itself.
    window.location.assign(pageUrl);
    return;
  }
  setLocale(lang);
  updatePathForLocale(lang);
}
