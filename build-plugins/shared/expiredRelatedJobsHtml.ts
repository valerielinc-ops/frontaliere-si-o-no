/**
 * Active-job links of an expired soft landing: the "more jobs at <company>"
 * section, or the canton's recent jobs when the employer has none.
 *
 * One renderer for two consumers. The page body prints this HTML and the reuse
 * input digests the very same string, so a link that appears, disappears or
 * changes target always moves the input hash. The input used to carry the
 * candidate job records instead: the link filter (`hrefFor` returns null when
 * the target is not in the active sitemap registry) was invisible to it, and
 * two builds with equal hashes could print different links.
 */
export type ExpiredRelatedLocale = 'it' | 'en' | 'de' | 'fr';

export interface ExpiredRelatedJob {
  readonly company?: string;
  readonly location?: string;
}

export interface ExpiredRelatedJobsHtml {
  /** Which list the page renders. The two sections sit at different positions. */
  readonly source: 'company' | 'recent';
  /** Links that survived the `hrefFor` filter. */
  readonly linkCount: number;
  /** The whole `<section>`, or an empty string when no link survived. */
  readonly html: string;
}

export function renderExpiredRelatedJobsHtml<T extends ExpiredRelatedJob>(options: {
  locale: ExpiredRelatedLocale;
  company: string;
  displayCanton: string;
  sameCompanyJobs: readonly T[];
  /** Read only when the employer has no active job. */
  recentJobs: () => readonly T[];
  hrefFor: (job: T) => string | null;
  titleFor: (job: T) => string;
  linkAttrsFor: (job: T) => string;
  esc: (value: unknown) => string;
  /**
   * Optional memo of the rendered `<li>` (null = filtered out). One item is a
   * function of its job and of the locale-bound callbacks above, so a cache
   * must never be shared between two locales or two `hrefFor` rules. The pools
   * are small (50 jobs a canton, 5 an employer) and serve ~700,000 pages.
   */
  itemCache?: { company: Map<T, string | null>; recent: Map<T, string | null> };
}): ExpiredRelatedJobsHtml {
  const { locale, esc, hrefFor, titleFor, linkAttrsFor } = options;
  const renderItems = (
    jobs: readonly T[],
    cache: Map<T, string | null> | undefined,
    suffixFor: (job: T) => string,
  ): string[] => jobs.flatMap((job) => {
    let item = cache?.get(job);
    if (item === undefined) {
      const href = hrefFor(job);
      item = href ? `<li><a href="${href}"${linkAttrsFor(job)}>${esc(titleFor(job))}</a>${suffixFor(job)}</li>` : null;
      cache?.set(job, item);
    }
    return item === null ? [] : [item];
  });
  if (options.sameCompanyJobs.length > 0) {
    const company = esc(options.company);
    const heading = locale === 'it' ? `Altre offerte di ${company}`
      : locale === 'en' ? `More jobs at ${company}`
        : locale === 'de' ? `Weitere Stellen bei ${company}`
          : `Autres offres chez ${company}`;
    const items = renderItems(options.sameCompanyJobs, options.itemCache?.company, (job) => ` — ${esc(job.location)}`);
    return {
      source: 'company',
      linkCount: items.length,
      html: items.length > 0 ? `<section><h2>${heading}</h2><ul>${items.join('')}</ul></section>` : '',
    };
  }
  const heading = locale === 'it' ? 'Altre posizioni attive'
    : locale === 'en' ? 'Other active positions'
      : locale === 'de' ? 'Weitere offene Stellen'
        : 'Autres postes actifs';
  const items = renderItems(options.recentJobs(), options.itemCache?.recent, (job) => {
    const company = String(job.company || '');
    const location = String(job.location || '');
    return `${company ? ` — ${esc(company)}` : ''}${location ? `, ${esc(location)}` : ''}`;
  });
  return {
    source: 'recent',
    linkCount: items.length,
    html: items.length > 0
      ? `<section><h2>${heading} — ${esc(options.displayCanton)}</h2><ul>${items.join('')}</ul></section>`
      : '',
  };
}

/** Site paths of the jobs a rendered list links, as the archive ledger keeps them. */
export function relatedJobPaths(html: string, baseUrl: string): string[] {
  return [...html.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => (href.startsWith(baseUrl) ? href.slice(baseUrl.length) : href));
}
