// THROWAWAY BENCH. What one simulated publication did to one shard.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVE_KIND, entryFiles, loadRetainedList, treeFiles } from '../ci/shard-retained.mjs';
import { loadManifest } from '../ci/incremental-manifest-report.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => { const at = arg.indexOf('='); return [arg.slice(2, at), arg.slice(at + 1)]; }));

if (args.summary) {
  const rows = fs.readdirSync(args.summary).filter((file) => file.endsWith('.json') && file !== 'summary.json').map((file) => JSON.parse(fs.readFileSync(path.join(args.summary, file), 'utf8')));
  const done = rows.filter((row) => !row.skipped);
  const sum = (key) => done.reduce((total, row) => total + (row[key] ?? 0), 0);
  const keys = ['added', 'modified', 'same', 'kept', 'removed', 'removedActive', 'removedArchive', 'removedPlain', 'removedDeclared', 'removedUnexplained', 'missingFromDist', 'notInBuild'];
  const summary = { locale: args.locale, shards: done.length, skipped: rows.length - done.length, published: done.filter((row) => row.published).length,
    failed: [...args.sections.split(' ').filter((name) => !rows.some(({ section }) => section === name)).map((name) => `${name} (no report)`), ...done.filter((row) => row.rc !== 0).map((row) => row.section)], fallbacks: done.filter((row) => row.fallback).map((row) => `${row.section}: ${row.fallback}`),
    ...Object.fromEntries(keys.map((key) => [key, sum(key)])) };
  fs.writeFileSync(path.join(args.summary, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log(`[sim] ${JSON.stringify(summary)}`);
  for (const row of done) console.log(`[sim] ${args.locale} ${row.section} rc=${row.rc} mode=${row.fallback ? 'FALLBACK' : 'delta'} ${keys.map((key) => `${key}=${row[key]}`).join(' ')} run=${row.signature || '-'}`);
} else {
  const { section, sub, locale, remote, before, dist, out } = args;
  const git = (...rest) => execFileSync('git', ['-C', remote, ...rest], { encoding: 'utf8', maxBuffer: 2 ** 31 - 1, stdio: ['ignore', 'pipe', 'ignore'] });
  const show = (commit, file) => { try { return git('show', `${commit}:${file}`); } catch { return ''; } };
  const after = git('rev-parse', 'refs/heads/main').trim();
  const old = treeFiles(remote, before, sub);
  const now = treeFiles(remote, after, sub);
  const kinds = new Map();
  const previous = path.join(path.dirname(remote), `${section}.previous.jsonl`);
  fs.writeFileSync(previous, show(before, `.deploy-manifest/v1/${locale}.jsonl`));
  try {
    for (const entry of (await loadManifest(previous)).entries.values()) {
      if (entry.path.startsWith(`${sub}/`)) for (const file of entryFiles(entry.path.slice(sub.length + 1).replace(/\/+$/, ''))) kinds.set(file, entry.kind);
    }
  } catch (error) { console.log(`::warning::${section}-${locale}: published manifest unreadable: ${error.message}`); }
  fs.rmSync(previous);
  const list = args.list && fs.existsSync(args.list) ? loadRetainedList(args.list, { locale, scope: sub }) : { R: new Set(), W: new Set(), D: new Set() };
  const inDist = new Set();
  const root = path.join(dist, sub);
  for (const stack = ['']; stack.length > 0;) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) stack.push(file); else inDist.add(file);
    }
  }
  const row = { section, rc: Number(args.rc), before, after, published: after !== before, files: { before: old.size, after: now.size, dist: inDist.size }, listed: { R: list.R.size, W: list.W.size, D: list.D.size },
    added: 0, modified: 0, same: 0, kept: 0, removed: 0, removedActive: 0, removedArchive: 0, removedPlain: 0, removedDeclared: 0, removedUnexplained: 0, missingFromDist: 0, notInBuild: 0 };
  const examples = {};
  const note = (key, file) => { row[key]++; (examples[key] ??= []).length < 20 && examples[key].push(file); };
  for (const [file, oid] of now) {
    if (!old.has(file)) note('added', file);
    else if (old.get(file) !== oid) note('modified', file);
    else row.same++;
    if (!inDist.has(file)) { if (list.R.has(file)) row.kept++; else note('notInBuild', file); }
  }
  for (const file of inDist) if (!now.has(file)) note('missingFromDist', file);
  for (const file of old.keys()) {
    if (now.has(file)) continue;
    note('removed', file);
    const kind = kinds.get(file);
    if (kind === ARCHIVE_KIND) note('removedArchive', file); else if (kind) row.removedActive++; else row.removedPlain++;
    if (list.D.has(file)) row.removedDeclared++;
    // Without a list the build rendered everything: what it lacks it decided to remove.
    else if (list.R.has(file) || (kind === ARCHIVE_KIND && args.list)) note('removedUnexplained', file);
  }
  const log = fs.readFileSync(args.log, 'utf8');
  row.fallback = /fallback reason=([^\n]*)/.exec(log)?.[1] ?? (/history cap \d+ reached|using a full canonical overlay|full orphan push|flattening/.exec(log)?.[0] || '');
  row.retained = /\[shard-retained\][^\n]*losses=[^\n]*/.exec(log)?.[0] ?? '';
  row.signature = show(after, '.shard-archive-run').trim();
  row.carried = show(after, '.shard-carried').trim();
  row.changedList = show(after, '.shard-archive-changed').split('\n').filter(Boolean).length;
  row.examples = examples;
  fs.writeFileSync(path.join(out, `${section}.json`), JSON.stringify(row));
  // Published tree, to compare two publications page by page.
  fs.writeFileSync(path.join(out, `${section}.tree`), [...now].map(([file, oid]) => `${oid} ${sub}/${file}\n`).sort().join(''));
}
