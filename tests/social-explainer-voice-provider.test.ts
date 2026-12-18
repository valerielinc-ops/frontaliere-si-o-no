// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
// Montaggio del provider con un motore finto (burst di sinusoidi, durata ∝ caratteri/velocità) e un ASR finto: nessun modello, nessuna rete.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import synthesize, { planScript } from '../scripts/social-video/lib/tts-providers/supertonic.mjs';
import { resolveConfig } from '../scripts/social-video/lib/tts-providers/supertonic/config.mjs';
import { readWav } from '../scripts/social-video/lib/tts-providers/supertonic/audio.mjs';
import { ModelError } from '../scripts/social-video/lib/tts-providers/supertonic/model.mjs';
import { PraatError } from '../scripts/social-video/lib/tts-providers/supertonic/praat.mjs';

const SR = 44100;
function fakeEngine({ failOn } = {}) {
  const calls = [];
  return {
    calls, sampleRate: SR,
    mixStyle: (parts) => ({ parts }),
    encode: (t) => { if (/[§]/u.test(t)) throw new Error(`carattere non supportato: ${t}`); return { len: t.length }; },
    predictDuration: async (t) => 0.06 * t.length + 1, // «predetta» comprensiva di 1 s di silenzio ai bordi
    synthesize: async (t, st, { speed, seed }) => {
      calls.push({ t, speed, seed });
      if (failOn && failOn(t)) throw new Error('ORT ha fallito');
      const dur = (0.06 * t.length) / speed * (1 + ((seed % 7) - 3) * 0.01); const n = Math.round(dur * SR);
      const pad = Math.round(0.4 * SR); const w = new Float32Array(n + 2 * pad);
      for (let i = 0; i < n; i++) w[pad + i] = 0.3 * Math.sin(2 * Math.PI * (110 + (seed % 5) * 8 + 20 * Math.sin(i / 3000)) * i / SR) * Math.min(1, i / 400);
      return w;
    },
  };
}
const heardPerfect = async (file, { dir }) => { // «ascolta» tutto bene: restituisce le parole attese nell'ordine d'ingresso, lette dal file di richiesta
  const words = []; for (const t of globalThis.__expected ?? []) for (const w of t.split(/\s+/u)) words.push({ text: w, start: 0, end: 0.1 }); return words;
};
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'st-prov-'));
const SEGS = [{ index: 0, type: 'hook', text: 'A che ora conviene non passare da Chiasso? Ho guardato ogni valico.' }, { index: 1, type: 'ranking', text: 'Primo: Chiasso Brogeda, alle 8, 5 minuti.' }, { index: 2, type: 'outro', text: 'Da quale valico passi tu? Scrivilo nei commenti.' }];

test('provider: contratto del kit, ritmo, pause, mappa e file su disco', async () => {
  const outDir = tmp(); const eng = fakeEngine();
  const plan = planScript(SEGS, resolveConfig({}, {}));
  globalThis.__expected = plan.units.map((u) => u.engineText.replace(/[!.]+$/u, ''));
  // l'ASR finto riceve il wav delle prese: restituisce per ogni presa il testo atteso, nell'ordine «a giri» (qui takes=1: nessuna chiamata)
  const res = await synthesize(SEGS, { outDir, config: { voice: { direction: { params: { takes: 1, asrTakes: 1, intonation: { engine: 'none', factor: 1 } } } } }, deps: { engine: eng, transcribe: heardPerfect } });
  assert.equal(res.provider, 'supertonic'); assert.match(res.voice, /^supertonic-3\/M4\/molto-espressiva$/u);
  assert.ok(existsSync(res.wavPath)); const wav = readWav(res.wavPath); assert.equal(wav.sampleRate, SR);
  assert.ok(Math.abs(wav.samples.length / SR * 1000 - res.durationMs) < 5);
  assert.equal(res.scenes.length, 3); for (let i = 1; i < 3; i++) assert.ok(res.scenes[i].startMs > res.scenes[i - 1].endMs, 'pausa fra scene');
  const d = res.diagnostics;
  assert.equal(d.pace.wpm, 163); assert.equal(d.pace.auto, true); assert.ok(Math.abs(d.wpmShown - d.pace.wpm) <= 8, `ritmo ${d.wpmShown} contro obiettivo ${d.pace.wpm}`); assert.deepEqual(d.warnings, []);
  assert.deepEqual(res.speech[1].shown.slice(0, 2), ['Primo:', 'Chiasso']); assert.ok(res.speech[1].spoken.includes('Chiàsso Brògeda'));
  assert.equal(res.speech[1].tokens.find((t) => t.spoken === 'cinque').shownIndex, 5);
  const j = JSON.parse(readFileSync(path.join(outDir, 'voice-supertonic.json'), 'utf8')); assert.equal(j.units.length, d.units.length);
  assert.ok(eng.calls.every((c) => c.speed >= 0.7 && c.speed <= 2));
});

test('provider: due esecuzioni identiche → stessi semi e stesso audio (deterministico)', async () => {
  const run = async () => { const o = tmp(); await synthesize(SEGS, { outDir: o, config: { voice: { direction: { params: { takes: 1, asrTakes: 1, intonation: { engine: 'none' } } } } }, deps: { engine: fakeEngine(), transcribe: heardPerfect } }); return readFileSync(path.join(o, 'voice-supertonic.wav')); };
  assert.ok((await run()).equals(await run()));
});

test('provider: con più prese la trascrizione è la condizione di scelta (la presa sbagliata non vince anche se più «espressiva»)', async () => {
  const outDir = tmp(); const eng = fakeEngine();
  const cfg = { voice: { direction: { params: { takes: 3, asrTakes: 3, intonation: { engine: 'none' } } } } };
  // ASR finto: sente bene solo i seed pari; ordine d'ingresso «a giri» = per rango; non possiamo vedere i seed → sente bene tutte le prese tranne la prima del giro
  const transcribe = async () => { const w = []; (globalThis.__heard ?? []).forEach((t) => t.split(/\s+/u).forEach((x) => w.push({ text: x, start: 0, end: 0.1 }))); return w; };
  const plan = planScript(SEGS, resolveConfig({}, {}));
  const order = []; for (let r = 0; r < 3; r++) for (const u of plan.units) order.push({ r, text: u.engineText.replace(/[!.]+$/u, '') });
  globalThis.__heard = order.map((o) => (o.r === 0 ? 'parole sbagliate del tutto qui' : o.text));
  const res = await synthesize(SEGS, { outDir, config: cfg, deps: { engine: eng, transcribe } });
  assert.ok(res.diagnostics.units.every((u) => u.sim === null || u.sim >= 0.8), JSON.stringify(res.diagnostics.units.map((u) => u.sim)));
  assert.equal(res.diagnostics.asr.takes, plan.units.length * 3);
});

test('provider: errori espliciti, nessun ripiego', async () => {
  const cfg = { voice: { direction: { params: { takes: 1, asrTakes: 1, intonation: { engine: 'none' } } } } };
  await assert.rejects(synthesize(SEGS, { outDir: tmp(), config: cfg, deps: { engine: fakeEngine({ failOn: (t) => /Chiasso Brogeda|Chiàsso Brògeda/u.test(t) }), transcribe: heardPerfect } }), /ORT ha fallito/u);
  await assert.rejects(synthesize([{ index: 0, text: 'Vale § 5 al mese' }], { outDir: tmp(), config: cfg, deps: { engine: fakeEngine(), transcribe: heardPerfect } }), /non supportato/u);
  await assert.rejects(synthesize(SEGS, { outDir: tmp(), voiceId: 'Z9', config: cfg, deps: { engine: fakeEngine() } }), /sconosciuta/u);
  await assert.rejects(synthesize([], { outDir: tmp(), deps: { engine: fakeEngine() } }), /nessun testo/u);
  await assert.rejects(synthesize(SEGS, { outDir: tmp(), env: { SUPERTONIC_MODEL_DIR: path.join(tmp(), 'vuota'), SUPERTONIC_OFFLINE: '1' }, config: cfg }), (e) => e instanceof ModelError && e.code === 'MISSING');
  const noAsr = { voice: { direction: { params: { takes: 2, asrTakes: 2, intonation: { engine: 'none' } } } } };
  await assert.rejects(synthesize(SEGS, { outDir: tmp(), env: { SUPERTONIC_ASR_MODULE: '/non/esiste.mjs' }, config: noAsr, deps: { engine: fakeEngine() } }), /ASR/u);
});

test('provider: intonazione Praat di default — chiamata una volta sul parlato intero; se Praat manca o fallisce, errore e nessun file', async () => {
  const cfgP = { voice: { direction: { params: { takes: 1, asrTakes: 1 } } } };
  let calls = 0; let seenBin = null; let ensured = 0;
  const outDir = tmp();
  const res = await synthesize(SEGS, { outDir, config: cfgP, deps: { engine: fakeEngine(), transcribe: heardPerfect, ensurePraat: async () => { ensured++; return { bin: '/finto/praat' }; }, expandPitch: async (x, sr, o) => { calls++; seenBin = o.bin; assert.equal(o.factor, 1.25); assert.equal(o.floor, 70); assert.equal(o.ceil, 450); return x.map((v) => v * 0.5); } } });
  assert.equal(calls, 1); assert.equal(ensured, 1); assert.equal(seenBin, '/finto/praat'); assert.ok(res.durationMs > 0);
  const missing = tmp();
  await assert.rejects(synthesize(SEGS, { outDir: missing, config: cfgP, deps: { engine: fakeEngine(), transcribe: heardPerfect, ensurePraat: async () => { throw new PraatError('Praat assente', 'MISSING'); } } }), /Praat assente/u);
  assert.ok(!existsSync(path.join(missing, 'voice-supertonic.wav')));
  const failed = tmp();
  await assert.rejects(synthesize(SEGS, { outDir: failed, config: cfgP, deps: { engine: fakeEngine(), transcribe: heardPerfect, ensurePraat: async () => ({ bin: 'x' }), expandPitch: async () => { throw new PraatError('boom', 'RUN'); } } }), /boom/u);
  assert.ok(!existsSync(path.join(failed, 'voice-supertonic.wav')));
});
