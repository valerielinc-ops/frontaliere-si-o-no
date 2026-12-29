/**
 * Small grammar helpers for copy that inserts a profession name into a
 * sentence. A template with a fixed "de", "a" or plural reads wrong for part of
 * the list ("offres de éducateur", "as a electrician", "1 offerte").
 */

/** French "de" before a noun, elided before a vowel: "de serveur", "d’infirmier". */
export function frenchOf(noun: string): string {
  return /^[aeiouyàâäéèêëîïôöùûüœæ]/i.test(noun) ? `d’${noun}` : `de ${noun}`;
}

/** English indefinite article: "a nurse", "an electrician". */
export function withEnglishArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

/** Drops the final full stop, for a stored sentence that continues in the template. */
export function withoutFinalStop(sentence: string): string {
  return sentence.trimEnd().replace(/\.$/, '');
}
