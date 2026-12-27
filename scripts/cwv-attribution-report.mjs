#!/usr/bin/env node
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
// CWV attribution report — which element moves, and the p75 per job-board template.
//
// The weekly CWV monitor (scripts/cwv-monitor-check.mjs) coins a regression per
// page with device and p75, but nothing in the chain said WHICH element shifts,
// and a template-wide defect (job_detail: thousands of pages, none in
// TARGET_PAGES) stayed invisible. This report reads the field attribution that
// services/webVitalsAttribution.ts emits as `ui_interaction` (page=web_vitals)
// and the `web_vitals` p75 per `page_template`, and posts it on the open CWV
// regression issues.
//
//   node scripts/cwv-attribution-report.mjs --dry-run   # print the markdown, comment nothing
//   node scripts/cwv-attribution-report.mjs --comment   # also comment on the open CWV issues
//
// Exit 1 when the GA4 Data API rejects a request (an unregistered dimension
// must not pass in silence) or no service-account token is available. A window
// entirely after 2026-10-04 also fails when its template samples are non-good
// but the attribution stream is empty; pre-emitter windows remain fail-open.
import { execFileSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from './lib/gh-exec-buffer.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GA4_READONLY_SCOPE,
  fetchRetry,
  ga4DateRange,
  getServiceAccountToken,
} from './lib/ga4-service-account.mjs';
import {
  ATTRIBUTION_PAGE,
  fetchAttribution,
  invalidDimension,
  summarizeAttribution,
  templateP75,
  topClsSelectors,
  topInpSelectors,
  missingInpSelectorCount,
  inpUnknownShare,
  inpPhasesByTemplate,
  inpScriptsByTemplate,
  inpTargetsByTemplate,
  valuedInpTargets,
} from './lib/cwv-attribution.mjs';

export const WINDOW_DAYS = 7;
export const LAG_DAYS = 2;
// Each GA4 request is bounded (30 s) and retried only on 429/5xx: a transient
// Data API hiccup does not fail the run, a 4xx (unregistered dimension) still
// returns at once and fails closed.
export const GA4_REQUEST_TIMEOUT_MS = 30_000;
export const GA4_REQUEST_RETRIES = 2;
const defaultFetch = (url, options) =>
  fetchRetry(url, options, GA4_REQUEST_RETRIES, GA4_REQUEST_TIMEOUT_MS);
export const CWV_REGRESSION_LABEL = 'cwv-regression';
export const WATCHLIST_TITLE_PREFIX = 'CWV field regression on a tracked page';
export const NO_EVENTS_MESSAGE = 'nessun evento di attribuzione nella finestra';
export const ATTRIBUTION_EMITTER_LIVE_FROM = '2026-10-04';
export const ATTRIBUTION_GAP_MESSAGE = 'finestra post-emitter con campioni CWV non good ma senza righe di attribuzione';
export const FAILURE_TITLE = 'CWV attribution report: dimensione GA4 non valida, contratto client/lettore divergente o evento web_vitals assente';
export const ATTRIBUTION_GAP_FAILURE_TITLE = 'CWV attribution report: attribuzione assente dopo il rilascio dell\'emitter';
export const VALUED_ATTRIBUTION_LIVE_FROM = '2026-11-20';
// The capture buffer in services/webVitals.ts (interaction target remembered at
// event time) removes the empty-target cause of `unknown` INP. Before it, ~77%
// of the INP events were unknown. A window that starts after deploy + lag must
// stay under the share below. The date is a floor, not a threshold: nothing is
// relaxed for older windows, they are simply not judged by a gate they predate.
export const INP_UNKNOWN_GATE_FROM = '2026-12-01';
export const INP_UNKNOWN_MAX_SHARE = 0.3;
export const INP_UNKNOWN_MIN_EVENTS = 30;
export const INP_UNKNOWN_FAILURE_TITLE = 'CWV attribution report: bersaglio INP unknown oltre la soglia dopo la cattura lato client';
export const VALUED_ATTRIBUTION_GAP_MESSAGE = 'finestra post-emitter con INP non good ma senza attribuzione target × valore × device';
export const VALUED_ATTRIBUTION_GAP_FAILURE_TITLE = 'CWV attribution report: valore o device assente dall\'attribuzione INP';
export const REPORT_HEADING = '### Attribuzione CWV dal campo';

const fmtCls = (n) => (typeof n === 'number' ? n.toFixed(3) : 'n/a');
const fmtMs = (n) => (typeof n === 'number' ? `${Math.round(n)} ms` : 'n/a');
const fmtMean = (n) => (typeof n === 'number' ? n.toFixed(1) : 'n/a');
const cell = (value) => String(value).replace(/\|/g, '\\|').replace(/`/g, "'");

export function isAttributionEmitterLiveWindow(window) {
  return String(window?.startDate || '') > ATTRIBUTION_EMITTER_LIVE_FROM;
}

export function hasNonGoodTemplateSamples(templates) {
  return templates.some((row) =>
    (row.metric === 'CLS' && row.value > 0.1)
    || (row.metric === 'INP' && row.value > 200));
}

export function hasNonGoodInpTemplateSamples(templates) {
  return templates.some((row) => row.metric === 'INP' && row.value > 200);
}

export function renderReport(report, { runUrl } = {}) {
  const { window, attribution, selectors, valuedSelectors = [], templates, coverage = {} } = report;
  const lines = [
    REPORT_HEADING,
    '',
    `Finestra GA4 ${window.startDate} → ${window.endDate} (${WINDOW_DAYS} giorni, ritardo ${LAG_DAYS}). `
      + `Fonte: evento \`ui_interaction\` con \`page = ${ATTRIBUTION_PAGE}\` su \`/\` e \`/cerca-lavoro*\`, `
      + 'emesso da `services/webVitalsAttribution.ts` per ogni CLS/INP non `good`.',
  ];
  if (runUrl) lines.push('', `Run: ${runUrl}`);

  lines.push('', '#### Elemento che si sposta (section × component × action)', '');
  const summary = summarizeAttribution(attribution);
  if (!summary.length) {
    lines.push(`_${NO_EVENTS_MESSAGE}._`);
    if (isAttributionEmitterLiveWindow(window) && hasNonGoodTemplateSamples(templates)) {
      lines.push('', `**ERRORE: ${ATTRIBUTION_GAP_MESSAGE}.**`);
    }
  } else {
    lines.push('| section | component | action | eventi |', '|---|---|---|---:|');
    for (const row of summary) lines.push(`| ${cell(row.section)} | ${cell(row.component)} | ${cell(row.action)} | ${row.count} |`);
    if (coverage.attributionTruncated) lines.push('', '_Attenzione: GA4 ha troncato le righe (bucket `(other)` o righe oltre il limite)._');
  }

  if (summary.length) {
    lines.push('', '#### Primi selettori CLS', '');
    const top = topClsSelectors(selectors);
    if (!top.length) {
      lines.push('_Nessun selettore CLS nella finestra._');
    } else {
      lines.push('| # | selettore | component | eventi | ac medio | cc medio |', '|---:|---|---|---:|---:|---:|');
      top.forEach((row, i) => lines.push(`| ${i + 1} | \`${cell(row.selector)}\` | ${cell(row.component)} | ${row.count} | ${fmtMean(row.ac)} | ${fmtMean(row.cc)} |`));
      lines.push('', '_`ac` = contenitori Auto Ads presenti, `cc` = quelli collassati da `services/autoAdCollapse.ts`, medie pesate per evento._');
      if (coverage.selectorsTruncated) lines.push('_Attenzione: la lettura paginata dei selettori non ha raggiunto tutta la coda GA4._');
    }
  }

  lines.push('', '#### Primi bersagli INP', '');
  const inpTargets = topInpSelectors(selectors);
  const missingInp = missingInpSelectorCount(selectors);
  if (!inpTargets.length) {
    lines.push('_Nessun bersaglio INP nella finestra._', '', `_Bersagli INP unknown: ${missingInp} eventi._`);
  } else {
    lines.push('| # | bersaglio | component | eventi | ac medio | cc medio |', '|---:|---|---|---:|---:|---:|');
    inpTargets.forEach((row, i) => lines.push(`| ${i + 1} | \`${cell(row.selector)}\` | ${cell(row.component)} | ${row.count} | ${fmtMean(row.ac)} | ${fmtMean(row.cc)} |`));
    lines.push('', `_Bersagli INP unknown: ${missingInp} eventi._`);
    if (coverage.selectorsTruncated) lines.push('_Attenzione: la lettura paginata dei selettori non ha raggiunto tutta la coda GA4._');
  }
  const unknownInp = inpUnknownShare(selectors);
  if (unknownInp.total) {
    lines.push('', `_Quota INP unknown: ${(unknownInp.share * 100).toFixed(1)}% (${unknownInp.unknown}/${unknownInp.total} eventi)._`);
  }
  lines.push('', '#### INP per bersaglio × template × device', '');
  const byTemplate = inpTargetsByTemplate(valuedSelectors);
  if (!byTemplate.length) {
    lines.push('_Nessun evento di attribuzione INP con valore e device nella finestra._');
  } else {
    lines.push('| bersaglio | template | device | INP p75 | n |', '|---|---|---|---:|---:|');
    for (const row of byTemplate) {
      lines.push(`| \`${cell(row.selector)}\` | ${cell(row.template)} | ${cell(row.device)} | ${fmtMs(row.inpP75)} | ${row.count} |`);
    }
    lines.push('', '_Il template e\' derivato da `pagePath` con il classificatore del client._');
  }
  lines.push('', '#### INP per fase', '');
  const phases = inpPhasesByTemplate(valuedSelectors);
  if (!phases.length) {
    lines.push('_Nessun evento INP con la fase nella finestra._');
  } else {
    const PHASE_LABELS = { in: 'attesa prima del codice', pr: 'codice', pd: 'disegno' };
    const LOAD_LABELS = { l: 'in caricamento', i: 'HTML letto', d: 'script pronti', c: 'caricata' };
    lines.push('| template | device | fase più lunga | pagina | INP p75 | n |', '|---|---|---|---|---:|---:|');
    for (const row of phases) {
      lines.push(`| ${cell(row.template)} | ${cell(row.device)} | ${PHASE_LABELS[row.phase]} | ${LOAD_LABELS[row.loadState] ?? 'n/d'} | ${fmtMs(row.inpP75)} | ${row.count} |`);
    }
  }
  lines.push('', '#### INP per script responsabile', '');
  const scripts = inpScriptsByTemplate(valuedSelectors);
  if (!scripts.length) {
    lines.push('_Nessun evento INP con lo script nella finestra._');
  } else {
    lines.push('| script | template | device | INP p75 | n | con bersaglio sconosciuto |', '|---|---|---|---:|---:|---:|');
    for (const row of scripts) {
      lines.push(`| ${cell(row.script)} | ${cell(row.template)} | ${cell(row.device)} | ${fmtMs(row.inpP75)} | ${row.count} | ${row.unknownCount} |`);
    }
    lines.push('', '_`vendor-react` = gestori ed elaborazione React del sito, `inline` = script nella pagina, `none` = nessuno script visibile nel frame lungo._');
  }
  lines.push('', '#### p75 INP per bersaglio e device', '');
  const valuedTargets = valuedInpTargets(valuedSelectors);
  if (!valuedTargets.length) {
    lines.push('_Nessun evento di attribuzione INP con valore e device nella finestra._');
  } else {
    lines.push('| path | device | bersaglio | component | action | INP p75 | n |', '|---|---|---|---|---|---:|---:|');
    for (const row of valuedTargets) {
      lines.push(`| ${cell(row.path)} | ${cell(row.device)} | \`${cell(row.selector)}\` | ${cell(row.component)} | ${cell(row.action)} | ${fmtMs(row.inpP75)} | ${row.count} |`);
    }
    lines.push('', '_Prima la popolazione desktop di `/cerca-lavoro-ticino/`, poi p75 decrescente; `n` resta descrittivo e non attribuisce la latenza._');
    if (coverage.valuedSelectorsTruncated) lines.push('', '_ERRORE: la lettura paginata target × valore × device non ha raggiunto tutta la coda GA4._');
  }
  if (coverage.valuedInpIncompleteRows > 0) {
    lines.push('', `_ERRORE: ${coverage.valuedInpIncompleteRows} righe INP senza valore finito o con device vuoto/unknown._`);
  }

  lines.push('', '#### p75 per template su `/cerca-lavoro*`', '');
  const perTemplate = templateP75(templates);
  if (!perTemplate.length) {
    lines.push('_Nessun evento `web_vitals` con `page_template` nella finestra._');
  } else {
    lines.push('| template | device | CLS p75 | n CLS | INP p75 | n INP |', '|---|---|---:|---:|---:|---:|');
    for (const row of perTemplate) {
      lines.push(`| ${cell(row.template)} | ${cell(row.device)} | ${fmtCls(row.clsP75)} | ${row.clsN} | ${fmtMs(row.inpP75)} | ${row.inpN} |`);
    }
    if (coverage.templatesTruncated) lines.push('', '_Attenzione: GA4 ha troncato le righe, il p75 puo\' essere distorto._');
  }
  return `${lines.join('\n')}\n`;
}

function defaultGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'inherit'] });
}

/** Open CWV issues: every `cwv-regression` one plus the #5001 watchlist tracker. Never closed ones. */
export function findTargetIssues(gh = defaultGh) {
  const labelled = JSON.parse(gh(['issue', 'list', '--state', 'open', '--label', CWV_REGRESSION_LABEL, '--limit', '100', '--json', 'number,title,state']) || '[]');
  const watchlist = JSON.parse(gh(['issue', 'list', '--state', 'open', '--search', `in:title "${WATCHLIST_TITLE_PREFIX}"`, '--limit', '20', '--json', 'number,title,state']) || '[]')
    .filter((issue) => String(issue.title || '').startsWith(WATCHLIST_TITLE_PREFIX));
  const byNumber = new Map();
  for (const issue of [...labelled, ...watchlist]) {
    // `--state open` already filters; the state check keeps a search hiccup
    // from ever commenting on a closed issue.
    if (issue.state && String(issue.state).toUpperCase() !== 'OPEN') continue;
    if (Number.isSafeInteger(issue.number)) byNumber.set(issue.number, issue);
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

export function commentOnIssues(issues, markdown, gh = defaultGh) {
  const dir = mkdtempSync(join(tmpdir(), 'cwv-attribution-'));
  try {
    const bodyFile = join(dir, 'comment.md');
    writeFileSync(bodyFile, markdown);
    for (const issue of issues) gh(['issue', 'comment', String(issue.number), '--body-file', bodyFile]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runUrlFromEnv(env) {
  return env.GITHUB_RUN_ID && env.GITHUB_REPOSITORY
    ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : null;
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  now = new Date(),
  fetchImpl = defaultFetch,
  getToken = () => getServiceAccountToken([GA4_READONLY_SCOPE]),
  gh = defaultGh,
  log = console.log,
  logError = console.error,
} = {}) {
  const comment = argv.includes('--comment');
  const dryRun = argv.includes('--dry-run') || !comment;

  const token = await getToken();
  if (!token) {
    logError(`::error title=${FAILURE_TITLE}::nessun token del service account GA4 (GOOGLE_APPLICATION_CREDENTIALS o FIREBASE_SERVICE_ACCOUNT_JSON)`);
    return 1;
  }

  const { startDate, endDate } = ga4DateRange(WINDOW_DAYS, LAG_DAYS, now);
  let report;
  try {
    report = await fetchAttribution({ token, startDate, endDate, fetchImpl });
  } catch (error) {
    const dimension = invalidDimension(error?.message);
    const detail = dimension
      ? `la Data API non riconosce la dimensione ${dimension}: il parametro non e' registrato o il contratto client/lettore e' cambiato`
      : `richiesta GA4 fallita: ${String(error?.message || error).slice(0, 400)}`;
    logError(`::error title=${FAILURE_TITLE}::${detail}`);
    return 1;
  }

  const markdown = renderReport(report, { runUrl: runUrlFromEnv(env) });
  log(markdown);

  if (!report.attribution.length
    && isAttributionEmitterLiveWindow(report.window)
    && hasNonGoodTemplateSamples(report.templates)) {
    logError(`::error title=${ATTRIBUTION_GAP_FAILURE_TITLE}::${ATTRIBUTION_GAP_MESSAGE}`);
    return 1;
  }
  if (report.coverage?.valuedSelectorsTruncated) {
    logError(`::error title=${FAILURE_TITLE}::la lettura paginata target × valore × device non ha raggiunto tutta la coda GA4`);
    return 1;
  }
  if (report.coverage?.valuedInpIncompleteRows > 0) {
    logError(`::error title=${VALUED_ATTRIBUTION_GAP_FAILURE_TITLE}::${report.coverage.valuedInpIncompleteRows} righe INP senza valore finito o con device vuoto/unknown`);
    return 1;
  }
  if (!(report.valuedSelectors || []).some((row) => row.section === 'inp')
    && String(report.window?.startDate || '') > VALUED_ATTRIBUTION_LIVE_FROM
    && hasNonGoodInpTemplateSamples(report.templates)) {
    logError(`::error title=${VALUED_ATTRIBUTION_GAP_FAILURE_TITLE}::${VALUED_ATTRIBUTION_GAP_MESSAGE}`);
    return 1;
  }
  const unknownInp = inpUnknownShare(report.selectors || []);
  if (String(report.window?.startDate || '') > INP_UNKNOWN_GATE_FROM
    && unknownInp.total >= INP_UNKNOWN_MIN_EVENTS
    && unknownInp.share > INP_UNKNOWN_MAX_SHARE) {
    logError(`::error title=${INP_UNKNOWN_FAILURE_TITLE}::${(unknownInp.share * 100).toFixed(1)}% degli INP (${unknownInp.unknown}/${unknownInp.total}) senza bersaglio, soglia ${INP_UNKNOWN_MAX_SHARE * 100}%`);
    return 1;
  }
  if (!report.attribution.length) {
    log(NO_EVENTS_MESSAGE);
    return 0;
  }
  if (dryRun) return 0;

  const issues = findTargetIssues(gh);
  if (!issues.length) {
    log('Nessuna issue CWV aperta da commentare.');
    return 0;
  }
  commentOnIssues(issues, markdown, gh);
  log(`Commentate: ${issues.map((issue) => `#${issue.number}`).join(', ')}`);
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(`::error title=${FAILURE_TITLE}::${error?.stack || error}`);
    process.exitCode = 1;
  });
}
