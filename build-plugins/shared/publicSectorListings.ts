/**
 * Selection of public-body job listings out of the crawled dataset, per canton.
 *
 * No I/O beyond a build warning: the caller passes the jobs and the clock. It is the one place that says
 * which employers are public bodies, so covering another canton means extending
 * the matcher below, not rewriting the selection.
 */

import { extractDeadline } from '../../scripts/lib/ticino-comuni-notice.mjs';
import { resolveKnownJobCanton } from './cantonSection';
import { employerProfileSlugForJob, withoutRepeatedBoardAds } from './employerProfileRecords.mjs';
import { postingCalendarDay } from './jobPostedDate';
import { publicEmployerOf } from './publicEmployers';

/** Public-sector employer matcher — covers cantonal, communal, parastatal entities. */
const PUBLIC_SECTOR_COMPANY_REGEX =
  /\b(comune di|cantone|amministrazione cantonale|cancelleria|repubblica e cantone|eoc|ente ospedaliero|supsi|usi\b|università della svizzera|aet|ses(?:\s|$)|polizia|polcantonale|polizia cantonale|ffs|tilo|tpl|trasporti pubblici luganesi|aziende industriali|cardiocentro|istituto cantonale|fondazione cantonale|swissmedic|confederazione svizzera)\b/i;

export function isPublicSectorEmployerJob(job: { company?: string; companyKey?: string }): boolean {
  return PUBLIC_SECTOR_COMPANY_REGEX.test(`${job.company ?? ''} ${job.companyKey ?? ''}`)
    || publicEmployerOf(job) !== null;
}

/** A listing not observed on its source for longer than this is not shown as current. */
export const PUBLIC_LISTING_MAX_AGE_DAYS = 7;
/** A listing of an unread source is kept apart at most this long after it was last seen. */
export const PUBLIC_LISTING_UNVERIFIED_MAX_AGE_DAYS = 30;

const DAY_MS = 86_400_000;

export interface PublicListingInput {
  readonly company?: string;
  readonly companyKey?: string;
  readonly applyUrl?: string;
  readonly canton?: string;
  readonly location?: string;
  readonly addressLocality?: string;
  readonly description?: string;
  readonly deadline?: string;
  readonly validThrough?: string;
  readonly validThroughSource?: string;
  readonly crawledAt?: string;
}

export interface PublicListing<T> {
  readonly job: T;
  /** `YYYY-MM-DD` as stated by the source, or `''` when it states none. */
  readonly deadline: string;
}

/** The calendar day in Switzerland, where the deadlines apply: not the UTC one. */
export function swissDay(now: number | Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(now);
}

/** The ISO day a source states, or `''` when it is not a real calendar date. */
function isoDay(value: string | undefined): string {
  return /^\d{4}-/.test(value ?? '') ? postingCalendarDay(value) ?? '' : '';
}

/**
 * The application deadline the source states. `validThrough` counts only when it
 * comes from the source: otherwise it is a window computed from the crawl date.
 * The notice text wins over it because aggregators put their own expiry there.
 */
export function publicListingDeadline(job: PublicListingInput): string {
  return (
    isoDay(job.deadline) ||
    extractDeadline(job.description ?? '') ||
    (job.validThroughSource === 'source' ? isoDay(job.validThrough) : '')
  );
}

/** The stated deadline, only while it has not passed. */
export function openListingDeadline(job: PublicListingInput, now: number): string {
  const deadline = publicListingDeadline(job);
  return deadline && deadline >= swissDay(now) ? deadline : '';
}

function seenRecently(job: PublicListingInput, now: number): boolean {
  return now - Date.parse(job.crawledAt ?? '') <= PUBLIC_LISTING_MAX_AGE_DAYS * DAY_MS;
}

function sourceKey(job: PublicListingInput): string {
  return job.companyKey || job.company || '';
}

/** No default canton: a listing whose canton cannot be established belongs to none. */
function listingCanton({ canton, location, addressLocality }: PublicListingInput): string | null {
  return (
    resolveKnownJobCanton({ canton, location }) ??
    resolveKnownJobCanton({ canton, location: addressLocality })
  );
}

/**
 * Without a sighting date the age limit cannot be applied, so such a listing is
 * listed apart only while its own stated deadline bounds it within that limit.
 */
function mayListApart(job: PublicListingInput, deadline: string, now: number): boolean {
  const limit = PUBLIC_LISTING_UNVERIFIED_MAX_AGE_DAYS * DAY_MS;
  const seen = Date.parse(job.crawledAt ?? '');
  if (Number.isFinite(seen)) return now - seen <= limit;
  return deadline !== '' && Date.parse(deadline) - now <= limit;
}

/**
 * `current`: open listings observed on their source within the age limit.
 * `unverified`: open listings of a source with nothing recent at all, i.e. the
 * crawler has not read it — kept so an outage does not empty the list, and to be
 * shown with their date, never as current, and not for longer than the limit
 * above. An old listing of a source that *was* read is one the source dropped,
 * and is left out. A vacancy a job board repeats under another name of the same
 * body is listed once.
 */
export function selectPublicSectorListings<T extends PublicListingInput>(
  jobs: readonly T[],
  { canton, now }: { canton: string; now: number },
): { current: PublicListing<T>[]; unverified: PublicListing<T>[] } {
  const readSources = new Set(jobs.filter((job) => seenRecently(job, now)).map(sourceKey));
  const today = swissDay(now);
  const current: PublicListing<T>[] = [];
  const unverified: PublicListing<T>[] = [];
  let omittedUndated = 0;
  for (const job of jobs) {
    if (!isPublicSectorEmployerJob(job) || listingCanton(job) !== canton) continue;
    const deadline = publicListingDeadline(job);
    if (deadline && deadline < today) continue;
    if (seenRecently(job, now)) current.push({ job, deadline });
    else if (readSources.has(sourceKey(job))) continue;
    else if (mayListApart(job, deadline, now)) unverified.push({ job, deadline });
    else if (!Number.isFinite(Date.parse(job.crawledAt ?? ''))) omittedUndated += 1;
  }
  if (omittedUndated) {
    console.warn(`[public-sector-listings] ${canton}: left out ${omittedUndated} listings without crawledAt from unread sources`);
  }
  const byDeadline = (a: PublicListing<T>, b: PublicListing<T>) =>
    (a.deadline || '9999').localeCompare(b.deadline || '9999');
  const once = new Set(withoutRepeatedBoardAds(current.map((listing) => listing.job)));
  return {
    current: current.filter((listing) => once.has(listing.job)).sort(byDeadline),
    unverified: unverified.sort(byDeadline),
  };
}

/** One key per employer, whichever of its declared names the ad carries. */
export function employerKey(job: PublicListingInput): string {
  return employerProfileSlugForJob(job) || (job.company ?? '').trim();
}

export function countEmployers(jobs: readonly PublicListingInput[]): number {
  return new Set(jobs.map(employerKey).filter(Boolean)).size;
}
