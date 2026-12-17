// Allinea le parole del COPIONE ai tempi della voce.
//
// Il testo parlato è noto: dai tempi (del provider TTS, oppure di una
// trascrizione Parakeet) servono solo i secondi. Si fa un allineamento di
// sequenze fra le parole del copione e quelle «con tempo», poi si ancora
// l'inizio/fine di ogni tratto di parlato alle pause reali (silencedetect):
// la trascrizione perde o fonde parole proprio dove il parlato parte a freddo.

/** Spezza il parlato in parole (come le vede il sottotitolo). */
export function tokenize(text) {
  return String(text).trim().split(/\s+/u).filter(Boolean);
}

/** Forma confrontabile: NFC, minuscolo, solo lettere/cifre (toglie ’ . , % ecc.). */
const UNITS = { zero: 0, uno: 1, un: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20 };
const TENS = { vent: 20, trent: 30, quarant: 40, cinquant: 50, sessant: 60, settant: 70, ottant: 80, novant: 90 };
/** «ventitré», «trentaquattro», «cinque» → numero; altrimenti null. */
export function italianNumber(word) {
  const w = String(word).normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase();
  if (w in UNITS) return UNITS[w];
  const m = /^(vent|trent|quarant|cinquant|sessant|settant|ottant|novant)(?:a|i)?(uno|un|due|tre|quattro|cinque|sei|sette|otto|nove)?$/u.exec(w);
  if (!m) return null;
  return TENS[m[1]] + (m[2] ? UNITS[m[2]] : 0);
}
/** Forma di confronto: minuscolo, solo lettere/cifre, e i numeri scritti a parole diventano cifre (la trascrizione scrive «5», il copione «cinque»). */
export function normToken(w) {
  const base = String(w).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const n = italianNumber(base);
  return n === null ? base : String(n);
}

export function scriptWords(scenes) {
  const out = [];
  scenes.forEach((scene, si) => {
    for (const text of tokenize(scene.say)) out.push({ text, norm: normToken(text), scene: si, idx: out.length });
  });
  return out;
}

export function editDistance(a, b, cap = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Due token «sono la stessa parola» (ASR: refusi di una lettera su parole lunghe). */
export function similar(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const m = Math.min(a.length, b.length);
  if (m >= 8) return editDistance(a, b, 2) <= 2;
  if (m >= 4) return editDistance(a, b, 1) <= 1;
  return false;
}

/** Sottosequenza comune massima (DP O(n·m): n,m ≤ ~250). Ritorna coppie [i, j]. */
export function lcsPairs(A, B, eq = similar) {
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = eq(A[i], B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eq(A[i], B[j]) && dp[i][j] === dp[i + 1][j + 1] + 1) { pairs.push([i, j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Quota di parole del copione ritrovate nella trascrizione (0..1). */
export function transcriptCoverage(scriptNorms, transcriptNorms) {
  if (!scriptNorms.length) return 1;
  return lcsPairs(scriptNorms, transcriptNorms).length / scriptNorms.length;
}

/**
 * @param {{text:string,norm:string,scene:number,idx:number}[]} script
 * @param {{text:string,start:number,end:number}[]} timed  parole con tempo (già nella timeline finale)
 * @param {{ duration: number, silences?: {start:number,end:number}[], snap?: number }} opts
 */
export function alignWords(script, timed, { duration, silences = [], snap = 0.4 }) {
  const T = timed.filter((w) => normToken(w.text));
  const pairs = lcsPairs(script.map((w) => w.norm), T.map((w) => normToken(w.text)));
  const res = new Array(script.length).fill(null);
  for (const [i, j] of pairs) res[i] = { start: T[j].start, end: T[j].end, how: 'match' };

  // parole senza tempo: ripartite per lunghezza fra i vicini noti
  for (let i = 0; i < res.length;) {
    if (res[i]) { i++; continue; }
    let j = i;
    while (j < res.length && !res[j]) j++;
    const a = i > 0 ? res[i - 1].end : (silences[0]?.start === 0 ? silences[0].end : 0);
    const b = j < res.length ? res[j].start : duration;
    const lens = script.slice(i, j).map((w) => Math.max(1, w.norm.length));
    const tot = lens.reduce((x, y) => x + y, 0);
    let c = a;
    for (let k = i; k < j; k++) {
      const e = c + Math.max(0.05, (b - a)) * lens[k - i] / tot;
      res[k] = { start: c, end: Math.min(e, Math.max(b, c + 0.05)), how: 'interp' };
      c = res[k].end;
    }
    i = j;
  }

  // ancoraggio alle pause: tratti di parlato = complemento delle pause
  const segments = speechSegments(silences, duration);
  for (const [a, b] of segments) {
    const inside = res.map((r, k) => ({ r, k })).filter(({ r }) => (r.start + r.end) / 2 >= a - 0.25 && (r.start + r.end) / 2 <= b + 0.25);
    if (!inside.length) continue;
    const first = inside[0].r, last = inside[inside.length - 1].r;
    if (Math.abs(first.start - a) <= snap) first.start = a;
    if (Math.abs(last.end - b) <= snap) last.end = b;
  }

  // monotonia e durate minime
  let t = 0;
  for (const r of res) {
    r.start = Math.max(r.start, t);
    r.end = Math.max(r.end, r.start + 0.06);
    t = r.start;
  }
  for (let k = 0; k < res.length - 1; k++) res[k].end = Math.min(res[k].end, Math.max(res[k + 1].start, res[k].start + 0.06));
  const last = res[res.length - 1];
  last.end = Math.min(Math.max(last.end, last.start + 0.06), Math.max(duration, last.start + 0.06));

  const words = script.map((w, k) => ({
    text: w.text, scene: w.scene, start: round3(res[k].start), end: round3(res[k].end), how: res[k].how,
  }));
  return {
    words,
    stats: { script: script.length, matched: pairs.length, interpolated: script.length - pairs.length, coverage: script.length ? pairs.length / script.length : 1 },
  };
}

/**
 * Voce con testo PARLATO diverso da quello mostrato («64 mila» → «sessantaquattro mila»): si allineano le parole
 * parlate alla trascrizione e i tempi tornano sulle parole MOSTRATE (i sottotitoli restano con le cifre).
 * @param {{text:string,norm:string,scene:number,idx:number}[]} shown  scriptWords(scenes)
 * @param {{index:number, tokens:{spoken:string, shownIndex:number}[]}[]} speech  una voce per scena (index = scena)
 * @returns {{words: object[], stats: object, spokenNorms: string[]}}  stesso formato di alignWords (parole mostrate)
 */
export function alignSpoken(shown, speech, timed, opts) {
  const items = [];
  const forms = []; // una parola attesa per «gruppo» di parole parlate della stessa parola mostrata: forme valide = mostrata o parlata
  const sceneIds = [...new Set(shown.map((w) => w.scene))];
  for (const sc of sceneIds) {
    const sp = speech.find((x) => x.index === sc);
    if (!sp) throw new Error(`speech: manca la scena ${sc}`);
    const inScene = shown.filter((w) => w.scene === sc);
    const base = inScene[0].idx;
    const seen = new Set();
    let run = null; // gruppo corrente: parole parlate consecutive della stessa parola mostrata
    const flush = () => { if (run) { forms.push({ alts: [...(run.first ? [[normToken(inScene[run.shownIndex].text)]] : []), run.spoken].filter((a) => a.length && a.every(Boolean)), shown: inScene[run.shownIndex].text }); run = null; } };
    for (const tok of sp.tokens) {
      if (tok.shownIndex >= inScene.length) throw new Error(`speech: shownIndex ${tok.shownIndex} fuori dalla scena ${sc} (${inScene.length} parole)`);
      if (!run || run.shownIndex !== tok.shownIndex) { flush(); run = { shownIndex: tok.shownIndex, first: !seen.has(tok.shownIndex), spoken: [] }; }
      seen.add(tok.shownIndex);
      for (const part of String(tok.spoken).split(/\s+/u).filter(Boolean)) {
        const norm = normToken(part);
        if (norm) { items.push({ text: part, norm, scene: sc, shown: base + tok.shownIndex }); run.spoken.push(norm); }
      }
    }
    flush();
    for (let k = 0; k < inScene.length; k++) if (!seen.has(k)) throw new Error(`speech: la parola mostrata «${inScene[k].text}» (scena ${sc}) non ha nessuna parola parlata`);
  }
  const al = alignWords(items, timed, opts);
  const byShown = new Map();
  al.words.forEach((w, k) => {
    const key = items[k].shown;
    const cur = byShown.get(key);
    if (!cur) byShown.set(key, { start: w.start, end: w.end, how: w.how });
    else { cur.start = Math.min(cur.start, w.start); cur.end = Math.max(cur.end, w.end); if (w.how === 'match') cur.how = 'match'; }
  });
  const words = shown.map((w) => { const r = byShown.get(w.idx); return { text: w.text, scene: w.scene, start: r.start, end: r.end, how: r.how }; });
  return { words, stats: al.stats, spokenNorms: items.map((i) => i.norm), forms };
}

export function speechSegments(silences, duration, minSpeech = 0.12) {
  const sil = [...silences].sort((x, y) => x.start - y.start);
  const out = [];
  let cur = 0;
  for (const s of sil) {
    if (s.start - cur >= minSpeech) out.push([cur, s.start]);
    cur = Math.max(cur, s.end);
  }
  if (duration - cur >= minSpeech) out.push([cur, duration]);
  return out;
}

/** Per ogni scena: indici delle parole e tempi (inizio = prima parola, fine = inizio della scena dopo). */
export function sceneBounds(words, sceneCount, duration) {
  const bounds = [];
  for (let s = 0; s < sceneCount; s++) {
    const idx = words.map((w, i) => (w.scene === s ? i : -1)).filter((i) => i >= 0);
    bounds.push({ scene: s, first: idx[0], last: idx[idx.length - 1], wordStart: words[idx[0]].start, wordEnd: words[idx[idx.length - 1]].end });
  }
  return bounds.map((b, s) => ({
    ...b,
    start: s === 0 ? 0 : b.wordStart,
    end: s === sceneCount - 1 ? duration : bounds[s + 1].wordStart,
  }));
}

const round3 = (n) => Math.round(n * 1000) / 1000;
