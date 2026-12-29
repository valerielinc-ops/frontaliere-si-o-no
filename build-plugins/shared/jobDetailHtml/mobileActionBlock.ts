import { resolveRolloutPostingDate } from '../../../scripts/lib/job-posting-date-rollout.mjs';
import { formatJobEmploymentTypes, resolveJobEmploymentTypes } from '../../../scripts/lib/job-employment-type.mjs';
/**
 * Mobile-first action block (above-the-fold on small screens) for the
 * static job-detail page. Mirrors the React
 * `<section className="lg:hidden">` block in
 * `components/community/JobBoard.tsx` — Apply CTA + 3 key stats +
 * optional salary line. Hidden on lg+ via
 * `.mobile-action-block { display:none }` in seo-static.css.
 *
 * SPA-parity regression coverage:
 *   tests/seo/static-job-page-spa-alignment.test.ts indirectly via the
 *   shared CSS class definitions; functional coverage via the snapshot
 *   test in tests/seo/job-detail-html-snapshot.test.ts.
 */
import type { JobDetailLocale, JobDetailRenderContext } from './context';
import {
  jobActionLabel,
  resolveJobActionDestination,
} from '../../../services/jobApplicationDestination';
import { renderPostedDateTime } from '../jobPostedDate';

const PUBLISHED_LABEL: Record<JobDetailLocale, string> = {
  it: 'Pubblicato',
  en: 'Posted',
  de: 'Veröffentlicht',
  fr: 'Publié',
};

const SALARY_LABEL: Record<JobDetailLocale, string> = {
  it: 'Salario',
  en: 'Salary',
  de: 'Lohn',
  fr: 'Salaire',
};

export type MobileActionBlockContext = Pick<
  JobDetailRenderContext,
  | 'job'
  | 'locale'
  | 'canonicalUrl'
  | 'addressLocality'
  | 'salaryMin'
  | 'salaryText'
  | 'localeLabels'
  | 'referralUrl'
  | 'esc'
>;

/** Optional build clock used by the deterministic Jobs SEO reuse renderer. */
export type MobileActionBlockRenderContext = MobileActionBlockContext & {
  readonly now?: Date;
};

export function renderMobileActionBlock(ctx: MobileActionBlockRenderContext): string {
  const {
    job,
    locale,
    canonicalUrl,
    addressLocality,
    salaryMin,
    salaryText,
    localeLabels,
    referralUrl,
    esc,
    now,
  } = ctx;
  // Absolute <time> derived only from the posting date: a relative age
  // ("10 giorni fa") went false the day after the build and rewrote every job
  // page at every build. `now` still bounds the date (a future one is rejected).
  const postedHtml = renderPostedDateTime(
    resolveRolloutPostingDate(job, () => String(job.postedDate ?? job.crawledAt ?? ''), now),
    locale,
    { sentence: false },
  ) || '—';
  // Same resolution as the JobPosting employmentType and the hero "Contratto"
  // label (scripts/lib/job-employment-type.mjs): never the raw "other".
  const contractText = formatJobEmploymentTypes(
    resolveJobEmploymentTypes(job, job.titleByLocale?.[locale] || job.title),
    locale,
  );
  // Salary line — only when we actually have a number; the "non indicato"
  // fallback is meaningless as a money signal so we suppress it instead of
  // rendering a tile that adds zero information.
  const salaryLineHtml = Number.isFinite(salaryMin)
    ? `<div class="mab-salary"><span class="mab-salary-label">${esc(
        SALARY_LABEL[locale],
      )}</span><span class="mab-salary-value">${esc(salaryText)}</span></div>`
    : '';
  const action = resolveJobActionDestination(job, canonicalUrl, now);
  const actionHref = action.kind === 'application'
    ? referralUrl(action.href, job)
    : action.href;
  const actionLabel = jobActionLabel(action.kind, locale, localeLabels.applyNow);
  return `<section class="mobile-action-block" aria-label="${esc(localeLabels.quickDetails)}">
 <a href="${actionHref}" rel="noopener noreferrer" class="mab-cta" data-job-action="${action.kind}">${esc(actionLabel)}</a>
 <dl class="mab-grid">
 <div class="mab-tile"><dt>${esc(localeLabels.location)}</dt><dd>${esc(addressLocality)}</dd></div>
 <div class="mab-tile"><dt>${esc(localeLabels.contract)}</dt><dd>${esc(contractText)}</dd></div>
 <div class="mab-tile"><dt>${esc(PUBLISHED_LABEL[locale])}</dt><dd>${postedHtml}</dd></div>
 </dl>${salaryLineHtml}
 </section>`;
}
