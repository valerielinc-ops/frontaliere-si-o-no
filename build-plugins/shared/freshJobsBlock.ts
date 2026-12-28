import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import { resolveFirstSeenPostingDate } from '../../scripts/lib/job-posting-date.mjs';
import { newJobFirstSeenIso } from '../../scripts/lib/new-jobs-sitemap.mjs';
import type { RecencyCompactJobLink } from '../jobRecencyLanding';
import type { JobCardJob, JobCardLocale } from './jobCardHtml';
import { renderCompactJobRows } from './compactJobRows';
import { inlineScriptJson } from './inlineJsonScript';
import {
  inFreshLinksGroup,
  inRotationLinksGroup,
  linkBucket,
  ROTATION_LINKS_SALT,
  type FreshLinksRolloutPercent,
  type RotationLinksRolloutPercent,
} from './freshLinksExperiment.mjs';
import { inlineScriptJson } from './inlineJsonScript';
import { stableJobId } from './stableJobId.mjs';

export const TI_HUB_FRESH_ROWS_LIMIT = 400;
export const HIGH_COVERAGE_CANTON_FRESH_ROWS_LIMIT = 400;
export const OTHER_CANTON_FRESH_ROWS_LIMIT = 150;
export const ROTATION_LINKS_PER_DAY = 60;
export const ROTATION_LINKS_MIN_AGE_MS = 14 * 24 * 60 * 60 * 1000;

// Fixed UTC cutoff for the S1-3 merge day. Post-launch first observations stay
// out of the rotation cohort even after they become older than fourteen days.
export const S1_START_ISO = '2026-12-28';

const HIGH_COVERAGE_CANTONS = new Set(['TI', 'GR', 'GE', 'VD', 'NE', 'FR', 'JU', 'VS']);
const ROTATION_CANTONS_ALL_LOCALES = new Set(['TI', 'GR']);
const ROTATION_CANTONS_FRENCH = new Set(['GE', 'VD', 'NE', 'FR', 'JU', 'VS']);
const UTC_DAY_MS = 24 * 60 * 60 * 1000;

export interface FreshJobsBlockJob extends JobCardJob {
  sourceLang?: string;
}

export interface FreshJobLink<T extends FreshJobsBlockJob = FreshJobsBlockJob> {
  job: T;
  href: string;
  id: string;
  firstSeenIso?: string;
}

interface SelectFreshJobLinksInput<T extends FreshJobsBlockJob> {
  jobs: readonly T[];
  locale: JobCardLocale;
  canton: string;
  percent: FreshLinksRolloutPercent;
  nowMs: number;
  excludeIds?: ReadonlySet<string>;
  excludeHrefs?: ReadonlySet<string>;
  hrefFor: (job: T) => string | null;
}

interface SelectRotationJobLinksInput<T extends FreshJobsBlockJob> {
  jobs: readonly T[];
  locale: JobCardLocale;
  canton: string;
  percent: RotationLinksRolloutPercent;
  nowMs: number;
  excludeIds?: ReadonlySet<string>;
  excludeHrefs?: ReadonlySet<string>;
  hrefFor: (job: T) => string | null;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isGermanSource(job: FreshJobsBlockJob): boolean {
  return job.sourceLang === 'de';
}

function isRotationPage(locale: JobCardLocale, canton: string): boolean {
  const code = canton.toUpperCase();
  return ROTATION_CANTONS_ALL_LOCALES.has(code)
    || (locale === 'fr' && ROTATION_CANTONS_FRENCH.has(code));
}

/** Select recently observed, linkable jobs for canton landing blocks. */
export function selectFreshJobLinks<T extends FreshJobsBlockJob>(
  input: SelectFreshJobLinksInput<T>,
): FreshJobLink<T>[] {
  const canton = input.canton.toUpperCase();
  if (!Number.isFinite(input.nowMs) || (input.locale === 'it' && canton !== 'TI')) return [];

  const highCoverageCanton = HIGH_COVERAGE_CANTONS.has(canton);
  const limit = input.locale === 'it'
    ? TI_HUB_FRESH_ROWS_LIMIT
    : highCoverageCanton
      ? HIGH_COVERAGE_CANTON_FRESH_ROWS_LIMIT
      : OTHER_CANTON_FRESH_ROWS_LIMIT;
  const seenIds = new Set(input.excludeIds ?? []);
  const seenHrefs = new Set(input.excludeHrefs ?? []);
  const selected: FreshJobLink<T>[] = [];

  for (const job of input.jobs) {
    const id = stableJobId(job);
    if (!id || seenIds.has(id)) continue;
    if (input.locale !== 'it' && !inFreshLinksGroup(id, input.percent)) continue;

    const firstSeenIso = newJobFirstSeenIso(job, input.nowMs);
    if (!firstSeenIso) continue;
    const href = input.hrefFor(job);
    if (!href || seenHrefs.has(href)) continue;

    seenIds.add(id);
    seenHrefs.add(href);
    selected.push({ job, href, id, firstSeenIso });
  }

  selected.sort((a, b) => {
    if (input.locale !== 'it' && !highCoverageCanton) {
      const germanSourceFirst = Number(isGermanSource(a.job)) - Number(isGermanSource(b.job));
      if (germanSourceFirst !== 0) return germanSourceFirst;
    }
    if (a.firstSeenIso !== b.firstSeenIso) return a.firstSeenIso > b.firstSeenIso ? -1 : 1;
    return compareId(a.id, b.id);
  });
  return selected.slice(0, limit);
}

/** Select a stable daily slice of older, pre-experiment offers. */
export function selectRotationJobLinks<T extends FreshJobsBlockJob>(
  input: SelectRotationJobLinksInput<T>,
): FreshJobLink<T>[] {
  const canton = input.canton.toUpperCase();
  if (!isRotationPage(input.locale, canton) || input.percent === 0 || !Number.isFinite(input.nowMs)) return [];

  const cutoffMs = Date.parse(`${S1_START_ISO}T00:00:00.000Z`);
  const cutoffNow = new Date(input.nowMs);
  const seenIds = new Set(input.excludeIds ?? []);
  const seenHrefs = new Set(input.excludeHrefs ?? []);
  const eligible: FreshJobLink<T>[] = [];

  for (const job of input.jobs) {
    const id = stableJobId(job);
    if (!id || seenIds.has(id) || !inRotationLinksGroup(id, input.percent)) continue;
    if (input.locale === 'de' && isGermanSource(job)) continue;

    const firstSeen = resolveFirstSeenPostingDate(job, cutoffNow);
    if (!firstSeen) continue;
    const firstSeenMs = Date.parse(firstSeen);
    if (!Number.isFinite(firstSeenMs) || firstSeenMs >= cutoffMs) continue;
    if (input.nowMs - firstSeenMs <= ROTATION_LINKS_MIN_AGE_MS) continue;

    const href = input.hrefFor(job);
    if (!href || seenHrefs.has(href)) continue;
    seenIds.add(id);
    seenHrefs.add(href);
    eligible.push({ job, href, id, firstSeenIso: new Date(firstSeenMs).toISOString() });
  }

  eligible.sort((a, b) => {
    const aOrder = linkBucket(a.id, `${ROTATION_LINKS_SALT}-ordine`);
    const bOrder = linkBucket(b.id, `${ROTATION_LINKS_SALT}-ordine`);
    return aOrder - bOrder || compareId(a.id, b.id);
  });
  if (eligible.length === 0) return [];

  // Math.floor(nowMs / UTC_DAY_MS) is the UTC day since 1970-01-01. The
  // offset is identical across builds during that day and advances by 60.
  const utcDay = Math.floor(input.nowMs / UTC_DAY_MS);
  const start = (utcDay * ROTATION_LINKS_PER_DAY) % eligible.length;
  const count = Math.min(ROTATION_LINKS_PER_DAY, eligible.length);
  return Array.from({ length: count }, (_, index) => eligible[(start + index) % eligible.length]);
}

function compactRows<T extends FreshJobsBlockJob>(
  links: readonly FreshJobLink<T>[],
  locale: JobCardLocale,
): Array<{ link: FreshJobLink<T>; row: RecencyCompactJobLink }> {
  return links.flatMap((link) => {
    const title = String(localizedJobDisplayTitle(link.job, locale) ?? '').trim();
    if (!title) return [];
    return [{
      link,
      row: {
        title,
        company: String(link.job.company ?? ''),
        location: String(link.job.location ?? ''),
        href: link.href,
      },
    }];
  });
}

const COPY: Record<JobCardLocale, { fresh: string; open: string; itemList: string }> = {
  it: {
    fresh: 'Annunci aggiunti al sito nelle ultime 72 ore',
    open: 'Annunci ancora aperti',
    itemList: 'Offerte di lavoro in Ticino',
  },
  en: {
    fresh: 'Jobs added to the site in the last 72 hours',
    open: 'Still open jobs',
    itemList: 'Job openings in Ticino',
  },
  de: {
    fresh: 'In den letzten 72 Stunden hinzugekommene Stellen',
    open: 'Noch offene Stellen',
    itemList: 'Stellenangebote im Tessin',
  },
  fr: {
    fresh: 'Offres ajoutées au site au cours des 72 dernières heures',
    open: 'Offres encore ouvertes',
    itemList: 'Offres d’emploi au Tessin',
  },
};

export interface RenderFreshJobsBlockInput {
  locale: JobCardLocale;
  baseUrl: string;
  freshJobs: readonly FreshJobLink[];
  openJobs: readonly FreshJobLink[];
  featuredJobs?: readonly FreshJobLink[];
  includeItemList?: boolean;
}

/** Render link-only blocks; both wrappers stay divs because the TI slot closes the first section. */
export function renderFreshJobsBlock(input: RenderFreshJobsBlockInput): string {
  const freshRows = compactRows(input.freshJobs, input.locale);
  const openRows = compactRows(input.openJobs, input.locale);
  const itemRows = input.includeItemList
    ? compactRows([...(input.featuredJobs ?? []), ...input.freshJobs], input.locale)
    : [];
  const itemListHtml = itemRows.length > 0
    ? `<script type="application/ld+json">${inlineScriptJson({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: COPY[input.locale].itemList,
      numberOfItems: itemRows.length,
      itemListElement: itemRows.map(({ row }, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: row.title,
        url: row.href,
      })),
    })}</script>`
    : '';

  const freshHtml = freshRows.length > 0 || itemListHtml
    ? `<div data-fresh-jobs>${freshRows.length > 0
      ? `<h2 class="s-iEVPhz">${COPY[input.locale].fresh}</h2>${renderCompactJobRows(freshRows.map(({ row }) => row), input.baseUrl)}`
      : ''}${itemListHtml}</div>`
    : '';
  const openHtml = openRows.length > 0
    ? `<div data-open-jobs><h2 class="s-iEVPhz">${COPY[input.locale].open}</h2>${renderCompactJobRows(openRows.map(({ row }) => row), input.baseUrl)}</div>`
    : '';
  return `${freshHtml}${openHtml}`;
}
