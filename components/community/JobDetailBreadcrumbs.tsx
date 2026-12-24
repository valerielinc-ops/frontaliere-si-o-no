import { Fragment, type MouseEvent, type ReactNode } from 'react';
import { jobBreadcrumbTrail } from '@/build-plugins/shared/jobBreadcrumbCity';
import type { JobBoardLocale } from '@/build-plugins/jobBoardSeoPure';

interface JobDetailBreadcrumbsProps {
 locale: JobBoardLocale;
 job: { canton?: string; location?: string };
 title: string;
 /** In-app navigation for the canton section level (the way back to the list). */
 onSectionClick: () => void;
 /** Fills the rest of the row; defaults to the space the static page keeps there. */
 children?: ReactNode;
}

/**
 * Top row of the job detail: the same trail, markup and row geometry as the
 * static page (`jobsSeoPagesPlugin`), so taking over the page moves nothing.
 */
export function JobDetailBreadcrumbs({ locale, job, title, onSectionClick, children }: JobDetailBreadcrumbsProps) {
 const openSection = (e: MouseEvent<HTMLAnchorElement>) => {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  onSectionClick();
 };

 return (
  <div className="job-detail-top-row">
   <nav className="bn s-bcr min-w-0 break-words text-[13px] text-subtle" aria-label="breadcrumb">
    {jobBreadcrumbTrail(locale, job).map((crumb, level) => (
     <Fragment key={crumb.path}>
      <a href={crumb.path} onClick={level === 1 ? openSection : undefined} className="s-bcl inline-block min-h-6 leading-6 font-semibold text-accent">{crumb.name}</a>
      <span> / </span>
     </Fragment>
    ))}
    <span aria-current="page">{title}</span>
   </nav>
   {children || <div className="job-detail-top-banner-reserve" aria-hidden="true" />}
  </div>
 );
}
