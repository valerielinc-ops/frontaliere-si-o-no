#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
 * R, W and D together are every archive page the builder's own list knew of, and
 * only those can be skipped. A page kept by an earlier publication must appear in
 * one of them. One that closed after that list was made is in none, was rendered
 * until now, and may vanish: a few do in every build. More than that, or no line at all for a shard with
 * archive pages, means the list is not the one of these pages: the shard stops.
 *
 * The list travels on its own, so the build also declares it in the footer of
 * its incremental manifest (`retained`, see describeRetainedList). A build that
 * left pages out and whose list got lost, or is another one, is stopped by
 * that declaration instead of being read as a build that removed them.
 *
 * The published snapshot marks every entry kept this way (`carried`), and the
 * shard counts them in `.shard-carried`. Whoever publishes next, with or without
 * a list, must render those pages, keep them or declare them dropped.
 *
 * A shard that must shrink past the guards, or change layout, while it keeps
 * pages is stopped too. The way out is a build that renders everything.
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

/** What the build declares in its manifest footer about the list it wrote. */
export function describeRetainedList(file) {
  const data = fs.readFileSync(file);
  return {
    sha256: createHash('sha256').update(data).digest('hex'),
    retained: data.toString('utf8').split('\n').filter((line) => line.startsWith('R\t')).length,
  };
}

/** Last record of a manifest, without parsing the rest. Null when unreadable. */
function manifestFooter(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, 1 << 20));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const footer = JSON.parse(tail.toString('utf8').trimEnd().split('\n').pop());
    return footer?.type === 'footer' ? footer : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The list that applies to this shard, or null when the build rendered every
 * page. The manifest of the build decides, not the presence of the list.
 */
export function resolveRetainedList({ manifest, dir, locale, scope }) {
  const footer = manifestFooter(manifest);
  const file = dir ? path.join(dir, `${locale}.txt`) : '';
  const present = file !== '' && fs.existsSync(file);
  if (!footer?.retained) {
    if (present) throw new Error('retained list: presente ma non dichiarata dal manifest della build');
    // With the option in use, an unreadable manifest cannot say "nothing kept".
    if (dir && !footer) throw new Error('retained list: manifest della build assente o illeggibile');
    return null;
  }
  if (!present) throw new Error(`retained list: la build dichiara ${footer.retained.retained} pagine conservate ma l'elenco manca`);
  const actual = describeRetainedList(file);
  if (actual.sha256 !== footer.retained.sha256 || actual.retained !== footer.retained.retained) {
    throw new Error('retained list: non è quella dichiarata dal manifest della build');
  }
  return { file, list: loadRetainedList(file, { locale, scope }) };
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

/** The other files the same address could be published as. */
function otherForms(file) {
  return entryFiles(file.replace(/(?:^|\/)index\.html$|\.html$/, '')).filter((form) => form !== file);
}

/** Undeclared removals a shard accepts, over its published archive pages. */
export function undeclaredLimit(archivePages) {
  return Math.max(20, Math.floor(archivePages * 0.0025));
}

/** Undeclared removals of pages never kept before: ordinary only if few. */
function judgeUndeclared(undeclared, archivePages, list) {
  if (list.R.size + list.W.size + list.D.size > 0 && undeclared.length <= undeclaredLimit(archivePages)) return [];
  return undeclared.map((file) => [file, `pagina d'archivio tolta senza essere dichiarata (${undeclared.length} su ${archivePages})`]);
}

/**
 * Published archive entries that the next tree would lose, for publications
 * that replace the whole tree with `payload`. Without a list only the entries
 * kept by an earlier publication are protected: the build rendered everything
 * it wanted online.
 */
export function findLostEntries({ entries, scope, payload, list }) {
  const lost = [];
  const undeclared = [];
  let archivePages = 0;
  for (const entry of entries) {
    if (entry.kind !== ARCHIVE_KIND) continue;
    archivePages++;
    const files = entryFiles(entry.path.slice(scope.length + 1).replace(/\/+$/, ''));
    if (files.some((file) => payload.has(file) || list?.D.has(file))) continue;
    if (entry.carried || files.some((file) => list?.R.has(file))) lost.push([entry.path, 'conservata finora, non rifatta e non dichiarata']);
    else undeclared.push(entry.path);
  }
  return { losses: list ? [...lost, ...judgeUndeclared(undeclared, archivePages, list)] : lost, undeclared };
}

/**
 * Compare the published tree with the one about to replace it. Independent of
 * how the index was built: whatever step dropped a page, it shows here.
 */
export function findLosses({ head, next, list, payload, entries, scope }) {
  const losses = [];
  const undeclared = [];
  const counts = { retained: 0, overridden: 0, declared: 0, undeclared: 0, ordinary: 0 };
  const archiveFiles = new Map();
  let archivePages = 0;
  for (const entry of entries) {
    if (entry.kind !== ARCHIVE_KIND) continue;
    archivePages++;
    for (const file of entryFiles(entry.path.slice(scope.length + 1).replace(/\/+$/, ''))) archiveFiles.set(file, entry.carried === true);
  }
  for (const file of list.R) {
    if (payload.has(file)) { counts.overridden++; continue; }
    counts.retained++;
    if (otherForms(file).some((form) => payload.has(form))) losses.push([file, 'conservata, ma la build ha scritto lo stesso indirizzo in un altro file']);
    else if (!head.has(file)) losses.push([file, 'conservata ma assente dal pubblicato']);
    else if (!next.has(file)) losses.push([file, 'conservata ma assente dal nuovo albero']);
    else if (next.get(file) !== head.get(file)) losses.push([file, 'conservata ma con byte diversi']);
    else if (!archiveFiles.has(file)) losses.push([file, 'conservata ma senza una voce d\'archivio nel pubblicato']);
  }
  for (const file of list.W) {
    if (!next.has(file)) losses.push([file, 'dichiarata scritta ma assente dal nuovo albero']);
  }
  for (const file of head.keys()) {
    if (next.has(file) || list.R.has(file) || list.W.has(file)) continue;
    if (list.D.has(file)) counts.declared++;
    else if (archiveFiles.get(file)) losses.push([file, 'conservata finora, non rifatta e non dichiarata']);
    else if (archiveFiles.has(file)) undeclared.push(file);
    else counts.ordinary++;
  }
  counts.undeclared = undeclared.length;
  losses.push(...judgeUndeclared(undeclared, archivePages, list));
  return { losses, counts, undeclared };
}

function listFiles(root) {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
}

/**
 * --manifest --dir --locale --scope            print "<list in use 0|1> <retained pages>"
 *   … --previous --payload --stage             check the index about to be pushed
 *   … --previous --root                        check a tree replaced by the files in root
 */
async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [, key, value] = /^--([a-z]+)=(.*)$/s.exec(arg) ?? [];
    if (!key) throw new Error(`argomento non valido ${arg}`);
    return [key, value];
  }));
  if (!args.manifest || !args.locale || !args.scope) throw new Error('servono --manifest, --locale e --scope');
  const list = resolveRetainedList(args)?.list ?? null;
  if (!args.previous) {
    console.log(`${list ? 1 : 0} ${list?.R.size ?? 0}`);
    return;
  }
  const { loadManifest } = await import('./incremental-manifest-report.mjs');
  const previous = await loadManifest(args.previous);
  if (!previous?.entries) throw new Error('manifest pubblicato non leggibile');
  const prefix = `${args.scope}/`;
  const entries = [...previous.entries.values()].filter((entry) => entry.path.startsWith(prefix));
  let losses;
  let undeclared;
  if (args.root) {
    ({ losses, undeclared } = findLostEntries({ entries, scope: args.scope, payload: new Set(listFiles(args.root)), list }));
    console.log(`[shard-retained] ${args.scope}: full overlay, losses=${losses.length}`);
  } else {
    if (!list) throw new Error('nessun elenco da confrontare');
    const result = findLosses({
      head: canonicalPaths(gitPaths(args.stage, ['ls-tree', '-r', '-z', 'HEAD', '--', prefix]), args.scope),
      next: canonicalPaths(gitPaths(args.stage, ['ls-files', '--stage', '-z', '--', prefix]), args.scope),
      list,
      payload: new Set(fs.readFileSync(args.payload, 'utf8').split('\0').filter(Boolean)),
      entries,
      scope: args.scope,
    });
    ({ losses, undeclared } = result);
    const { counts } = result;
    console.log(`[shard-retained] ${args.scope}: retained=${counts.retained} overridden=${counts.overridden} written=${list.W.size}`
      + ` removed-declared=${counts.declared} removed-undeclared=${counts.undeclared} removed-ordinary=${counts.ordinary} losses=${losses.length}`);
  }
  if (list && undeclared.length > 0) {
    console.log(`[shard-retained] ${args.scope}: ${undeclared.length} archive pages newer than the list are gone, first ${Math.min(20, undeclared.length)}: ${undeclared.slice(0, 20).join(' ')}`);
  }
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
