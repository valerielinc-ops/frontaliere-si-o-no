// Controlli bloccanti del contratto «explainer-v1». Le funzioni di calcolo sono
// PURE (testabili senza rete né Chrome); i «run*» chiamano ffmpeg/HyperFrames.
import { transcriptCoverage, normToken, tokenize, similar } from './align.mjs';
import { matchForms } from './forms-match.mjs';
import { matchNumbers, numberMentions } from './numbers.mjs';
import { endsSentence } from './abbreviations.mjs';
import { CARD } from './scenes.mjs';
import { detectSilences, grayFrames, isFaststart, measureLoudness, probe } from './media.mjs';
import { runHyperframes } from './hf.mjs';
import { CONFIG } from './config.mjs';

const CK = CONFIG.checks;
export const LIMITS = Object.freeze({
  durationSec: { min: CK.durationSec.min, max: CK.durationSec.max },
  width: 1080, height: 1920, fps: 30,
  lufs: { target: CK.lufs.target, tolerance: CK.lufs.tolerance },
  truePeakMaxDb: CK.truePeakMaxDb,
  uniformFrameMaxSec: CK.uniformFrameMaxSec,
  cardStaticMaxSec: CK.cardStaticMaxSec,
  hookWindowSec: CK.hookWindowSec,
  hookStaticMaxSec: CK.hookStaticMaxSec,
  cardBlankMaxSec: CK.cardBlankMaxSec,
  asrMinCoverage: CK.asrMinCoverage,
  flashesPerSecMax: CK.flashesPerSecMax,
});

const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
const mkCheck = (name, ok, detail, extra = {}) => ({ name, ok, detail, ...extra });

export function checkDuration(sec) {
  return durationCheck('durata', sec, LIMITS.durationSec.min, LIMITS.durationSec.max);
}

function durationCheck(name, sec, min, max) {
  return mkCheck(name, sec >= min && sec <= max, `${round(sec, 2)} s (ammessi ${min}-${max})`, { value: sec });
}

export function checkLongTechnicalDuration(sec) {
  const { technicalMin, max } = CONFIG.longProfile.durationSec;
  return durationCheck('durata tecnica long', sec, technicalMin, max);
}

export function checkLongDeliveryDuration(sec) {
  const { min, max } = CONFIG.longProfile.durationSec;
  return durationCheck('durata consegna long', sec, min, max);
}

export function checkFormat(info, faststart, { width = LIMITS.width, height = LIMITS.height } = {}) {
  const v = info.video ?? {}; const a = info.audio ?? {};
  const errs = [];
  if (v.width !== width || v.height !== height) errs.push(`risoluzione ${v.width}x${v.height}`);
  if (Math.abs((v.fps ?? 0) - LIMITS.fps) > 0.01) errs.push(`fps ${v.fps}`);
  if (v.codec !== 'h264') errs.push(`codec video ${v.codec}`);
  if (v.pixFmt !== 'yuv420p') errs.push(`pix_fmt ${v.pixFmt}`);
  if (a.codec !== 'aac') errs.push(`codec audio ${a.codec ?? 'assente'}`);
  if (!faststart) errs.push('manca faststart (moov dopo mdat)');
  return mkCheck('formato', errs.length === 0, errs.length ? errs.join('; ') : `${v.width}x${v.height} ${v.fps} fps h264/aac, faststart`, { errors: errs });
}

export function checkLoudness({ integratedLufs, truePeakDb }) {
  const dI = Math.abs(integratedLufs - LIMITS.lufs.target);
  const ok = dI <= LIMITS.lufs.tolerance && truePeakDb <= LIMITS.truePeakMaxDb;
  return mkCheck('loudness', ok, `${round(integratedLufs, 1)} LUFS (target ${LIMITS.lufs.target} ±${LIMITS.lufs.tolerance}), true peak ${round(truePeakDb, 1)} dBTP (max ${LIMITS.truePeakMaxDb})`, { integratedLufs, truePeakDb });
}

/** Proporzioni dei grafici: l'altezza/lunghezza disegnata deve seguire il dato (a meno del minimo visibile). */
export function checkChartProportions(charts) {
  const errs = [];
  for (const [i, c] of charts.entries()) {
    if (c.kind === 'bars') {
      const [a, b] = c.values; const [sa, sb] = c.sizes;
      const max = Math.max(a, b);
      if (!max) continue;
      for (const [v, s] of [[a, sa], [b, sb]]) {
        const expected = Math.max(c.min ?? 0, Math.round((Math.max(sa, sb) * v) / max));
        const exact = (Math.max(sa, sb) * v) / max;
        if (exact >= (c.min ?? 0) && Math.abs(s - exact) > 1) errs.push(`grafico ${i}: barra ${v} alta ${s}px, attesi ${round(exact, 1)}px`);
        else if (exact < (c.min ?? 0) && s !== expected) errs.push(`grafico ${i}: barra ${v} sotto il minimo (${s}px)`);
      }
    } else if (c.kind === 'arc') {
      const exp = (c.total * c.values[0]) / (c.max ?? 100);
      if (Math.abs(c.sizes[0] - exp) > 0.5) errs.push(`grafico ${i}: arco ${c.sizes[0]} invece di ${round(exp, 2)}`);
    }
  }
  return mkCheck('proporzioni grafici', errs.length === 0, errs.length ? errs.join('; ') : `${charts.length} grafici coerenti col dato`, { errors: errs });
}

/** Fotogrammi grigi (n × frameSize) → massimo intervallo senza variazione visibile. */
export function staticAnalysis(frames, { fps, windowSec = null, pixelDelta = 24, minChangedFrac = 0.0025, blankStd = 2.2, minHoldSec = 0 }) {
  const { data, frameSize, frames: n } = frames;
  const minPx = Math.max(1, Math.ceil(frameSize * minChangedFrac));
  const changes = [0];
  let ref = 0; let maxGap = 0; let gapAt = 0; let last = 0;
  const std = (i) => {
    let s = 0; let q = 0; const o = i * frameSize;
    for (let k = 0; k < frameSize; k++) { const v = data[o + k]; s += v; q += v * v; }
    const m = s / frameSize; return Math.sqrt(Math.max(0, q / frameSize - m * m));
  };
  const blank = [];
  let blankStart = -1;
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    if (i > 0) {
      let c = 0; const a = ref * frameSize; const b = i * frameSize;
      for (let k = 0; k < frameSize; k++) if (Math.abs(data[a + k] - data[b + k]) >= pixelDelta) c++;
      if (c >= minPx) { changes.push(t); ref = i; if (t - last > maxGap) { maxGap = t - last; gapAt = last; } last = t; }
    }
    const isBlank = std(i) < blankStd;
    if (isBlank && blankStart < 0) blankStart = t;
    if ((!isBlank || i === n - 1) && blankStart >= 0) { blank.push([blankStart, isBlank ? t + 1 / fps : t]); blankStart = -1; }
  }
  const end = n / fps;
  if (end - last > maxGap) { maxGap = end - last; gapAt = last; }
  const longBlank = blank.filter(([a, b]) => b - a > minHoldSec);
  return { maxStaticSec: round(maxGap, 2), maxStaticAt: round(gapAt, 2), changeCount: changes.length, changes, blankSpans: longBlank, maxBlankSec: round(longBlank.reduce((m, [a, b]) => Math.max(m, b - a), 0), 2) };
}

/**
 * Gancio: nei primi `windowSec` secondi la card non resta ferma più di `hookStaticMaxSec`.
 * Stessa soglia di pixel del controllo generale (nessuno «shine» nel gancio: un luccichio non
 * conterebbe come movimento di contenuto, e il gancio non ne usa).
 */
export function hookWindow(frames, fps, { windowSec = LIMITS.hookWindowSec, ...opts } = {}) {
  const n = Math.min(frames.frames, Math.floor(windowSec * fps));
  return staticAnalysis({ data: frames.data.subarray(0, n * frames.frameSize), frameSize: frames.frameSize, frames: n }, { fps, ...opts });
}
export function checkHookMotion(an) {
  const ok = an.maxStaticSec <= LIMITS.hookStaticMaxSec && an.maxBlankSec <= LIMITS.cardBlankMaxSec;
  return mkCheck('gancio: movimento nei primi 6 s', ok, `tempo statico massimo ${an.maxStaticSec} s nella card (da ${an.maxStaticAt} s; limite ${LIMITS.hookStaticMaxSec}), ${an.changeCount} cambi visibili in ${LIMITS.hookWindowSec} s`, { maxStaticSec: an.maxStaticSec, maxStaticAt: an.maxStaticAt, changeCount: an.changeCount });
}

/** Zona card: nessun intervallo > 1,8 s senza variazione visibile e nessuna card vuota > 0,3 s. */
export function checkCardStaticity(an, { windows = null } = {}) {
  let { maxStaticSec, maxStaticAt, maxBlankSec } = an;
  const ok = maxStaticSec <= LIMITS.cardStaticMaxSec && maxBlankSec <= LIMITS.cardBlankMaxSec;
  return mkCheck('card: movimento e riempimento', ok, `tempo statico massimo ${maxStaticSec} s (da ${maxStaticAt} s; limite ${LIMITS.cardStaticMaxSec}), card vuota al massimo ${maxBlankSec} s (limite ${LIMITS.cardBlankMaxSec})`, { maxStaticSec, maxStaticAt, maxBlankSec, changes: an.changeCount });
}

/** Fotogramma intero uniforme/nero (deviazione standard minima) per più di 0,3 s. */
export function checkUniformFrames(frames, fps, { std = 3 } = {}) {
  const { data, frameSize, frames: n } = frames;
  let run = 0; let worst = 0; let at = 0; let start = 0;
  for (let i = 0; i < n; i++) {
    let s = 0; let q = 0; const o = i * frameSize;
    for (let k = 0; k < frameSize; k++) { const v = data[o + k]; s += v; q += v * v; }
    const m = s / frameSize; const sd = Math.sqrt(Math.max(0, q / frameSize - m * m));
    if (sd < std) { if (!run) start = i; run++; if (run / fps > worst) { worst = run / fps; at = start / fps; } } else run = 0;
  }
  return mkCheck('fotogrammi neri/uniformi', worst <= LIMITS.uniformFrameMaxSec, `massimo ${round(worst, 2)} s uniforme (limite ${LIMITS.uniformFrameMaxSec}) ${worst ? `a ${round(at, 2)} s` : ''}`, { worstSec: worst });
}

/** Lampeggi: cambi di luminanza media tra fotogrammi consecutivi oltre la soglia, per secondo. */
export function flashStats(frames, fps, { jump = 22 } = {}) {
  const { data, frameSize, frames: n } = frames;
  const lum = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; const o = i * frameSize; for (let k = 0; k < frameSize; k++) s += data[o + k]; lum[i] = s / frameSize; }
  const events = [];
  for (let i = 1; i < n; i++) if (Math.abs(lum[i] - lum[i - 1]) >= jump) events.push(i / fps);
  let worst = 0;
  for (let i = 0; i < events.length; i++) {
    let c = 0; for (let j = i; j < events.length && events[j] - events[i] < 1; j++) c++;
    worst = Math.max(worst, c);
  }
  return { worstPerSec: worst, events };
}
export function checkFlashes(stats) {
  // un lampeggio = coppia di cambi opposti: ≤ 3 al secondo ⇒ ≤ 6 cambi netti
  return mkCheck('lampeggi', stats.worstPerSec <= LIMITS.flashesPerSecMax * 2, `massimo ${stats.worstPerSec} salti di luminanza in 1 s (limite ${LIMITS.flashesPerSecMax * 2})`, { worst: stats.worstPerSec });
}

/**
 * Ogni numero è UNA unità, qualunque grafia abbia: «64 mila» = «64.000» = «sessantaquattromila» = «64000».
 * Le parole attese che compongono un numero si fondono in un'unità (peso = parole fuse: nessuna parola esce dal conteggio);
 * i numeri trascritti diventano un solo token «#valore». Un numero diverso non corrisponde e abbassa il punteggio.
 */
function numberUnits(expected, transcript) {
  const shown = expected.map((x) => String(x.shown ?? ''));
  const items = []; const weights = [];
  const mentions = numberMentions(shown);
  for (let i = 0; i < expected.length; i++) {
    const m = mentions.find((x) => x.first === i);
    if (!m) { items.push(expected[i]); weights.push(1); continue; }
    const span = expected.slice(m.first, m.last + 1);
    const first = span.flatMap((it) => it.alts[0] ?? []);
    const second = span.flatMap((it) => it.alts[1] ?? it.alts[0] ?? []);
    items.push({ alts: [[`#${m.values[0]}`], first, second].filter((a) => a.length), shown: span.map((it) => it.shown).join(' '), at: span[0].at });
    weights.push(span.length);
    i = m.last;
  }
  const list = transcript ?? [];
  const words = list.map((w) => String(w.text));
  const heard = numberMentions(words, { heard: true });
  const toks = []; const times = [];
  const put = (tok, t) => { if (tok) { toks.push(tok); times.push(t); } };
  for (let i = 0; i < words.length; i++) {
    const m = heard.find((x) => x.first === i);
    if (!m) {
      put(normToken(words[i]), list[i].start);
      if (/%/u.test(words[i])) { put('per', list[i].start); put('cento', list[i].start); }
      continue;
    }
    put(`#${m.values[0]}`, list[i].start);
    if (/%/u.test(words.slice(m.first, m.last + 1).join(' '))) { put('per', list[m.last].start); put('cento', list[m.last].start); }
    i = m.last;
  }
  return { items, weights, tokens: toks, times };
}

/** Posizione: una parola vale solo se ritrovata vicino al punto in cui il copione la dice (secondi), non in un punto qualsiasi. */
export const WORD_POSITION_TOLERANCE_SEC = 3;

function matchUnits(u) {
  const near = (i, j) => !(Number.isFinite(u.items[i].at) && Number.isFinite(u.times[j])) || Math.abs(u.items[i].at - u.times[j]) <= WORD_POSITION_TOLERANCE_SEC;
  // un numero si confronta ESATTO (64.000 ≠ 34.000): la tolleranza di un refuso vale solo per le parole
  return matchForms(u.items, u.tokens, { eq: (a, b) => (a.startsWith('#') || b.startsWith('#') ? a === b : similar(a, b)), allow: near });
}

/**
 * @param {object[]} expected parole attese (forme) oppure norme in stringa (vecchio uso); con `at` (secondi) la parola vale solo vicino a dove è detta
 * @param {{text:string,start:number,end:number}[]} transcript trascrizione del motore primario
 * @param {{ second?: {text:string,start:number,end:number}[], engines?: string }} [opts]
 *   second: trascrizione del secondo motore (secondo parere): una parola è ritrovata se ALMENO UNO dei due motori l'ha sentita nella sua posizione
 */
export function checkTranscription(expected, transcript, { second, engines } = {}) {
  const t = (transcript ?? []).flatMap((w) => (/%/u.test(String(w.text)) ? [normToken(w.text), 'per', 'cento'] : [normToken(w.text)])).filter(Boolean);
  // parole attese con PIÙ forme valide (mostrata o parlata, anche fusa o spezzata): «SSN» = «esse esse enne», «LAMal» = «la mal»
  if (expected.length && typeof expected[0] === 'object') {
    const u = numberUnits(expected, transcript);
    const m1 = matchUnits(u).matched;
    const m2 = second ? matchUnits({ ...numberUnits(expected, second) }).matched : null;
    const matched = m1.map((x, i) => x || (m2 ? m2[i] : false));
    const total = u.weights.reduce((a, b) => a + b, 0);
    const cov = (m) => (total ? u.weights.reduce((a, w, i) => a + (m[i] ? w : 0), 0) / total : 1);
    const ratio = cov(matched);
    const missed = u.items.filter((_, i) => !matched[i]).map((x) => x.shown ?? x.alts[0].join(' '));
    const tag = engines ? ` [${engines}]` : '';
    const parts = m2 ? ` (primo motore ${round(cov(m1) * 100, 1)}%, secondo ${round(cov(m2) * 100, 1)}%, insieme ${round(ratio * 100, 1)}%)` : '';
    return mkCheck('ritrascrizione', ratio >= LIMITS.asrMinCoverage, `${round(ratio * 100, 1)}% delle parole ritrovate (minimo ${LIMITS.asrMinCoverage * 100}%)${tag}${parts}${missed.length ? `; non ritrovate: ${missed.slice(0, 12).join(', ')}` : ''}`, { coverage: ratio, coveragePrimary: cov(m1), ...(m2 ? { coverageSecond: cov(m2) } : {}), missed });
  }
  const cov = transcriptCoverage(expected, t);
  const ratio = typeof cov === 'number' ? cov : cov.coverage ?? cov.ratio ?? 0;
  return mkCheck('ritrascrizione', ratio >= LIMITS.asrMinCoverage, `${round(ratio * 100, 1)}% delle parole ritrovate (minimo ${LIMITS.asrMinCoverage * 100}%)`, { coverage: ratio });
}

/**
 * Controllo bloccante SEPARATO dalla soglia del 90%: ogni numero detto del copione deve essere nella trascrizione con lo stesso
 * valore, qualunque grafia. Un numero mancante o diverso ferma il video, con il valore atteso e quello sentito.
 * Se manca, la frase che lo contiene viene ritrascritta ISOLATA, una sola volta, prima di bocciare (`retranscribe`).
 * @param {{ words: {text:string,start:number,end:number}[], transcript: {text:string,start:number,end:number}[], retranscribe?: (clip:{from:number,to:number})=>Promise<{text:string,start:number,end:number}[]> }} a
 */
export async function checkSpokenNumbers({ words, transcript, second: secondTranscript, retranscribe }) {
  const name = 'numeri parlati = copione (trascrizione)';
  const exp = numberMentions(words.map((w) => w.text)).map((m) => ({ ...m, start: words[m.first].start }));
  if (!exp.length) return mkCheck(name, true, 'nessun numero detto nel copione', { expected: 0 });
  const mk = (list, ts) => numberMentions(list.map((w) => w.text), { heard: true, ambiguous: true }).map((m) => ({ ...m, start: list[m.first].start + (ts ?? 0), end: list[m.last].end + (ts ?? 0) }));
  // secondo parere: i numeri sentiti da ALMENO UNO dei due motori (ordinati nel tempo)
  const heard = [...mk(transcript ?? []), ...(secondTranscript ? mk(secondTranscript) : [])].sort((a, b) => a.start - b.start || a.first - b.first);
  const res = matchNumbers(exp, heard);
  const second = new Map(); // indice atteso → numeri sentiti nella seconda trascrizione
  let recovered = 0;
  const bad = res.map((r, i) => (r < 0 ? i : -1)).filter((i) => i >= 0);
  if (bad.length && retranscribe) {
    // frasi (fino a . ! ? : ;) che contengono i numeri mancanti: una ritrascrizione isolata per frase, mai di più
    const sentenceOf = (wi) => {
      let a = wi; let b = wi;
      while (a > 0 && !endsSentence(words[a - 1].text)) a--;
      while (b < words.length - 1 && !endsSentence(words[b].text)) b++;
      return [a, b];
    };
    const groups = new Map();
    for (const i of bad) { const [a, b] = sentenceOf(exp[i].first); const k = `${a}-${b}`; if (!groups.has(k)) groups.set(k, { a, b, idx: [] }); groups.get(k).idx.push(i); }
    for (const g of groups.values()) {
      const from = Math.max(0, words[g.a].start - 0.35); const to = words[g.b].end + 0.35;
      let again = [];
      try { again = await retranscribe({ from, to }); } catch { again = []; }
      const h2 = mk(again, from);
      const inSentence = exp.map((m, i) => (m.first >= g.a && m.last <= g.b ? i : -1)).filter((i) => i >= 0);
      const r2 = matchNumbers(inSentence.map((i) => exp[i]), h2);
      inSentence.forEach((i, k) => { if (res[i] < 0 && r2[k] >= 0) { res[i] = -2; recovered++; } });
      for (const i of g.idx) second.set(i, h2);
    }
  }
  const near = (list, t) => list.filter((h) => Math.abs(h.start - t) <= 3).sort((x, y) => Math.abs(x.start - t) - Math.abs(y.start - t))[0];
  const matchedHeard = new Set(res.filter((r) => r >= 0));
  const failed = [];
  res.forEach((r, i) => {
    if (r !== -1) return;
    const t = words[exp[i].first].start;
    const pool = (second.get(i) ?? heard.filter((_, j) => !matchedHeard.has(j))).filter((h) => !h.weak);
    const h = near(pool, t);
    failed.push({ expected: exp[i].values[0], shown: exp[i].text, at: round(t, 1), heard: h ? h.values[0] : null, heardText: h?.text ?? null });
  });
  if (!failed.length) return mkCheck(name, true, `${exp.length} numeri detti ritrovati con lo stesso valore${recovered ? ` (${recovered} dopo una seconda trascrizione della frase)` : ''}`, { expected: exp.length, recovered, failed });
  const lines = failed.map((f) => `atteso ${f.expected} («${f.shown}», a ${f.at} s), sentito ${f.heard === null ? 'nessun numero' : `${f.heard} («${f.heardText}»)`}`);
  return mkCheck(name, false, `${failed.length} su ${exp.length} numeri non ritrovati: ${lines.join('; ')}`, { expected: exp.length, recovered, failed });
}

/** Cadenza dal piano: nessun buco di eventi maggiori oltre `gap` nella zona card (informativo, il blocco è su pixel). */
export function planCadence(events, { from, to, gap = 3.2 }) {
  const t = events.filter((e) => e.major && e.t >= from && e.t <= to).map((e) => e.t).sort((a, b) => a - b);
  const marks = [from, ...t, to];
  let worst = 0;
  for (let i = 1; i < marks.length; i++) worst = Math.max(worst, marks[i] - marks[i - 1]);
  return { worstGapSec: round(worst, 2), ok: worst <= gap, majorEvents: t.length, perMajorSec: round((to - from) / Math.max(1, t.length), 2) };
}

/**
 * One line with the measure and the limit of every blocking check that has a number, passed or not: the
 * log of a green run says how close each check came to its limit (19-12: the job video passed its hook
 * check at 1.00 s with a limit of 1, after failing it at 1.07 s in the morning). Information only: no
 * limit is read from here.
 */
export function qaMargins(checks) {
  const by = new Map(checks.map((c) => [c.name, c]));
  const parts = [];
  const hook = by.get('gancio: movimento nei primi 6 s');
  if (hook) parts.push(`gancio ${hook.maxStaticSec}/${LIMITS.hookStaticMaxSec} s`);
  const card = by.get('card: movimento e riempimento');
  if (card) parts.push(`card ${card.maxStaticSec}/${LIMITS.cardStaticMaxSec} s (vuota ${card.maxBlankSec}/${LIMITS.cardBlankMaxSec} s)`);
  const asr = by.get('ritrascrizione');
  if (asr && Number.isFinite(asr.coverage)) {
    const primary = Number.isFinite(asr.coveragePrimary) && asr.coverageSecond !== undefined ? `, primo motore ${round(asr.coveragePrimary * 100, 1)}%` : '';
    parts.push(`ritrascrizione ${round(asr.coverage * 100, 1)}%/${LIMITS.asrMinCoverage * 100}%${primary}`);
  }
  const numbers = by.get('numeri parlati = copione (trascrizione)');
  if (numbers && Number.isFinite(numbers.expected)) {
    const missed = numbers.failed?.length ?? 0;
    parts.push(`numeri ${numbers.expected - missed}/${numbers.expected}${numbers.recovered ? ` (${numbers.recovered} alla seconda trascrizione)` : ''}`);
  }
  const loud = by.get('loudness');
  if (loud && Number.isFinite(loud.integratedLufs)) parts.push(`loudness ${round(loud.integratedLufs, 1)} LUFS (${LIMITS.lufs.target} ±${LIMITS.lufs.tolerance})`);
  if (loud && Number.isFinite(loud.truePeakDb)) parts.push(`picco ${round(loud.truePeakDb, 1)}/${LIMITS.truePeakMaxDb} dBTP`);
  const uniform = by.get('fotogrammi neri/uniformi');
  if (uniform && Number.isFinite(uniform.worstSec)) parts.push(`uniformi ${round(uniform.worstSec, 2)}/${LIMITS.uniformFrameMaxSec} s`);
  const flashes = by.get('lampeggi');
  if (flashes && Number.isFinite(flashes.worst)) parts.push(`lampeggi ${flashes.worst}/${LIMITS.flashesPerSecMax * 2}`);
  const duration = by.get('durata');
  if (duration && Number.isFinite(duration.value)) parts.push(`durata ${round(duration.value, 2)} s (${LIMITS.durationSec.min}-${LIMITS.durationSec.max})`);
  const longDelivery = by.get('durata consegna long');
  if (longDelivery && Number.isFinite(longDelivery.value)) parts.push(`durata consegna long ${longDelivery.detail}`);
  return parts.join(', ');
}

export function summarize(checks) {
  const failed = checks.filter((c) => !c.ok && !c.advisory);
  return { ok: failed.length === 0, failed: failed.map((c) => c.name), checks };
}

/* ───────────── esecuzione sul file reale ───────────── */

/** Il crop della zona card (con un piccolo margine interno) a bassa risoluzione. */
export const CARD_CROP = { x: CARD.x + 20, y: CARD.y + 20, w: CARD.w - 40, h: CARD.h - 40 };

export async function runVideoChecks(video, { fps = 30, width = LIMITS.width, height = LIMITS.height, cardRect = CARD, profile = 'standard' } = {}) {
  const info = await probe(video);
  const checks = [];
  if (profile === 'long') {
    checks.push(checkLongTechnicalDuration(info.durationSec), checkLongDeliveryDuration(info.durationSec));
  } else {
    checks.push(checkDuration(info.durationSec));
  }
  checks.push(checkFormat(info, await isFaststart(video), { width, height }));
  const loud = await measureLoudness(video);
  checks.push(checkLoudness(loud));
  const whole = await grayFrames(video, { fps, scale: { w: width > height ? 96 : 54, h: width > height ? 54 : 96 } });
  checks.push(checkUniformFrames(whole, fps));
  checks.push(checkFlashes(flashStats(whole, fps)));
  const card = await grayFrames(video, { fps: 15, crop: { ...CARD_CROP, x: cardRect.x + 20, y: cardRect.y + 20 }, scale: { w: 140, h: 128 } });
  // la card compare da ~0,25 s; si misura da lì in poi
  const an = staticAnalysis(card, { fps: 15 });
  checks.push(checkCardStaticity(an));
  const hookAn = hookWindow(card, 15);
  checks.push(checkHookMotion(hookAn));
  return { info, loud, checks, cardAnalysis: an, hookAnalysis: hookAn };
}

/** Lint e verifiche di layout/contrasto/safe-zone di HyperFrames: devono dare 0 errori. */
export async function runHyperframesCheck(projectDir, { env } = {}) {
  const r = await runHyperframes(['check', '--json'], { cwd: projectDir, env, timeoutMs: 300000 });
  const start = r.stdout.indexOf('{');
  if (start < 0) return mkCheck('hyperframes check', false, `nessun JSON dalla CLI (exit ${r.code}): ${r.stderr.slice(-300)}`);
  let j; try { j = JSON.parse(r.stdout.slice(start)); } catch (e) { return mkCheck('hyperframes check', false, `JSON non leggibile: ${e.message}`); }
  const errs = ['lint', 'runtime', 'layout', 'contrast', 'craft', 'audio'].reduce((n, k) => n + (j[k]?.errorCount ?? 0), 0);
  const warns = ['lint', 'runtime', 'layout', 'contrast', 'craft', 'audio'].reduce((n, k) => n + (j[k]?.warningCount ?? 0), 0);
  const top = ['lint', 'runtime', 'layout', 'contrast', 'craft', 'audio'].flatMap((k) => (j[k]?.findings ?? []).filter((f) => f.severity === 'error').map((f) => `${f.code} ${f.selector ?? ''} @${f.time ?? 0}s`)).slice(0, 4);
  return mkCheck('hyperframes check', j.ok !== false && errs === 0, `${errs} errori, ${warns} avvisi${top.length ? ` — ${top.join('; ')}` : ''}`, { errors: errs, warnings: warns, report: j });
}

/** Ritmo su tutto il fotogramma, con la stessa misura HyperFrames della baseline. */
export function checkScreenRhythm({ duration, holds }) {
  const name = 'schermo: ritmo dei fotogrammi';
  if (!(duration > 0) || !Number.isFinite(duration) || !Array.isArray(holds)
      || holds.some((hold) => !Number.isFinite(hold?.seconds) || hold.seconds < 0 || hold.seconds > duration)) {
    return mkCheck(name, false, 'durata o intervalli statici mancanti o non validi');
  }
  const seconds = holds.reduce((total, hold) => total + hold.seconds, 0);
  const maxHoldSec = Math.max(0, ...holds.map((hold) => hold.seconds));
  const holdFraction = seconds / duration;
  return mkCheck(name, holdFraction < 0.2 && maxHoldSec <= 0.8,
    `${round(holdFraction * 100, 2)}% fermo, massimo ${maxHoldSec} s (limiti: <20%, ≤0,8 s)`,
    { holdFraction, maxHoldSec });
}

export async function runTranscriptionCheck(video, scriptWordsNorm, { transcribe }) {
  const words = await transcribe(video);
  return checkTranscription(scriptWordsNorm, words);
}

export { detectSilences, tokenize };
