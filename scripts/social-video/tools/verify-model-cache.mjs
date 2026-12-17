#!/usr/bin/env node
// Verifica che la cache sia COMPLETA: ogni file del modello della voce presente, della dimensione giusta e con lo SHA-256
// giusto (senza rete, SUPERTONIC_OFFLINE), Praat con lo SHA-256 del manifest e il browser headless dei fotogrammi trovato
// e vivo (`--version` risponde). Il workflow salva la cache solo se questo controllo passa: una cache a metà (build fallita
// durante il download di Chrome, del modello o di Praat) non deve mai essere salvata, perché il restore esatto non la ricontrolla.
//   node scripts/social-video/tools/verify-model-cache.mjs [cartella]     exit 0 = completa, 1 = incompleta
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultCacheDir, ensureModel, MANIFEST } from '../lib/tts-providers/supertonic/model.mjs';
import { ensurePraat } from '../lib/tts-providers/supertonic/praat.mjs';
import { resolveBrowser } from '../lib/dom-qa.mjs';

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

/** @returns {Promise<{ok: boolean, dir: string, files: number, praat?: object, browser?: object, problem?: string}>} */
export async function verifyModelCache({ dir, env = process.env, browser = true, resolveBrowserFn, runFn } = {}) {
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
    return { ok: true, dir: cacheDir, files: r.verified, praat: { version: praat.version, source: praat.source }, ...(chrome ? { browser: { version: chrome.version } } : {}) };
  } catch (e) {
    return { ok: false, dir: cacheDir, files: 0, problem: e.message };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const r = await verifyModelCache({ dir: args.find((a) => !a.startsWith('--')), browser: !args.includes('--no-browser') });
  console.log(JSON.stringify({ ...r, dir: path.relative(process.cwd(), r.dir) || '.' }));
  process.exit(r.ok ? 0 : 1);
}
