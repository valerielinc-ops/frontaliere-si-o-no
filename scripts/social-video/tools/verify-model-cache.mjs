#!/usr/bin/env node
// Verifica che la cache sia COMPLETA: ogni file del modello della voce presente, della dimensione giusta e con lo SHA-256
// giusto (senza rete, SUPERTONIC_OFFLINE), Praat con lo SHA-256 del manifest, il browser headless dei fotogrammi trovato e vivo
// (`--version` risponde) e i modelli di trascrizione (Parakeet con il suo runtime, Whisper small: dimensioni e SHA-256). Il workflow salva la cache solo se questo controllo passa: una cache a metà (build fallita
// durante il download di Chrome, del modello o di Praat) non deve mai essere salvata, perché il restore esatto non la ricontrolla.
//   node scripts/social-video/tools/verify-model-cache.mjs [cartella]     exit 0 = completa, 1 = incompleta
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultCacheDir, ensureModel, MANIFEST } from '../lib/tts-providers/supertonic/model.mjs';
import { ensurePraat } from '../lib/tts-providers/supertonic/praat.mjs';
import { resolveBrowser } from '../lib/dom-qa.mjs';

export const ASR_MANIFEST = JSON.parse(readFileSync(new URL('../lib/asr-manifest.json', import.meta.url), 'utf8'));

/** La cartella di HyperFrames che contiene Parakeet, Whisper e il runtime (HYPERFRAMES_CACHE_DIR oppure ~/.cache/hyperframes). */
export const hyperframesRoot = (env = process.env) => env.HYPERFRAMES_CACHE_DIR || path.join(os.homedir(), '.cache', 'hyperframes');

function sha256Of(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

async function checkFile(file, { bytes, sha256 }, label) {
  let size = -1;
  try { size = statSync(file).size; } catch { /* mancante */ }
  if (size === -1) throw new Error(`${label}: file mancante (${path.basename(file)})`);
  if (size !== bytes) throw new Error(`${label}: dimensione errata per ${path.basename(file)} (${size} ≠ ${bytes})`);
  if ((await sha256Of(file)) !== sha256) throw new Error(`${label}: SHA-256 errato per ${path.basename(file)}`);
}

/**
 * I modelli di trascrizione in cache: Parakeet (4 file con dimensione e SHA-256 + il runtime sherpa-onnx per questa piattaforma) e
 * Whisper small (dimensione e SHA-256). Una cache senza Parakeet non si salva: la trascrizione di tutti i controlli dipende da lui.
 * @returns {Promise<{ parakeet: { files: number, runtime: string }, whisper: { file: string } }>}
 */
export async function verifyAsr({ env = process.env, root, manifest = ASR_MANIFEST } = {}) {
  const base = path.resolve(root || hyperframesRoot(env));
  const pk = manifest.parakeet;
  for (const [name, spec] of Object.entries(pk.files)) await checkFile(path.join(base, pk.dir, name), spec, 'Parakeet');
  const rtRoot = path.join(base, pk.runtime.dir);
  const suffix = `-${process.platform}-${process.arch}`;
  const rt = existsSync(rtRoot) ? readdirSync(rtRoot).find((d) => d.startsWith(pk.runtime.prefix) && d.endsWith(suffix) && existsSync(path.join(rtRoot, d, pk.runtime.module))) : undefined;
  if (!rt) throw new Error(`Parakeet: runtime ${pk.runtime.prefix}*${suffix} non installato in ${pk.runtime.dir}/ (hyperframes models install parakeet)`);
  // Whisper è il secondo parere e si scarica solo quando serve: assente va bene, ma se il modello c'è deve essere intero
  const w = manifest.whisper;
  const whisperPresent = existsSync(path.join(base, w.file));
  if (whisperPresent) await checkFile(path.join(base, w.file), w, 'Whisper');
  return { parakeet: { files: Object.keys(pk.files).length, runtime: rt }, whisper: whisperPresent ? { file: path.basename(w.file) } : { file: null, note: 'non scaricato (secondo parere, solo se serve)' } };
}

/**
 * Il browser headless dei fotogrammi: l'eseguibile esiste e `--version` risponde. Un download interrotto lascia la cartella
 * ma non un eseguibile che parte.
 * @returns {{ path: string, version: string }}
 */
export function verifyBrowser({ env = process.env, resolve = resolveBrowser, run = spawnSync } = {}) {
  const exe = resolve(env);
  if (!exe) throw new Error('browser headless non trovato in cache (Chrome scaricato a metà o assente)');
  const r = run(exe, ['--version'], { encoding: 'utf8', timeout: 30000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (r.error || r.status !== 0 || !/chrom/iu.test(out)) throw new Error(`il browser headless non risponde a --version (${r.error?.message ?? `exit ${r.status}`}${out ? `: ${out.slice(0, 120)}` : ''})`);
  return { path: exe, version: out.split('\n')[0].slice(0, 120) };
}

/** @returns {Promise<{ok: boolean, dir: string, files: number, praat?: object, browser?: object, asr?: object, problem?: string}>} */
export async function verifyModelCache({ dir, env = process.env, browser = true, asr = true, asrRoot, resolveBrowserFn, runFn } = {}) {
  const cacheDir = path.resolve(dir || defaultCacheDir(env));
  try {
    for (const [rel, spec] of Object.entries(MANIFEST.files)) {
      let size = -1;
      try { size = statSync(path.join(cacheDir, rel)).size; } catch { /* mancante: lo dice ensureModel */ }
      if (size !== -1 && size !== spec.bytes) throw new Error(`dimensione errata per ${rel} (${size} ≠ ${spec.bytes})`);
    }
    const r = await ensureModel({ cacheDir, offline: true, env });
    // Praat (eseguibile separato): binario presente e con lo SHA-256 del manifest, senza rete
    const praat = await ensurePraat({ cacheDir, offline: true, env: { ...env, PRAAT_BIN: '' } }); // PRAAT_BIN non conta: si verifica la CACHE
    const chrome = browser ? verifyBrowser({ env, ...(resolveBrowserFn ? { resolve: resolveBrowserFn } : {}), ...(runFn ? { run: runFn } : {}) }) : undefined;
    const models = asr ? await verifyAsr({ env, root: asrRoot }) : undefined;
    return { ok: true, dir: cacheDir, files: r.verified, praat: { version: praat.version, source: praat.source }, ...(chrome ? { browser: { version: chrome.version } } : {}), ...(models ? { asr: models } : {}) };
  } catch (e) {
    return { ok: false, dir: cacheDir, files: 0, problem: e.message };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const r = await verifyModelCache({ dir: args.find((a) => !a.startsWith('--')), browser: !args.includes('--no-browser'), asr: !args.includes('--no-asr') });
  console.log(JSON.stringify({ ...r, dir: path.relative(process.cwd(), r.dir) || '.' }));
  process.exit(r.ok ? 0 : 1);
}
