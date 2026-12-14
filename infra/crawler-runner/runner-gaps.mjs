#!/usr/bin/env node
// A fine task: confronta gli accessi falliti tracciati da fs-trace.mjs con l'albero dello SHA.
// Un path che esiste nel repository allo SHA ma manca dal checkout e' una LACUNA: il crawler ha
// provato a leggerlo e ha ricevuto "non c'e'" (ENOENT / existsSync falso), quindi ha lavorato
// con dati diversi da quelli di produzione. Va aggiunto alla lista (scripts/ci/crawler-runner-closure.mjs),
// non ignorato.
//
//   node runner-gaps.mjs --root <checkout> --tree <ls-tree.txt> --trace <dir> [--logs <dir>] [--out gaps.json]
//
// Esce 0 senza lacune, 6 con lacune. Scrive anche gli elenchi parziali (cartelle lette il cui
// contenuto nello SHA e' piu' ampio del checkout): informativi, non fanno fallire.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  return flags;
}

export function analyze({ root, treeLines, traceLines, logText = '' }) {
  const files = new Set(treeLines);
  const dirs = new Set();
  const children = new Map();
  for (const file of treeLines) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      dirs.add(dir);
      if (!children.has(dir)) children.set(dir, new Set());
      children.get(dir).add(parts[i]);
    }
  }
  const misses = new Set();
  const listed = new Set();
  for (const line of traceLines) {
    const [rel, kind] = line.split('\t');
    if (!rel) continue;
    if (kind === 'miss') misses.add(rel); else if (kind === 'readdir') listed.add(rel);
  }
  const gaps = [];
  for (const rel of [...misses].sort()) {
    const inRepo = files.has(rel) ? 'file' : dirs.has(rel) ? 'dir' : null;
    if (!inRepo) continue;                                   // non esiste nemmeno nel repo: assenza legittima
    if (fs.existsSync(path.join(root, rel))) continue;      // creato dopo dal crawler stesso
    gaps.push({ path: rel, kind: inRepo });
  }
  const partialListings = [];
  for (const rel of [...listed].sort()) {
    const expected = children.get(rel);
    if (!expected) continue;
    let present = new Set();
    try { present = new Set(fs.readdirSync(path.join(root, rel))); } catch { /* cartella assente */ }
    const missing = [...expected].filter((name) => !present.has(name));
    if (missing.length > 0) partialListings.push({ dir: rel, inRepo: expected.size, missing: missing.length, sample: missing.slice(0, 5) });
  }
  // Un import statico mancante non passa dal fs patchato: lo dicono i log dei membri.
  const moduleErrors = [...new Set([...logText.matchAll(/(?:ERR_MODULE_NOT_FOUND|Cannot find module)[^\n]{0,200}/gu)].map((m) => m[0]))].slice(0, 20);
  return { gaps, partialListings, moduleErrors, counts: { misses: misses.size, listings: listed.size } };
}

function readTrace(dir) {
  const lines = [];
  if (!dir || !fs.existsSync(dir)) return lines;
  for (const name of fs.readdirSync(dir)) if (name.endsWith('.tsv')) lines.push(...fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean));
  return lines;
}

function readLogs(dir) {
  if (!dir || !fs.existsSync(dir)) return '';
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.log')) out.push(fs.readFileSync(full, 'utf8'));
    }
  };
  walk(dir);
  return out.join('\n');
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const flags = parseArgs(process.argv.slice(2));
  if (!flags.root || !flags.tree || !flags.trace) { console.error('usage: runner-gaps.mjs --root <checkout> --tree <ls-tree.txt> --trace <dir> [--logs <dir>] [--closure <closure.json>] [--out file]'); process.exit(2); }
  const result = analyze({
    root: path.resolve(flags.root),
    treeLines: fs.readFileSync(flags.tree, 'utf8').split('\n').filter(Boolean),
    traceLines: readTrace(flags.trace),
    logText: readLogs(flags.logs),
  });
  // Prova statica del percorso di consegna (git-commit-data.sh non ha una modalita' a secco): la shell
  // non passa da fs-trace, quindi ogni .sh di scripts/ e ogni file chiamato da uno script raggiungibile
  // dalla chiusura deve esserci sul disco prima di qualsiasi commit.
  try {
    const closureTool = path.join(path.resolve(flags.root), 'scripts/ci/crawler-runner-closure.mjs');
    if (fs.existsSync(closureTool)) {
      const { shellMissingRefs } = await import(pathToFileURL(closureTool).href);
      const treeList = fs.readFileSync(flags.tree, 'utf8').split('\n').filter(Boolean);
      const closure = flags.closure && fs.existsSync(flags.closure) ? JSON.parse(fs.readFileSync(flags.closure, 'utf8')) : null;
      for (const miss of shellMissingRefs({ root: path.resolve(flags.root), treeList, scanFiles: closure?.reachable ?? null })) {
        result.gaps.push({ kind: 'shell', path: miss.path, from: miss.from });
      }
    }
  } catch (error) {
    result.moduleErrors.push(`controllo shell non eseguibile: ${error?.message ?? error}`);
  }
  const json = JSON.stringify(result);
  if (flags.out) fs.writeFileSync(flags.out, `${json}\n`);
  console.log(`RUNNER_GAPS ${JSON.stringify({ gaps: result.gaps.length, partialListings: result.partialListings.length, moduleErrors: result.moduleErrors.length, counts: result.counts })}`);
  for (const gap of result.gaps) console.log(`RUNNER_GAP ${gap.kind} ${gap.path}${gap.from ? ` (chiamato da ${gap.from})` : ''}`);
  for (const item of result.partialListings.slice(0, 30)) console.log(`RUNNER_PARTIAL_LISTING ${item.dir} repo=${item.inRepo} mancanti=${item.missing} es=${item.sample.join(',')}`);
  for (const error of result.moduleErrors) console.log(`RUNNER_MODULE_ERROR ${error}`);
  process.exit(result.gaps.length > 0 || result.moduleErrors.length > 0 ? 6 : 0);
}
