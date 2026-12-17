// Stima di F0 (YIN su segnale decimato) e statistiche in semitoni: serve a scegliere le prese e a riportare la variazione di intonazione.
// L'allargamento dell'intonazione NON è qui: lo fa Praat come eseguibile separato (praat.mjs).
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
