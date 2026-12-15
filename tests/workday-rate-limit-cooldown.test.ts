import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isRetryBudgetExhausted } from '../scripts/lib/transient-fetch.mjs';

vi.mock('../scripts/lib/stealth-browser.mjs', () => ({
  chromeUserAgent: () => 'Mozilla/5.0 Chrome/140.0.0.0',
  isStealthBrowser: () => false,
  launchStealthOrChromium: vi.fn().mockRejectedValue(new Error('browser unavailable in test')),
}));

import {
  createWorkdayRequestContext,
  resetWorkdayImplicitRateLimitStateForTests,
  WorkdayRateLimitCooldownError,
  WorkdayRateLimitError,
  WorkdayRetryableHttpCooldownError,
  shouldPropagateWorkdayFetchError,
} from '../scripts/lib/ats-clients/workday-client.mjs';
import {
  WORKDAY_COOLDOWN_CAP_MS,
  WORKDAY_RETRY_AFTER_CAP_MS,
  hydrateWorkdayCooldown,
  hydrateWorkdayRetryableHttpCooldown,
  isWorkdayRetryableHttpStatus,
  nextWorkdayCooldownRecord,
  nextWorkdayRetryableHttpCooldownRecord,
  normalizeWorkdayRetryableHttpCooldownRecord,
  resetWorkdayCooldownRegistryForTests,
  workdayCooldownDelayMs,
  workdayCooldownSummaryField,
  workdayRetryableHttpCooldownSummaryField,
  workdayRetryableHttpCooldownDelayMs,
} from '../scripts/lib/workday-rate-limit-cooldown.mjs';
import { workdayCooldownAbortKind } from '../scripts/lib/crawler-fetch-outcome.mjs';
import {
  buildAggregateIssue,
  nextCrawlerState,
} from '../scripts/check-crawler-health.mjs';
import {
  buildCrawlerAggregateFailureGateShellBody,
  buildCrawlerAggregateShellBody,
} from '../scripts/generate-crawler-group-workflows.mjs';

const HOUR = 60 * 60 * 1000;
const API_BASE = 'https://alcon.wd5.myworkdayjobs.com/wday/cxs/alcon/careers_alcon';
const TENANT = API_BASE;
const T0 = Date.parse('2026-11-28T00:00:00.000Z');

type Record = ReturnType<typeof workdayCooldownSummaryField>;
type RetryableHttpRecord = ReturnType<typeof workdayRetryableHttpCooldownSummaryField>;

/** One crawler process: hydrate the previous summary field, make one request. */
async function runOnce(
  previous: Record,
  nowMs: number,
  fetchImpl: () => Promise<Response>,
  previousRetryableHttp: RetryableHttpRecord = null,
) {
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  hydrateWorkdayCooldown(previous, nowMs);
  hydrateWorkdayRetryableHttpCooldown(previousRetryableHttp, nowMs);
  const attemptsAt: number[] = [];
  const fetchMock = vi.fn(() => {
    attemptsAt.push(nowMs);
    return fetchImpl();
  });
  const cooldownSleep = vi.fn(async (ms: number) => { nowMs += ms; });
  vi.stubGlobal('fetch', fetchMock);
  const relayFallback = vi.fn().mockResolvedValue({ status: 429, text: '', upstream: true });
  const context = createWorkdayRequestContext(API_BASE, {
    relayFallback,
    browserFallback: null,
    fallbackCooldownMs: 0,
    egressStateDir: null,
    relayBackoffMs: 0,
    relaySleep: async () => {},
    cooldownNow: () => nowMs,
    cooldownSleep,
  } as never);
  let error: unknown = null;
  let data: unknown = null;
  try {
    data = await context.request(`${API_BASE}/jobs`, { method: 'POST', body: '{}', retries: 0, retryBaseMs: 0 });
  } catch (err) {
    error = err;
  } finally {
    await context.close();
  }
  return {
    error,
    data,
    attemptsAt,
    cooldownSleeps: cooldownSleep.mock.calls.flat(),
    requests: fetchMock.mock.calls.length + relayFallback.mock.calls.length,
    field: workdayCooldownSummaryField(nowMs),
    retryableHttpField: workdayRetryableHttpCooldownSummaryField(nowMs),
  };
}

const tooMany = async () => new Response('', { status: 429 });
const ok = async () => new Response(JSON.stringify({ total: 0, jobPostings: [] }), { status: 200 });

beforeEach(() => {
  vi.stubEnv('JOBS_CRAWLER_RETRIES', '0');
  vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
});

afterEach(() => {
  resetWorkdayCooldownRegistryForTests();
  resetWorkdayImplicitRateLimitStateForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Workday cross-run cooldown (#20279)', () => {
  it('grows local backoff to 7 days and caps a longer Retry-After at 24 h', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => workdayCooldownDelayMs(n) / HOUR)).toEqual([6, 12, 24, 48, 96, 168, 168]);
    expect(workdayCooldownDelayMs(1, 10 * HOUR) / HOUR).toBe(10);
    expect(workdayCooldownDelayMs(1, 2 * 60 * 1000) / HOUR).toBe(6);
    expect(workdayCooldownDelayMs(1, 90 * HOUR)).toBe(WORKDAY_RETRY_AFTER_CAP_MS);
    expect(workdayCooldownDelayMs(6)).toBe(WORKDAY_COOLDOWN_CAP_MS);
  });

  it('a tenant answering 429 on the first request enters a 6 h cooldown', async () => {
    const run = await runOnce(null, T0, tooMany);

    expect(run.error).toBeInstanceOf(WorkdayRateLimitError);
    expect(run.error).not.toBeInstanceOf(WorkdayRateLimitCooldownError);
    expect(run.field).toMatchObject({
      tenant: TENANT,
      firstRateLimitedAt: new Date(T0).toISOString(),
      lastRateLimitedAt: new Date(T0).toISOString(),
      consecutiveRuns: 1,
      nextAttemptAfter: new Date(T0 + 6 * HOUR).toISOString(),
      outcome: 'rate-limited',
    });
  });

  it('uses a bounded HTTP-status-aware cooldown after retryable non-429 responses exhaust retries', async () => {
    expect([1, 2, 3, 4, 9].map((n) => workdayRetryableHttpCooldownDelayMs(n) / HOUR))
      .toEqual([1, 2, 4, 8, 24]);
    expect(workdayRetryableHttpCooldownDelayMs(1, 3 * HOUR)).toBe(3 * HOUR);

    const retryable503 = async () => new Response('upstream unavailable', {
      status: 503,
      headers: { 'Retry-After': '300' },
    });
    const first = await runOnce(null, T0, retryable503);

    expect(first.error).toMatchObject({ status: 503, statusCode: 503, retryExhausted: true });
    expect(first.error).not.toBeInstanceOf(WorkdayRateLimitError);
    expect(first.field).toBeNull();
    expect(first.retryableHttpField).toMatchObject({
      tenant: TENANT,
      firstFailedAt: new Date(T0).toISOString(),
      lastFailedAt: new Date(T0).toISOString(),
      consecutiveRuns: 1,
      statusCode: 503,
      outcome: 'retryable-http-response',
      nextAttemptAfter: new Date(T0 + HOUR).toISOString(),
    });

    const second = await runOnce(null, T0 + 30 * 60 * 1000, retryable503, first.retryableHttpField);
    expect(second.requests).toBe(0);
    expect(second.error).toBeInstanceOf(WorkdayRetryableHttpCooldownError);
    expect(second.error).toMatchObject({ code: 'workday-retryable-http-cooldown', status: null, statusCode: null });
    expect(shouldPropagateWorkdayFetchError(second.error)).toBe(true);
    expect(workdayCooldownAbortKind(second.error)).toBe('workday-retryable-http-cooldown');
    expect(second.retryableHttpField).toMatchObject({ outcome: 'retryable-http-cooldown', statusCode: 503 });

    const due = Date.parse(first.retryableHttpField!.nextAttemptAfter);
    const recovered = await runOnce(null, due + 1000, ok, first.retryableHttpField);
    expect(recovered.error).toBeNull();
    expect(recovered.requests).toBe(1);
    expect(recovered.retryableHttpField).toBeNull();

    const malformedSuccess = async () => new Response('<html>challenge</html>', { status: 200 });
    const challenge = await runOnce(null, T0, malformedSuccess);
    expect(challenge.error).toMatchObject({ status: 200, statusCode: 200, retryable: true, retryExhausted: true });
    expect(challenge.retryableHttpField).toMatchObject({ statusCode: 200, outcome: 'retryable-http-response' });
  });

  it('validates persisted retryable-response records against their HTTP domain and tenant', () => {
    const record = nextWorkdayRetryableHttpCooldownRecord(null, {
      tenant: TENANT,
      nowMs: T0,
      statusCode: 503,
    });
    expect(record.statusCode).toBe(503);
    expect(isWorkdayRetryableHttpStatus(200)).toBe(true);
    expect(isWorkdayRetryableHttpStatus(503)).toBe(true);
    expect(isWorkdayRetryableHttpStatus(429)).toBe(false);
    expect(isWorkdayRetryableHttpStatus(302)).toBe(false);
    expect(nextWorkdayRetryableHttpCooldownRecord(record, {
      tenant: TENANT,
      nowMs: T0 + HOUR,
      statusCode: 502,
    })).toMatchObject({ consecutiveRuns: 2, statusCode: 502 });
    expect(normalizeWorkdayRetryableHttpCooldownRecord({ ...record, statusCode: 429 }, T0)).toBeNull();
    expect(normalizeWorkdayRetryableHttpCooldownRecord({ ...record, statusCode: 404 }, T0)).toBeNull();
    expect(nextWorkdayRetryableHttpCooldownRecord(record, {
      tenant: `${TENANT}/different-tenant`,
      nowMs: T0 + HOUR,
      statusCode: 503,
    })).toMatchObject({ consecutiveRuns: 1, statusCode: 503 });
  });

  it('the next run before expiry sends no request at all and reports rate-limited-cooldown', async () => {
    const first = await runOnce(null, T0, tooMany);
    const second = await runOnce(first.field, T0 + 3 * HOUR, tooMany);

    expect(second.requests).toBe(0);
    expect(second.error).toBeInstanceOf(WorkdayRateLimitCooldownError);
    expect(second.error).toBeInstanceOf(WorkdayRateLimitError);
    expect(second.error).toMatchObject({
      code: 'workday-rate-limit-cooldown',
      status: null,
      statusCode: null,
    });
    expect(isRetryBudgetExhausted(second.error)).toBe(false);
    expect(second.cooldownSleeps).toEqual([]);
    expect(second.field).toMatchObject({
      outcome: 'rate-limited-cooldown',
      consecutiveRuns: 1,
      nextAttemptAfter: first.field!.nextAttemptAfter,
    });
  });

  it.each([13_000, 74_000])('waits out the final %i ms and starts the request at its cooldown deadline', async (earlyMs) => {
    const first = nextWorkdayCooldownRecord(null, { tenant: TENANT, nowMs: T0, retryAfterMs: 24 * HOUR });
    const due = Date.parse(first.nextAttemptAfter);
    const next = await runOnce(first, due - earlyMs, ok);

    expect(next.cooldownSleeps).toEqual([earlyMs]);
    expect(next.requests).toBe(1);
    expect(next.attemptsAt).toEqual([due]);
    expect(next.error).toBeNull();
    expect(next.field).toBeNull();
  });

  it('a real 429 after the wait grows the series once', async () => {
    const first = nextWorkdayCooldownRecord(null, { tenant: TENANT, nowMs: T0, retryAfterMs: 24 * HOUR });
    const due = Date.parse(first.nextAttemptAfter);
    const next = await runOnce(first, due - 13_000, tooMany);

    expect(next.attemptsAt).toEqual([due]);
    expect(next.error).toBeInstanceOf(WorkdayRateLimitError);
    expect(next.error).not.toBeInstanceOf(WorkdayRateLimitCooldownError);
    expect(next.field).toMatchObject({
      outcome: 'rate-limited',
      consecutiveRuns: 2,
      lastRateLimitedAt: new Date(due).toISOString(),
    });
  });

  it('retries after expiry and grows 12 h then 24 h then 48 h', async () => {
    let record: Record = null;
    let now = T0;
    const delays: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const run = await runOnce(record, now, tooMany);
      expect(run.requests).toBeGreaterThan(0);
      record = run.field;
      delays.push((Date.parse(record!.nextAttemptAfter) - now) / HOUR);
      now = Date.parse(record!.nextAttemptAfter) + 1000;
    }
    expect(delays).toEqual([6, 12, 24, 48]);
    expect(record!.consecutiveRuns).toBe(4);
    expect(record!.firstRateLimitedAt).toBe(new Date(T0).toISOString());
  });

  it('honours Retry-After when it is longer than the step', async () => {
    const run = await runOnce(null, T0, async () => new Response('', { status: 429, headers: { 'Retry-After': String(10 * 3600) } }));
    expect((Date.parse(run.field!.nextAttemptAfter) - T0) / HOUR).toBe(10);
  });

  it('a success clears the cooldown', async () => {
    const first = await runOnce(null, T0, tooMany);
    const later = Date.parse(first.field!.nextAttemptAfter) + 1000;
    const recovered = await runOnce(first.field, later, ok);

    expect(recovered.error).toBeNull();
    expect(recovered.field).toBeNull();
  });

  it('never blocks longer than the cap after the last contact, even with a corrupt record', async () => {
    const corrupt = {
      tenant: TENANT,
      firstRateLimitedAt: new Date(T0).toISOString(),
      lastRateLimitedAt: new Date(T0).toISOString(),
      consecutiveRuns: 3,
      nextAttemptAfter: new Date(T0 + 400 * HOUR).toISOString(),
      outcome: 'rate-limited',
    } as Record;
    const run = await runOnce(corrupt, T0 + 169 * HOUR, ok);
    expect(run.error).toBeNull();
    expect(run.requests).toBe(1);
  });

  it('rejects a record dated in the future instead of silencing the tenant', async () => {
    const future = {
      tenant: TENANT,
      firstRateLimitedAt: '2099-01-01T00:00:00.000Z',
      lastRateLimitedAt: '2099-01-01T00:00:00.000Z',
      consecutiveRuns: 1,
      nextAttemptAfter: '2099-01-01T06:00:00.000Z',
      outcome: 'rate-limited',
    } as Record;
    const run = await runOnce(future, T0, ok);
    expect(run.error).toBeNull();
    expect(run.requests).toBe(1);
  });

  it('ignores an unreadable record (fail-open) and another tenant\'s record', async () => {
    const run = await runOnce({ tenant: 42 } as never, T0, ok);
    expect(run.error).toBeNull();
    const other = await runOnce({
      tenant: 'https://other.wd3.myworkdayjobs.com/wday/cxs/other/x',
      firstRateLimitedAt: new Date(T0).toISOString(),
      lastRateLimitedAt: new Date(T0).toISOString(),
      consecutiveRuns: 1,
      nextAttemptAfter: new Date(T0 + 6 * HOUR).toISOString(),
      outcome: 'rate-limited',
    } as Record, T0 + HOUR, ok);
    expect(other.error).toBeNull();
  });
});

describe('crawler group gate with a member in cooldown (#20279)', () => {
  function runGroup(statuses: Record<string, number>) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cooldown-gate-'));
    try {
      const stateDir = path.join(temp, 'crawler-generation', 'group-22');
      fs.mkdirSync(stateDir, { recursive: true });
      for (const [slug, status] of Object.entries(statuses)) {
        fs.writeFileSync(path.join(stateDir, `${slug}.status`), `${status}\n`);
      }
      const output = path.join(temp, 'output.txt');
      const env = {
        ...process.env,
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(temp, 'summary.md'),
      };
      const members = Object.keys(statuses).map((slug) => ({ slug }));
      execFileSync('bash', ['-e', '-c', buildCrawlerAggregateShellBody(members as never, 22)], { env, encoding: 'utf8' });
      const counts = Object.fromEntries(
        fs.readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')),
      );
      const gate = spawnSync('bash', ['-e', '-c', buildCrawlerAggregateFailureGateShellBody()], {
        env: {
          ...process.env,
          CRAWLER_AGGREGATE_OUTCOME: 'success',
          CRAWLER_AGGREGATE_SUCCESS: counts.success_count,
          CRAWLER_AGGREGATE_FAILURES: counts.failure_count,
          CRAWLER_AGGREGATE_MISSING: counts.missing_count,
          CRAWLER_AGGREGATE_SYSTEMIC: counts.systemic_count,
        },
        encoding: 'utf8',
      });
      return gate.status;
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  it('a member that soft-exits in cooldown (exit 0) does not fail the group', () => {
    expect(runGroup({ otis: 0, alcon: 0, bossard: 0 })).toBe(0);
  });

  it('a real failure of any member still fails the group', () => {
    expect(runGroup({ otis: 0, alcon: 0, broken: 1 })).toBe(1);
    expect(runGroup({ otis: 0, alcon: 0, killed: 124 })).toBe(1);
  });
});

describe('crawler-health with a Workday cooldown (#20279)', () => {
  const NOW = Date.parse('2026-11-28T12:00:00.000Z');
  const record = (overrides = {}) => ({
    tenant: TENANT,
    firstRateLimitedAt: new Date(NOW - 7 * HOUR).toISOString(),
    lastRateLimitedAt: new Date(NOW - HOUR).toISOString(),
    consecutiveRuns: 2,
    nextAttemptAfter: new Date(NOW + 11 * HOUR).toISOString(),
    outcome: 'rate-limited-cooldown',
    ...overrides,
  });
  const observation = (workdayRateLimit: unknown) => ({
    slug: 'alcon',
    freshnessAt: new Date(NOW - 60_000).toISOString(),
    freshnessSource: 'summary',
    jobCount: 0,
    lastFetchOutcome: 'exhausted_retry',
    abortKind: 'retryable-http-response',
    earlyExit: true,
    exitCode: 0,
    workdayRateLimit,
  });
  const previous = { consecutiveEmptyRuns: 2, consecutiveEmptyOkRuns: 4, lastSuccessfulRunAt: new Date(NOW - 2 * 24 * HOUR).toISOString() };

  it.each([
    { abortKind: 'workday-rate-limit-cooldown', lastFetchOutcome: null },
    { abortKind: 'retryable-http-response', lastFetchOutcome: 'exhausted_retry' },
  ])('keeps the streak for a cooldown receipt with abortKind=$abortKind', (fields) => {
    const current = { ...observation(record()), ...fields };
    const { status, reason, state } = nextCrawlerState(previous, current, new Date(NOW).toISOString(), NOW);

    expect(status).toBe('rate-limited-cooldown');
    expect(reason).toContain('next attempt after');
    expect(reason).toContain(record().nextAttemptAfter);
    expect(reason).toContain('abortKind=workday-rate-limit-cooldown');
    expect(state).toMatchObject({
      consecutiveEmptyRuns: 2,
      consecutiveEmptyOkRuns: 4,
      _lastObservedFetchOutcome: null,
      _lastObservedAbortKind: 'workday-rate-limit-cooldown',
    });
  });

  it.each(['rate-limited-cooldown', 'rate-limited'])('keeps a new crash visible with a persisted %s record', (outcome) => {
    const current = {
      ...observation(record({ outcome })),
      abortKind: 'crash',
      lastFetchOutcome: null,
      exitCode: 1,
    };
    const { status, reason, state } = nextCrawlerState(previous, current, new Date(NOW).toISOString(), NOW);

    expect(status).toBe('broken');
    expect(reason).toContain('abortKind=crash');
    expect(state).toMatchObject({
      consecutiveEmptyRuns: 3,
      consecutiveEmptyOkRuns: 5,
      _lastObservedAbortKind: 'crash',
    });
  });

  it('recognizes an uninstrumented Bracco/Capri guard receipt with no fetch outcome', () => {
    const legacyObservation = { ...observation(record()) };
    delete (legacyObservation as { lastFetchOutcome?: string | null }).lastFetchOutcome;
    const current = legacyObservation;
    const { status, state } = nextCrawlerState(previous, current, new Date(NOW).toISOString(), NOW);

    expect(status).toBe('rate-limited-cooldown');
    expect(state).toMatchObject({
      consecutiveEmptyRuns: 2,
      consecutiveEmptyOkRuns: 4,
      _lastObservedFetchOutcome: null,
      _lastObservedAbortKind: 'workday-rate-limit-cooldown',
    });
  });

  it('keeps the recovery window for a current Workday 429', () => {
    const current = observation(record({ outcome: 'rate-limited' }));
    const { status, reason, state } = nextCrawlerState(previous, current, new Date(NOW).toISOString(), NOW);

    expect(status).toBe('rate-limited-cooldown');
    expect(reason).toContain('last run was rate limited');
    expect(state._lastObservedFetchOutcome).toBe('exhausted_retry');
  });

  it('without the record the same run is broken (control)', () => {
    const { status } = nextCrawlerState(previous, observation(null), new Date(NOW).toISOString(), NOW);
    expect(status).toBe('broken');
  });

  it('stops being lenient once the series is older than the transport floor', () => {
    const old = record({ firstRateLimitedAt: new Date(NOW - 11 * 24 * HOUR).toISOString() });
    const { status, reason, state } = nextCrawlerState(previous, observation(old), new Date(NOW).toISOString(), NOW);
    expect(status).toBe('broken');
    expect(reason).toContain('last run skipped the request');
    expect(reason).toContain('rate-limit series exceeded the recovery window');
    expect(state.consecutiveEmptyRuns).toBe(2);
    expect(state._lastObservedFetchOutcome).toBeNull();
  });

  it('keeps the HTTP outcome for a real 429 outside the recovery window', () => {
    const old = record({
      firstRateLimitedAt: new Date(NOW - 11 * 24 * HOUR).toISOString(),
      outcome: 'rate-limited',
    });
    const stalePrior = { ...previous, lastSuccessfulRunAt: new Date(NOW - 12 * 24 * HOUR).toISOString() };
    const { status, state } = nextCrawlerState(stalePrior, observation(old), new Date(NOW).toISOString(), NOW);
    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(3);
    expect(state._lastObservedFetchOutcome).toBe('exhausted_retry');
  });

  it('a healthy run with jobs is healthy even if a stale record is present', () => {
    const { status } = nextCrawlerState(previous, { ...observation(record()), jobCount: 12, earlyExit: false }, new Date(NOW).toISOString(), NOW);
    expect(status).toBe('healthy');
  });

  it('the aggregate issue stays open for cooldown members and lists the next attempt per tenant', () => {
    const member = (slug: string, next: string) => ({
      slug,
      status: 'rate-limited-cooldown',
      reason: `tenant x (abortKind=retryable-http-response) next attempt after ${next}`,
      abortKind: 'retryable-http-response',
      rateLimit: record({ nextAttemptAfter: next, tenant: `https://${slug}.wd3.myworkdayjobs.com/wday/cxs/${slug}/c` }),
    });
    const issue = buildAggregateIssue({
      family: 'workday',
      abortKind: 'retryable-http-response',
      repairPoint: 'scripts/lib/ats-clients/workday-client.mjs',
      members: [member('ferring', '2026-11-29T00:00:00.000Z'), member('alcon', '2026-11-28T18:00:00.000Z')] as never,
    });

    expect(issue.status).toBe('rate-limited-cooldown');
    expect(issue.body).toContain('## Prossimi tentativi');
    expect(issue.body).toContain('`alcon` — tenant `https://alcon.wd3.myworkdayjobs.com/wday/cxs/alcon/c`: prossimo tentativo dopo 2026-11-28T18:00:00.000Z');
    expect(issue.body).toContain('2026-11-29T00:00:00.000Z');
  });

  it('reports a retryable HTTP response cooldown without treating it as a 429', () => {
    const responseRecord = (overrides = {}) => ({
      tenant: TENANT,
      firstFailedAt: new Date(NOW - HOUR).toISOString(),
      lastFailedAt: new Date(NOW - 30 * 60 * 1000).toISOString(),
      consecutiveRuns: 2,
      statusCode: 503,
      nextAttemptAfter: new Date(NOW + 30 * 60 * 1000).toISOString(),
      outcome: 'retryable-http-response',
      ...overrides,
    });
    const responseObservation = (workdayRetryableHttpCooldown: unknown, overrides = {}) => ({
      ...observation(null),
      abortKind: 'retryable-http-response',
      lastFetchOutcome: 'exhausted_retry',
      workdayRetryableHttpCooldown,
      ...overrides,
    });

    const current = nextCrawlerState(
      previous,
      responseObservation(responseRecord()),
      new Date(NOW).toISOString(),
      NOW,
    );
    expect(current.status).toBe('retryable-http-cooldown');
    expect(current.reason).toContain('retryable HTTP 503');
    expect(current.state.consecutiveEmptyRuns).toBe(2);
    expect(current.state._lastObservedFetchOutcome).toBe('exhausted_retry');

    const skipped = nextCrawlerState(
      previous,
      responseObservation(responseRecord({ outcome: 'retryable-http-cooldown' }), {
        abortKind: 'workday-retryable-http-cooldown',
        lastFetchOutcome: null,
      }),
      new Date(NOW).toISOString(),
      NOW,
    );
    expect(skipped.status).toBe('retryable-http-cooldown');
    expect(skipped.reason).toContain('last run skipped the request');
    expect(skipped.state._lastObservedAbortKind).toBe('retryable-http-response');
    expect(skipped.state.consecutiveEmptyRuns).toBe(2);

    const member = (slug: string) => ({
      slug,
      status: 'retryable-http-cooldown',
      reason: 'next attempt after 2026-11-29T00:00:00.000Z',
      abortKind: 'workday-retryable-http-cooldown',
      retryableHttpCooldown: responseRecord({
        tenant: `https://${slug}.wd3.myworkdayjobs.com/wday/cxs/${slug}/c`,
      }),
    });
    const issue = buildAggregateIssue({
      family: 'workday',
      abortKind: 'workday-retryable-http-cooldown',
      repairPoint: 'scripts/lib/ats-clients/workday-client.mjs',
      members: [member('ferring'), member('alcon')] as never,
    });
    expect(issue.status).toBe('retryable-http-cooldown');
    expect(issue.body).toContain('HTTP 503');
    expect(issue.body).toContain('## Prossimi tentativi');
  });
});
