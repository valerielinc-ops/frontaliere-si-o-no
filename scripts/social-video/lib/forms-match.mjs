// Confronto fra le parole attese e la trascrizione quando una parola ha PIÙ forme valide.
//
// Il video mostra «SSN» e la voce dice «esse esse enne»; mostra «LAMal» e la voce dice «la mal»; mostra «64» e la voce dice
// «sessantaquattro». Il riconoscimento vocale può scrivere la forma mostrata o quella parlata, intera o spezzata: per ogni parola
// attesa si accetta l'una OPPURE l'altra (anche fusa o spezzata). Nessuna parola è esclusa dal conteggio, nessuna soglia cambia:
// un errore vero di pronuncia (parola diversa nella trascrizione) non corrisponde a nessuna forma e abbassa il punteggio.
import { similar } from './align.mjs';

/**
 * @typedef {{ alts: string[][] }} FormItem  una parola attesa: sequenze alternative di token già normalizzati
 * @param {FormItem[]} items parole attese, nell'ordine in cui sono dette
 * @param {string[]} got token della trascrizione, già normalizzati
 * @param {{ eq?: (a:string,b:string)=>boolean, maxSpan?: number }} [opts]
 * @returns {{ matched: boolean[], count: number }}
 */
export function matchForms(items, got, { eq = similar, maxSpan = 8 } = {}) {
  const n = items.length; const m = got.length;
  /** lunghezze (in token della trascrizione) con cui l'item i si può consumare a partire da j */
  const spans = (i, j) => {
    const out = new Set();
    for (const alt of items[i].alts) {
      if (!alt.length) continue;
      if (j + alt.length <= m && alt.every((tok, t) => eq(tok, got[j + t]))) out.add(alt.length);
      const target = alt.join('');
      if (!target) continue;
      let cat = '';
      for (let k = 1; k <= maxSpan && j + k <= m; k++) {
        cat += got[j + k - 1];
        if (cat.length > target.length + 2) break;
        // fusa o spezzata: stessa stringa una volta unite le parti (esatta; la tolleranza di un refuso vale solo per parola singola)
        if ((k > 1 || alt.length > 1) && cat === target) out.add(k);
      }
    }
    return [...out];
  };
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  const opt = Array.from({ length: n }, () => new Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      let best = dp[i + 1][j];
      if (j < m) best = Math.max(best, dp[i][j + 1]);
      const ks = j < m ? spans(i, j) : [];
      opt[i][j] = ks;
      for (const k of ks) best = Math.max(best, dp[i + 1][j + k] + 1);
      dp[i][j] = best;
    }
  }
  const matched = new Array(n).fill(false);
  let i = 0; let j = 0;
  while (i < n && j <= m) {
    const best = dp[i][j];
    const k = j < m ? opt[i][j].find((x) => dp[i + 1][j + x] + 1 === best) : undefined;
    if (k !== undefined) { matched[i] = true; i++; j += k; } else if (dp[i + 1][j] === best) i++; else if (j < m) j++; else break;
  }
  return { matched, count: matched.filter(Boolean).length };
}

/** Copertura 0–1 (nessuna parola esclusa). */
export function coverageWithForms(items, got, opts) {
  if (!items.length) return 1;
  return matchForms(items, got, opts).count / items.length;
}
