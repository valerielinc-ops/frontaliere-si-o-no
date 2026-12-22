import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { borderWaitSample } from '../functions/src/borderWaitQuality.js';
import { isTrafficCollectionSlot } from '../functions/src/lib/trafficCollectionCalendar.js';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const HOUR = 60 * 60 * 1000;
const MIRRORS = ['data/border-wait-current.json', 'public/data/border-wait-current.json'];
const SHA = /^[a-f0-9]{40}$/u;
const POSITIVE_ID = /^[1-9]\d*$/u;

function utcTime(value) {
  if (typeof value !== 'string') return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return NaN;
  const iso = new Date(time).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? time : NaN;
}

function collectionEvidence(snapshot, asOf) {
  const run = snapshot?.collectionRun;
  const slot = utcTime(run?.slotUtc);
  const started = utcTime(run?.measurementStartedAt);
  const batch = utcTime(run?.batchLastUpdate);
  if (!Number.isFinite(slot) || slot % HOUR !== 0 || !isTrafficCollectionSlot(slot)
    || !Number.isFinite(started) || !Number.isFinite(batch)
    || slot > started || started > batch || batch > asOf
    || snapshot.updatedAt !== run.batchLastUpdate
    || typeof run.runId !== 'string' || !POSITIVE_ID.test(run.runId)
    || typeof run.runAttempt !== 'string' || !POSITIVE_ID.test(run.runAttempt)
    || typeof run.sourceSha !== 'string' || !SHA.test(run.sourceSha)
    || !snapshot.perCrossing || typeof snapshot.perCrossing !== 'object' || Array.isArray(snapshot.perCrossing)) return null;
  const byProvider = {};
  let batchCrossings = 0;
  let qualifiedCrossings = 0;
  for (const row of Object.values(snapshot.perCrossing)) {
    if (row?.lastUpdate !== run.batchLastUpdate) continue;
    batchCrossings += 1;
    if (!borderWaitSample(row)) continue;
    qualifiedCrossings += 1;
    byProvider[row.crossingProvider] = (byProvider[row.crossingProvider] ?? 0) + 1;
  }
  return { slot, run, batchCrossings, qualifiedCrossings, byProvider };
}

export function auditBorderWaitWindow({ cwd = process.cwd(), ref = 'origin/main', from, to, asOf }) {
  const fromMs = utcTime(from);
  const toMs = utcTime(to);
  const asOfMs = utcTime(asOf);
  if (![fromMs, toMs, asOfMs].every(Number.isFinite) || toMs <= fromMs) {
    throw new Error('Specificare una finestra UTC valida con --from, --to e --as-of.');
  }
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  });
  const sourceRef = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const slots = new Map();
  for (let slot = Math.ceil(fromMs / HOUR) * HOUR; slot < toMs; slot += HOUR) {
    if (isTrafficCollectionSlot(slot)) slots.set(slot, { evidence: [], seenBlobs: new Set(), mirrorConflicts: [] });
  }
  const skipped = { missingOrInvalidProvenance: 0, missingOrDifferentMirrors: 0 };
  const history = asOfMs < fromMs ? '' : git('log', '--first-parent', '--full-history', '--reverse',
    '--format=%H', '--since-as-filter=' + from, '--until=' + asOf, sourceRef, '--', ...MIRRORS).trim();
  const cache = new Map();
  function inspect(blob) {
    if (!blob) return null;
    if (!cache.has(blob)) cache.set(blob, collectionEvidence(JSON.parse(git('cat-file', 'blob', blob)), asOfMs));
    return cache.get(blob);
  }
  for (const commit of history ? history.split('\n') : []) {
    const entries = new Map(git('ls-tree', '--format=%(objecttype) %(objectname) %(path)', commit, '--', ...MIRRORS)
      .trim().split('\n').map(line => line.split(' ')).filter(([type]) => type === 'blob')
      .map(([, blob, file]) => [file, blob]));
    const [internal, publicMirror] = MIRRORS.map(file => entries.get(file));
    if (!internal || internal !== publicMirror) {
      skipped.missingOrDifferentMirrors += 1;
      for (const blob of new Set([internal, publicMirror])) {
        const observed = inspect(blob);
        if (observed) slots.get(observed.slot)?.mirrorConflicts.push(commit);
      }
      continue;
    }
    const observed = inspect(internal);
    if (!observed) {
      skipped.missingOrInvalidProvenance += 1;
      continue;
    }
    const summary = slots.get(observed.slot);
    if (!summary || summary.seenBlobs.has(internal)) continue;
    summary.seenBlobs.add(internal);
    summary.evidence.push({ commit, blob: internal, collectionRun: observed.run, batchCrossings: observed.batchCrossings,
      qualifiedCrossings: observed.qualifiedCrossings, byProvider: observed.byProvider });
  }
  const results = Array.from(slots, ([slot, { evidence, mirrorConflicts }]) => {
    let status = 'missing';
    if (slot > asOfMs) status = 'future';
    else if (evidence.length > 1 || mirrorConflicts.length > 0) status = 'ambiguous';
    else if (evidence.length === 1) status = evidence[0].qualifiedCrossings > 0 ? 'qualified' : 'observed-unqualified';
    return { slotUtc: new Date(slot).toISOString(), status, evidence, mirrorConflicts };
  });
  return {
    sourceRef, from, to, asOf, expectedSlots: results.length, requiredQualifiedSlots: Math.ceil(results.length * 9 / 10),
    counts: Object.fromEntries(['qualified', 'observed-unqualified', 'ambiguous', 'missing', 'future']
      .map(status => [status, results.filter(result => result.status === status).length])),
    limitation: 'Provenienza del batch dal commit Git. Anche un avvio manuale può fornire collection_slot_utc.',
    skipped, slots: results,
  };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      ref: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, 'as-of': { type: 'string' },
    } });
    console.log(JSON.stringify(auditBorderWaitWindow({ ...values, asOf: values['as-of'] }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
