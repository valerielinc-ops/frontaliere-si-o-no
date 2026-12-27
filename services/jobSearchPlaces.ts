/**
 * The canton named inside a job search («elettromeccanico Zurigo»).
 *
 * A place word is not a role word: scored like one, a job matched because its
 * description mentions Zurich ranked next to a job in Zurich, and a job in
 * Zurich without the Italian spelling of the city counted for half.
 */
import { CANTON_CODES, getCantonLabel } from './cantonList';
import { buildStemmedHaystack, normalizeSearchText, stemSearchToken } from './textUtils';

export interface QueryPlace {
  /** Canton codes the query names. */
  readonly cantons: readonly string[];
  /** Stemmed words of the query that are not the place. */
  readonly roleTokens: readonly string[];
  /** Stemmed words of the place. */
  readonly placeTokens: readonly string[];
  /** Whether the job is in the named place (or is from an employer carrying its name). */
  includes(job: { canton?: string | null; addressLocality?: string; location?: string; company?: string }): boolean;
}

// Words that only tie the place to the role («a», «im Kanton», «near»).
const FILLERS = new Set([
  'a', 'ad', 'in', 'im', 'en', 'au', 'aux', 'di', 'de', 'zu', 'bei', 'near', 'nel', 'nella', 'at', 'e', 'und', 'et', 'and',
  'zona', 'vicino', 'canton', 'cantone', 'kanton', 'region', 'regione',
]);

// Half cantons are searched by their common name.
const SHORT_NAMES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['basilea', ['BS', 'BL']], ['basel', ['BS', 'BL']], ['bale', ['BS', 'BL']],
  ['appenzello', ['AI', 'AR']], ['appenzell', ['AI', 'AR']],
];

let phraseCache: ReadonlyArray<{ words: readonly string[]; cantons: readonly string[] }> | null = null;

function placePhrases() {
  if (phraseCache) return phraseCache;
  const byName = new Map<string, Set<string>>();
  const add = (name: string, code: string) => {
    const key = normalizeSearchText(name);
    if (!key) return;
    byName.set(key, (byName.get(key) ?? new Set()).add(code));
  };
  for (const code of CANTON_CODES) {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) add(getCantonLabel(code, locale), code);
  }
  for (const [name, codes] of SHORT_NAMES) for (const code of codes) add(name, code);
  // Longest name first, so «basel stadt» wins over «basel».
  phraseCache = [...byName]
    .map(([name, codes]) => ({ words: name.split(' '), cantons: [...codes] }))
    .sort((a, b) => b.words.length - a.words.length);
  return phraseCache;
}

/** Null when the query names no canton, or nothing but the canton. */
export function parseQueryPlace(query: string): QueryPlace | null {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  const isPlace = words.map(() => false);
  const cantons = new Set<string>();
  for (const phrase of placePhrases()) {
    for (let start = 0; start + phrase.words.length <= words.length; start++) {
      if (!phrase.words.every((word, i) => !isPlace[start + i] && words[start + i] === word)) continue;
      phrase.words.forEach((_, i) => { isPlace[start + i] = true; });
      for (const code of phrase.cantons) cantons.add(code);
    }
  }
  if (cantons.size === 0) return null;
  const roleTokens = words.filter((word, i) => !isPlace[i] && !FILLERS.has(word)).map(stemSearchToken);
  if (roleTokens.length === 0) return null;
  const placeTokens = words.filter((_, i) => isPlace[i]).map(stemSearchToken);
  return {
    cantons: [...cantons],
    roleTokens,
    placeTokens,
    includes(job) {
      if (cantons.has(String(job.canton || '').toUpperCase())) return true;
      const named = buildStemmedHaystack(`${job.addressLocality || ''} ${job.location || ''} ${job.company || ''}`);
      return placeTokens.every((token) => named.includes(` ${token} `));
    },
  };
}
