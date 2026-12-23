/**
 * Selection of public-body job listings out of the crawled dataset, per canton.
 *
 * Pure: the caller passes the jobs and the clock. It is the one place that says
 * which employers are public bodies, so covering another canton means extending
 * the matcher below, not rewriting the selection.
 */

import { extractDeadline } from '../../scripts/lib/ticino-comuni-notice.mjs';
import { resolveJobCanton } from './cantonSection';

/** Public-sector employer matcher — covers cantonal, communal, parastatal entities. */
const PUBLIC_SECTOR_COMPANY_REGEX =
  /\b(comune di|cantone|amministrazione cantonale|cancelleria|repubblica e cantone|eoc|ente ospedaliero|supsi|usi\b|università della svizzera|aet|ses(?:\s|$)|polizia|polcantonale|polizia cantonale|ffs|tilo|tpl|trasporti pubblici luganesi|aziende industriali|cardiocentro|istituto cantonale|fondazione cantonale|swissmedic|confederazione svizzera)\b/i;

export function isPublicSectorEmployerJob(job: { company?: string; companyKey?: string }): boolean {
  return PUBLIC_SECTOR_COMPANY_REGEX.test(`${job.company ?? ''} ${job.companyKey ?? ''}`);
}

/** A listing not observed on its source for longer than this is not shown as current. */
export const PUBLIC_LISTING_MAX_AGE_DAYS = 7;

const DAY_MS = 86_400_000;

export interface PublicListingInput {
  readonly company?: string;
  readonly companyKey?: string;
  readonly canton?: string;
  readonly location?: string;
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

function isoDay(value: string | undefined): string {
  return /^\d{4}-\d{2}-\d{2}/.exec(value ?? '')?.[0] ?? '';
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

function seenRecently(job: PublicListingInput, now: number): boolean {
  return now - Date.parse(job.crawledAt ?? '') <= PUBLIC_LISTING_MAX_AGE_DAYS * DAY_MS;
}

function sourceKey(job: PublicListingInput): string {
  return job.companyKey || job.company || '';
}

/**
 * `current`: open listings observed on their source within the age limit.
 * `unverified`: open listings of a source with nothing recent at all, i.e. the
 * crawler has not read it — kept so an outage does not empty the list, and to be
 * shown with their date, never as current. An old listing of a source that *was*
 * read is one the source dropped, and is left out.
 */
export function selectPublicSectorListings<T extends PublicListingInput>(
  jobs: readonly T[],
  { canton, now }: { canton: string; now: number },
): { current: PublicListing<T>[]; unverified: PublicListing<T>[] } {
  const readSources = new Set(jobs.filter((job) => seenRecently(job, now)).map(sourceKey));
  const today = new Date(now).toISOString().slice(0, 10);
  const current: PublicListing<T>[] = [];
  const unverified: PublicListing<T>[] = [];
  for (const job of jobs) {
    if (!isPublicSectorEmployerJob(job) || resolveJobCanton(job) !== canton) continue;
    const deadline = publicListingDeadline(job);
    if (deadline && deadline < today) continue;
    if (seenRecently(job, now)) current.push({ job, deadline });
    else if (!readSources.has(sourceKey(job))) unverified.push({ job, deadline });
  }
  const byDeadline = (a: PublicListing<T>, b: PublicListing<T>) =>
    (a.deadline || '9999').localeCompare(b.deadline || '9999');
  return { current: current.sort(byDeadline), unverified: unverified.sort(byDeadline) };
}
