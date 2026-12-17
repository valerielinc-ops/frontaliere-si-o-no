// Abbreviazioni con il punto («St. Moritz», «Dr. Rossi», «art. 5», «ca. 40»): il punto NON chiude la frase.
// Né nella voce (la pausa di fine frase e l'intonazione discendente), né nei sottotitoli (la parola «St.» da sola in una riga),
// né nella ricerca della frase di un numero. Il parlato le scioglie: mostrato «St. Moritz», detto «San Moritz».
// Una sola tabella, usata da speech-it.mjs (voce), compose.mjs (sottotitoli) e qa.mjs (frasi).

/** abbreviazione (minuscola, senza il punto finale) → parola detta */
export const ABBREVIATIONS = Object.freeze({
  st: 'san', dr: 'dottor', dott: 'dottor', 'dr.ssa': 'dottoressa', 'dott.ssa': 'dottoressa', sig: 'signor', 'sig.ra': 'signora', sigg: 'signori',
  art: 'articolo', artt: 'articoli', ca: 'circa', ecc: 'eccetera', n: 'numero', nr: 'numero', pag: 'pagina', tel: 'telefono',
  prof: 'professor', ing: 'ingegner', avv: 'avvocato',
});

const OPEN = /^[«"“„'‘(\[]+/u;
const CLOSE = /[»"”'’)\]]+$/u;

/**
 * La chiave di abbreviazione se `text` è una parola che finisce col punto e sta nella tabella («St.» → «st»), altrimenti null.
 * Le virgole e i segni dopo il punto non contano («ecc.,»).
 */
export function abbreviationKey(text) {
  const t = String(text).replace(OPEN, '').replace(/[,;]+$/u, '').replace(CLOSE, '');
  const m = /^(\p{L}+(?:\.\p{L}+)*)\.$/u.exec(t);
  if (!m) return null;
  const key = m[1].toLowerCase();
  return Object.hasOwn(ABBREVIATIONS, key) ? key : null;
}

/** La parola chiude la frase (. ? ! : ; …) e non è un'abbreviazione col punto. */
export function endsSentence(text) {
  const t = String(text);
  if (abbreviationKey(t)) return false;
  return /[.?!:;…]["»”'’)\]]*$/u.test(t);
}

/** Come `endsSentence` ma per il solo punto/?/!/:/; (compose.mjs: pausa dei sottotitoli). */
export const endsPhrase = endsSentence;
