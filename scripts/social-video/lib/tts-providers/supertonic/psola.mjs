// Stima di F0 (YIN) e ampliamento dell'intonazione con TD-PSOLA, in JavaScript puro, senza dipendenze.
// Il tempo non cambia: si moltiplica l'escursione di F0 attorno alla mediana (f' = med·(f/med)^factor), come il «pitch tier» di Praat.

/** Passa-basso + decimazione (FIR sinc finestrata): serve solo a stimare F0 a basso costo. */
function decimate(x, factor) {
  if (factor === 1) return Float32Array.from(x);
  const half = 8 * factor; const taps = new Float32Array(2 * half + 1); let sum = 0;
  for (let i = -half; i <= half; i++) {
    const s = i === 0 ? 1 / factor : Math.sin(Math.PI * i / factor) / (Math.PI * i);
    const w = 0.5 + 0.5 * Math.cos(Math.PI * i / (half + 1));
    taps[i + half] = s * w; sum += s * w;
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  const n = Math.floor(x.length / factor); const y = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const c = k * factor; let a = 0;
    for (let j = -half; j <= half; j++) { const idx = c + j; if (idx >= 0 && idx < x.length) a += x[idx] * taps[j + half]; }
    y[k] = a;
  }
  return y;
}

/**
 * YIN (de Cheveigné & Kawahara, 2002). Restituisce una F0 per ogni `hop` secondi; 0 = non sonoro.
 * @returns {{ f0: Float32Array, hop: number }}
 */
export function estimateF0(x, sr, { fmin = 70, fmax = 450, hop = 0.005, threshold = 0.15, minRms = 0.004 } = {}) {
  const dec = Math.max(1, Math.floor(sr / 11025)); const sr2 = sr / dec; const y = decimate(x, dec);
  const tauMin = Math.floor(sr2 / fmax); const tauMax = Math.ceil(sr2 / fmin);
  const W = Math.round(0.035 * sr2); const hopS = Math.round(hop * sr2);
  const nFrames = Math.max(0, Math.floor((y.length - W - tauMax) / hopS));
  const f0 = new Float32Array(nFrames); const d = new Float32Array(tauMax + 2); const cm = new Float32Array(tauMax + 2);
  for (let fr = 0; fr < nFrames; fr++) {
    const s0 = fr * hopS; let e = 0;
    for (let i = 0; i < W; i++) e += y[s0 + i] * y[s0 + i];
    if (Math.sqrt(e / W) < minRms) continue;
    for (let tau = 1; tau <= tauMax; tau++) {
      let a = 0;
      for (let i = 0; i < W; i++) { const df = y[s0 + i] - y[s0 + i + tau]; a += df * df; }
      d[tau] = a;
    }
    let run = 0; cm[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; cm[tau] = run > 0 ? d[tau] * tau / run : 1; }
    let tauBest = -1;
    for (let tau = Math.max(2, tauMin); tau <= tauMax; tau++) {
      if (cm[tau] < threshold) { while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++; tauBest = tau; break; }
    }
    if (tauBest < 0) continue;
    // interpolazione parabolica
    const a = cm[tauBest - 1]; const b = cm[tauBest]; const c = cm[Math.min(tauBest + 1, tauMax + 1)];
    const den = a - 2 * b + c; const shift = den !== 0 ? 0.5 * (a - c) / den : 0;
    const tau = tauBest + Math.max(-1, Math.min(1, shift));
    f0[fr] = sr2 / tau;
  }
  // F0 riferita al centro della finestra
  const centreShift = Math.round((W / 2) / hopS);
  const out = new Float32Array(nFrames + centreShift);
  for (let i = 0; i < nFrames; i++) out[i + centreShift] = f0[i];
  return { f0: cleanF0(out), hop: hopS / sr2 };
}

/** Mediana su 5 frame, scarta salti d'ottava isolati e buchi di 1-2 frame. */
function cleanF0(f0) {
  const n = f0.length; const out = Float32Array.from(f0);
  for (let i = 2; i < n - 2; i++) {
    if (!f0[i]) continue;
    const win = [f0[i - 2], f0[i - 1], f0[i], f0[i + 1], f0[i + 2]].filter((v) => v > 0).sort((a, b) => a - b);
    if (win.length < 3) { out[i] = 0; continue; }
    const med = win[Math.floor(win.length / 2)];
    if (Math.abs(Math.log2(f0[i] / med)) > 0.25) out[i] = med; // salto > 3 semitoni rispetto al vicino: ottava sbagliata
  }
  for (let i = 1; i < n - 2; i++) { // chiude buchi brevi
    if (out[i] === 0 && out[i - 1] > 0) {
      for (let g = 1; g <= 2; g++) if (out[i + g] > 0 && Math.abs(Math.log2(out[i + g] / out[i - 1])) < 0.2) { for (let k = 0; k < g; k++) out[i + k] = out[i - 1] + (out[i + g] - out[i - 1]) * (k + 1) / (g + 1); break; }
    }
  }
  return out;
}

export function f0Stats(f0) {
  const v = Array.from(f0).filter((f) => f > 0).sort((a, b) => a - b);
  if (v.length < 10) return { voiced: v.length, median: 0, sdSemitones: 0, p5p95Semitones: 0 };
  const med = v[Math.floor(v.length / 2)]; const st = v.map((f) => 12 * Math.log2(f / med));
  const mean = st.reduce((a, b) => a + b, 0) / st.length; const sd = Math.sqrt(st.reduce((a, b) => a + (b - mean) ** 2, 0) / st.length);
  st.sort((a, b) => a - b);
  return { voiced: v.length, median: med, sdSemitones: sd, p5p95Semitones: st[Math.floor(st.length * 0.95)] - st[Math.floor(st.length * 0.05)] };
}

/** Media mobile (±k frame) della log-F0 sui soli frame sonori: toglie il tremolio che renderebbe irregolari i passi di sintesi. */
function smoothLogF0(f0, k) {
  if (!k) return f0;
  const out = new Float32Array(f0.length);
  for (let i = 0; i < f0.length; i++) {
    if (f0[i] <= 0) continue; let a = 0; let c = 0;
    for (let j = Math.max(0, i - k); j <= Math.min(f0.length - 1, i + k); j++) if (f0[j] > 0) { a += Math.log(f0[j]); c++; }
    out[i] = Math.exp(a / c);
  }
  return out;
}

function f0At(f0, hop, t) {
  const p = t / hop; const i = Math.floor(p); if (i < 0 || i >= f0.length - 1) return 0;
  const a = f0[i]; const b = f0[i + 1]; if (a <= 0 || b <= 0) return a > 0 && p - i < 0.5 ? a : b > 0 && p - i >= 0.5 ? b : 0;
  return a + (b - a) * (p - i);
}

/** Marcatura dei periodi: nelle zone sonore sui picchi del segnale, altrove a passo fisso. */
function lowpassZeroPhase(x, sr, fc) {
  // due passaggi di un polo (avanti e indietro, due volte): fase nulla, taglio dolce
  const a = Math.exp(-2 * Math.PI * fc / sr); let y = Float32Array.from(x);
  for (let rep = 0; rep < 2; rep++) {
    let s1 = 0; for (let i = 0; i < y.length; i++) { s1 = (1 - a) * y[i] + a * s1; y[i] = s1; }
    s1 = 0; for (let i = y.length - 1; i >= 0; i--) { s1 = (1 - a) * y[i] + a * s1; y[i] = s1; }
  }
  return y;
}

function analysisMarks(xRaw, sr, f0, hop, unvoicedPeriod) {
  const x = lowpassZeroPhase(xRaw, sr, 1200);
  const marks = []; const n = x.length; let pos = 0;
  // polarità dominante: quale segno ha i picchi più alti
  let mx = 0; let mn = 0; for (let i = 0; i < n; i++) { if (x[i] > mx) mx = x[i]; if (x[i] < mn) mn = x[i]; }
  const sign = mx >= -mn ? 1 : -1;
  while (pos < n) {
    const f = f0At(f0, hop, pos / sr);
    if (f <= 0) { marks.push({ t: pos, p: unvoicedPeriod, v: false }); pos += unvoicedPeriod; continue; }
    // inizio di un tratto sonoro: ancora sul picco entro un periodo
    const P = Math.round(sr / f); let best = pos; let bv = -Infinity;
    for (let i = pos; i < Math.min(n, pos + P); i++) if (sign * x[i] > bv) { bv = sign * x[i]; best = i; }
    let m = best;
    marks.push({ t: m, p: P, v: true });
    for (;;) {
      const fm = f0At(f0, hop, m / sr); if (fm <= 0) { pos = m + Math.round(sr / 200); break; }
      const Pm = sr / fm; const lo = Math.round(m + 0.75 * Pm); const hi = Math.round(m + 1.25 * Pm);
      if (hi >= n) { pos = n; break; }
      let nb = Math.round(m + Pm); let nv = -Infinity;
      for (let i = lo; i <= hi; i++) { const w = sign * x[i] * (1 - 0.35 * Math.abs(i - (m + Pm)) / (0.25 * Pm)); if (w > nv) { nv = w; nb = i; } }
      m = nb; marks.push({ t: m, p: Math.round(Pm), v: true });
      if (m >= n - 1) { pos = n; break; }
    }
  }
  return marks;
}

/**
 * Amplia l'escursione di F0 di `factor` (1 = invariato). Durata invariata.
 * @param {Float32Array} x mono
 * @returns {Float32Array}
 */
export function expandIntonation(x, sr, factor, { fmin = 70, fmax = 450, force = false, smooth = 4 } = {}) {
  if (!force && Math.abs(factor - 1) < 1e-3) return Float32Array.from(x);
  const { f0, hop } = estimateF0(x, sr, { fmin, fmax });
  const voiced = Array.from(f0).filter((f) => f > 0).sort((a, b) => a - b);
  if (voiced.length < 20) return Float32Array.from(x);
  const f0s = smoothLogF0(f0, smooth);
  const med = voiced[Math.floor(voiced.length / 2)];
  const unv = Math.round(0.007 * sr);
  const marks = analysisMarks(x, sr, f0, hop, unv);
  const n = x.length; const out = new Float32Array(n); const wsum = new Float32Array(n);
  const tgt = (t) => { const f = f0At(f0s, hop, t / sr); return f > 0 ? Math.max(fmin * 0.8, Math.min(fmax * 1.2, med * (f / med) ** factor)) : 0; };
  let ai = 0; let ts = marks[0].t;
  while (ts < n) {
    while (ai + 1 < marks.length && Math.abs(marks[ai + 1].t - ts) <= Math.abs(marks[ai].t - ts)) ai++;
    const am = marks[ai];
    const prevT = ai > 0 ? marks[ai - 1].t : am.t - am.p; const nextT = ai + 1 < marks.length ? marks[ai + 1].t : am.t + am.p;
    const pLoc = Math.max(4, ai > 0 && ai + 1 < marks.length ? (nextT - prevT) / 2 : am.p); // semi-larghezza del grano
    const pFwd = ai + 1 < marks.length ? Math.max(4, nextT - am.t) : pLoc; // passo verso la marca successiva
    const fOld = f0At(f0s, hop, am.t / sr); const fNew = tgt(am.t);
    const beta = am.v && fOld > 0 && fNew > 0 ? fNew / fOld : 1;
    const maxW = Math.round(0.6 * sr / fmin);
    const Lleft = Math.max(6, Math.min(maxW, Math.round(am.t - prevT))); const Lright = Math.max(6, Math.min(maxW, Math.round(nextT - am.t)));
    for (let k = -Lleft; k <= Lright; k++) {
      const src = am.t + k; const dst = Math.round(ts) + k; if (src < 0 || src >= n || dst < 0 || dst >= n) continue;
      const w = k < 0 ? 0.5 + 0.5 * Math.cos(Math.PI * k / (Lleft + 1)) : 0.5 + 0.5 * Math.cos(Math.PI * k / (Lright + 1));
      out[dst] += x[src] * w; wsum[dst] += w;
    }
    ts += pFwd / beta; // passo di sintesi = passo di analisi / rapporto di altezza
  }
  for (let i = 0; i < n; i++) out[i] = wsum[i] > 0.25 ? out[i] / wsum[i] : (wsum[i] > 0 ? out[i] / 0.25 : x[i]);
  return out;
}
