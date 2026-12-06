#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Per ogni JOB di ogni workflow: quali foglie pesanti del checkout tocca davvero.
 *
 * PERCHE' ESISTE
 * Il checkout pieno di questo repo e' 6'829 MB / 41'707 file, ma il codice e'
 * ~198 MB. Il resto e' dato generato (`public/images` 4,4 GB, `data/jobs`
 * 702 MB, ...). Misurato sulle ultime 100 run: il passo Checkout ha mediana
 * 123s, p90 211s, max 686s — su ~200 workflow, quasi tutti dei quali lanciano
 * uno script Node che legge due file.
 *
 * La granularita' e' il JOB, non il workflow, perche' e' li' che vive il passo
 * `actions/checkout`: in `tests.yml` il job `typecheck` non legge un byte di
 * `data/`, mentre `vitest` legge tutto — trattarli insieme buttava via il primo.
 *
 * COME
 *   1. il YAML viene PARSATO (pacchetto `yaml`): i commenti spariscono per
 *      costruzione e restano solo i comandi realmente eseguiti. Serve davvero —
 *      un grep marcava 68 workflow come "usa vitest" quando la parola stava solo
 *      nei commenti, e 19 crawler per un `playwright install`;
 *   2. si seguono le composite action locali (`uses: ./.github/actions/...`);
 *   3. dagli entry point (node / npx tsx / npm run / bash) si segue la chiusura
 *      transitiva degli import locali;
 *   4. su quell'insieme si cercano i riferimenti ai bucket, in forma piena
 *      (`data/jobs/...`) e spezzata (`path.join(ROOT, 'data', 'jobs')`).
 *
 * SICUREZZA — tre proprieta', in ordine di importanza:
 *   a) Nel dubbio si resta PESANTI: un bucket incerto viene incluso. Un falso
 *      positivo costa qualche secondo, un falso negativo e' un job che muore.
 *   b) Solo le foglie sopra 15 MB sono escludibili: la coda (~198 MB) e' SEMPRE
 *      presente, quindi un file piccolo sfuggito all'analisi c'e' lo stesso. E'
 *      questa la proprieta' che rende l'operazione a basso rischio.
 *   c) Chi ENUMERA una cartella (readdir/glob/find) invece di nominare i file si
 *      prende tutti i bucket sotto quella cartella.
 *
 *   node scripts/ci/checkout-profile-analyzer.mjs [--list] [--json] [--job <id>]
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { stripSourceComments } from '../lib/source-comments.mjs';
import { SOCIAL_COPY_REQUIRED_SPARSE_PATHS } from './checkout-profile-contracts.mjs';

export const ROOT = process.env.CHECKOUT_ANALYZER_ROOT || process.cwd();
const WF_DIR = path.join(ROOT, '.github/workflows');
const TABLE = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ci/checkout-buckets.json'), 'utf8'));
export const BUCKETS = TABLE.buckets;
export const BASELINE_MB = TABLE.baselineMb;

/**
 * Sopra questa soglia lo sparse checkout NON conviene, e va lasciato perdere.
 *
 * Non e' una stima: e' misurato sulle run di main dopo il primo giro (#6121),
 * confrontando ogni job con se stesso e usando come CONTROLLO i job rimasti a
 * checkout pieno. Serve il controllo perche' nella stessa finestra la CI e'
 * diventata 1,84x piu' lenta da sola: i confronti grezzi prima/dopo dicevano
 * «peggiorato» anche per job che non avevo toccato.
 *
 * Corretto per quella deriva:
 *
 *     checkout risultante   effetto reale
 *     < 300 MB              0,11x   (9x piu' veloce)
 *     300-800 MB            0,22x
 *     0,8-1,0 GB            0,79x
 *     1,0-3,5 GB            1,49x   ← PERDITA
 *     3,5-6,8 GB            2,12x   ← PERDITA
 *
 * La causa e' il meccanismo stesso: `sparse-checkout` implica `filter:blob:none`,
 * quindi il fetch iniziale scarica solo commit e tree, e i blob che servono
 * arrivano con una SECONDA richiesta pigra. Quando ne servono pochi si vince
 * molto; quando ne serve gran parte, quella seconda richiesta costa piu' del
 * pack unico che si sarebbe scaricato in un colpo solo.
 *
 * Ricalibrato a 1.000 MB il 2026-10-05: i profili da 1.062–1.304 MB hanno
 * impiegato 215–322 s nei run 37306401253, 37197962007 e 37347923091, mentre
 * il checkout pieno senza filtro era a 110–127 s nei run 36707589442 e
 * 36734404012. La soglia precedente lasciava quindi sparse proprio i job che
 * stavano pagando la fetch pigra.
 */
export const CROSSOVER_MB = 1000;
export const TREE_MB = TABLE.treeMb;

/**
 * Comandi che rendono l'analisi statica inaffidabile: costruiscono o testano il
 * sito intero e raggiungono l'albero per vie che nessuna analisi di import vede
 * (glob dei plugin Vite, fixture dei test, asset risolti a runtime).
 *
 * Volutamente NON sono qui:
 *  - `playwright install` — scarica un browser, non legge il repo;
 *  - `git add -A` — in uno sparse checkout i file esclusi hanno SKIP_WORKTREE e
 *    non finiscono in staging come cancellazioni. Verificato su questo repo:
 *    36'355 file esclusi → `git add -A` mette 0 cancellazioni e l'index resta
 *    completo a 41'703 path.
 */
const OPAQUE_RULES = [
  ['build', /\bnpm\s+run\s+build/], ['build', /\bvite\s+build\b/],
  ['vitest', /\bnpx\s+vitest\b/], ['vitest', /\bnpm\s+(?:run\s+)?test\b/], ['vitest', /\bvitest\s+run\b/],
  ['playwright-test', /\bplaywright\s+test\b/], ['audit', /\bnpm\s+run\s+audit/],
  // `npm run "$script"` / `npm run $SCRIPT` / `npm run ${{ inputs.x }}`: il nome
  // dello script e' una variabile shell risolta solo a runtime (tipicamente un
  // input di workflow_dispatch), quindi nessuna profondita' di follow di
  // `resolveNpmRunBodies` puo' vederci dentro — non e' un nome mancante da
  // seguire, e' un nome che non esiste ancora quando gira questa analisi (#6249,
  // stessa classe del blind-spot #6234 ma non risolvibile con quel meccanismo:
  // li' il nome era letterale e raggiungibile via package.json, qui puo' essere
  // uno qualsiasi). Trattato come opaco per costruzione, non per un pattern
  // testuale specifico: e' l'unico modo sicuro di trattare un'invocazione che
  // puo' eseguire qualunque script npm del repo.
  ['dynamic-npm-run', /\bnpm\s+run\s+(?:"\$|'\$|\$\{?)/],
  // `check-article-byte-identity.mjs` raggiunge l'albero attraverso una catena
  // di SPAWN, non di import: spawna `publish-article-fast.mjs`, che a sua volta
  // symlinka `public/images` dentro il `distDir` (riga 168) perche' il renderer
  // verifica l'esistenza dei file hero con `statSync` prima di metterli in
  // `og:image`. `checkoutEntryPoints` segue gli entry point scritti nel passo
  // YAML e `transitiveClosure` solo gli import statici: uno `spawnSync` dentro
  // uno script e' invisibile a entrambi, quindi il bucket `public/images/` non
  // e' mai entrato nei needs e il profilo generato lo escludeva.
  //
  // Il danno non e' stato un errore: e' stato un VERDE sbagliato diventato un
  // rosso sbagliato. Il symlink verso una directory assente riesce comunque
  // (symlink pendente), ogni `statSync` fallisce in silenzio e ogni articolo
  // cade sul fallback `/og-image.png` — cosi' `audit-article-corpus-drift.yml`
  // ha riportato 40 divergenze `content-mismatch` su 40 (10 articoli x 4
  // locale) nella run 34751134339, tutte false, confrontando il proprio
  // rendering mutilato con la produzione sana. L'ultima run verde e' del
  // 2026-08-10, il blocco sparse e' stato iniettato il 2026-08-19 (91983bf5d825).
  //
  // Opaco per costruzione, come `dynamic-npm-run`: non e' un path che si puo'
  // dedurre meglio, e' una catena che l'analisi statica non vede.
  //
  // Il pattern nomina l'entry point SCRITTO NEL PASSO — `npx -y tsx@4.23.15
  // scripts/audit-article-corpus-drift.mjs` — e non gli anelli successivi della
  // catena. `textOfSteps` passa per il parser YAML, quindi i commenti non
  // esistono per questa analisi: `check-article-byte-identity.mjs` nel workflow
  // compare SOLO in cinque commenti (righe 18, 66, 74, 89, 140) e una regola su
  // quel nome matcherebbe zero workflow. Verificato misurando: con quel pattern
  // il dry-run restituiva gli stessi «2 modificati | 281 invariati» della
  // baseline, cioe' nessun effetto.
  //
  // NON si nomina `publish-article-fast.mjs`, che sarebbe l'anello dove il
  // bisogno nasce: e' invocato da 6 workflow (deploy, fast-publish-article,
  // rerender-article-corpus, rerender-article-hubs, article-hub-landing-watchdog)
  // che NON hanno il difetto — verificato, nessuno dei loro profili esclude
  // `public/images/` — e portarli tutti a checkout pieno sarebbe una regressione
  // di costo per riparare un guasto che non hanno.
  ['article-corpus-drift-spawn', /\baudit-article-corpus-drift\.mjs\b/],
];

/**
 * Enumerazione di cartelle: chi la usa non nomina i file, quindi non e'
 * analizzabile per nome. Si cattura l'ARGOMENTO della chiamata, non la sola
 * presenza: `scripts/lib/git-commit-data.sh` fa 1'524 righe e contiene sia
 * `ls -` sia `public/data/jobs.json`, e la versione grossolana gli attribuiva
 * `public/images/` (4,4 GB) in 28 workflow che non lo leggono mai.
 */
const ENUMERATION_CALLS = [
  /\b(?:readdir|opendir)(?:Sync)?\s*\(([^)]{0,160})\)/g,
  /\b(?:globSync|glob|fg|fastGlob)\s*\(([^)]{0,160})\)/g,
  /\bfor\s+\w+\s+in\s+([^\n;]{0,160})/g,
  /\bfind\s+([^\n|;]{0,160})/g,
  /\bls\s+(?:-\S+\s+)*([^\n|;]{0,160})/g,
];
function enumerationTargets(text) {
  const out = [];
  for (const re of ENUMERATION_CALLS) for (const m of text.matchAll(re)) if (m[1]) out.push(m[1]);
  return out;
}

/**
 * Lettura con cache. I 229 job condividono le stesse librerie sotto
 * `scripts/lib/`, e senza cache la chiusura transitiva le rilegge una volta per
 * job: 9,1s contro 1,4s. Conta perche' questo modulo gira dentro la suite
 * vitest, dove ogni secondo e' pagato a ogni PR.
 */
const READ_CACHE = new Map();
const readSafe = (p) => {
  if (READ_CACHE.has(p)) return READ_CACHE.get(p);
  let v = null;
  try { v = fs.readFileSync(p, 'utf8'); } catch { v = null; }
  READ_CACHE.set(p, v);
  return v;
};
/** Anche l'esistenza di un percorso e' interrogata migliaia di volte. */
const STAT_CACHE = new Map();
const isFile = (abs) => {
  if (STAT_CACHE.has(abs)) return STAT_CACHE.get(abs);
  let v = false;
  try { v = fs.statSync(abs).isFile(); } catch { v = false; }
  STAT_CACHE.set(abs, v);
  return v;
};
/**
 * A resolvable module path: a file, or a symlink — even a DANGLING one, whose
 * target this checkout did not materialize. `statSync` follows the link and
 * fails on it, which used to drop the link from the closure exactly in the
 * sparse checkouts where it breaks.
 */
const LINK_CACHE = new Map();
const isFileOrLink = (abs) => {
  if (isFile(abs)) return true;
  if (LINK_CACHE.has(abs)) return LINK_CACHE.get(abs);
  let v = false;
  try { v = fs.lstatSync(abs).isSymbolicLink(); } catch { v = false; }
  // A link to a materialized DIRECTORY is not a module file (`./dir` must
  // still resolve to `./dir/index.mjs`); a dangling link cannot be told apart
  // and is kept, which is the case this helper exists for.
  if (v) { try { v = !fs.statSync(abs).isDirectory(); } catch { /* dangling */ } }
  LINK_CACHE.set(abs, v);
  return v;
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const parentOf = (id) => { const s = id.replace(/\/$/, '').split('/'); return s.length > 1 ? s.slice(0, -1).join('/') : null; };

/**
 * Normalizza le forme spezzate in forme piene, cosi' una regex sola le copre
 * entrambe: `path.join(ROOT, 'public', 'images')` diventa `... 'public/images')`.
 * Senza, restava solo il segmento finale (`'images'`), che compare ovunque per
 * motivi scollegati e trascinava il bucket da 4,4 GB in 91 job su 204.
 */
const normalizeJoins = (t) => t.replace(/(['"])\s*,\s*(['"])/g, '/');

/** Raccoglie il testo dei comandi eseguiti dagli step dati (seguendo le action locali). */
function textOfSteps(steps, seen = new Set()) {
  const chunks = [];
  const strings = (o) => { if (o && typeof o === 'object') for (const v of Object.values(o)) if (typeof v === 'string') chunks.push(v); };
  if (!Array.isArray(steps)) return '';
  for (const s of steps) {
    if (!s || typeof s !== 'object') continue;
    if (typeof s.run === 'string') chunks.push(s.run);
    strings(s.with); strings(s.env);
    if (typeof s.uses === 'string' && s.uses.startsWith('./')) {
      const rel = s.uses.replace(/^\.\//, '');
      for (const c of [path.join(ROOT, rel, 'action.yml'), path.join(ROOT, rel, 'action.yaml')]) {
        if (fs.existsSync(c) && !seen.has(c)) {
          seen.add(c);
          const raw = readSafe(c);
          try { chunks.push(textOfSteps(YAML.parse(raw, { logLevel: 'silent' })?.runs?.steps, seen)); }
          catch { chunks.push(raw ?? ''); }
          break;
        }
      }
    }
  }
  return chunks.join('\n');
}

export function checkoutEntryPoints(text, npmScripts, depth = 0) {
  const out = new Set();
  const push = (p) => { if (p && !p.startsWith('-')) out.add(p.replace(/^\.\//, '')); };
  // A checkout allow-list is also present in the step text. Without the
  // left-side guard, the `.sh` suffix of one allow-list path becomes the
  // `sh` command and the next path on the following line becomes a false
  // entry point (for example `.sh\n/scripts/ci/check.mjs`).
  for (const m of text.matchAll(/(?<![\w./-])(?:node|tsx|bash|sh|python3?)\s+((?:--?\S+\s+)*)([\w./@-]+\.(?:mjs|cjs|js|ts|mts|sh|py))/g)) push(m[2]);
  for (const m of text.matchAll(/\bnpx\s+(?:-y\s+)?(?:tsx@?\S*|ts-node)\s+((?:--?\S+\s+)*)([\w./@-]+\.(?:ts|mts|mjs|js))/g)) push(m[2]);
  if (depth < 3 && npmScripts) for (const m of text.matchAll(/\bnpm\s+run\s+([\w:.-]+)/g)) {
    const b = npmScripts[m[1]];
    if (b) for (const e of checkoutEntryPoints(b, npmScripts, depth + 1)) out.add(e);
  }
  return [...out];
}

/**
 * Repo modules an INLINE module statically imports: a `node --input-type=module
 * <<'NODE'` heredoc or a `node -e "…"` body naming `./scripts/x.mjs` in an
 * `import … from` declaration. The step runs from the repo root, so the
 * `./`-relative specifier is a repo path. Dynamic `import('./…')` is left out
 * on purpose, like in the static closure below.
 *
 * Kept OUT of checkoutEntryPoints (and so out of the bucket analysis): there a
 * wider closure changes which buckets a job "needs", and a heredoc that only
 * calls a pure helper of a module whose other code paths name `public/data/`
 * would start demanding a bucket it never reads (measured on
 * traffic-data-freshness.yml). The allow-list check wants exactly the modules
 * that load, nothing more.
 */
export function inlineModuleEntryPoints(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\bfrom\s*['"`]\.\/([\w./@-]+\.(?:mjs|cjs|js|ts|mts))['"`]/g)) out.add(m[1]);
  return [...out];
}

/**
 * Root-relative CLI modules executed by a driver through child processes.
 *
 * Static imports are not the only way a workflow loads code: a bounded driver
 * may spawn an existing CLI in a fresh process to isolate its output files and
 * environment. The driver can opt into the checkout closure with
 * `CHECKOUT_CHILD_ENTRYPOINTS = Object.freeze(['scripts/foo.mjs'])`; keeping
 * this declaration explicit avoids guessing arbitrary shell/Node spawns while
 * preventing a sparse checkout from hiding a real runtime dependency.
 */
function checkoutChildEntryPoints(source) {
  const out = [];
  const declaration = /\bCHECKOUT_CHILD_ENTRYPOINTS\s*=\s*(?:Object\.freeze\(\s*)?\[([\s\S]*?)\]/g;
  const pathLiteral = /['"]([\w./@-]+\.(?:mjs|cjs|js|ts|mts|sh|py))['"]/g;
  for (const block of String(source ?? '').matchAll(declaration)) {
    for (const match of block[1].matchAll(pathLiteral)) out.push(match[1]);
  }
  return out;
}

/**
 * Testo di tutti gli script npm raggiunti da `npm run <nome>` dentro `text`,
 * seguendo la catena (stessa profondita' di `checkoutEntryPoints`).
 *
 * Serve perche' OPAQUE_RULES gira sul testo del workflow, non su questo:
 * uno script custom come `gate:seo-source` (`vitest run tests/seo/
 * --reporter=dot`) non contiene ne' "test" ne' "vitest run" nel passo YAML —
 * solo "npm run gate:seo-source" — quindi la regola opaca non lo vedeva mai e
 * il job veniva profilato sparse pur girando l'intera suite vitest (#6234:
 * gate:seo-source falliva su file esclusi dal profilo, es.
 * data/slug-registry.json, data/related-search-candidates.json).
 */
function resolveNpmRunBodies(text, npmScripts, depth = 0, seen = new Set()) {
  if (depth >= 3 || !npmScripts) return '';
  let out = '';
  for (const m of text.matchAll(/\bnpm\s+run\s+([\w:.-]+)/g)) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const body = npmScripts[name];
    if (!body) continue;
    out += '\n' + body + resolveNpmRunBodies(body, npmScripts, depth + 1, seen);
  }
  return out;
}

/**
 * Transitive closure of the code a job loads, by relative specifier.
 *
 * SYMLINKED MODULES (#9835). A tracked symlink is part of the closure TWICE:
 * as the link the importer names, and as its target — a checkout that
 * materializes the link but not the target ships a dangling link, which Node
 * reports as `ERR_MODULE_NOT_FOUND` on a path that exists in git
 * (`build-plugins/shared/articleSectionCore.mjs` →
 * `packages/articles/engine/shared/articleSectionCore.mjs`). Both are listed
 * whether or not the target is materialized HERE (the target is read off the
 * link, see symlinkTargetAbs), and the target's own imports are resolved from
 * the TARGET's directory, as Node's ESM loader does (it resolves the realpath).
 */
export function transitiveClosure(entries, { staticOnly = false } = {}) {
  const seen = new Set(); const queue = [...entries]; const resolved = [];
  const required = new Set(); // symlink targets: listed even when not materialized here
  const cands = (b) => [b, b + '.mjs', b + '.js', b + '.ts', b + '.mts', b + '.cjs',
                        path.join(b, 'index.mjs'), path.join(b, 'index.ts'), path.join(b, 'index.js')];
  while (queue.length) {
    const rel = queue.shift();
    if (!rel || seen.has(rel) || rel.startsWith('..')) continue;
    seen.add(rel);
    const abs = path.join(ROOT, rel);
    const linkTarget = repoSymlinkTarget(abs);
    const src = readSafe(abs);
    if (linkTarget !== null) {
      resolved.push({ rel, src: src ?? '' });
      required.add(linkTarget);
      queue.push(linkTarget);
      continue;
    }
    if (src === null) {
      if (required.has(rel)) resolved.push({ rel, src: '' });
      continue;
    }
    resolved.push({ rel, src });
    const dir = path.dirname(rel);
    const specs = new Set();
    // staticOnly: only declarations Node links BEFORE running a line of the
    // module (`import … from`, `export … from`, bare `import '…'`). A lazy
    // `import()`/`require()` on a code path the job never takes (e.g.
    // export-loop-outcomes.mjs loading functions/src/ only for L4) cannot
    // break it at load time, and an allow-list check that demanded it would
    // be noise.
    const specRes = staticOnly
      ? [/\bfrom\s*['"](\.[^'"]+)['"]/g, /\bimport\s*['"](\.[^'"]+)['"]/g]
      : [/\bfrom\s+['"](\.[^'"]+)['"]/g, /\bimport\s*\(\s*['"](\.[^'"]+)['"]/g, /\brequire\s*\(\s*['"](\.[^'"]+)['"]/g];
    // Examples in JavaScript/TypeScript comments do not load modules.
    const importSource = staticOnly && CODE_SOURCE.test(rel) ? stripSourceComments(src) : src;
    for (const re of specRes) {
      for (const m of importSource.matchAll(re)) specs.add(m[1]);
    }
    for (const child of checkoutChildEntryPoints(importSource)) queue.push(child);
    for (const s of specs) {
      const base = path.normalize(path.join(dir, s));
      for (const t of cands(base)) {
        if (isFileOrLink(path.join(ROOT, t))) { queue.push(t); break; }
      }
    }
  }
  return resolved;
}

/**
 * Repo-relative target of a symlink inside the repo, or null (not a link,
 * unreadable, or pointing outside the repo). Reads the link, never follows it.
 */
function repoSymlinkTarget(abs) {
  const target = symlinkTargetAbs(abs);
  if (target === null) return null;
  const rel = path.relative(ROOT, target);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
}

/**
 * Il bersaglio ASSOLUTO di un symlink, LEGGENDO IL LINK e non seguendolo.
 *
 * PERCHE' NON `realpathSync`. `realpathSync` statta ogni segmento del
 * bersaglio: su un symlink PENDENTE lancia `ENOENT`. Ma il symlink pendente e'
 * esattamente il caso che il meccanismo di alias qui sotto esiste per
 * prevenire — un link il cui bersaglio sta in un bucket ESCLUSO dallo sparse
 * checkout. Con `realpathSync` in un `catch { continue }` l'analizzatore
 * perdeva proprio l'alias che doveva vedere, e concludeva «nessun job legge
 * questo bucket» dentro il checkout in cui il bucket manca: un verde vacuo che
 * si auto-conferma. Misurato in un worktree sparse il 2026-09-05 — 30 symlink
 * tracciati, `realpathSync` ne risolve 7, `readlinkSync` tutti e 30 (issue
 * #6223).
 *
 * `readlinkSync` legge il TESTO del link senza toccare il bersaglio, quindi la
 * risposta non dipende da che cosa il profilo sparse ha materializzato — che e'
 * la sola proprieta' accettabile per un'analisi che decide i profili sparse.
 * `path.resolve` sulla dir del link normalizza `..`; un link assoluto resta
 * assoluto (`path.resolve` lo tratta come tale) e semplicemente non matchera'
 * nessun bucket, che e' il comportamento voluto.
 */
export function symlinkTargetAbs(abs) {
  let target;
  try { target = fs.readlinkSync(abs); } catch { return null; }
  return path.resolve(path.dirname(abs), target);
}

/**
 * Alcuni percorsi sotto `services/`, `data/`, `build-plugins/shared/` sono
 * symlink verso un bucket (es. `services/seo/seo-blog-2.ts` -> `packages/
 * articles/content/seo/seo-blog-2.ts`): un consumer che legge/enumera l'alias
 * (`readdirSync(path.join(rootDir, 'services', 'seo'))`) non nomina mai la
 * stringa del bucket reale, quindi il matching testuale sopra non lo vede e
 * il bucket finisce escluso mentre il job lo legge davvero — ENOENT a runtime
 * sotto sparse-checkout (issue #6319: `services/seo/seo-blog-2.ts` risolto in
 * `packages/articles/content/seo/seo-blog-2.ts`, mai referenziato per nome).
 *
 * Cache per processo: il walk (skip `node_modules`/`.git`, profondita' <= 4 —
 * misurato: tutti i symlink noti del repo stanno entro 4 livelli da ROOT)
 * gira una volta sola.
 */
let ALIAS_CACHE = null;
export function bucketAliasPaths() {
  if (ALIAS_CACHE) return ALIAS_CACHE;
  const aliases = new Map(); // bucketId -> Set<string> (path dell'alias + sua dir padre)
  const bucketAbs = BUCKETS.map((b) => ({ id: b.id, abs: path.join(ROOT, b.id.replace(/\/$/, '')) }));
  const SKIP = new Set(['node_modules', '.git']);
  const addAlias = (bucketId, rel) => {
    if (!aliases.has(bucketId)) aliases.set(bucketId, new Set());
    aliases.get(bucketId).add(rel);
    // La dir padre immediata (es. "services/seo") e' un alias utile — un
    // consumer spesso enumera la CARTELLA che contiene i symlink, non i
    // singoli file. Ma solo se e' gia' specifica (>=2 segmenti): un padre a
    // un segmento solo ("data", "services") e' condiviso da decine di bucket
    // e workflow scollegati, e trasformerebbe l'alias in un falso positivo
    // di massa (misurato: senza questo filtro, ~100 workflow risultavano
    // "referenziano packages/articles/content/" solo perche' nominano
    // "data/..." per un bucket diverso).
    const par = parentOf(rel);
    if (par && par.includes('/')) aliases.get(bucketId).add(par);
  };
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        const real = symlinkTargetAbs(abs);
        if (real === null) continue;
        const bucket = bucketAbs.find((b) => real === b.abs || real.startsWith(b.abs + path.sep));
        if (bucket) addAlias(bucket.id, path.relative(ROOT, abs));
      } else if (e.isDirectory()) {
        walk(abs, depth + 1);
      }
    }
  };
  walk(ROOT, 0);
  ALIAS_CACHE = aliases;
  return aliases;
}

/** Un testo nomina questo bucket? Forma piena/spezzata, indizio debole, alias-symlink, o enumerazione del padre. */
export function bucketsReferencedBy(text, { strictPathTokens = false } = {}) {
  const source = String(text ?? '');
  const norm = normalizeJoins(source);
  const rawEnum = enumerationTargets(source).join('\n');
  const enumArgs = normalizeJoins(rawEnum);
  const legacyMatches = (p, hay) => new RegExp(`['"\`(\\s=,\\[:!]${esc(p)}(?:['"\`/\\s),\\]*]|$)`, 'm').test(hay);
  const strictMatches = (p, hay) => {
    // Bucket names such as `docs` also occur as ordinary identifiers (for
    // example Firestore query results named `docs`). A path token needs a
    // filesystem boundary after it; a bare word in code is not a checkout
    // dependency. Do not match the `/` in a sparse exclusion (`!/docs/`).
    const after = p.includes('/') ? "(?=$|[/\\s'\"`),])" : "(?=[/'\"`])";
    return new RegExp(`(?<![\\w$])(?<!!/)${esc(p)}${after}`, 'm').test(hay);
  };
  const matches = strictPathTokens ? strictMatches : legacyMatches;
  const enumerates = (p) => strictPathTokens && new RegExp(
    "(?:^|[\\s'\"`(=,\\[])" + esc(p) + "(?:[/*\\s]|$)",
    'm',
  ).test(enumArgs);
  // Si cerca sul testo GREZZO e su quello normalizzato, e si prende l'unione.
  // La normalizzazione serve a scoprire `path.join(ROOT, 'public', 'images')`,
  // ma applicata da sola ne perde altri: un array di percorsi come
  // `['data/', 'public/data/']` diventa `'data//public/data/'`, e il carattere
  // che precede `public/data` non e' piu' una virgoletta. Cosi' l'ha mancato
  // per `guard-data-integrity.mjs` e `validate-third-party-secrets.mjs`.
  // Regola: la normalizzazione puo' solo AGGIUNGERE match, mai toglierne.
  const refersTo = (p, hay, rawHay) => matches(p, hay) || (rawHay !== undefined && matches(p, rawHay));
  const hit = new Set();
  for (const b of BUCKETS) {
    const clean = b.id.replace(/\/$/, '');
    if (refersTo(clean, norm, source) || enumerates(clean)) { hit.add(b.id); continue; }
    const aliasPaths = bucketAliasPaths().get(b.id);
    if (aliasPaths) {
      let aliased = false;
      for (const alias of aliasPaths) { if (refersTo(alias, norm, source)) { aliased = true; break; } }
      if (aliased) { hit.add(b.id); continue; }
    }
    const par = parentOf(b.id);
    if (!par || !refersTo(par, norm, source)) continue;
    // Indizio debole: il padre e' nominato e il segmento finale compare come token
    // quotato — tipico di `una costante di cartella piu' il segmento finale`, dove la variabile nasconde
    // il prefisso.
    const last = clean.split('/').pop();
    if (new RegExp(`['"]${esc(last)}['"]`).test(source)) { hit.add(b.id); continue; }
    // Oppure: qualcuno enumera il padre, quindi non nomina i figli.
    const parentEnumerated = strictPathTokens
      ? enumerates(par)
      : new RegExp(`(?:^|[\\s'"\`(=,\\[])${esc(par)}[/*]`, 'm').test(enumArgs);
    if (refersTo(par, enumArgs, rawEnum) || parentEnumerated) hit.add(b.id);
  }
  return hit;
}

const CODE_SOURCE = /\.(?:mjs|cjs|js|mts|cts|tsx?|jsx?)$/i;

// I cataloghi di traduzione sono linguaggio naturale, non percorsi: una frase
// come 'Italy data' + l'esempio di ricerca "jobs" bastano all'indizio debole per
// nominare `data/jobs/` (702 MB) senza che nessun codice la apra.
const LOCALE_CATALOG_SOURCE = /^services\/locales\/[^/]+\.ts$/;

function bucketsReferencedByJobSources(exec, sources, { strictPathTokens = false, skipLocaleCatalogs = false } = {}) {
  // Keep the workflow commands and each loaded module separate. Combining
  // unrelated source text let a parent token in one module and a child token
  // in another fabricate a generated-data path that no code opens. Comments
  // in source files are not runtime dependencies either.
  const needed = new Set(bucketsReferencedBy(exec, { strictPathTokens }));
  for (const { rel, src } of sources) {
    if (skipLocaleCatalogs && LOCALE_CATALOG_SOURCE.test(rel)) continue;
    const code = CODE_SOURCE.test(rel) ? stripSourceComments(src) : src;
    for (const bucket of bucketsReferencedBy(code, { strictPathTokens })) needed.add(bucket);
  }
  return needed;
}

// `git-commit-data.sh` contains the legacy shared-data path as well as the
// isolated `--extra-only` path. A monitor that passes `--extra-only` owns only
// its explicit extra path; counting the helper's dormant legacy branches as
// runtime reads would keep the checkout full and recreate the timeout that
// this mode is meant to avoid.
const EXTRA_ONLY_DATA_COMMIT = /\b(?:bash|sh)\s+scripts\/lib\/git-commit-data\.sh\s+(?:\\\s+)*--extra-only\b/;

/**
 * Il job drip legge solo Firestore e pochi file sorgente. Con l'analisi
 * lessicale predefinita il bucket `data/jobs/` entra nei `needs` per un indizio
 * debole (un identificatore `data` in un modulo + la stringa quotata `'jobs'`,
 * per esempio la costante `JOBS: 'jobs'` di newsletterSegments.js, che e' un
 * segmento di interesse e non un percorso, o una frase dei cataloghi di
 * traduzione): 702 MB di checkout per nessuna lettura reale. Qui si usa
 * l'analisi stretta per modulo, senza commenti, con percorsi per intero e senza
 * i cataloghi `services/locales/*.ts`: la stessa del job `deploy-functions`. La chiusura
 * resta comunque verificata dal verifier (`verify-checkout-profiles.mjs`) e dal
 * test di perimetro di tests/checkout-sparse-profiles.test.ts.
 * Il winback resta a checkout pieno: la CI, su un albero completo, trova nella
 * sua chiusura 6.829 MB di dipendenze (`data/jobs/`, `public/images/` e altri
 * percorsi), mentre un worktree sparse non contiene `data/` e `public/` e non
 * permette di misurare correttamente quella chiusura.
 */
const STRICT_SOURCE_ANALYSIS_JOBS = new Set([
  'send-onboarding-drip.yml:drip',
]);

/** Analizza un singolo job. */
function analyzeJobCheckout(jobId, job, workflowEnvText, npmScripts, workflowFile) {
  const exec = textOfSteps(job?.steps) + '\n' + workflowEnvText + '\n' +
    (job?.env && typeof job.env === 'object' ? Object.values(job.env).filter((v) => typeof v === 'string').join('\n') : '');
  const opaqueText = exec + resolveNpmRunBodies(exec, npmScripts);
  const opaqueBy = [...new Set(OPAQUE_RULES.filter(([, r]) => r.test(opaqueText)).map(([k]) => k))];
  const entries = checkoutEntryPoints(exec, npmScripts);
  const inlineEntries = inlineModuleEntryPoints(exec);
  const resolved = transitiveClosure(entries);
  const extraOnlyDataCommit = EXTRA_ONLY_DATA_COMMIT.test(exec);
  const bucketResolved = extraOnlyDataCommit
    ? resolved.filter((r) => r.rel !== 'scripts/lib/git-commit-data.sh')
    : resolved;
  const codeCorpus = bucketResolved.map((r) => r.src).join('\n');
  const corpus = exec + '\n' + codeCorpus;
  // Questo e' il job in cui sono stati osservati entrambi i falsi positivi.
  // L'analisi stretta resta limitata al drip.
  const emailJobSources = STRICT_SOURCE_ANALYSIS_JOBS.has(`${workflowFile}:${jobId}`);
  const strictSourceAnalysis = (workflowFile === 'deploy-cloud-functions.yml' && jobId === 'deploy-functions')
    || emailJobSources;
  let needs = opaqueBy.length
    ? new Set(BUCKETS.map((b) => b.id))
    : strictSourceAnalysis
      ? bucketsReferencedByJobSources(exec, bucketResolved, { strictPathTokens: true, skipLocaleCatalogs: emailJobSources })
      : bucketsReferencedBy(corpus);
  if (workflowFile === 'social-copy-pack.yml' && jobId === 'generate') {
    const executableCode = bucketResolved.map((r) => stripSourceComments(r.src)).join('\n');
    needs = bucketsReferencedBy(exec + '\n' + executableCode);
    const exactDocInputsPresent = SOCIAL_COPY_REQUIRED_SPARSE_PATHS
      .every((rel) => corpus.includes(rel.slice(1)));
    const docsEnumerated = enumerationTargets(executableCode)
      .some((target) => /(?:^|[/'"`\s])docs(?:\/|['"`\s),]|$)/.test(target));
    // The workflow re-includes the three source documents individually. The
    // verifier checks every literal opened path against those sparse rules;
    // requiring all 706 docs because those exact files are read is a bucket
    // granularity false positive. Directory enumeration still keeps the full
    // docs bucket in `needs`.
    if (exactDocInputsPresent && !docsEnumerated) needs.delete('docs/');
  }
  if (needs.has('public/images/')) needs.add('public/data/');
  const exclude = BUCKETS.filter((b) => !needs.has(b.id));
  // Se anche escludendo tutto il possibile resta piu' di CROSSOVER_MB, lo sparse
  // e' controproducente: meglio un fetch unico. Il job resta a checkout pieno.
  const residual = TREE_MB - exclude.reduce((a, b) => a + b.mb, 0);
  if (residual > CROSSOVER_MB) {
    return {
      jobId, hasCheckout: (job?.steps ?? []).some((st) => typeof st?.uses === 'string' && st.uses.startsWith('actions/checkout@')),
      opaqueBy, entries, inlineEntries, filesFollowed: resolved.length, closure: resolved.map((r) => r.rel),
      extraOnlyDataCommit,
      needs: [...needs].sort(), exclude: [], aboveCrossover: true,
      savedMb: 0, savedFiles: 0, checkoutMb: TREE_MB,
    };
  }
  const hasCheckout = (job?.steps ?? []).some((s) => typeof s?.uses === 'string' && s.uses.startsWith('actions/checkout@'));
  return {
    jobId, hasCheckout, opaqueBy, entries, inlineEntries, filesFollowed: resolved.length,
    closure: resolved.map((r) => r.rel),
    extraOnlyDataCommit,
    needs: [...needs].sort(),
    exclude: exclude.map((b) => b.id),
    aboveCrossover: false,
    savedMb: exclude.reduce((a, b) => a + b.mb, 0),
    savedFiles: exclude.reduce((a, b) => a + b.files, 0),
    checkoutMb: TREE_MB - exclude.reduce((a, b) => a + b.mb, 0),
  };
}

/**
 * Memoizzazione per percorso. L'analisi di un workflow e' pura rispetto al
 * contenuto del repo, e nella suite di test viene richiesta piu' volte (dal
 * guard e dai singoli casi): senza cache la stessa passata costava 24,5s invece
 * di 8s. In un processo che gira una volta sola non cambia nulla.
 */
const ANALYSIS_CACHE = new Map();

export function analyzeWorkflow(file, npmScripts) {
  if (ANALYSIS_CACHE.has(file)) return ANALYSIS_CACHE.get(file);
  const r = analyzeWorkflowUncached(file, npmScripts);
  ANALYSIS_CACHE.set(file, r);
  return r;
}

function analyzeWorkflowUncached(file, npmScripts) {
  const raw = readSafe(file);
  let doc = null;
  try { doc = YAML.parse(raw, { logLevel: 'silent' }); } catch { /* illeggibile → nessun job, resta com'e' */ }
  const envText = doc?.env && typeof doc.env === 'object'
    ? Object.values(doc.env).filter((v) => typeof v === 'string').join('\n') : '';
  const jobs = doc?.jobs && typeof doc.jobs === 'object'
    ? Object.entries(doc.jobs).map(([id, j]) => analyzeJobCheckout(id, j, envText, npmScripts, path.basename(file))) : [];
  return { file: path.basename(file), parsed: doc !== null, jobs };
}

export function analyzeAll() {
  const pkg = JSON.parse(readSafe(path.join(ROOT, 'package.json')) ?? '{}');
  return fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f)).sort()
    .map((f) => analyzeWorkflow(path.join(WF_DIR, f), pkg.scripts));
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const all = analyzeAll();
  const jobs = all.flatMap((w) => w.jobs.filter((j) => j.hasCheckout).map((j) => ({ ...j, file: w.file })));
  const avg = jobs.reduce((a, j) => a + j.checkoutMb, 0) / jobs.length;
  console.log(`workflow: ${all.length} | job con checkout: ${jobs.length} | opachi: ${jobs.filter((j) => j.opaqueBy.length).length}`);
  console.log(`checkout medio: ${avg.toFixed(0)} MB contro ${TREE_MB} MB → -${(100 - (avg / TREE_MB) * 100).toFixed(0)}%`);
  console.log(`job al minimo (${BASELINE_MB} MB): ${jobs.filter((j) => j.exclude.length === BUCKETS.length).length}`);
  const hist = {};
  for (const j of jobs) { const k = j.checkoutMb < 300 ? 'a) <300 MB' : j.checkoutMb < 1000 ? 'b) 300MB-1GB' : j.checkoutMb < 3000 ? 'c) 1-3 GB' : 'd) >3 GB'; hist[k] = (hist[k] || 0) + 1; }
  console.log('\n=== distribuzione del checkout risultante ===');
  for (const [k, v] of Object.entries(hist).sort()) console.log(String(v).padStart(4), k);
  if (process.argv.includes('--list')) for (const j of jobs.sort((a, b) => b.checkoutMb - a.checkoutMb)) console.log(String(j.checkoutMb).padStart(5) + 'MB', (j.file + ':' + j.jobId).padEnd(56), j.opaqueBy.join(',') || '');
  if (process.argv.includes('--json')) fs.writeFileSync(process.env.OUT || '/tmp/profiles.json', JSON.stringify(all, null, 1));
}
