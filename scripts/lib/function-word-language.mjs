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

/**
 * @param {unknown} text
 * @returns {'it'|'en'|'de'|'fr'|''} '' when no language clearly leads
 */
export function functionWordLanguage(text) {
  const value = String(text || '');
  if (value.length < MIN_FUNCTION_WORD_CHARS) return '';
  const words = value.normalize('NFC').toLowerCase().match(/\p{L}+/gu) || [];
  const hits = WORD_SETS.map(([language]) => [language, 0]);
  for (const word of words) {
    for (let i = 0; i < WORD_SETS.length; i += 1) {
      if (WORD_SETS[i][1].has(word)) hits[i][1] += 1;
    }
  }
  hits.sort((a, b) => b[1] - a[1]);
  const [[language, top], [, second]] = hits;
  return top >= MIN_HITS && top / words.length >= MIN_SHARE && top >= MIN_LEAD * second ? language : '';
}
