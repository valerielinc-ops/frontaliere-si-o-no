#!/usr/bin/env node
// Verifica che il modello della voce e Praat in cache siano COMPLETI: ogni file del manifest presente, della dimensione
// giusta e con lo SHA-256 giusto, senza rete (SUPERTONIC_OFFLINE). Il workflow salva la cache solo se questo
// controllo passa: una cache a metà (build fallita durante il download) non deve mai essere salvata.
//   node scripts/social-video/tools/verify-model-cache.mjs [cartella]     exit 0 = completa, 1 = incompleta
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultCacheDir, ensureModel, MANIFEST } from '../lib/tts-providers/supertonic/model.mjs';
import { ensurePraat } from '../lib/tts-providers/supertonic/praat.mjs';

/** @returns {Promise<{ok: boolean, dir: string, files: number, praat?: object, problem?: string}>} */
export async function verifyModelCache({ dir, env = process.env } = {}) {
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
    return { ok: true, dir: cacheDir, files: r.verified, praat: { version: praat.version, source: praat.source } };
  } catch (e) {
    return { ok: false, dir: cacheDir, files: 0, problem: e.message };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const r = await verifyModelCache({ dir: process.argv[2] });
  console.log(JSON.stringify({ ...r, dir: path.relative(process.cwd(), r.dir) || '.' }));
  process.exit(r.ok ? 0 : 1);
}
