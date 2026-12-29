/**
 * Which of the four site languages a long text is written in, told by its
 * function words. Answers only when one language clearly leads, so a bilingual
 * ad, a list of job titles or a text full of foreign trade words gets ''.
 *
 * `detectLanguageWithConfidence` cannot do this job on ad bodies: an Italian
 * description with French a close second scores 0.39-0.53 there, under the 0.65
 * that `descriptionSlotDefect` asks before calling a slot wrong, so Italian text
 * stayed on the FR, DE and EN pages.
 */
const FUNCTION_WORDS = {
  it: 'il gli della delle degli dei nella nel nelle alla alle sono che di è anche presso nostro nostra nostri dalla sulla questo questa come essere ed oltre tuo tua tuoi lavoro',
  en: 'the and of with you your our are will we this from as an be their have about within work',
  de: 'der die das und mit für wir ist sind sie ein eine einen einer zu von bei auf als auch deine dein ihre ihr uns im den dem',
  fr: 'les des et vous nous est une avec pour dans sur aux votre vos notre nos qui sont au ou être chez',
};
const WORD_SETS = Object.entries(FUNCTION_WORDS).map(([language, words]) => [language, new Set(words.split(' '))]);

/** Under this length a text has too few words to be told apart. */
export const MIN_FUNCTION_WORD_CHARS = 200;
/** The leading language needs this many hits, this share of all words, and this lead over the second. */
const MIN_HITS = 12;
const MIN_SHARE = 0.08;
const MIN_LEAD = 3;

function countFunctionWords(text) {
  const words = String(text || '').normalize('NFC').toLowerCase().match(/\p{L}+/gu) || [];
  const hits = WORD_SETS.map(([language]) => [language, 0]);
  for (const word of words) {
    for (let i = 0; i < WORD_SETS.length; i += 1) {
      if (WORD_SETS[i][1].has(word)) hits[i][1] += 1;
    }
  }
  return { hits, total: words.length };
}

/**
 * @param {unknown} text
 * @returns {'it'|'en'|'de'|'fr'|''} '' when no language clearly leads
 */
export function functionWordLanguage(text) {
  if (String(text || '').length < MIN_FUNCTION_WORD_CHARS) return '';
  const { hits, total } = countFunctionWords(text);
  hits.sort((a, b) => b[1] - a[1]);
  const [[language, top], [, second]] = hits;
  return top >= MIN_HITS && top / total >= MIN_SHARE && top >= MIN_LEAD * second ? language : '';
}

/** Where `functionWordLanguage` abstains, a leading language needs this many hits and this lead over the second. */
const MIN_LEADING_HITS = 2;
const MIN_LEADING_LEAD = 2;

/**
 * The language that leads in a text `functionWordLanguage` abstained on: at
 * least two function words, twice those of any other language, and the same
 * share of all words. For a caller that would otherwise file the text under a
 * default language, not for one that overrules a label (see
 * `functionWordsContradict`).
 *
 * The share, not a length cap, keeps two stray words from deciding a long text:
 * bodies of 200-400 characters rarely hold the 12 hits `functionWordLanguage`
 * asks for. Measured on 2026-12-29 on the first 220, 300 and 400 characters of
 * the TSMG postings: right on 247 of 247 German, 208 of 208 French and 4,197 of
 * 4,197 English ones; with a cap at 200 characters no German or French body of
 * 220 characters was recognised.
 *
 * @param {unknown} text
 * @returns {'it'|'en'|'de'|'fr'|''} '' when no language leads
 */
export function leadingFunctionWordLanguage(text) {
  const { hits, total } = countFunctionWords(text);
  hits.sort((a, b) => b[1] - a[1]);
  const [[language, top], [, second]] = hits;
  return top >= MIN_LEADING_HITS && top / total >= MIN_SHARE && top >= MIN_LEADING_LEAD * second ? language : '';
}

/** A short text needs at least this many function words before it can contradict a label. */
const MIN_CONTRADICTION_HITS = 2;

/**
 * Whether a text too short for `functionWordLanguage` still contradicts the
 * language it was filed under: none of the function words of `declared`, and
 * more of `candidate` than of any other language. A bilingual ad has words of
 * both and keeps its label.
 *
 * @param {unknown} text
 * @param {string} declared
 * @param {string} candidate
 */
export function functionWordsContradict(text, declared, candidate) {
  const { hits } = countFunctionWords(text);
  const count = Object.fromEntries(hits);
  return count[declared] === 0 && count[candidate] >= MIN_CONTRADICTION_HITS
    && hits.every(([language, n]) => language === candidate || n < count[candidate]);
}
