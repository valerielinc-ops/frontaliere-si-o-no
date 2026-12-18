// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
// Regressione sul campione APPROVATO (M4 «molto espressiva»): stessi testi, velocità, semi e stile → stesse forme d'onda del campione di riferimento
// (generato in Python con numpy). Richiede modello e campioni in cache (scripts/social-video/.cache/…): senza, i test si saltano.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultCacheDir, ensureModel } from '../scripts/social-video/lib/tts-providers/supertonic/model.mjs';
import { SupertonicEngine } from '../scripts/social-video/lib/tts-providers/supertonic/engine.mjs';
import { readWav, trim } from '../scripts/social-video/lib/tts-providers/supertonic/audio.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REF = JSON.parse(readFileSync(path.join(HERE, 'fixtures/social-explainer-voice/approved-M4-molto-espressiva.json'), 'utf8'));
const modelDir = defaultCacheDir(process.env);
// I campioni approvati (WAV prima dell'intonazione 2,6 MB, mp3) NON sono in git: stanno nella cache del kit, accanto al modello.
const REFDIR = path.join(modelDir, '..', 'supertonic-reference');
const REF_WAV = path.join(REFDIR, 'approved-M4-molto-espressiva-pre-intonation.wav');
const REF_MP3 = path.join(REFDIR, 'approved-M4-molto-espressiva-script.mp3');
const have = existsSync(path.join(modelDir, 'onnx/vocoder.onnx')) && existsSync(REF_WAV);

async function engine() {
  await ensureModel({ cacheDir: modelDir, offline: true }); // verifica SHA-256 di tutti i file, senza rete
  const ort = await import('onnxruntime-node');
  return SupertonicEngine.create({ ort, modelDir, threads: 4 });
}
function ncc(a, b) { let ab = 0; let aa = 0; let bb = 0; for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return ab / Math.sqrt(aa * bb + 1e-30); }
function decimate(x, f) { const y = new Float32Array(Math.floor(x.length / f)); for (let i = 0; i < y.length; i++) { let s = 0; for (let k = 0; k < f; k++) s += x[i * f + k]; y[i] = s / f; } return y; }

test('motore: deterministico e con rumore identico a NumPy (campione approvato riprodotto unità per unità)', { skip: !have, timeout: 600000 }, async () => {
  const eng = await engine(); const ref = readWav(REF_WAV);
  assert.equal(ref.sampleRate, eng.sampleRate);
  const style = eng.mixStyle(REF.styleMix);
  const gain = 10 ** (REF.accentDb / 20); const D = 8;
  const refD = decimate(ref.samples, D); let cursor = 0; const results = [];
  for (const u of REF.units) {
    const raw = await eng.synthesize(u.engineText, style, { speed: u.speed, steps: REF.steps, seed: u.seed, noise: REF.noise });
    let w = trim(raw, eng.sampleRate); if (REF.accentRoles.includes(u.role)) w = w.map((v) => v * gain);
    if (results.length === 0) { const again = await eng.synthesize(u.engineText, style, { speed: u.speed, steps: REF.steps, seed: u.seed, noise: REF.noise }); assert.deepEqual(Array.from(again.slice(0, 5000)), Array.from(raw.slice(0, 5000)), 'stessa chiamata → stessi campioni'); }
    // allineamento grossolano sul segnale decimato, poi verifica a piena risoluzione
    const probe = decimate(w.slice(0, 16 * D * 100), D); let best = -2; let at = 0;
    for (let off = cursor; off < Math.min(refD.length - probe.length, cursor + Math.round(2.5 * eng.sampleRate / D)); off++) { const c = ncc(probe, refD.subarray(off, off + probe.length)); if (c > best) { best = c; at = off; } }
    let fine = -2; let fineAt = at * D;
    for (let o = at * D - 2 * D; o <= at * D + 2 * D; o++) { if (o < 0 || o + w.length > ref.samples.length) continue; const c = ncc(w, ref.samples.subarray(o, o + w.length)); if (c > fine) { fine = c; fineAt = o; } }
    results.push({ text: u.engineText, ncc: fine });
    assert.ok(fine > 0.995, `unità «${u.engineText}»: correlazione ${fine.toFixed(5)} con il campione approvato`);
    cursor = Math.floor((fineAt + w.length) / D);
  }
  assert.equal(results.length, REF.units.length);
});

test('riferimenti approvati: misure registrate coerenti con gli obiettivi di produzione', () => {
  const m = REF.measuresApproved;
  assert.ok(Math.abs(m.f0_sd - 5.4) <= 0.4); assert.ok(m.utmos >= 3.65); assert.ok(m.sim >= 0.95); assert.ok(m.wpm >= 165 && m.wpm <= 185);
  assert.equal(REF.units.length, 16);
});

// Il ritocco approvato: parlato PRIMA di Praat + Praat 7.0.03 ×1,25 = il campione che il proprietario ha ascoltato (mp3, a meno di codifica e guadagno).
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import { ensurePraat, expandPitch } from '../scripts/social-video/lib/tts-providers/supertonic/praat.mjs';
import { estimateF0, f0Stats } from '../scripts/social-video/lib/tts-providers/supertonic/f0.mjs';
let praatBin = null; try { praatBin = process.env.PRAAT_BIN ? process.env.PRAAT_BIN : (await ensurePraat({ cacheDir: modelDir, offline: true })).bin; } catch { /* binario assente: test saltato */ }
let hasFfmpeg = true; try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }
test('Praat ×1,25 sul parlato approvato riproduce il campione approvato (correlazione e F0 5,4 ± 0,4)', { skip: !praatBin || !hasFfmpeg || !existsSync(REF_WAV) || !existsSync(REF_MP3), timeout: 120000 }, async () => {
  const pre = readWav(REF_WAV);
  const post = await expandPitch(pre.samples, pre.sampleRate, { factor: 1.25, floor: 70, ceil: 450, bin: praatBin });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'st-reg-')); const wav = path.join(dir, 'ref.wav');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', REF_MP3, '-ac', '1', '-ar', String(pre.sampleRate), wav]);
  const ref = readWav(wav).samples;
  // il mp3 ha un ritardo di codifica di pochi ms: cerco il migliore fra -60..+60 ms con un passo grossolano su un tratto centrale, poi lo uso su tutto
  const seg = post.subarray(300000, 340000); let best = -2;
  for (let off = -2600; off <= 2600; off += 4) { const s = 300000 + off; if (s < 0) continue; const c = ncc(seg, ref.subarray(s, s + seg.length)); if (c > best) best = c; }
  assert.ok(best > 0.97, `correlazione con il campione approvato ${best.toFixed(4)}`);
  const sd = f0Stats(estimateF0(post, pre.sampleRate).f0).sdSemitones;
  assert.ok(Math.abs(sd - 5.4) <= 0.4, `F0 std ${sd.toFixed(2)} semitoni`);
});
