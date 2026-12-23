import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPIRED_SWEEP_PHASE, ExpiredSweepClock } from '../build-plugins/shared/jobsSeoProfiler';

const PLUGIN = fs.readFileSync(path.resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

/** `total=1.500s rest=0.200s body=1.300s/2` as milliseconds by name. */
const parse = (summary: string): Record<string, number> => Object.fromEntries(
  summary.split(' ').map((entry) => entry.split('=')).map(([name, value]) => [name, Math.round(Number.parseFloat(value) * 1000)]),
);

describe('expired sweep clock', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('charges each interval to the phase being left and adds up to the total', () => {
    let now = 5_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const clock = new ExpiredSweepClock();
    now += 40.4;
    clock.enter(EXPIRED_SWEEP_PHASE.archiveRead);
    now += 100.3;
    clock.enter(EXPIRED_SWEEP_PHASE.body);
    now += 1_000.3;
    clock.enter(EXPIRED_SWEEP_PHASE.rest);
    now += 10.3;
    clock.enter(EXPIRED_SWEEP_PHASE.body);
    now += 500.4;

    // Longest first; a phase never entered is not printed.
    expect(clock.summary()).toBe('total=1.652s rest=0.051s body=1.501s/2 archiveRead=0.100s/1');
    const { total, ...entries } = parse(clock.summary());
    expect(Object.values(entries).reduce((sum, ms) => sum + ms, 0)).toBe(total);
  });

  it('gives every phase its own slot', () => {
    const slots = Object.values(EXPIRED_SWEEP_PHASE);
    expect([...slots].sort((left, right) => left - right)).toEqual(slots.map((_, index) => index));
  });

  it('is entered by the sweep for every phase, between its start and its summary', () => {
    const start = PLUGIN.indexOf('expiredSweepClock = new ExpiredSweepClock();');
    const end = PLUGIN.indexOf('expiredSweepClock.summary()');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const helpers = PLUGIN.slice(PLUGIN.indexOf('const logExpiredSweepProgress ='), PLUGIN.indexOf('const progressiveExpiredReleaseEnabled ='));
    const sweep = helpers + PLUGIN.slice(start, end);
    const missing = Object.keys(EXPIRED_SWEEP_PHASE)
      .filter((phase) => !sweep.includes(`expiredSweepClock.enter(EXPIRED_SWEEP_PHASE.${phase});`));
    expect(missing).toEqual([]);
    expect(PLUGIN.split('expiredSweepClock.enter(').length).toBe(sweep.split('expiredSweepClock.enter(').length);
  });
});
