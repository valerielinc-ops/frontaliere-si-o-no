/**
 * Guard for German copy typed without umlauts ("beschaeftigt", "ueber",
 * "Grenzgaenger"). Not a spellchecker: it looks for ae, oe and ue where German
 * writes ä, ö and ü, and leaves out the words that really contain them.
 */

/** Real letter pairs inside a word: "neue", "Bauer", "Quelle", "aktuell", "individuell", "zuerst". */
const REAL_PAIRS = /(?<=[aeäq])ue|(?<=[dnstx])uell|^zue(?=r(?!ich)|i)/g;
/** Words, names and loanwords that contain ae, oe or ue. */
const REAL_WORDS = /influenz|duett|statue|revue|manuel|samuel|aero|maestr|israel|michael|raphael|poe[st]|koe[fx]|soeben|goethe/;

/**
 * @param {unknown} text
 * @returns {string[]} the words written with a transliterated umlaut
 */
export function findGermanTransliterations(text) {
  const words = String(text ?? '').normalize('NFC').match(/\p{L}+/gu) ?? [];
  return words.filter((word) => {
    const lower = word.toLowerCase();
    return !REAL_WORDS.test(lower) && /ae|oe|ue/.test(lower.replace(REAL_PAIRS, ''));
  });
}
