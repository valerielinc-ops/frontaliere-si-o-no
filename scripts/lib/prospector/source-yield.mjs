/**
 * Measured reliability of each discovery source, for the TRACE value score.
 *
 * Yield = candidates that reached `validated` (or later) after their first
 * recorded TRACE attempt, over all candidates attempted. Ledger events carry
 * no source, so they are joined by key to the candidate's current `sources`;
 * a candidate seen by two sources counts for both.
 */
import fs from 'node:fs';
import { resolveCandidateKey } from './candidate-store.mjs';
import { LEDGER_PATH } from './config.mjs';

const DAY_MS = 86_400_000;
/** Younger attempts are left out: many have not had time to be validated. */
export const SOURCE_YIELD_MATURITY_DAYS = 14;
/** Below this many mature attempts a source keeps the neutral weight. */
export const SOURCE_YIELD_MIN_SAMPLE = 300;
export const NEUTRAL_SOURCE_WEIGHT = 1;
/** The floor keeps a source with no validated crawler in the ranking. */
export const SOURCE_WEIGHT_RANGE = Object.freeze({ min: 0.5, max: 1.5 });

const VALIDATED_OR_LATER = new Set(['validated', 'promoted', 'promoting', 'awaiting_first_crawl', 'production']);

/** `tenant:<platform>` entries are one source family. */
export function sourceKinds(candidate) {
  const sources = Array.isArray(candidate?.sources) ? candidate.sources : [];
  return [...new Set(sources.map((source) => String(source).split(':')[0]).filter(Boolean))];
}

function isTraceAttempt(event) {
  // The ledger records deferred attempts as `candidate_attempt` and conclusive
  // ones as a transition out of `new`: both are needed for the denominator.
  return event.phase === 'trace' && (event.eventType === 'candidate_attempt'
    || (event.eventType === 'candidate_transition' && event.from === 'new'));
}

/**
 * @param {Iterable<Record<string, any>>} events ledger events, oldest first
 * @param {{ candidates: Record<string, any>, candidateAliases?: Record<string, string> }} store
 * @param {number} [now]
 * @returns {Record<string, { attempted: number, validated: number, weight: number }>}
 */
export function measureSourceYields(events, store, now = Date.now()) {
  const firstAttemptAt = new Map();
  const validated = new Set();
  for (const event of events) {
    if (!event?.key) continue;
    const attempt = isTraceAttempt(event);
    const success = event.eventType === 'candidate_transition' && VALIDATED_OR_LATER.has(event.to);
    if (!attempt && !success) continue;
    const key = resolveCandidateKey(store, event.key);
    const at = Date.parse(event.at);
    if (attempt && Number.isFinite(at) && !firstAttemptAt.has(key)) firstAttemptAt.set(key, at);
    if (success && firstAttemptAt.has(key)) validated.add(key);
  }

  const yields = {};
  let attempted = 0;
  let succeeded = 0;
  for (const [key, at] of firstAttemptAt) {
    const candidate = store.candidates[key];
    if (!candidate || now - at < SOURCE_YIELD_MATURITY_DAYS * DAY_MS) continue;
    const success = Number(validated.has(key));
    attempted += 1;
    succeeded += success;
    for (const source of sourceKinds(candidate)) {
      const entry = (yields[source] ??= { attempted: 0, validated: 0, weight: NEUTRAL_SOURCE_WEIGHT });
      entry.attempted += 1;
      entry.validated += success;
    }
  }
  if (!succeeded) return yields;
  const average = succeeded / attempted;
  for (const entry of Object.values(yields)) {
    if (entry.attempted < SOURCE_YIELD_MIN_SAMPLE) continue;
    const ratio = entry.validated / entry.attempted / average;
    entry.weight = Math.min(SOURCE_WEIGHT_RANGE.max, Math.max(SOURCE_WEIGHT_RANGE.min, ratio));
  }
  return yields;
}

/** Best measured source wins; no source or no measurement is neutral. */
export function sourceWeightFor(candidate, yields = {}) {
  const weights = sourceKinds(candidate).map((source) => yields[source]?.weight ?? NEUTRAL_SOURCE_WEIGHT);
  return weights.length ? Math.max(...weights) : NEUTRAL_SOURCE_WEIGHT;
}

/** An unreadable ledger leaves every source neutral: TRACE must still run. */
export function loadSourceYields(store, { file = LEDGER_PATH, now = Date.now() } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    console.warn(`::warning::TRACE: ledger non leggibile (${error.code || error.message}), affidabilità delle fonti neutra`);
    return {};
  }
  const events = [];
  let malformed = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { events.push(JSON.parse(line)); } catch { malformed += 1; }
  }
  if (malformed) console.warn(`::warning::TRACE: ${malformed} righe del ledger non leggibili, escluse dalla resa per fonte`);
  return measureSourceYields(events, store, now);
}
