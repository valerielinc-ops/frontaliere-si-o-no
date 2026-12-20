import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * pr-body-generator-contract.mjs — il lato GENERATORE del contratto sul body.
 *
 * `pr-body-sections-check.mjs` e `pr-body-contract.yml` GIUDICANO un body già
 * scritto. Questo modulo sta dall'altra parte: è ciò che il generatore chiama
 * PRIMA di scriverlo, così che le due metà non possano divergere.
 *
 * Il difetto che chiude è di forma nota — «il generatore non conosce le regole
 * del gate che poi giudica quello che ha scritto»:
 *
 *   1. RESIDUI SENZA STATO. AGENTS.md #8 pretende che ogni bullet di
 *      `## Non implementato (ancora)` dichiari uno stato letterale, e il gate
 *      lo verifica (advisory, `bullet-without-state`). I generatori invece
 *      emettevano bullet nudi. Misurato sulle ultime 100 PR di ogni repo:
 *      sito 264 bullet su 554 senza stato (60 PR su 100), corpus 156 su 378
 *      (74 su 100). Non è cosmesi: `scripts/ci/followup-has-candidates.mjs`
 *      riapre come follow-up ogni bullet senza stato, quindi un residuo già
 *      chiuso torna indietro come issue nuova e la coda non si smaltisce.
 *
 *   2. `Closes` SU UNA FOLLOW-UP AGGREGATA. `pr-body-contract.yml` (blocco
 *      «Closes #N targeting a multi-item follow-up aggregate») fallisce la PR
 *      quando la issue bersaglio è una follow-up multi-item: `Closes` è
 *      GitHub-native e scatta al MERGE, chiudendo un'aggregata da 5 item
 *      perché ne è stato fatto 1 (il circuit-breaker del fixer ne fa 1 per
 *      run). Il generatore emetteva `Closes` incondizionatamente → PR ROSSA IN
 *      PARTENZA. Successo reale due volte nello stesso giorno: #5848 e #5862.
 *
 *   3. `Closes` SU UNA ISSUE CHE UN MONITOR CHIUDE DA SÉ. Le issue
 *      `[crawler-health] <slug>: …` si chiudono quando la misura del crawler
 *      torna `healthy`; `Cloud Function error: <name>` si chiudono dopo una
 *      lettura Cloud Logging completa e pulita. `Closes` prima del merge della
 *      misura anticipa la prova e il monitor può riaprire la issue e rilanciare
 *      il fixer (2026-10-02/03: #10945, #10947, #10948, #11089).
 *
 * La regola di aggregazione NON è riscritta qui: `isAggregate` arriva da
 * `scripts/ci/check-issue-already-resolved.mjs`, che è la stessa sorgente che
 * `pr-body-contract.yml` rispecchia. Generatore e gate condividono un'unica
 * definizione, quindi non possono dare due risposte diverse sullo stesso input.
 *
 * Uso da CLI (per i generatori che sono shell o prompt, non JavaScript):
 *   gh issue view N --json number,title,body,labels \
 *     | node scripts/lib/pr-body-generator-contract.mjs --closing-ref
 *   # → `Closes #N`  oppure  `Addresses #N`
 *
 *   node scripts/lib/pr-body-generator-contract.mjs --closing-ref --json < issue.json
 *   # → { "line": "...", "keyword": "...", "aggregate": true, "reason": "..." }
 */

import { isAggregate } from '../ci/check-issue-already-resolved.mjs';
import {
  CI_FAILURE_ISSUE_LABEL,
  RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE,
} from './github-actions-failure-title-contract.mjs';
import { ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE } from './assisted-application-readiness-title-contract.mjs';
import { ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE } from './orchestrator-heartbeat-issue-contract.mjs';
import {
  ISSUE_TITLE as REVENUE_SIGNAL_ISSUE_TITLE,
} from './revenue-signals.mjs';
import {
  ISSUE_TITLE as TRACKING_HEALTH_ISSUE_TITLE,
} from './tracking-health.mjs';
import { CORPUS_RUNNER_LABEL } from './classify-issue.mjs';
import { CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY } from './seo-ctr-page-acceptance-identity.mjs';
import { LOOP_ISSUE_BINDINGS } from './loop-fleet-issue.mjs';

// ---------------------------------------------------------------------------
// 1. Il vocabolario degli stati, dal lato di chi SCRIVE
// ---------------------------------------------------------------------------

/**
 * Le forme letterali che un bullet di residuo può dichiarare, esattamente come
 * vanno scritte. È la controparte di `STATE_PATTERNS` in
 * `pr-body-sections-check.mjs`: quelle sono le regex che RICONOSCONO, queste
 * sono le stringhe da EMETTERE. Il test `tests/pr-body-generators-state.test.ts`
 * verifica che ognuna di queste sia effettivamente riconosciuta dal gate, così
 * un refactor di una delle due metà non può lasciare l'altra a scrivere una
 * forma che non passa più.
 */
export const RESIDUAL_STATE_LITERALS = Object.freeze([
  'in questa PR',
  'PR concatenata #N',
  'per scelta',
  'by construction',
  'blocked: <causa>',
]);

/**
 * La tassonomia ABOLITA (pre-AGENTS.md #8). Un generatore che la suggerisce
 * ancora sta insegnando all'agente a scrivere bullet che il reviewer boccia e
 * che `followup-has-candidates.mjs` riapre. Il test la cerca nei generatori.
 */
export const ABOLISHED_DEFERRAL_LITERALS = Object.freeze([
  'out of scope',
  'posposto',
]);

// ---------------------------------------------------------------------------
// 2. Quale keyword di chiusura può emettere il generatore
// ---------------------------------------------------------------------------

/**
 * Normalizza le label comunque arrivino: `gh issue view --json labels` dà
 * oggetti `{name}`, l'API REST a volte stringhe, un prompt a volte un CSV.
 *
 * @param {unknown} labels
 * @returns {string[]}
 */
function labelNames(labels) {
  if (!labels) return [];
  const arr = Array.isArray(labels) ? labels : String(labels).split(',');
  return arr
    .map((l) => (typeof l === 'string' ? l : l?.name))
    .filter((n) => typeof n === 'string')
    .map((n) => n.trim());
}

/**
 * Titoli delle issue che un monitor chiude da sé sulla misura, e che quindi un
 * merge non deve chiudere. Le famiglie attive includono i titoli esatti dei
 * monitor tracking, revenue, AdSense, article-hub, border-live-data,
 * job-email-affinity, deploy-skew, glossario, hydrated-article, pharmacy,
 * SEO CTR-by-template, Loop L4 Alert to Return (the same exact title the
 * canonical-outcome resolver closes only after its scheduled evidence),
 * plate-auction, social-readiness e fuel-price; i relativi resolver usano
 * l'identità completa (le label instradano l'apertura ma non sono necessarie),
 * `[data-quality] housekeeping: record attivi non ricrawlati da 60 giorni`,
 * chiusa dall'audit solo dopo una misura completa a zero, `[crawler-health] <slug>: …`,
 * risolta da `crawler-health-monitor.yml`; `Cloud Function error: <name>`,
 * risolta da `cloud-function-error-issue-sync.mjs` dopo una lettura completa e
 * pulita; `Crawler Failure: Run <slug>`, risolta dal reconciler dopo aver
 * verificato crawler-health e ledger di generazione; e `[portal-stop] [recovery-key:<digest>] …`,
 * risolta da `report-portal-stop.mjs` dopo un pass marker del runner; e gli
 * esatti titoli del watchdog orchestrator/job-alert, risolti da
 * `orchestrator-heartbeat.mjs` dopo una run osservata. La label
 * `CORPUS_RUNNER_LABEL` identifica anche gli alert Cloud Run chiusi dal runner
 * esterno dopo la sua misura. Il test
 * `tests/pr-body-closing-ref-monitor.test.ts` lega ogni famiglia al relativo
 * closer così `Addresses` non può diventare orfano.
 *
 * Una nuova famiglia usa `Addresses` solo quando il suo closer è attivo e
 * testato. I vecchi titoli portal-stop senza digest restano in un ramo legacy
 * manuale distinto: non sono nel regex monitor-owned e richiedono acceptance
 * e chiusura manuale esplicite. I nuovi stop senza digest usano il prefisso
 * ordinary `[portal-stop-unclassified]`.
 */
export const CRAWLER_HEALTH_MONITOR_CLOSE_TITLE_RE = /^\[crawler-health\] /;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE = new RegExp(
  `^${escapeRegExp(TRACKING_HEALTH_ISSUE_TITLE)}$`,
);
export const REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE = new RegExp(
  `^${escapeRegExp(REVENUE_SIGNAL_ISSUE_TITLE)}$`,
);
const exactIssueTitle = (title) => new RegExp(`^${escapeRegExp(title)}$`);
export const ADSENSE_HOURLY_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Revenue AdSense: calo oltre il 20% sulla settimana precedente');
export const ARTICLE_HUB_LANDING_WATCHDOG_CLOSE_TITLE_RE = exactIssueTitle('Article hub landing degraded: missing grid or stale article set');
export const BORDER_LIVE_DATA_WATCHDOG_CLOSE_TITLE_RE = exactIssueTitle('Border live-data degraded: stale wait-times or broken webcams');
export const BUILD_JOB_EMAIL_AFFINITY_CLOSE_TITLE_RE = exactIssueTitle('job_email_affinity: profilo di affinità dai clic non costruito');
export const DEPLOY_SKEW_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Deploy skew IT+CH: moduli JS incoerenti visti da utenti reali');
export const GLOSSARIO_DEFINITIONS_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('[glossario-definitions] term pages shipping placeholder DefinedTerm.description');
export const HYDRATED_ARTICLE_PARITY_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Hydrated article parity: the hub renders articles the client does not have');
export const PHARMACY_DATA_HEALTH_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('[pharmacy-data-health] dato farmacie degradato (copertura/freschezza/fetch/conflitti)');
export const SEO_CTR_TEMPLATE_MONITOR_CLOSE_TITLE_RE = /^SEO CTR sotto soglia: template \S[^\r\n]*$/u;
export const PLATE_AUCTION_READINESS_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Plate-auction readiness probe crashed: blocked sources unwatched');
export const SOCIAL_INSTAGRAM_SETUP_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('instagram publishing setup requires owner action — Meta identity or credentials');
export const SOCIAL_READINESS_CRASH_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Social readiness monitor crashed: social-publish-readiness-watch failing');
export const UPDATE_FUEL_PRICES_MONITOR_CLOSE_TITLE_RE = exactIssueTitle('Dataset carburanti per cantone rifiutato (update-fuel-prices)');
export const CRAWLER_DATA_QUALITY_STALE_ACTIVE_MONITOR_CLOSE_TITLE_RE = exactIssueTitle(
  '[data-quality] housekeeping: record attivi non ricrawlati da 60 giorni',
);
export const LOOP_L4_ALERT_RETURN_MONITOR_CLOSE_TITLE_RE = exactIssueTitle(LOOP_ISSUE_BINDINGS.L4.loopTitles[0]);
export const CLOUD_FUNCTION_ERROR_MONITOR_CLOSE_TITLE_RE = /^Cloud Function error: /;
export const CRAWLER_FAILURE_MONITOR_CLOSE_TITLE_RE = /^Crawler Failure: Run [^\s]+$/;
export const PORTAL_STOP_MONITOR_CLOSE_TITLE_RE = /^\[portal-stop\] \[recovery-key:[a-f0-9]{64}\] (?![\s\S]*\[recovery-key:)/iu;
export const LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE = /^Live-data test rosso: tests\/(?!\.\.\/)(?![^\r\n]*\/\.\.\/)[^\r\n]+\.test\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
export const MONITOR_OWNED_CLOSE_TITLE_RE = new RegExp(
  `^(?:${TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${ADSENSE_HOURLY_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${ARTICLE_HUB_LANDING_WATCHDOG_CLOSE_TITLE_RE.source.slice(1)}|${BORDER_LIVE_DATA_WATCHDOG_CLOSE_TITLE_RE.source.slice(1)}|${BUILD_JOB_EMAIL_AFFINITY_CLOSE_TITLE_RE.source.slice(1)}|${DEPLOY_SKEW_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${GLOSSARIO_DEFINITIONS_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${HYDRATED_ARTICLE_PARITY_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${PHARMACY_DATA_HEALTH_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${SEO_CTR_TEMPLATE_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${PLATE_AUCTION_READINESS_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${SOCIAL_INSTAGRAM_SETUP_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${SOCIAL_READINESS_CRASH_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${UPDATE_FUEL_PRICES_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${CRAWLER_DATA_QUALITY_STALE_ACTIVE_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${LOOP_L4_ALERT_RETURN_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${CRAWLER_HEALTH_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${CLOUD_FUNCTION_ERROR_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${CRAWLER_FAILURE_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${ASSISTED_APPLICATION_READINESS_ISSUE_TITLE_RE.source.slice(1)}|${PORTAL_STOP_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE.source.slice(1)}|${ORCHESTRATOR_HEARTBEAT_MONITOR_CLOSE_TITLE_RE.source.slice(1)})`,
);

const PORTAL_STOP_LEGACY_MANUAL_TITLE_RE = /^\[portal-stop\] [^\s:]+: /u;

/**
 * La riga di chiusura che il generatore DEVE scrivere per questa issue:
 * `Closes #N` oppure `Addresses #N`.
 *
 * `Addresses` e non `Closes` quando il bersaglio è una follow-up aggregata
 * multi-item: `Addresses` non è una keyword GitHub, quindi non chiude niente al
 * merge — che è esattamente il comportamento voluto. L'aggregata la chiude
 * `reconcile-followups.mjs` quando TUTTI i suoi item risultano fatti, ed è quel
 * veto che `Closes` scavalcherebbe.
 *
 * `Addresses` anche quando la issue appartiene a un monitor che la chiude da sé
 * (`MONITOR_OWNED_CLOSE_TITLE_RE`): il merge non prova che il fix funzioni,
 * lo prova la misura successiva del monitor. Per portal-stop automatico vale
 * solo il titolo keyed che `report-portal-stop.mjs` può cercare e chiudere per
 * digest; un titolo legacy keyless segue invece il ramo manuale. I titoli
 * heartbeat sono esatti e condivisi col monitor, che li risolve dopo aver
 * osservato la run attesa.
 *
 * Fail-open deliberato: senza un numero di issue non si inventa niente e si
 * torna `null`. Un generatore che non sa cosa sta chiudendo non deve scrivere
 * una riga di chiusura a caso.
 *
 * @param {{number?: number|string, title?: string, body?: string, labels?: unknown, pull_request?: unknown}} issue
 * @returns {{line: string, keyword: 'Closes'|'Addresses', number: number, aggregate: boolean, reason: string}|null}
 */
export function closingRefFor(issue) {
  const num = Number(issue?.number);
  if (!Number.isInteger(num) || num <= 0) return null;

  // Un riferimento a una PR non è una issue di tracking: il gate lo salta e
  // anche noi (altrimenti si declasserebbe a `Addresses` una chiusura valida).
  if (issue?.pull_request) {
    return { line: `Closes #${num}`, keyword: 'Closes', number: num, aggregate: false, reason: 'pull-request-ref' };
  }

  const labels = labelNames(issue?.labels);
  const title = String(issue?.title ?? '');
  const body = String(issue?.body ?? '');
  const isCarTransferGrowthMonitorIssue = num === CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY.issueNumber
    && title === CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY.issueTitle
    && body.includes(`\`${CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY.path}\``);
  // The resolver steps query by exact title and do not require a label. Keep
  // the PR classifier aligned with that ownership key so a removed label
  // cannot make GitHub close a monitor-owned issue at merge.
  const isTrackingHealthMonitorIssue = TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE.test(title);
  const isRevenueSignalMonitorIssue = REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE.test(title);
  const isCorpusRunnerOwnedIssue = labels.some((label) => label.toLowerCase() === CORPUS_RUNNER_LABEL);
  const isRecoveredWorkflowFailureMonitorIssue = RECOVERED_WORKFLOW_FAILURE_ISSUE_TITLE_RE.test(title)
    && labels.some((label) => label.toLowerCase() === CI_FAILURE_ISSUE_LABEL);
  const hasExactTrackingMonitorTitle = TRACKING_HEALTH_MONITOR_CLOSE_TITLE_RE.test(title);
  const hasExactRevenueMonitorTitle = REVENUE_SIGNAL_MONITOR_CLOSE_TITLE_RE.test(title);
  const isFollowUp = labels.includes('follow-up');
  const aggregate = isFollowUp && isAggregate(issue?.title ?? '', issue?.body ?? '');

  if (aggregate) {
    return {
      line: `Addresses #${num}`,
      keyword: 'Addresses',
      number: num,
      aggregate: true,
      reason:
        'follow-up aggregata multi-item: `Closes` la chiuderebbe al merge con item ancora dovuti '
        + '(pr-body-contract.yml → violazione, PR rossa). La chiude reconcile-followups.mjs '
        + 'quando tutti gli item sono fatti.',
    };
  }

  if (isCarTransferGrowthMonitorIssue || isCorpusRunnerOwnedIssue || isTrackingHealthMonitorIssue || isRevenueSignalMonitorIssue
    || isRecoveredWorkflowFailureMonitorIssue
    || LIVE_DATA_TEST_FILE_MONITOR_CLOSE_TITLE_RE.test(title)
    || (!hasExactTrackingMonitorTitle && !hasExactRevenueMonitorTitle && MONITOR_OWNED_CLOSE_TITLE_RE.test(title))) {
    return {
      line: `Addresses #${num}`,
      keyword: 'Addresses',
      number: num,
      aggregate: false,
      reason: isCarTransferGrowthMonitorIssue
        ? 'issue #21488: il monitor SEO CTR chiude solo dopo due misure post-merge, comparabili per URL, posizione e copertura query, sopra il target atteso fisso'
        : isCorpusRunnerOwnedIssue
        ? `alert di runner Cloud Run esterno (label ${CORPUS_RUNNER_LABEL}): la PR non prova il recupero R2; il proprietario lo chiude dopo una run sana.`
        : 'issue di un monitor che la chiude da sé dopo una misura pulita '
        + '(tracking/revenue/AdSense/pharmacy, article-hub, deploy-skew, glossario, hydrated-article, plate-auction, social-readiness, fuel-price, job-email-affinity, border-live-data, L4 Alert to Return, crawler-health, Cloud Function Errors Monitor, Crawler Failure, Workflow/Crawler/CI Failure con label `ci-failure`, assisted-application readiness monitor, crawler site-health/ledger reconciler, live-data test per-file oppure portal-stop recovery): '
          + '`Closes` la chiuderebbe al merge, prima che il monitor abbia misurato il codice corretto.',
    };
  }

  if (PORTAL_STOP_LEGACY_MANUAL_TITLE_RE.test(String(issue?.title ?? ''))) {
    return {
      line: `Addresses #${num}`,
      keyword: 'Addresses',
      number: num,
      aggregate: false,
      reason: 'portal-stop legacy senza recovery key: nessun closer automatico; richiede chiusura manuale dopo acceptance del monitor.',
    };
  }

  return {
    line: `Closes #${num}`,
    keyword: 'Closes',
    number: num,
    aggregate: false,
    reason: isFollowUp ? 'follow-up single-item' : 'issue ordinaria',
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const argv = process.argv.slice(2);
  const asJson = argv.includes('--json');

  const run = (raw) => {
    let issue;
    try {
      issue = JSON.parse(raw);
    } catch {
      process.stderr.write('pr-body-generator-contract: stdin non è JSON di una issue.\n');
      process.exitCode = 2;
      return;
    }
    const res = closingRefFor(issue);
    if (!res) {
      process.stderr.write('pr-body-generator-contract: issue senza `number` — nessuna riga di chiusura.\n');
      process.exitCode = 2;
      return;
    }
    process.stdout.write(asJson ? `${JSON.stringify(res)}\n` : `${res.line}\n`);
  };

  if (argv.includes('--closing-ref')) {
    let buf = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (d) => { buf += d; });
    process.stdin.on('end', () => run(buf));
  } else {
    process.stderr.write('uso: … | node scripts/lib/pr-body-generator-contract.mjs --closing-ref [--json]\n');
    process.exitCode = 2;
  }
}
