#!/usr/bin/env node
/**
 * File che un task del runner Cloud Run deve avere sul disco: la chiusura di
 * import del gruppo piu' i dati letti dai suoi crawler. Niente `/*` con
 * esclusioni: il filesystem del task e' in memoria e il budget e' a byte
 * scaricati, quindi si scarica solo cio' che serve.
 *
 * Usa solo moduli builtin e l'elenco dei path dello SHA (`git ls-tree -r
 * --name-only`, solo metadati): gira prima che il resto del codice sia sul disco.
 * Il clone e' parziale (blob:none), quindi la chiusura si calcola a giri: ogni
 * giro legge i file gia' presenti e dichiara `pending` quelli scoperti ma ancora
 * da scaricare; l'entrypoint li porta sul disco con `git sparse-checkout set` e
 * rilancia finche' `pending` e' vuoto.
 *
 *   node scripts/ci/crawler-runner-closure.mjs --group 24 --tree /tmp/tree.txt [--root .]
 *   -> JSON { paths, pending, dataRefs, stats }  (paths = elenco esatto per lo sparse)
 *
 * La prova che non manca niente non e' la chiusura statica (import dinamici e
 * path costruiti a runtime non si vedono): e' `infra/crawler-runner/fs-trace.mjs`,
 * che registra gli accessi falliti sotto data/, scripts/, ... e a fine task li
 * confronta con l'albero dello SHA (`crawler-runner-gaps.mjs`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Radici fisse del codice: il lancio, il piano a fasce, il filtro dei timestamp, la lease, le credenziali, il commit. */
export const FIXED_CODE_ROOTS = Object.freeze([
  'package.json',
  'scripts/ci/crawler-group-launcher.mjs',
  'scripts/ci/crawler-wave-plan.mjs',
  'scripts/ci/crawler-wave-diff.mjs',
  'scripts/ci/crawler-wave-tiers.json',
  'scripts/ci/crawler-runner-closure.mjs',
  'scripts/lib/crawler-group-lease.mjs',
  'scripts/lib/git-commit-data.sh',
  'scripts/load-rc-env.mjs',
  'scripts/check-crawler-generation-token.mjs',
  'scripts/crawler-group-generation-finalizer.mjs',
  'scripts/cleanup-jobs.mjs',
  'scripts/assemble-jobs-dataset.mjs',
]);

/**
 * Dati condivisi: solo i riferimenti statici della chiusura (P2/site/closure-datarefs.txt)
 * che il codice legge davvero e le letture nascoste di P11 (EFFETTI.md sez. B ed E) che,
 * se mancano, degradano in silenzio. Il resto lo dice la traccia a runtime.
 * Una voce che termina con `/` e' una cartella intera.
 */
export const SHARED_DATA_PATHS = Object.freeze([
  'data/crawler-health.json',
  'data/crawler-quarantine.json',
  'data/crawler-generation-ledger.jsonl',
  'data/crawler-manifest.json',
  'data/crawler-group-assignments.json',
  'data/crawler-companies-auto.json',
  'data/jobs-crawler-config.json',
  'data/jobs-crawler-adapters/registry.json',
  'data/ticino-companies-extra.json',
  'data/ticino-comuni-registry.json',
  'data/prospector/jobposting-address-cache.json',
  'data/slug-registry.json',
  'data/prev-slug-restore-denylist.json',
  'data/canton-url-slugs.json',
  'data/canton-municipalities.json',
  'data/swiss-canton-salary-index.json',
  'data/swiss-postal-codes.json',
  'data/swiss-locality-postal-codes.json',
  'data/swiss-postal-code-index.json',
  'data/seco-jobroom-recovery-2026-12-04.json',
  // Registro dei path serviti: `published-slug-stability.mjs` lo legge per intero (strict) da
  // `dedicated-crawler-common.mjs` (slugWasServed) e fonde anche il file legacy se esiste.
  'data/url-first-seen.json',
  'components/vita/TicinoCompanies.tsx',
]);

/**
 * Cartelle di dati condivise per intero. `data/url-first-seen/` (16 shard): il lettore in
 * modalita' strict fallisce se ne manca uno. NON ci sono `data/all-known-job-slugs/` (0,83 GB),
 * `data/orphan-*`, `data/job-canton-pins.json`, `data/jobs-stats-history.json`, `data/gsc-*`:
 * li legge solo `assemble-jobs-dataset.mjs`, che con CRAWLER_SLICE_ONLY=1 esce prima.
 */
/**
 * `data/jobs-crawler-adapters/` (circa 1,7 MB): `loadCompanyAdapters()` di shared-jobs-crawler.mjs
 * legge TUTTI gli adapter del registro, non solo quelli dei membri del gruppo, e un file mancante
 * viene saltato in silenzio (`readJson(abs, null)`): con il solo registro il gruppo 24 vedeva 166
 * adapter in meno e il crawler condiviso lavorava con una configurazione diversa. Provato dal
 * controllo delle lacune di S2 (crawler-wave-r522h).
 */
export const SHARED_DATA_DIRS = Object.freeze(['data/url-first-seen/', 'data/jobs-crawler-adapters/']);

/**
 * Bersagli di symlink che il checkout dei crawler non porta (parita' con la ricetta di produzione,
 * che escludeva `packages/articles/content/`): i link `services/locales/blog-meta-*.ts` restano
 * pendenti e il codice dei crawler non li importa. Se lo facesse, `ERR_MODULE_NOT_FOUND` nei log
 * dei membri e' una lacuna (runner-gaps.mjs).
 */
export const SYMLINK_TARGET_EXCLUDES = Object.freeze(['packages/articles/content/']);

const CODE_EXT = /\.(?:mjs|cjs|js|mts|cts|ts|tsx)$/u;
const SCAN_EXT = /\.(?:mjs|cjs|js|mts|cts|ts|tsx|sh)$/u;
const RESOLVE_SUFFIXES = ['', '.mjs', '.js', '.json', '.cjs', '.ts', '.tsx', '.mts', '/index.mjs', '/index.js', '/index.ts'];
const IMPORT_RE = /(?:import\s+(?:[^'"()]*?\s+from\s+)?|export\s+(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+|import\(\s*|require\(\s*|createRequire[^)]*\)\(\s*)['"]([^'"]+)['"]/gu;
const SCRIPT_LITERAL_RE = /(?:^|[^\w./-])((?:\.\.?\/)*(?:scripts|functions\/src|build-plugins|packages\/articles\/engine|services|components|constants|\.github\/actions)\/[\w@./-]+\.(?:mjs|cjs|js|mts|cts|tsx?|sh|json|yml))(?![\w/-])/gu;
const DATA_LITERAL_RE = /['"`]((?:\.\.?\/)*data\/[\w@./${}-]+\.(?:json|jsonl|txt|csv))['"`]/gu;

function normalizeRel(value) {
  const parts = [];
  for (const part of value.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  return parts.join('/');
}

/** Toglie i commenti (// e /* *\/) per non seguire i path citati nei docblock; tiene le stringhe e gli URL. */
export function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gu, '$1');
}

/** Specificatori (import statici/dinamici, require) di un sorgente JS/TS. */
export function parseSpecifiers(source) {
  const out = [];
  IMPORT_RE.lastIndex = 0;
  let match;
  while ((match = IMPORT_RE.exec(source))) out.push(match[1]);
  return out;
}

/** Risolve uno specificatore relativo o un path dalla radice del repo; null se non e' un file dello SHA. */
export function resolveInTree(fromRel, specifier, treeSet) {
  const base = specifier.startsWith('.')
    ? normalizeRel(`${path.posix.dirname(fromRel)}/${specifier}`)
    : normalizeRel(specifier);
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (treeSet.has(candidate)) return candidate;
  }
  return null;
}

/** Chiavi dei membri del gruppo dal workflow committato (slug dello step e basename della slice). */
export function groupMemberKeys(workflowText) {
  const keys = new Set();
  for (const match of workflowText.matchAll(/^\s*id:\s*crawler-launch-([\w.-]+)\s*$/gmu)) keys.add(match[1]);
  for (const match of workflowText.matchAll(/^\s*JOBS_SLICE_FILE:\s*['"]?data\/jobs\/by-crawler\/([\w.-]+)\.json['"]?\s*$/gmu)) keys.add(match[1]);
  return [...keys].sort();
}

/** File dati per chiave: slice attiva, archivio scaduto (monolite e shard), summary e spec del prospector. Solo se esistono nello SHA. */
export function memberDataPaths(keys, treeSet, treeList) {
  const wanted = new Set();
  const expiredShard = (key) => new RegExp(`^data/jobs/expired/by-crawler/${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\.shard-\\d+\\.json$`, 'u');
  const shardRes = keys.map((key) => [key, expiredShard(key)]);
  for (const key of keys) {
    for (const candidate of [
      `data/jobs/by-crawler/${key}.json`,
      `data/jobs/expired/by-crawler/${key}.json`,
      `data/jobs-crawler-summaries/by-crawler/${key}.json`,
      `data/prospector/crawlers/${key}.json`,
    ]) if (treeSet.has(candidate)) wanted.add(candidate);
  }
  if (shardRes.length > 0) {
    for (const file of treeList) {
      if (!file.startsWith('data/jobs/expired/by-crawler/')) continue;
      if (shardRes.some(([, re]) => re.test(file))) wanted.add(file);
    }
  }
  return [...wanted].sort();
}

/**
 * Chiusura a giri. `readFile(rel)` restituisce il testo, `{ link }` per un symlink (il bersaglio
 * relativo), o null se il file non e' ancora sul disco; in quel caso il path e' `pending`.
 */
export function computeClosure({ roots, treeSet, readFile }) {
  const seen = new Set();
  const pending = new Set();
  const dataRefs = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    if (!treeSet.has(rel)) continue;
    seen.add(rel);
    if (!SCAN_EXT.test(rel) && !rel.endsWith('.yml')) continue;
    const raw = readFile(rel);
    if (raw === null) { pending.add(rel); continue; }
    if (typeof raw === 'object') {
      const target = normalizeRel(`${path.posix.dirname(rel)}/${raw.link}`);
      if (treeSet.has(target) && !SYMLINK_TARGET_EXCLUDES.some((prefix) => target.startsWith(prefix))) queue.push(target);
      continue;
    }
    const text = rel.endsWith('.sh') || rel.endsWith('.yml') ? raw : stripComments(raw);
    const add = (target) => { if (target && !seen.has(target)) queue.push(target); };
    if (CODE_EXT.test(rel)) {
      for (const specifier of parseSpecifiers(text)) {
        if (!specifier.startsWith('.')) continue;
        add(resolveInTree(rel, specifier, treeSet));
      }
    }
    SCRIPT_LITERAL_RE.lastIndex = 0;
    let match;
    while ((match = SCRIPT_LITERAL_RE.exec(text))) {
      const literal = match[1];
      const target = resolveInTree(rel, literal.startsWith('.') ? literal : `/${literal}`.slice(1), treeSet);
      if (target && !target.startsWith('data/')) add(target);
    }
    DATA_LITERAL_RE.lastIndex = 0;
    while ((match = DATA_LITERAL_RE.exec(text))) {
      const target = resolveInTree(rel, match[1], treeSet);
      if (target) dataRefs.add(target);
    }
  }
  return { files: [...seen].sort(), pending: [...pending].sort(), dataRefs: [...dataRefs].sort() };
}

/** Ogni riga e' un path esatto ancorato alla radice; i caratteri speciali del gitignore sono protetti. */
export function escapeSparsePath(rel) {
  return `/${rel.replace(/([\\*?[\]])/gu, '\\$1').replace(/^([#!])/u, '\\$1')}`;
}

export function groupClosure({ group, treeList, root = '.' }) {
  const treeSet = new Set(treeList);
  const id = String(group).padStart(2, '0');
  const workflowRel = `.github/workflows/crawler-group-${id}.yml`;
  const workflowPath = path.join(root, workflowRel);
  const workflowText = fs.existsSync(workflowPath) ? fs.readFileSync(workflowPath, 'utf8') : null;
  const readFile = (rel) => {
    const full = path.join(root, rel);
    try {
      if (fs.lstatSync(full).isSymbolicLink()) return { link: fs.readlinkSync(full) };
      return fs.readFileSync(full, 'utf8');
    } catch { return null; }
  };
  const keys = workflowText ? groupMemberKeys(workflowText) : [];
  const roots = [...FIXED_CODE_ROOTS, workflowRel];
  if (workflowText) {
    SCRIPT_LITERAL_RE.lastIndex = 0;
    let match;
    while ((match = SCRIPT_LITERAL_RE.exec(workflowText))) {
      const target = resolveInTree(workflowRel, `/${match[1]}`.slice(1), treeSet);
      if (target) roots.push(target);
    }
  }
  const closure = computeClosure({ roots, treeSet, readFile });
  const dataFiles = new Set(SHARED_DATA_PATHS.filter((entry) => treeSet.has(entry)));
  for (const dir of SHARED_DATA_DIRS) for (const file of treeList) if (file.startsWith(dir)) dataFiles.add(file);
  for (const file of memberDataPaths(keys, treeSet, treeList)) dataFiles.add(file);
  const codeFromData = [...dataFiles].filter((file) => !file.startsWith('data/'));
  // Il piano a fasce classifica TUTTI i membri dei 25 gruppi (crawler-wave-plan.mjs, allRosterMembers):
  // servono i 25 workflow generati (testo, nessun import), ma non gli script degli altri gruppi.
  const allGroupWorkflows = treeList.filter((file) => /^\.github\/workflows\/crawler-group-\d{2}\.yml$/u.test(file));
  const paths = [...new Set([...closure.files, ...codeFromData, ...dataFiles, ...allGroupWorkflows])].sort();
  const dataPaths = paths.filter((file) => file.startsWith('data/'));
  return {
    group: id,
    members: keys.length,
    memberKeys: keys,
    paths,
    sparse: paths.map(escapeSparsePath),
    pending: closure.pending,
    dataRefs: closure.dataRefs.filter((ref) => !dataFiles.has(ref)),
    stats: { codeFiles: paths.length - dataPaths.length, dataFiles: dataPaths.length, pending: closure.pending.length },
  };
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  return flags;
}

async function main(argv) {
  const flags = parseArgs(argv);
  if (!flags.group || !flags.tree) { console.error('usage: crawler-runner-closure.mjs --group NN --tree <ls-tree.txt> [--root DIR] [--format json|sparse]'); return 2; }
  const treeList = fs.readFileSync(flags.tree, 'utf8').split('\n').filter(Boolean);
  const result = groupClosure({ group: flags.group, treeList, root: flags.root ?? '.' });
  if (flags.format === 'sparse') process.stdout.write(`${result.paths.map(escapeSparsePath).join('\n')}\n`);
  else process.stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => { console.error(error?.stack || error); process.exitCode = 1; });
}
