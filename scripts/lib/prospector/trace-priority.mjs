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
 * one slot in five goes to the longest-waiting candidates, source by source,
 * so a low score delays a candidate without excluding it.
 */

import { hasUntriedEmailDomainHint } from './candidate-store.mjs';
import {
  candidateCanton,
  candidateValue,
  compareValuePriority,
  hasRecentSecoDemand,
  isDirectRecentSeco,
  selectWithRestCantonQuota,
  SECO_RECENT_DAYS,
} from './coverage-priority.mjs';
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

/**
 * Pick the oldest candidates of each source in turn. The first source changes
 * daily, so a bucket with a single aged slot still serves all of them.
 */
function agedPicker(candidates, now) {
  const queues = new Map();
  for (const candidate of candidates) {
    const source = sourceKinds(candidate)[0] || '';
    if (!queues.has(source)) queues.set(source, []);
    queues.get(source).push(candidate);
  }
  const rotation = [...queues.keys()].sort().map((source) => queues.get(source)
    .sort((a, b) => waitingSince(a).localeCompare(waitingSince(b))
      || String(a?.key || '').localeCompare(String(b?.key || ''))));
  let turn = Math.floor(now / 86_400_000);
  return (taken) => {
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
    if (selectedCounts[key] % TRACE_AGED_EVERY === TRACE_AGED_SLOT) {
      selected.add(nextAged[key](selected));
      continue;
    }
    while (selected.has(buckets[key][nextRanked[key]])) nextRanked[key] += 1;
    selected.add(buckets[key][nextRanked[key]]);
  }
  return [...directRecent, ...selected];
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
  return selectWithRestCantonQuota(candidates, max, {
    compare,
    selectPool: (pool, budget) => selectTracePool(pool, budget, now, compare),
  });
}

/**
 * Distribution of one TRACE batch. `starved` lists the sources and cantons
 * left without a slot although their share of the queue is worth at least one.
 */
export function summarizeTraceSelection(due, selected) {
  const chosen = new Set(selected.map(({ key }) => key));
  const summary = { due: due.length, selected: selected.length, knownVacancies: 0, sources: {}, cantons: {}, starved: [] };
  for (const candidate of due) {
    const taken = chosen.has(candidate.key);
    if (taken) summary.knownVacancies += candidateValue(candidate).count;
    for (const [group, names] of [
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
