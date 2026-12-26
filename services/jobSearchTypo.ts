/**
 * One-typo tolerance for the job search, used only when the query as typed
 * matches no loaded job.
 */
import { normalizeSearchText, stemSearchToken } from './textUtils';

/** Shorter words have too many neighbours at distance one to guess. */
const MIN_TYPO_WORD = 6;
const MIN_VOCABULARY_WORD = 5;

/** True when one insertion, deletion, substitution or swap of neighbours turns `a` into `b`. */
export function isOneTypoAway(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1)
      || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * Words to replace in a query that matches nothing, keyed by the typed word.
 *
 * `haystacks` are the stemmed, space-padded texts the board matches against;
 * `vocabulary` yields the titles (and trade synonyms) a correction may come
 * from. Null when the query already matches, when nothing can be corrected, or
 * when the corrected query would still find no job.
 */
export function findJobSearchCorrection(
  query: string,
  haystacks: ReadonlyMap<unknown, string>,
  vocabulary: () => Iterable<string>,
): ReadonlyMap<string, string> | null {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return null;
  const needles = words.map((word) => ` ${stemSearchToken(word)}`);
  const unknown = new Set(words.map((word, index) => (word.length >= MIN_TYPO_WORD ? index : -1)).filter((index) => index >= 0));
  if (unknown.size === 0) return null;
  for (const haystack of haystacks.values()) {
    let hits = 0;
    needles.forEach((needle, index) => {
      if (!haystack.includes(needle)) return;
      hits++;
      unknown.delete(index);
    });
    if (hits === needles.length) return null;
  }
  if (unknown.size === 0) return null;

  const counts = new Map<string, number>();
  for (const text of vocabulary()) {
    for (const word of normalizeSearchText(text).split(' ')) {
      if (word.length >= MIN_VOCABULARY_WORD) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const corrections = new Map<string, string>();
  for (const index of unknown) {
    let best = '';
    let bestCount = 0;
    for (const [word, count] of counts) {
      if (count > bestCount && isOneTypoAway(words[index], word)) {
        best = word;
        bestCount = count;
      }
    }
    if (!best) return null;
    corrections.set(words[index], best);
  }
  const corrected = words.map((word) => ` ${stemSearchToken(corrections.get(word) ?? word)}`);
  for (const haystack of haystacks.values()) {
    if (corrected.every((needle) => haystack.includes(needle))) return corrections;
  }
  return null;
}
