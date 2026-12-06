import type { PostingDateInput } from './job-posting-date.mjs';
/** Instant the JobPosting of jobs without a reported date went live again (#11394, #15012). */
export const JOBPOSTING_FALLBACK_RESTORED_AT: string;
/** Most recent qualifying ISO date string for a job, or null when none exists. */
export function jobSitemapLastmodSource(job: PostingDateInput | null | undefined, now?: Date): string | null;
/** `YYYY-MM-DD` (UTC day) of jobSitemapLastmodSource, or undefined. */
export function jobSitemapLastmodDay(job: PostingDateInput | null | undefined, now?: Date): string | undefined;
