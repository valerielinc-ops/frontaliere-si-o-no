/**
 * Pause switch for every loop-clock call that targets the corpus repository.
 *
 * While `true`, the dispatcher and observer skip the `repo: 'corpus'` table
 * entries. The scheduled dispatcher controls editorial generation separately.
 * Entries of the `site` repository are unaffected.
 *
 * Re-enable: set this to `false` once the corpus repository is reachable
 * again. It lives in its own dependency-free file, separate from the table, so
 * flipping it does not touch the table contract that is mirrored to the corpus.
 */
export const LOOP_CLOCK_CORPUS_PAUSED = false;
export const LOOP_CLOCK_GENERATION_PAUSED = false;

/** Entries the clock may use under the given pause state. */
export function withoutPausedCorpusEntries(entries, corpusPaused = LOOP_CLOCK_CORPUS_PAUSED) {
  return corpusPaused ? entries.filter((entry) => entry.repo !== 'corpus') : entries;
}
