// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { estimateF0, f0Stats, expandIntonation } from '../scripts/social-video/lib/tts-providers/supertonic/psola.mjs';

const SR = 44100;
/** Voce sintetica: pulsi glottali con armoniche decrescenti, F0 che oscilla; un tratto di rumore (non sonoro) nel mezzo. */
function synthVoice(seconds, { f0Mean = 120, depthSemitones = 3, rateHz = 1.7 } = {}) {
  const n = Math.round(seconds * SR); const x = new Float32Array(n); let phase = 0; let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  for (let i = 0; i < n; i++) {
    const t = i / SR; const st = depthSemitones * Math.sin(2 * Math.PI * rateHz * t); const f = f0Mean * 2 ** (st / 12);
    const unvoiced = t > seconds * 0.45 && t < seconds * 0.55;
    if (unvoiced) { x[i] = 0.15 * rnd(); continue; }
    phase += (2 * Math.PI * f) / SR; let v = 0;
    for (let h = 1; h <= 12; h++) v += Math.sin(h * phase) / h ** 1.2;
    x[i] = 0.25 * v * Math.min(1, t / 0.05);
  }
  return x;
}

test('YIN: F0 entro il 2% sui frame sonori, zero nel tratto non sonoro', () => {
  const x = synthVoice(2, { depthSemitones: 2 });
  const { f0, hop } = estimateF0(x, SR);
  let ok = 0; let tot = 0; let falseVoiced = 0; let unv = 0;
  for (let k = 0; k < f0.length; k++) {
    const t = k * hop; if (t < 0.2 || t > 1.8) continue;
    const mid = t > 0.45 * 2 + 0.05 && t < 0.55 * 2 - 0.05;
    if (mid) { unv++; if (f0[k] > 0) falseVoiced++; continue; }
    const want = 120 * 2 ** (2 * Math.sin(2 * Math.PI * 1.7 * t) / 12); tot++;
    if (f0[k] > 0 && Math.abs(f0[k] / want - 1) < 0.02) ok++;
  }
  assert.ok(ok / tot > 0.9, `frame corretti ${ok}/${tot}`);
  assert.ok(falseVoiced / unv < 0.2, `falsi sonori ${falseVoiced}/${unv}`);
});

test('f0Stats: deviazione standard in semitoni di un vibrato noto', () => {
  const { f0 } = estimateF0(synthVoice(3, { depthSemitones: 3 }), SR);
  const s = f0Stats(f0); // sinusoide di ampiezza 3 semitoni → sd ≈ 3/√2 ≈ 2.12
  assert.ok(Math.abs(s.sdSemitones - 2.12) < 0.35, `sd ${s.sdSemitones}`);
  assert.ok(Math.abs(s.median - 120) < 5);
});

test('intonazione: fattore 1 = identico; stessa durata; l’escursione cresce di circa il fattore', () => {
  const x = synthVoice(3, { depthSemitones: 2.5 });
  assert.deepEqual(Array.from(expandIntonation(x, SR, 1)), Array.from(x));
  const y = expandIntonation(x, SR, 1.4);
  assert.equal(y.length, x.length);
  const a = f0Stats(estimateF0(x, SR).f0).sdSemitones; const b = f0Stats(estimateF0(y, SR).f0).sdSemitones;
  assert.ok(b / a > 1.2 && b / a < 1.6, `rapporto ${b / a}`);
  const finite = y.every(Number.isFinite); assert.ok(finite);
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v)); assert.ok(pk < 1.2, `picco ${pk}`);
});

test('intonazione: l’identità del motore PSOLA (force) ricostruisce il segnale', () => {
  const x = synthVoice(2, { depthSemitones: 2 });
  const y = expandIntonation(x, SR, 1, { force: true });
  let num = 0; let den = 0; for (let i = 5000; i < x.length - 5000; i++) { num += (x[i] - y[i]) ** 2; den += x[i] ** 2; }
  assert.ok(num / den < 0.02, `errore relativo ${num / den}`);
});

test('segnale quasi muto o non sonoro: restituito invariato, nessun errore', () => {
  const x = new Float32Array(SR); let s = 7; for (let i = 0; i < x.length; i++) { s = (s * 1103515245 + 12345) >>> 0; x[i] = 0.001 * (s / 4294967296 - 0.5); }
  assert.deepEqual(Array.from(expandIntonation(x, SR, 1.3)), Array.from(x));
});
