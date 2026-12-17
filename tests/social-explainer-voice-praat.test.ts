// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
// Praat come eseguibile separato: scelta del binario, hash, CPU, piattaforma, errori espliciti; e (se il binario c'è) un'esecuzione vera.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensurePraat, expandPitch, checkCpu, platformKey, praatCacheDir, PRAAT_MANIFEST, PRAAT_SCRIPT, PraatError } from '../scripts/social-video/lib/tts-providers/supertonic/praat.mjs';
import { estimateF0, f0Stats } from '../scripts/social-video/lib/tts-providers/supertonic/f0.mjs';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'st-praat-'));
const fakeBin = (dir, text) => { const f = path.join(dir, 'praat'); writeFileSync(f, `#!/bin/sh\necho "${text}"\n`); chmodSync(f, 0o755); return f; };

test('manifest: versione, URL ufficiali, SHA-256 a 64 cifre per archivio e binario', () => {
  assert.equal(PRAAT_MANIFEST.version, '7.0.03');
  for (const [k, v] of Object.entries(PRAAT_MANIFEST.platforms)) {
    assert.match(v.url, /^https:\/\/github\.com\/praat\/praat\.github\.io\/releases\/download\/v7\.0\.03\//u, k);
    assert.match(v.sha256, /^[0-9a-f]{64}$/u); assert.match(v.binarySha256, /^[0-9a-f]{64}$/u); assert.ok(v.bytes > 1e6 && v.binaryBytes > 1e6);
  }
  assert.ok(existsSync(PRAAT_SCRIPT));
  const script = readFileSync(PRAAT_SCRIPT, 'utf8'); assert.ok(!/runSystem|system|nowarn|pause|Quit/iu.test(script.replace(/#.*$/gmu, '')), 'lo script non lancia comandi di sistema');
});

test('piattaforma e CPU: errori espliciti, nessuna build alternativa', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'darwin'); assert.equal(platformKey('linux', 'x64'), 'linux-x64');
  assert.throws(() => platformKey('win32', 'x64'), (e) => e instanceof PraatError && e.code === 'PLATFORM');
  assert.throws(() => platformKey('linux', 'arm64'), (e) => e.code === 'PLATFORM');
  assert.doesNotThrow(() => checkCpu('fpu sse avx avx2 bmi1 bmi2 fma', ['avx2', 'bmi2', 'fma']));
  assert.throws(() => checkCpu('fpu sse avx', ['avx2', 'bmi2', 'fma']), (e) => e.code === 'CPU' && /avx2/u.test(e.message));
});

test('ensurePraat: PRAAT_BIN deve esistere, girare e dichiarare la versione del manifest', async () => {
  const d = tmp();
  await assert.rejects(ensurePraat({ env: { PRAAT_BIN: path.join(d, 'no') } }), (e) => e.code === 'MISSING');
  const ok = await ensurePraat({ env: { PRAAT_BIN: fakeBin(d, 'Praat 7.0.03 (test)') } }); assert.equal(ok.source, 'env');
  const d2 = tmp(); await assert.rejects(ensurePraat({ env: { PRAAT_BIN: fakeBin(d2, 'Praat 6.4.1') } }), (e) => e.code === 'VERSION');
  assert.equal((await ensurePraat({ env: { PRAAT_BIN: fakeBin(d2, 'Praat 6.4.1'), PRAAT_ANY_VERSION: '1' } })).source, 'env');
});

test('ensurePraat: cache con hash errato offline = errore HASH; assente offline = MISSING; nessuna rete tentata', async () => {
  const cacheDir = tmp(); let fetched = 0; const fetchImpl = async () => { fetched++; throw new Error('rete vietata'); };
  const key = platformKey(); const spec = PRAAT_MANIFEST.platforms[key];
  const cpuinfo = 'avx2 bmi2 fma';
  await assert.rejects(ensurePraat({ cacheDir, env: {}, offline: true, fetchImpl, cpuinfo }), (e) => e.code === 'MISSING');
  const bin = path.join(praatCacheDir({ cacheDir }), spec.binary); mkdirSync(path.dirname(bin), { recursive: true }); writeFileSync(bin, 'non sono praat');
  await assert.rejects(ensurePraat({ cacheDir, env: {}, offline: true, fetchImpl, cpuinfo }), (e) => e instanceof PraatError && e.code === 'HASH');
  assert.equal(fetched, 0);
});

test('ensurePraat: download con dimensione o hash sbagliati = errore, e la cache non resta sporca', async () => {
  const cacheDir = tmp(); const spec = PRAAT_MANIFEST.platforms[platformKey()]; const cpuinfo = 'avx2 bmi2 fma';
  const bad = async () => new Response(new Uint8Array(10), { status: 200 });
  await assert.rejects(ensurePraat({ cacheDir, env: {}, offline: false, fetchImpl: bad, cpuinfo }), (e) => e.code === 'SIZE');
  const wrongHash = async () => new Response(new Uint8Array(spec.bytes), { status: 200 });
  await assert.rejects(ensurePraat({ cacheDir, env: {}, offline: false, fetchImpl: wrongHash, cpuinfo }), (e) => e.code === 'HASH');
  await assert.rejects(ensurePraat({ cacheDir, env: {}, offline: false, fetchImpl: async () => new Response('x', { status: 404 }), cpuinfo }), (e) => e.code === 'DOWNLOAD');
  assert.ok(!existsSync(praatCacheDir({ cacheDir })), 'cartella ripulita');
});

test('expandPitch: Praat che fallisce = errore con il suo messaggio, mai audio invariato', async () => {
  const d = tmp(); const f = path.join(d, 'praat'); writeFileSync(f, '#!/bin/sh\necho "Error: boom" >&2\nexit 1\n'); chmodSync(f, 0o755);
  await assert.rejects(expandPitch(new Float32Array(44100), 44100, { bin: f }), (e) => e instanceof PraatError && e.code === 'RUN' && /boom/u.test(e.message));
  await assert.rejects(expandPitch(new Float32Array(100), 44100, {}), (e) => e.code === 'MISSING');
});

// Prova vera, solo se il binario c'è (PRAAT_BIN o cache): una voce sintetica con F0 che oscilla ±3 semitoni si allarga di ~1,25×, a durata invariata.
const realBin = process.env.PRAAT_BIN || (() => { try { const s = PRAAT_MANIFEST.platforms[platformKey()]; const b = path.join(praatCacheDir({ env: process.env }), s.binary); return existsSync(b) ? b : null; } catch { return null; } })();
test('Praat vero: allarga l\'escursione di F0 di circa il fattore, senza cambiare la durata', { skip: !realBin && 'binario Praat non disponibile' }, async () => {
  const sr = 44100; const n = sr * 4; const x = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / sr; const f = 120 * 2 ** ((3 * Math.sin(2 * Math.PI * 0.8 * t)) / 12); ph += 2 * Math.PI * f / sr; x[i] = 0.3 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)); }
  const y = await expandPitch(x, sr, { factor: 1.25, bin: realBin });
  assert.equal(y.length, x.length);
  const a = f0Stats(estimateF0(x, sr).f0).sdSemitones; const b = f0Stats(estimateF0(y, sr).f0).sdSemitones;
  assert.ok(b / a > 1.12 && b / a < 1.4, `rapporto ${(b / a).toFixed(3)} (${a.toFixed(2)} → ${b.toFixed(2)})`);
});
