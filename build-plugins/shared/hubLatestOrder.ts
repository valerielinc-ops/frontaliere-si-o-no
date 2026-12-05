/**
 * Order of the "latest jobs" cards of the canton / Ticino hubs.
 *
 * The cards print `resolveRolloutPostingDate(job)` (employer date, else
 * `firstSeenAt`). The grids used to sort by `datePosted || crawledAt`, so a
 * posting without a date that the crawler re-saw today ranked as brand new
 * while its card said "July". The order now uses exactly the date the card
 * shows; no new date is introduced. A job whose date does not resolve sorts
 * last. Ties fall back to the id so the output is deterministic.
 */
import { resolveRolloutPostingDate } from '../../scripts/lib/job-posting-date-rollout.mjs';

/** The fields `resolveRolloutPostingDate` actually reads, plus the id used for ties. */
type HubJob = {
  id?: unknown;
  slug?: unknown;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  firstSeenAt?: string;
};

/** Epoch ms of the date the hub card shows, or 0 when the card shows none. */
export function hubShownPostingMs(job: HubJob): number {
  const shown = resolveRolloutPostingDate(job, () => '') || '';
  const ms = Date.parse(shown);
  return Number.isFinite(ms) ? ms : 0;
}

/** Comparator: newest shown date first, then id ascending. */
export function compareHubLatestJobs(a: HubJob, b: HubJob): number {
  const diff = hubShownPostingMs(b) - hubShownPostingMs(a);
  if (diff !== 0) return diff;
  const ida = String(a.id ?? a.slug ?? '');
  const idb = String(b.id ?? b.slug ?? '');
  return ida < idb ? -1 : ida > idb ? 1 : 0;
}

/**
 * First `limit` linkable jobs in shown-date order. The linkability filter runs
 * BEFORE the cut, so a grid does not shrink below `limit` when the newest
 * postings are not canonical pages.
 */
export function pickHubLatestJobs<T extends HubJob>(
  jobs: readonly T[],
  limit: number,
  hrefFor: (job: T) => string | null,
): Array<{ job: T; href: string }> {
  const out: Array<{ job: T; href: string }> = [];
  for (const job of [...jobs].sort(compareHubLatestJobs)) {
    if (out.length >= limit) break;
    const href = hrefFor(job);
    if (href) out.push({ job, href });
  }
  return out;
}
