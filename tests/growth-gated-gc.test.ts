import { describe, expect, it } from 'vitest';
import { createGrowthGatedGc, LOOP_GC_MIN_GROWTH_BYTES } from '../build-plugins/shared/growthGatedGc';

const MB = 1024 * 1024;

function harness(startMb: number, minGrowthMb = 256) {
  const memory = { heapUsed: startMb * MB, arrayBuffers: 0 };
  let runs = 0;
  let clock = 0;
  const gate = createGrowthGatedGc({
    gc: () => {
      runs += 1;
      clock += 2000;
      memory.heapUsed = startMb * MB;
      memory.arrayBuffers = 0;
      return true;
    },
    minGrowthBytes: minGrowthMb * MB,
    sample: () => memory,
    now: () => clock,
  });
  return { gate, memory, runs: () => runs };
}

describe('growth-gated loop GC', () => {
  it('does not collect while the loop has produced less garbage than the threshold', () => {
    const { gate, memory, runs } = harness(4800);
    for (let i = 0; i < 128; i += 1) {
      memory.heapUsed += MB;
      expect(gate.maybeCollect()).toBe(false);
    }
    expect(runs()).toBe(0);
    expect(gate.stats.checks).toBe(128);
  });

  it('bounds the garbage: it collects each time growth reaches the threshold', () => {
    const { gate, memory, runs } = harness(4800);
    let peak = 0;
    for (let i = 0; i < 1024; i += 1) {
      memory.heapUsed += MB;
      peak = Math.max(peak, memory.heapUsed);
      gate.maybeCollect();
    }
    expect(runs()).toBe(4);
    expect(peak).toBeLessThanOrEqual((4800 + 256) * MB);
    expect(gate.stats).toMatchObject({ collections: 4, wallMs: 8000 });
  });

  it('counts array buffers, which streamed files grow instead of the heap', () => {
    const { gate, memory, runs } = harness(4800);
    memory.arrayBuffers = 300 * MB;
    expect(gate.maybeCollect()).toBe(true);
    expect(runs()).toBe(1);
  });

  it('follows the baseline down when V8 collected on its own', () => {
    const { gate, memory } = harness(4800);
    memory.heapUsed = 4000 * MB;
    expect(gate.maybeCollect()).toBe(false);
    memory.heapUsed = 4300 * MB;
    expect(gate.maybeCollect()).toBe(true);
  });

  it('collects unconditionally at a phase boundary and reports a missing gc', () => {
    const { gate, runs } = harness(4800);
    expect(gate.collect()).toBe(true);
    expect(runs()).toBe(1);
    const absent = createGrowthGatedGc({ gc: () => false });
    expect(absent.collect()).toBe(false);
    expect(absent.stats.collections).toBe(0);
    expect(LOOP_GC_MIN_GROWTH_BYTES).toBe(256 * MB);
  });
});
