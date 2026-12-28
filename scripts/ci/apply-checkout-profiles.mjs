#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Scrive nei workflow lo sparse-checkout calcolato da checkout-profile-analyzer.mjs.
 *
 * Perche' l'inserimento e' testuale e non via YAML.stringify: un round-trip del
 * pacchetto `yaml` riscrive 88 dei 204 workflow (virgolette, larghezza righe,
 * blocchi). Sarebbe un diff illeggibile su file di produzione. Qui si inseriscono
 * solo le righe nuove e si VERIFICA dopo, confrontando gli alberi YAML parsati,
 * che l'unica differenza siano le chiavi aggiunte.
 *
 *   node scripts/ci/apply-checkout-profiles.mjs [--dry-run|--check] [--only <file.yml>]
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { analyzeWorkflow, TREE_MB, ROOT } from './checkout-profile-analyzer.mjs';
import { SOCIAL_COPY_REQUIRED_SPARSE_PATHS } from './checkout-profile-contracts.mjs';

export { SOCIAL_COPY_REQUIRED_SPARSE_PATHS } from './checkout-profile-contracts.mjs';

const WF_DIR = path.join(ROOT, '.github/workflows');
const DRY = process.argv.includes('--dry-run');
const CHECK = process.argv.includes('--check');
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const MARK = '# checkout sparse: generato da scripts/ci/apply-checkout-profiles.mjs';
const FULL_CHECKOUT_MARK = '# checkout profile: intentionally full';

// `data/blog-articles-data.ts` is a symlink into the article package and its
// source imports `./blogImageCdnMirror`. TypeScript resolves that import from
// the logical `data/` path, so a sparse typecheck must carry both the package
// files and the matching `data/` symlink alias.
export const TYPECHECK_REQUIRED_SPARSE_PATHS = [
  '/data/blog-articles-data.ts',
  '/data/blogImageCdnMirror.ts',
  '/packages/articles/content/blog-articles-data.ts',
  '/packages/articles/content/blogImageCdnMirror.ts',
];

// The OG prewarm consumes the same assembled active-job dataset as deploy and
// hashes employer-logo bytes into card cache names. These runtime inputs are
// read through fs, so the static workflow analyzer cannot infer them reliably.
const JOB_OG_PREWARM_REQUIRED_SPARSE_PATHS = Object.freeze({
  prepare: ['/data/jobs/', '/public/images/brands/'],
  render: ['/public/images/brands/'],
});

/**
 * Input letti dal build globale mentre gira nel job `vitest`.
 *
 * I nomi `data/blog-articles-data.ts`, `data/blogImageCdnMirror.ts` e
 * `data/swiss-articles-data.ts` sono symlink: Git deve materializzare sia i
 * link sotto `data/` sia i bersagli reali nel package degli articoli. Gli altri
 * file sono sorgenti letti da Vite/build-plugin a runtime, quindi non bastano la
 * chiusura degli import statici né un profilo che guarda solo il typecheck.
 * Tenere il contratto qui, accanto al generatore dei profili, evita che
 * `tests.yml`, il verifier e i test possano divergere.
 */
export const GLOBAL_TESTS_REQUIRED_SPARSE_PATHS = Object.freeze([
  '/package.json',
  '/scripts/ci/check-below-floor-bridge.mjs',
  '/scripts/ci/check-sibling-patterns.mjs',
  // check-sibling-patterns.mjs importa il registro dei file generati e la sua chiusura.
  '/scripts/ci/generated-files-registry.mjs',
  '/scripts/ci/prepare-crawler-workflow-corpus-sync.mjs',
  '/scripts/lib/crawler-contract-observers.mjs',
  '/scripts/ci/translate-watchdog-pin.mjs',
  '/scripts/lib/crawler-generation-group-ids.mjs',
  '/scripts/lib/canonical-json-digest.mjs',
  '/scripts/ci/identical-twin-import-gate.mjs',
  '/scripts/ci/sample-mem-during.sh',
  '/data/blog-articles-data.ts',
  '/data/blogImageCdnMirror.ts',
  '/data/swiss-articles-data.ts',
  '/data/fuel-prices.json',
  '/public/data/fuel-prices.json',
  '/packages/articles/content/blog-articles-data.ts',
  '/packages/articles/content/swiss-articles-data.ts',
  '/packages/articles/content/blogArticleIds.ts',
  '/packages/articles/content/routerBlogData.ts',
  '/packages/articles/content/routerSwissData.ts',
  '/packages/articles/content/blogImageCdnMirror.ts',
  '/packages/articles/content/blog-body/de/simulazione-fiscale-frontaliere-2026.ts',
  '/packages/articles/content/blog-body/en/simulazione-fiscale-frontaliere-2026.ts',
  '/packages/articles/content/blog-body/fr/simulazione-fiscale-frontaliere-2026.ts',
  '/packages/articles/content/blog-body/it/simulazione-fiscale-frontaliere-2026.ts',
  '/packages/articles/content/blog-meta-it.ts',
  '/packages/articles/content/blog-meta-en.ts',
  '/packages/articles/content/blog-meta-de.ts',
  '/packages/articles/content/blog-meta-fr.ts',
  '/packages/articles/content/blog-meta-ch-it.ts',
  '/packages/articles/content/blog-meta-ch-en.ts',
  '/packages/articles/content/blog-meta-ch-de.ts',
  '/packages/articles/content/blog-meta-ch-fr.ts',
  '/packages/articles/content/seo/seo-blog.ts',
  '/packages/articles/content/seo/seo-blog-7.ts',
  '/packages/articles/content/seo/seo-blog-ch.ts',
  '/packages/articles/content/seo/seoMetadataType.ts',
]);

/** Righe dei pattern sparse per una lista di bucket da escludere. */
export function sparsePatterns(exclude, include = []) {
  return ['/*', ...exclude.map((id) => '!/' + id), ...include];
}

function sparsePatternMatches(pattern, target) {
  const normalized = pattern.replace(/^!\/?/, '').replace(/^\//, '');
  if (normalized === '*' || normalized === '') return true;
  if (normalized.endsWith('/')) return target.startsWith(normalized);
  if (normalized.includes('*')) {
    const re = new RegExp(`^${normalized.split('*').map((p) => p.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')).join('.*')}$`);
    return re.test(target);
  }
  return target === normalized || target.startsWith(normalized + '/');
}

export function sparseIncludesPath(raw, target) {
  let included = false;
  for (const line of String(raw ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const excluded = trimmed.startsWith('!');
    if (!sparsePatternMatches(trimmed, target)) continue;
    included = !excluded;
  }
  return included;
}

/**
 * Verifica gli input runtime non chiudibili dal grafo statico del job globale.
 * Un checkout pieno (o un profilo senza sparse-checkout) e' sicuro per
 * costruzione; qui si controlla solo il job `vitest` con un allow-list.
 */
export function missingGlobalTestsSparsePaths(text, file = 'workflow.yml') {
  let doc;
  try { doc = YAML.parse(text, { logLevel: 'silent' }); } catch { return []; }
  const job = doc?.jobs?.vitest;
  if (!job) return [];
  const checkout = (job.steps ?? []).find(
    (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
  );
  const sparse = checkout?.with?.['sparse-checkout'];
  if (sparse === undefined) return [];
  const checkoutPath = String(checkout?.with?.path ?? '').replace(/^\.?\/?/, '').replace(/\/+$/, '');
  if (checkoutPath !== '') return [];
  return GLOBAL_TESTS_REQUIRED_SPARSE_PATHS
    .filter((target) => !sparseIncludesPath(sparse, target.slice(1)))
    .map((target) => `${file}:vitest:${target}`);
}

/**
 * Verifica i checkout sparsi dei job che lanciano `typecheck:gate`.
 * Un checkout pieno (nessuna chiave sparse-checkout) è sicuro per costruzione;
 * un profilo sparse deve invece includere il link e il suo target del corpus.
 */
export function missingTypecheckSparsePaths(text, file = 'workflow.yml') {
  let doc;
  try { doc = YAML.parse(text, { logLevel: 'silent' }); } catch { return []; }
  const missing = [];
  for (const [jobId, job] of Object.entries(doc?.jobs ?? {})) {
    if (!JSON.stringify(job).includes('typecheck:gate') && !JSON.stringify(job).includes('check-typecheck-baseline.mjs')) continue;
    for (const step of job?.steps ?? []) {
      if (typeof step?.uses !== 'string' || !step.uses.startsWith('actions/checkout@')) continue;
      const sparse = step?.with?.['sparse-checkout'];
      if (sparse === undefined) continue;
      // A checkout with `path:` lands in a subdirectory (e.g. tests.yml's
      // trusted `native-automerge-main` source): tsc never runs there, so its
      // allowlist is not the typecheck profile.
      const checkoutPath = String(step?.with?.path ?? '').replace(/^\.\/?/, '').replace(/\/+$/, '');
      if (checkoutPath !== '') continue;
      for (const target of TYPECHECK_REQUIRED_SPARSE_PATHS) {
        if (!sparseIncludesPath(sparse, target.slice(1))) missing.push(`${file}:${jobId}:${target}`);
      }
    }
  }
  return missing;
}

/**
 * Inserisce `sparse-checkout` nel passo di checkout del job dato.
 *
 * Ritorna `{ text, status }`:
 *   - `patched`  blocco inserito o aggiornato;
 *   - `manual`   il passo ha gia' uno sparse-checkout scritto a mano, oppure
 *                porta il marcatore `FULL_CHECKOUT_MARK` → NON si tocca.
 *                Alcuni profili sono piu' snelli di quanto questo script sappia
 *                produrre (`measure-deploy-delta.yml` si porta giu' un solo file
 *                .py), mentre altri hanno misure runtime che giustificano il
 *                checkout pieno: sovrascriverli sarebbe una regressione;
 *   - `nostep`   nessun passo di checkout in questo job.
 *
 * Il blocco viene ACCODATO in fondo al `with:` esistente, non anteposto: cosi'
 * le chiavi gia' presenti (`fetch-depth`, `token`, e i commenti inline attaccati
 * a esse) restano dove sono e il diff resta leggibile.
 */
export function patchJobCheckout(text, jobId, patterns) {
  const lines = text.split('\n');
  const doc = YAML.parseDocument(text);
  const steps = doc.getIn(['jobs', jobId, 'steps'], true);
  if (!steps?.items) return { text, status: 'nostep' };

  const checkoutSteps = steps.items.filter((it) => {
    const uses = it?.get?.('uses');
    return typeof uses === 'string' && uses.startsWith('actions/checkout@');
  });
  if (checkoutSteps.length === 0) return { text, status: 'nostep' };
  // Piu' di un checkout nello stesso job significa alberi diversi (`path:`, o
  // un altro `repository:`), e l'analisi qui e' per job — non saprebbe a quale
  // dei due attribuire i percorsi. Meglio non toccarlo che indovinare.
  // Oggi ne esiste uno solo (`matrix-equivalence-check.yml`, che builda e resta
  // pieno comunque), ma senza questo guard il primo job simile che nasce si
  // prenderebbe i pattern sul checkout sbagliato.
  if (checkoutSteps.length > 1) return { text, status: 'multi' };
  const stepNode = checkoutSteps[0];

  const usesPair = stepNode.items.find((p) => String(p.key) === 'uses');
  const usesLine = text.slice(0, usesPair.key.range[0]).split('\n').length - 1;
  const keyCol = lines[usesLine].indexOf('uses:');
  const stepIndent = ' '.repeat(keyCol);
  const childIndent = ' '.repeat(keyCol + 2);

  const withPair = stepNode.items.find((p) => String(p.key) === 'with');
  const hasSparse = withPair && stepNode.getIn(['with', 'sparse-checkout']) !== undefined;
  // Il marcatore va cercato NEL PASSO, non nel file: un workflow puo' avere un
  // job generato e un altro scritto a mano, e un `includes` sull'intero testo
  // farebbe passare il secondo per generato — sovrascrivendolo.
  const stepText = text.slice(stepNode.range[0], stepNode.range[2]);
  const generated = hasSparse && stepText.includes(MARK);
  if (stepText.includes(FULL_CHECKOUT_MARK)) return { text, status: 'manual' };
  if (hasSparse && !generated) return { text, status: 'manual' };

  // `patterns` vuoto significa RIMUOVI: il job e' finito sopra la soglia di
  // convenienza (CROSSOVER_MB) e deve tornare a checkout pieno. Serve davvero —
  // la misura controllata ha spostato 65 job da «sparse» a «pieno», e senza
  // rimozione sarebbero rimasti con un profilo che li rallenta.
  if (patterns.length === 0) {
    if (!withPair || !generated) return { text, status: 'nostep' };
  }

  const block = patterns.length === 0 ? [] : [
    `${childIndent}${MARK}`,
    `${childIndent}sparse-checkout: |`,
    ...patterns.map((p) => `${childIndent}  ${p}`),
    `${childIndent}sparse-checkout-cone-mode: false`,
  ];

  if (!withPair) {
    lines.splice(usesLine + 1, 0, `${stepIndent}with:`, ...block);
    return { text: lines.join('\n'), status: 'patched' };
  }

  // Confini del blocco `with:` esistente.
  const withLine = text.slice(0, withPair.key.range[0]).split('\n').length - 1;
  const withCol = lines[withLine].search(/\S/);
  let end = withLine + 1;
  let lastContent = withLine;
  while (end < lines.length) {
    const l = lines[end];
    if (l.trim() === '') { end++; continue; }
    if (l.search(/\S/) <= withCol) break;
    lastContent = end; end++;
  }

  // Togli un blocco generato in precedenza (marcatore + scalare + cone-mode).
  const region = lines.slice(withLine + 1, lastContent + 1);
  const kept = [];
  for (let i = 0; i < region.length; i++) {
    const l = region[i];
    if (l.includes(MARK)) continue;
    if (/^\s*sparse-checkout:\s*\|/.test(l)) {
      const ind = l.search(/\S/);
      i++;
      while (i < region.length && (region[i].trim() === '' || region[i].search(/\S/) > ind)) i++;
      i--; continue;
    }
    if (/^\s*sparse-checkout-cone-mode:/.test(l)) continue;
    kept.push(l);
  }
  if (block.length === 0 && kept.length === 0) {
    // Il `with:` esisteva solo per ospitare il blocco generato: va via anche lui.
    lines.splice(withLine, lastContent - withLine + 1);
    return { text: lines.join('\n'), status: 'patched' };
  }
  lines.splice(withLine + 1, lastContent - withLine, ...kept, ...block);
  return { text: lines.join('\n'), status: 'patched' };
}

/** Confronta due YAML ignorando le chiavi che questo script ha il diritto di aggiungere. */
function semanticDiffOk(beforeRaw, afterRaw) {
  const strip = (o) => {
    if (Array.isArray(o)) return o.map(strip);
    if (o && typeof o === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(o)) {
        if (k === 'sparse-checkout' || k === 'sparse-checkout-cone-mode') continue;
        out[k] = strip(v);
      }
      // Un passo che prima non aveva `with:` ora ce l'ha, e dopo lo strip e'
      // vuoto: e' esattamente cio' che questo script ha il diritto di aggiungere.
      if (out.with && typeof out.with === 'object' && !Array.isArray(out.with) && Object.keys(out.with).length === 0) delete out.with;
      return out;
    }
    return o;
  };
  const a = JSON.stringify(strip(YAML.parse(beforeRaw, { logLevel: 'silent' })));
  const b = JSON.stringify(strip(YAML.parse(afterRaw, { logLevel: 'silent' })));
  return a === b;
}

/** Il lavoro vero. Sta dietro un guard: importare questo modulo non deve scrivere nulla. */
/**
 * Calcola e applica i profili a UN workflow gia' su disco.
 *
 * Esportata perche' i 24 `crawler-group-*.yml` sono generati da
 * `scripts/generate-crawler-group-workflows.mjs`: senza questa chiamata, il
 * primo rigenerato cancellerebbe i loro blocchi sparse in silenzio. I due
 * gruppi non hanno lo stesso profilo (20 uguali + 3 diversi, perche' i crawler
 * leggono file diversi), quindi il generatore non puo' avere una lista fissa:
 * deve passare da qui.
 *
 * Ritorna `{ text, jobsPatched, savedMb, manual }`. Non scrive: decide il
 * chiamante.
 */
// The crawler workflow generator renders the same group twice when a file
// needs shell compaction, and the barrier tests regenerate the full set again
// before producing the cross-repo artifacts. The profile result is a pure
// function of the workflow name, npm script table, and input bytes; caching it
// avoids re-parsing and re-walking identical generated workflows while keeping
// every profile decision and validation intact.
const PROFILE_RESULT_CACHE = new WeakMap();

function profileResultCacheFor(npmScripts, workflowName) {
  if (!npmScripts || typeof npmScripts !== 'object') return null;
  let byWorkflow = PROFILE_RESULT_CACHE.get(npmScripts);
  if (!byWorkflow) {
    byWorkflow = new Map();
    PROFILE_RESULT_CACHE.set(npmScripts, byWorkflow);
  }
  let byContent = byWorkflow.get(workflowName);
  if (!byContent) {
    byContent = new Map();
    byWorkflow.set(workflowName, byContent);
  }
  return byContent;
}

export function computeProfiledText(workflowPath, npmScripts) {
  const before = fs.readFileSync(workflowPath, 'utf8');
  const cache = profileResultCacheFor(npmScripts, path.basename(workflowPath));
  const cached = cache?.get(before);
  if (cached) return cached;
  const analysis = analyzeWorkflow(workflowPath, npmScripts);
  const manual = [];
  const multi = [];
  let text = before, jobsPatched = 0, savedMb = 0;
  for (const job of analysis.jobs) {
    if (!job.hasCheckout) continue;
    const runsTypecheck = [...(job.entries ?? []), ...(job.closure ?? [])].includes('scripts/ci/check-typecheck-baseline.mjs');
    const include = job.jobId === 'vitest' && job.exclude.length
      ? [...new Set([...TYPECHECK_REQUIRED_SPARSE_PATHS, ...GLOBAL_TESTS_REQUIRED_SPARSE_PATHS])]
      : runsTypecheck && job.exclude.length ? TYPECHECK_REQUIRED_SPARSE_PATHS
        : path.basename(workflowPath) === 'social-copy-pack.yml' && job.jobId === 'generate' && job.exclude.length
          ? SOCIAL_COPY_REQUIRED_SPARSE_PATHS
          : path.basename(workflowPath) === 'og-jobs-cache-prewarm.yml' && job.exclude.length
            ? JOB_OG_PREWARM_REQUIRED_SPARSE_PATHS[job.jobId] ?? []
            : [];
    const r = patchJobCheckout(text, job.jobId, job.exclude.length ? sparsePatterns(job.exclude, include) : []);
    if (r.status === 'manual') { manual.push(job.jobId); continue; }
    if (r.status === 'multi') { multi.push(job.jobId); continue; }
    if (r.status !== 'patched') continue;
    text = r.text; jobsPatched++; savedMb += job.savedMb;
  }
  if (text !== before) {
    YAML.parse(text, { logLevel: 'silent' });          // deve restare YAML valido
    if (!semanticDiffOk(before, text)) throw new Error("il diff semantico non e' limitato alle chiavi sparse-checkout");
  }
  const result = { text, before, jobsPatched, savedMb, manual, multi };
  cache?.set(before, result);
  return result;
}

/** Applica e SCRIVE. Ritorna il testo finale. */
export function applyProfilesToFile(workflowPath, npmScripts) {
  const r = computeProfiledText(workflowPath, npmScripts);
  if (r.text !== r.before) fs.writeFileSync(workflowPath, r.text);
  return r.text;
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const files = fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f)).sort().filter((f) => !ONLY || f === ONLY);

  let changed = 0, skipped = 0, savedMbTot = 0, jobsPatched = 0;
  const manual = [];
  const multiStep = [];
  const failures = [];
  const typecheckMissing = [];
  for (const f of files) {
    const full = path.join(WF_DIR, f);
    let r;
    try { r = computeProfiledText(full, pkg.scripts); }
    catch (e) { failures.push(`${f}: ${e.message}`); continue; }
    for (const j of r.manual) manual.push(`${f}:${j}`);
    for (const j of r.multi) multiStep.push(`${f}:${j}`);
    typecheckMissing.push(...missingTypecheckSparsePaths(r.text, f));
    jobsPatched += r.jobsPatched; savedMbTot += r.savedMb;
    if (r.text === r.before) { skipped++; continue; }
    if (!DRY && !CHECK) fs.writeFileSync(full, r.text);
    changed++;
  }

  console.log(`${DRY || CHECK ? `[${CHECK ? 'check' : 'dry-run'}] ` : ''}workflow modificati: ${changed} | invariati: ${skipped} | job con sparse: ${jobsPatched}`);
  console.log(`peso escluso in media per job: ${(savedMbTot / Math.max(1, jobsPatched)).toFixed(0)} MB su ${TREE_MB} MB`);
  if (manual.length) console.log(`sparse scritto a mano, lasciato com'e': ${manual.length} → ${manual.join(', ')}`);
  if (multiStep.length) console.log(`piu' di un checkout nel job, saltato: ${multiStep.length} → ${multiStep.join(', ')}`);
  console.log(`percorsi typecheck sparse mancanti: ${typecheckMissing.length}`);
  if (typecheckMissing.length) for (const x of typecheckMissing) console.error(`   ${x}`);
  if (failures.length) { console.error(`\n⚠️  ${failures.length} file NON modificati per verifica fallita:`); for (const x of failures) console.error('   ' + x); process.exitCode = 1; }
  if (CHECK && typecheckMissing.length) process.exitCode = 1;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) main();
