import { describe, expect, it } from 'vitest';
import {
  isTraceRetryDue,
  reviveStaleNoCareersCandidates,
  reviveUnresolvedDomainCandidates,
} from '../scripts/lib/prospector/candidate-store.mjs';
import { isFrontierCanton } from '../scripts/lib/prospector/coverage-priority.mjs';
import {
  prioritizeTraceCandidates,
  summarizeLaneOutcomes,
  summarizeTraceSelection,
  traceLane,
} from '../scripts/lib/prospector/trace-priority.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-12-23T03:17:00Z');
const daysAgo = (days: number) => new Date(now - days * DAY).toISOString();
type Row = Record<string, any>;

function rows(count: number, prefix: string, fields: Row): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `${prefix}-${i}`, status: 'new', canton: 'TI', sources: ['osm'], firstSeenAt: daysAgo(60), ...fields,
  }));
}

const site = { domain: 'employer.example' };
const attempted = { traceAttempts: 1, traceLastAttemptAt: daysAgo(30), traceRetryAt: daysAgo(1), traceRetryable: true };
const laneCounts = (selected: Row[]) => {
  const counts: Row = { A: 0, B: 0, C: 0 };
  for (const candidate of selected) counts[traceLane(candidate)] += 1;
  return counts;
};

describe('TRACE lanes', () => {
  it('puts every candidate in one lane, with a past attempt outranking a known site', () => {
    expect(traceLane({ careersUrl: 'https://employer.example/jobs' })).toBe('A');
    expect(traceLane(site)).toBe('A');
    expect(traceLane({ name: 'Rossi SA' })).toBe('B');
    expect(traceLane({ domain: ' ' })).toBe('B');
    // A mailbox domain still has to be verified by the resolver.
    expect(traceLane({ emailDomainHints: ['employer.example'] })).toBe('B');
    expect(traceLane({ ...site, ...attempted })).toBe('C');
    // Deferred on evidence shared with another candidate: no attempt is counted.
    expect(traceLane({ traceRetryable: true, traceRetryAt: daysAgo(1) })).toBe('C');
  });

  it('counts requeued verdicts as retries although their retry date is cleared', () => {
    const candidates: Row = {
      site: { key: 'site', status: 'dead', reason: 'nessuna pagina carriere', ...site, firstSeenAt: daysAgo(90) },
      name: { key: 'name', status: 'new', name: 'Rossi SA', reason: 'dominio non risolto', firstSeenAt: '2026-09-01T00:00:00.000Z' },
    };
    const store: any = { candidates };
    reviveStaleNoCareersCandidates(store, { now, ledgerFile: null });
    reviveUnresolvedDomainCandidates(store, { ledgerFile: null });
    for (const candidate of Object.values(candidates)) {
      expect(candidate).toMatchObject({ status: 'new', traceRetryAt: null });
      expect(isTraceRetryDue(candidate, now)).toBe(true);
      expect(traceLane(candidate)).toBe('C');
    }
  });

  it('caps retries at one in five, in the batch and in each of its prefixes', () => {
    const queue = [
      ...rows(400, 'retry', { ...attempted, careersUrl: 'https://employer.example/jobs' }),
      ...rows(200, 'site', site),
      ...rows(200, 'name', {}),
    ];
    const selected = prioritizeTraceCandidates(queue, 100, now);
    expect(new Set(selected).size).toBe(100);
    expect(laneCounts(selected)).toMatchObject({ C: 20 });
    expect(laneCounts(selected).A).toBeGreaterThan(0);
    expect(laneCounts(selected).B).toBeGreaterThan(0);
    let retries = 0;
    selected.forEach((candidate, index) => {
      if (traceLane(candidate) === 'C') retries += 1;
      expect(4 * retries).toBeLessThanOrEqual(index + 1 - retries);
    });
  });

  it('leaves slots free when first attempts run out, and gives unused retry slots back', () => {
    const queue = [...rows(400, 'retry', attempted), ...rows(10, 'site', site)];
    const short = prioritizeTraceCandidates(queue, 100, now);
    expect(laneCounts(short)).toEqual({ A: 10, B: 0, C: 2 });
    expect(summarizeTraceSelection(queue, short, 100)).toMatchObject({
      freeSlots: 88, lanes: { A: { due: 10, selected: 10 }, B: { due: 0, selected: 0 }, C: { due: 400, selected: 2 } },
    });
    expect(prioritizeTraceCandidates(rows(50, 'retry', attempted), 100, now)).toEqual([]);

    const fewRetries = [...rows(3, 'retry', attempted), ...rows(200, 'site', site)];
    expect(laneCounts(prioritizeTraceCandidates(fewRetries, 100, now))).toEqual({ A: 97, B: 0, C: 3 });
  });

  it('keeps the 20% for the other cantons whichever lane can supply it', () => {
    const outside = (selected: Row[]) => selected.filter((candidate) => !isFrontierCanton(candidate)).length;
    const zurich = { canton: 'ZH' };
    const pools = {
      both: [...rows(200, 'r', attempted), ...rows(200, 'rz', { ...attempted, ...zurich }), ...rows(200, 's', site), ...rows(200, 'sz', { ...site, ...zurich })],
      onlyFirst: [...rows(200, 'r', attempted), ...rows(200, 's', site), ...rows(200, 'sz', { ...site, ...zurich })],
      onlyRetries: [...rows(200, 'r', attempted), ...rows(200, 'rz', { ...attempted, ...zurich }), ...rows(200, 's', site)],
    };
    for (const pool of Object.values(pools)) {
      const selected = prioritizeTraceCandidates(pool, 100, now);
      expect(laneCounts(selected)).toMatchObject({ A: 80, C: 20 });
      expect(outside(selected)).toBe(20);
      expect(summarizeTraceSelection(pool, selected, 100).restQuotaDeficit).toBe(0);
    }
  });

  it('uses aged slots to cover quiet cantons without changing the geographic share', () => {
    const quietCantons = ['AR', 'UR', 'OW', 'GL', 'AI'];
    const queue = [
      ...rows(1_000, 'frontier', site),
      ...rows(1_000, 'retry', attempted),
      ...rows(1_000, 'dominant', { canton: 'ZH', firstSeenAt: daysAgo(180) }),
      ...quietCantons.flatMap((canton) => rows(200, canton, { canton })),
    ];
    const selected = prioritizeTraceCandidates(queue, 1_000, now);
    const summary = summarizeTraceSelection(queue, selected, 1_000);

    expect(new Set(selected).size).toBe(1_000);
    expect(laneCounts(selected).C).toBe(200);
    expect(selected.filter((candidate) => !isFrontierCanton(candidate))).toHaveLength(200);
    expect(summary.restQuotaDeficit).toBe(0);
    for (const canton of quietCantons) {
      expect(summary.cantons[canton].selected, canton).toBeGreaterThan(0);
    }
  });

  it('serves canton coverage and both sources across days with one aged slot', () => {
    const queue = [
      ...rows(20, 'dominant', { canton: 'ZH', firstSeenAt: daysAgo(180) }),
      ...rows(1, 'quiet-canton', { canton: 'UR' }),
      ...rows(1, 'quiet-source', { canton: 'ZH', sources: ['zefix'] }),
    ];
    const aged = Array.from({ length: 10 }, (_, day) => prioritizeTraceCandidates(queue, 3, now + day * DAY)[2]);
    expect(aged.some(({ canton }) => canton === 'UR')).toBe(true);
    expect(aged.some(({ sources }) => sources[0] === 'zefix')).toBe(true);
    expect(aged.some(({ key }) => key.startsWith('dominant'))).toBe(true);
  });

  it('reports the missing canton slots instead of exceeding the retry cap', () => {
    // 82 first attempts allow 20 retries, but the quota for 102 slots is 21.
    const queue = [...rows(82, 's', site), ...rows(200, 'rz', { ...attempted, canton: 'ZH' })];
    const selected = prioritizeTraceCandidates(queue, 104, now);
    expect(laneCounts(selected)).toEqual({ A: 82, B: 0, C: 20 });
    expect(summarizeTraceSelection(queue, selected, 104)).toMatchObject({ freeSlots: 2, restQuotaDeficit: 1 });
  });

  it('totals outcomes, reasons and time for each lane', () => {
    const summary = summarizeLaneOutcomes(['A', 'A', 'B', 'C', 'C'], [
      { verdict: 'traced' },
      { verdict: 'dead', reason: 'nessuna pagina carriere' },
      { verdict: 'application_tenant' },
      { verdict: 'retry', reason: 'dominio non risolto' },
      null,
    ], [10, 20, 30, 40, 50]);
    expect(summary.A).toEqual({
      attempted: 2, traced: 1, retry: 0, dead: 1, failed: 0, durationMs: 30, reasons: { 'nessuna pagina carriere': 1 },
    });
    expect(summary.B).toMatchObject({ attempted: 1, traced: 1 });
    expect(summary.C).toMatchObject({ attempted: 2, retry: 1, failed: 1, durationMs: 90, reasons: { 'dominio non risolto': 1 } });
  });
});
