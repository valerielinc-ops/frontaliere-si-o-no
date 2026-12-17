// Confronto fra testo atteso (parlato) e trascrizione ASR: tollerante a cifre/lettere, accenti ed elisioni, nient'altro.
import { numberToWords } from '../../speech-it.mjs';
import { matchForms } from '../../forms-match.mjs';

const ELISION_PREFIX = /^(l|un|dell|all|nell|sull|dall|d|c|quest|quell|s|m|t|v|n|anch|com|dov|cos|tutt|sant|bell)['’]/u;
export function normWords(text) {
  let t = String(text).normalize('NFC').toLowerCase();
  t = t.replace(/(\d)[.'’\u00a0](\d{3})/gu, '$1$2').replace(/(\d),(\d)/gu, '$1 virgola $2').replace(/(\d)\s?%/gu, '$1 per cento');
  t = t.replace(/\d+/gu, (d) => (d.length < 10 ? ` ${numberToWords(Number(d))} ` : d));
  t = t.replace(/\.\.\./gu, ' ').replace(/[^\p{L}\p{N}'’\s]/gu, ' ');
  const out = [];
  for (let w of t.split(/\s+/u).filter(Boolean)) {
    const m = ELISION_PREFIX.exec(w); if (m) w = w.slice(m[0].length);
    w = w.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/['’]/gu, '');
    if (w) out.push(w);
  }
  return out;
}
/** Frazione delle parole attese ritrovate (sottosequenza comune massima / parole attese). */
export function similarity(expected, got) {
  const a = normWords(expected); const b = normWords(got);
  if (!a.length) return 1;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length] / a.length;
}

/**
 * Attribuisce a ogni testo atteso le parole ritrovate in UNA trascrizione che li contiene tutti in sequenza.
 * Non usa i tempi (le trascrizioni a blocchi non sono affidabili): sottosequenza comune massima globale e conteggio per proprietario.
 * @param {string[]} expectedTexts  testi attesi, nell'ordine in cui sono stati incollati nell'audio
 * @param {string} heard  trascrizione completa
 * @returns {number[]} somiglianza 0–1 per ciascun testo atteso
 */
export function similarityAligned(expectedTexts, heard) {
  const exp = []; const owner = []; const sizes = [];
  expectedTexts.forEach((t, k) => { const w = normWords(t); sizes.push(w.length); for (const x of w) { exp.push(x); owner.push(k); } });
  const got = normWords(heard); const n = exp.length; const m = got.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = exp[i] === got[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const hit = new Array(expectedTexts.length).fill(0);
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (exp[i] === got[j] && dp[i][j] === dp[i + 1][j + 1] + 1) { hit[owner[i]]++; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return hit.map((h, k) => (sizes[k] ? h / sizes[k] : 1));
}

/**
 * Parole attese di una unità, ciascuna con le sue forme valide: quella PARLATA e quella MOSTRATA («esse esse enne» / «SSN»).
 * Le parole parlate consecutive della stessa parola mostrata formano un solo elemento.
 * @param {{spoken:string, shownIndex:number}[]} tokens  token della unità (mappa di toSpeech)
 * @param {string[]} shownWords parole mostrate della scena
 * @returns {{ alts: string[][], shown: string }[]}
 */
export function unitFormItems(tokens, shownWords) {
  const items = []; const seen = new Set(); let run = null;
  const flush = () => {
    if (!run) return;
    const alts = [normWords(run.spoken.join(' '))];
    if (run.first) alts.push(normWords(shownWords[run.shownIndex] ?? ''));
    items.push({ alts: alts.filter((a) => a.length), shown: shownWords[run.shownIndex] ?? run.spoken.join(' ') });
    run = null;
  };
  for (const t of tokens) {
    if (!run || run.shownIndex !== t.shownIndex) { flush(); run = { shownIndex: t.shownIndex, first: !seen.has(t.shownIndex), spoken: [] }; }
    seen.add(t.shownIndex); run.spoken.push(t.spoken);
  }
  flush();
  return items.filter((i) => i.alts.length);
}

/**
 * Come `similarityAligned`, ma ogni parola attesa vale con la forma parlata OPPURE con quella mostrata, anche fusa o spezzata
 * («la mal» = «LAMal»). Nessuna parola esclusa dal conteggio: una parola sbagliata davvero abbassa il punteggio.
 * @param {{ alts: string[][], shown: string }[][]} unitsItems  per ogni unità, gli elementi di `unitFormItems`
 * @param {string} heard trascrizione completa, con le unità nell'ordine in cui sono state incollate
 * @returns {number[]} somiglianza 0–1 per unità
 */
export function similarityAlignedForms(unitsItems, heard) {
  const flat = []; const owner = [];
  unitsItems.forEach((items, k) => { for (const it of items) { flat.push(it); owner.push(k); } });
  const { matched } = matchForms(flat, normWords(heard), { eq: (a, b) => a === b });
  const hit = new Array(unitsItems.length).fill(0);
  matched.forEach((m, i) => { if (m) hit[owner[i]]++; });
  return hit.map((h, k) => (unitsItems[k].length ? h / unitsItems[k].length : 1));
}
