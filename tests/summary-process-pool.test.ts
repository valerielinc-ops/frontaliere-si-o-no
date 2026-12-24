import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { parseProcessLimit, runBounded } from '../scripts/lib/summary-process-pool.mjs';

const tick = () => new Promise((done) => { setTimeout(done, 1); });

describe('related-search summary processes', () => {
  it('runs every item once and never more than the limit at a time', async () => {
    let running = 0;
    let peak = 0;
    const seen: string[] = [];
    await runBounded(['it', 'en', 'de', 'fr'], 2, async (locale: string, index: number) => {
      running += 1;
      peak = Math.max(peak, running);
      await tick();
      seen[index] = locale;
      running -= 1;
    });
    expect(peak).toBe(2);
    expect(seen).toEqual(['it', 'en', 'de', 'fr']);
  });

  it('rejects with the first failure and starts nothing after it', async () => {
    const started: string[] = [];
    await expect(runBounded(['it', 'en', 'de', 'fr'], 2, async (locale: string) => {
      started.push(locale);
      if (locale === 'it') throw new Error('it failed');
      await tick();
    })).rejects.toThrow('it failed');
    await tick();
    await tick();
    expect(started).toEqual(['it', 'en']);
  });

  it('falls back to the default on anything that is not a positive whole number', () => {
    for (const raw of [undefined, '', '0', '-1', '2.5', 'x']) expect(parseProcessLimit(raw, 2, 4)).toBe(2);
    expect(parseProcessLimit('3', 2, 4)).toBe(3);
    expect(parseProcessLimit('9', 2, 4)).toBe(4);
  });

  it('keeps prep at two processes: four do not fit its 16 GB runner', () => {
    const deploy = YAML.parse(readFileSync(resolve(import.meta.dirname, '../.github/workflows/deploy.yml'), 'utf8'));
    const step = deploy.jobs.prep.steps.find((s: { name?: string }) => s.name === 'Generate shared related-search matching summary');
    expect(step.env.RELATED_SEARCH_SUMMARY_PROCESSES).toBe('2');
  });
});
