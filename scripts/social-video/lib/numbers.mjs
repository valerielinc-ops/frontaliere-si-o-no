// Numeri del parlato: lettura equivalente di tutte le grafie e confronto copione ↔ trascrizione.
//
// «64 mila» = «64.000» = «64000» = «sessantaquattromila» = «sessantaquattro mila»;
// «1,1» = «1.1» = «uno virgola uno»; «1,5 milioni» = «uno virgola cinque milioni»; «80%» = «80» (+ «per cento»);
// «18:00» = «18» = «diciotto»; «18:30» = «diciotto e trenta».
// «articolo 1, comma 175» (copione): la trascrizione può scrivere «1,175» (il «comma» di legge sentito come virgola): vale per ENTRAMBI i numeri.
// Il valore è una stringa canonica («64000», «1.1», «18:30»): due grafie sono la stessa se il valore coincide.
// Nessuna rete e nessuna dipendenza: funzioni pure, provate nei test (andata e ritorno con `numberToWords` di speech-it.mjs).

const ATOMS = {
  zero: 0, un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12,
  tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, trenta: 30, quaranta: 40,
  cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90,
  // decine elise davanti a «uno»/«otto»: ventuno, trentotto
  vent: 20, trent: 30, quarant: 40, cinquant: 50, sessant: 60, settant: 70, ottant: 80, novant: 90,
};
const HUNDREDS = new Set(['cento', 'cent']); // «cent» davanti a «otto…» e «un…»: centotto, centottanta, centuno
const SCALES = { mille: 1e3, mila: 1e3, milione: 1e6, milioni: 1e6, miliardo: 1e9, miliardi: 1e9 };
const ELIDED_TENS = new Set(['vent', 'trent', 'quarant', 'cinquant', 'sessant', 'settant', 'ottant', 'novant']);
/** «uno», «un», «una», «sei» sono anche articolo e verbo: da soli non valgono come numero (nella trascrizione solo come ipotesi debole) */
const AMBIGUOUS = new Set(['un', 'uno', 'una', 'sei']);
const ALL = [...Object.keys(ATOMS), ...HUNDREDS, ...Object.keys(SCALES)].sort((a, b) => b.length - a.length);

const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase();

/** Scompone una parola intera in atomi numerici («sessantaquattromila» → sessanta, quattro, mila), altrimenti null. */
function atomsOf(word) {
  const go = (rest) => {
    if (!rest) return [];
    for (const a of ALL) {
      if (!rest.startsWith(a)) continue;
      const tail = rest.slice(a.length);
      if (ELIDED_TENS.has(a) && !/^(?:un|uno|otto)/u.test(tail)) continue; // «vent» da solo non è un numero
      if (a === 'cent' && !/^(?:ott|un)/u.test(tail)) continue; // «cent» è «cento» elisa davanti a «otto…»/«un…»
      const r = go(tail);
      if (r) return [a, ...r];
    }
    return null;
  };
  return word ? go(word) : null;
}

const kindOf = (a) => (HUNDREDS.has(a) ? 'hundred' : a in SCALES ? 'scale' : ATOMS[a] >= 20 ? 'tens' : ATOMS[a] >= 10 ? 'teen' : 'unit');

/** Valore di una sequenza di atomi, o null se la grammatica dei numeri italiani non regge («duemille», «tre quattro»). */
function valueOfAtoms(atoms) {
  let total = 0; let cur = 0; let lastScale = Infinity; let prev = 'none';
  for (const a of atoms) {
    const k = kindOf(a);
    if (k === 'unit') {
      if (!['none', 'tens', 'hundred', 'scale'].includes(prev) || (a === 'zero' && atoms.length > 1)) return null;
      cur += ATOMS[a];
    } else if (k === 'teen' || k === 'tens') {
      if (!['none', 'hundred', 'scale'].includes(prev)) return null;
      cur += ATOMS[a];
    } else if (k === 'hundred') {
      if (!(prev === 'none' || prev === 'scale' || (prev === 'unit' && cur >= 2 && cur <= 9))) return null;
      cur = (cur || 1) * 100;
    } else {
      const sc = SCALES[a];
      if (sc >= lastScale) return null;
      if (a === 'mille' ? cur !== 0 : ((a === 'mila' || a === 'milioni' || a === 'miliardi') && cur === 0)) return null;
      total += (cur || 1) * sc; cur = 0; lastScale = sc;
    }
    prev = k;
  }
  return total + cur;
}

/** Valore canonico di un numero (stringa): interi senza zeri inutili, decimali senza zeri finali. */
const canon = (n) => (Number.isFinite(n) ? (Math.round(n * 1e9) / 1e9).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 9 }) : null);
/** «2.3» × 1e9 → «2300000000», senza errori di virgola mobile. */
function mulScale(valueStr, scale) {
  const [i, f = ''] = String(valueStr).split('.');
  const big = BigInt(i + f) * BigInt(scale);
  const den = 10n ** BigInt(f.length);
  const q = big / den; const r = big % den;
  return r === 0n ? q.toString() : `${q}.${r.toString().padStart(f.length, '0').replace(/0+$/u, '')}`;
}

/** Parole di un token da pulire: minuscolo, senza accenti, senza punteggiatura ai bordi. */
function clean(tok) {
  return fold(tok).replace(/^[("«“'‘[]+/u, '').replace(/[)"»”'’.,;:!?\]…]+$/u, '');
}

/** «l'80», «dell'1,1», «all'8», «dell'uno» → «80», «1,1», «8», «uno»: l'elisione davanti a un numero non ne fa parte. */
const stripElision = (t) => {
  const d = t.replace(/^\p{L}{1,5}['’](?=\d)/u, '');
  if (d !== t) return d;
  // «dell'uno», «all'otto», «l'ottanta»: l'elisione davanti a un numero scritto a parole
  const m = /^\p{L}{1,5}['’](\p{L}+)$/u.exec(t);
  return m && atomsOf(fold(m[1])) ? m[1] : t;
};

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
 * Cifre dopo «virgola», a partire da `k`: cifre scritte («5», «25»), una parola («cinque», «venticinque») o più cifre-parola
 * («zero cinque», «due tre quattro»). Restituisce { digits, end } (end = ultimo indice usato) o null.
 */
function fractionAt(cl, k) {
  if (k >= cl.length) return null;
  if (/^\d+$/u.test(cl[k])) return { digits: cl[k], end: k };
  const first = atomsOf(cl[k]);
  if (!first || first.some((a) => a in SCALES || HUNDREDS.has(a))) return null;
  const single = (a) => a && a.length === 1 && ATOMS[a[0]] <= 9;
  if (!single(first)) { const v = valueOfAtoms(first); return v === null ? null : { digits: String(v), end: k }; }
  let digits = String(ATOMS[first[0]]); let end = k;
  while (end + 1 < cl.length) { const nx = atomsOf(cl[end + 1]); if (!single(nx)) break; digits += String(ATOMS[nx[0]]); end += 1; }
  return { digits, end };
}

/**
 * Numeri citati in una sequenza di parole.
 * @param {string[]} words parole nell'ordine in cui compaiono
 * @param {{ heard?: boolean, ambiguous?: boolean }} [opts] heard: trascrizione (valori alternativi e ore «diciotto e trenta» ammessi);
 *   altrimenti copione (una sola lettura). ambiguous: ammette come ipotesi `weak` «un/uno/una/sei» isolati (solo per ritrovare un numero atteso)
 * @returns {{ values: string[], first: number, last: number, text: string, weak?: boolean }[]}  `first`/`last` sono indici in `words`
 */
export function numberMentions(words, { heard = false, ambiguous = false } = {}) {
  const toks = words.map((w) => String(w));
  // la trascrizione a volte perde l'apostrofo («L80%» per «l'80%»): solo lì la «l» attaccata a una cifra è un'elisione
  const cl = toks.map((w) => { const c = stripElision(clean(w)); return heard ? c.replace(/^l(?=\d)/u, '') : c; });
  const out = [];
  const isScaleWord = (i) => i < toks.length && cl[i] in SCALES && cl[i] !== 'mille';
  const push = (values, first, last, extra = {}) => out.push({ values, first, last, text: toks.slice(first, last + 1).join(' '), ...extra });

  /** «uno virgola cinque [milioni]»: dopo un intero, la parte decimale e l'eventuale scala; null se non c'è «virgola» */
  const withFraction = (intStr, first, last, allowScale = true) => {
    if (cl[last + 1] !== 'virgola') return null;
    const f = fractionAt(cl, last + 2);
    if (!f) return null;
    let value = `${intStr}.${f.digits}`; let end = f.end;
    if (allowScale && isScaleWord(end + 1)) { value = mulScale(value, SCALES[cl[end + 1]]); end += 1; }
    if (value.includes('.')) value = value.replace(/0+$/u, '').replace(/\.$/u, '');
    return { values: [value], first, last: end };
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/[\/°ºª]/u.test(t)) continue; // date «16/12», ordinali «5°»: non sono quantità lette
    const c = cl[i].replace(/%$/u, '');
    // «5-10» → due numeri
    const range = /^(\d[\d.,]*)[-–—](\d[\d.,]*)$/u.exec(c);
    if (range) {
      for (const part of [range[1], range[2]]) { const v = digitValues(part, heard); if (v) push(v, i, i, { text: t }); }
      continue;
    }
    // «64mila» incollato
    const glued = /^(\d+)(mila|milioni|miliardi)$/u.exec(c);
    if (glued) { push([mulScale(glued[1], SCALES[glued[2]])], i, i); continue; }
    const dv = /\d/u.test(c) ? digitValues(c, heard) : null;
    if (dv) {
      let last = i; let vals = dv;
      const fr = /^\d+$/u.test(dv[0]) ? withFraction(dv[0], i, i) : null;
      if (fr) { push(fr.values, i, fr.last); i = fr.last; continue; }
      if (isScaleWord(i + 1) && vals.every((v) => /^\d+(?:\.\d+)?$/u.test(v))) { const sc = SCALES[cl[i + 1]]; vals = vals.map((v) => mulScale(v, sc)); last = i + 1; }
      push(vals, i, last);
      i = last;
      continue;
    }
    if (/\d/u.test(c)) continue; // lettere e cifre mescolate («M5», «A2»): non è un numero detto
    // numero scritto a parole, anche su più parole («sessantaquattro mila», «duemila trecento», «uno virgola cinque milioni»)
    const atoms = atomsOf(c);
    if (!atoms) continue;
    let j = i; let all = [...atoms];
    while (j + 1 < toks.length) {
      const nx = atomsOf(cl[j + 1]);
      if (!nx) break;
      const lastKind = kindOf(all[all.length - 1]);
      const nextIsScale = nx.length === 1 && nx[0] in SCALES;
      // un'altra parola continua il numero dopo una scala o dopo le centinaia («duemila trecento»), o se è la scala («sessantaquattro mila»)
      if (!(nextIsScale || lastKind === 'scale' || lastKind === 'hundred') || valueOfAtoms([...all, ...nx]) === null) break;
      all = [...all, ...nx]; j += 1;
    }
    const v = valueOfAtoms(all);
    if (v === null) continue;
    if (all.length === 1 && HUNDREDS.has(all[0]) && i > 0 && cl[i - 1] === 'per') continue; // «per cento»
    const noScale = !all.some((a) => a in SCALES);
    const fr = withFraction(String(v), i, j, noScale);
    if (fr) { push(fr.values, i, fr.last); i = fr.last; continue; }
    if (all.length === 1 && AMBIGUOUS.has(all[0])) {
      // articolo/verbo: non è una quantità; nella trascrizione resta come ipotesi debole per ritrovare un numero atteso
      if (ambiguous) push([canon(v)], i, j, { weak: true });
      continue;
    }
    push([canon(v)], i, j);
    i = j;
  }

  // copione: «N, comma M» / «N comma M» (riferimento di legge): i due numeri sono una coppia, che la trascrizione può fondere in «N,M»
  if (!heard) {
    const base = [...out].sort((x, y) => x.first - y.first);
    for (let k = 0; k + 1 < base.length; k++) {
      const a = base[k]; const b = base[k + 1];
      if (b.first === a.last + 2 && cl[a.last + 1] === 'comma' && !a.weak && !b.weak) { a.comma = { role: 'first', other: b.values }; b.comma = { role: 'second', other: a.values }; }
    }
  }

  // trascrizione: «diciotto e trenta» = ore 18:30 (in più, senza togliere i due numeri)
  if (heard) {
    const base = [...out].sort((x, y) => x.first - y.first); // anche «uno»/«sei» deboli: «uno e trenta» = 1:30
    for (let k = 0; k + 1 < base.length; k++) {
      const a = base[k]; const b = base[k + 1];
      if (b.first === a.last + 2 && cl[a.last + 1] === 'e' && /^\d{1,2}$/u.test(a.values[0]) && Number(a.values[0]) <= 24 && /^\d{1,2}$/u.test(b.values[0]) && Number(b.values[0]) >= 1 && Number(b.values[0]) <= 59) {
        out.push({ values: [`${Number(a.values[0])}:${b.values[0].padStart(2, '0')}`], first: a.first, last: b.last, text: toks.slice(a.first, b.last + 1).join(' ') });
      }
    }
    // decimale spezzato in due parole: «1,» + «1%» = «1,1%», «64,» + «000» = «64,000» (in più, senza togliere i due numeri).
    // Con «%», «per cento» o una scala dopo è una lettura sicura; altrimenti («5, 10») è solo un'ipotesi debole per ritrovare un atteso.
    for (let i = 0; i + 1 < toks.length; i++) {
      const a = /^(\d{1,3}),$/u.exec(fold(toks[i]).replace(/^(?:\p{L}{1,5}['’]|l)(?=\d)/u, ''));
      const b = a && /^(\d+)(%?)[.,;:!?]*$/u.exec(toks[i + 1]);
      if (!b) continue;
      const scale = !b[2] && isScaleWord(i + 2) ? SCALES[cl[i + 2]] : null;
      const strong = Boolean(b[2] || scale || (cl[i + 2] === 'per' && cl[i + 3] === 'cento'));
      if (!strong && !ambiguous) continue;
      const alts = [canon(Number(`${a[1]}.${b[1]}`)), ...(b[1].length === 3 ? [canon(Number(a[1] + b[1]))] : [])];
      push(scale ? alts.map((v) => mulScale(v, scale)) : alts, i, scale ? i + 2 : i + 1, strong ? {} : { weak: true });
    }
    // «1,175» scritto per «1, comma 175»: sul numero sentito resta la coppia (`commaPair`), che `matchNumbers` usa SOLO per una coppia
    // «N comma M» del copione. Il valore decimale «1,175» non cambia e nessun numero in più compare nell'elenco.
    for (const m of out) {
      if (m.first !== m.last || m.weak) continue;
      const p = /^(\d{1,3})[.,](\d{1,4})$/u.exec(cl[m.first]);
      if (p && !/[\/°ºª]/u.test(toks[m.first])) m.commaPair = { first: [canon(Number(p[1]))], second: [canon(Number(p[2]))] };
    }
    out.sort((x, y) => x.first - y.first || y.last - x.last);
  }
  return out;
}

/**
 * Abbina i numeri attesi a quelli sentiti, in ordine (sottosequenza massima). Un numero atteso è ritrovato se almeno
 * uno dei valori sentiti coincide con il suo e, quando entrambi hanno un tempo, cade entro `tolerance` secondi.
 * @returns {number[]} per ogni atteso l'indice del sentito abbinato, -1 se manca
 */
export function matchNumbers(expected, heard, { tolerance = 2.5 } = {}) {
  // un sentito «N,M» (il «comma» di legge sentito come virgola) vale per N e per M solo se il copione dice «N comma M» (stessa coppia, stesso ruolo):
  // internamente diventa due sentiti con lo stesso tempo, e l'esito resta un indice del sentito originale
  const hv = [];
  heard.forEach((h, orig) => {
    hv.push({ ...h, orig });
    if (h.commaPair) { hv.push({ values: h.commaPair.first, start: h.start, role: 'first', other: h.commaPair.second, orig }); hv.push({ values: h.commaPair.second, start: h.start, role: 'second', other: h.commaPair.first, orig }); }
  });
  const n = expected.length; const m = hv.length;
  // con i tempi (secondi) un numero sentito vale solo vicino a dove il copione lo dice: lo stesso valore detto altrove non lo copre
  const near = (e, h) => !(Number.isFinite(e.start) && Number.isFinite(h.start)) || Math.abs(e.start - h.start) <= tolerance;
  const viaCommaOk = (e, h) => !h.role || Boolean(e.comma && e.comma.role === h.role && e.comma.other.some((v) => h.other.includes(v)));
  const same = (e, h) => near(e, h) && viaCommaOk(e, h) && e.values.some((v) => h.values.includes(v));
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1], same(expected[i], hv[j]) ? dp[i + 1][j + 1] + 1 : 0);
    }
  }
  const res = new Array(n).fill(-1);
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (same(expected[i], hv[j]) && dp[i][j] === dp[i + 1][j + 1] + 1) { res[i] = hv[j].orig; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return res;
}
