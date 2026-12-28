import { linkBucket } from './freshLinksExperiment.mjs';

// Its own salt: the halves of this trial cut across those of every other one.
export const SIMILAR_TOP_SALT = 'v11-similar-top-2026-12';

/** Only `50` turns the trial on; a missing or unknown value leaves the pages as they are. */
export function similarTopPercent(env = globalThis.process?.env ?? {}) {
  return String(env.JOB_SIMILAR_TOP_PERCENT ?? '').trim() === '50' ? 50 : 0;
}

/**
 * Half of an active job page. Callers pass stableJobId(job), the same in the
 * four languages; `null` means that the page takes no part in the trial.
 */
export function similarTopGroup(id, percent) {
  if (percent !== 50 || !id) return null;
  return linkBucket(id, SIMILAR_TOP_SALT) < percent ? 'test' : 'control';
}
