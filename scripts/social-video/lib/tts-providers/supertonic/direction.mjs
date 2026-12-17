// Regia per frase: dal testo parlato (con mappa verso il testo mostrato) a «unità» con ruolo, ritmo e pause. Solo regole, nessun LLM.
import { spokenWordCount } from '../../speech-it.mjs';

export const DIRECTION_VERSION = 'supertonic-direction-1';

/** Fattori di ritmo relativi (1 = corpo del testo) e limiti di velocità per ruolo. Ricavati dal campione approvato (M4 «molto espressiva»).
 *  Tetto 1,4: misurato sul copione «border» (UTMOS per frase) le frasi oltre 1,4 valgono in media 3,6 contro 4,1 sotto; il ritmo mancante lo recuperano le pause. */
export const ROLES = {
  hook:  { rate: 1.14, speed: [0.9, 1.4], pauseBefore: 0 },
  q:     { rate: 1.02, speed: [0.9, 1.4], pauseBefore: 0 },
  body:  { rate: 1.0, speed: [0.9, 1.4], pauseBefore: 0 },
  lead:  { rate: 0.92, speed: [0.85, 1.4], pauseBefore: 0 },
  key:   { rate: 0.72, speed: [0.8, 1.4], pauseBefore: 0.26 },
  punch: { rate: 0.72, speed: [0.8, 1.4], pauseBefore: 0.18 },
  cta:   { rate: 1.02, speed: [0.9, 1.4], pauseBefore: 0.22 },
};
export const PAUSES = { dot: 0.17, question: 0.42, colon: 0.2, comma: 0.05, scene: 0.28 };

/** Preset di livello. `intonation`: ampliamento di F0 con Praat (eseguibile separato), factor 1 o engine 'none' = nessuno. */
export const LEVELS = {
  espressiva: { mixWeight: 0.3, pauses: { dot: 0.2, question: 0.36, colon: 0.16, comma: 0.07, scene: 0.28 }, roleRateScale: 0.5, accentDb: 2.5, punctuation: { exclaim: true, ellipsis: false }, intonation: { engine: 'praat', factor: 1.2, floor: 70, ceil: 450 } },
  'molto-espressiva': { mixWeight: 0.45, pauses: PAUSES, roleRateScale: 1, accentDb: 3.5, punctuation: { exclaim: true, ellipsis: true }, intonation: { engine: 'praat', factor: 1.25, floor: 70, ceil: 450 } },
};

const MONTH_OR_NUM = /(?:\d|%|\b(?:per cento|virgola|mila|mille|milione|milioni|franchi|euro|minuti)\b|\b\w*cento\b|\b(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b)/iu;

/**
 * @param {{ spoken: string, tokens: {spoken:string, shownIndex:number}[] }} sp  esito di toSpeech
 * @returns {{ text:string, tokens:object[], shown:number, spokenWords:number, numeric:boolean }[]}
 */
export function splitUnits(sp, { longChars = 75, minPiece = 22 } = {}) {
  const sentences = []; let cur = [];
  for (const t of sp.tokens) {
    cur.push(t);
    if (/[.?!…]["”»')]*$/u.test(t.spoken) || /:["”»')]*$/u.test(t.spoken)) { sentences.push(cur); cur = []; }
  }
  if (cur.length) sentences.push(cur);
  const units = [];
  const textOf = (ts) => ts.map((t) => t.spoken).join(' ');
  for (const s of sentences) {
    if (textOf(s).length <= longChars) { units.push(s); continue; }
    const pieces = []; let p = [];
    for (const t of s) { p.push(t); if (/,["”»')]*$/u.test(t.spoken)) { pieces.push(p); p = []; } }
    if (p.length) pieces.push(p);
    const merged = [];
    for (const piece of pieces) {
      if (merged.length && textOf(merged[merged.length - 1]).length < minPiece) merged[merged.length - 1] = merged[merged.length - 1].concat(piece);
      else merged.push(piece);
    }
    if (merged.length > 1 && textOf(merged[merged.length - 1]).length < minPiece) { const last = merged.pop(); merged[merged.length - 1] = merged[merged.length - 1].concat(last); }
    units.push(...merged);
  }
  return units.map(makeUnit);
}

function makeUnit(tokens) {
  const text = tokens.map((t) => t.spoken).join(' ');
  return { text, tokens, shown: new Set(tokens.map((t) => t.shownIndex)).size, spokenWords: spokenWordCount(text), numeric: tokens.some((t) => MONTH_OR_NUM.test(t.spoken)) };
}

/** Unisce ogni unità di al più `minWords` parole parlate alla successiva della stessa scena (una sola sintesi: niente «Terzo:» da solo). */
export function mergeShortUnits(units, minWords) {
  if (!(minWords > 0)) return units;
  const out = []; let carry = null;
  units.forEach((u, i) => {
    const cur = carry ? makeUnit(carry.tokens.concat(u.tokens)) : u; carry = null;
    if (cur.spokenWords <= minWords && i < units.length - 1) carry = cur; else out.push(cur);
  });
  if (carry) out.push(carry);
  return out;
}

/** Ruolo di una unità. `type` = tipo di scena (hook, outro, follow, …) se noto; altrimenti dedotto dalla posizione. */
export function roleOf(u, i, n, { type = 'free', first = false, last = false } = {}) {
  if (i === 0 && first && (type === 'hook' || type === 'free')) return 'hook';
  if (i === n - 1 && last && u.spokenWords <= 8 && (type === 'outro' || type === 'follow' || type === 'free')) return 'cta';
  if (/\?["”»')]*$/u.test(u.text)) return 'q';
  if (/:["”»')]*$/u.test(u.text)) return 'lead';
  if (u.numeric) return 'key';
  if (u.spokenWords <= 4) return 'punch';
  return 'body';
}

export function pauseKind(text) {
  if (/\?["”»')]*$/u.test(text)) return 'question';
  if (/:["”»')]*$/u.test(text)) return 'colon';
  if (/,["”»')]*$/u.test(text)) return 'comma';
  return 'dot';
}

/** Testo inviato al modello (la punteggiatura espressiva è solo per il motore, mai nei sottotitoli). */
export function engineText(u, role, punctuation = {}) {
  let t = u.text;
  if (punctuation.exclaim && (role === 'punch' || role === 'cta') && /\.$/u.test(t)) t = `${t.slice(0, -1)}!`;
  if (punctuation.ellipsis && role === 'lead' && /:$/u.test(t) && u.spokenWords <= 6) t = `${t.slice(0, -1)}...`;
  return t;
}

/**
 * Pianifica durata di ogni unità perché il ritmo complessivo (parole MOSTRATE al minuto, pause comprese) cada su `targetWpm`.
 * `roleRates` = fattore per ruolo: i ruoli lenti (numeri, frasi a effetto) restano più lenti del corpo, quelli veloci (gancio) più veloci.
 * @returns {{ rate:number, durations:number[], pauses:number[], total:number }}
 */
export function planRhythm(units, roles, { targetWpm = 175, pauseBefore = [], pauseAfter = [], natural } = {}) {
  const W = units.reduce((a, u) => a + u.shown, 0);
  const P = pauseBefore.reduce((a, b) => a + b, 0) + pauseAfter.reduce((a, b) => a + b, 0);
  const full = 60 * W / targetWpm;
  const speechBudget = Math.max(0.35 * full, full - P); // non meno di un terzo del tempo è parlato
  // il tempo si ripartisce per durata NATURALE (quella prevista dal modello a velocità 1: sillabe, cifre a lettere), pesata dal ruolo;
  // senza durate naturali si ripiega sul numero di parole parlate
  const weights = units.map((u, i) => Math.max(0.05, natural ? natural[i] : Math.max(1, u.spokenWords)) / roles[i].rate);
  const sum = weights.reduce((a, b) => a + b, 0);
  const durations = weights.map((w) => (speechBudget * w) / sum);
  return { durations, total: durations.reduce((a, b) => a + b, 0) + P, speechBudget, pauses: P };
}

/**
 * Ritmo obiettivo (parole MOSTRATE al minuto, pause comprese). Con `targetWpm` numerico vale quello. Con `targetWpm: null` si adatta allo
 * spazio: il più lento fra `wpmRange[0]` e `wpmRange[1]` che tiene il video finito sotto `maxVideoSec` (voce + `videoOverheadSec`).
 * Correre senza motivo abbassa la naturalezza: la voce prende il tempo che il video le lascia.
 * @returns {{ wpm:number, auto:boolean, needWpm:number|null, fits:boolean, estVideoSec:number }}
 */
export function chooseWpm(totalShown, cfg) {
  const fixed = cfg.targetWpm !== null && cfg.targetWpm !== undefined;
  const room = cfg.maxVideoSec - cfg.videoOverheadSec;
  const need = (60 * totalShown) / room; // wpm minimo che entra
  const wpm = fixed ? cfg.targetWpm : Math.round(Math.min(cfg.wpmRange[1], Math.max(cfg.wpmRange[0], need)) * 10) / 10;
  const estVideoSec = (60 * totalShown) / wpm + cfg.videoOverheadSec;
  return { wpm, auto: !fixed, needWpm: Math.round(need * 10) / 10, fits: estVideoSec <= cfg.maxVideoSec + 1e-9, estVideoSec: Math.round(estVideoSec * 100) / 100 };
}
