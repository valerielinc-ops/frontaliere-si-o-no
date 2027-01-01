#!/usr/bin/env node
/**
 * resolve-guard-baseline.mjs — da quale commit parte il confronto della
 * guardia dei dati (`guard-data-integrity.yml`).
 *
 * `github.event.before` copre solo il push che ha avviato l'esecuzione. Il
 * gruppo `concurrency` ne tiene una sola in attesa e annulla le altre, quindi
 * con molti push ravvicinati i push annullati non li confrontava nessuno
 * (30-12-2026: 9 esecuzioni annullate su 17 in 15 minuti, #24237). La base è
 * perciò l'ultimo commit controllato davvero:
 *
 *   - confronto riuscito e niente da ripristinare, o file ripristinato: quel
 *     commit è a posto;
 *   - confronto riuscito e ripristino fallito: il file è ancora troncato su
 *     main. Ripartendo da prima, l'esecuzione successiva lo rivede e ritenta.
 *     Dopo MAX_ATTEMPTS ripristini falliti si va avanti: la issue urgente è già
 *     aperta e dice che il file non è stato ripristinato;
 *   - confronto fallito: quei push non li ha visti nessuno. Si riparte da prima
 *     e, dopo MAX_ATTEMPTS, ci si ferma in rosso invece di saltarli: riuscita la
 *     riesecuzione dell'ultima fallita, la guardia riprende da sola;
 *   - esecuzione fermata o saltata prima del confronto: non dice niente.
 *
 * Se lo storico non si legge si usa `github.event.before`, scritto nel log.
 *
 * Env: GH_REPO, GH_TOKEN, EVENT_BEFORE, AFTER, GITHUB_RUN_ID, GITHUB_OUTPUT.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { createdSinceQuery, newestFirst } from './lib/run-listing-window.mjs';

export const GUARD_WORKFLOW = 'guard-data-integrity.yml';
export const DETECT_STEP = 'Detect catastrophic truncation';
export const RESTORE_STEP = 'Restore truncated files';
export const MAX_ATTEMPTS = 3;
// Senza finestra GitHub restituisce a tratti un elenco fermo a mesi prima
// (vedi lib/run-listing-window.mjs): la base sarebbe vecchissima, e la guardia
// ripristinerebbe file cambiati di proposito da allora.
const RUN_LISTING_WINDOW_DAYS = 3;
// Tempo per tutte le chiamate a GitHub, sotto i 5 minuti del passo: allo scadere
// si usa `github.event.before`, e questo push viene controllato comunque.
const API_BUDGET_MS = 240_000;

/**
 * @param {{
 *   eventBefore: string, after: string, runId?: string|number,
 *   listRuns: () => Array<{id: number|string, conclusion: string|null, head_sha: string, created_at?: string}>,
 *   stepConclusions: (runId: number|string) => Record<string, string|null>,
 *   isAncestor: (sha: string, descendant: string) => boolean,
 * }} options `listRuns` restituisce le esecuzioni concluse su main.
 * @returns {{before: string, source: string} | {blockedBy: Array<{id: number|string, head_sha: string}>}}
 */
export function resolveGuardBaseline({ eventBefore, after, runId, listRuns, stepConclusions, isAncestor }) {
  const fallback = (why) => ({ before: eventBefore, source: `github.event.before (${why})` });
  try {
    const unrestored = [];
    const undetected = [];
    for (const run of newestFirst(listRuns())) {
      if (String(run.id) === String(runId) || run.head_sha === after) continue;
      if (run.conclusion !== 'success' && run.conclusion !== 'failure') continue;
      // Una riesecuzione vecchia vede anche run di commit successivi al suo.
      if (!isAncestor(run.head_sha, after)) continue;
      const steps = stepConclusions(run.id);
      const detected = steps[DETECT_STEP];
      if (!detected || detected === 'skipped') continue;
      if (detected !== 'success') {
        undetected.push(run);
        if (undetected.length >= MAX_ATTEMPTS) return { blockedBy: undetected };
        continue;
      }
      const inspected = { before: run.head_sha, source: `esecuzione ${run.id}, ${run.conclusion}` };
      if (run.conclusion === 'success' || steps[RESTORE_STEP] === 'success') return inspected;
      unrestored.push(inspected);
      if (unrestored.length >= MAX_ATTEMPTS) return unrestored[0];
    }
    return fallback('nessuna esecuzione conclusa tra gli antenati');
  } catch (error) {
    return fallback(`storico non leggibile: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
  }
}

function ghJson(endpoint, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('tempo per le chiamate a GitHub esaurito');
  return JSON.parse(execFileSync('gh', ['api', '-X', 'GET', endpoint], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: Math.min(60_000, remaining),
  }));
}

function isAncestorInGit(sha, descendant) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, descendant], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main() {
  const { GH_REPO: repo, EVENT_BEFORE: eventBefore, AFTER: after, GITHUB_RUN_ID: runId, GITHUB_OUTPUT: output } = process.env;
  if (!repo || !eventBefore || !after) throw new Error('GH_REPO, EVENT_BEFORE e AFTER sono obbligatorie');
  const deadline = Date.now() + API_BUDGET_MS;
  const { before, source, blockedBy } = resolveGuardBaseline({
    eventBefore,
    after,
    runId,
    listRuns: () => ghJson(`repos/${repo}/actions/workflows/${GUARD_WORKFLOW}/runs?branch=main&status=completed&${createdSinceQuery(RUN_LISTING_WINDOW_DAYS)}&per_page=100`, deadline).workflow_runs ?? [],
    stepConclusions: (id) => Object.fromEntries(
      (ghJson(`repos/${repo}/actions/runs/${id}/jobs?per_page=10`, deadline).jobs ?? [])
        .flatMap((job) => job.steps ?? [])
        .map((step) => [step.name, step.conclusion]),
    ),
    isAncestor: isAncestorInGit,
  });
  if (blockedBy) {
    throw new Error(`${blockedBy.length} confronti falliti di fila: i push fino a ${blockedBy[0].head_sha} non li ha controllati nessuno. Correggi la causa e riesegui l'esecuzione ${blockedBy[0].id}: se riesce, la guardia riprende da lì.`);
  }
  console.log(`Base del confronto: ${before} — ${source}; push: ${eventBefore}..${after}`);
  if (output) appendFileSync(output, `before=${before}\n`);
}

if (isInvokedDirectly(import.meta.url)) main();
