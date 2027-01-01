#!/usr/bin/env node
/**
 * crawler-wave-report.mjs — segnalazione via issue GitHub dei guasti di GRUPPO
 * dell'ondata crawler su Cloud Run (`crawler-wave`).
 *
 * Perche' esiste. Con i workflow Actions un gruppo rosso produceva la issue
 * `Workflow Failure: Crawler Group NN (sparse cross-repo execution)`: la apriva
 * lo step «Report shared setup failure» (setup) o `scan-failed-runs.mjs` (run
 * rossa per guasto condiviso). Sul Cloud Run Job nessuno dei due esiste piu':
 * restavano i soli reporter per membro (`Crawler Failure: Run <slug>`, nel corpo
 * del worker, gia' portati) e un gruppo che NON consegna spariva nei log.
 *
 * Decisione del proprietario (15-12-2026): ogni sistema di issue reporting che
 * c'era resta, e le issue vanno su `valerielinc-ops/frontaliere-si-o-no`.
 *
 * Titolo, label, priorita' e soglia sono quelli di `scan-failed-runs.mjs` del
 * vecchio corpus, cosi' la storia delle issue continua:
 *   - titolo `Workflow Failure: Crawler Group NN (sparse cross-repo execution)`;
 *   - label `Bug`, priorita' 2 (`priority:high`);
 *   - gate di ricorrenza 3 in 48 h (`consecutiveGate`), come
 *     `RECURRENCE_GATED_WORKFLOW_RE`: la prima e la seconda occorrenza finiscono
 *     nel ledger `Crawler transient failures (rolling ledger)`, la terza apre la
 *     issue. Fanno eccezione le classi che sono un difetto di codice e non un
 *     blip di rete (lacuna dello sparse, esito di ledger invalido): subito.
 *
 * Cosa NON fa. I membri falliti in minoranza restano alle issue per membro (dedup
 * a monte: stessi titoli, nessun doppione). Qui entra solo cio' che le issue per
 * membro non dicono: gruppo non consegnato (lacune, guardie, commit, finalizzatore,
 * ledger) e aggregato con stati mancanti, esiti sistemici o meta' dei membri
 * falliti (`crawlerReportGrain` di scan-failed-runs: grana `group`).
 *
 * Rilancio mirato (`CRAWLER_RUNNER_ONLY_MEMBERS`: uno o pochi membri scelti a mano o respinti da Milano). La
 * proporzione dei falliti non dice niente sul gruppo: 1 su 1 e' il solo crawler guasto, gia' segnalato dalla sua issue.
 * Percio' `majority-failed` conta solo insieme a stati mancanti o sistemici, e `receipt_missing` solo se manca la
 * ricevuta di un membro che non risulta fallito. Le ondate complete non cambiano.
 *
 * Modo. Solo `commit`: in `shadow` il runner non ha token (crawler-entry.sh scarta
 * ogni variabile GH_, GITHUB_ e PAT) e per costruzione non scrive nulla; qui il blocco e'
 * esplicito e coperto da test. `--dry-run` stampa repo, titolo, label e corpo e
 * non chiama nessuna API.
 *
 * Fail-open: un errore di GitHub non cambia il codice di uscita del task, viene
 * solo loggato.
 *
 * Uso (dal launcher, in automatico):
 *   node scripts/ci/crawler-wave-report.mjs --group 03 --state-dir <dir> \
 *     --phase commit --exit 42 [--mode commit] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGithubIssue, vmWaveLocation } from '../lib/github-issue-creator.mjs';
import { memberCrawlStateDir, readMemberCrawlOutcomes } from '../crawler-group-generation-finalizer.mjs';

export const SITE_ISSUE_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
export const GROUP_FAILURE_PREFIX = 'Workflow Failure: ';
export const GROUP_GATE_THRESHOLD = 3;
/** Un'ondata al giorno: tre occorrenze stanno in 96 h, non nelle 48 h di default del creatore. */
export const GROUP_GATE_WINDOW_HOURS = 96;
export const GROUP_PRIORITY = 2;
export const GROUP_LABELS = Object.freeze(['Bug']);
/** Il finalizzatore accetta questo motivo da solo: una minoranza di membri e' fallita, tutti gli altri hanno consegnato. */
export const ACCEPTED_LEDGER_REASONS = Object.freeze(['wait_failed']);
/** Uscite del commit di gruppo che sono contesa/lease occupata: rumore transiente, soggetto al gate. */
const TRANSIENT_COMMIT_EXITS = new Set([42, 44, 46]);
const MAX_LIST_LINES = 30;

export function normalizeGroup(group) {
  const text = String(group ?? '').trim();
  const digits = /^(\d{1,2})$/u.exec(text);
  const value = digits ? digits[1].padStart(2, '0') : text;
  if (!/^(0[1-9]|1[0-9]|2[0-5])$/u.test(value)) throw new Error(`gruppo crawler non valido: ${JSON.stringify(group)}`);
  return value;
}

/** Il `name:` che il workflow del gruppo aveva nel corpus: la chiave della storia delle issue. */
export function groupWorkflowName(group) {
  return `Crawler Group ${normalizeGroup(group)} (sparse cross-repo execution)`;
}

export function groupIssueTitle(group) {
  return `${GROUP_FAILURE_PREFIX}${groupWorkflowName(group)}`;
}

/** Link alla pagina dell'esecuzione nella console (la vecchia riga `Run:` puntava a github.com/actions). */
export function executionUrl({ execution, project = 'frontaliere-ticino', region = 'europe-west6', job = 'crawler-wave' } = {}) {
  if (!execution) return `https://console.cloud.google.com/run/jobs/details/${region}/${job}/executions?project=${project}`;
  return `https://console.cloud.google.com/run/jobs/executions/details/${region}/${encodeURIComponent(execution)}/tasks?project=${project}`;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Manifest terminale del finalizzatore: `{valid, reasons[]}`. Null se manca o e' illeggibile. */
export function readTerminalManifest(stateDir, group) {
  if (!stateDir) return null;
  const manifest = readJson(path.join(stateDir, 'crawler-generation', `crawler-group-${normalizeGroup(group)}-terminal.json`));
  return manifest && typeof manifest === 'object' ? manifest : null;
}

/** Path mancanti dal checkout (`runner-gaps.mjs --out gaps-NN.json`). */
export function readGaps(stateDir, group) {
  if (!stateDir) return [];
  const doc = readJson(path.join(stateDir, `gaps-${normalizeGroup(group)}.json`));
  const raw = Array.isArray(doc) ? doc : (doc?.gaps ?? doc?.missing ?? []);
  return (Array.isArray(raw) ? raw : [])
    .map((entry) => (typeof entry === 'string' ? entry : `${entry?.kind ?? ''} ${entry?.path ?? ''}`.trim()))
    .filter(Boolean);
}

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** `crawler-entry.sh` esegue i soli membri di `CRAWLER_RUNNER_ONLY_MEMBERS`. */
export function isTargetedRun(env = {}) {
  return String(env.CRAWLER_RUNNER_ONLY_MEMBERS ?? '').trim() !== '';
}

/**
 * Vero se ogni membro senza ricevuta ha un crawl fallito dimostrato (`<id>.crawl-exit` o watchdog, lo stesso segnale
 * del finalizzatore). Un membro riuscito, interrotto o senza esito lascia `receipt_missing` tra i guasti.
 */
export function missingReceiptsAreFailedCrawls(stateDir, group, terminal) {
  if (!stateDir || !Array.isArray(terminal?.expectedCrawlerIds) || !Array.isArray(terminal?.receiptEvidence)) return false;
  const delivered = new Set(terminal.receiptEvidence.map((receipt) => receipt?.crawlerId));
  const receiptless = terminal.expectedCrawlerIds.filter((crawlerId) => !delivered.has(crawlerId));
  const outcomes = readMemberCrawlOutcomes(memberCrawlStateDir(stateDir, normalizeGroup(group)), receiptless);
  return receiptless.length > 0 && receiptless.every((crawlerId) => outcomes[crawlerId] === 'crawl_failed');
}

/**
 * I guasti di gruppo che il risultato del launcher dimostra. Pura.
 *
 * @param {{ok?:boolean, phase?:string, exitCode?:number, aggregate?:object, mode?:string}} result
 * @param {{terminal?:object|null, gaps?:string[], targeted?:boolean, receiptsExplained?:boolean}} extra
 *   `targeted`: rilancio mirato; `receiptsExplained`: esito di `missingReceiptsAreFailedCrawls`, conta solo se `targeted`.
 * @returns {Array<{code:string, summary:string, immediate:boolean}>} `immediate`: salta il gate di ricorrenza.
 */
export function classifyGroupFaults(result, { terminal = null, gaps = [], targeted = false, receiptsExplained = false } = {}) {
  const faults = [];
  const exit = num(result?.exitCode);
  if (result && result.ok === false) {
    switch (result.phase) {
      case 'shared-launcher':
        faults.push({ code: 'shared-setup', immediate: false, summary: `installazione del launcher condiviso fallita (exit ${exit}): nessun membro e' partito` });
        break;
      case 'gap-check':
        faults.push({
          code: 'runner-gap',
          immediate: true,
          summary: `lacuna dello sparse (exit ${exit}): il crawler ha lavorato con dati diversi da quelli di produzione, nessun commit, nessun finalizzatore, nessun ledger${gaps.length ? `; ${gaps.length} path mancanti` : ''}`,
        });
        break;
      case 'before-commit':
        faults.push({ code: 'before-commit', immediate: false, summary: `filtro pre-commit (crawler-wave-diff) fallito (exit ${exit}): consegna non tentata` });
        break;
      case 'commit':
        if (TRANSIENT_COMMIT_EXITS.has(exit)) {
          faults.push({ code: 'commit-contention', immediate: false, summary: `commit di gruppo non consegnato per contesa sul ref o lease globale occupato (exit ${exit}) dopo i tentativi` });
        } else if (exit === 143) {
          faults.push({ code: 'commit-sigterm', immediate: false, summary: 'commit di gruppo interrotto da SIGTERM (exit 143): timeout del task o arresto del container' });
        } else {
          faults.push({ code: 'commit-failed', immediate: false, summary: `commit di gruppo fallito (exit ${exit}): i dati dei membri NON sono stati consegnati` });
        }
        break;
      case 'finalizer':
        faults.push({ code: 'finalizer-failed', immediate: true, summary: `finalizzatore della generazione fallito (exit ${exit}): ledger non scritto, nessun falso successo` });
        break;
      case 'ledger':
        faults.push({ code: 'ledger-failed', immediate: false, summary: `persistenza del ledger fallita (exit ${exit})` });
        break;
      default:
        faults.push({ code: 'group-failed', immediate: false, summary: `gruppo fallito in fase ${result.phase ?? '?'} (exit ${exit})` });
    }
  }

  if (terminal && terminal.valid === false) {
    const reasons = Array.isArray(terminal.reasons) ? terminal.reasons.map(String) : [];
    const blocking = reasons.filter((reason) => !ACCEPTED_LEDGER_REASONS.includes(reason)
      && !(reason === 'receipt_missing' && targeted && receiptsExplained));
    if (blocking.length > 0) {
      faults.push({
        code: 'ledger-invalid',
        immediate: true,
        summary: `ledger di generazione \`valid:false\` con motivi non accettati: ${blocking.join(', ')}`,
      });
    }
  }

  const agg = result?.aggregate;
  if (agg && typeof agg === 'object') {
    const success = num(agg.success_count);
    const failed = num(agg.failure_count);
    const missing = num(agg.missing_count);
    const systemic = num(agg.systemic_count);
    const members = success + failed + missing + systemic;
    if (missing > 0) faults.push({ code: 'missing-status', immediate: false, summary: `${missing} membro/i senza stato terminale (worker morto prima di scriverlo)` });
    if (systemic > 0) faults.push({ code: 'systemic-143', immediate: false, summary: `${systemic} membro/i interrotti da SIGTERM/arresto del runner (exit 143): causa condivisa` });
    const onlyMemberFaults = targeted && missing === 0 && systemic === 0;
    if (members > 0 && failed > 0 && failed * 2 >= members && !onlyMemberFaults) {
      faults.push({ code: 'majority-failed', immediate: false, summary: `${failed} membri su ${members} falliti: la causa e' comune, non dei singoli crawler` });
    }
  }
  return faults;
}

function limited(lines) {
  if (lines.length <= MAX_LIST_LINES) return lines;
  return [...lines.slice(0, MAX_LIST_LINES), `... altri ${lines.length - MAX_LIST_LINES}`];
}

/** Titolo, corpo e opzioni di `createGithubIssue`. Pura. */
export function buildGroupReport({ group, result, faults, terminal = null, gaps = [], env = {} }) {
  const nn = normalizeGroup(group);
  const execution = env.CLOUD_RUN_EXECUTION || '';
  const vm = vmWaveLocation(env);
  const url = vm
    ? `${vm.url} (VM spot \`${vm.instance}\`; log in ${vm.logs})`
    : executionUrl({ execution, project: env.GOOGLE_CLOUD_PROJECT || 'frontaliere-ticino' });
  const where = vm ? `sulla VM spot \`${vm.instance}\`` : 'sul Cloud Run Job `crawler-wave`';
  const agg = result?.aggregate || null;
  const lines = [
    `Il gruppo **${groupWorkflowName(nn)}** non ha consegnato o ha un guasto condiviso ${where}.`,
    '',
    `- Esecuzione: ${execution || '?'} (task ${env.CLOUD_RUN_TASK_INDEX ?? '?'}) — ${url}`,
    `- Modo: \`${result?.mode ?? env.WAVE_MODE ?? '?'}\``,
    `- SHA del sito dell'ondata: \`${env.WAVE_SITE_COMMIT || '?'}\``,
    `- Fase: \`${result?.phase ?? 'aggregato'}\`, exit \`${result?.exitCode ?? '?'}\``,
    ...(agg
      ? [`- Aggregato: ${num(agg.success_count)} riusciti, ${num(agg.failure_count)} falliti, ${num(agg.missing_count)} mancanti, ${num(agg.systemic_count)} sistemici`]
      : []),
    '',
    '**Guasti individuati**',
    '',
    ...faults.map((fault) => `- \`${fault.code}\`: ${fault.summary}`),
  ];
  if (gaps.length > 0) {
    lines.push('', '**Lacune dello sparse** (aggiungere a `SHARED_DATA_PATHS` / `FIXED_CODE_ROOTS`, non ignorare)', '', '```', ...limited(gaps), '```');
  }
  if (terminal && Array.isArray(terminal.reasons) && terminal.reasons.length > 0) {
    lines.push('', `**Ledger**: \`valid: ${terminal.valid}\`, motivi: ${terminal.reasons.map((r) => `\`${r}\``).join(', ')}`);
  }
  lines.push(
    '',
    'I membri falliti in minoranza hanno la propria issue `Crawler Failure: Run <slug>`; questa riguarda il gruppo.',
    'Issue aperta da `scripts/ci/crawler-wave-report.mjs` (sostituisce il reporter di gruppo dei workflow Actions).',
  );
  const immediate = faults.some((fault) => fault.immediate);
  return {
    title: groupIssueTitle(nn),
    description: lines.join('\n'),
    priority: GROUP_PRIORITY,
    labels: [...GROUP_LABELS],
    workflow: groupWorkflowName(nn),
    // -1 = nessun gate (vedi consecutiveGate in github-issue-creator.mjs): una lacuna o un ledger invalido sono difetti di codice.
    consecutiveGate: immediate ? -1 : GROUP_GATE_THRESHOLD,
    gateWindowHours: GROUP_GATE_WINDOW_HOURS,
  };
}

/**
 * Segnala il guasto di gruppo, se c'e'. Mai un'eccezione verso il chiamante.
 *
 * @returns {Promise<{reported:boolean, reason:string, report?:object, issue?:object|null}>}
 */
export async function reportGroupOutcome({
  group,
  result,
  stateDir = '',
  mode = 'commit',
  env = process.env,
  dryRun = false,
  create = createGithubIssue,
  log = (line) => console.log(line),
} = {}) {
  try {
    if (mode !== 'commit') return { reported: false, reason: 'shadow-mode' };
    if (env.ENABLE_FAILURE_REPORT === 'false') return { reported: false, reason: 'disabled' };
    const nn = normalizeGroup(group);
    const terminal = readTerminalManifest(stateDir, nn);
    const gaps = result?.phase === 'gap-check' ? readGaps(stateDir, nn) : [];
    const targeted = isTargetedRun(env);
    const faults = classifyGroupFaults(result, {
      terminal, gaps, targeted, receiptsExplained: targeted && missingReceiptsAreFailedCrawls(stateDir, nn, terminal),
    });
    if (faults.length === 0) return { reported: false, reason: 'no-group-fault' };
    const report = buildGroupReport({ group: nn, result, faults, terminal, gaps, env });
    if (dryRun) {
      log(`[crawler-wave-report] (dry-run) repo=${env.GH_REPO || SITE_ISSUE_REPOSITORY}`);
      log(`[crawler-wave-report] (dry-run) titolo: ${report.title}`);
      log(`[crawler-wave-report] (dry-run) label: priority:${report.priority} ${report.labels.join(',')} gate=${report.consecutiveGate}`);
      log(`[crawler-wave-report] (dry-run) corpo:\n${report.description}`);
      return { reported: false, reason: 'dry-run', report };
    }
    if (!env.GH_TOKEN && !env.GITHUB_TOKEN) {
      log('[crawler-wave-report] nessun token GitHub nell\'ambiente: issue NON aperta');
      return { reported: false, reason: 'no-token', report };
    }
    const repo = env.GH_REPO || SITE_ISSUE_REPOSITORY;
    if (repo !== SITE_ISSUE_REPOSITORY) {
      log(`[crawler-wave-report] GH_REPO=${repo} diverso da ${SITE_ISSUE_REPOSITORY}: issue NON aperta`);
      return { reported: false, reason: 'wrong-repo', report };
    }
    const issue = await create(report);
    return { reported: Boolean(issue) && issue.persisted !== false, reason: issue ? 'created-or-commented' : 'creator-returned-null', report, issue };
  } catch (error) {
    log(`[crawler-wave-report] segnalazione fallita (fail-open): ${error?.message ?? error}`);
    return { reported: false, reason: 'error' };
  }
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (key === 'dry-run') flags[key] = true;
    else { flags[key] = argv[i + 1]; i += 1; }
  }
  return flags;
}

async function main(argv) {
  const flags = parseFlags(argv);
  const result = {
    ok: flags.phase ? false : true,
    phase: flags.phase,
    exitCode: flags.exit === undefined ? undefined : Number(flags.exit),
    mode: flags.mode ?? 'commit',
  };
  const outcome = await reportGroupOutcome({
    group: flags.group,
    result,
    stateDir: flags['state-dir'] ?? '',
    mode: flags.mode ?? 'commit',
    dryRun: Boolean(flags['dry-run']),
  });
  console.log(`[crawler-wave-report] esito: ${outcome.reason}`);
  return 0;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(`[crawler-wave-report] ${error?.message ?? error}`);
    process.exitCode = 0; // fail-open
  });
}
