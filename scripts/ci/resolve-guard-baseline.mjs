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
 *   - `success`: il confronto è stato fatto e non c'era niente da ripristinare;
 *   - `failure`: vale solo se il confronto è stato fatto E il ripristino è
 *     riuscito. Altrimenti quei push non sono a posto: ripartendo da prima,
 *     l'esecuzione successiva li rivede e ritenta. Dopo MAX_UNFINISHED_RUNS
 *     confronti o ripristini non riusciti si va avanti con un avviso, o un
 *     intervallo troppo lungo per il tetto del passo crescerebbe per sempre.
 *     Un'esecuzione fallita prima del confronto non conta: non ha provato.
 *
 * Se la base non si trova si usa `github.event.before`, scritto nel log.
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
export const MAX_UNFINISHED_RUNS = 3;
// Senza finestra GitHub restituisce a tratti un elenco fermo a mesi prima
// (vedi lib/run-listing-window.mjs): la base sarebbe vecchissima, e la guardia
// ripristinerebbe file cambiati di proposito da allora.
const RUN_LISTING_WINDOW_DAYS = 3;

/**
 * @param {{
 *   eventBefore: string, after: string, runId?: string|number,
 *   listRuns: () => Array<{id: number|string, conclusion: string|null, head_sha: string, created_at?: string}>,
 *   stepConclusions: (runId: number|string) => Record<string, string|null>,
 *   isAncestor: (sha: string, descendant: string) => boolean,
 * }} options `listRuns` restituisce le esecuzioni concluse su main.
 */
export function resolveGuardBaseline({ eventBefore, after, runId, listRuns, stepConclusions, isAncestor }) {
  const fallback = (why) => ({ before: eventBefore, source: `github.event.before (${why})` });
  try {
    const unfinished = [];
    for (const run of newestFirst(listRuns())) {
      if (String(run.id) === String(runId) || run.head_sha === after) continue;
      if (run.conclusion !== 'success' && run.conclusion !== 'failure') continue;
      // Una riesecuzione vecchia vede anche run di commit successivi al suo.
      if (!isAncestor(run.head_sha, after)) continue;
      const inspected = { before: run.head_sha, source: `esecuzione ${run.id}, ${run.conclusion}` };
      if (run.conclusion === 'success') return inspected;
      const steps = stepConclusions(run.id);
      const detected = steps[DETECT_STEP];
      if (!detected || detected === 'skipped') continue;
      if (detected === 'success' && steps[RESTORE_STEP] === 'success') return inspected;
      unfinished.push(inspected);
      if (unfinished.length >= MAX_UNFINISHED_RUNS) return { ...unfinished[0], gaveUp: true };
    }
    return fallback('nessuna esecuzione conclusa tra gli antenati');
  } catch (error) {
    return fallback(`storico non leggibile: ${String(error?.message ?? error).split('\n')[0].slice(0, 160)}`);
  }
}

function ghJson(endpoint) {
  return JSON.parse(execFileSync('gh', ['api', '-X', 'GET', endpoint], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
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
  const { before, source, gaveUp } = resolveGuardBaseline({
    eventBefore,
    after,
    runId,
    listRuns: () => ghJson(`repos/${repo}/actions/workflows/${GUARD_WORKFLOW}/runs?branch=main&status=completed&${createdSinceQuery(RUN_LISTING_WINDOW_DAYS)}&per_page=100`).workflow_runs ?? [],
    stepConclusions: (id) => Object.fromEntries(
      (ghJson(`repos/${repo}/actions/runs/${id}/jobs?per_page=10`).jobs ?? [])
        .flatMap((job) => job.steps ?? [])
        .map((step) => [step.name, step.conclusion]),
    ),
    isAncestor: isAncestorInGit,
  });
  console.log(`Base del confronto: ${before} — ${source}; push: ${eventBefore}..${after}`);
  if (gaveUp) console.log(`::warning::${MAX_UNFINISHED_RUNS} esecuzioni senza un confronto o un ripristino riuscito: i push fino a ${before} non vengono più ritentati, vanno controllati a mano.`);
  if (output) appendFileSync(output, `before=${before}\n`);
}

if (isInvokedDirectly(import.meta.url)) main();
