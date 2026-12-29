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

/** Drops the final full stop or ellipsis, for a stored sentence that continues in the template. */
export function withoutFinalStop(sentence: string): string {
  return sentence.trimEnd().replace(/[.…]+$/, '');
}
