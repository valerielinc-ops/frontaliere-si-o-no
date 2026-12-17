// Allargamento dell'intonazione con Praat usato come ESEGUIBILE SEPARATO (GPL-3: nulla di Praat è incorporato o ridistribuito qui).
//   - il binario si scarica a runtime dalla release ufficiale, SHA-256 dell'archivio e del binario verificati, nella stessa cache del modello
//   - `PRAAT_BIN` = eseguibile scelto da te (deve dichiarare la versione del manifest, salvo PRAAT_ANY_VERSION=1)
//   - binario assente, hash errato, piattaforma o CPU non adatta (x64v3 = AVX2) = ERRORE esplicito (PraatError), mai un ripiego
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './audio.mjs';
import { sha256File, defaultCacheDir } from './model.mjs';

export const PRAAT_MANIFEST = JSON.parse(readFileSync(new URL('./praat-manifest.json', import.meta.url), 'utf8'));
export const PRAAT_SCRIPT = fileURLToPath(new URL('./praat/expand-pitch.praat', import.meta.url));
export class PraatError extends Error { constructor(msg, code) { super(msg); this.name = 'PraatError'; this.code = code; } }

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { maxBuffer: 16 << 20, timeout: 180000, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
});

export function platformKey(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return 'darwin';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  throw new PraatError(`Praat ${PRAAT_MANIFEST.version}: piattaforma non supportata (${platform}/${arch}); imposta PRAAT_BIN`, 'PLATFORM');
}

/** Linux x64: la build «x64v3» richiede AVX2, BMI2 e FMA: se la CPU non li ha, errore (non si cade su un'altra build). */
export function checkCpu(flagsText, need) {
  const have = new Set(String(flagsText).split(/\s+/u));
  const missing = need.filter((f) => !have.has(f));
  if (missing.length) throw new PraatError(`la CPU non ha ${missing.join(', ')}: la build Praat ${PRAAT_MANIFEST.version} x64v3 non può girare qui`, 'CPU');
}

export function praatCacheDir({ cacheDir, env = process.env } = {}) {
  return path.join(path.resolve(cacheDir || defaultCacheDir(env)), `praat-${PRAAT_MANIFEST.version}`);
}

async function download(url, dest, bytes, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'frontaliere-social-explainer/1.0 (praat fetch)' } });
  if (!res.ok || !res.body) throw new PraatError(`download fallito (${res.status}) ${url}`, 'DOWNLOAD');
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  if (statSync(tmp).size !== bytes) { rmSync(tmp, { force: true }); throw new PraatError(`dimensione inattesa per ${url}`, 'SIZE'); }
  renameSync(tmp, dest);
}

async function extract(key, archive, destDir, spec) {
  if (key === 'linux-x64') {
    await run('tar', ['-xzf', archive, '-C', destDir, spec.binary]);
  } else {
    const mnt = mkdtempSync(path.join(os.tmpdir(), 'praat-dmg-'));
    try {
      await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mnt, archive]);
      try { await run('cp', ['-R', path.join(mnt, 'Praat.app'), destDir]); } finally { await run('hdiutil', ['detach', mnt, '-quiet']).catch(() => {}); }
    } finally { rmSync(mnt, { recursive: true, force: true }); }
  }
}

/** @returns {Promise<{bin:string, source:'env'|'cache'|'download', version:string}>} */
export async function ensurePraat({ cacheDir, env = process.env, offline, fetchImpl = globalThis.fetch, platform = process.platform, arch = process.arch, cpuinfo, log = () => {} } = {}) {
  if (env.PRAAT_BIN) {
    const bin = path.resolve(env.PRAAT_BIN);
    if (!existsSync(bin)) throw new PraatError(`PRAAT_BIN non esiste: ${bin}`, 'MISSING');
    let out; try { ({ stdout: out } = await run(bin, ['--version'], { timeout: 30000 })); } catch (e) { throw new PraatError(`PRAAT_BIN non eseguibile (${bin}): ${String(e.stderr || e.message).slice(0, 200)}`, 'EXEC'); }
    if (!out.includes(PRAAT_MANIFEST.version) && env.PRAAT_ANY_VERSION !== '1') throw new PraatError(`PRAAT_BIN dichiara «${out.trim()}», atteso ${PRAAT_MANIFEST.version} (PRAAT_ANY_VERSION=1 per accettare un'altra versione: i risultati cambiano)`, 'VERSION');
    return { bin, source: 'env', version: out.trim() };
  }
  const key = platformKey(platform, arch); const spec = PRAAT_MANIFEST.platforms[key];
  if (key === 'linux-x64') checkCpu(cpuinfo ?? (existsSync('/proc/cpuinfo') ? readFileSync('/proc/cpuinfo', 'utf8').split('\n').find((l) => l.startsWith('flags')) ?? '' : ''), spec.cpuFlags);
  const isOffline = offline ?? (env.SUPERTONIC_OFFLINE === '1');
  const dir = praatCacheDir({ cacheDir, env }); const bin = path.join(dir, spec.binary);
  if (existsSync(bin)) {
    const got = await sha256File(bin);
    if (got === spec.binarySha256) return { bin, source: 'cache', version: PRAAT_MANIFEST.version };
    if (isOffline) throw new PraatError(`SHA-256 errato per il binario Praat in cache (atteso ${spec.binarySha256.slice(0, 12)}…, trovato ${got.slice(0, 12)}…): offline, nessun riscarico`, 'HASH');
    log('binario Praat con hash errato: lo riscarico una volta'); rmSync(dir, { recursive: true, force: true });
  } else if (isOffline) throw new PraatError(`binario Praat assente in cache (${bin}) e rete vietata (imposta PRAAT_BIN o scarica con la rete)`, 'MISSING');

  // Il fetch diretto a github.com è ammesso solo in CI (GITHUB_ACTIONS) o con un fetch iniettato (test). In locale le regole del
  // workspace vietano agli agenti l'accesso diretto a GitHub: si scarica con `gh` (coordinatore) e si indica l'eseguibile con PRAAT_BIN.
  if (fetchImpl === globalThis.fetch && env.GITHUB_ACTIONS !== 'true') {
    const hint = key === 'darwin'
      ? `hdiutil attach -nobrowse -readonly -mountpoint /tmp/praat-dmg ${spec.archive} && cp -R /tmp/praat-dmg/Praat.app ${dir}/ && hdiutil detach /tmp/praat-dmg`
      : `tar -xzf ${spec.archive} -C ${dir} ${spec.binary}`;
    throw new PraatError(`binario Praat ${PRAAT_MANIFEST.version} assente in cache (${bin}) e fuori da GitHub Actions il download diretto da github.com non è ammesso. `
      + `Scaricalo con: gh release download v${PRAAT_MANIFEST.version} --repo praat/praat.github.io --pattern ${spec.archive} --dir <cartella>; poi estrailo (${hint}) `
      + `oppure imposta PRAAT_BIN=/percorso/${spec.binary}. L'hash SHA-256 è verificato a ogni uso.`, 'LOCAL_FETCH');
  }
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, spec.archive);
  try {
    await download(spec.url, archive, spec.bytes, fetchImpl);
    const ah = await sha256File(archive);
    if (ah !== spec.sha256) throw new PraatError(`SHA-256 errato per ${spec.archive} (atteso ${spec.sha256}, trovato ${ah})`, 'HASH');
    await extract(key, archive, dir, spec);
    if (!existsSync(bin)) throw new PraatError(`il binario atteso manca dopo l'estrazione: ${spec.binary}`, 'EXTRACT');
    const bh = await sha256File(bin);
    if (bh !== spec.binarySha256) throw new PraatError(`SHA-256 errato per il binario estratto ${spec.binary} (atteso ${spec.binarySha256}, trovato ${bh})`, 'HASH');
    chmodSync(bin, 0o755);
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; } finally { rmSync(archive, { force: true }); rmSync(`${archive}.part`, { force: true }); }
  return { bin, source: 'download', version: PRAAT_MANIFEST.version };
}

function encodeWavFloat32(x, sr) {
  const buf = Buffer.alloc(44 + x.length * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + x.length * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(32, 34);
  buf.write('data', 36); buf.writeUInt32LE(x.length * 4, 40);
  for (let i = 0; i < x.length; i++) buf.writeFloatLE(x[i], 44 + i * 4);
  return buf;
}

/** Allarga l'escursione di F0 attorno alla mediana (f' = med·(f/med)^factor), durata invariata. Errore esplicito se Praat fallisce. */
export async function expandPitch(samples, sampleRate, { factor = 1.25, floor = 70, ceil = 450, bin }) {
  if (!bin) throw new PraatError('manca il binario Praat (chiama ensurePraat)', 'MISSING');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'praat-'));
  try {
    const inp = path.join(dir, 'in.wav'); const out = path.join(dir, 'out.wav');
    writeFileSync(inp, encodeWavFloat32(samples, sampleRate));
    try {
      await run(bin, ['--FULL-TRUST', '--run', '--no-pref-files', PRAAT_SCRIPT, inp, out, String(factor), String(floor), String(ceil)], { cwd: dir });
    } catch (e) { throw new PraatError(`Praat ha fallito (${e.code ?? e.signal ?? ''}): ${String(e.stderr || e.stdout || e.message).slice(0, 400)}`, 'RUN'); }
    if (!existsSync(out)) throw new PraatError('Praat non ha scritto il file di uscita', 'RUN');
    const y = readWav(out);
    if (y.sampleRate !== sampleRate || Math.abs(y.samples.length - samples.length) > sampleRate * 0.05) throw new PraatError(`uscita Praat incoerente (${y.samples.length} campioni a ${y.sampleRate} Hz invece di ${samples.length} a ${sampleRate})`, 'OUTPUT');
    for (let i = 0; i < y.samples.length; i++) if (!Number.isFinite(y.samples[i])) throw new PraatError('uscita Praat con campioni non finiti', 'OUTPUT');
    const res = new Float32Array(samples.length); res.set(y.samples.subarray(0, samples.length));
    return res;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
