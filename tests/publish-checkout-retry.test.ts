import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';

// Publish runs 50419741209 and 50381675712 died in `git checkout` of a sparse
// (blob:none) checkout: "could not fetch <sha> from promisor remote" after a
// 300 s connection timeout. actions/checkout does not retry that step, so every
// sparse checkout of the publisher workflows carries a bounded retry.
const WORKFLOWS = ['deploy-publish.yml', 'post-deploy-validate-dist.yml', 'post-deploy-validate-live.yml'];

// Worst case of one sparse checkout: the 300 s the action can hang, the wait of 10 s,
// a round of 60 s fetch + 90 s checkout, the wait of 30 s and a second round.
const CHECKOUT_WORST_CASE_SECONDS = 300 + 10 + (60 + 90) + 30 + (60 + 90);

// Longest measured time (s) of everything except the checkout steps, per job, over
// the last seven publish runs 50381675712 .. 50517999901 (19-12-2026, three of them red).
// `recover-legacy-publish-contract` was skipped in all seven, so it has no measurement:
// its 300 s is the hard cap of its only work step (HARD_CAPPED_STEPS), which bounds the job
// by construction.
const MEASURED_WORK_SECONDS: Record<string, number> = {
  'validate-source-build': 200,
  'resolve-publish-plan': 242,
  'recover-legacy-publish-contract': 300,
  'resolve-publish-receipts': 31,
  'preflight-section-tree-layouts': 25,
  'push-it-shard-groups': 814,
  'publish-nonit-shards': 6222,
  'commit-it-dist-history': 197,
  'resolve-nonit-publish': 18,
  deploy: 67,
  'report-failure': 15,
  'fast-gate': 82,
  'validate-dist-report': 20,
  // Run 50791949841 (21-12-2026), checkout excluded.
  'validate-live': 220,
};

// Jobs whose non-checkout work is bounded by a `timeout-minutes` on the step itself.
const HARD_CAPPED_STEPS: Record<string, { step: string; seconds: number }> = {
  'recover-legacy-publish-contract': { step: 'Enqueue one current build for the legacy source contract', seconds: 300 },
};

// A job without `timeout-minutes` gets GitHub's own limit.
const GITHUB_DEFAULT_TIMEOUT_MINUTES = 360;

// timeout >= retry budget of every sparse checkout + twice the longest measured work + 300 s.
const requiredSeconds = (checkouts: number, measured: number) => checkouts * CHECKOUT_WORST_CASE_SECONDS + 2 * measured + 300;

function sparseCheckouts(file: string) {
  const workflow = YAML.parse(readFileSync(resolve(import.meta.dirname, '../.github/workflows', file), 'utf8')) as any;
  const rows: Array<{ job: string; step: any; next: any; minutes: number }> = [];
  for (const [job, definition] of Object.entries<any>(workflow.jobs)) {
    const steps: any[] = definition.steps ?? [];
    steps.forEach((step, index) => {
      if (String(step.uses ?? '').startsWith('actions/checkout@') && step.with?.['sparse-checkout']) {
        rows.push({ job, step, next: steps[index + 1], minutes: Number(definition['timeout-minutes'] ?? GITHUB_DEFAULT_TIMEOUT_MINUTES) });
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
  });

  it('gives every job with sparse checkouts a timeout above the retry budget plus the measured work', () => {
    const perJob = new Map<string, number>();
    for (const { job } of rows) perJob.set(job, (perJob.get(job) ?? 0) + 1);
    for (const [job, checkouts] of perJob) {
      const measured = MEASURED_WORK_SECONDS[job];
      expect(measured, `${job}: measure the steps after the checkout on the latest green runs and add them to MEASURED_WORK_SECONDS`).toBeTypeOf('number');
      const minutes = rows.find((row) => row.job === job)!.minutes;
      expect(minutes * 60, job).toBeGreaterThanOrEqual(requiredSeconds(checkouts, measured));
    }
  });

  it('bounds by construction the jobs that have no measurement', () => {
    const workflow = YAML.parse(readFileSync(resolve(import.meta.dirname, '../.github/workflows', file), 'utf8')) as any;
    for (const [job, { step, seconds }] of Object.entries(HARD_CAPPED_STEPS)) {
      if (!workflow.jobs[job]) continue;
      const found = (workflow.jobs[job].steps as any[]).filter((candidate) => candidate.name === step);
      expect(found.length, `${job}: step "${step}"`).toBe(1);
      expect(found[0]['timeout-minutes'] * 60, job).toBeLessThanOrEqual(seconds);
      expect(MEASURED_WORK_SECONDS[job], job).toBe(seconds);
    }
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
