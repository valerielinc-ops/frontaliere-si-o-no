/**
 * Passaggio al 2027 dei testi che portano importi AVS, LPP e 3a scritti a mano.
 *
 * Il testo nel sorgente resta quello del 2026. Dal 1° gennaio 2027 (ora
 * svizzera) ogni coppia [frammento 2026, frammento 2027] di
 * services/pensionCopy2027/ sostituisce il primo col secondo. Prima di allora le
 * funzioni restituiscono l'oggetto ricevuto, senza copiarlo.
 *
 * tests/pension-2027-rollover.test.ts esige che ogni frammento 2026 esista
 * ancora: chi riscrive una di queste frasi aggiorna anche la sua coppia.
 */
import { currentPensionYear } from './pensionAmounts.mjs';

/** @typedef {ReadonlyArray<readonly [string, string]>} PensionPairs */

/**
 * @param {string} text
 * @param {PensionPairs | undefined} pairs
 */
function replacePairs(text, pairs) {
  if (!pairs) return text;
  let out = text;
  for (const [from, to] of pairs) if (out.includes(from)) out = out.split(from).join(to);
  return out;
}

/**
 * Tutte le stringhe (e le chiavi) di una struttura, con un elenco unico di coppie.
 * @template T
 * @param {T} value
 * @param {PensionPairs} pairs
 * @param {number} [year]
 * @returns {T}
 */
export function rolloverPensionCopy(value, pairs, year = currentPensionYear()) {
  if (year < 2027) return value;
  const visit = (node) => {
    if (typeof node === 'string') return replacePairs(node, pairs);
    if (Array.isArray(node)) return node.map(visit);
    if (node && Object.getPrototypeOf(node) === Object.prototype) {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [replacePairs(k, pairs), visit(v)]));
    }
    return node;
  };
  return /** @type {T} */ (visit(value));
}

/**
 * Traduzioni: le coppie sono per chiave.
 * @param {Record<string, string>} translations
 * @param {Readonly<Record<string, PensionPairs>>} pairsByKey
 * @param {number} [year]
 * @returns {Record<string, string>}
 */
export function rolloverPensionKeys(translations, pairsByKey, year = currentPensionYear()) {
  if (year < 2027) return translations;
  const out = { ...translations };
  for (const [key, pairs] of Object.entries(pairsByKey)) {
    if (typeof out[key] === 'string') out[key] = replacePairs(out[key], pairs);
  }
  return out;
}
