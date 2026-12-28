import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBrandCanonical } from '../../build-plugins/shared/brandCanonicalMap.mjs';
import { baseCompanySlug } from '../../build-plugins/shared/companyProfileSlug.mjs';
import {
  buildStableJobIdentity,
  jobsDiffer,
} from './job-identity.mjs';
import {
  JOB_STATS_HISTORY_RETENTION_LIMIT,
  jobStatsHistoryCompactionCutoffDate,
} from './job-stats-history-store.mjs';
import { AGGREGATE_KEY, createCantonResolvers } from '../../build-plugins/shared/cantonResolvers.mjs';
import { calculatePercentile } from './salary-insights.mjs';
import { reportedAnnualChfSalaryRange } from './reported-salary.mjs';
import { isTrainingJob, withoutTrainingRoles } from './training-role.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const cantonSlugFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const municipalitiesFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8'));
const { resolveCantonSection, resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

const BASE_URL = 'https://frontaliereticino.ch';
// Aggregate (Switzerland-wide) job-board root — used for cross-job links that
// aren't scoped to a single job's canton (all-jobs summary link, historical
// title-stat entries merged across jobs from potentially different cantons).
const JOB_BOARD_AGGREGATE_URL = `${BASE_URL}/${resolveCantonSection('it', AGGREGATE_KEY)}`;
const HISTORY_LIMIT = JOB_STATS_HISTORY_RETENTION_LIMIT;
const ZURICH_TIMEZONE = 'Europe/Zurich';

// Retention / file-size ceiling — the logical job stats history store grows on
// every deploy and MUST keep each monthly shard well under GitHub's 100 MB hard
// push limit (a 100+ MB
// blob makes `git push` reject the whole commit and breaks the Persist Job
// Stats workflow, see issue #1358). Three layers bound the file by construction:
//
//   1. HISTORY_LIMIT (180) — keep at most ~6 months of daily entries.
//   2. COMPACT_AFTER_DAYS (30) — strip ALL verbose fields (keys + named stat
//      buckets) for entries older than 30 days; only the scalar daily totals
//      survive for the long-range sparkline.
//   3. slimVerboseKeyArrays() — within the 0–30 day verbose window, the only
//      raw key arrays any consumer ever reads by *value* are the per-bucket
//      and entry-level `addedKeys` (used to dedupe the "added" leaders across
//      the 30-day window). The `updatedKeys` / `removedKeys` arrays are read
//      ONLY for their `.length`, which is already persisted as the scalar
//      `updated` / `removed` (entry level) and `updatedCount` / `removedCount`
//      (bucket level). So for every entry except the still-accumulating
//      current day we drop those arrays, eliminating ~58 MB of dead weight
//      (the dominant contributor: ~6 000 updatedKeys/day × 30 days).
//
// Today's entry keeps full arrays because concurrent same-day crawler pushes
// rely on `entry.updatedKeys.includes(jobKey)` to deduplicate within the day.

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function slugifyTerm(value = '') {
  return normalizeSpace(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
}

// Delegates to the shared company-slug normalisation (#5012 review) instead of keeping a
// third hand-written copy. getCompanySummary() builds the `url` of topCompaniesActive /
// topSalaryCompanies from this, consumed by jobsSeoPagesPlugin and jobMarketSnapshotPlugin —
// funnel-critical output that would diverge from the router in silence if the copies drifted.
//
// The 200-char cap is kept: it came from slugifyTerm, not from the shared function, and
// dropping it would let a pathological company name produce an unbounded URL segment here.
function canonicalCompanyRouteSlug(company = '', companyKey = '') {
  return baseCompanySlug(company, companyKey).slice(0, 200);
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function zurichDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZURICH_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function jobBoardUrl(job) {
  return `${BASE_URL}/${resolveCantonSection('it', resolveJobCanton(job))}`;
}

function getCompanySummary(job = {}) {
  const name = normalizeSpace(job.company || 'Azienda');
  const key = canonicalCompanyRouteSlug(name, normalizeSpace(job.companyKey || ''));
  return {
    key: key || slugifyTerm(name) || 'azienda',
    name,
    // The history keeps the employer's own key; the link opens the hub that exists.
    url: `${jobBoardUrl(job)}/azienda-${resolveBrandCanonical(key) || key || 'azienda'}`,
  };
}

function getLocationSummary(job = {}) {
  let name = normalizeSpace(job.location || 'Ticino');
  // Guard against company names or years mistakenly stored as location
  if (/^\d{4}\b/.test(name) || (job.company && name.toLowerCase().replace(/[.\s]/g, '') === job.company.toLowerCase().replace(/[.\s]/g, ''))) {
    name = 'Ticino';
  }
  const key = slugifyTerm(name) || 'ticino';
  return {
    key,
    name,
    url: `${jobBoardUrl(job)}/ricerca-${key}`,
  };
}

function getTitleSummary(job = {}) {
  const name = normalizeSpace(job.titleByLocale?.it || job.title || 'Offerta lavoro');
  const key = slugifyTerm(name) || 'lavoro';
  return {
    key,
    name,
    url: `${jobBoardUrl(job)}/ricerca-${key}`,
  };
}

function getSalaryNumbers(job = {}) {
  const minDirect = Number(job?.salaryMin);
  const maxDirect = Number(job?.salaryMax);
  const baseValue = job?.baseSalary?.value || {};
  const minBase = Number(baseValue?.minValue);
  const maxBase = Number(baseValue?.maxValue);
  const salaryMin = Number.isFinite(minDirect) && minDirect > 0 ? minDirect : (Number.isFinite(minBase) && minBase > 0 ? minBase : null);
  const salaryMax = Number.isFinite(maxDirect) && maxDirect > 0 ? maxDirect : (Number.isFinite(maxBase) && maxBase > 0 ? maxBase : null);
  if (!salaryMin && !salaryMax) return null;
  const min = salaryMin || salaryMax;
  const max = salaryMax || salaryMin;
  if (!min || !max) return null;
  return {
    min,
    max,
    midpoint: Math.round((min + max) / 2),
  };
}

function cloneEntry(value) {
  return JSON.parse(JSON.stringify(value));
}

function compareLeaderItems(a, b, primary = 'count') {
  const primaryA = Number(a?.[primary] || 0);
  const primaryB = Number(b?.[primary] || 0);
  if (primaryB !== primaryA) return primaryB - primaryA;
  return String(a?.name || '').localeCompare(String(b?.name || ''), 'it', { sensitivity: 'base' });
}

function toLeaderItems(rawItems = [], mode = 'count') {
  return rawItems
    .map((item) => {
      const added = safeArray(item.addedKeys).length;
      // updatedKeys/removedKeys may be slimmed away — fall back to the count.
      const updated = safeArray(item.updatedKeys).length || Number(item.updatedCount || 0);
      const removed = safeArray(item.removedKeys).length || Number(item.removedCount || 0);
      return {
        key: item.key,
        name: item.name,
        url: item.url,
        count: Number(item.count || 0),
        added,
        updated,
        removed,
      };
    })
    .sort((a, b) => compareLeaderItems(a, b, mode));
}

function upsertActionStat(list, descriptor, actionKey, jobKey) {
  const existing = list.find((item) => item.key === descriptor.key);
  const target = existing || {
    key: descriptor.key,
    name: descriptor.name,
    url: descriptor.url,
    addedKeys: [],
    updatedKeys: [],
    removedKeys: [],
  };
  const field = `${actionKey}Keys`;
  if (!target[field].includes(jobKey)) target[field].push(jobKey);
  if (!existing) list.push(target);
}

function createHistoryEntry(date, totalJobs) {
  return {
    date,
    totalJobs,
    added: 0,
    updated: 0,
    removed: 0,
    addedKeys: [],
    updatedKeys: [],
    removedKeys: [],
    companyStats: [],
    locationStats: [],
    titleStats: [],
  };
}

function finalizeHistoryEntry(entry, currentDate) {
  const next = cloneEntry(entry);
  next.addedKeys = Array.from(new Set(safeArray(next.addedKeys))).sort();
  next.updatedKeys = Array.from(new Set(safeArray(next.updatedKeys))).sort();
  next.removedKeys = Array.from(new Set(safeArray(next.removedKeys))).sort();
  // `addedKeys` are retained only inside the 30-day dedup window. Once an old
  // entry is compacted, keep its scalar count for the long-range history view.
  // Current-day retries still have keys, so their count remains deduplicated.
  const isOutsideVerboseWindow = next.date < jobStatsHistoryCompactionCutoffDate(currentDate);
  next.added = isOutsideVerboseWindow
    ? Math.max(next.addedKeys.length, Number(next.added || 0))
    : next.addedKeys.length > 0 ? next.addedKeys.length : Number(next.added || 0);
  // updatedKeys/removedKeys are slimmed on past days (see
  // slimVerboseKeyArrays); when empty, retain the persisted scalar count.
  next.updated = next.updatedKeys.length > 0 ? next.updatedKeys.length : Number(next.updated || 0);
  next.removed = next.removedKeys.length > 0 ? next.removedKeys.length : Number(next.removed || 0);

  for (const bucketKey of ['companyStats', 'locationStats', 'titleStats']) {
    next[bucketKey] = safeArray(next[bucketKey])
      .map((item) => {
        const addedKeys = Array.from(new Set(safeArray(item.addedKeys))).sort();
        const updatedKeys = Array.from(new Set(safeArray(item.updatedKeys))).sort();
        const removedKeys = Array.from(new Set(safeArray(item.removedKeys))).sort();
        return {
          ...item,
          addedKeys,
          updatedKeys,
          removedKeys,
          // Persist bucket-level counts so slimmed days still report
          // updated/removed magnitude (consumers read these as .length today).
          updatedCount: updatedKeys.length > 0 ? updatedKeys.length : Number(item.updatedCount || 0),
          removedCount: removedKeys.length > 0 ? removedKeys.length : Number(item.removedCount || 0),
        };
      })
      .filter((item) => bucketHasActivity(item))
      .sort((a, b) => compareLeaderItems({
        name: a.name,
        count: bucketActivityCount(a),
      }, {
        name: b.name,
        count: bucketActivityCount(b),
      }));
  }

  return next;
}

function bucketActivityCount(item) {
  const added = safeArray(item.addedKeys).length;
  const updated = safeArray(item.updatedKeys).length || Number(item.updatedCount || 0);
  const removed = safeArray(item.removedKeys).length || Number(item.removedCount || 0);
  return added + updated + removed;
}

function bucketHasActivity(item) {
  return bucketActivityCount(item) > 0;
}

/**
 * Merge duplicate entries that share the same date (from concurrent crawler pushes).
 * Keeps the highest totalJobs count and unions all *Keys and *Stats arrays.
 */
function deduplicateEntriesByDate(entries) {
  const byDate = new Map();
  for (const e of entries) {
    const existing = byDate.get(e.date);
    if (!existing) {
      byDate.set(e.date, e);
      continue;
    }
    // Merge: keep max totalJobs, union all key arrays
    existing.totalJobs = Math.max(existing.totalJobs || 0, e.totalJobs || 0);
    for (const field of ['addedKeys', 'updatedKeys', 'removedKeys']) {
      existing[field] = Array.from(new Set([...safeArray(existing[field]), ...safeArray(e[field])]));
    }
    existing.added = Math.max(
      existing.addedKeys.length,
      Number(existing.added || 0),
      Number(e.added || 0),
    );
    // updatedKeys/removedKeys may have been slimmed on either side; fall back to
    // the larger of (unioned array length, persisted scalar count).
    existing.updated = Math.max(existing.updatedKeys.length, Number(existing.updated || 0), Number(e.updated || 0));
    existing.removed = Math.max(existing.removedKeys.length, Number(existing.removed || 0), Number(e.removed || 0));
    // Merge stat buckets
    for (const bucket of ['companyStats', 'locationStats', 'titleStats']) {
      const map = new Map();
      for (const item of [...safeArray(existing[bucket]), ...safeArray(e[bucket])]) {
        const key = item.key || item.name;
        const prev = map.get(key);
        if (!prev) {
          map.set(key, { ...item });
          continue;
        }
        for (const f of ['addedKeys', 'updatedKeys', 'removedKeys']) {
          prev[f] = Array.from(new Set([...safeArray(prev[f]), ...safeArray(item[f])]));
        }
        prev.updatedCount = Math.max(safeArray(prev.updatedKeys).length, Number(prev.updatedCount || 0), Number(item.updatedCount || 0));
        prev.removedCount = Math.max(safeArray(prev.removedKeys).length, Number(prev.removedCount || 0), Number(item.removedCount || 0));
        prev.name = prev.name || item.name;
        prev.url = prev.url || item.url;
      }
      existing[bucket] = Array.from(map.values());
    }
  }
  return Array.from(byDate.values());
}

export function buildJobKeysSnapshot(jobs = []) {
  return safeArray(jobs).map((job) => buildStableJobIdentity(job)).sort();
}

export function computeJobDiff(previousJobs = [], currentJobs = []) {
  const beforeMap = new Map();
  for (const job of safeArray(previousJobs)) beforeMap.set(buildStableJobIdentity(job), job);

  const afterMap = new Map();
  for (const job of safeArray(currentJobs)) afterMap.set(buildStableJobIdentity(job), job);

  const addedJobs = [];
  const updatedJobs = [];
  const removedJobs = [];

  for (const [key, currentJob] of afterMap.entries()) {
    const previousJob = beforeMap.get(key);
    if (!previousJob) {
      addedJobs.push(currentJob);
      continue;
    }
    if (jobsDiffer(previousJob, currentJob)) {
      updatedJobs.push(currentJob);
    }
  }

  for (const [key, previousJob] of beforeMap.entries()) {
    if (!afterMap.has(key)) removedJobs.push(previousJob);
  }

  return { addedJobs, updatedJobs, removedJobs };
}

/**
 * Slim the dead-weight key arrays out of every entry except `keepDate`
 * (the still-accumulating current day). `updatedKeys` / `removedKeys` are only
 * ever read for their length, so we collapse them to the scalar counts that
 * consumers already use (`updated` / `removed` at entry level,
 * `updatedCount` / `removedCount` at bucket level). `addedKeys` are kept
 * because the 30-day "added" leader aggregation dedupes them by value.
 */
function slimVerboseKeyArrays(entry, keepDate) {
  if (entry.date === keepDate) return entry;
  entry.updatedKeys = [];
  entry.removedKeys = [];
  for (const bucketKey of ['companyStats', 'locationStats', 'titleStats']) {
    for (const item of safeArray(entry[bucketKey])) {
      const updatedCount = safeArray(item.updatedKeys).length || Number(item.updatedCount || 0);
      const removedCount = safeArray(item.removedKeys).length || Number(item.removedCount || 0);
      item.updatedKeys = [];
      item.removedKeys = [];
      // Omit zero counts to keep the file lean; absent === 0 for consumers.
      if (updatedCount > 0) item.updatedCount = updatedCount; else delete item.updatedCount;
      if (removedCount > 0) item.removedCount = removedCount; else delete item.removedCount;
    }
  }
  return entry;
}

export function updateJobsStatsHistory(existingHistory = {}, diff = {}, currentJobs = [], options = {}) {
  const now = options.now || new Date().toISOString();
  const limit = options.historyLimit || HISTORY_LIMIT;
  const date = zurichDate(now);
  const history = {
    version: Number(existingHistory?.version || 1),
    generatedAt: new Date(now).toISOString(),
    entries: safeArray(existingHistory?.entries).map((entry) => cloneEntry(entry)),
  };

  let entry = history.entries.find((item) => item.date === date);
  if (!entry) {
    entry = createHistoryEntry(date, safeArray(currentJobs).length);
    history.entries.push(entry);
  }

  entry.totalJobs = safeArray(currentJobs).length;

  const actionMap = [
    ['added', safeArray(diff?.addedJobs)],
    ['updated', safeArray(diff?.updatedJobs)],
    ['removed', safeArray(diff?.removedJobs)],
  ];

  for (const [actionKey, jobs] of actionMap) {
    for (const job of jobs) {
      const jobKey = buildStableJobIdentity(job);
      const field = `${actionKey}Keys`;
      if (!entry[field].includes(jobKey)) entry[field].push(jobKey);
      upsertActionStat(entry.companyStats, getCompanySummary(job), actionKey, jobKey);
      upsertActionStat(entry.locationStats, getLocationSummary(job), actionKey, jobKey);
      upsertActionStat(entry.titleStats, getTitleSummary(job), actionKey, jobKey);
    }
  }

  history.entries = history.entries
    .map((item) => finalizeHistoryEntry(item, date))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-limit);

  // Deduplicate entries by date — merge duplicate entries from concurrent crawler pushes
  history.entries = deduplicateEntriesByDate(history.entries);

  // Compact old entries: strip verbose fields for entries older than COMPACT_AFTER_DAYS
  // to keep each history shard under GitHub's 100 MB file size limit.
  const compactCutoff = jobStatsHistoryCompactionCutoffDate(date);
  for (const e of history.entries) {
    if (e.date < compactCutoff) {
      e.addedKeys = [];
      e.updatedKeys = [];
      e.removedKeys = [];
      e.companyStats = [];
      e.locationStats = [];
      e.titleStats = [];
    } else {
      // Within the verbose window: drop the never-read-by-value
      // updatedKeys/removedKeys arrays (keep counts) for every past day.
      slimVerboseKeyArrays(e, date);
    }
  }

  return history;
}

function buildCurrentLeaders(currentJobs = [], projector) {
  const map = new Map();
  for (const job of safeArray(currentJobs)) {
    const descriptor = projector(job);
    if (!descriptor?.key) continue;
    const existing = map.get(descriptor.key) || {
      key: descriptor.key,
      name: descriptor.name,
      url: descriptor.url,
      count: 0,
    };
    existing.count += 1;
    map.set(descriptor.key, existing);
  }
  return Array.from(map.values()).sort((a, b) => compareLeaderItems(a, b, 'count'));
}

function aggregateActionLeaders(entries = [], bucketKey = 'companyStats', actionKey = 'addedKeys') {
  const map = new Map();
  for (const entry of entries) {
    for (const item of safeArray(entry?.[bucketKey])) {
      const keys = Array.from(new Set(safeArray(item?.[actionKey])));
      if (keys.length === 0) continue;
      const existing = map.get(item.key) || {
        key: item.key,
        name: item.name,
        url: item.url,
        addedKeys: [],
        updatedKeys: [],
        removedKeys: [],
      };
      existing.addedKeys = Array.from(new Set([...existing.addedKeys, ...safeArray(item.addedKeys)]));
      existing.updatedKeys = Array.from(new Set([...existing.updatedKeys, ...safeArray(item.updatedKeys)]));
      existing.removedKeys = Array.from(new Set([...existing.removedKeys, ...safeArray(item.removedKeys)]));
      map.set(item.key, existing);
    }
  }
  return toLeaderItems(Array.from(map.values()), 'added');
}

function averageSalaries(salaryRows) {
  if (salaryRows.length === 0) return { avgMin: 0, avgMax: 0, avgMid: 0, medianMid: 0 };

  const mids = salaryRows.map((row) => row.midpoint).sort((a, b) => a - b);
  const midIndex = Math.floor(mids.length / 2);
  const medianMid = mids.length % 2 === 0
    ? Math.round((mids[midIndex - 1] + mids[midIndex]) / 2)
    : mids[midIndex];

  const avg = (values) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

  return {
    avgMin: avg(salaryRows.map((row) => row.min)),
    avgMax: avg(salaryRows.map((row) => row.max)),
    avgMid: avg(salaryRows.map((row) => row.midpoint)),
    medianMid,
  };
}

/** Coverage counts every listing; the averages are those of employees, with trainees on their own. */
function summarizeSalaryCoverage(currentJobs = []) {
  const jobs = safeArray(currentJobs);
  const salariesOf = (group) => group.map((job) => getSalaryNumbers(job)).filter(Boolean);
  const employees = salariesOf(jobs.filter((job) => !isTrainingJob(job)));
  const trainees = salariesOf(jobs.filter(isTrainingJob));
  const jobsWithSalary = employees.length + trainees.length;

  return {
    jobsWithSalary,
    coveragePct: jobsWithSalary === 0 ? 0 : Number(((jobsWithSalary / jobs.length) * 100).toFixed(1)),
    ...averageSalaries(employees),
    training: { jobsWithSalary: trainees.length, ...averageSalaries(trainees) },
  };
}

function summarizeReportedSalaryCoverage(currentJobs = []) {
  const salaryRows = safeArray(currentJobs)
    .filter((job) => String(job?.canton || '').toUpperCase() === 'TI' && !isTrainingJob(job))
    .map((job) => reportedAnnualChfSalaryRange(job))
    .filter(Boolean);
  const exactSalaries = salaryRows
    .filter((row) => row.min === row.max)
    .map((row) => row.min)
    .sort((a, b) => a - b);
  const salaryRangeMins = salaryRows.map((row) => row.min).sort((a, b) => a - b);
  const salaryRangeMaxes = salaryRows.map((row) => row.max).sort((a, b) => a - b);

  return {
    salaryRangeCount: salaryRows.length,
    exactSalaryCount: exactSalaries.length,
    medianRangeMin: salaryRangeMins.length ? calculatePercentile(salaryRangeMins, 50) : null,
    medianRangeMax: salaryRangeMaxes.length ? calculatePercentile(salaryRangeMaxes, 50) : null,
    p10: exactSalaries.length ? calculatePercentile(exactSalaries, 10) : null,
    p25: exactSalaries.length ? calculatePercentile(exactSalaries, 25) : null,
    median: exactSalaries.length ? calculatePercentile(exactSalaries, 50) : null,
    p75: exactSalaries.length ? calculatePercentile(exactSalaries, 75) : null,
    p90: exactSalaries.length ? calculatePercentile(exactSalaries, 90) : null,
  };
}

function buildSalaryLeaders(currentJobs = [], projector) {
  const map = new Map();
  for (const job of withoutTrainingRoles(safeArray(currentJobs))) {
    const salary = getSalaryNumbers(job);
    if (!salary) continue;
    const descriptor = projector(job);
    if (!descriptor?.key) continue;
    const current = map.get(descriptor.key) || {
      key: descriptor.key,
      name: descriptor.name,
      url: descriptor.url,
      count: 0,
      totalMin: 0,
      totalMax: 0,
      totalMid: 0,
    };
    current.count += 1;
    current.totalMin += salary.min;
    current.totalMax += salary.max;
    current.totalMid += salary.midpoint;
    map.set(descriptor.key, current);
  }

  const CONFIDENCE_THRESHOLD = 5;
  return Array.from(map.values())
    .map((item) => {
      const avgMin = Math.round(item.totalMin / item.count);
      const avgMid = Math.round(item.totalMid / item.count);
      const weight = Math.min(item.count / CONFIDENCE_THRESHOLD, 1);
      return {
        key: item.key,
        name: item.name,
        url: item.url,
        count: item.count,
        avgMin,
        avgMax: Math.round(item.totalMax / item.count),
        avgMid,
        weightedSalary: Math.round(avgMin + weight * (avgMid - avgMin)),
      };
    })
    .sort((a, b) => b.weightedSalary - a.weightedSalary || b.count - a.count || String(a.name).localeCompare(String(b.name), 'it', { sensitivity: 'base' }));
}

function lastDaysEntries(entries = [], now, days) {
  const today = new Date(`${zurichDate(now)}T00:00:00.000Z`);
  const cutoff = new Date(today);
  cutoff.setUTCDate(cutoff.getUTCDate() - (days - 1));
  return safeArray(entries).filter((entry) => {
    const parsed = new Date(`${entry.date}T00:00:00.000Z`);
    return parsed >= cutoff && parsed <= today;
  });
}

export function buildJobsStatsSummary(currentJobs = [], history = {}, options = {}) {
  const now = options.now || new Date().toISOString();
  const currentDate = zurichDate(now);
  const entries = safeArray(history?.entries).map((entry) => finalizeHistoryEntry(entry, currentDate));
  const todayEntry = entries.find((entry) => entry.date === currentDate) || createHistoryEntry(currentDate, safeArray(currentJobs).length);
  const last7d = lastDaysEntries(entries, now, 7);
  const last30d = lastDaysEntries(entries, now, 30);

  const summarizeAction = (sourceEntries) => ({
    added: sourceEntries.reduce((sum, entry) => sum + Number(entry.added || 0), 0),
    updated: sourceEntries.reduce((sum, entry) => sum + Number(entry.updated || 0), 0),
    removed: sourceEntries.reduce((sum, entry) => sum + Number(entry.removed || 0), 0),
  });
  const salaryCoverage = summarizeSalaryCoverage(currentJobs);

  return {
    generatedAt: new Date(now).toISOString(),
    links: {
      allJobs: JOB_BOARD_AGGREGATE_URL,
    },
    totals: {
      activeJobs: safeArray(currentJobs).length,
      activeCompanies: buildCurrentLeaders(currentJobs, getCompanySummary).length,
      activeLocations: buildCurrentLeaders(currentJobs, getLocationSummary).length,
      todayAdded: Number(todayEntry.added || 0),
      todayUpdated: Number(todayEntry.updated || 0),
      todayRemoved: Number(todayEntry.removed || 0),
      last7d: summarizeAction(last7d),
      last30d: summarizeAction(last30d),
    },
    history: entries.map((entry) => ({
      date: entry.date,
      totalJobs: Number(entry.totalJobs || 0),
      added: Number(entry.added || 0),
      updated: Number(entry.updated || 0),
      removed: Number(entry.removed || 0),
    })),
    leaders: {
      topCompaniesActive: buildCurrentLeaders(currentJobs, getCompanySummary).slice(0, 8),
      topLocationsActive: buildCurrentLeaders(currentJobs, getLocationSummary).slice(0, 8),
      topCompaniesAddedToday: toLeaderItems(todayEntry.companyStats, 'added').filter((item) => item.added > 0).slice(0, 8),
      topCompaniesAdded30d: aggregateActionLeaders(last30d, 'companyStats', 'addedKeys').filter((item) => item.added > 0).slice(0, 8),
      topLocationsAdded30d: aggregateActionLeaders(last30d, 'locationStats', 'addedKeys').filter((item) => item.added > 0).slice(0, 8),
      topTitlesAdded30d: aggregateActionLeaders(last30d, 'titleStats', 'addedKeys').filter((item) => item.added > 0).slice(0, 8),
    },
    salary: {
      coverage: salaryCoverage,
      reportedSalaryData: summarizeReportedSalaryCoverage(currentJobs),
      leaders: {
        topSalaryCompanies: buildSalaryLeaders(currentJobs, getCompanySummary).slice(0, 8),
        topSalaryLocations: buildSalaryLeaders(currentJobs, getLocationSummary).slice(0, 8),
        topSalaryTitles: buildSalaryLeaders(currentJobs, getTitleSummary).slice(0, 8),
      },
    },
  };
}

/**
 * Migrate history titleStats entries from raw (often German/English) titles to
 * Italian locale titles. Entries whose name matches a known raw title are
 * re-keyed; entries that collapse onto the same Italian key are merged.
 */
function migrateHistoryTitleLocale(history, currentJobs) {
  const titleMap = new Map();
  for (const job of safeArray(currentJobs)) {
    const rawTitle = normalizeSpace(job.title || '');
    const itTitle = normalizeSpace(job.titleByLocale?.it || '');
    if (itTitle && rawTitle && itTitle !== rawTitle) {
      titleMap.set(rawTitle, itTitle);
    }
  }
  if (titleMap.size === 0) return;

  for (const entry of safeArray(history.entries)) {
    const stats = safeArray(entry.titleStats);
    if (stats.length === 0) continue;

    const groups = new Map();
    for (const item of stats) {
      const itName = titleMap.get(item.name) || item.name;
      const itKey = slugifyTerm(itName) || item.key || '';
      const group = groups.get(itKey) || [];
      group.push({ item, itName });
      groups.set(itKey, group);
    }

    const actionCount = (item, action) => Math.max(
      safeArray(item?.[`${action}Keys`]).length,
      Number.isFinite(Number(item?.[`${action}Count`]))
        ? Math.max(0, Number(item[`${action}Count`]))
        : 0,
    );
    const hasUnrecoverableCount = (item, action) => (
      actionCount(item, action) > safeArray(item?.[`${action}Keys`]).length
    );
    const hasUnprovenTitleIdentity = (item) => safeArray(item?.addedKeys).length === 0
      && ['updated', 'removed'].some((action) => actionCount(item, action) > 0);
    const canMergeGroup = (group) => ['updated', 'removed'].every((action) => {
      const activeItems = group.filter(({ item }) => actionCount(item, action) > 0);
      return activeItems.length < 2
        || activeItems.every(({ item }) => !hasUnrecoverableCount(item, action));
    });

    // A compacted count has no job keys with which to prove whether two raw
    // titles contributed the same actions. Keep those rows under their
    // original identities instead of choosing max (loss) or sum (duplicates).
    const preservedGroups = new Set(
      [...groups.entries()]
        .filter(([, group]) => !canMergeGroup(group)
          || group.some(({ item }) => hasUnprovenTitleIdentity(item)))
        .map(([key]) => key),
    );

    // A preserved raw key can collide with another group's localized key.
    // Keep that group raw too, and repeat until every emitted key is unique.
    let expanded;
    do {
      expanded = false;
      const preservedKeys = new Set();
      for (const key of preservedGroups) {
        for (const { item } of groups.get(key) || []) {
          const originalKey = String(item?.key || '');
          if (originalKey) preservedKeys.add(originalKey);
        }
      }
      for (const [key, group] of groups) {
        if (!preservedGroups.has(key) && preservedKeys.has(String(key))) {
          preservedGroups.add(key);
          expanded = true;
        }
      }
    } while (expanded);

    const migrated = [];
    for (const [itKey, group] of groups) {
      if (preservedGroups.has(itKey)) {
        migrated.push(...group.map(({ item }) => ({ ...item })));
        continue;
      }

      const first = group[0];
      const merged = {
        ...first.item,
        key: itKey,
        name: first.itName,
        url: `${JOB_BOARD_AGGREGATE_URL}/ricerca-${itKey}`,
        addedKeys: [],
        updatedKeys: [],
        removedKeys: [],
      };
      let updatedCount = 0;
      let removedCount = 0;
      for (const { item } of group) {
        merged.addedKeys = Array.from(new Set([...merged.addedKeys, ...safeArray(item?.addedKeys)]));
        merged.updatedKeys = Array.from(new Set([...merged.updatedKeys, ...safeArray(item?.updatedKeys)]));
        merged.removedKeys = Array.from(new Set([...merged.removedKeys, ...safeArray(item?.removedKeys)]));
        updatedCount = Math.max(updatedCount, actionCount(item, 'updated'));
        removedCount = Math.max(removedCount, actionCount(item, 'removed'));
      }
      if (updatedCount > 0) merged.updatedCount = Math.max(updatedCount, merged.updatedKeys.length);
      else delete merged.updatedCount;
      if (removedCount > 0) merged.removedCount = Math.max(removedCount, merged.removedKeys.length);
      else delete merged.removedCount;
      migrated.push(merged);
    }
    entry.titleStats = migrated;
  }
}

export function buildJobsStatsArtifacts(options = {}) {
  const previousJobs = safeArray(options.previousJobs);
  const currentJobs = safeArray(options.currentJobs);
  const existingHistory = options.existingHistory || {};
  const now = options.now || new Date().toISOString();
  const diff = computeJobDiff(previousJobs, currentJobs);
  const history = updateJobsStatsHistory(existingHistory, diff, currentJobs, {
    now,
    historyLimit: options.historyLimit || HISTORY_LIMIT,
  });
  migrateHistoryTitleLocale(history, currentJobs);
  const summary = buildJobsStatsSummary(currentJobs, history, { now });
  const ticino = currentJobs.filter((job) => String(job?.canton || '').toUpperCase() === 'TI');
  const { generatedAt, totals, leaders, salary } = buildJobsStatsSummary(ticino, {}, { now });
  const byCanton = {
    TI: {
      generatedAt,
      totals: { activeJobs: totals.activeJobs, activeLocations: totals.activeLocations },
      leaders: {
        topCompaniesActive: leaders.topCompaniesActive,
        topLocationsActive: leaders.topLocationsActive,
        topTitlesActive: buildCurrentLeaders(ticino, getTitleSummary).slice(0, 8),
      },
      salary,
      declaredCount: ticino.filter((job) => job.salarySource === 'reported' && getSalaryNumbers(job)).length,
      estimatedCount: ticino.filter((job) => job.salarySource === 'estimated' && getSalaryNumbers(job)).length,
    },
  };
  return { diff, history, summary: { ...summary, byCanton } };
}
