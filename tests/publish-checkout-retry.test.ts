import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';

// Publish runs 50419741209 and 50381675712 died in `git checkout` of a sparse
// (blob:none) checkout: "could not fetch <sha> from promisor remote" after a
// 300 s connection timeout. actions/checkout does not retry that step, so every
// sparse checkout of the publisher workflows carries a bounded retry.
const WORKFLOWS = ['deploy-publish.yml', 'post-deploy-validate-dist.yml'];

function sparseCheckouts(file: string) {
  const workflow = YAML.parse(readFileSync(resolve(import.meta.dirname, '../.github/workflows', file), 'utf8')) as any;
  const rows: Array<{ job: string; step: any; next: any; minutes: number }> = [];
  for (const [job, definition] of Object.entries<any>(workflow.jobs)) {
    const steps: any[] = definition.steps ?? [];
    steps.forEach((step, index) => {
      if (String(step.uses ?? '').startsWith('actions/checkout@') && step.with?.['sparse-checkout']) {
        rows.push({ job, step, next: steps[index + 1], minutes: Number(definition['timeout-minutes']) });
      }
    });
  }
  return rows;
}

describe.each(WORKFLOWS)('%s: sparse checkouts survive a hung partial-clone fetch', (file) => {
  const rows = sparseCheckouts(file);

  it('finds the sparse checkouts', () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  it.each(rows.map((row) => [`${row.job} / ${row.step.name}`, row] as const))('%s is retried at most twice more, then fails plainly', (_label, { step, next, minutes }) => {
    expect(step.id).toMatch(/^checkout_/u);
    expect(step['continue-on-error']).toBe(true);
    // the retry is the very next step and runs only when the checkout failed
    expect(next?.if).toBe(`steps.${step.id}.outcome == 'failure'`);
    expect(next.env.CHECKOUT_REF).toBeTruthy();
    expect(next.env.CHECKOUT_DIR).toContain('${{ github.workspace }}');
    const run = String(next.run);
    // bounded: two retries with a growing wait, every git call under a timeout
    expect(run).toContain('for wait_s in 10 30; do');
    expect(run).toContain('timeout 60 git');
    expect(run).toContain('timeout 90 git checkout');
    // never turns a failed sparse setup into a full checkout
    expect(run).toContain('not retrying a full checkout');
    expect(run).toContain('--filter=blob:none');
    // the end of the retry is a failure, never a pass
    expect(run.trim().endsWith('exit 1')).toBe(true);
    expect(next['continue-on-error']).toBeUndefined();
    // the job outlives the whole budget: the 300 s the action can hang, both waits,
    // both rounds (60 s fetch + 90 s checkout each) and two minutes of remaining work
    expect(minutes * 60).toBeGreaterThanOrEqual(300 + 10 + (60 + 90) + 30 + (60 + 90) + 120);
  });

  it('keeps the checkout ids unique inside each job', () => {
    const seen = new Set<string>();
    for (const { job, step } of rows) {
      const key = `${job}:${step.id}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });
});
