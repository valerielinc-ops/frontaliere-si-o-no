/**
 * Small grammar helpers for copy that inserts a profession name into a
 * sentence. A template with a fixed "de", "a" or plural reads wrong for part of
 * the list ("offres de éducateur", "as a electrician", "1 offerte").
 */

/**
 * French "de" before a noun, elided before a vowel and a mute h: "de serveur",
 * "d’infirmier", "d’horloger". Among role names the aspirated h stands in "ha…"
 * ("de harpiste"), except "hab…" ("d’habilleur").
 */
export function frenchOf(noun: string): string {
  return /^(?:[aeiouyàâäéèêëîïôöùûüœæ]|h(?!a(?!b)))/i.test(noun) ? `d’${noun}` : `de ${noun}`;
}

/** English indefinite article, by sound: "a nurse", "an electrician", "a university lecturer". */
export function withEnglishArticle(noun: string): string {
  const vowelSound = /^(?:[aeiou]|hour|honou?r|heir)/i.test(noun) && !/^(?:uni|us[aeu]|ux\b|eur|one\b)/i.test(noun);
  return `${vowelSound ? 'an' : 'a'} ${noun}`;
}

/** Role names that are feminine whoever does the job; the others are written in the masculine. */
const ITALIAN_FEMININE_ROLES = new Set(['ostetrica']);

/** Italian indefinite article: "un autista", "uno psicologo", "un’ostetrica". */
export function withItalianArticle(noun: string): string {
  const vowel = /^[aeiouàèéìòù]/i.test(noun);
  if (ITALIAN_FEMININE_ROLES.has(noun.toLowerCase())) return vowel ? `un’${noun}` : `una ${noun}`;
  return /^(?:s[^aeiouàèéìòù]|z|ps|pn|gn|x|y|i[aeou])/i.test(noun) ? `uno ${noun}` : `un ${noun}`;
}

/** Drops the final full stop or ellipsis, for a stored sentence that continues in the template. */
export function withoutFinalStop(sentence: string): string {
  return sentence.trimEnd().replace(/[.…]+$/, '');
}
