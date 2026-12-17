// Testo mostrato → testo PARLATO (italiano), con la mappa parola parlata → parola mostrata.
//
// Perché: la voce deve dire «sessantaquattro mila franchi» mentre il sottotitolo resta «64 mila franchi».
// `toSpeech("Fino a 64 mila CHF.")` →
//   { spoken: "Fino a sessantaquattro mila franchi.",
//     shownWords: ["Fino","a","64","mila","CHF."],
//     tokens: [{ spoken:"Fino", shownIndex:0 }, …, { spoken:"sessantaquattro", shownIndex:2 }, …, { spoken:"franchi.", shownIndex:4 }] }
// `shownIndex` indicizza `shownWords` (le parole del sottotitolo, divise sugli spazi come fa il kit).
// Funzione pura, nessuna dipendenza, nessun LLM.
import { abbreviationKey, ABBREVIATIONS } from './abbreviations.mjs';


const UNITS = ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici', 'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove'];
const TENS = { 2: 'venti', 3: 'trenta', 4: 'quaranta', 5: 'cinquanta', 6: 'sessanta', 7: 'settanta', 8: 'ottanta', 9: 'novanta' };
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const ORDINALS = { 1: 'primo', 2: 'secondo', 3: 'terzo', 4: 'quarto', 5: 'quinto', 6: 'sesto', 7: 'settimo', 8: 'ottavo', 9: 'nono', 10: 'decimo' };
const LETTERS = { A: 'a', B: 'bi', C: 'ci', D: 'di', E: 'e', F: 'effe', G: 'gi', H: 'acca', I: 'i', J: 'i lunga', K: 'cappa', L: 'elle', M: 'emme', N: 'enne', O: 'o', P: 'pi', Q: 'cu', R: 'erre', S: 'esse', T: 'ti', U: 'u', V: 'vu', W: 'doppia vu', X: 'ics', Y: 'ipsilon', Z: 'zeta' };

/** Sigle e nomi da dire a modo. Chiave = parola esatta (maiuscole comprese), senza punteggiatura. Valore = come si pronuncia. */
export const DEFAULT_LEXICON = {
  // sigle lette come parola
  ASL: 'asl', IRPEF: 'irpef', INPS: 'inps', INAIL: 'inail', IVA: 'iva', TILO: 'tilo', ISEE: 'isee', FIFA: 'fifa', NAF: 'naf', SEM: 'sem', LAMal: 'la mal', LAINS: 'la ins', LAA: 'elle a a',
  // sigle sillabate (anche quelle che la regola generale sillaberebbe: qui l'eccezione è esplicita)
  AVS: 'a vu esse', LPP: 'elle pi pi', AI: 'a i', AD: 'a di', UE: 'u e', CCT: 'ci ci ti', AFC: 'a effe ci', UFAS: 'ufas', SUVA: 'suva',
  // abbreviazioni con il punto DENTRO la parola (quelle col punto finale sono in abbreviations.mjs)
  'Dott.ssa': 'dottoressa', 'Dr.ssa': 'dottoressa', 'Sig.ra': 'signora',
  // valuta
  CHF: 'franchi', Fr: 'franchi', 'Fr.': 'franchi', '€': 'euro', EUR: 'euro',
  // luoghi e nomi difficili (accento tonico esplicito dove l'italiano lo sbaglia)
  Chiasso: 'Chiàsso', Brogeda: 'Brògeda', Gaggiolo: 'Gaggiòlo', Stabio: 'Stàbio', Losone: 'Losòne', Mendrisio: 'Mendrìsio', Bizzarone: 'Bizzaròne', Novazzano: 'Novazzàno', Clivio: 'Clìvio', Cantello: 'Cantèllo', Tresa: 'Trèsa', Bellinzona: 'Bellinzòna', Lugano: 'Lugàno', Locarno: 'Locàrno', Biasca: 'Biàsca', Giubiasco: 'Giubiàsco', Mendrisiotto: 'Mendrisiòtto', Sottoceneri: 'Sottocèneri', Sopraceneri: 'Sopracèneri', Vezia: 'Vèzia', Balerna: 'Balèrna', Coldrerio: 'Coldrèrio', Maslianico: 'Maslianìco', Ligornetto: 'Ligornètto', Genestrerio: 'Genestrèrio',
  Compliance: 'complàiens', Officer: 'òffiser', Customer: 'càstomer', Service: 'sèrvis', Transport: 'tràsport', Specialist: 'spèscialist', Wealth: 'uèlth', Management: 'mànagiment', Global: 'glòbal',
};
const ACRONYM_RE = /^\p{Lu}{2,6}$/u;

// ---------- numeri ----------
/** Cardinale italiano 0 … 999.999.999 (interi). «ventuno», «centotré», «milleduecento», «un milione». */
export function numberToWords(n) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`numberToWords: intero non negativo atteso, ricevuto ${n}`);
  if (n >= 1e9) throw new RangeError('numberToWords: oltre 999.999.999 non supportato');
  if (n < 20) return UNITS[n];
  if (n < 100) {
    const t = Math.floor(n / 10); const u = n % 10; let w = TENS[t];
    if (u === 0) return w;
    if (u === 1 || u === 8) w = w.slice(0, -1);
    return w + (u === 3 ? 'tré' : UNITS[u]);
  }
  if (n < 1000) {
    const c = Math.floor(n / 100); const r = n % 100;
    const head = c === 1 ? 'cento' : `${UNITS[c]}cento`;
    if (r === 0) return head;
    const tail = numberToWords(r);
    return (r >= 80 && r < 90 ? head.slice(0, -1) : head) + tail;
  }
  if (n < 1e6) {
    const k = Math.floor(n / 1000); const r = n % 1000;
    const head = k === 1 ? 'mille' : `${numberToWords(k)}mila`;
    return r === 0 ? head : head + numberToWords(r);
  }
  const m = Math.floor(n / 1e6); const r = n % 1e6;
  const head = m === 1 ? 'un milione' : `${numberToWords(m)} milioni`;
  return r === 0 ? head : `${head} ${numberToWords(r)}`;
}

function decimalWords(intStr, fracStr) {
  const frac = fracStr.length <= 2 && fracStr.length > 0 && !/^0/u.test(fracStr) ? numberToWords(Number(fracStr)) : fracStr.split('').map((d) => UNITS[Number(d)]).join(' ');
  return `${numberToWords(Number(intStr))} virgola ${frac}`;
}
const stripSep = (s) => s.replace(/[.'’\u00a0\u202f ]/gu, '');

/** Core (senza punteggiatura ai bordi) → parlato; null se non è un numero/ora/percentuale. */
function numericCore(core, ctx) {
  let m;
  if ((m = /^(\d{1,2}):(\d{2})$/u.exec(core))) {
    const h = Number(m[1]); const mi = Number(m[2]);
    if (h > 24 || mi > 59) return null;
    return mi === 0 ? numberToWords(h) : `${numberToWords(h)} e ${numberToWords(mi)}`;
  }
  if ((m = /^(.+?)\s?%$/u.exec(core))) { const inner = numericCore(m[1], ctx); return inner === null ? null : `${inner} per cento`; }
  if ((m = /^(\d+)[°º]$/u.exec(core))) return ORDINALS[Number(m[1])] ?? `${numberToWords(Number(m[1]))}esimo`;
  if ((m = /^(\d{1,3}(?:[.'’]\d{3})+),(\d+)$/u.exec(core))) return decimalWords(stripSep(m[1]), m[2]);
  if ((m = /^(\d{1,3}(?:[.'’]\d{3})+)$/u.exec(core))) return numberToWords(Number(stripSep(m[1])));
  if ((m = /^(\d+),(\d+)$/u.exec(core))) return decimalWords(m[1], m[2]);
  if ((m = /^(\d+)\.(\d{1,2})$/u.exec(core))) return decimalWords(m[1], m[2]); // 5.3 → decimale all'inglese
  if ((m = /^(\d+)$/u.exec(core))) {
    const v = Number(m[1]);
    if (ctx?.day && v >= 1 && v <= 31) return v === 1 ? 'primo' : numberToWords(v);
    return numberToWords(v);
  }
  if ((m = /^(\d+)[-–](\d+)$/u.exec(core))) return `${numberToWords(Number(m[1]))} ${numberToWords(Number(m[2]))}`;
  return null;
}

// ---------- parole ----------
const LEAD = /^[«"“„'‘(\[]+/u; const TRAIL = /[.,;:!?…»"”'’)\]]+$/u;
function splitPunct(word) {
  const lead = (LEAD.exec(word) ?? [''])[0]; let rest = word.slice(lead.length);
  const trail = (TRAIL.exec(rest) ?? [''])[0]; rest = rest.slice(0, rest.length - trail.length);
  return { lead, core: rest, trail };
}
function spellAcronym(core, sep) { return [...core].map((c) => LETTERS[c] ?? c.toLowerCase()).join(sep); }

function wordCore(core, opts, ctx) {
  const lex = opts.lexicon;
  const el = /^(\p{L}{1,5}['’])(\d.*|\p{Lu}{2,6})$/u.exec(core); // l'80% → l' + ottanta per cento; dell'AVS → dell' + a vu esse
  if (el && !Object.hasOwn(lex, core)) return `${el[1]}${wordCore(el[2], opts, ctx)}`.replace(/(['’])\s+/u, '$1');
  if (Object.hasOwn(lex, core)) return lex[core];
  const num = numericCore(core, ctx);
  if (num !== null) return num;
  if (/^\p{Lu}$/u.test(core) && ctx?.afterPermesso) return LETTERS[core] ?? core; // «permesso G» → «gi»
  if (core.includes('-') && !/^\d/u.test(core)) return core.split('-').filter(Boolean).map((p) => wordCore(p, opts, ctx)).join(' ');
  if (core.includes('/')) return core.split('/').filter(Boolean).map((p) => wordCore(p, opts, ctx)).join(', ');
  if (ACRONYM_RE.test(core)) return spellAcronym(core, opts.acronymSeparator);
  if (/\d/u.test(core)) return core.replace(/\d+/gu, (d) => numberToWords(Number(d))); // 5G, 3a… fallback leggibile
  if (core === '&') return 'e';
  if (core === '+') return 'più';
  return core;
}

/**
 * @param {string} text testo mostrato (come nei sottotitoli)
 * @param {{ lexicon?: Record<string,string>, acronymSeparator?: string }} [opts]
 * @returns {{ spoken: string, shownWords: string[], tokens: { spoken: string, shownIndex: number }[] }}
 */
export function toSpeech(text, opts = {}) {
  const o = { lexicon: { ...DEFAULT_LEXICON, ...(opts.lexicon ?? {}) }, acronymSeparator: opts.acronymSeparator ?? ' ' };
  const shownWords = String(text).trim().split(/\s+/u).filter(Boolean);
  const tokens = [];
  const push = (spokenStr, shownIndex, lead = '', trail = '') => {
    const parts = spokenStr.split(/\s+/u).filter(Boolean);
    parts.forEach((p, i) => tokens.push({ spoken: `${i === 0 ? lead : ''}${p}${i === parts.length - 1 ? trail : ''}`, shownIndex }));
    if (!parts.length && (lead || trail)) tokens.push({ spoken: `${lead}${trail}`, shownIndex });
  };
  for (let i = 0; i < shownWords.length; i++) {
    const { lead, core, trail } = splitPunct(shownWords[i]);
    const prev = i > 0 ? splitPunct(shownWords[i - 1]).core.toLowerCase() : '';
    const next = i + 1 < shownWords.length ? splitPunct(shownWords[i + 1]) : null;
    // «CHF 5'000» → «cinquemila franchi»
    if ((core === 'CHF' || core === 'Fr' || core === 'fr') && next && numericCore(next.core, {}) !== null && !/%$/u.test(next.core)) {
      push(numericCore(next.core, {}), i + 1, lead, '');
      push('franchi', i, '', next.trail);
      i += 1; continue;
    }
    // abbreviazione col punto: «St. Moritz» → «San Moritz». Il punto non chiude la frase (niente pausa né intonazione di fine frase)
    const abbrKey = trail.startsWith('.') && !Object.hasOwn(o.lexicon, `${core}.`) ? abbreviationKey(`${core}.`) : null;
    if (abbrKey && (abbrKey !== 'n' || (next !== null && /^\d/u.test(next.core)))) {
      const word = ABBREVIATIONS[abbrKey];
      push(/^\p{Lu}/u.test(core) ? `${word[0].toUpperCase()}${word.slice(1)}` : word, i, lead, trail.slice(1));
      continue;
    }
    const ctx = { day: next !== null && MONTHS.includes(next.core.toLowerCase()), afterPermesso: prev === 'permesso' || prev === 'permessi' };
    push(core === '' ? '' : wordCore(core, o, ctx), i, lead, trail);
  }
  return { spoken: tokens.map((t) => t.spoken).join(' '), shownWords, tokens };
}

/** Parlato di più scene: un oggetto per scena con la sua mappa. */
export function toSpeechMany(texts, opts) { return texts.map((t) => toSpeech(t, opts)); }

/** Numero di parole PARLATE (per i ritmi in parole/minuto). */
export function spokenWordCount(spoken) { return String(spoken).split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w)).length; }
