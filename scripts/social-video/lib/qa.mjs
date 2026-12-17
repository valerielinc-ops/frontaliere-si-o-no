// Controlli bloccanti del contratto «explainer-v1». Le funzioni di calcolo sono
// PURE (testabili senza rete né Chrome); i «run*» chiamano ffmpeg/HyperFrames.
import { transcriptCoverage, normToken, tokenize } from './align.mjs';
import { matchForms } from './forms-match.mjs';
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
  return mkCheck('durata', sec >= LIMITS.durationSec.min && sec <= LIMITS.durationSec.max, `${round(sec, 2)} s (ammessi ${LIMITS.durationSec.min}-${LIMITS.durationSec.max})`, { value: sec });
}

export function checkFormat(info, faststart) {
  const v = info.video ?? {}; const a = info.audio ?? {};
  const errs = [];
  if (v.width !== LIMITS.width || v.height !== LIMITS.height) errs.push(`risoluzione ${v.width}x${v.height}`);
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

export function checkTranscription(expected, transcript) {
  // l'ASR scrive «80%» dove il copione dice «80 per cento»: il simbolo vale le due parole dette
  const t = (transcript ?? []).flatMap((w) => (/%/u.test(String(w.text)) ? [normToken(w.text), 'per', 'cento'] : [normToken(w.text)])).filter(Boolean);
  // parole attese con PIÙ forme valide (mostrata o parlata, anche fusa o spezzata): «SSN» = «esse esse enne», «LAMal» = «la mal»
  if (expected.length && typeof expected[0] === 'object') {
    const { matched, count } = matchForms(expected, t);
    const ratio = expected.length ? count / expected.length : 1;
    const missed = expected.filter((_, i) => !matched[i]).map((x) => x.shown ?? x.alts[0].join(' '));
    return mkCheck('ritrascrizione', ratio >= LIMITS.asrMinCoverage, `${round(ratio * 100, 1)}% delle parole ritrovate (minimo ${LIMITS.asrMinCoverage * 100}%)${missed.length ? `; non ritrovate: ${missed.slice(0, 12).join(', ')}` : ''}`, { coverage: ratio, missed });
  }
  const cov = transcriptCoverage(expected, t);
  const ratio = typeof cov === 'number' ? cov : cov.coverage ?? cov.ratio ?? 0;
  return mkCheck('ritrascrizione', ratio >= LIMITS.asrMinCoverage, `${round(ratio * 100, 1)}% delle parole ritrovate (minimo ${LIMITS.asrMinCoverage * 100}%)`, { coverage: ratio });
}

/** Cadenza dal piano: nessun buco di eventi maggiori oltre `gap` nella zona card (informativo, il blocco è su pixel). */
export function planCadence(events, { from, to, gap = 3.2 }) {
  const t = events.filter((e) => e.major && e.t >= from && e.t <= to).map((e) => e.t).sort((a, b) => a - b);
  const marks = [from, ...t, to];
  let worst = 0;
  for (let i = 1; i < marks.length; i++) worst = Math.max(worst, marks[i] - marks[i - 1]);
  return { worstGapSec: round(worst, 2), ok: worst <= gap, majorEvents: t.length, perMajorSec: round((to - from) / Math.max(1, t.length), 2) };
}

export function summarize(checks) {
  const failed = checks.filter((c) => !c.ok && !c.advisory);
  return { ok: failed.length === 0, failed: failed.map((c) => c.name), checks };
}

/* ───────────── esecuzione sul file reale ───────────── */

/** Il crop della zona card (con un piccolo margine interno) a bassa risoluzione. */
export const CARD_CROP = { x: CARD.x + 20, y: CARD.y + 20, w: CARD.w - 40, h: CARD.h - 40 };

export async function runVideoChecks(video, { fps = 30 } = {}) {
  const info = await probe(video);
  const checks = [];
  checks.push(checkDuration(info.durationSec));
  checks.push(checkFormat(info, await isFaststart(video)));
  const loud = await measureLoudness(video);
  checks.push(checkLoudness(loud));
  const whole = await grayFrames(video, { fps, scale: { w: 54, h: 96 } });
  checks.push(checkUniformFrames(whole, fps));
  checks.push(checkFlashes(flashStats(whole, fps)));
  const card = await grayFrames(video, { fps: 15, crop: CARD_CROP, scale: { w: 140, h: 128 } });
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

export async function runTranscriptionCheck(video, scriptWordsNorm, { transcribe }) {
  const words = await transcribe(video);
  return checkTranscription(scriptWordsNorm, words);
}

export { detectSilences, tokenize };
