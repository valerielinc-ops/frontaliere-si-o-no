#!/usr/bin/env node
/**
 * Opens (or updates) a fix issue for a portal stop, or closes only the exact
 * portal-stop issue identified by the runner's recovery key. Run by
 * assisted-application-agent.yml with GH_TOKEN. The marker files contain no
 * candidate data and live only in the Actions runner's temporary folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { ASSISTED_APPLICATION_ORDER_ID_RE } from '../../functions/src/assistedApplicationConstants.js';
import { submissionRefFor } from '../../functions/src/assistedApplicationSubmissionGuard.js';
import {
  createGithubIssue,
  findClosedGithubIssuesByTitlePrefix,
  findOpenGithubIssuesByTitlePrefix,
  resolveGithubIssueByNumber,
} from '../lib/github-issue-creator.mjs';
import {
  consumePortalStopRecovery,
  isPortalStopHost,
  portalStopRecoveryKeyFromTitle,
  redactStopReport,
  stopIssue,
} from './lib/portal/stop-report.mjs';

const WORKFLOW = 'Assisted application agent';
const MODES = new Set(['submit', 'dry_run']);
const PORTAL_STOP_KEY_RE = /^[a-f0-9]{64}$/i;

/** @typedef {{ number: number, title: string, url?: string }} PortalStopIssueRecord */
/** @typedef {{ persisted?: boolean | null, skipped?: string, number?: number }} PortalStopResolution */
/** @typedef {{ db?: unknown, submissionRef?: unknown, recovery?: unknown }} PortalStopPendingRecord */
/**
 * @typedef {object} PortalStopRecoveryDependencies
 * @property {string} [orderId]
 * @property {string} [runUrl]
 * @property {(titlePrefix: string) => PortalStopIssueRecord[] | undefined | Promise<PortalStopIssueRecord[] | undefined>} [findOpenIssues]
 * @property {(titlePrefix: string) => PortalStopIssueRecord[] | undefined | Promise<PortalStopIssueRecord[] | undefined>} [findClosedIssues]
 * @property {(issueNumber: number, context: { expectedTitle: string, workflow?: string, runUrl?: string, preface?: string }) => PortalStopResolution | null | undefined | Promise<PortalStopResolution | null | undefined>} [resolveIssueByNumber]
 * @property {(orderId: string) => PortalStopPendingRecord | Promise<PortalStopPendingRecord>} [readPendingRecovery]
 * @property {(input: { db: unknown, submissionRef: unknown, key: string, round: number }) => boolean | Promise<boolean>} [consumeRecovery]
 */

/** @typedef {{ title: string, description: string, dedupKey: string, priority: number, labels: string[], workflow: string }} PortalStopIssueInput */

function readJsonFile(file) {
  if (!file || !existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Read and validate the runner's candidate-free success marker. */
export function readPortalPass(file) {
  const raw = readJsonFile(file);
  if (!raw || typeof raw !== 'object') return null;
  const keys = Object.keys(raw).sort();
  const requiredKeys = ['channel', 'host', 'mode', 'stage', 'step'];
  const allowedKeys = [...requiredKeys, 'portalStopKey', 'round'];
  if (keys.length < requiredKeys.length || keys.length > allowedKeys.length
      || requiredKeys.some((key) => !keys.includes(key))
      || keys.some((key) => !allowedKeys.includes(key))) return null;
  const host = String(raw.host || '').trim().toLowerCase();
  const channel = String(raw.channel || '').trim();
  const mode = String(raw.mode || '').trim();
  const stage = String(raw.stage || '').trim();
  const step = Number(raw.step);
  const round = raw.round === undefined ? null : raw.round;
  if (!isPortalStopHost(host) || !channel || /[\r\n]/u.test(channel) || channel.length > 80) return null;
  if (!MODES.has(mode)) return null;
  if ((mode === 'submit' && stage !== 'submitted') || (mode === 'dry_run' && stage !== 'final_review')) return null;
  if (!Number.isSafeInteger(step) || step < 1) return null;
  const portalStopKey = raw.portalStopKey === undefined ? '' : String(raw.portalStopKey).trim().toLowerCase();
  if (raw.portalStopKey !== undefined && !PORTAL_STOP_KEY_RE.test(portalStopKey)) return null;
  if (raw.round !== undefined && (!Number.isSafeInteger(round) || round < 1)) return null;
  if (portalStopKey && (!round || mode !== 'submit' || stage !== 'submitted')) return null;
  return { host, channel, mode, step, stage, ...(round ? { round } : {}), ...(portalStopKey ? { portalStopKey } : {}) };
}

async function readPendingPortalStopRecovery(orderId) {
  const db = await getFirestoreDb();
  const submissionRef = submissionRefFor(db, orderId);
  const snapshot = await submissionRef.get();
  return { db, submissionRef, recovery: snapshot.data()?.portalStopRecovery };
}

/** The public, candidate-free comment attached before each resolved issue. */
export function portalPassComment(pass, runUrl = '') {
  return [
    '✅ Il runner ha superato il portale.',
    `- **Run:** ${runUrl || 'non disponibile'}`,
    `- **Host:** \`${pass.host}\``,
    `- **Canale:** \`${pass.channel}\``,
    `- **Modalità:** \`${pass.mode}\``,
    `- **Passo raggiunto:** \`${pass.step}\` (${pass.stage})`,
  ].join('\n');
}

/**
 * Close one issue only after its key matches the order's pending recovery
 * record. The issue creator re-reads the selected number immediately before
 * commenting and closing it.
 * @param {object} pass
 * @param {PortalStopRecoveryDependencies} [dependencies]
 */
export async function closeRecoveredPortalStops(
  pass,
  {
    orderId = '',
    runUrl = '',
    findOpenIssues = findOpenGithubIssuesByTitlePrefix,
    findClosedIssues = findClosedGithubIssuesByTitlePrefix,
    resolveIssueByNumber = resolveGithubIssueByNumber,
    readPendingRecovery = readPendingPortalStopRecovery,
    consumeRecovery = consumePortalStopRecovery,
  } = {},
) {
  const portalStopKey = String(pass?.portalStopKey || '').trim().toLowerCase();
  if (!PORTAL_STOP_KEY_RE.test(portalStopKey)) {
    return { closed: 0, lookupFailed: false, skipped: 'missing-recovery-key' };
  }
  const normalizedOrderId = String(orderId || '').trim();
  const round = Number(pass?.round);
  if (!ASSISTED_APPLICATION_ORDER_ID_RE.test(normalizedOrderId) || !Number.isSafeInteger(round) || round < 1) {
    return { closed: 0, lookupFailed: false, skipped: 'missing-order-context' };
  }
  let persisted;
  try {
    persisted = await readPendingRecovery(normalizedOrderId);
  } catch {
    console.error('[report-portal-stop] recovery record was unavailable; leaving issues open');
    return { closed: 0, lookupFailed: true };
  }
  const recovery = persisted?.recovery;
  if (!recovery || typeof recovery !== 'object' || Array.isArray(recovery)
    || Object.keys(recovery).sort().join(',') !== 'key,round'
    || recovery.key !== portalStopKey || recovery.round !== round) {
    return { closed: 0, lookupFailed: false, skipped: 'recovery-record-mismatch' };
  }
  const titlePrefix = `[portal-stop] [recovery-key:${portalStopKey}] `;
  let openIssues;
  let closedIssues;
  try {
    [openIssues, closedIssues] = await Promise.all([findOpenIssues(titlePrefix), findClosedIssues(titlePrefix)]);
  } catch {
    console.error('[report-portal-stop] issue lookup failed; leaving issues open');
    return { closed: 0, lookupFailed: true };
  }
  if (!Array.isArray(openIssues) || !Array.isArray(closedIssues)) {
    console.error('[report-portal-stop] issue lookup was unreliable; leaving issues open');
    return { closed: 0, lookupFailed: true };
  }
  const preface = portalPassComment(pass, runUrl);
  const matchingOpenIssues = [];
  const matchingClosedIssues = [];
  for (const [state, issues] of [['open', openIssues], ['closed', closedIssues]]) {
    for (const issue of issues) {
      const number = Number(issue?.number);
      const issueTitle = String(issue?.title || '');
      if (!issue || !Number.isSafeInteger(number) || number <= 0 || !issueTitle.startsWith(titlePrefix)
          || portalStopRecoveryKeyFromTitle(issueTitle) !== portalStopKey) continue;
      const match = { issueNumber: number, issueTitle, state };
      (state === 'open' ? matchingOpenIssues : matchingClosedIssues).push(match);
    }
  }
  if (matchingOpenIssues.length > 1) {
    return { closed: 0, lookupFailed: false, skipped: 'multiple-matching-open-issues' };
  }
  if (matchingOpenIssues.length === 0) {
    if (matchingClosedIssues.length === 0) {
      return { closed: 0, lookupFailed: false, skipped: 'no-exact-issue' };
    }
    try {
      const consumed = await consumeRecovery({
        db: persisted.db,
        submissionRef: persisted.submissionRef,
        key: portalStopKey,
        round,
      });
      if (!consumed) console.error('[report-portal-stop] closed issue recovery record changed');
      return { closed: 0, lookupFailed: false, alreadyClosed: true, consumed };
    } catch {
      console.error('[report-portal-stop] closed issue recovery record could not be consumed');
      return { closed: 0, lookupFailed: true, alreadyClosed: true };
    }
  }
  const [{ issueNumber, issueTitle }] = matchingOpenIssues;
  try {
    const result = await resolveIssueByNumber(issueNumber, {
      expectedTitle: issueTitle,
      workflow: WORKFLOW,
      runUrl,
      preface,
    });
    if (!result?.persisted) return { closed: 0, lookupFailed: false };
    const consumed = await consumeRecovery({
      db: persisted.db,
      submissionRef: persisted.submissionRef,
      key: portalStopKey,
      round,
    });
    if (!consumed) console.error('[report-portal-stop] recovered issue closed but its record changed');
    console.log('[report-portal-stop] closed one exact recovered issue');
    return { closed: 1, lookupFailed: false, consumed };
  } catch {
    console.error('[report-portal-stop] could not close matching portal-stop issue');
    return { closed: 0, lookupFailed: false };
  }
}

/**
 * @param {object} [options]
 * @param {string} [options.stopReportFile]
 * @param {string} [options.portalPassFile]
 * @param {string} [options.runUrl]
 * @param {string} [options.orderId]
 * @param {(input: PortalStopIssueInput) => unknown | Promise<unknown>} [options.createIssue]
 * @param {PortalStopRecoveryDependencies['findOpenIssues']} [options.findOpenIssues]
 * @param {PortalStopRecoveryDependencies['findClosedIssues']} [options.findClosedIssues]
 * @param {PortalStopRecoveryDependencies['resolveIssueByNumber']} [options.resolveIssueByNumber]
 * @param {PortalStopRecoveryDependencies['readPendingRecovery']} [options.readPendingRecovery]
 * @param {PortalStopRecoveryDependencies['consumeRecovery']} [options.consumeRecovery]
 */
export async function reportPortalOutcome({
  stopReportFile = process.env.STOP_REPORT || '',
  portalPassFile = process.env.PORTAL_PASS || '',
  runUrl = process.env.RUN_URL || '',
  orderId = process.env.ORDER_ID || '',
  createIssue = createGithubIssue,
  findOpenIssues = findOpenGithubIssuesByTitlePrefix,
  findClosedIssues = findClosedGithubIssuesByTitlePrefix,
  resolveIssueByNumber = resolveGithubIssueByNumber,
  readPendingRecovery = readPendingPortalStopRecovery,
  consumeRecovery = consumePortalStopRecovery,
} = {}) {
  const rawStopReport = readJsonFile(stopReportFile);
  const pass = readPortalPass(portalPassFile);
  if (rawStopReport) {
    const report = redactStopReport(rawStopReport);
    const { title, description, dedupKey } = stopIssue(report, runUrl);
    // agent:fix-queued, not agent:fix: a label set with GITHUB_TOKEN triggers no
    // workflow; the follow-up drainer promotes it with its PAT (~20 min).
    await createIssue({ title, description, dedupKey, priority: 2, labels: ['agent:fix-queued'], workflow: WORKFLOW });
    console.log('[report-portal-stop] issue recorded');
    // A run cannot both pass and stop on the same portal. Keep this guard here
    // as well, so a malformed/custom runner cannot resolve its own stop issue.
    const stopHost = String(report.host || '').trim().toLowerCase();
    if (!pass || !stopHost || pass.host === stopHost) return { action: 'reported-stop', closed: 0 };
  }
  if (!pass) {
    console.log('[report-portal-stop] no stop report or portal pass');
    return { action: 'nothing', closed: 0 };
  }
  const result = await closeRecoveredPortalStops(pass, {
    orderId, runUrl, findOpenIssues, findClosedIssues, resolveIssueByNumber, readPendingRecovery, consumeRecovery,
  });
  return { action: 'recovered', ...result };
}

if (isInvokedDirectly(import.meta.url)) {
  reportPortalOutcome().catch(() => {
    console.error('[report-portal-stop] report failed');
    process.exitCode = 1;
  });
}
