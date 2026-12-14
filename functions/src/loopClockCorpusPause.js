/**
 * Pause switch for every loop-clock call that targets the corpus repository.
 *
 * While `true`, the dispatcher and observer skip the `repo: 'corpus'` table
 * entries. The scheduled dispatcher controls editorial generation separately.
 * Entries of the `site` repository are unaffected.
 *
 * Re-enable only after the Forgejo source and shared-claim path pass their
 * private qualification gates. Keep it separate from the table so a pause
 * does not alter the mirrored slot contract.
 */
// Keep every legacy GitHub corpus entry closed until its Forgejo replacement
// and shared claim path have passed the private qualification gates.
export const LOOP_CLOCK_CORPUS_PAUSED = true;
export const LOOP_CLOCK_GENERATION_PAUSED = true;

/** Entries the clock may use under the given pause state. */
export function withoutPausedCorpusEntries(entries, corpusPaused = LOOP_CLOCK_CORPUS_PAUSED) {
  return corpusPaused ? entries.filter((entry) => entry.repo !== 'corpus') : entries;
}
