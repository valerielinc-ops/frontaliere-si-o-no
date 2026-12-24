/**
 * Visible breadcrumb of an article: Home / section / title, the same trail as the
 * page's BreadcrumbList. The static page (`ogPagesPlugin`) and the React view
 * (`BlogArticles`) draw it from here, so taking over the page keeps the row.
 */
export type ArticleBreadcrumbLocale = 'it' | 'en' | 'de' | 'fr';

export const ARTICLE_BREADCRUMB_CLASS = 'ft-article-crumbs';

/**
 * One fixed-height line: a long title is cut with an ellipsis, so the row never
 * wraps and the two renders cannot differ in height.
 */
export const ARTICLE_BREADCRUMB_STYLE =
 '.ft-article-crumbs{display:flex;align-items:center;gap:6px;height:24px;margin:0 0 12px;overflow:hidden;white-space:nowrap;font-size:13px;line-height:24px;color:var(--color-subtle)}' +
 '.ft-article-crumbs a{flex:0 0 auto;font-weight:600;line-height:24px;text-decoration:none;color:var(--color-accent)}' +
 '.ft-article-crumbs [aria-current]{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis}';

export const ARTICLE_BREADCRUMB_ARIA_LABEL: Record<ArticleBreadcrumbLocale, string> = {
 it: 'Percorso di navigazione',
 en: 'Breadcrumb',
 de: 'Brotkrümelnavigation',
 fr: 'Fil d’Ariane',
};

/** Section name of the two historical sections; canton sections name themselves. */
export const ARTICLE_BREADCRUMB_SECTION_NAME: Record<ArticleBreadcrumbLocale, string> = {
 it: 'Articoli',
 en: 'Articles',
 de: 'Artikel',
 fr: 'Articles',
};

export function articleBreadcrumbHomePath(locale: ArticleBreadcrumbLocale): string {
 return locale === 'it' ? '/' : `/${locale}/`;
}
