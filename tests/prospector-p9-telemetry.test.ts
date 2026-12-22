import { describe, expect, it } from 'vitest';
import {
  createAttemptObserver, summarizeAttempts, traceAttemptOutcome,
} from '../scripts/lib/prospector/attempt-telemetry.mjs';
import { politeFetch } from '../scripts/lib/prospector/polite-fetch.mjs';

describe('P9 attempt telemetry', () => {
  it('counts the polite fetches a trace makes without being handed the attempt', async () => {
    const events: Record<string, unknown>[] = [];
    const trace = createAttemptObserver('trace', (event) => events.push(event));
    // Un indirizzo non valido torna subito: nessuna richiesta di rete.
    await trace(async () => { await politeFetch('non-un-url'); await politeFetch('non-un-url'); });
    // Avvolta a mano, come fa la sintesi: una sola richiesta, contata una volta.
    await trace((attempt) => attempt.measureFetch(() => politeFetch('non-un-url')));
    await politeFetch('non-un-url');

    const finished = events.filter((event) => event.eventType === 'p9_attempt_finished');
    expect(finished.map((event) => event.politeFetchCount)).toEqual([2, 1]);
  });

  it('reconciles 300 concurrent attempts and records only observed evidence', async () => {
    const events: Record<string, unknown>[] = [];
    const trace = createAttemptObserver('trace', (event) => events.push(event));
    const synthesis = createAttemptObserver('synthesize', (event) => events.push(event));
    const cases = [
      { response: { status: 403 }, category: 'http_refused', httpStatus: 403 },
      { response: { status: 429 }, category: 'rate_limited', httpStatus: 429 },
      { response: { status: 503 }, category: 'http_server_error', httpStatus: 503 },
      { response: { status: 0, blockedByRobots: true }, category: 'policy_blocked', httpStatus: null },
      { response: { status: 0, transportError: 'dns' }, category: 'transport_error', httpStatus: null },
      { response: { status: 0 }, category: 'unknown', httpStatus: null },
      { response: { status: 200 }, category: 'success', httpStatus: 200 },
    ];
    const outcomes = await Promise.all(Array.from({ length: 300 }, async (_, index) => {
      if (index < 150) {
        const result = { verdict: 'retry', trail: { failureStatuses: [0, 429] } };
        expect(await trace(() => result, traceAttemptOutcome)).toBe(result);
        return { category: 'rate_limited', httpStatus: 429 };
      }
      const expected = cases[(index - 150) % cases.length];
      const work = await synthesis(async (attempt) => {
        const response = await attempt.measureFetch(async () => ({
          ...expected.response, url: 'https://fixture.example/private', error: 'raw failure',
        }));
        if (expected.category === 'success') attempt.observeSuccess(response);
        else attempt.observeFailure(response);
        return response;
      });
      expect(work.status).toBe(expected.response.status);
      return { category: expected.category, httpStatus: expected.httpStatus };
    }));
    const starts = events.filter(({ eventType }) => eventType === 'p9_attempt_started');
    const finishes = new Map(events.filter(({ eventType }) => eventType === 'p9_attempt_finished')
      .map((row) => [row.attemptId, row]));
    expect(starts).toHaveLength(300);
    expect(new Set(starts.map((row) => row.attemptId)).size).toBe(300);
    expect(finishes.size).toBe(300);
    starts.forEach(({ attemptId }, index) => {
      const end = finishes.get(attemptId);
      expect(end).toMatchObject({
        ...outcomes[index],
        networkMs: null,
        waitMs: null,
        browserMs: null,
        politeFetchCount: index < 150 ? 0 : 1,
        politeFetchMs: index < 150 ? null : expect.any(Number),
        durationMs: expect.any(Number),
      });
      expect(end?.durationMs).toBeGreaterThanOrEqual(0);
    });
    expect(JSON.stringify(events)).not.toMatch(/fixture\.example|raw failure/);
    expect(summarizeAttempts(events)).toMatchObject({
      started: 300, finished: 300, unfinished: 0, politeFetchMeasured: 150,
    });
  });

  it('distinguishes a pending start, a normal exception and a dry-run', async () => {
    const events: Record<string, unknown>[] = [];
    const emit = (event: Record<string, unknown>) => events.push(event);
    const observe = createAttemptObserver('trace', emit);
    const exception = new Error('private candidate');
    await expect(observe((attempt) => {
      attempt.observeSuccess({ status: 200 });
      throw exception;
    }, traceAttemptOutcome)).rejects.toBe(exception);

    let finishWork: () => void = () => {};
    const pending = observe(() => new Promise<void>((resolve) => { finishWork = resolve; }), traceAttemptOutcome);
    const snapshot = events.slice();
    expect(summarizeAttempts(snapshot)).toMatchObject({ started: 2, finished: 1, unfinished: 1, unknown: 1 });
    expect(JSON.stringify(snapshot)).not.toContain(exception.message);
    finishWork();
    await pending;

    const dry = createAttemptObserver('trace', emit, { dryRun: true });
    const count = events.length;
    await expect(dry((attempt) => attempt, traceAttemptOutcome)).resolves.toBeUndefined();
    expect(events).toHaveLength(count);
  });

  it('keeps TRACE status zero unknown and recognizes an explicit ATS policy denial', () => {
    expect(traceAttemptOutcome({ verdict: 'retry', trail: { failureStatuses: [0] } }))
      .toEqual({ category: 'unknown', httpStatus: null });
    expect(traceAttemptOutcome({
      verdict: 'retry',
      trail: { rejectedHosts: [{ failureStatus: 0, policyBlocked: true }] },
    })).toEqual({ category: 'policy_blocked', httpStatus: null });
  });
});
