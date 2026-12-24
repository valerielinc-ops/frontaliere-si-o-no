/**
 * «The source says it is closed» is not «this run could not use it».
 *
 * A vacancy that is still in the source listing but that the parser did not
 * publish (a region it cannot place, a page it could not read, a stricter rule)
 * keeps its stored record as it was and is not charged a miss. Without this, a
 * parser that silently drops listed rows retires open vacancies after the miss
 * grace, with a run that still reports success.
 *
 * The listing is the runtime's `listedVacancyUrls`: rows whose page answers
 * 404/410, that are placed abroad or that belong to another employer are not in
 * it, so they still follow the normal retirement.
 */

import { withoutClosureState } from './unlisted-closure-check.mjs';

/** Share of listed vacancies a parser may leave unpublished before the run warns. */
export const LISTED_UNPUBLISHED_WARNING_RATIO = 0.2;

/**
 * @param {object} input
 * @param {any[]} input.stored the stored jobs about to be merged
 * @param {any[]} input.fresh the jobs this run publishes
 * @param {unknown} input.listedUrls URLs the source lists in this run
 * @param {(job: any) => string} input.keyOf the merge identity
 * @returns {{ retained: any[], mergeable: any[], listed: number, unpublished: number }}
 */
export function splitListedUnpublished({ stored, fresh, listedUrls, keyOf }) {
  const listed = new Set(
    (Array.isArray(listedUrls) ? listedUrls : []).map((url) => keyOf({ url })).filter(Boolean),
  );
  if (listed.size === 0) return { retained: [], mergeable: stored, listed: 0, unpublished: 0 };
  const published = new Set(fresh.map((job) => keyOf(job)).filter(Boolean));
  const retained = [];
  const mergeable = [];
  for (const job of stored) {
    const key = keyOf(job);
    if (key && listed.has(key) && !published.has(key)) {
      // Seen in this run: an earlier miss streak no longer holds.
      const { crawlerMissStreak: _streak, crawlerMissAt: _missAt, ...seen } = job;
      retained.push(withoutClosureState(seen));
    } else {
      mergeable.push(job);
    }
  }
  return {
    retained,
    mergeable,
    listed: listed.size,
    unpublished: [...listed].filter((key) => !published.has(key)).length,
  };
}

/** The warning for a run that left too much of the listing unpublished, or ''. */
export function listedUnpublishedWarning(label, { listed, unpublished, retained }) {
  if (listed === 0 || unpublished / listed <= LISTED_UNPUBLISHED_WARNING_RATIO) return '';
  return `${label}: the parser left ${unpublished}/${listed} listed vacancies unpublished `
    + `(${Math.round((unpublished / listed) * 100)}%, warning above ${LISTED_UNPUBLISHED_WARNING_RATIO * 100}%); `
    + `${retained.length} stored job(s) kept because the source still lists them.`;
}
