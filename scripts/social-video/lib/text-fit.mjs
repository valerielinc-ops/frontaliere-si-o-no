// Misura e adatta i testi SENZA browser, con le larghezze di avanzamento dei
// font inclusi (lib/font-metrics.json). Niente kerning: FIT_SAFETY lascia margine.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const METRICS = JSON.parse(readFileSync(fileURLToPath(new URL('./font-metrics.json', import.meta.url)), 'utf8'));

export const MIN_FONT_PX = 34;
/** Un testo «entra» se la sua larghezza stimata × FIT_SAFETY ≤ lo spazio. */
export const FIT_SAFETY = 1.045;
export const FONTS = Object.freeze({
  display700: 'display-700', display500: 'display-500', text700: 'text-700', text500: 'text-500',
});

export const NBSP = '\u00a0';
/** Unità che non si separano dal numero a capo riga («64 mila», «5 minuti», «12 %», «5,3 per cento»). */
const UNIT_RE = /(\d[\d.,'’]*)\s+(per\s+cento|mila|milioni|milione|miliardi|miliardo|CHF|franchi|franco|euro|€|%|minuti|minuto|min|ore|ora|giorni|giorno|settimane|settimana|mesi|mese|anni|anno|secondi|secondo|km)(?![\p{L}\p{N}])/giu;
/** Sostituisce lo spazio fra numero e unità con uno spazio NON separabile (il testo resta lo stesso per la lettura). */
export function glueUnits(text) {
  return String(text).replace(UNIT_RE, (_m, n, u) => `${n}${NBSP}${u.replace(/\s+/gu, NBSP)}`);
}
/** Spazi che dividono le parole: tutti tranne lo spazio non separabile. */
export const BREAKABLE = /[^\S\u00a0]+/u;

/** Larghezza in px di `text` a `size` px (letter-spacing in em). */
export function measureText(text, font, size, letterSpacingEm = 0) {
  const m = METRICS[font];
  if (!m) throw new Error(`font sconosciuto: ${font}`);
  let units = 0;
  let n = 0;
  for (const raw of String(text)) { const ch = raw === NBSP ? ' ' : raw; units += m.widths[ch] ?? m.fallback; n++; }
  return (units / 1000) * size + letterSpacingEm * size * n;
}

/** A capo greedy sulle parole. Una parola più larga dello spazio resta intera (overflow=true). */
export function wrapLines(text, font, size, maxWidth, letterSpacingEm = 0) {
  const words = String(text).split(BREAKABLE).filter(Boolean);
  const lines = [];
  let cur = '';
  let overflow = false;
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (measureText(next, font, size, letterSpacingEm) * FIT_SAFETY <= maxWidth || !cur) {
      cur = next;
    } else { lines.push(cur); cur = w; }
    if (measureText(w, font, size, letterSpacingEm) * FIT_SAFETY > maxWidth) overflow = true;
  }
  if (cur) lines.push(cur);
  return { lines, overflow };
}

/**
 * Sceglie la dimensione più grande ≤ maxSize (e ≥ minSize) per cui il testo sta
 * in `maxLines` righe larghe `maxWidth`. Se neanche al minimo entra, tronca a
 * parola intera con «…»: il testo non sborda MAI (`truncated` lo segnala).
 */
export function fitText(text, { font, maxWidth, maxLines = 2, maxSize, minSize = MIN_FONT_PX, letterSpacingEm = 0, lineHeight = 1.08 }) {
  const clean = glueUnits(String(text)).replace(/[^\S\u00a0]+/gu, ' ').trim();
  for (let size = Math.floor(maxSize); size >= minSize; size--) {
    const { lines, overflow } = wrapLines(clean, font, size, maxWidth, letterSpacingEm);
    if (!overflow && lines.length <= maxLines) return done(lines, size, false);
  }
  // troncatura a parole fino a che entra al minimo
  const words = clean.split(' ');
  for (let n = words.length - 1; n >= 1; n--) {
    const t = `${words.slice(0, n).join(' ')}…`;
    const { lines, overflow } = wrapLines(t, font, minSize, maxWidth, letterSpacingEm);
    if (!overflow && lines.length <= maxLines) return done(lines, minSize, true);
  }
  return done([`${words[0].slice(0, 8)}…`], minSize, true);

  function done(lines, size, truncated) {
    const width = Math.max(...lines.map((l) => measureText(l, font, size, letterSpacingEm)));
    return { lines, size, truncated, width: Math.round(width), height: Math.round(lines.length * size * lineHeight), lineHeight };
  }
}

/**
 * Come fitText, ma il vincolo è un'ALTEZZA massima (px) invece di un numero di
 * righe: sceglie la dimensione più grande per cui righe × size × lineHeight ≤ maxHeight.
 */
export function fitBlock(text, { font, maxWidth, maxHeight, maxSize, minSize = MIN_FONT_PX, letterSpacingEm = 0, lineHeight = 1.08, maxLines = 8 }) {
  const clean = glueUnits(String(text)).replace(/[^\S\u00a0]+/gu, ' ').trim();
  for (let size = Math.floor(maxSize); size >= minSize; size--) {
    const { lines, overflow } = wrapLines(clean, font, size, maxWidth, letterSpacingEm);
    if (!overflow && lines.length <= maxLines && lines.length * size * lineHeight <= maxHeight) return pack(lines, size, false);
  }
  const words = clean.split(' ');
  for (let n = words.length - 1; n >= 1; n--) {
    const t = `${words.slice(0, n).join(' ')}…`;
    const { lines, overflow } = wrapLines(t, font, minSize, maxWidth, letterSpacingEm);
    if (!overflow && lines.length <= maxLines && lines.length * minSize * lineHeight <= maxHeight) return pack(lines, minSize, true);
  }
  return pack([`${words[0].slice(0, 8)}…`], minSize, true);

  function pack(lines, size, truncated) {
    const width = Math.max(...lines.map((l) => measureText(l, font, size, letterSpacingEm)));
    return { lines, size, truncated, width: Math.round(width), height: Math.round(lines.length * size * lineHeight), lineHeight };
  }
}

/** Escape HTML per TESTO e per valori d'attributo (ogni testo dal JSON passa di qui). */
export function esc(value) {
  return String(value)
    .replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;').replace(/'/gu, '&#39;');
}
