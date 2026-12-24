/**
 * Which cantons get the «public administration» page, and what it lists.
 *
 * One decision for the two places that need it: the page emitter and the links
 * to it from the canton and employer pages (`jobsSeoPagesPlugin`). No I/O: the
 * caller passes the jobs, the clock and the publication ledger.
 */

import {
  isActiveJobDetailLocaleRouteOwner,
  selectEmployerProfileInventoryWithRouteOwners,
} from './activeJobDetailInventory.mjs';
import { resolveJobCanton, resolveKnownJobCanton } from './cantonSection';
import { canonicalCompanyProfileSlug } from './companyProfileSlug.mjs';
import {
  buildPublicAdminPath,
  PUBLIC_ADMIN_CANTONS,
  PUBLIC_ADMIN_LOCALES,
  takesPublicAdminSlug,
} from './publicAdminPaths';
import { publicEmployerOf, type PublicEmployer } from './publicEmployers';
import {
  openListingDeadline,
  PUBLIC_LISTING_MAX_AGE_DAYS,
  publicListingDeadline,
  swissDay,
  type PublicListingInput,
} from './publicSectorListings';
import { postingCalendarDay } from './jobPostedDate';
import type { JobCardJob } from './jobCardHtml';

/** A new page needs this many openings… */
export const PUBLIC_ADMIN_MIN_JOBS = 10;
/** …at least two bodies with this many each… */
export const PUBLIC_ADMIN_MIN_BODY_JOBS = 3;
/** …and no body above this share: beyond it the page repeats that employer page. */
export const PUBLIC_ADMIN_MAX_BODY_SHARE = 0.85;
/** A published page stays while at least this many openings are left. */
export const PUBLIC_ADMIN_KEEP_JOBS = 5;

const DAY_MS = 86_400_000;

export type PublicAdminJob = JobCardJob & PublicListingInput & {
  slug?: string;
  slugByLocale?: Record<string, string>;
};

export interface PublicAdminListing {
  readonly job: PublicAdminJob;
  /** Posting day stated by the source, or `''`. */
  readonly posted: string;
  /** Stated deadline that has not passed, or `''`. */
  readonly deadline: string;
}

/** The openings of one employer page inside the canton. */
export interface PublicAdminEmployer {
  /** Slug of the employer page (`azienda-{slug}` and its siblings). */
  readonly hubSlug: string;
  readonly employer: PublicEmployer;
  readonly domain: string;
  /** Most recently posted first. */
  readonly listings: readonly PublicAdminListing[];
}

export interface PublicAdminCanton {
  readonly canton: string;
  readonly total: number;
  /** Largest first. */
  readonly employers: readonly PublicAdminEmployer[];
  /** Bodies as counted by the thresholds: the federal employers are one. */
  readonly bodies: number;
  readonly bodiesAtFloor: number;
  readonly largestBodyShare: number;
  /** Day of the latest source reading among the listed openings. */
  readonly readOn: string;
  readonly hasPage: boolean;
}

export interface PublicAdminPlanOptions {
  readonly now: number;
  /** True when any of the paths ever reached a sitemap. Asked only when it decides. */
  readonly isPublished: (paths: readonly string[]) => boolean;
}

export function publicAdminPageDecision(input: {
  total: number;
  bodiesAtFloor: number;
  largestBodyShare: number;
  published: () => boolean;
}): boolean {
  const { total, bodiesAtFloor, largestBodyShare, published } = input;
  if (
    total >= PUBLIC_ADMIN_MIN_JOBS
    && bodiesAtFloor >= 2
    && largestBodyShare <= PUBLIC_ADMIN_MAX_BODY_SHARE
  ) return true;
  return total >= PUBLIC_ADMIN_KEEP_JOBS && published();
}

/** Recently seen, stated deadline not passed, employer an administration (schools are not counted). */
function isOpenAdministrationJob(job: PublicAdminJob, now: number, today: string): boolean {
  const employer = publicEmployerOf(job);
  if (!employer || employer.kind === 'school') return false;
  if (!(now - Date.parse(job.crawledAt ?? '') <= PUBLIC_LISTING_MAX_AGE_DAYS * DAY_MS)) return false;
  const deadline = publicListingDeadline(job);
  return !deadline || deadline >= today;
}

/** A canton without a single open listing has no entry. */
export function planPublicAdminCantons(
  jobs: readonly unknown[],
  { now, isPublished }: PublicAdminPlanOptions,
): ReadonlyMap<string, PublicAdminCanton> {
  const today = swissDay(now);
  const candidates = (jobs as readonly PublicAdminJob[])
    .filter((job) => job && !takesPublicAdminSlug(job) && isOpenAdministrationJob(job, now, today));
  // Only openings whose detail page is indexable, one per route.
  const resolveCanton = (job: PublicAdminJob) => resolveJobCanton(job);
  const { jobs: owned, routeOwners } = selectEmployerProfileInventoryWithRouteOwners(candidates as never, resolveCanton as never);

  const byCanton = new Map<string, PublicAdminJob[]>();
  for (const job of owned as unknown as PublicAdminJob[]) {
    if (!isActiveJobDetailLocaleRouteOwner(job as never, 'it', resolveCanton as never, routeOwners)) continue;
    // A canton the job does not state is never guessed.
    const canton = resolveKnownJobCanton({ canton: job.canton, location: job.location });
    if (!canton || canton === 'TI') continue;
    const list = byCanton.get(canton);
    if (list) list.push(job);
    else byCanton.set(canton, [job]);
  }

  const plan = new Map<string, PublicAdminCanton>();
  for (const canton of PUBLIC_ADMIN_CANTONS) {
    const cantonJobs = byCanton.get(canton);
    if (!cantonJobs) continue;
    const employers = new Map<string, { employer: PublicEmployer; domain: string; listings: PublicAdminListing[] }>();
    const bodyCounts = new Map<string, number>();
    let readOn = '';
    for (const job of cantonJobs) {
      const employer = publicEmployerOf(job)!;
      const hubSlug = canonicalCompanyProfileSlug(job.company, job.companyKey);
      if (!hubSlug) continue;
      let entry = employers.get(hubSlug);
      if (!entry) employers.set(hubSlug, (entry = { employer, domain: '', listings: [] }));
      entry.domain ||= String(job.companyDomain ?? '');
      entry.listings.push({
        job,
        posted: postingCalendarDay(job.postedDate) ?? postingCalendarDay(job.datePosted) ?? '',
        deadline: openListingDeadline(job, now),
      });
      // The Confederation recruits under three employer names and is one body.
      const body = employer.kind === 'confederation' ? 'confederation' : hubSlug;
      bodyCounts.set(body, (bodyCounts.get(body) ?? 0) + 1);
      const seen = swissDay(new Date(job.crawledAt!));
      if (seen > readOn) readOn = seen;
    }
    const counts = [...bodyCounts.values()];
    const total = counts.reduce((sum, n) => sum + n, 0);
    if (total === 0) continue;
    const bodiesAtFloor = counts.filter((n) => n >= PUBLIC_ADMIN_MIN_BODY_JOBS).length;
    const largestBodyShare = Math.max(...counts) / total;
    plan.set(canton, {
      canton,
      total,
      bodies: counts.length,
      bodiesAtFloor,
      largestBodyShare,
      readOn,
      hasPage: publicAdminPageDecision({
        total,
        bodiesAtFloor,
        largestBodyShare,
        published: () => isPublished(PUBLIC_ADMIN_LOCALES.map((locale) => buildPublicAdminPath(locale, canton))),
      }),
      employers: [...employers]
        .map(([hubSlug, entry]) => ({
          hubSlug,
          ...entry,
          listings: entry.listings.sort((a, b) =>
            b.posted.localeCompare(a.posted)
            || (a.deadline || '9999').localeCompare(b.deadline || '9999')
            || String(a.job.slug).localeCompare(String(b.job.slug))),
        }))
        .sort((a, b) => b.listings.length - a.listings.length || a.hubSlug.localeCompare(b.hubSlug)),
    });
  }
  return plan;
}
