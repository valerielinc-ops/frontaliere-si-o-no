// Traccia degli accessi falliti al filesystem del checkout, per provare che lo sparse non manca di niente.
//
//   NODE_OPTIONS="--import=/opt/crawler-runner/fs-trace.mjs" FS_TRACE_ROOT=<checkout> FS_TRACE_DIR=<dir> node ...
//
// Registra, per ogni processo node (anche worker e figli, che ereditano NODE_OPTIONS), un file
// `<dir>/<pid>.tsv` con righe `<path relativo alla radice>\t<tipo>`:
//   miss     ENOENT, o existsSync/stat senza eccezione che dice "non c'e'" (existsSync falso)
//   readdir  elenco di una cartella (serve a vedere gli elenchi parziali, non e' un errore)
// Solo i path sotto le cartelle osservate, solo nomi (mai contenuti), una riga per path e tipo.
// Senza FS_TRACE_ROOT e FS_TRACE_DIR non fa niente. Non cambia mai il risultato delle chiamate.
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

function realRoot(value) {
  if (!value) return '';
  try { return fs.realpathSync(path.resolve(value)); } catch { return path.resolve(value); }  // process.cwd() e' gia' reale (macOS: /private/tmp)
}
const ROOT = realRoot(process.env.FS_TRACE_ROOT);
const OUT_DIR = process.env.FS_TRACE_DIR ? path.resolve(process.env.FS_TRACE_DIR) : '';
const WATCHED = new Set(['data', 'scripts', 'functions', 'build-plugins', 'packages', 'components', 'services', 'constants', '.github', 'infra']);

if (ROOT && OUT_DIR) install();

function install() {
  const appendFileSync = fs.appendFileSync.bind(fs);
  const mkdirSync = fs.mkdirSync.bind(fs);
  mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `${process.pid}.tsv`);
  const seen = new Set();

  function relativeOf(target) {
    let text;
    if (typeof target === 'string') text = target;
    else if (target instanceof URL) { if (target.protocol !== 'file:') return null; text = decodeURIComponent(target.pathname); }
    else if (Buffer.isBuffer(target)) text = target.toString('utf8');
    else return null;
    const abs = path.resolve(text);
    if (abs !== ROOT && !abs.startsWith(`${ROOT}${path.sep}`)) return null;
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (!rel || !WATCHED.has(rel.split('/')[0])) return null;
    return rel;
  }
  function record(target, kind) {
    const rel = relativeOf(target);
    if (!rel) return;
    const line = `${rel}\t${kind}\n`;
    if (seen.has(line)) return;
    seen.add(line);
    try { appendFileSync(outFile, line); } catch { /* la traccia non deve mai rompere il crawler */ }
  }
  const isMissing = (error) => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

  // existsSync: falso = miss.
  const originalExists = fs.existsSync;
  fs.existsSync = function existsSync(target) {
    const result = originalExists.call(fs, target);
    if (!result) record(target, 'miss');
    return result;
  };

  // Sincrone che lanciano ENOENT.
  for (const name of ['readFileSync', 'accessSync', 'openSync', 'readlinkSync', 'realpathSync', 'statSync', 'lstatSync', 'readdirSync', 'opendirSync']) {
    const original = fs[name];
    if (typeof original !== 'function') continue;
    fs[name] = function traced(target, ...rest) {
      try {
        const result = original.call(fs, target, ...rest);
        if (name === 'readdirSync' || name === 'opendirSync') record(target, 'readdir');
        // statSync/lstatSync con { throwIfNoEntry: false } restituiscono undefined.
        if (result === undefined && (name === 'statSync' || name === 'lstatSync')) record(target, 'miss');
        return result;
      } catch (error) {
        if (isMissing(error)) record(target, 'miss');
        throw error;
      }
    };
    Object.assign(fs[name], original); // p.es. realpathSync.native
  }

  // Promise.
  const promises = fs.promises;
  for (const name of ['readFile', 'access', 'open', 'stat', 'lstat', 'readdir', 'readlink', 'realpath']) {
    const original = promises[name];
    if (typeof original !== 'function') continue;
    promises[name] = async function tracedPromise(target, ...rest) {
      try {
        const result = await original.call(promises, target, ...rest);
        if (name === 'readdir') record(target, 'readdir');
        return result;
      } catch (error) {
        if (isMissing(error)) record(target, 'miss');
        throw error;
      }
    };
  }

  // Callback: l'errore arriva come primo argomento della callback.
  for (const name of ['readFile', 'access', 'open', 'stat', 'lstat', 'readdir']) {
    const original = fs[name];
    if (typeof original !== 'function') continue;
    fs[name] = function tracedCallback(target, ...rest) {
      const last = rest.length - 1;
      if (last >= 0 && typeof rest[last] === 'function') {
        const callback = rest[last];
        rest[last] = function wrapped(error, ...results) {
          if (isMissing(error)) record(target, 'miss');
          else if (!error && name === 'readdir') record(target, 'readdir');
          return callback.call(this, error, ...results);
        };
      }
      return original.call(fs, target, ...rest);
    };
  }
  const originalExistsCallback = fs.exists;
  if (typeof originalExistsCallback === 'function') {
    fs.exists = function exists(target, callback) {
      return originalExistsCallback.call(fs, target, (result) => { if (!result) record(target, 'miss'); callback(result); });
    };
  }

  // I moduli ESM che importano { existsSync } da 'node:fs' vedono le versioni sostituite.
  syncBuiltinESMExports();
}
