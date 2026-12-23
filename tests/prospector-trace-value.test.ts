import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { candidateValue } from '../scripts/lib/prospector/coverage-priority.mjs';
import {
  loadSourceYields,
  measureSourceYields,
  sourceWeightFor,
  SOURCE_YIELD_MIN_SAMPLE,
} from '../scripts/lib/prospector/source-yield.mjs';
import {
  prioritizeTraceCandidates,
  summarizeTraceSelection,
  traceValue,
} from '../scripts/lib/prospector/trace-priority.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-12-23T03:17:00Z');
const daysAgo = (days: number) => new Date(now - days * DAY).toISOString();
type Row = Record<string, any>;

function rows(count: number, prefix: string, fields: Row): Row[] {
  return Array.from({ length: count }, (_, i) => ({ key: `${prefix}-${i}`, firstSeenAt: daysAgo(60), ...fields }));
}

const staleSeco = { canton: 'TI', sources: ['seco'], adCount: 3, sourceSeenAt: { seco: daysAgo(100) } };
const freshSeco = { canton: 'TI', sources: ['seco'], name: 'Hamilton AG', adCount: 2, sourceSeenAt: { seco: daysAgo(1) } };

/** One TRACE attempt per candidate; the first `validated` ones succeed later. */
function history(source: string, attempted: number, validated: number, age = 30) {
  const candidates: Row = {};
  const events: Row[] = [];
  for (let i = 0; i < attempted; i += 1) {
    const key = `${source}-${i}`;
    candidates[key] = { key, sources: [source] };
    events.push(i % 2
      ? { eventType: 'candidate_attempt', phase: 'trace', key, at: daysAgo(age) }
      : { eventType: 'candidate_transition', phase: 'trace', from: 'new', to: 'traced', key, at: daysAgo(age) });
    if (i < validated) {
      events.push({ eventType: 'candidate_transition', phase: 'validate', from: 'synthesized', to: 'validated', key, at: daysAgo(age - 1) });
    }
  }
  return { candidates, events };
}

function merge(...parts: ReturnType<typeof history>[]) {
  return {
    store: { candidates: Object.assign({}, ...parts.map((part) => part.candidates)), candidateAliases: {} as Record<string, string> },
    events: parts.flatMap((part) => part.events),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('TRACE value score', () => {
  it('gives an uncounted candidate a neutral value only in TRACE', () => {
    const uncounted = { canton: 'TI', sources: ['zefix'] };
    expect(traceValue(uncounted, now)).toMatchObject({ score: 5, count: 1, countEvidence: 'unknown', freshness: 1 });
    expect(candidateValue(uncounted, now)).toMatchObject({ score: 0, count: 0 });
    expect(traceValue(staleSeco, now)).toMatchObject({ score: 7.5, count: 3, countEvidence: 'observed' });
  });

  it('multiplies the score by the measured yield of the best source', () => {
    const yields = { seco: { weight: 1.3 }, zefix: { weight: 0.5 } };
    expect(traceValue({ canton: 'TI', sources: ['zefix'] }, now, yields).score).toBe(2.5);
    expect(sourceWeightFor({ sources: ['zefix', 'seco'] }, yields)).toBe(1.3);
    expect(sourceWeightFor({ sources: ['tenant:umantis.com'] }, yields)).toBe(1);
    expect(sourceWeightFor({}, yields)).toBe(1);
  });

  it('keeps a slot for every source even when higher scores fill the bucket', () => {
    const seco = rows(500, 'seco', staleSeco);
    const zefix = rows(50, 'zefix', { canton: 'TI', sources: ['zefix'], firstSeenAt: daysAgo(20) });
    const selected = prioritizeTraceCandidates([...seco, ...zefix], 100, now, { zefix: { weight: 0.5 } });
    expect(new Set(selected).size).toBe(100);
    expect(selected.filter(({ sources }) => sources[0] === 'zefix')).toHaveLength(10);
  });

  it('serves the longest waiting candidate first and sends an attempted one to the back', () => {
    const queue = rows(40, 'row', { ...staleSeco, traceLastAttemptAt: daysAgo(30) });
    queue.push({ ...staleSeco, key: 'low-and-old', adCount: 1, traceLastAttemptAt: daysAgo(200) });
    const pick = () => prioritizeTraceCandidates([...queue, ...rows(20, 'first', staleSeco)], 25, now).map(({ key }) => key);
    expect(pick()).toContain('low-and-old');
    queue.at(-1)!.traceLastAttemptAt = daysAgo(1);
    expect(pick()).not.toContain('low-and-old');
  });

  it('does not let fresh SECO demand take the whole pool', () => {
    const selected = prioritizeTraceCandidates([
      ...rows(300, 'fresh', freshSeco),
      ...rows(300, 'osm', { canton: 'TI', sources: ['osm'], domain: 'employer.example' }),
    ], 100, now);
    expect(selected.filter(({ sources }) => sources[0] === 'seco')).toHaveLength(80);
    expect(selected.filter(({ sources }) => sources[0] === 'osm')).toHaveLength(20);
  });

  it('eventually reaches every candidate while better ones keep arriving', () => {
    const weak = rows(30, 'weak', { canton: 'SG', sources: ['zefix'], firstSeenAt: daysAgo(10) });
    const waiting = new Set<Row>(weak);
    for (let round = 0; round < 40 && waiting.size; round += 1) {
      const strong = rows(100, `strong-${round}`, { ...staleSeco, firstSeenAt: daysAgo(0) });
      for (const row of prioritizeTraceCandidates([...waiting, ...strong], 10, now + round * DAY)) waiting.delete(row);
    }
    expect(waiting.size).toBe(0);
  });

  it('returns every candidate once when the limit covers the queue', () => {
    const queue = [
      ...rows(20, 'fresh', freshSeco),
      ...rows(20, 'stale', staleSeco),
      ...rows(20, 'osm', { canton: 'ZH', sources: ['osm'], domain: 'employer.example' }),
    ];
    expect(new Set(prioritizeTraceCandidates(queue, 1000, now)).size).toBe(60);
  });

  it('reports the batch and names the groups left without a slot', () => {
    const queue = [...rows(50, 'seco', staleSeco), ...rows(50, 'zefix', { canton: 'GR', sources: ['zefix'] })];
    const summary = summarizeTraceSelection(queue, queue.slice(0, 10));
    expect(summary).toMatchObject({
      due: 100, selected: 10, knownVacancies: 30, starved: ['zefix', 'GR'],
      sources: { seco: { due: 50, selected: 10 }, zefix: { due: 50, selected: 0 } },
    });
  });
});

describe('source yield', () => {
  it('weights sources against the average and bounds the result', () => {
    const { store, events } = merge(history('seco', 400, 20), history('osm', 400, 0), history('web', 400, 13));
    const yields = measureSourceYields(events, store, now);
    expect(yields.seco).toEqual({ attempted: 400, validated: 20, weight: 1.5 });
    expect(yields.osm).toEqual({ attempted: 400, validated: 0, weight: 0.5 });
    expect(yields.web.weight).toBeCloseTo(13 / 11, 5);
  });

  it('stays neutral for small samples and ignores attempts too recent to judge', () => {
    const { store, events } = merge(
      history('seco', 400, 20),
      history('census', SOURCE_YIELD_MIN_SAMPLE - 1, 0),
      history('zefix', 400, 0, 5),
    );
    const yields = measureSourceYields(events, store, now);
    expect(yields.census.weight).toBe(1);
    expect(yields.zefix).toBeUndefined();
  });

  it('follows merged keys and does not credit validations without a TRACE attempt', () => {
    const { store, events } = merge(history('seco', 1, 1));
    store.candidates.canonical = { ...store.candidates['seco-0'], key: 'canonical' };
    delete store.candidates['seco-0'];
    store.candidateAliases = { 'seco-0': 'canonical' };
    store.candidates.direct = { key: 'direct', sources: ['web'] };
    events.push({ eventType: 'candidate_transition', phase: 'validate', to: 'validated', key: 'direct', at: daysAgo(20) });
    expect(measureSourceYields(events, store, now)).toEqual({ seco: { attempted: 1, validated: 1, weight: 1 } });
  });

  it('falls back to neutral with a warning when the ledger is missing or damaged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-yield-'));
    const file = path.join(dir, 'ledger.jsonl');
    const { store, events } = merge(history('seco', 2, 1));
    try {
      expect(loadSourceYields(store, { file, now })).toEqual({});
      fs.writeFileSync(file, `${events.map((event) => JSON.stringify(event)).join('\n')}\n<<<<<<< HEAD\n`);
      expect(loadSourceYields(store, { file, now }).seco.attempted).toBe(2);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
