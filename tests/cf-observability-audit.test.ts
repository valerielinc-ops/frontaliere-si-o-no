import { describe, expect, it } from 'vitest';
import { jobCanonV2ShardKey as workerJobCanonV2ShardKey } from '../infra/cloudflare-worker/locale-router.js';
import {
  buildIssueBody,
  buildBlockedUaQueries,
  buildOriginFailureLogFilters,
  estimateMonthlyLogVolume,
  evaluateChecks,
  estimateFallbackMissProbability,
  evaluateJobCanonParity,
  JOB_CANON_MAX_SAMPLE_INTERVAL,
  JOB_CANON_WINDOW_LADDER_MS,
  collectJobCanonDailyWindows,
  countInvocationEvents,
  REQUEST_PROFILE_EVENT,
  jobCanonV2ShardKey,
  evaluateJobCanonV1Retirement,
  isCloudflareFullSamplingInterval,
  isOriginFailureLogEvent,
  isReportOnly,
  issueTitle,
  collectSnapshot,
  queryWorkersTelemetry,
  TELEMETRY_QUERY_BUDGET_MS,
  WORKERS_DATASET,
} from '../scripts/cf-observability-audit.mjs';

const retirementDays = Array.from({ length: 7 }, (_, index) => `2026-11-${String(20 + index).padStart(2, '0')}`);
const logBuckets = retirementDays.map((day) => ({ day, rows: 1, count: 600_000, sampleInterval: 10 }));
const healthy = {
  total: 1_000_000,
  count503: 10,
  max503PerBucket: 5,
  count404: 20_000,
  originFailureLogs: 10,
  abrLevels: { count503: 1, originFailureLogs: 1, blockedRequests: 10, googlebot: 10 } as Record<string, number>,
  internalCrawlerRequests: 100_000,
  versionRequests: 10_000,
  blockedRequests: { Baiduspider: 0, CorsairBot: 0 },
  topUserAgents: [{ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', count: 300_000 }],
  googlebotTotal: 300_000,
  googlebot301: 3_000,
  avgEventBytes: 5_900,
  workerLogSamplingExpectedDays: retirementDays,
  workerLogSamplingBuckets: logBuckets,
  samplingRate: 0.1,
  redactQueryString: true,
};
const before = new Date('2026-11-15T00:00:00Z');
const failing = (snapshot: typeof healthy, now = before) =>
  evaluateChecks(snapshot, now).filter((check) => check.failed).map((check) => check.id);

type CapturedTelemetryRequest = {
  body: {
    queryId: string;
    view: string;
    parameters: { datasets: unknown[] };
    timeframe?: { from: number; to: number };
  };
  options: { deadlineAt?: number };
};

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDatasetRequestBody(value: unknown): value is { parameters: { datasets: unknown[] } } {
  if (!isUnknownRecord(value) || !isUnknownRecord(value.parameters)) return false;
  return Array.isArray(value.parameters.datasets);
}

// Real Workers Logs shape: query-side sampling interval 10 on every day.
const completeJobCanonRetirementSnapshot = () => ({
  queryWindowDays: 7,
  jobCanonV2Daily: retirementDays.map((day) => ({ day, count: 1000, sampleInterval: 10 as number | null })),
  jobCanonV2SuccessLogs: 7000,
  jobCanonV1Daily: [] as { day: string; count: number; sampleInterval: number | null }[],
  jobCanonV1FallbackLogs: 0,
  samplingRate: 1,
  jobCanonParity: { v1SubsetOfV2: true, paritySource: 'test', buildId: '1', checkedV1Slugs: 3, mismatchCount: 0, mismatches: [] as { slug: string; reason: string }[], error: undefined as string | undefined },
  samplingHistory: { complete: false, blockers: ['history:no-baseline'] },
  workerLogSamplingExpectedDays: [...retirementDays],
  workerLogSamplingBuckets: retirementDays.map((day) => ({
    day,
    rows: 1,
    count: 5000,
    sampleInterval: 10,
  })),
});

describe('cf-observability-audit checks', () => {
  it('accepts only finite full-sampling intervals plus observed upward noise', () => {
    expect(isCloudflareFullSamplingInterval(1.0000109306076446)).toBe(true);
    expect(isCloudflareFullSamplingInterval(1)).toBe(true);
    for (const interval of [null, Number.NaN, 0, 0.5, 0.999999, 0.99995, 1.001]) {
      expect(isCloudflareFullSamplingInterval(interval)).toBe(false);
    }
  });

  it('readies seven UTC days of v2 with sampleInterval 10 and records the miss probability', () => {
    const receipt = evaluateJobCanonV1Retirement(completeJobCanonRetirementSnapshot());
    expect(receipt.blockers).toEqual([]);
    expect(receipt.ready).toBe(true);
    expect(receipt.observedV2Days).toBe(7);
    expect(receipt.v1FallbackLogs).toBe(0);
    expect(Object.values(receipt.sampleIntervalsByDay)).toEqual(Array(7).fill(10));
    expect(receipt.fallbackMissProbability!.perEvent).toBeCloseTo(0.9, 6);
    expect(receipt.fallbackMissProbability!.ifNEvents[10]).toBeCloseTo(0.9 ** 10, 6);
  });

  it('weights the miss probability by per-day volume and returns null without usable intervals', () => {
    const p = estimateFallbackMissProbability([
      { day: 'a', count: 100, sampleInterval: 1 },
      { day: 'b', count: 100, sampleInterval: 10 },
    ]);
    // volume 100 at p=0 and 1000 at p=0.9
    expect(p!.perEvent).toBeCloseTo(900 / 1100, 5);
    expect(estimateFallbackMissProbability([{ day: 'a', count: 5, sampleInterval: null }])).toBeNull();
  });

  it('admits partial sampling up to the threshold but blocks a malformed interval', () => {
    const snapshot = completeJobCanonRetirementSnapshot();
    snapshot.jobCanonV2Daily[0].sampleInterval = JOB_CANON_MAX_SAMPLE_INTERVAL;
    expect(evaluateJobCanonV1Retirement(snapshot).ready).toBe(true);
    snapshot.jobCanonV2Daily[1].sampleInterval = null;
    const receipt = evaluateJobCanonV1Retirement(snapshot);
    expect(receipt.ready).toBe(false);
    expect(receipt.blockers.some((b) => b.startsWith('sampling-signal:invalid'))).toBe(true);
  });

  it('is not ready with seven complete v2 days at sampleInterval 100 and no v1 observed', () => {
    const snapshot = completeJobCanonRetirementSnapshot();
    for (const d of snapshot.jobCanonV2Daily) d.sampleInterval = 100;
    const receipt = evaluateJobCanonV1Retirement(snapshot);
    expect(receipt.ready).toBe(false);
    expect(receipt.blockers).toContain(`sampling-interval-too-coarse:${retirementDays[0]}:100`);
    expect(receipt.fallbackMissProbability!.perEvent).toBeCloseTo(0.99, 6);
  });

  it('is not ready when v1 is not proven a subset of v2', () => {
    const mismatch = completeJobCanonRetirementSnapshot();
    mismatch.jobCanonParity = { ...mismatch.jobCanonParity, v1SubsetOfV2: false, mismatchCount: 1, mismatches: [{ slug: 'x', reason: 'v2-slug-missing:001' }] };
    const receipt = evaluateJobCanonV1Retirement(mismatch);
    expect(receipt.ready).toBe(false);
    expect(receipt.blockers).toContain('v1-parity:mismatch:1');
    expect(receipt.mismatches).toHaveLength(1);

    const unverified = completeJobCanonRetirementSnapshot();
    unverified.jobCanonParity = { ...unverified.jobCanonParity, v1SubsetOfV2: false, error: 'HTTP 503' };
    expect(evaluateJobCanonV1Retirement(unverified).blockers).toContain('v1-parity:unverified:HTTP 503');
    const missing = { ...completeJobCanonRetirementSnapshot(), jobCanonParity: undefined };
    expect(evaluateJobCanonV1Retirement(missing).ready).toBe(false);
  });

  it('proves v1 subset of v2 structurally, with entry semantics and capped examples', () => {
    const entry = { it: '/cerca-lavoro-zurigo', en: '/en/find-jobs-zurich' };
    const slug = 'job-a';
    const key = jobCanonV2ShardKey(slug);
    const ok = evaluateJobCanonParity({
      v1Shards: { jo: { [slug]: entry }, zz: null },
      v2Shards: { [key]: { [slug]: { en: '/en/find-jobs-zurich', it: '/cerca-lavoro-zurigo' }, other: {} } },
    });
    expect(ok).toMatchObject({ v1SubsetOfV2: true, checkedV1Slugs: 1, mismatches: [] });
    const differs = evaluateJobCanonParity({
      v1Shards: { jo: { [slug]: entry } },
      v2Shards: { [key]: { [slug]: { it: '/altro' } } },
    });
    expect(differs.v1SubsetOfV2).toBe(false);
    expect(differs.mismatches[0].reason).toContain('entry-differs');
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`s${i}`, entry]));
    const missing = evaluateJobCanonParity({ v1Shards: { s_: many }, v2Shards: {} });
    expect(missing.mismatchCount).toBe(50);
    expect(missing.mismatches).toHaveLength(20);
  });

  it('keeps the shard-key mirror identical to the Worker', () => {
    for (const slug of ['a', 'abteilungsleiter-in-molkerei-migros', 'élan-2026', '1-2-docente']) {
      expect(jobCanonV2ShardKey(slug)).toBe(workerJobCanonV2ShardKey(slug));
    }
  });

  it('is not ready when a v1 fallback was observed', () => {
    const snapshot = completeJobCanonRetirementSnapshot();
    snapshot.jobCanonV1FallbackLogs = 1;
    snapshot.jobCanonV1Daily = [{ day: retirementDays[3], count: 1, sampleInterval: 10 }];
    const receipt = evaluateJobCanonV1Retirement(snapshot);
    expect(receipt.ready).toBe(false);
    expect(receipt.blockers).toContain('v1-fallback:1');
  });

  it('is not ready when a day has no v2 event or no stream bucket', () => {
    const noV2 = completeJobCanonRetirementSnapshot();
    noV2.jobCanonV2Daily = noV2.jobCanonV2Daily.slice(1);
    noV2.jobCanonV2SuccessLogs = 6000;
    expect(evaluateJobCanonV1Retirement(noV2).blockers).toContain('v2-days:6/7');

    const missingBucket = completeJobCanonRetirementSnapshot();
    missingBucket.workerLogSamplingBuckets.splice(2, 1);
    expect(evaluateJobCanonV1Retirement(missingBucket).blockers)
      .toContain(`sampling-stream:coverage:${retirementDays[2]}:missing`);

    const emptyBucket = completeJobCanonRetirementSnapshot();
    emptyBucket.workerLogSamplingBuckets[4].count = 0;
    expect(evaluateJobCanonV1Retirement(emptyBucket).ready).toBe(false);

    const noV2Success = completeJobCanonRetirementSnapshot();
    noV2Success.jobCanonV2SuccessLogs = 0;
    expect(evaluateJobCanonV1Retirement(noV2Success).blockers).toContain('v2-success:0');
  });

  it('separates request-line invocation events from structured origin_failure log events', () => {
    const invocation503 = {
      $metadata: { type: 'cf-worker-event', message: 'GET https://frontaliereticino.ch/calcola-stipendio/' },
      $workers: { event: { response: { status: 503 } } },
    };
    const realShapeOriginFailure = {
      $metadata: { type: 'cf-worker', message: '' },
      source: { level: 'info', event: 'origin_failure', reason: 'router-exception' },
    };
    const structuredOriginFailureLog = {
      $metadata: { type: 'cf-worker-log' },
      event: 'origin_failure',
      reason: 'router-exception',
      path: '/calcola-stipendio/',
      status: 503,
    };
    const originFailureLog = {
      $metadata: {
        type: 'cf-worker-log',
        message: '{"event":"origin_failure","reason":"router-exception","path":"/calcola-stipendio/","status":503}',
      },
    };

    expect(isOriginFailureLogEvent(invocation503)).toBe(false);
    expect(isOriginFailureLogEvent(realShapeOriginFailure)).toBe(true);
    expect(isOriginFailureLogEvent({ ...realShapeOriginFailure, source: { event: 'job_canon_v2_success' } })).toBe(false);
    expect(isOriginFailureLogEvent(structuredOriginFailureLog)).toBe(true);
    expect(isOriginFailureLogEvent(originFailureLog)).toBe(true);
    expect(isOriginFailureLogEvent({
      ...structuredOriginFailureLog,
      event: 'other_event',
    })).toBe(false);
    // No free-text branch: it makes Cloudflare answer from one event in a thousand.
    expect(buildOriginFailureLogFilters()).toEqual([
      { key: '$metadata.level', operation: 'eq', value: 'error', type: 'string' },
      { key: 'event', operation: 'eq', value: 'origin_failure', type: 'string' },
    ]);
  });

  it('keeps the leak query aligned with the WAF country scope for legacy Chrome', () => {
    const userAgentIncludes = (value: string) => ({
      key: '$workers.event.request.headers.user-agent', operation: 'includes', value, type: 'string',
    });
    const fromChina = { key: '$workers.event.request.cf.country', operation: 'eq', value: 'CN', type: 'string' };
    expect(buildBlockedUaQueries()).toEqual([
      { ua: 'Baiduspider', filters: [userAgentIncludes('Baiduspider')] },
      { ua: 'CorsairBot', filters: [userAgentIncludes('CorsairBot')] },
      { ua: 'Chrome/48.0.2564.116', filters: [userAgentIncludes('Chrome/48.0.2564.116'), fromChina] },
      { ua: 'Chrome/99.0.4844.51', filters: [userAgentIncludes('Chrome/99.0.4844.51'), fromChina] },
    ]);
  });

  it('has ten checks and passes on a healthy week', () => {
    expect(evaluateChecks(healthy, before)).toHaveLength(10);
    expect(failing(healthy)).toEqual([]);
  });

  it('models origin-failure telemetry as aggregate-only instead of claiming one log per 503', () => {
    const check = evaluateChecks({ ...healthy, count503: 100, originFailureLogs: 0 }, before)
      .find(({ id }) => id === 'origin-failure-cause')!;
    expect(check.failed).toBe(true);
    expect(check.value).toContain('aggregati separati');
    expect(check.target).toContain('nessuna pretesa di copertura 1:1');
    expect(check.target).not.toContain('ogni 503');
  });

  it.each([
    ['5xx-burst', { max503PerBucket: 500 }],
    ['origin-failure-cause', { count503: 50, originFailureLogs: 0 }],
    ['internal-crawler-share', { internalCrawlerRequests: 260_000 }],
    ['404-share', { count404: 60_000 }],
    ['version-files-share', { versionRequests: 40_000 }],
    ['blocked-bot-leak', { blockedRequests: { Baiduspider: 1_000 } }],
    ['unknown-bot-share', { topUserAgents: [{ ua: 'NewBot/1.0', count: 60_000 }] }],
    ['googlebot-301-share', { googlebot301: 31_000 }],
    ['log-privacy-settings', { redactQueryString: false }],
  ])('%s fails alone on its own signal', (id, change) => {
    const ids = failing({ ...healthy, ...change } as typeof healthy);
    expect(ids).toContain(id);
  });

  it('compares the counts as Cloudflare returns them, already scaled by the sampling interval', () => {
    // Live week of 2026-12-31: 40 stored 503s at interval 10, returned as 400.
    const week = { ...healthy, count503: 400, max503PerBucket: 400, originFailureLogs: 470, blockedRequests: { Baiduspider: 999 } };
    expect(evaluateChecks(week, before).filter((check) => check.failed)).toEqual([]);
    expect(evaluateChecks(week, before).find(({ id }) => id === '5xx-burst')?.value)
      .toBe('400 503 in un bucket (totale 400)');
  });

  it.each([
    ['5xx-burst', 'count503', { max503PerBucket: 10_000 }],
    ['origin-failure-cause', 'originFailureLogs', { count503: 400, originFailureLogs: 0 }],
    ['blocked-bot-leak', 'blockedRequests', { blockedRequests: { Baiduspider: 10_000 } }],
    ['googlebot-301-share', 'googlebot', { googlebot301: 100_000 }],
  ])('%s is not measured when its query was answered at a coarse resolution', (id, key, change) => {
    for (const level of [1_000, Infinity]) {
      const snapshot = { ...healthy, ...change, abrLevels: { ...healthy.abrLevels, [key]: level } };
      expect(evaluateChecks(snapshot, before).find((check) => check.id === id)).toMatchObject({ unmeasured: true, failed: false });
    }
    expect(evaluateChecks({ ...healthy, ...change }, before).find((check) => check.id === id)?.failed).toBe(true);
  });

  it('needs full resolution to claim that no cause was logged, not to see one', () => {
    const at = (originFailureLogs: number, level: number) => evaluateChecks({
      ...healthy, count503: 400, originFailureLogs, abrLevels: { ...healthy.abrLevels, originFailureLogs: level },
    }, before).find(({ id }) => id === 'origin-failure-cause');
    expect(at(0, 10)).toMatchObject({ unmeasured: true, failed: false });
    expect(at(0, 1)).toMatchObject({ unmeasured: false, failed: true });
    expect(at(1_000, 1_000)).toMatchObject({ unmeasured: false, failed: false });
  });

  it('does not treat a welcomed crawler as unknown', () => {
    expect(failing({ ...healthy, topUserAgents: [{ ua: 'Reflectionbot/1.0', count: 90_000 }] })).toEqual([]);
  });

  it('recognizes ShapBot as a welcomed AI crawler', () => {
    expect(
      failing({
        ...healthy,
        topUserAgents: [
          { ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0', count: 90_000 },
        ],
      }),
    ).toEqual([]);
  });

  it('judges sampling and volume only from the cutover date', () => {
    const cutover = new Date('2026-12-01T00:00:00Z');
    const fullSampling = { ...healthy, total: 100_000, samplingRate: 1 };
    expect(failing(fullSampling)).not.toContain('log-budget');
    expect(failing(fullSampling, cutover)).toContain('log-budget');
    const highVolume = {
      ...healthy,
      workerLogSamplingBuckets: logBuckets.map((bucket) => ({ ...bucket, sampleInterval: 1 })),
    };
    expect(failing(highVolume)).not.toContain('log-budget');
    expect(failing(highVolume, cutover)).toContain('log-budget');
  });

  it('projects volume from stored events at each interval during a sampling cutover', () => {
    const workerLogSamplingBuckets = logBuckets.map((bucket, index) => (
      index === 0 ? { ...bucket, count: 100_000, sampleInterval: 1 } : bucket
    ));
    const check = evaluateChecks({
      ...healthy,
      total: 3_700_000,
      workerLogSamplingBuckets,
    }, new Date('2026-12-07T00:00:00Z')).find(({ id }) => id === 'log-budget');
    // 100,000 at full sampling + 6 × 60,000 stored at interval 10.
    expect(check).toMatchObject({ failed: false, value: '~12 GB/mese, ~2.7 GB-mese, sampling 0.1' });
  });

  it.each([
    ['missing day', { workerLogSamplingBuckets: logBuckets.slice(1) }],
    ['duplicate day', { workerLogSamplingBuckets: [...logBuckets, logBuckets[0]] }],
    ['unexpected day', { workerLogSamplingExpectedDays: retirementDays.slice(1) }],
    ['missing interval', { workerLogSamplingBuckets: [{ ...logBuckets[0], sampleInterval: null }, ...logBuckets.slice(1)] }],
    ['invalid interval', { workerLogSamplingBuckets: [{ ...logBuckets[0], sampleInterval: 0.1 }, ...logBuckets.slice(1)] }],
    ['ambiguous bucket', { workerLogSamplingBuckets: [{ ...logBuckets[0], rows: 2 }, ...logBuckets.slice(1)] }],
    ['missing count', { workerLogSamplingBuckets: [{ ...logBuckets[0], count: null }, ...logBuckets.slice(1)] }],
    ['missing event sizes', { avgEventBytes: 0 }],
  ])('keeps the log budget failing when evidence is unavailable: %s', (_reason, change) => {
    const check = evaluateChecks({ ...healthy, ...change }, new Date('2026-12-07T00:00:00Z'))
      .find(({ id }) => id === 'log-budget');
    expect(check?.failed).toBe(true);
    expect(check?.value).toContain('volume indisponibile');
  });

  it('stays report-only until the first window without the pre-fix traffic', () => {
    expect(isReportOnly(new Date('2026-11-08T23:00:00Z'))).toBe(true);
    expect(isReportOnly(new Date('2026-11-09T00:00:00Z'))).toBe(false);
  });

  it('estimates the 2026-10 measured week above the allowance', () => {
    const { ingestGb, storageGbMonth } = estimateMonthlyLogVolume({ events: 9_718_197, avgEventBytes: 5_892 });
    expect(Math.round(ingestGb)).toBe(245);
    expect(Math.round(storageGbMonth)).toBe(57);
  });

  it('builds a stable title and a body with the verification command', () => {
    const check = evaluateChecks({ ...healthy, redactQueryString: false }, before).find((c) => c.failed)!;
    expect(issueTitle(check)).toBe('Cloudflare observability: query string non oscurate nei log');
    expect(issueTitle(check)).not.toMatch(/\d/);
    expect(buildIssueBody(check)).toContain('cf-observability-audit.mjs --dry-run');
    expect(buildIssueBody(check)).not.toContain('bin/rc-env.sh');
  });
});

describe('Workers Observability query transport', () => {
  const body = (queryId = 'test-query') => ({
    queryId,
    view: 'calculations',
    parameters: { datasets: [], filters: [], calculations: [{ operator: 'count' }], groupBys: [] },
  });
  const jsonResponse = (status: number, json: unknown, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: async () => JSON.stringify(json),
  });
  const snapshotDependencies = (settingsPayload: unknown, now: number) => ({
    telemetryQuery: async () => ({
      calculations: [{ aggregates: [{ value: 0, sampleInterval: 1 }], series: [] }],
      events: { events: [] },
    }),
    samplingHistoryQuery: async () => ({
      schemaVersion: 1,
      complete: true,
      queryFrom: new Date(now - 37 * 864e5).toISOString(),
      windowFrom: new Date(now - 7 * 864e5).toISOString(),
      windowTo: new Date(now).toISOString(),
      baselineAt: null,
      baselineRate: null,
      settingsMutations: 0,
      versionUploads: 0,
      deployments: 0,
      blockers: [],
      pages: 0,
      records: 0,
    }),
    parityQuery: async () => ({
      v1SubsetOfV2: true,
      paritySource: 'synthetic',
      buildId: 'synthetic',
      checkedV1Slugs: 0,
      mismatchCount: 0,
      mismatches: [],
    }),
    settingsFetch: async () => ({
      ok: true,
      status: 200,
      json: async () => settingsPayload,
    }),
  });

  it('forces every collected telemetry query to the Workers dataset and keeps the seven-day window', async () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const requests: CapturedTelemetryRequest[] = [];
    const snapshot = await collectSnapshot(now, {
      telemetryQuery: async (requestBody, options) => {
        requests.push({ body: requestBody, options });
        return requestBody.view === 'events'
          ? { events: { events: [] } }
          : { calculations: [{ aggregates: [{ value: 0, sampleInterval: 1 }], series: [] }] };
      },
      samplingHistoryQuery: async () => ({
        schemaVersion: 1,
        complete: true,
        queryFrom: '2026-11-03T12:00:00.000Z',
        windowFrom: '2026-12-03T12:00:00.000Z',
        windowTo: '2026-12-10T12:00:00.000Z',
        baselineAt: null,
        baselineRate: null,
        settingsMutations: 0,
        versionUploads: 0,
        deployments: 0,
        blockers: [],
        pages: 0,
        records: 0,
      }),
      parityQuery: async () => ({
        v1SubsetOfV2: true,
        paritySource: 'synthetic',
        buildId: 'synthetic',
        checkedV1Slugs: 0,
        mismatchCount: 0,
        mismatches: [],
      }),
      settingsFetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: { observability: {} } }),
      }),
    });

    expect(snapshot.queryWindowDays).toBe(7);
    expect(requests.length).toBeGreaterThan(10);
    expect(requests.every(({ body: requestBody }) =>
      requestBody.parameters.datasets.length === 1
      && requestBody.parameters.datasets[0] === WORKERS_DATASET,
    )).toBe(true);
    expect(new Set(requests.map(({ body: requestBody }) => requestBody.queryId)).size).toBe(requests.length);
    expect(requests[0].body.timeframe).toEqual({ from: now - 7 * 864e5, to: now });
    expect(requests.every(({ options }) => options.deadlineAt === requests[0].options.deadlineAt)).toBe(true);
    expect(TELEMETRY_QUERY_BUDGET_MS).toBeLessThan(15 * 60 * 1000);
  });

  it('reads the resolution of each query and sums the user-agent counts day by day', async () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const base = snapshotDependencies({ success: true, result: { observability: {} } }, now);
    const collect = (abrLevel: number | undefined) => collectSnapshot(now, {
      ...base,
      telemetryQuery: async (requestBody: { parameters: unknown; timeframe: { from: number; to: number } }) => {
        const shape = JSON.stringify(requestBody.parameters);
        const oneDay = requestBody.timeframe.to - requestBody.timeframe.from <= 864e5;
        const statistics = { abr_level: abrLevel };
        const rows = (...aggregates: object[]) => ({ statistics, calculations: [{ aggregates, series: [] }] });
        if (shape.includes('Googlebot')) {
          expect(oneDay).toBe(true);
          return rows({ groupKey: '200', value: 900 }, { groupKey: '301', value: 100 });
        }
        if (shape.includes('CorsairBot')) {
          expect(oneDay).toBe(true);
          // 60 variants of the signature, one request each: a grouped query
          // would list at most `limit` of them, a plain count has them all.
          const { groupBys, limit } = requestBody.parameters as { groupBys: object[]; limit: number };
          return groupBys.length === 0
            ? rows({ value: 60 })
            : rows(...Array.from({ length: Math.min(60, limit) }, (_, n) => ({ groupKey: `CorsairBot/${n}`, value: 1 })));
        }
        if (shape.includes('Baiduspider')) {
          expect(oneDay).toBe(true);
          return rows({ value: 20 });
        }
        if (shape.includes('origin_failure')) return rows({ value: 470 });
        return { ...rows({ value: 0, sampleInterval: 1 }), events: { events: [] } };
      },
    });

    const snapshot = await collect(1);
    // Seven days starting at noon touch eight UTC days.
    expect(snapshot.googlebotTotal).toBe(8 * 1_000);
    expect(snapshot.googlebot301).toBe(8 * 100);
    expect(snapshot.blockedRequests).toMatchObject({ Baiduspider: 8 * 20, CorsairBot: 8 * 60, 'Chrome/99.0.4844.51': 0 });
    expect(snapshot.originFailureLogs).toBe(470);
    expect(snapshot.abrLevels).toEqual({ count503: 1, originFailureLogs: 1, blockedRequests: 1, googlebot: 1 });
    expect(snapshot.jobCanonV1UnscannedDays).toEqual([]);

    // Coarse or unreadable resolution: absence of v1 fallbacks is unproven too.
    for (const level of [10, undefined]) {
      const coarse = await collect(level);
      expect(coarse.abrLevels.googlebot).toBe(level ?? Infinity);
      expect(coarse.jobCanonV1UnscannedDays).toHaveLength(8);
    }
  });

  it('overrides an empty dataset list in the final request body', async () => {
    let sentBody: unknown;
    const result = await queryWorkersTelemetry(body(), {
      accountId: 'synthetic-account',
      token: 'synthetic-token',
      fetchImpl: async (_url, init) => {
        const requestInit: RequestInit | undefined = init;
        if (typeof requestInit?.body !== 'string') throw new Error('Expected serialized telemetry body');
        sentBody = JSON.parse(requestInit.body);
        return jsonResponse(200, { success: true, result: { statistics: { bytes_read: 123 }, calculations: [] } });
      },
    });
    if (!isDatasetRequestBody(sentBody)) throw new Error('Expected telemetry parameters with a dataset list');
    // `workers` answers 200 with zero events: the literal is the contract.
    expect(sentBody.parameters.datasets).toEqual(['cloudflare-workers']);
    expect(result).toMatchObject({ statistics: { bytes_read: 123 } });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['missing success', {}],
    ['non-boolean success', { success: 'true', result: { observability: {} } }],
  ])('rejects malformed script-settings %s payloads', async (_label, settingsPayload) => {
    const now = Date.now();
    await expect(collectSnapshot(now, snapshotDependencies(settingsPayload, now)))
      .rejects.toThrow('script-settings response schema invalid');
  });

  it.each([
    ['missing result', { success: true }],
    ['non-record result', { success: true, result: [] }],
    ['non-record observability', { success: true, result: { observability: [] } }],
    ['non-record logs', { success: true, result: { observability: { logs: [] } } }],
  ])('keeps fail-closed defaults for %s', async (_label, settingsPayload) => {
    const now = Date.now();
    const snapshot = await collectSnapshot(
      now,
      snapshotDependencies(settingsPayload, now),
    );

    expect(snapshot.samplingRate).toBeNull();
    expect(snapshot.redactQueryString).toBeUndefined();
    expect(evaluateChecks(snapshot).find((check) => check.id === 'log-privacy-settings')?.failed).toBe(true);
  });

  it('honors Retry-After for 429 and retries within the shared deadline', async () => {
    let now = 1_000;
    let calls = 0;
    const delays: number[] = [];
    const logs: Record<string, unknown>[] = [];
    const result = await queryWorkersTelemetry(body('safe-query-1'), {
      accountId: 'synthetic-account',
      token: 'synthetic-token',
      deadlineAt: 10_000,
      nowImpl: () => now,
      sleepImpl: async (ms) => { delays.push(ms); now += ms; },
      logger: (record) => logs.push(record),
      fetchImpl: async () => {
        calls += 1;
        return calls === 1
          ? jsonResponse(429, { success: false, result: { statistics: { bytes_read: 456 } } }, { 'retry-after': '2' })
          : jsonResponse(200, { success: true, result: { calculations: [] } });
      },
    });
    expect(result).toEqual({ calculations: [] });
    expect(calls).toBe(2);
    expect(delays).toEqual([2_000]);
    expect(logs).toEqual([{
      queryId: 'safe-query-1', phase: 'calculations', attempt: 1, status: 429,
      retryAfterMs: 2_000, bytesRead: 456, failureKind: 'transient-http',
    }]);
  });

  it('retries transient network and server failures but does not retry other 4xx', async () => {
    let networkCalls = 0;
    const networkResult = await queryWorkersTelemetry(body('network-query'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 5_000,
      nowImpl: () => 1_000, sleepImpl: async () => {}, maxAttempts: 2,
      fetchImpl: async () => {
        networkCalls += 1;
        if (networkCalls === 1) throw new TypeError('fetch failed');
        return jsonResponse(200, { success: true, result: { ok: true } });
      },
      logger: () => {},
    });
    expect(networkResult).toEqual({ ok: true });
    expect(networkCalls).toBe(2);

    let serverCalls = 0;
    await queryWorkersTelemetry(body('server-query'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 5_000,
      nowImpl: () => 1_000, sleepImpl: async () => {}, maxAttempts: 2,
      fetchImpl: async () => {
        serverCalls += 1;
        return serverCalls === 1
          ? jsonResponse(503, { success: false })
          : jsonResponse(200, { success: true, result: { ok: true } });
      },
      logger: () => {},
    });
    expect(serverCalls).toBe(2);

    let forbiddenCalls = 0;
    await expect(queryWorkersTelemetry(body('forbidden-query'), {
      accountId: 'synthetic-account', token: 'synthetic-token', maxAttempts: 4,
      fetchImpl: async () => {
        forbiddenCalls += 1;
        return jsonResponse(403, { success: false, errors: [{ message: 'private response details' }] });
      },
      logger: () => {},
    })).rejects.toMatchObject({ name: 'WorkersTelemetryQueryError', status: 403 });
    expect(forbiddenCalls).toBe(1);
  });

  it.each([408, 425])('retries the explicitly transient HTTP %i response', async (status) => {
    let calls = 0;
    await queryWorkersTelemetry(body('request-timeout'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 10_000,
      nowImpl: () => 1_000, sleepImpl: async () => {}, maxAttempts: 2,
      fetchImpl: async () => {
        calls += 1;
        return calls === 1
          ? jsonResponse(status, { success: false })
          : jsonResponse(200, { success: true, result: { ok: true } });
      },
      logger: () => {},
    });
    expect(calls).toBe(2);
  });

  it('does not sleep after the last retry or retry before a Retry-After that exceeds budget', async () => {
    let calls = 0;
    const delays: number[] = [];
    const loggerRecords: Record<string, unknown>[] = [];
    await expect(queryWorkersTelemetry(body('final-attempt'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 10_000,
      nowImpl: () => 1_000, sleepImpl: async (ms) => { delays.push(ms); }, maxAttempts: 2,
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(429, { success: false }, { 'retry-after': '1' });
      },
      logger: (record) => loggerRecords.push(record),
    })).rejects.toMatchObject({ name: 'WorkersTelemetryQueryError', status: 429 });
    expect(calls).toBe(2);
    expect(delays).toEqual([1_000]);
    expect(loggerRecords).toHaveLength(2);

    calls = 0;
    delays.length = 0;
    await expect(queryWorkersTelemetry(body('budget-expired'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 5_000,
      nowImpl: () => 1_000, sleepImpl: async (ms) => { delays.push(ms); }, maxAttempts: 4,
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(429, { success: false }, { 'retry-after': '30' });
      },
      logger: () => {},
    })).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });

  it('bounds response-body reads and logs only redacted diagnostics', async () => {
    let requestSignal: AbortSignal | undefined;
    const logs: Record<string, unknown>[] = [];
    const error = await queryWorkersTelemetry(body('diagnostic-query'), {
      accountId: 'synthetic-account', token: 'secret-token', deadlineAt: Date.now() + 1000,
      attemptTimeoutMs: 20, maxAttempts: 1, logger: (record) => logs.push(record),
      fetchImpl: async (_url, init) => {
        requestSignal = init?.signal as AbortSignal;
        return { ok: true, status: 200, headers: { get: () => null }, text: () => new Promise<string>(() => {}) };
      },
    }).catch((caught) => caught as Error & { status?: unknown });
    expect(error).toMatchObject({ name: 'WorkersTelemetryQueryError', status: 200, failureKind: 'timeout' });
    expect(requestSignal?.aborted).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('secret-token');
    expect(JSON.stringify(logs)).not.toContain('private response');
    expect(JSON.stringify(logs)).toContain('diagnostic-query');
    expect(logs[0]).toMatchObject({ status: 200, failureKind: 'timeout' });
  });

  it('preserves a 429 Retry-After received before a response-body timeout', async () => {
    let now = 1_000;
    let calls = 0;
    let firstSignal: AbortSignal | undefined;
    const delays: number[] = [];
    const logs: Record<string, unknown>[] = [];
    const result = await queryWorkersTelemetry(body('rate-limit-body-timeout'), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 70_000,
      nowImpl: () => now,
      sleepImpl: async (ms) => { delays.push(ms); now += ms; },
      attemptTimeoutMs: 10, maxAttempts: 2,
      logger: (record) => logs.push(record),
      fetchImpl: async (_url, init) => {
        calls += 1;
        if (calls > 1) return jsonResponse(200, { success: true, result: { ok: true } });
        firstSignal = init?.signal as AbortSignal;
        return {
          ok: false,
          status: 429,
          headers: { get: (name: string) => name === 'retry-after' ? '60' : null },
          text: () => new Promise<string>(() => {}),
        };
      },
    });

    expect(result).toEqual({ ok: true });
    expect(firstSignal?.aborted).toBe(true);
    expect(calls).toBe(2);
    expect(delays).toEqual([60_000]);
    expect(logs[0]).toMatchObject({
      queryId: 'rate-limit-body-timeout',
      status: 429,
      retryAfterMs: 60_000,
      failureKind: 'timeout',
    });
  });

  it.each(['timeout', 'reset'] as const)('retries a transient HTTP 200 response-body %s', async (failureKind) => {
    let calls = 0;
    const delays: number[] = [];
    const logs: Record<string, unknown>[] = [];
    const result = await queryWorkersTelemetry(body(`body-200-${failureKind}`), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: 10_000,
      nowImpl: () => 1_000,
      attemptTimeoutMs: 10, maxAttempts: 2,
      sleepImpl: async (ms) => { delays.push(ms); },
      logger: (record) => logs.push(record),
      fetchImpl: async () => {
        calls += 1;
        if (calls > 1) return jsonResponse(200, { success: true, result: { ok: true } });
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: failureKind === 'timeout'
            ? () => new Promise<string>(() => {})
            : async () => { throw Object.assign(new Error('response body reset'), { code: 'ECONNRESET' }); },
        };
      },
    });

    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(logs[0]).toMatchObject({
      queryId: `body-200-${failureKind}`,
      status: 200,
      failureKind: failureKind === 'timeout' ? 'timeout' : 'response-body',
    });
    expect(delays).toEqual([1000]);
  });

  it.each([400, 401, 403])('does not retry a body timeout after HTTP %i headers', async (status) => {
    let calls = 0;
    const delays: number[] = [];
    const error = await queryWorkersTelemetry(body(`nontransient-${status}`), {
      accountId: 'synthetic-account', token: 'synthetic-token', deadlineAt: Date.now() + 1000,
      attemptTimeoutMs: 10, maxAttempts: 4,
      sleepImpl: async (ms) => { delays.push(ms); },
      logger: () => {},
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: false,
          status,
          headers: { get: () => null },
          text: () => new Promise<string>(() => {}),
        };
      },
    }).catch((caught) => caught as Error & { status?: unknown; failureKind?: unknown });

    expect(error).toMatchObject({ name: 'WorkersTelemetryQueryError', status, failureKind: 'timeout' });
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });
});

describe('job-canon retirement evidence in day windows', () => {
  const DAY = 864e5;
  const H = 36e5;
  const base = Date.parse('2026-11-20T00:00:00Z');
  const timeframe = { from: base, to: base + 2 * DAY };
  const v2Filters = [{ key: 'v2' }];
  const v1Filters = [{ key: 'v1' }];
  // interval(length, from) decides what the fake API reports for a window.
  const run = (interval: (len: number, from: number) => number, opts: { maxRequests?: number; v1?: number } = {}) => {
    const calls: { key: string; len: number }[] = [];
    const measure = async (filters: { key: string }[], from: number, to: number) => {
      const key = filters[0].key;
      calls.push({ key, len: to - from });
      if (key === 'v1') return { count: opts.v1 ?? 0, sampleInterval: opts.v1 ? 1 : 0 };
      return { count: 100, sampleInterval: interval(to - from, from) };
    };
    return collectJobCanonDailyWindows({ measure, v2Filters, v1Filters, timeframe, ...opts } as never)
      .then((r) => ({ ...r, calls }));
  };

  it('keeps one query per day when the day window is already fine enough', async () => {
    const r = await run(() => 10);
    expect(r.v2Daily).toEqual([
      { day: '2026-11-20', count: 100, sampleInterval: 10 },
      { day: '2026-11-21', count: 100, sampleInterval: 10 },
    ]);
    expect(r.calls.filter((c) => c.key === 'v2')).toHaveLength(2);
    expect(r.calls.filter((c) => c.key === 'v1')).toHaveLength(2);
  });

  it('splits a coarse day into 6 h windows and reports the max sub-window interval', async () => {
    const r = await run((len) => (len === DAY ? 100 : 1));
    expect(r.v2Daily[0]).toEqual({ day: '2026-11-20', count: 400, sampleInterval: 1 });
    expect(r.calls.filter((c) => c.key === 'v2' && c.len === 6 * H)).toHaveLength(8);
    // v1 absence is probed on the same fine windows.
    expect(r.calls.filter((c) => c.key === 'v1' && c.len === 6 * H)).toHaveLength(8);
  });

  it('narrows to 1 h only where the 6 h window is still coarse', async () => {
    const r = await run((len, from) => (len === DAY ? 100 : len === 6 * H ? (from === base ? 50 : 10) : 2));
    expect(r.calls.filter((c) => c.key === 'v2' && c.len === H)).toHaveLength(6);
    expect(r.v2Daily[0].sampleInterval).toBe(10);
  });

  it('keeps a day above the threshold as the max of its windows', async () => {
    const r = await run(() => 100);
    expect(r.v2Daily[0].sampleInterval).toBe(100);
    expect(JOB_CANON_WINDOW_LADDER_MS).toEqual([DAY, 6 * H, H]);
  });

  it('turns an exhausted request budget into a blocking interval, not a clean day', async () => {
    const r = await run(() => 100, { maxRequests: 3 });
    expect(r.requests).toBeLessThanOrEqual(3);
    expect(r.v2Daily.every((d) => (d.sampleInterval ?? 0) > JOB_CANON_MAX_SAMPLE_INTERVAL)).toBe(true);
  });

  it('records v1 fallbacks found in any window', async () => {
    const r = await run(() => 10, { v1: 2 });
    expect(r.v1Daily.map((d) => d.count)).toEqual([2, 2]);
  });

  it('flags v1 windows skipped by the budget and blocks the receipt', async () => {
    // day 1 v2+v1, day 2 v2 = 3 requests: day 2 v1 is never queried.
    const r = await run(() => 10, { maxRequests: 3 });
    expect(r.v1UnscannedDays).toEqual(['2026-11-21']);
    const snapshot = completeJobCanonRetirementSnapshot() as Record<string, unknown>;
    snapshot.jobCanonV1UnscannedDays = r.v1UnscannedDays;
    const receipt = evaluateJobCanonV1Retirement(snapshot as never);
    expect(receipt.ready).toBe(false);
    expect(receipt.blockers).toContain('v1-scan:incomplete:2026-11-21');
  });

  it('feeds the receipt: a day that stays coarse blocks it', async () => {
    const r = await run((_len, from) => (from >= base + DAY ? 100 : 1));
    const snapshot = completeJobCanonRetirementSnapshot();
    snapshot.jobCanonV2Daily = r.v2Daily.map((d) => ({ ...d }));
    const receipt = evaluateJobCanonV1Retirement(snapshot as never);
    expect(receipt.blockers.some((b: string) => b.startsWith('sampling-interval-too-coarse:2026-11-21:100'))).toBe(true);
    expect(receipt.blockers.some((b: string) => b.includes('2026-11-20:'))).toBe(false);
  });
});

describe('request_profile lines stay out of the share denominators (F16 phase 0)', () => {
  // Invented Workers Logs sample, flat `key -> value` like the telemetry API
  // indexes it. Invocation events carry the $workers.* keys; the Worker's own
  // request_profile line carries a bare `event` plus a bare `status` (which must
  // never be mistaken for the response status).
  type Row = Record<string, string | number>;
  const UA = '$workers.event.request.headers.user-agent';
  const STATUS = '$workers.event.response.status';
  const PATH = '$workers.event.path';
  const invocation = (fields: Row): Row => ({ '$metadata.type': 'cf-worker', ...fields });
  const invocations: Row[] = [
    ...Array.from({ length: 800 }, () => invocation({ [UA]: 'Mozilla/5.0', [STATUS]: 200, [PATH]: '/en/' })),
    ...Array.from({ length: 60 }, () => invocation({ [UA]: 'Mozilla/5.0', [STATUS]: 404, [PATH]: '/en/x/' })),
    ...Array.from({ length: 90 }, () => invocation({ [UA]: 'frontaliere-bing-tree-crawler/1.0', [STATUS]: 200, [PATH]: '/en/y/' })),
    ...Array.from({ length: 20 }, () => invocation({ [UA]: 'Mozilla/5.0', [STATUS]: 200, [PATH]: '/commit-hash.txt' })),
    // Another structured log and a decoy that merely mentions the word.
    ...Array.from({ length: 10 }, () => ({ event: 'origin_failure', reason: 'origin-timeout' })),
    { '$metadata.message': 'GET https://frontaliereticino.ch/request_profile-notes/' },
  ];
  const profileLines: Row[] = Array.from({ length: 1_000 }, (_, i) => ({
    event: REQUEST_PROFILE_EVENT,
    class: i % 3 === 0 ? 'scaduto' : 'annuncio',
    subrequests: 2,
    overlapped: 0,
    status: i % 2 === 0 ? 404 : 200,
  }));

  type Filter = { key: string; operation: string; value: string | number };
  const counter = (rows: Row[]) => async (...filters: Filter[]) => rows.filter((row) => filters.every((f) => {
    const actual = row[f.key];
    if (f.operation === 'eq') return actual === f.value;
    if (f.operation === 'includes') return String(actual ?? '').includes(String(f.value));
    throw new Error(`unsupported operation ${f.operation}`);
  })).length;

  async function snapshotOf(rows: Row[]) {
    const count = counter(rows);
    const { total, requestProfileEvents } = await countInvocationEvents(count);
    return {
      ...healthy,
      total,
      requestProfileEvents,
      count404: await count({ key: STATUS, operation: 'eq', value: 404 }),
      internalCrawlerRequests: await count({ key: UA, operation: 'includes', value: 'frontaliere-bing-tree-crawler' }),
      versionRequests: await count({ key: PATH, operation: 'eq', value: '/commit-hash.txt' }),
      topUserAgents: [{ ua: 'Mozilla/5.0', count: await count({ key: UA, operation: 'eq', value: 'Mozilla/5.0' }) }],
    };
  }

  it('keeps total and every share what they were without the request_profile lines', async () => {
    const without = await snapshotOf(invocations);
    const mixed = await snapshotOf([...invocations.slice(0, 500), ...profileLines, ...invocations.slice(500)]);

    expect(without.total).toBe(invocations.length);
    expect(mixed.total).toBe(without.total);
    expect(mixed.requestProfileEvents).toBe(1_000);
    expect(without.requestProfileEvents).toBe(0);
    // The bare `status` of the profile lines never reaches the response-status filter.
    expect(mixed.count404).toBe(60);
    expect(mixed.internalCrawlerRequests).toBe(without.internalCrawlerRequests);
    expect(mixed.versionRequests).toBe(without.versionRequests);

    // Every check except the log budget (which bills the profile lines on purpose).
    const shares = (snapshot: typeof mixed) => evaluateChecks(snapshot, before)
      .filter((check) => check.id !== 'log-budget')
      .map((check) => [check.id, check.value, check.failed]);
    expect(shares(mixed)).toEqual(shares(without));
  });

  it('would have diluted the shares if the lines were counted, which is what the exclusion prevents', async () => {
    const mixedRows = [...invocations, ...profileLines];
    const naiveTotal = await counter(mixedRows)();
    expect(naiveTotal).toBe(invocations.length + profileLines.length);
    expect(60 / naiveTotal).toBeLessThan(0.5 * (60 / invocations.length));
    const { total } = await countInvocationEvents(counter(mixedRows));
    expect(total).toBe(invocations.length);
  });

  it('recognises the lines by their structured event field, not by a substring', async () => {
    const decoyOnly = [{ '$metadata.message': 'request_profile' }, { event: 'request_profile_notes' }];
    const { total, requestProfileEvents } = await countInvocationEvents(counter(decoyOnly));
    expect(requestProfileEvents).toBe(0);
    expect(total).toBe(2);
  });

  it('includes the profile lines in the stored stream volume without counting them twice', async () => {
    const snapshot = await snapshotOf([...invocations, ...profileLines]);
    const value = (requestProfileEvents: number) => evaluateChecks({
      ...snapshot,
      requestProfileEvents,
      workerLogSamplingBuckets: logBuckets.map((bucket) => ({ ...bucket, count: 1_000_000 })),
    }, before).find(({ id }) => id === 'log-budget')?.value;
    expect(value(snapshot.requestProfileEvents)).toBe('~18 GB/mese, ~4.1 GB-mese, sampling 0.1');
    expect(value(500_000)).toBe(value(snapshot.requestProfileEvents));
  });
});
