/**
 * Queue policy for TRACE.
 *
 * Direct careers URLs and employer domains are observed leads, so they outrank
 * name-only guesses. Recent SECO listings come next, but old ad counts do not
 * remain a permanent priority signal. The 5:3:2:1 queue weights reserve about
 * 9% of a full batch for fallback candidates (no current direct URL, domain, or
 * recent SECO evidence); empty buckets donate their share to buckets with work.
 *
 * Inside a bucket the order is the shared value score: expected vacancies x
 * canton x freshness x measured source yield. A missing signal is neutral, and
 * one slot in five serves waiting candidates from uncovered cantons or the
 * longest-waiting candidates, source by source,
 * so a low score delays a candidate without excluding it.
 *
 * Lanes sit on top of the buckets. A: the site is known, only the careers page
 * is missing. B: the employer still has to be resolved to a domain. C: TRACE
 * already tried and the cooldown is over. C holds at most one slot for every
 * four of A and B, because a repeated attempt settles far fewer candidates than
 * a first one. When A and B run out the remaining slots stay free.
 */

import { hasUntriedEmailDomainHint } from './candidate-store.mjs';
import {
  candidateCanton,
  candidateValue,
  PROSPECTOR_CANTON_ORDER,
  compareValuePriority,
  hasRecentSecoDemand,
  isDirectRecentSeco,
  isFrontierCanton,
  restQuotaSlots,
  selectWithRestCantonQuota,
  SECO_RECENT_DAYS,
} from './coverage-priority.mjs';
import { registrableDomain } from './registrable.mjs';
import { sourceKinds, sourceWeightFor } from './source-yield.mjs';

export const TRACE_SECO_FRESHNESS_DAYS = SECO_RECENT_DAYS;
export const TRACE_LIMIT_MAX = 1200;
/**
 * Expected vacancies of a candidate whose inventory nobody has counted (OSM,
 * Zefix, web). One is the median SECO `adCount` in the queue on 2026-12-23.
 */
export const TRACE_UNKNOWN_VACANCIES = 1;
/** The third slot of every five in a bucket is an aged one. */
export const TRACE_AGED_EVERY = 5;
const TRACE_AGED_SLOT = 3;
export const TRACE_LANES = Object.freeze(['A', 'B', 'C']);
/** Lane C invariant: 4 x C <= A + B, for the batch and for each of its prefixes. */
export const TRACE_FIRST_ATTEMPTS_PER_RETRY = 4;
export { hasRecentSecoDemand };
const TRACE_BUCKETS = Object.freeze([
  { key: 'careersUrl', weight: 5, matches: (candidate) => Boolean(candidate?.careersUrl) },
  { key: 'domain', weight: 3, matches: (candidate) => hasDomainLead(candidate) },
  { key: 'recentSeco', weight: 2, matches: (candidate, now) => hasRecentSecoDemand(candidate, now) },
  { key: 'fallback', weight: 1, matches: () => true },
]);

function hasDomainLead(candidate) {
  return Boolean(candidate?.domain) || hasUntriedEmailDomainHint(candidate);
}

/**
 * Every field here is written by a TRACE verdict or by a requeue of one. The
 * requeues clear `traceRetryAt` to null, so the presence of the field counts.
 */
function hasTraceHistory(candidate) {
  return Number(candidate?.traceAttempts) > 0
    || Boolean(candidate?.traceLastAttemptAt || candidate?.noCareersVerdictAt)
    || typeof candidate?.traceRetryable === 'boolean'
    || candidate?.traceRetryAt !== undefined;
}

/** The only lane of a candidate; the site test is the one `traceCandidate` applies. */
export function traceLane(candidate) {
  if (hasTraceHistory(candidate)) return 'C';
  return candidate?.careersUrl || (candidate?.domain && registrableDomain(candidate.domain)) ? 'A' : 'B';
}

/** Parse a user-supplied budget before it reaches the queue allocator. */
export function parseTraceLimit(rawValue, fallback = 40) {
  const raw = rawValue === undefined ? String(fallback) : String(rawValue);
  if (!/^\d+$/.test(raw)) {
    throw new Error(`--limit must be an integer between 0 and ${TRACE_LIMIT_MAX}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > TRACE_LIMIT_MAX) {
    throw new Error(`--limit must be an integer between 0 and ${TRACE_LIMIT_MAX}`);
  }
  return value;
}

/**
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @param {number} [now]
 * @param {(candidate: Record<string, any>) => number} [scoreOf]
 * @returns {number}
 */
export function compareTraceCandidates(a, b, now = Date.now(), scoreOf = (candidate) => traceValue(candidate, now).score) {
  return compareValuePriority(a, b, now, (left, right) => compareTraceEvidence(left, right, now), scoreOf);
}

/** The shared score with the two TRACE inputs: neutral inventory and source yield. */
export function traceValue(candidate, now = Date.now(), sourceYields = {}) {
  return candidateValue(candidate, now, {
    unknownCount: TRACE_UNKNOWN_VACANCIES,
    sourceWeight: sourceWeightFor(candidate, sourceYields),
  });
}

function compareTraceEvidence(a, b, now) {
  const directCareers = Number(Boolean(b?.careersUrl)) - Number(Boolean(a?.careersUrl));
  if (directCareers) return directCareers;

  const resolved = Number(hasDomainLead(b)) - Number(hasDomainLead(a));
  if (resolved) return resolved;

  const recentDemand = Number(hasRecentSecoDemand(b, now)) - Number(hasRecentSecoDemand(a, now));
  if (recentDemand) return recentDemand;

  if (hasRecentSecoDemand(a, now) && hasRecentSecoDemand(b, now)) {
    const fresh = String(b.sourceSeenAt.seco).localeCompare(String(a.sourceSeenAt.seco));
    if (fresh) return fresh;
    const ads = Number(b.adCount || 0) - Number(a.adCount || 0);
    if (ads) return ads;
  }

  const seen = String(a?.firstSeenAt || a?.updatedAt || '').localeCompare(
    String(b?.firstSeenAt || b?.updatedAt || ''),
  );
  return seen || String(a?.key || '').localeCompare(String(b?.key || ''));
}

/** Waiting time restarts at every attempt, so a retried candidate goes to the back. */
function waitingSince(candidate) {
  return String(candidate?.traceLastAttemptAt || candidate?.firstSeenAt || candidate?.updatedAt || '');
}

function compareWaiting(a, b) {
  return waitingSince(a).localeCompare(waitingSince(b))
    || String(a?.key || '').localeCompare(String(b?.key || ''));
}

/**
 * Give one of every five aged picks to source rotation. Stagger that pick by
 * day so even a single-slot bucket serves both policies over successive runs.
 * Start at a different source each time that single slot serves rotation.
 */
function agedPicker(candidates, now) {
  const ordered = [...candidates].sort(compareWaiting);
  const queues = new Map();
  const cantonOldest = new Map();
  for (const candidate of ordered) {
    const source = sourceKinds(candidate)[0] || '';
    if (!queues.has(source)) queues.set(source, []);
    queues.get(source).push(candidate);
    const canton = candidateCanton(candidate);
    if (PROSPECTOR_CANTON_ORDER.includes(canton) && !cantonOldest.has(canton) && Date.parse(waitingSince(candidate)) <= now) {
      cantonOldest.set(canton, candidate);
    }
  }
  const rotation = [...queues.keys()].sort().map((source) => queues.get(source));
  const day = Math.floor(now / 86_400_000);
  let agedTurn = day;
  let turn = Math.floor(day / TRACE_AGED_EVERY);
  return (taken, coveredCantons) => {
    const tryCoverage = agedTurn++ % TRACE_AGED_EVERY !== 0;
    if (tryCoverage) {
      for (const [canton, candidate] of cantonOldest) {
        if (!coveredCantons.has(canton)) return candidate;
      }
    }
    for (let tried = 0; tried < rotation.length; tried += 1) {
      const queue = rotation[turn % rotation.length];
      turn += 1;
      while (queue.length && taken.has(queue[0])) queue.shift();
      if (queue.length) return queue.shift();
    }
    return null;
  };
}

function selectTracePool(candidates, max, now, compare) {
  const nonDirectRecent = candidates.filter((candidate) => !isDirectRecentSeco(candidate, now));
  // Fresh SECO demand goes first, but it cannot take the whole pool.
  const protectedSlots = Math.min(nonDirectRecent.length, Math.floor(max / TRACE_AGED_EVERY));
  const directRecent = candidates
    .filter((candidate) => isDirectRecentSeco(candidate, now))
    .sort(compare)
    .slice(0, max - protectedSlots);

  const buckets = Object.fromEntries(TRACE_BUCKETS.map(({ key }) => [key, []]));
  for (const candidate of nonDirectRecent) {
    const bucket = TRACE_BUCKETS.find(({ matches }) => matches(candidate, now));
    buckets[bucket.key].push(candidate);
  }
  const nextAged = {};
  for (const { key } of TRACE_BUCKETS) {
    buckets[key].sort(compare);
    nextAged[key] = agedPicker(buckets[key], now);
  }

  const selectedCounts = Object.fromEntries(TRACE_BUCKETS.map(({ key }) => [key, 0]));
  const nextRanked = Object.fromEntries(TRACE_BUCKETS.map(({ key }) => [key, 0]));
  const selected = new Set();
  const coveredCantons = new Set(directRecent.map(candidateCanton));
  const slots = Math.min(max - directRecent.length, nonDirectRecent.length);
  while (selected.size < slots) {
    const available = TRACE_BUCKETS.filter(({ key }) => selectedCounts[key] < buckets[key].length);
    available.sort((a, b) => {
      const aNextShare = (selectedCounts[a.key] + 1) / a.weight;
      const bNextShare = (selectedCounts[b.key] + 1) / b.weight;
      return aNextShare - bNextShare
        || TRACE_BUCKETS.indexOf(a) - TRACE_BUCKETS.indexOf(b);
    });
    const { key } = available[0];
    selectedCounts[key] += 1;
    let candidate;
    if (selectedCounts[key] % TRACE_AGED_EVERY === TRACE_AGED_SLOT) {
      candidate = nextAged[key](selected, coveredCantons);
    } else {
      while (selected.has(buckets[key][nextRanked[key]])) nextRanked[key] += 1;
      candidate = buckets[key][nextRanked[key]];
    }
    selected.add(candidate);
    coveredCantons.add(candidateCanton(candidate));
  }
  return [...directRecent, ...selected];
}

/**
 * One retry after every four first attempts. Downstream budgets that follow the
 * queue order (registry lookups, tenant prepass, Places) then reach every lane.
 */
function interleaveRetries(first, retries) {
  const queue = [];
  let next = 0;
  first.forEach((candidate, index) => {
    queue.push(candidate);
    if ((index + 1) % TRACE_FIRST_ATTEMPTS_PER_RETRY === 0 && next < retries.length) queue.push(retries[next++]);
  });
  return queue;
}

/**
 * @param {Record<string, any>[]} candidates
 * @param {number} limit
 * @param {number} [now]
 * @param {Record<string, { weight: number }>} [sourceYields] neutral when omitted
 * @returns {Record<string, any>[]}
 */
export function prioritizeTraceCandidates(candidates, limit, now = Date.now(), sourceYields = {}) {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : candidates.length;
  if (!max) return [];

  const scores = new Map(candidates.map((candidate) => [candidate, traceValue(candidate, now, sourceYields).score]));
  const compare = (a, b) => compareTraceCandidates(a, b, now, (candidate) => scores.get(candidate));
  const select = (pool, total, reserved = []) => selectWithRestCantonQuota(pool, total, {
    compare,
    reserved,
    selectPool: (items, budget) => selectTracePool(items, budget, now, compare),
  });

  const retryPool = candidates.filter(hasTraceHistory);
  const firstPool = candidates.filter((candidate) => !hasTraceHistory(candidate));
  const retrySlots = Math.min(
    retryPool.length,
    Math.floor(max / (TRACE_FIRST_ATTEMPTS_PER_RETRY + 1)),
    Math.floor(firstPool.length / TRACE_FIRST_ATTEMPTS_PER_RETRY),
  );
  const total = retrySlots + Math.min(firstPool.length, max - retrySlots);
  let retries = select(retryPool, retrySlots);
  const first = select(firstPool, total, retries);
  // First attempts can lack other-canton candidates: retries then cover what
  // they can of that quota inside their own cap.
  if (restQuotaDeficit(candidates, [...first, ...retries])) retries = select(retryPool, total, first);
  return interleaveRetries(first, retries);
}

/** Slots missing from the quota reserved to the cantons outside the frontier. */
function restQuotaDeficit(due, selected) {
  const restCount = (items) => items.filter((candidate) => !isFrontierCanton(candidate)).length;
  return Math.max(0, restQuotaSlots(selected.length, restCount(due)) - restCount(selected));
}

/**
 * Distribution of one TRACE batch. `starved` lists the sources and cantons
 * left without a slot although their share of the queue is worth at least one.
 * `freeSlots` counts the slots the retry cap left empty with candidates waiting.
 */
export function summarizeTraceSelection(due, selected, limit = selected.length) {
  const chosen = new Set(selected.map(({ key }) => key));
  const summary = {
    due: due.length,
    selected: selected.length,
    freeSlots: Math.max(0, Math.min(limit, due.length) - selected.length),
    restQuotaDeficit: restQuotaDeficit(due, selected),
    knownVacancies: 0,
    lanes: Object.fromEntries(TRACE_LANES.map((lane) => [lane, { due: 0, selected: 0 }])),
    sources: {},
    cantons: {},
    starved: [],
  };
  for (const candidate of due) {
    const taken = chosen.has(candidate.key);
    if (taken) summary.knownVacancies += candidateValue(candidate).count;
    for (const [group, names] of [
      ['lanes', [traceLane(candidate)]],
      ['sources', sourceKinds(candidate)],
      ['cantons', [candidateCanton(candidate) || 'unknown']],
    ]) {
      for (const name of names) {
        const entry = (summary[group][name] ??= { due: 0, selected: 0 });
        entry.due += 1;
        if (taken) entry.selected += 1;
      }
    }
  }
  for (const group of ['sources', 'cantons']) {
    for (const [name, entry] of Object.entries(summary[group])) {
      if (!entry.selected && entry.due * selected.length >= due.length) summary.starved.push(name);
    }
  }
  return summary;
}

/**
 * Outcome of each lane. `lanes`, `results` and `durations` follow the queue
 * order; a missing result is an attempt that threw.
 *
 * @param {string[]} lanes
 * @param {(Record<string, any>|null)[]} results
 * @param {number[]} durations milliseconds
 */
export function summarizeLaneOutcomes(lanes, results, durations = []) {
  const summary = Object.fromEntries(TRACE_LANES.map((lane) => [lane, {
    attempted: 0, traced: 0, retry: 0, dead: 0, failed: 0, durationMs: 0, reasons: {},
  }]));
  lanes.forEach((lane, index) => {
    const entry = summary[lane];
    const result = results[index];
    entry.attempted += 1;
    entry.durationMs += Math.round(durations[index] || 0);
    if (!result) entry.failed += 1;
    else if (result.verdict === 'retry' || result.verdict === 'dead') {
      entry[result.verdict] += 1;
      entry.reasons[result.reason] = (entry.reasons[result.reason] || 0) + 1;
    } else entry.traced += 1;
  });
  return summary;
}
