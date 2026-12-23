import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const unknown = { category: 'unknown', httpStatus: null };

/** L'attempt in corso: `politeFetch` lo legge, senza passarlo di mano in mano. */
export const attemptContext = new AsyncLocalStorage();
const elapsed = (start) => Math.max(0, Math.round(performance.now() - start));

export function attemptFetchOutcome(response) {
  if (response?.malformedResponse || response?.unobservedFailure) return unknown;
  if (response?.policyBlocked || response?.blockedByRobots) {
    return { category: 'policy_blocked', httpStatus: null };
  }
  const status = response?.status;
  if (Number.isInteger(status) && status >= 400 && status < 600) {
    const category = status === 429 ? 'rate_limited'
      : status >= 500 ? 'http_server_error'
        : (status === 401 || status === 403) ? 'http_refused' : 'http_client_error';
    return { category, httpStatus: status };
  }
  if (status === 0 && response?.transportError) {
    return { category: 'transport_error', httpStatus: null };
  }
  return unknown;
}

export function traceAttemptOutcome(result) {
  const trail = result?.trail;
  if (result?.verdict === 'traced' || result?.verdict === 'application_tenant'
    || result?.verdict === 'discovery_tenant') {
    const status = trail?.failureStatuses?.findLast((value) => Number.isInteger(value) && value >= 200 && value < 300);
    return { category: 'success', httpStatus: status ?? null };
  }
  const rejected = trail?.rejectedHosts?.find((host) => host.blockedByRobots || host.policyBlocked);
  if (rejected) return attemptFetchOutcome(rejected);
  const statuses = trail?.reachable ? trail.rejectedHosts?.map((host) => host.failureStatus) : trail?.failureStatuses;
  const status = statuses?.findLast((value) => Number.isInteger(value) && value >= 400 && value < 600);
  return attemptFetchOutcome({ status });
}

export function createAttemptObserver(phase, append, { dryRun = false } = {}) {
  return async function observe(work, classify, startEntry = {}) {
    if (dryRun) return work();
    const attemptId = randomUUID();
    const identity = { phase, attemptId };
    const started = performance.now();
    let fetchMs = 0;
    let fetchCount = 0;
    let outcome = unknown;
    const attempt = {
      async measureFetch(fetchPage) {
        const start = performance.now();
        // Fuori dal contesto: la richiesta misurata qui non va contata due volte.
        try { return await attemptContext.exit(fetchPage); } finally {
          fetchCount++;
          fetchMs += performance.now() - start;
        }
      },
      observeSuccess(response) {
        const status = response?.status;
        outcome = {
          category: 'success',
          httpStatus: Number.isInteger(status) && status >= 200 && status < 300 ? status : null,
        };
      },
      observeFailure(response) {
        outcome = attemptFetchOutcome(response);
      },
    };

    append({ eventType: 'p9_attempt_started', ...startEntry, ...identity, at: new Date().toISOString() });
    try {
      const result = await attemptContext.run(attempt, () => work(attempt));
      if (outcome.category !== 'success') outcome = classify?.(result) ?? outcome;
      return result;
    } catch (error) {
      outcome = unknown;
      throw error;
    } finally {
      append({
        eventType: 'p9_attempt_finished',
        ...identity,
        at: new Date().toISOString(),
        category: outcome.category,
        httpStatus: outcome.httpStatus,
        durationMs: elapsed(started),
        politeFetchMs: fetchCount ? Math.round(fetchMs) : null,
        politeFetchCount: fetchCount,
        networkMs: null,
        waitMs: null,
        browserMs: null,
      });
    }
  };
}

export function summarizeAttempts(events) {
  const starts = new Set();
  const finishes = new Map();
  for (const event of events) {
    if (!event.attemptId) continue;
    const key = `${event.phase}:${event.attemptId}`;
    if (event.eventType === 'p9_attempt_started' || event.eventType === 'synthesis_attempt_started') starts.add(key);
    if (event.eventType === 'p9_attempt_finished') finishes.set(key, event);
  }
  const summary = { started: starts.size, finished: 0, unfinished: 0, unknown: 0, politeFetchMeasured: 0 };
  for (const key of starts) {
    const finish = finishes.get(key);
    if (!finish) {
      summary.unfinished++;
      continue;
    }
    summary.finished++;
    if (finish.category === 'unknown') summary.unknown++;
    if (finish.politeFetchCount > 0) summary.politeFetchMeasured++;
  }
  return summary;
}
