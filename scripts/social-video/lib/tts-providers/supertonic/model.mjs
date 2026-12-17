// Cache del modello Supertonic 3: scarica solo se manca, verifica SHA-256 di OGNI file, mai ripieghi.
//   - cartella: opzione `cacheDir` > env SUPERTONIC_MODEL_DIR > scripts/social-video/.cache/supertonic-3 (ignorata da git, in cache nel workflow)
//   - file presente e con hash giusto → nessuna rete. Hash sbagliato → errore (il file NON viene sostituito di nascosto
//     se `offline` è true; altrimenti viene riscaricato UNA volta e riverificato).
//   - SUPERTONIC_OFFLINE=1 (o offline:true): vietata la rete; file mancante = errore esplicito.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Radice della cache del kit: scripts/social-video/.cache (mai committata). */
export const KIT_CACHE_DIR = fileURLToPath(new URL('../../../.cache/', import.meta.url));

export const MANIFEST = JSON.parse(readFileSync(new URL('./model-manifest.json', import.meta.url), 'utf8'));
export class ModelError extends Error { constructor(msg, code) { super(msg); this.name = 'ModelError'; this.code = code; } }

export function defaultCacheDir(env = process.env) {
  return env.SUPERTONIC_MODEL_DIR || path.join(KIT_CACHE_DIR, 'supertonic-3');
}
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}
async function download(url, dest, expectedBytes, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'frontaliere-social-explainer/1.0 (model fetch)' } });
  if (!res.ok || !res.body) throw new ModelError(`download fallito (${res.status}) ${url}`, 'DOWNLOAD');
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  if (statSync(tmp).size !== expectedBytes) { rmSync(tmp, { force: true }); throw new ModelError(`dimensione inattesa per ${url}`, 'SIZE'); }
  renameSync(tmp, dest);
}

/** @returns {Promise<{dir:string, downloaded:string[], verified:number}>} */
export async function ensureModel({ cacheDir, env = process.env, offline, fetchImpl = globalThis.fetch, files = Object.keys(MANIFEST.files).filter((f) => f !== 'LICENSE' || true), log = () => {} } = {}) {
  const dir = path.resolve(cacheDir || defaultCacheDir(env));
  const isOffline = offline ?? (env.SUPERTONIC_OFFLINE === '1');
  mkdirSync(dir, { recursive: true });
  const downloaded = [];
  for (const rel of files) {
    const spec = MANIFEST.files[rel];
    if (!spec) throw new ModelError(`file non nel manifest: ${rel}`, 'MANIFEST');
    const dest = path.join(dir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    let ok = false;
    if (existsSync(dest)) {
      const got = await sha256File(dest);
      if (got === spec.sha256) ok = true;
      else if (isOffline) throw new ModelError(`SHA-256 errato per ${rel} (atteso ${spec.sha256.slice(0, 12)}…, trovato ${got.slice(0, 12)}…): offline, nessun riscarico`, 'HASH');
      else log(`hash errato per ${rel}: riscarico una volta`);
    } else if (isOffline) throw new ModelError(`file mancante in cache e rete vietata: ${rel}`, 'MISSING');
    if (!ok) {
      await download(MANIFEST.baseUrl + rel, dest, spec.bytes, fetchImpl);
      const got = await sha256File(dest);
      if (got !== spec.sha256) { rmSync(dest, { force: true }); throw new ModelError(`SHA-256 errato dopo il download di ${rel} (atteso ${spec.sha256}, trovato ${got})`, 'HASH'); }
      downloaded.push(rel);
    }
  }
  return { dir, downloaded, verified: files.length };
}
