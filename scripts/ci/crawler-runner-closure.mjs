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
  // Letto a runtime tramite MEMBER_DURATIONS_PATH, invisibile alla chiusura degli import.
  'scripts/ci/crawler-member-durations.json',
  'scripts/ci/crawler-wave-plan.mjs',
  'scripts/ci/crawler-wave-diff.mjs',
  'scripts/ci/crawler-wave-tiers.json',
  'infra/crawler-runner/vm/schedule.json',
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
  // letti da slug-preservation-guard.mjs con path.join(radice, 'data', ...): senza, la guardia disattiva la potatura in silenzio
  'data/gsc-job-urls.json',
  'data/gsc-orphan-job-slugs.json',
  'data/prev-slug-restore-denylist.json',
  'data/canton-url-slugs.json',
  'data/canton-municipalities.json',
  'data/swiss-municipality-map.json',
  'data/swiss-canton-salary-index.json',
  'data/swiss-postal-codes.json',
  'data/swiss-locality-postal-codes.json',
  'data/swiss-postal-code-index.json',
  'data/seco-jobroom-recovery-2026-12-04.json',
  // Registro dei path serviti: `published-slug-stability.mjs` lo legge per intero (strict) da
  // `dedicated-crawler-common.mjs` (slugWasServed); il file legacy lo usa solo se mancano gli shard.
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
/**
 * Script di shell: i fratelli si chiamano per nome relativo alla cartella dello script
 * (`$(dirname "$0")/x.mjs`, `${BASH_SOURCE%/*}/x.sh`, `../ci/y.mjs`), e `fs-trace` non vede la shell:
 * un file mancante finisce in `exit 127` a meta' consegna (C1, 2026-12-14: clear-checkout-git-credentials.sh).
 * Si leggono i nomi di file delle righe non commentate e si risolvono rispetto alla cartella dello script.
 */
/** Tutti gli script di shell di scripts/: sono piccoli (74 file, circa 1,1 MB) e la shell non ha una traccia degli accessi. */
export const SHELL_DELIVERY_RE = /^scripts\/.*\.sh$/u;
const SHELL_SIBLING_RE = /(?<![\w.$-])((?:\.\.\/)*(?:[\w-]+\/)*[\w][\w.-]*\.(?:sh|mjs|cjs|js))(?![\w-])/gu;

export function shellSiblingRefs(rel, text, treeSet) {
  const found = new Set();
  const code = text.split('\n').filter((line) => !/^\s*#/u.test(line)).join('\n');
  SHELL_SIBLING_RE.lastIndex = 0;
  let match;
  while ((match = SHELL_SIBLING_RE.exec(code))) {
    const token = match[1];
    for (const candidate of [normalizeRel(`${path.posix.dirname(rel)}/${token}`), normalizeRel(token)]) {
      if (candidate !== rel && treeSet.has(candidate) && !candidate.startsWith('data/')) found.add(candidate);
    }
  }
  return [...found];
}

/** Tutti i riferimenti di uno script di shell: fratelli per nome e path letterali `scripts/...`, non dati. */
export function shellRefs(rel, text, treeSet) {
  const found = new Set(shellSiblingRefs(rel, text, treeSet));
  const code = text.split('\n').filter((line) => !/^\s*#/u.test(line)).join('\n');
  const literal = new RegExp(SCRIPT_LITERAL_RE.source, 'gu');
  let match;
  while ((match = literal.exec(code))) {
    const target = resolveInTree(rel, match[1].startsWith('.') ? match[1] : match[1], treeSet);
    if (target && !target.startsWith('data/') && target !== rel) found.add(target);
  }
  return [...found];
}

/**
 * Prova sul disco del checkout (stesso controllo che la chiusura fa sull'albero): ogni `.sh` tracciato
 * sotto scripts/ deve esserci e ogni file che uno script di shell presente chiama deve esserci. Un file
 * mancante e' una lacuna, come per gli accessi di Node. Restituisce [{ from, path }].
 */
export function shellMissingRefs({ root, treeList, scanFiles = null }) {
  const treeSet = new Set(treeList);
  const missing = [];
  const onDisk = (rel) => { try { fs.lstatSync(path.join(root, rel)); return true; } catch { return false; } };
  for (const rel of treeList) {
    if (!SHELL_DELIVERY_RE.test(rel)) continue;
    if (!onDisk(rel)) { missing.push({ from: '(tutti i .sh di scripts/)', path: rel }); continue; }
  }
  // I riferimenti si seguono dagli script raggiungibili dalla chiusura (la consegna), non da ogni .sh.
  for (const rel of (scanFiles ?? treeList).filter((file) => file.endsWith('.sh'))) {
    let text;
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    for (const ref of shellRefs(rel, text, treeSet)) if (!onDisk(ref)) missing.push({ from: rel, path: ref });
  }
  return missing;
}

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

const EXTRA_MEMBER_DATA_PATHS = new Map([
  // JYSK reads this exact manifest before reconciling requisitions with historical routes.
  ['jysk', ['data/job-canton-relocations.json']],
]);

/** File dati per chiave: slice, archivio, summary, sidecar, spec e dipendenze del membro presenti nello SHA. */
export function memberDataPaths(keys, treeSet, treeList) {
  const wanted = new Set();
  const expiredShard = (key) => new RegExp(`^data/jobs/expired/by-crawler/${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\.shard-\\d+\\.json$`, 'u');
  const shardRes = keys.map((key) => [key, expiredShard(key)]);
  for (const key of keys) {
    for (const candidate of [
      `data/jobs/by-crawler/${key}.json`,
      `data/jobs/expired/by-crawler/${key}.json`,
      `data/jobs-crawler-summaries/by-crawler/${key}.json`,
      // Sidecar delle candidature spontanee: il writer lo legge per fondere gli avvistamenti.
      `data/spontaneous-channels/by-crawler/${key}.json`,
      `data/prospector/crawlers/${key}.json`,
      ...(EXTRA_MEMBER_DATA_PATHS.get(key) ?? []),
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
    if (rel.endsWith('.sh')) for (const sibling of shellRefs(rel, text, treeSet)) add(sibling);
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

/**
 * `npm run <nome>` nei passi di un workflow o in uno script npm: il comando vero sta in package.json
 * (`jobs:update:coop` -> `node scripts/update-coop-jobs.mjs`) e la chiusura per import non lo vede.
 * Senza questo il membro parte con ERR_MODULE_NOT_FOUND (C3 del 2026-12-14, gruppo 01: 17 gruppi su 25
 * lanciano i membri con `npm run`). Segue anche gli script che chiamano altri script npm.
 * Restituisce i path `scripts/...` citati dai comandi degli script npm raggiunti dal testo.
 */
export function npmScriptRefs(text, packageJsonText, treeSet) {
  let scripts = {};
  try { scripts = JSON.parse(packageJsonText)?.scripts ?? {}; } catch { return []; }
  const found = new Set();
  const seenNames = new Set();
  const queue = [];
  const enqueue = (source) => {
    for (const match of source.matchAll(/\bnpm\s+(?:run|run-script)\s+(?:-[-\w]+\s+)*([\w:.@/-]+)/gu)) queue.push(match[1]);
  };
  enqueue(text);
  while (queue.length > 0) {
    const name = queue.pop();
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const command = scripts[name];
    if (typeof command !== 'string') continue;
    const literal = new RegExp(SCRIPT_LITERAL_RE.source, 'gu');
    let match;
    while ((match = literal.exec(command))) {
      const target = resolveInTree('package.json', match[1], treeSet);
      if (target && !target.startsWith('data/')) found.add(target);
    }
    enqueue(command);
  }
  return [...found].sort();
}

/**
 * Letture nascoste dei parser: `crawler-brand-relabel.mjs` legge il SORGENTE di `scripts/lib/<chiave>-job-parser.mjs`
 * per ogni chiave di `BRAND_RELABELLED_CRAWLER_KEYS` (path costruito, non un import): senza, un gruppo che
 * importa quel modulo vede il file mancante (C4, gruppo 05: `med-ipersonal-job-parser.mjs`). Dalla lista
 * del file si ricavano i parser da portare nel checkout.
 */
export function brandRelabelParserRefs(relabelSource, treeSet) {
  const block = /BRAND_RELABELLED_CRAWLER_KEYS\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(relabelSource ?? '');
  if (!block) return [];
  const keys = [...block[1].replace(/\/\/[^\n]*/gu, '').matchAll(/['"]([\w.-]+)['"]/gu)].map((match) => match[1]);
  return keys.map((key) => `scripts/lib/${key}-job-parser.mjs`).filter((file) => treeSet.has(file));
}

/**
 * Un membro puo' leggere e scrivere le slice di PIU' chiavi: `update-swatchgroup-jobs.mjs` tratta sei societa'
 * (`comadur-swatch-group`, `eta-sa-swatch-group`, `nivarox-swatch-group`, `rado`, ...) di cui il gruppo vede una
 * sola chiave (C4, gruppo 06: 6 lacune di dati). Si cercano, negli script `scripts/update-<chiave>-jobs.mjs`
 * raggiunti dalla chiusura (e SOLO li': i moduli condivisi citano centinaia di chiavi), le stringhe che sono
 * il nome di una slice esistente, e se ne portano i dati per chiave.
 */
export function crossMemberSliceKeys(scriptSources, ownKeys, treeSet) {
  const own = new Set(ownKeys);
  const extra = new Set();
  for (const source of scriptSources) {
    for (const match of String(source).matchAll(/['"`]([a-z0-9][a-z0-9.-]{2,})['"`]/gu)) {
      const key = match[1];
      if (!own.has(key) && treeSet.has(`data/jobs/by-crawler/${key}.json`)) extra.add(key);
    }
  }
  return [...extra].sort();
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
    let packageJsonText = '';
    try { packageJsonText = fs.readFileSync(path.join(root, 'package.json'), 'utf8'); } catch { /* il giro 0 porta package.json */ }
    roots.push(...npmScriptRefs(workflowText, packageJsonText, treeSet));
  }
  const relabelSource = readFile('scripts/lib/crawler-brand-relabel.mjs');
  if (typeof relabelSource === 'string') roots.push(...brandRelabelParserRefs(relabelSource, treeSet));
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
  const memberScripts = closure.files.filter((file) => /^scripts\/update-[^/]+-jobs\.mjs$/u.test(file));
  const memberSources = memberScripts.map((file) => readFile(file)).filter((text) => typeof text === 'string');
  const crossKeys = crossMemberSliceKeys(memberSources, keys, treeSet);
  for (const file of memberDataPaths([...keys, ...crossKeys], treeSet, treeList)) dataFiles.add(file);
  const codeFromData = [...dataFiles].filter((file) => !file.startsWith('data/'));
  // Il piano a fasce classifica TUTTI i membri dei 25 gruppi (crawler-wave-plan.mjs, allRosterMembers):
  // servono i 25 workflow generati (testo, nessun import), ma non gli script degli altri gruppi.
  const allGroupWorkflows = treeList.filter((file) => /^\.github\/workflows\/crawler-group-\d{2}\.yml$/u.test(file));
  // Tutti i .sh di scripts/ (74 file, circa 1,1 MB): la shell non ha una traccia degli accessi e un
  // `source`, un `.` o un `$(dirname)` mancato farebbe fallire la consegna a meta' (C1, exit 127).
  const allShell = treeList.filter((file) => SHELL_DELIVERY_RE.test(file));
  const paths = [...new Set([...closure.files, ...codeFromData, ...dataFiles, ...allGroupWorkflows, ...allShell])].sort();
  const dataPaths = paths.filter((file) => file.startsWith('data/'));
  return {
    group: id,
    members: keys.length,
    memberKeys: keys,
    crossMemberKeys: crossKeys,
    paths,
    reachable: closure.files,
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
