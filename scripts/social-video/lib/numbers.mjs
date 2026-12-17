// Numeri del parlato: lettura equivalente di tutte le grafie e confronto copione ↔ trascrizione.
//
// «64 mila» = «64.000» = «64000» = «sessantaquattromila» = «sessantaquattro mila»;
// «1,1» = «1.1» = «uno virgola uno»; «80%» = «80» (+ «per cento»); «18:00» = «18» = «diciotto».
// Il valore è una stringa canonica («64000», «1.1», «18:30»): due grafie sono la stessa se il valore coincide.
// Nessuna rete e nessuna dipendenza: funzioni pure, provate nei test.

const ATOMS = {
  zero: 0, un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12,
  tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, trenta: 30, quaranta: 40,
  cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90,
  // decine elise davanti a «uno»/«otto»: ventuno, trentotto
  vent: 20, trent: 30, quarant: 40, cinquant: 50, sessant: 60, settant: 70, ottant: 80, novant: 90,
};
const HUNDRED = 'cento';
const SCALES = { mille: 1e3, mila: 1e3, milione: 1e6, milioni: 1e6, miliardo: 1e9, miliardi: 1e9 };
const ELIDED = new Set(['vent', 'trent', 'quarant', 'cinquant', 'sessant', 'settant', 'ottant', 'novant']);
/** «uno», «un», «una», «sei» sono anche articolo e verbo: da soli non valgono come numero */
const AMBIGUOUS = new Set(['un', 'uno', 'una', 'sei']);
const ALL = [...Object.keys(ATOMS), HUNDRED, ...Object.keys(SCALES)].sort((a, b) => b.length - a.length);

const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase();

/** Scompone una parola intera in atomi numerici («sessantaquattromila» → sessanta, quattro, mila), altrimenti null. */
function atomsOf(word) {
  const go = (rest) => {
    if (!rest) return [];
    for (const a of ALL) {
      if (!rest.startsWith(a)) continue;
      const tail = rest.slice(a.length);
      if (ELIDED.has(a) && !/^(?:un|uno|otto)/u.test(tail)) continue; // «vent» da solo non è un numero
      const r = go(tail);
      if (r) return [a, ...r];
    }
    return null;
  };
  return word ? go(word) : null;
}

/** Valore di una sequenza di atomi, o null se la grammatica non regge. */
function valueOfAtoms(atoms) {
  let total = 0; let cur = 0; let lastScale = Infinity;
  for (const a of atoms) {
    if (a === HUNDRED) cur = (cur || 1) * 100;
    else if (a in SCALES) {
      const sc = SCALES[a];
      if (sc >= lastScale) return null;
      if ((a === 'mila' || a === 'milioni' || a === 'miliardi') && cur === 0) return null;
      total += (cur || 1) * sc; cur = 0; lastScale = sc;
    } else cur += ATOMS[a];
  }
  return total + cur;
}

const canon = (n) => (Number.isFinite(n) ? (Math.round(n * 1e9) / 1e9).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 9 }) : null);

/** Parole di un token da pulire: minuscolo, senza accenti, senza punteggiatura ai bordi. */
function clean(tok) {
  return fold(tok).replace(/^[("«“'‘[]+/u, '').replace(/[)"»”'’.,;:!?\]…]+$/u, '');
}

/** «l'80», «dell'1,1», «all'8» → «80», «1,1», «8»: l'elisione davanti a una cifra non fa parte del numero. */
const stripElision = (t) => t.replace(/^\p{L}{1,5}['’](?=\d)/u, '');

/** Valori possibili di un token fatto di cifre. `heard`: la trascrizione ammette anche le letture alternative con la virgola all'inglese («64,000») e le ore con il punto («18.30»). */
function digitValues(raw, heard) {
  let t = stripElision(raw).replace(/%$/u, '');
  if (!/^\d[\d.,:'’\u00a0]*$/u.test(t) || /[.,:'’\u00a0]$/u.test(t)) return null;
  const out = [];
  let m = /^(\d{1,2}):(\d{2})$/u.exec(t);
  if (m) return Number(m[2]) === 0 ? [canon(Number(m[1]))] : [`${Number(m[1])}:${m[2]}`];
  if (/^\d{1,3}(?:[.'’\u00a0]\d{3})+$/u.test(t)) {
    out.push(canon(Number(t.replace(/[.'’\u00a0]/gu, ''))));
    return out;
  }
  m = /^(\d+)[.,](\d+)$/u.exec(t);
  if (m) {
    out.push(canon(Number(`${m[1]}.${m[2]}`)));
    if (heard && /^\d{1,3}$/u.test(m[1]) && m[2].length === 3 && t.includes(',')) out.push(canon(Number(m[1] + m[2]))); // «1,100» all'inglese
    if (heard && /^\d{1,2}\.\d{2}$/u.test(t) && Number(m[1]) <= 24 && Number(m[2]) < 60) out.push(`${Number(m[1])}:${m[2]}`); // «18.30» = ore 18:30
    return out;
  }
  if (/^\d+$/u.test(t)) return [canon(Number(t))];
  return null;
}

/**
 * Numeri citati in una sequenza di parole.
 * @param {string[]} words parole nell'ordine in cui compaiono
 * @param {{ heard?: boolean }} [opts] heard: trascrizione (valori alternativi ammessi); altrimenti copione (una sola lettura)
 * @returns {{ values: string[], first: number, last: number, text: string }[]}  `first`/`last` sono indici in `words`
 */
export function numberMentions(words, { heard = false } = {}) {
  const toks = words.map((w) => String(w));
  const cl = toks.map((w) => stripElision(clean(w)));
  const out = [];
  const isScaleWord = (i) => i < toks.length && cl[i] in SCALES && cl[i] !== 'mille';

  /** estende un numero già letto con una parola di scala che lo segue: «64 mila», «2 milioni» */
  const withScale = (values, from, to) => {
    let last = to;
    let vals = values;
    if (isScaleWord(last + 1) && vals.length && vals.every((v) => /^\d+(?:\.\d+)?$/u.test(v))) {
      const sc = SCALES[cl[last + 1]];
      vals = vals.map((v) => canon(Number(v) * sc));
      last += 1;
    }
    return { values: vals, first: from, last };
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/[\/°ºª]/u.test(t)) continue; // date «16/12», ordinali «5°»: non sono quantità lette
    let c = cl[i].replace(/%$/u, '');
    // «5-10» → due numeri
    const range = /^(\d[\d.,]*)[-–—](\d[\d.,]*)$/u.exec(c);
    if (range) {
      for (const part of [range[1], range[2]]) { const v = digitValues(part, heard); if (v) out.push({ values: v, first: i, last: i, text: t }); }
      continue;
    }
    // «64mila» incollato
    const glued = /^(\d+)(mila|milioni|miliardi)$/u.exec(c);
    if (glued) { out.push({ values: [canon(Number(glued[1]) * SCALES[glued[2]])], first: i, last: i, text: t }); continue; }
    const dv = /\d/u.test(c) ? digitValues(c, heard) : null;
    if (dv) {
      const m = withScale(dv, i, i);
      out.push({ ...m, text: toks.slice(m.first, m.last + 1).join(' ') });
      i = m.last;
      continue;
    }
    if (/\d/u.test(c)) continue; // lettere e cifre mescolate («M5», «A2»): non è un numero detto
    // numero scritto a parole, anche su più parole («sessantaquattro mila», «uno virgola uno»)
    const atoms = atomsOf(c);
    if (!atoms) continue;
    let j = i; let all = [...atoms];
    // continua con «mila»/«milioni» o con il resto dopo una scala
    while (j + 1 < toks.length) {
      const nx = atomsOf(cl[j + 1]);
      if (!nx) break;
      const lastIsScale = all[all.length - 1] in SCALES;
      const nextIsScale = nx.length === 1 && nx[0] in SCALES;
      if (!(nextIsScale || lastIsScale) || valueOfAtoms([...all, ...nx]) === null) break;
      all = [...all, ...nx]; j += 1;
    }
    const v = valueOfAtoms(all);
    if (v === null) continue;
    if (all.length === 1 && AMBIGUOUS.has(all[0])) {
      // «uno virgola uno»: l'articolo/verbo diventa numero solo accanto a «virgola»
      if (!(cl[j + 1] === 'virgola' || (i > 0 && cl[i - 1] === 'virgola'))) continue;
    }
    if (all.length === 1 && all[0] === HUNDRED && i > 0 && cl[i - 1] === 'per') continue; // «per cento»
    out.push({ values: [canon(v)], first: i, last: j, text: toks.slice(i, j + 1).join(' ') });
    i = j;
  }

  // «uno virgola uno», «3 virgola 5»: l'intero, «virgola», le cifre
  for (let k = 0; k < out.length - 1; k++) {
    const a = out[k]; const b = out[k + 1];
    if (b.first === a.last + 2 && cl[a.last + 1] === 'virgola' && /^\d+$/u.test(a.values[0])) {
      const frac = /^\d+$/u.test(b.values[0]) ? b.values[0] : null;
      if (frac === null) continue;
      // «zero cinque» sono cifre separate: dopo una virgola le parole numeriche formano la parte decimale
      out.splice(k, 2, { values: [canon(Number(`${a.values[0]}.${frac}`))], first: a.first, last: b.last, text: toks.slice(a.first, b.last + 1).join(' ') });
      k--;
    }
  }
  // un numero ambiguo isolato («un», «sei») che non si è fuso con «virgola» non è una quantità
  return out.filter((m) => !(m.first === m.last && AMBIGUOUS.has(cl[m.first])));
}

/**
 * Abbina i numeri attesi a quelli sentiti, in ordine (sottosequenza massima). Un numero atteso è ritrovato se almeno
 * uno dei valori sentiti coincide con il suo e, quando entrambi hanno un tempo, cade entro `tolerance` secondi.
 * @returns {number[]} per ogni atteso l'indice del sentito abbinato, -1 se manca
 */
export function matchNumbers(expected, heard, { tolerance = 2.5 } = {}) {
  const n = expected.length; const m = heard.length;
  // con i tempi (secondi) un numero sentito vale solo vicino a dove il copione lo dice: lo stesso valore detto altrove non lo copre
  const near = (e, h) => !(Number.isFinite(e.start) && Number.isFinite(h.start)) || Math.abs(e.start - h.start) <= tolerance;
  const same = (e, h) => near(e, h) && e.values.some((v) => h.values.includes(v));
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1], same(expected[i], heard[j]) ? dp[i + 1][j + 1] + 1 : 0);
    }
  }
  const res = new Array(n).fill(-1);
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (same(expected[i], heard[j]) && dp[i][j] === dp[i + 1][j + 1] + 1) { res[i] = j; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return res;
}
