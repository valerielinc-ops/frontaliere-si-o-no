// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
// Regressione sul campione APPROVATO (M4 «molto espressiva»): stessi testi, velocità, semi e stile → stesse forme d'onda del campione di riferimento
// (generato in Python con numpy). Richiede modello e campione in cache (scripts/social-video/.cache/…): senza, il test si salta.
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
// Il campione approvato (WAV prima dell'intonazione, 2,6 MB) NON è in git: sta nella cache del kit, accanto al modello.
const REF_WAV = path.join(modelDir, '..', 'supertonic-reference', 'approved-M4-molto-espressiva-pre-intonation.wav');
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
