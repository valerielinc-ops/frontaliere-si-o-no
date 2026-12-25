#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Archive pages a build deliberately did not render, declared one file per line
 * so the shard publisher keeps them instead of reading their absence as a
 * deletion. One list per locale, paths relative to dist:
 *
 *   {"type":"header","version":1,"locale":"en"}
 *   R<TAB>en/find-jobs-uri/a/index.html   retained: not rendered, stays published
 *   W<TAB>en/find-jobs-uri/b/index.html   written: rendered by this build
 *   D<TAB>en/find-jobs-uri/c/index.html   dropped: this build decided to remove it
 *   {"type":"footer","rows":3}
 *
 * R, W and D together are every archive page the builder knew of. A published
 * archive page that disappears without a D line is a loss, and stops the shard.
 */
export const RETAINED_LIST_VERSION = 1;
export const ARCHIVE_KIND = 'expired-soft-landing';
const STATES = ['R', 'W', 'D'];

function assertSafePath(file) {
  if (file.startsWith('/') || file.includes('\\') || file.includes('\0')
      || file.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`retained list: path non sicuro ${JSON.stringify(file)}`);
  }
}

/**
 * Rows under `scope`, as paths relative to it. Throws on anything but a
 * complete, well-formed list for `locale`: a truncated one would declare fewer
 * retained pages than the build skipped.
 */
export function loadRetainedList(file, { locale, scope }) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  if (lines.pop() !== '') throw new Error('retained list: ultima riga incompleta');
  const parse = (line, type) => {
    let value;
    try { value = JSON.parse(line ?? ''); } catch { /* reported below */ }
    if (value?.type !== type) throw new Error(`retained list: ${type} mancante`);
    return value;
  };
  const header = parse(lines.shift(), 'header');
  const footer = parse(lines.pop(), 'footer');
  if (header.version !== RETAINED_LIST_VERSION) throw new Error(`retained list: versione ${header.version} non supportata`);
  if (header.locale !== locale) throw new Error(`retained list: lingua ${header.locale}, attesa ${locale}`);
  if (footer.rows !== lines.length) throw new Error(`retained list: ${lines.length} righe, il footer ne dichiara ${footer.rows}`);
  const prefix = scope ? `${scope}/` : '';
  const seen = new Set();
  const list = { R: new Set(), W: new Set(), D: new Set() };
  for (const line of lines) {
    const state = line[0];
    const target = line.slice(2);
    if (!STATES.includes(state) || line[1] !== '\t') throw new Error(`retained list: riga non valida ${JSON.stringify(line)}`);
    assertSafePath(target);
    if (seen.has(target)) throw new Error(`retained list: path ripetuto ${target}`);
    seen.add(target);
    if (target.startsWith(prefix)) list[state].add(target.slice(prefix.length));
  }
  return list;
}

/** Files a manifest entry can be published as, relative to the shard scope. */
export function entryFiles(relativeBase) {
  return relativeBase === ''
    ? ['index.html']
    : [`${relativeBase}/index.html`, `${relativeBase}.html`, relativeBase];
}

function gitPaths(stage, args) {
  const out = execFileSync('git', ['-C', stage, '-c', 'core.quotePath=false', ...args], { maxBuffer: 4 * 1024 ** 3 });
  const paths = new Map();
  for (const record of out.toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const oid = record.slice(0, tab).split(' ').find((field) => /^[0-9a-f]{40,64}$/.test(field));
    paths.set(record.slice(tab + 1), oid);
  }
  return paths;
}

/** `_tree/<bucket>/<entry>/…` → `<entry>/…`: the list and the manifest are canonical. */
function canonicalPaths(paths, scope) {
  const out = new Map();
  for (const [file, oid] of paths) {
    out.set(file.slice(scope.length + 1).replace(/^_tree\/[^/]+\//, ''), oid);
  }
  return out;
}

/**
 * Compare the published tree with the one about to replace it. Independent of
 * how the index was built: whatever step dropped a page, it shows here.
 */
export function findLosses({ head, next, list, payload, archiveFiles }) {
  const losses = [];
  const counts = { retained: 0, overridden: 0, declared: 0, ordinary: 0 };
  for (const file of list.R) {
    if (payload.has(file)) { counts.overridden++; continue; }
    counts.retained++;
    if (!head.has(file)) losses.push([file, 'conservata ma assente dal pubblicato']);
    else if (!next.has(file)) losses.push([file, 'conservata ma assente dal nuovo albero']);
    else if (next.get(file) !== head.get(file)) losses.push([file, 'conservata ma con byte diversi']);
  }
  for (const file of list.W) {
    if (!next.has(file)) losses.push([file, 'dichiarata scritta ma assente dal nuovo albero']);
  }
  for (const file of head.keys()) {
    if (next.has(file) || list.R.has(file) || list.W.has(file)) continue;
    if (list.D.has(file)) counts.declared++;
    else if (archiveFiles.has(file)) losses.push([file, 'pagina d\'archivio tolta senza essere dichiarata']);
    else counts.ordinary++;
  }
  return { losses, counts };
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [, key, value] = /^--([a-z]+)=(.*)$/s.exec(arg) ?? [];
    if (!key) throw new Error(`argomento non valido ${arg}`);
    return [key, value];
  }));
  if (!args.list || !args.locale || !args.scope) throw new Error('servono --list, --locale e --scope');
  const list = loadRetainedList(args.list, args);
  if (!args.stage) {
    console.log(list.R.size);
    return;
  }
  const { loadManifest } = await import('./incremental-manifest-report.mjs');
  const previous = await loadManifest(args.previous);
  if (!previous?.entries) throw new Error('manifest pubblicato non leggibile');
  const prefix = `${args.scope}/`;
  const archiveFiles = new Set();
  for (const entry of previous.entries.values()) {
    if (entry.kind !== ARCHIVE_KIND || !entry.path.startsWith(prefix)) continue;
    for (const file of entryFiles(entry.path.slice(prefix.length).replace(/\/+$/, ''))) archiveFiles.add(file);
  }
  const { losses, counts } = findLosses({
    head: canonicalPaths(gitPaths(args.stage, ['ls-tree', '-r', '-z', 'HEAD', '--', prefix]), args.scope),
    next: canonicalPaths(gitPaths(args.stage, ['ls-files', '--stage', '-z', '--', prefix]), args.scope),
    list,
    payload: new Set(fs.readFileSync(args.payload, 'utf8').split('\0').filter(Boolean)),
    archiveFiles,
  });
  console.log(`[shard-retained] ${args.scope}: retained=${counts.retained} overridden=${counts.overridden} written=${list.W.size}`
    + ` removed-declared=${counts.declared} removed-ordinary=${counts.ordinary} losses=${losses.length}`);
  if (losses.length === 0) return;
  for (const [file, reason] of losses.slice(0, 10)) console.error(`[shard-retained] ${file}: ${reason}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`shard-retained: ${error?.message || error}`);
    process.exitCode = 1;
  });
}
