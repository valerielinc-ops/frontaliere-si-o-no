#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ARCHIVE_KIND, describeRetainedList, isRunId, ordinaryLimit, parseArchiveSignature, RETAINED_LIST_VERSION, undeclaredLimit } from '../lib/expired-archive-lane.mjs';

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
 * The published snapshot marks every entry kept this way (`carried`, the start
 * of its blob id), and the shard counts them in `.shard-carried`. Whoever
 * publishes next must render those pages, keep them or declare them dropped. A
 * build that rendered the whole archive says so in its manifest
 * (`archive.rendered`): what it did not write is what it decided to remove.
 *
 * The fast lane adds pages between two builds and may take the address of a kept
 * one, say because the job is open again. It lists them in `.shard-fast-pages`.
 * Such a page stays as the fast lane wrote it until a build renders that
 * address; a kept page that changed without being listed stops the shard.
 *
 * Pages are kept on the word of a complete build, `archive.run`: the shard must
 * carry its signature (`.shard-archive-run`). One of those pages may be offline
 * only if a publication since then removed it: `.shard-archive-changed` names
 * it, or a newer complete build signed the shard. The next build renders it.
 *
 * A shard that must shrink past the guards, or change layout, while it keeps
 * pages is stopped too. The way out is a build that renders everything.
 */
export { ARCHIVE_KIND, describeRetainedList, undeclaredLimit };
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

/**
 * Did the build that wrote this manifest render every archive page it wants
 * online? It says so with the pages it counted per shard: other entries than
 * that mean something got lost since, and nothing may be dropped on its word.
 * A build that kept pages elsewhere names the shards it rendered whole.
 */
export function renderedArchive({ footer, entries }, scope) {
  const { rendered, pages: whole, sections } = footer?.archive ?? {};
  if (rendered !== true && !(footer?.retained && Object.hasOwn(sections ?? {}, scope))) return false;
  let pages = 0;
  for (const entry of entries.values()) {
    if (entry.kind === ARCHIVE_KIND && entry.path.startsWith(`${scope}/`)) pages++;
  }
  const declared = (rendered === true ? whole?.[scope] : sections[scope]) ?? 0;
  if (declared !== pages) {
    throw new Error(`la build dichiara ${declared} pagine d'archivio rifatte in ${scope}, il suo manifest ne ha ${pages}`);
  }
  return true;
}

/** Digits of a blob id in the snapshot: enough to notice another file. */
export const CARRIED_OID_DIGITS = 16;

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
  if (!isRunId(footer.archive?.run)) throw new Error('retained list: la build non dice da quale build completa dipende');
  return { file, list: loadRetainedList(file, { locale, scope }), run: footer.archive.run };
}

/** Files a manifest entry can be published as, relative to the shard scope. */
export function entryFiles(relativeBase) {
  return relativeBase === ''
    ? ['index.html']
    : [`${relativeBase}/index.html`, `${relativeBase}.html`, relativeBase];
}

/** Lines of `.shard-fast-pages`, relative to the shard scope. */
export function readFastPages(file) {
  return new Set(file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
}

/** File → blob id of a published or staged tree, under `scope` and relative to it. */
export function treeFiles(stage, tree, scope) {
  return canonicalPaths(gitPaths(stage, ['ls-tree', '-r', '-z', tree, '--', `${scope}/`]), scope);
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

/** Undeclared removals of pages never kept before: ordinary only if few. */
function judgeUndeclared(undeclared, archivePages, list) {
  if (list.R.size + list.W.size + list.D.size > 0 && undeclared.length <= undeclaredLimit(archivePages)) return [];
  return undeclared.map((file) => [file, `pagina d'archivio tolta senza essere dichiarata (${undeclared.length} su ${archivePages})`]);
}

/**
 * Published archive entries that the next tree would lose, for publications
 * that replace the whole tree with `payload`. Without a list only the entries
 * kept by an earlier publication are protected, and the build may drop them too
 * when it `rendered` the whole archive, or all of this shard.
 */
export function findLostEntries({ entries, scope, payload, list, rendered = false }) {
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
  if (rendered) return { losses: [], undeclared, dropped: lost.map(([page]) => page) };
  return { losses: list ? [...lost, ...judgeUndeclared(undeclared, archivePages, list)] : lost, undeclared };
}

/**
 * Compare the published tree with the one about to replace it. Independent of
 * how the index was built: whatever step dropped a page, it shows here.
 * `rendered`: the build says it wrote every archive page of this shard, so the
 * ones it lacks are gone on purpose, as after a complete build.
 */
export function findLosses({ head, next, list, payload, entries, scope, fast = new Set(), removedSince = () => false, rendered = false }) {
  const losses = [];
  const dropped = [];
  const undeclared = [];
  const gone = [];
  const ordinary = [];
  const counts = { retained: 0, fast: 0, gone: 0, overridden: 0, declared: 0, undeclared: 0, ordinary: 0 };
  const archiveFiles = new Map();
  let archivePages = 0;
  for (const entry of entries) {
    if (entry.kind !== ARCHIVE_KIND) continue;
    archivePages++;
    for (const file of entryFiles(entry.path.slice(scope.length + 1).replace(/\/+$/, ''))) archiveFiles.set(file, entry.carried);
  }
  for (const file of list.R) {
    if (payload.has(file)) { counts.overridden++; continue; }
    counts.retained++;
    if (otherForms(file).some((form) => payload.has(form))) losses.push([file, 'conservata, ma la build ha scritto lo stesso indirizzo in un altro file']);
    else if (!head.has(file)) (removedSince(file) ? gone : losses).push([file, 'conservata ma assente dal pubblicato']);
    else if (!next.has(file)) losses.push([file, 'conservata ma assente dal nuovo albero']);
    else if (next.get(file) !== head.get(file)) losses.push([file, 'conservata ma con byte diversi']);
    else if (!archiveFiles.has(file)) losses.push([file, 'conservata ma senza una voce d\'archivio nel pubblicato']);
    else if (fast.has(file)) counts.fast++;
    else if (archiveFiles.get(file) && !head.get(file).startsWith(archiveFiles.get(file))) losses.push([file, 'conservata ma cambiata online dopo l\'ultima pubblicazione']);
  }
  for (const file of list.W) {
    if (!next.has(file)) losses.push([file, 'dichiarata scritta ma assente dal nuovo albero']);
  }
  for (const file of head.keys()) {
    if (next.has(file) || list.R.has(file) || list.W.has(file)) continue;
    if (list.D.has(file)) counts.declared++;
    else if (archiveFiles.get(file) && rendered) dropped.push(file);
    else if (archiveFiles.get(file)) losses.push([file, 'conservata finora, non rifatta e non dichiarata']);
    else if (archiveFiles.has(file)) undeclared.push(file);
    else ordinary.push(file);
  }
  counts.undeclared = undeclared.length;
  counts.ordinary = ordinary.length;
  counts.gone = gone.length;
  if (gone.length > undeclaredLimit(archivePages)) losses.push(...gone);
  if (!rendered) losses.push(...judgeUndeclared(undeclared, archivePages, list));
  return { losses, counts, undeclared, dropped, gone: gone.map(([file]) => file), ordinary, published: head.size };
}

/**
 * --manifest --dir --locale --scope      print "<list in use 0|1> <retained pages> <run or ->"
 *   … --rendered                         succeed only after a build of the whole archive
 *   … --previous --stage --tree          check a tree that replaces the published one
 *     … --base --payload --signature [--fast --changed]   … built as changes to that commit
 *   … --notice                           file for what someone should look at, although it publishes
 * Exit code 3: the published manifest is missing, or of another version.
 */
async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [, key, value] = /^--([a-z]+)=(.*)$/s.exec(arg) ?? [];
    if (!key) throw new Error(`argomento non valido ${arg}`);
    return [key, value];
  }));
  if (!args.manifest || !args.locale || !args.scope) throw new Error('servono --manifest, --locale e --scope');
  const { loadManifest } = await import('./incremental-manifest-report.mjs');
  // The log of a green run is read by nobody: report-shard-push-failure.mjs
  // opens an issue with these.
  const notice = (text) => { if (args.notice) fs.appendFileSync(args.notice, `${text}\n`); };
  if (args.rendered) {
    if (!renderedArchive(await loadManifest(args.manifest), args.scope)) throw new Error('nessuna dichiarazione nel manifest della build');
    return;
  }
  const { list = null, run: reliesOn } = resolveRetainedList(args) ?? {};
  if (!args.previous) {
    // A complete build signs the shard only if its manifest has every page it
    // counted. If not, it publishes unsigned, unless pages were kept there.
    const own = list ? null : manifestFooter(args.manifest)?.archive;
    let signs = own?.rendered === true && isRunId(own.run);
    try {
      signs &&= renderedArchive(await loadManifest(args.manifest), args.scope);
    } catch (error) {
      signs = false;
      console.error(`::warning::[shard-retained] ${args.scope}: ${error.message}`);
      notice(error.message);
    }
    console.log(`${list ? 1 : 0} ${list?.R.size ?? 0} ${reliesOn ?? (signs ? own.run : '-')}`);
    return;
  }
  let rendered = false;
  try {
    rendered = renderedArchive(await loadManifest(args.manifest), args.scope);
    if (rendered && list?.R.size > 0) throw new Error(`la build dichiara di aver rifatto tutto ${args.scope} e insieme ${list.R.size} pagine conservate`);
  } catch (error) {
    // With a list the ordinary checks still hold: only the word of the build is lost.
    if (!list || list.R.size > 0) throw error;
    console.error(`::warning::[shard-retained] ${args.scope}: ${error.message}`);
  }
  const previous = await loadManifest(args.previous).catch((error) => ({ error }));
  if (!previous?.entries) {
    console.error(`[shard-retained] ${args.scope}: manifest pubblicato non leggibile${previous?.error ? `: ${previous.error.message}` : ''}`);
    process.exitCode = 3;
    return;
  }
  const prefix = `${args.scope}/`;
  const entries = [...previous.entries.values()].filter((entry) => entry.path.startsWith(prefix));
  const next = treeFiles(args.stage, args.tree, args.scope);
  let result;
  if (list && args.base) {
    const signature = parseArchiveSignature(args.signature);
    if (list.R.size > 0 && !signature.includes(reliesOn)) throw new Error(`l'elenco dipende dalla build ${reliesOn}, lo shard è firmato da ${signature.join(' ') || 'nessuna'}`);
    const changed = readFastPages(args.changed);
    result = findLosses({
      head: treeFiles(args.stage, args.base, args.scope),
      next,
      list,
      payload: new Set(fs.readFileSync(args.payload, 'utf8').split('\0').filter(Boolean)),
      entries,
      scope: args.scope,
      fast: readFastPages(args.fast),
      removedSince: (file) => signature[0] !== reliesOn || changed.has(file),
      rendered,
    });
    const { counts, losses } = result;
    console.log(`[shard-retained] ${args.scope}: retained=${counts.retained} (fast-lane=${counts.fast}) overridden=${counts.overridden} written=${list.W.size}`
      + ` removed-declared=${counts.declared} removed-undeclared=${counts.undeclared} removed-ordinary=${counts.ordinary} losses=${losses.length} already-gone=${counts.gone}${rendered ? ' shard rendered whole' : ''}`);
  } else {
    result = findLostEntries({ entries, scope: args.scope, payload: next, list, rendered });
    console.log(`[shard-retained] ${args.scope}: ${list ? 'list without kept pages' : 'no list'}, archive rendered=${rendered ? 'yes' : 'not declared'}, losses=${result.losses.length}`);
  }
  const { losses, undeclared, dropped = [], gone = [], ordinary = [], published = 0 } = result;
  const report = (pages, text) => {
    if (pages.length > 0) console.log(`[shard-retained] ${args.scope}: ${pages.length} ${text}, first ${Math.min(20, pages.length)}: ${pages.slice(0, 20).join(' ')}`);
  };
  if (list) report(undeclared, 'archive pages newer than the list are gone');
  if (gone.length > 0) console.log(`::warning::${args.scope}: ${gone.length} pages to keep are not online`);
  report(gone, 'pages to keep had already left the shard; noted in it, the next build renders them');
  report(dropped, 'pages kept so far are gone, by a build that rendered every archive page here');
  // Not a refusal: jobs that opened again move that many in one night on a small
  // shard, and nothing else could ever publish it. But someone should look.
  const limit = undeclaredLimit(entries.filter((entry) => entry.kind === ARCHIVE_KIND).length);
  if (dropped.length > limit) {
    console.log(`::warning::${args.scope}: ${dropped.length} archive pages kept so far were not rendered by a build of the whole archive (usually up to ${limit}) — published without them, addresses in the log`);
    notice(`${dropped.length} pagine d'archivio conservate finora non sono state rifatte da una build completa (di solito al massimo ${limit}), prime ${Math.min(20, dropped.length)}: ${dropped.slice(0, 20).join(' ')}`);
  }
  // Another plugin that counts pages on disk writes less when some are only
  // online. Not a refusal either: the open jobs of the shard would stop too.
  if (losses.length === 0 && ordinary.length > ordinaryLimit(published)) {
    const share = `${(100 * ordinary.length / published).toFixed(2)}%`;
    console.log(`::warning::${args.scope}: ${ordinary.length} pages that are not archive ones removed by a build that kept some of those online (${share} of ${published} files, usually up to ${ordinaryLimit(published)}) — published without them, addresses in the log`);
    report(ordinary, 'pages that are not archive ones are gone');
    notice(`${ordinary.length} pagine che non sono d'archivio tolte da una build corta (${share} di ${published} file, di solito al massimo ${ordinaryLimit(published)}), prime ${Math.min(20, ordinary.length)}: ${ordinary.slice(0, 20).map((file) => `${args.scope}/${file}`).join(' ')}`);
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
