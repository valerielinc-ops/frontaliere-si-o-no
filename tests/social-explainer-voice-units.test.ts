// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { NumpyRandomState } from '../scripts/social-video/lib/tts-providers/supertonic/rng.mjs';
import { preprocess } from '../scripts/social-video/lib/tts-providers/supertonic/engine.mjs';
import { fileURLToPath } from 'node:url';
import { defaultCacheDir, ensureModel, MANIFEST, ModelError } from '../scripts/social-video/lib/tts-providers/supertonic/model.mjs';
import { resolveConfig } from '../scripts/social-video/lib/tts-providers/supertonic/config.mjs';
import { splitUnits, roleOf, planRhythm, engineText, pauseKind, ROLES } from '../scripts/social-video/lib/tts-providers/supertonic/direction.mjs';
import { similarity, normWords } from '../scripts/social-video/lib/tts-providers/supertonic/compare.mjs';
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';
import { encodeWav16, readWav, trim, peak } from '../scripts/social-video/lib/tts-providers/supertonic/audio.mjs';
import { planScript, unitSeeds } from '../scripts/social-video/lib/tts-providers/supertonic.mjs';

test('RNG: stessi valori di numpy.random.RandomState(seed).randn', () => {
  // valori di riferimento generati con numpy 2.5.5
  const a = new NumpyRandomState(12345); const exp = [-0.20470765948471295, 0.47894333805754824, -0.5194387150567381, -0.55573030434749, 1.9657805725027142];
  exp.forEach((v) => assert.ok(Math.abs(a.randn() - v) < 1e-15));
  const b = new NumpyRandomState(4000000007); [0.21077388274721803, -0.17391305491534426, 0.14568304431544388].forEach((v) => assert.ok(Math.abs(b.randn() - v) < 1e-15));
});

test('preprocess: come il motore Python (NFKD, simboli, punto finale, token lingua)', () => {
  assert.equal(preprocess('Ciao  mondo ', 'it'), '<it>Ciao mondo.</it>');
  assert.equal(preprocess('Davvero ?', 'it'), '<it>Davvero?</it>');
  assert.equal(preprocess('“Sì” – no', 'it'), '<it>"Sì" - no.</it>'.normalize('NFKD'));
  assert.equal(preprocess('a/b', 'it'), '<it>a b.</it>');
});

test('model: hash giusto = nessuna rete; hash sbagliato offline = errore; mancante offline = errore', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'st-model-'));
  const files = ['onnx/tts.json'];
  const fake = { ...MANIFEST.files['onnx/tts.json'] };
  const real = fileURLToPath(new URL('../scripts/social-video/lib/tts-providers/supertonic/model-manifest.json', import.meta.url));
  assert.ok(existsSync(real));
  const src = defaultCacheDir(process.env);
  if (existsSync(path.join(src, 'onnx/tts.json'))) {
    mkdirSync(path.join(dir, 'onnx'), { recursive: true });
    writeFileSync(path.join(dir, 'onnx/tts.json'), readFileSync(path.join(src, 'onnx/tts.json')));
    const calls = [];
    const res = await ensureModel({ cacheDir: dir, files, fetchImpl: async (u) => { calls.push(u); throw new Error('rete vietata nel test'); } });
    assert.equal(res.verified, 1); assert.deepEqual(calls, []);
    writeFileSync(path.join(dir, 'onnx/tts.json'), '{"manomesso":true}');
    await assert.rejects(ensureModel({ cacheDir: dir, files, offline: true }), (e) => e instanceof ModelError && e.code === 'HASH');
    // online: riscarica una volta e se il server serve un file sbagliato è errore, non ripiego
    const bad = Buffer.alloc(fake.bytes, 1);
    await assert.rejects(ensureModel({ cacheDir: dir, files, fetchImpl: async () => new Response(bad) }), (e) => e instanceof ModelError && e.code === 'HASH');
    assert.equal(existsSync(path.join(dir, 'onnx/tts.json')), false, 'il file con hash sbagliato non deve restare in cache');
  }
  await assert.rejects(ensureModel({ cacheDir: path.join(dir, 'vuota'), files, offline: true }), (e) => e.code === 'MISSING');
  rmSync(dir, { recursive: true, force: true });
});

test('model: il manifest ha SHA-256 di 64 caratteri per ogni file e una revisione fissata', () => {
  assert.match(MANIFEST.revision, /^[0-9a-f]{40}$/u);
  for (const [f, s] of Object.entries(MANIFEST.files)) { assert.match(s.sha256, /^[0-9a-f]{64}$/u, f); assert.ok(s.bytes > 0); }
  for (const f of ['onnx/duration_predictor.onnx', 'onnx/text_encoder.onnx', 'onnx/vector_estimator.onnx', 'onnx/vocoder.onnx', 'onnx/tts.json', 'onnx/unicode_indexer.json', 'voice_styles/M4.json', 'voice_styles/M1.json', 'voice_styles/M2.json']) assert.ok(MANIFEST.files[f], f);
});

test('config: preset di livello, override, validazione', () => {
  const c = resolveConfig({}, {});
  assert.equal(c.voiceId, 'M4'); assert.equal(c.level, 'molto-espressiva');
  assert.deepEqual(c.styleMix.map((p) => [p.voice, p.weight]), [['M4', 0.55], ['M1', 0.45]]);
  assert.equal(c.steps, 12); assert.equal(c.takes, 6); assert.equal(c.accentDb, 3.5); assert.deepEqual(c.intonation, { engine: 'praat', factor: 1.25, floor: 70, ceil: 450 });
  const e = resolveConfig({ direction: { params: { level: 'espressiva', takes: 4, asrTakes: 2, targetWpm: 170 } } }, { voiceId: 'M2' });
  assert.equal(e.voiceId, 'M2'); assert.equal(e.takes, 4); assert.equal(e.styleMix[0].voice, 'M2'); assert.equal(e.targetWpm, 170);
  assert.equal(resolveConfig({ direction: { params: { styleMix: [{ voice: 'M4', weight: 1 }] } } }).styleMix.length, 1);
  assert.throws(() => resolveConfig({}, { voiceId: 'X9' }), /sconosciuta/u);
  assert.throws(() => resolveConfig({ direction: { params: { level: 'urlata' } } }), /livello/u);
  assert.throws(() => resolveConfig({ direction: { params: { takes: 0 } } }), /takes/u);
  assert.throws(() => resolveConfig({ direction: { params: { targetWpm: 300 } } }), /targetWpm/u);
  assert.throws(() => resolveConfig({ direction: { params: { intonation: { factor: 2 } } } }), /intonation/u);
  assert.equal(resolveConfig({ voiceId: 'M4', direction: { params: { roles: { key: { rate: 0.6 } } } } }).roles.key.rate, 0.6);
});

test('direzione: unità, ruoli, pause, punteggiatura per il motore', () => {
  const sp = toSpeech("Lavori in Ticino e vivi in Italia? Allora sei un frontaliere. Tutto dipende da una data: il 17 luglio 2023. Scrivilo nei commenti.");
  const us = splitUnits(sp);
  assert.deepEqual(us.map((u) => u.text), ['Lavori in Ticino e vivi in Italia?', 'Allora sei un frontaliere.', 'Tutto dipende da una data:', 'il diciassette luglio duemilaventitré.', 'Scrivilo nei commenti.']);
  const roles = us.map((u, i) => roleOf(u, i, us.length, { type: 'free', first: true, last: true }));
  assert.deepEqual(roles, ['hook', 'punch', 'lead', 'key', 'cta']);
  assert.equal(pauseKind('Davvero?'), 'question'); assert.equal(pauseKind('Così:'), 'colon'); assert.equal(pauseKind('Sì,'), 'comma'); assert.equal(pauseKind('Fine.'), 'dot');
  assert.equal(engineText(us[1], 'punch', { exclaim: true }), 'Allora sei un frontaliere!');
  assert.equal(engineText(us[2], 'lead', { ellipsis: true }), 'Tutto dipende da una data...');
  assert.equal(engineText(us[1], 'punch', {}), 'Allora sei un frontaliere.');
  assert.equal(sp.shownWords[us[1].tokens[0].shownIndex], 'Allora'); // la mappa resta riferita al testo mostrato intero
});

test('direzione: frasi lunghe si spezzano alle virgole senza lasciare pezzi minuscoli; la mappa si conserva', () => {
  const sp = toSpeech("Se lavoravi già in Ticino prima di quel giorno, paghi le imposte solo in Svizzera, e l'Italia non ti tassa.");
  const us = splitUnits(sp);
  assert.ok(us.length >= 2); assert.ok(us.every((u) => u.text.length >= 22));
  assert.equal(us.flatMap((u) => u.tokens).length, sp.tokens.length);
});

test('ritmo: la somma delle durate più le pause dà il ritmo richiesto, i ruoli lenti restano lenti', () => {
  const sp = toSpeech('Quanto aspetti? Dal quinto al primo. Primo: Chiasso Brogeda, alle 8, 5 minuti. Scrivilo nei commenti.');
  const us = splitUnits(sp); const roles = us.map((u, i) => ROLES[roleOf(u, i, us.length, { type: 'free', first: true, last: true })]);
  const pb = us.map(() => 0.1); const pa = us.map(() => 0.2);
  const plan = planRhythm(us, roles, { targetWpm: 175, pauseBefore: pb, pauseAfter: pa });
  const W = us.reduce((a, u) => a + u.shown, 0);
  assert.ok(Math.abs(W / plan.total * 60 - 175) < 0.5, `ritmo ${W / plan.total * 60}`);
  const perWord = plan.durations.map((d, i) => d / us[i].spokenWords);
  const key = us.findIndex((u, i) => roleOf(u, i, us.length, { type: 'free' }) === 'key'); const hook = 0;
  assert.ok(perWord[key] > perWord[hook], 'un numero chiave dura più per parola del gancio');
  // copione cortissimo: il gancio da solo non va né a 130 né a 230 parole al minuto
  for (const text of ['Tra queste 5 offerte, lo stipendio dichiarato più alto arriva fino a 64 mila franchi l’anno.', "A che ora conviene non passare da Chiasso? Ho guardato l'ora di punta di ogni valico, nei giorni feriali."]) {
    const s = toSpeech(text); const u2 = splitUnits(s); const r2 = u2.map((u, i) => ROLES[roleOf(u, i, u2.length, { type: 'hook', first: true, last: true })]);
    const p = planRhythm(u2, r2, { targetWpm: 175, pauseBefore: u2.map(() => 0), pauseAfter: u2.map((u) => pauseKind(u.text) === 'question' ? 0.42 : 0.17).map((v, i, a) => (i === a.length - 1 ? 0 : v)) });
    const Wn = u2.reduce((a, u) => a + u.shown, 0);
    assert.ok(Math.abs(Wn / p.total * 60 - 175) < 1, text);
  }
});

test('confronto ASR: cifre, percentuali, elisioni, accenti', () => {
  assert.deepEqual(normWords("l'80% di 17 luglio"), ['ottanta', 'per', 'cento', 'di', 'diciassette', 'luglio']);
  assert.equal(similarity('il diciassette luglio duemilaventitré', 'Il 17 luglio 2023.'), 1);
  assert.equal(similarity("l'ottanta per cento", 'ottanta cento'), 2 / 3);
  assert.equal(similarity('ventitré', 'ventitre'), 1);
  assert.equal(similarity('', 'qualcosa'), 1);
});

test('audio: WAV PCM16 andata e ritorno, trim, peak', () => {
  const x = Float32Array.from({ length: 4410 }, (_, i) => 0.5 * Math.sin(i / 20));
  const f = path.join(mkdtempSync(path.join(os.tmpdir(), 'st-wav-')), 'a.wav'); writeFileSync(f, encodeWav16(x, 44100));
  const r = readWav(f); assert.equal(r.sampleRate, 44100); assert.equal(r.samples.length, x.length);
  assert.ok(r.samples.every((v, i) => Math.abs(v - x[i]) < 1e-4));
  const padded = new Float32Array(10000); padded.set(x, 3000);
  assert.ok(trim(padded, 44100).length < 4410 + 2700 + 10);
  assert.ok(Math.abs(peak(x) - 0.5) < 0.01);
});

test('planScript: tipi di scena e posizione decidono hook/cta; i sottotitoli restano quelli mostrati', () => {
  const cfg = resolveConfig({}, {});
  const { units } = planScript([{ index: 0, text: 'Quanti minuti si aspetta a Chiasso?' }, { index: 1, text: 'Il primo valico: 5 minuti.' }, { index: 2, text: 'Scrivilo nei commenti.' }], cfg);
  assert.equal(units[0].role, 'hook'); assert.equal(units[units.length - 1].role, 'cta');
  assert.ok(units.some((u) => u.role === 'key'));
  assert.deepEqual(units[0].shownWords.slice(-1), ['Chiasso?']);
  assert.ok(units.every((u) => u.engineText.length > 0));
});

test('semi: deterministici, diversi per testo, 7 di passo come nel campione approvato', () => {
  assert.deepEqual(unitSeeds('Ciao', 3), unitSeeds('Ciao', 3));
  assert.notDeepEqual(unitSeeds('Ciao', 3), unitSeeds('Addio', 3));
  const s = unitSeeds('Ciao', 4); assert.deepEqual(s.map((v, i) => v - s[0] - 7 * i), [0, 0, 0, 0]);
});

test('configurazione: l\'intonazione è Praat 1,25 di default; spegnerla è una scelta esplicita; motori ignoti = errore', () => {
  assert.equal(resolveConfig({}).intonation.engine, 'praat');
  assert.equal(resolveConfig({}, { level: 'espressiva' }).intonation.factor, 1.2);
  assert.equal(resolveConfig({ direction: { params: { intonation: { engine: 'none' } } } }).intonation.engine, 'none');
  assert.throws(() => resolveConfig({ direction: { params: { intonation: { engine: 'psola-js' } } } }), /intonation\.engine/u);
  assert.throws(() => resolveConfig({ direction: { params: { intonation: { floor: 500, ceil: 450 } } } }), /floor/u);
});

test('allineamento a blocchi: attribuisce le parole ritrovate al testo giusto anche con testi ripetuti', async () => {
  const { similarityAligned } = await import('../scripts/social-video/lib/tts-providers/supertonic/compare.mjs');
  const r = similarityAligned(['Lavori in Ticino', 'Allora sei un frontaliere', 'Lavori in Ticino', 'Allora sei un frontaliere'], 'lavori in ticino allora sei frontaliere lavori ticino allora sei un frontaliere');
  assert.deepEqual(r.map((v) => Math.round(v * 100)), [100, 75, 67, 100]);
});

test('blocco voice di config/explainer.json = default del modulo', async () => {
  const j = JSON.parse(readFileSync(new URL('../scripts/social-video/config/explainer.json', import.meta.url), 'utf8'));
  assert.deepEqual(resolveConfig(j.voice), resolveConfig({}));
});

test('budget delle prese: oltre il tempo di audio massimo si scende, mai sotto minTakes', () => {
  const c = resolveConfig({ direction: { params: { takes: 6, minTakes: 3, takeBudgetAudioSec: 240 } } });
  const takesFor = (sec) => Math.max(Math.min(c.minTakes, c.takes), Math.min(c.takes, Math.floor(c.takeBudgetAudioSec / sec)));
  assert.equal(takesFor(30), 6); assert.equal(takesFor(50), 4); assert.equal(takesFor(59), 4); assert.equal(takesFor(200), 3);
});

test('readWav: PCM 32 bit anche con intestazione EXTENSIBLE (quella che scrive Praat) e float32', () => {
  const mk = (extensible, tag, bits, write) => {
    const n = 3; const bytes = bits / 8; const fmtSize = extensible ? 40 : 16; const buf = Buffer.alloc(12 + 8 + fmtSize + 8 + n * bytes);
    buf.write('RIFF', 0); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(fmtSize, 16);
    buf.writeUInt16LE(extensible ? 0xFFFE : tag, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(44100, 24); buf.writeUInt32LE(44100 * bytes, 28); buf.writeUInt16LE(bytes, 32); buf.writeUInt16LE(bits, 34);
    if (extensible) { buf.writeUInt16LE(22, 36); buf.writeUInt16LE(bits, 38); buf.writeUInt32LE(4, 40); buf.writeUInt16LE(tag, 44); }
    const d = 20 + fmtSize; buf.write('data', d); buf.writeUInt32LE(n * bytes, d + 4);
    [0.5, -0.25, 0.125].forEach((v, i) => write(buf, d + 8 + i * bytes, v)); return buf;
  };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'st-wav-'));
  for (const [name, buf] of [['i32x', mk(true, 1, 32, (b, o, v) => b.writeInt32LE(Math.round(v * 2147483648), o))], ['i32', mk(false, 1, 32, (b, o, v) => b.writeInt32LE(Math.round(v * 2147483648), o))], ['f32', mk(false, 3, 32, (b, o, v) => b.writeFloatLE(v, o))], ['f32x', mk(true, 3, 32, (b, o, v) => b.writeFloatLE(v, o))]]) {
    const f = path.join(dir, `${name}.wav`); writeFileSync(f, buf); const r = readWav(f);
    assert.deepEqual(Array.from(r.samples), [0.5, -0.25, 0.125], name); assert.equal(r.sampleRate, 44100);
  }
});
