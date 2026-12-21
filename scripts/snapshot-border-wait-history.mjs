#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Snapshot border-wait history from Firestore → data/border-wait-history/.
 *
 * Two entry points:
 *
 *  1. CLI: `node scripts/snapshot-border-wait-history.mjs` — initializes
 *     Firebase Admin (via GOOGLE_APPLICATION_CREDENTIALS), runs the snapshot,
 *     and exits. The scheduled writer is `traffic-scheduler.yml`, which
 *     invokes this helper through `scripts/collect-traffic.mjs`; there is
 *     no separate scheduled CLI workflow.
 *
 *  2. Programmatic: `import { snapshotBorderWaitFiles } from …` — the live
 *     traffic collector (`scripts/collect-traffic.mjs`) reuses this helper
 *     after every `runTrafficCollection()` so the static SEO pages always
 *     see data as fresh as the last cron run.
 *
 * Reads two Firestore collections (schema confirmed in the F8 design probe):
 *   1. trafficCurrent/{slug}                  — latest overwrite state for each crossing
 *   2. trafficHistory/{slug}/snapshots/{id}   — append-only history, docId = ms timestamp
 *
 * Writes:
 *   - data/border-wait-current.json            — last-known value per crossing
 *   - public/data/border-wait-current.json     — SAME content, browser-servable copy
 *     (offloaded to the CDN repo at deploy time like public/data/border-wait-ranking.json,
 *     see scripts/offload-generated-images-cdn.mjs); written from the same `current`
 *     object as the data/ copy in the SAME call so it can never independently drift
 *     stale — see services/borderWaitCurrentService.ts (issue #4892).
 *   - data/border-wait-history/{YYYY-MM-DD}.json — 24-hour × per-crossing aggregate for today
 *
 * Optionally prunes history files older than 90 days to keep the repo lean.
 */

import {
  borderWaitSample,
  OFFICIAL_BORDER_TRAFFIC_FIELDS,
  publicBorderWaitFields,
} from '../functions/src/borderWaitQuality.js';
import { isTrafficCollectionSlot } from '../functions/src/lib/trafficCollectionCalendar.js';
import { FieldPath } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { writeBorderWaitArchive } from './lib/border-wait-monthly-archive.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

function ensureDirs(historyDir) {
  fs.mkdirSync(historyDir, { recursive: true });
}

function toEpochMs(docId) {
  const n = Number(docId);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/** Aggregate total delays only when both segments have been attested. */
export function aggregateByHour(snapshots) {
  const hours = Array.from({ length: 24 }, () => []);
  for (const sample of snapshots) {
    const hour = sample.hour ?? new Date(sample._epochMs).getUTCHours();
    const minutes = borderWaitSample(sample)?.total ?? null;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minutes === null) continue;
    hours[hour].push({ minutes, crossingProvider: sample.crossingProvider, approachProvider: sample.approachProvider });
  }
  return hours.map((samples) => {
    if (samples.length === 0) return null;
    const minutes = samples.map((sample) => sample.minutes);
    const providerSamples = {};
    const approachProviderSamples = {};
    for (const { crossingProvider, approachProvider } of samples) {
      providerSamples[crossingProvider] = (providerSamples[crossingProvider] ?? 0) + 1;
      approachProviderSamples[approachProvider] = (approachProviderSamples[approachProvider] ?? 0) + 1;
    }
    return {
      min: Math.min(...minutes),
      avg: Math.round(minutes.reduce((a, b) => a + b, 0) / samples.length),
      max: Math.max(...minutes),
      samples: samples.length,
      waitQuality: 'live',
      providerSamples,
      approachProviderSamples,
    };
  });
}

export function ordinaryTrafficRun(env, measurementStartedAt, readSourceSha) {
  const slotUtc = env.TRAFFIC_COLLECTION_SLOT_UTC;
  if (!slotUtc || !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(slotUtc)) return null;
  const slot = new Date(slotUtc);
  if (!Number.isFinite(slot.getTime()) || slot.toISOString() !== slotUtc
    || slot > measurementStartedAt || !isTrafficCollectionSlot(slot)) return null;

  const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt } = env;
  if (!/^[1-9]\d*$/.test(runId ?? '') || !/^[1-9]\d*$/.test(runAttempt ?? '')) return null;
  const sourceSha = readSourceSha();
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) return null;
  return { slotUtc, runId, runAttempt, sourceSha, measurementStartedAt: measurementStartedAt.toISOString() };
}

async function fetchTrafficCurrent(db, observation) {
  const snap = await db.collection('trafficCurrent').get();
  /** @type {Record<string, any>} */
  const perCrossing = {};
  let latestUpdate = null;
  let batchCrossings = 0;
  const batch = observation?.batch;
  snap.forEach((doc) => {
    const data = doc.data();
    const lu = data.lastUpdate?.toDate ? data.lastUpdate.toDate().toISOString() : null;
    perCrossing[doc.id] = {
      ...publicBorderWaitFields(data),
      ...(typeof data.source === 'string' ? { source: data.source } : {}),
      ...(typeof data.crossingProvider === 'string' ? { crossingProvider: data.crossingProvider } : {}),
      ...(typeof data.approachProvider === 'string' ? { approachProvider: data.approachProvider } : {}),
      ...Object.fromEntries(OFFICIAL_BORDER_TRAFFIC_FIELDS
        .filter((key) => ['string', 'number', 'boolean'].includes(typeof data[key]))
        .map((key) => [key, data[key]])),
      ...(typeof data.dataQuality === 'string' ? { dataQuality: data.dataQuality } : {}),
      lastUpdate: lu,
    };
    if (lu && (!latestUpdate || lu > latestUpdate)) latestUpdate = lu;
    const expectedWrite = batch?.writeTimes.get(doc.id);
    if (expectedWrite && doc.updateTime && expectedWrite.isEqual(doc.updateTime) && lu === batch.lastUpdate) {
      batchCrossings += 1;
    }
  });
  const collectionRun = batch && latestUpdate === batch.lastUpdate
    && batchCrossings === batch.writeTimes.size && batchCrossings === observation.collected
    ? { ...observation.run, batchLastUpdate: batch.lastUpdate }
    : null;
  return { updatedAt: latestUpdate, perCrossing, ...(collectionRun ? { collectionRun } : {}) };
}

async function fetchTrafficHistoryForDay(db, slug, dayKey) {
  const startOfDay = new Date(`${dayKey}T00:00:00.000Z`).getTime();
  const endOfDay = startOfDay + 24 * 60 * 60 * 1000;
  const snap = await db
    .collection('trafficHistory')
    .doc(slug)
    .collection('snapshots')
    .where(FieldPath.documentId(), '>=', String(startOfDay))
    .where(FieldPath.documentId(), '<', String(endOfDay))
    .get();
  /** @type {Array<any>} */
  const rows = [];
  snap.forEach((doc) => {
    const data = doc.data();
    const epochMs = toEpochMs(doc.id);
    if (epochMs === null) return;
    rows.push({ ...data, _epochMs: epochMs });
  });
  return rows;
}

function pruneOldHistory(historyDir, days = 90) {
  if (!fs.existsSync(historyDir)) return;
  const now = Date.now();
  for (const f of fs.readdirSync(historyDir)) {
    const m = f.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
    if (!m) continue;
    const fileDate = new Date(m[1]).getTime();
    if (Number.isNaN(fileDate)) continue;
    if (now - fileDate > days * 24 * 60 * 60 * 1000) {
      try {
        fs.unlinkSync(path.join(historyDir, f));
        console.log(`[prune] removed ${f}`);
      } catch (err) {
        console.warn(`[prune] failed to remove ${f}: ${err.message}`);
      }
    }
  }
}

/**
 * Snapshot Firestore border-wait state into the on-disk JSON files used by
 * the static SEO build (`borderWaitPagesPlugin`). Designed to be safe to call
 * frequently — every write is idempotent for the current UTC day.
 *
 * @param {FirebaseFirestore.Firestore} db    Initialized Firestore client.
 * @param {{ repoRoot?: string, prune?: boolean | number, today?: string, observation?: object }} [opts]
 *   - `repoRoot` (default: project root inferred from this file's location)
 *   - `prune` (default: `true`, meaning 90 days). Pass `false` to skip, or a
 *     positive integer to override the retention window.
 *   - `today` (default: current UTC date `YYYY-MM-DD`) — overridable for tests.
 * @returns {Promise<{ slugs: string[], dayFile: string, currentPath: string, publicCurrentPath: string, collectionRun?: object }>}
 */
export async function snapshotBorderWaitFiles(db, opts = {}) {
  const repoRoot = opts.repoRoot ?? DEFAULT_REPO_ROOT;
  const historyDir = path.join(repoRoot, 'data', 'border-wait-history');
  const currentPath = path.join(repoRoot, 'data', 'border-wait-current.json');
  const publicCurrentPath = path.join(repoRoot, 'public', 'data', 'border-wait-current.json');
  const today = opts.today ?? new Date().toISOString().slice(0, 10);

  ensureDirs(historyDir);
  ensureDirs(path.dirname(publicCurrentPath));

  // 1. Current snapshot. Written to BOTH data/ (git-tracked source, consumed
  // at build time by services/trafficService.ts) and public/data/ (the
  // browser-servable copy fetched at runtime by
  // services/borderWaitCurrentService.ts) from the same `current` object so
  // the two can never independently drift out of sync.
  const current = await fetchTrafficCurrent(db, opts.observation);
  const currentJson = JSON.stringify(current, null, 2) + '\n';
  fs.writeFileSync(currentPath, currentJson, 'utf-8');
  fs.writeFileSync(publicCurrentPath, currentJson, 'utf-8');

  // 2. Daily history aggregate (today, UTC).
  const slugs = Object.keys(current.perCrossing);
  /** @type {Record<string, any>} */
  const perCrossing = {};
  for (const slug of slugs) {
    try {
      const rows = await fetchTrafficHistoryForDay(db, slug, today);
      perCrossing[slug] = aggregateByHour(rows);
    } catch (err) {
      console.warn(`[history] ${slug}: ${err.message}`);
      perCrossing[slug] = Array(24).fill(null);
    }
  }
  const dayFile = path.join(historyDir, `${today}.json`);
  fs.writeFileSync(
    dayFile,
    JSON.stringify({ date: today, perCrossing }, null, 2) + '\n',
    'utf-8',
  );

  // 3. Preserve published monthly facts before optional daily-window pruning.
  writeBorderWaitArchive(historyDir, path.join(repoRoot, 'data', 'border-wait-archive'), today);
  if (opts.prune !== false) {
    const days = typeof opts.prune === 'number' && opts.prune > 0 ? opts.prune : 90;
    pruneOldHistory(historyDir, days);
  }

  return { slugs, dayFile, currentPath, publicCurrentPath, collectionRun: current.collectionRun };
}

async function main() {
  const creds = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!creds || !fs.existsSync(creds)) {
    console.error('❌ GOOGLE_APPLICATION_CREDENTIALS is not set or file does not exist');
    process.exit(1);
  }
  const db = await getFirestoreDb();

  const today = new Date().toISOString().slice(0, 10);
  console.log(`🚦 Snapshotting border-wait history for ${today}…`);

  const { slugs, dayFile, currentPath, publicCurrentPath } = await snapshotBorderWaitFiles(db, { today });
  console.log(`✅ Wrote ${currentPath} (${slugs.length} crossings)`);
  console.log(`✅ Wrote ${publicCurrentPath} (${slugs.length} crossings)`);
  console.log(`✅ Wrote ${dayFile} (${slugs.length} crossings × 24 hour buckets)`);

  console.log('✅ Snapshot done');
  process.exit(0);
}

// Only run main() when invoked as a CLI, not when imported.
const invokedAsCli = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (invokedAsCli) {
  main().catch((err) => {
    console.error('❌ snapshot-border-wait-history failed:', err);
    process.exit(1);
  });
}
