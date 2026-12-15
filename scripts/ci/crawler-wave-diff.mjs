#!/usr/bin/env node
/**
 * Filtro "solo timestamp" prima del commit di gruppo.
 *
 * Un crawl che non cambia nulla riscrive comunque `generatedAt`, `crawledAt`,
 * `validThrough`...: su `main` del sito era il 54% dei commit di slice (676
 * commit in 8 giorni). Prima di `git-commit-data.sh --group-batch` questo
 * filtro rimette alla base le slice e i summary il cui contenuto, tolti i
 * campi volatili, e' identico a quello gia' pubblicato, e ricostruisce il
 * descrittore del membro: il batch li vede `unchanged` (ricevuta `noop`).
 *
 * Non filtra mai:
 * - un file con un cambiamento sostanziale (annunci, campi non volatili);
 * - un summary in cui `workdayCooldown`, `lastFetchOutcome` o `abortKind` sono
 *   cambiati: portano lo stato del cooldown Workday, che vive li';
 * - un file la cui base ha un `generatedAt` piu' vecchio del battito della
 *   fascia (24 h fascia 1, 72 h fascia 2, 5 giorni fascia 4): il battito tiene
 *   i dati sotto la soglia `stale` (7 giorni) di check-crawler-health.mjs;
 * - qualunque altro percorso del descrittore (archivio scaduti, adapter...).
 * Nel dubbio (JSON illeggibile, data mancante) il file resta nel commit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { writeJsonAtomic } from '../lib/atomic-write-json.mjs';
import {
  createCrawlerGroupCommitDescriptor,
  readCrawlerGroupCommitDescriptors,
} from '../lib/crawler-generation-receipt.mjs';
import { allRosterMembers, computeTiers, healthKeyOf, tierOf, TIERS_PATH, HEALTH_PATH } from './crawler-wave-plan.mjs';


/** Same volatile-field list as the recovery comparison harness. */
export const VOLATILE_FIELDS = Object.freeze([
  'assembledAt', 'runId', 'crawledAt', 'validThrough', 'generatedAt', 'lastCrawledAt',
  'checkedAt', 'fetchedAt', 'observedAt', 'lastObservedAt', 'lastSeenAt', 'updatedAt',
]);
export const SUBSTANTIVE_SUMMARY_FIELDS = Object.freeze(['workdayCooldown', 'lastFetchOutcome', 'abortKind']);
export const HEARTBEAT_HOURS = Object.freeze({ 1: 24, 2: 72, 4: 120 });
const HOUR_MS = 3_600_000;

const SLICE_RE = /^data\/jobs\/by-crawler\/([^/]+)\.json$/u;
const SUMMARY_RE = /^data\/jobs-crawler-summaries\/(?:by-crawler\/)?([^/]+)\.json$/u;

export function classifyPath(filePath) {
  let match = SLICE_RE.exec(filePath);
  if (match) return { kind: 'slice', key: match[1] };
  match = SUMMARY_RE.exec(filePath);
  if (match) return { kind: 'summary', key: match[1] };
  return null;
}

function strip(value, ignore) {
  if (Array.isArray(value)) return value.map((item) => strip(item, ignore));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) if (!ignore.has(key)) out[key] = strip(value[key], ignore);
    return out;
  }
  return value;
}

export function equalIgnoringTimestamps(left, right, ignore = VOLATILE_FIELDS) {
  const set = new Set(ignore);
  return JSON.stringify(strip(left, set)) === JSON.stringify(strip(right, set));
}

function collectField(value, name, out = []) {
  if (Array.isArray(value)) value.forEach((item) => collectField(item, name, out));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === name) out.push(JSON.stringify(item ?? null));
      collectField(item, name, out);
    }
  }
  return out;
}

export function summaryStateChanged(base, next) {
  return SUBSTANTIVE_SUMMARY_FIELDS.some((field) => (
    JSON.stringify(collectField(base, field)) !== JSON.stringify(collectField(next, field))
  ));
}

export function heartbeatDue(baseDoc, tier, nowMs) {
  const stamp = Date.parse(baseDoc?.generatedAt ?? baseDoc?.assembledAt ?? '');
  if (Number.isNaN(stamp)) return true;
  const hours = HEARTBEAT_HOURS[tier] ?? HEARTBEAT_HOURS[4];
  return nowMs - stamp >= hours * HOUR_MS;
}

/**
 * Decide one file. `restore: true` means "identical to the published one except
 * timestamps, and the heartbeat is not due".
 */
export function classifyFile({ filePath, baseText, nextText, tier, nowMs }) {
  const kind = classifyPath(filePath);
  if (!kind) return { restore: false, reason: 'not-filtered-path' };
  if (baseText === null || baseText === undefined) return { restore: false, reason: 'new-file' };
  let base;
  let next;
  try {
    base = JSON.parse(baseText);
    next = JSON.parse(nextText);
  } catch {
    return { restore: false, reason: 'unreadable-json' };
  }
  if (!equalIgnoringTimestamps(base, next)) return { restore: false, reason: 'substantive' };
  if (kind.kind === 'summary' && summaryStateChanged(base, next)) return { restore: false, reason: 'summary-state' };
  if (heartbeatDue(base, tier, nowMs)) return { restore: false, reason: 'heartbeat' };
  return { restore: true, reason: 'timestamp-only' };
}

function gitBlob(cwd, oid) {
  if (!oid) return null;
  return execFileSync('git', ['cat-file', 'blob', oid], { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
}

export function applyWaveDiff({
  cwd = process.cwd(),
  runnerTemp = process.env.RUNNER_TEMP,
  descriptorDir = process.env.CRAWLER_GROUP_COMMIT_DIR,
  generationToken = process.env.CRAWLER_GENERATION_TOKEN,
  tierFor,
  now = new Date(),
  dryRun = false,
} = {}) {
  const descriptors = readCrawlerGroupCommitDescriptors({ cwd, descriptorDir, runnerTemp, generationToken });
  const nowMs = now.getTime();
  const root = path.isAbsolute(descriptorDir) ? descriptorDir : path.resolve(runnerTemp, descriptorDir);
  const report = { descriptors: descriptors.length, restored: [], kept: [], rewritten: [] };
  for (const descriptor of descriptors) {
    const restoreNow = [];
    for (const file of descriptor.files) {
      const kind = classifyPath(file.path);
      if (!kind || file.state !== 'present' || file.operation === 'unchanged') continue;
      const decision = classifyFile({
        filePath: file.path,
        baseText: gitBlob(cwd, file.baseBlobOid),
        nextText: gitBlob(cwd, file.blobOid),
        tier: tierFor(kind.key),
        nowMs,
      });
      (decision.restore ? report.restored : report.kept).push({ crawlerId: descriptor.crawlerId, path: file.path, reason: decision.reason });
      if (decision.restore) restoreNow.push(file);
    }
    if (restoreNow.length === 0 || dryRun) continue;
    for (const file of restoreNow) fs.writeFileSync(path.join(cwd, file.path), gitBlob(cwd, file.baseBlobOid));
    const rebuilt = createCrawlerGroupCommitDescriptor({
      cwd,
      generationToken: descriptor.generationToken,
      crawlerId: descriptor.crawlerId,
      commitMessage: descriptor.commitMessage,
      paths: descriptor.files.map((file) => file.path),
    });
    writeJsonAtomic(path.join(root, `${descriptor.crawlerId}.claim.json`), {
      schemaVersion: 2,
      generationToken: rebuilt.generationToken,
      crawlerId: descriptor.crawlerId,
      descriptorDigest: rebuilt.digest,
    });
    writeJsonAtomic(path.join(root, `${descriptor.crawlerId}.json`), rebuilt);
    report.rewritten.push(descriptor.crawlerId);
  }
  return report;
}

export function buildTierResolver({ health, tiersDoc }) {
  const computed = computeTiers(health, allRosterMembers().map(healthKeyOf));
  return (key) => tierOf(key, tiersDoc, computed);
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const nowArg = argv.indexOf('--now');
  const now = nowArg >= 0 ? new Date(argv[nowArg + 1]) : new Date();
  const health = JSON.parse(fs.readFileSync(HEALTH_PATH, 'utf8'));
  const tiersDoc = fs.existsSync(TIERS_PATH) ? JSON.parse(fs.readFileSync(TIERS_PATH, 'utf8')) : null;
  const report = applyWaveDiff({ tierFor: buildTierResolver({ health, tiersDoc }), now, dryRun });
  console.log(`CRAWLER_WAVE_DIFF ${JSON.stringify({
    descriptors: report.descriptors,
    restored: report.restored.length,
    kept: report.kept.length,
    rewritten: report.rewritten,
    keptByReason: report.kept.reduce((acc, item) => ({ ...acc, [item.reason]: (acc[item.reason] ?? 0) + 1 }), {}),
  })}`);
  return 0;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    console.error(`::error::crawler wave diff failed: ${error?.message || String(error)}`);
    process.exitCode = 1;
  }
}
