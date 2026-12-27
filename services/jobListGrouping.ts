/**
 * The same advertisement published by several agencies, shown once in the list.
 * Only the list is grouped: every job keeps its own page.
 */
import { normalizeSearchText } from './textUtils';

export interface GroupableListing {
  readonly id: string;
  readonly title?: string;
  readonly company?: string;
  readonly location?: string;
  readonly addressLocality?: string;
  readonly descriptionPreview?: string;
  /** Stands for the excerpt in the compact catalogue, which does not ship it. */
  readonly descriptionGroup?: number;
  readonly salaryMin?: number;
  readonly salaryMax?: number;
  readonly salarySource?: string;
}

/** A shorter excerpt is boilerplate too often to prove two ads are one. */
const MIN_EXCERPT = 80;

/** The opening text two ads can be compared on; '' when it proves nothing. */
export function groupingExcerpt(preview: unknown): string {
  const excerpt = typeof preview === 'string' ? normalizeSearchText(preview) : '';
  return excerpt.length < MIN_EXCERPT ? '' : excerpt;
}

const keys = new WeakMap<GroupableListing, string>();

/** Same title, place, opening text and declared pay; '' when that cannot be told. */
function listingKey(job: GroupableListing): string {
  let key = keys.get(job);
  if (key === undefined) {
    const excerpt = job.descriptionGroup === undefined
      ? groupingExcerpt(job.descriptionPreview)
      : String(job.descriptionGroup);
    key = !excerpt ? '' : [
      normalizeSearchText(job.title || ''),
      normalizeSearchText(job.addressLocality || job.location || ''),
      excerpt,
      job.salarySource === 'reported' ? `${job.salaryMin}-${job.salaryMax}` : '',
    ].join('|');
    keys.set(job, key);
  }
  return key;
}

export interface GroupedListings<T> {
  readonly jobs: T[];
  /** Other publishers of the same ad, by the id of the job that stays listed. */
  readonly alsoFrom: ReadonlyMap<string, readonly string[]>;
}

/** Keep the first of each group; a publisher's own repeats are left as they are. */
export function groupIdenticalListings<T extends GroupableListing>(jobs: T[]): GroupedListings<T> {
  const kept = new Map<string, T>();
  const alsoFrom = new Map<string, string[]>();
  const listed = jobs.filter((job) => {
    const key = listingKey(job);
    if (!key) return true;
    const first = kept.get(key);
    if (!first) {
      kept.set(key, job);
      return true;
    }
    const company = (job.company || '').trim();
    if (!company || company.toLowerCase() === (first.company || '').trim().toLowerCase()) return true;
    const others = alsoFrom.get(first.id) ?? [];
    if (!others.includes(company)) alsoFrom.set(first.id, [...others, company]);
    return false;
  });
  return { jobs: listed.length === jobs.length ? jobs : listed, alsoFrom };
}
