import type { MouseEvent } from 'react';
import {
 ARTICLE_BREADCRUMB_ARIA_LABEL,
 ARTICLE_BREADCRUMB_CLASS,
 ARTICLE_BREADCRUMB_SECTION_NAME,
 ARTICLE_BREADCRUMB_STYLE,
 articleBreadcrumbHomePath,
} from '@/packages/articles/engine/shared/articleBreadcrumbs';
import { cantonSectionLabel } from '@/packages/articles/engine/shared/cantonSectionCopy.mjs';
import { buildPath, type AppRoute } from '@/services/router';
import type { ArticleSection } from '@/services/articleSections';
import { isCantonArticleSection } from '@/services/runtimeArticleSections';
import type { Locale } from '@/services/i18n';

interface ArticleBreadcrumbsProps {
 section: ArticleSection;
 locale: Locale;
 title: string;
 /** In-app navigation for the section level (the way back to the list). */
 onSectionClick: () => void;
}

/**
 * The article trail, with the markup and style of the static page
 * (`ogPagesPlugin`), so taking over the page keeps the row.
 */
export default function ArticleBreadcrumbs({ section, locale, title, onSectionClick }: ArticleBreadcrumbsProps) {
 const listRoute: AppRoute = section === 'frontaliere'
  ? { activeTab: 'blog' }
  : { activeTab: 'blog', blogSection: section };
 const openSection = (e: MouseEvent<HTMLAnchorElement>) => {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  onSectionClick();
 };

 return (
  <>
   <style>{ARTICLE_BREADCRUMB_STYLE}</style>
   <nav className={ARTICLE_BREADCRUMB_CLASS} aria-label={ARTICLE_BREADCRUMB_ARIA_LABEL[locale]}>
    <a href={articleBreadcrumbHomePath(locale)}>Home</a>
    <span aria-hidden="true">/</span>
    <a href={buildPath(listRoute, locale)} onClick={openSection}>
     {isCantonArticleSection(section) ? cantonSectionLabel(section, locale) : ARTICLE_BREADCRUMB_SECTION_NAME[locale]}
    </a>
    <span aria-hidden="true">/</span>
    <span aria-current="page">{title}</span>
   </nav>
  </>
 );
}
