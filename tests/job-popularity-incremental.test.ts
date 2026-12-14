import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

/**
 * The daily popularity snapshot went incremental because `job_views` grew from
 * ~2.9k documents to 66.107 (measured against production on 2026-08-24) while
 * the script kept reading all of them — 66k reads a day to move a handful of
 * counters.
 *
 * The incremental path rests on one thing the script cannot enforce alone: the
 * metadata file has to survive the run, i.e. the workflow has to commit it.
 * If it does not, `readPreviousSnapshot()` returns null forever and every run
 * silently falls back to the full scan — green, correct, and back to the old
 * bill. That pair is what this file guards.
 */
const ROOT = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('job popularity snapshot stays incremental', () => {
  const script = read('scripts/fetch-job-popularity.mjs');
  const workflow = read('.github/workflows/refresh-job-popularity.yml');

  it('narrows the read to documents touched since the last scan', () => {
    expect(script).toContain("where('lastViewed', '>=', previous.since)");
  });

  it('projects the read down to the field it uses', () => {
    // Firestore bills the read either way; the projection is what the egress
    // line responds to.
    expect(script).toContain(".select('views')");
  });

  it('keeps a full-scan floor, which is what bounds a deleted document', () => {
    expect(script).toContain('FULL_SCAN_MAX_AGE_MS');
    expect(script).toContain("process.argv.includes('--full')");
  });

  it('clears the metadata when it falls back to an empty snapshot', () => {
    // The finding this test exists for: writeFallback() overwrites the map
    // with `{}` on any failure (missing credentials, Firestore unreachable).
    // Before the incremental path that was self-healing — the next run was a
    // full scan. Leaving a fresh `scannedAt` beside an empty map would make
    // the next run treat `{}` as a legitimate baseline and merge onto
    // nothing, stretching one bad run into up to 7 days of lost popularity
    // data that feeds the newsletter ranking.
    const fallback = script.slice(script.indexOf('function writeFallback'));
    expect(fallback).toContain('fs.rmSync(META_PATH');
  });

  it('keeps the metadata tracked, so the workflow pathspec always matches', () => {
    // The workflow stages the metadata with `git add -A <pathspec>`. That form
    // also stages the REMOVAL writeFallback() performs — but a pathspec that
    // matches neither the worktree nor the index is a hard error under
    // `bash -e`. A committed seed is what guarantees the index match on every
    // run, including the first one after a failed fetch.
    expect(fs.existsSync(path.join(ROOT, 'data/job-popularity.meta.json'))).toBe(true);
    const seed = JSON.parse(read('data/job-popularity.meta.json'));
    expect(typeof seed.scannedAt).toBe('string');
  });

  it('stages both files, with the removal, before handing them to the PR helper', () => {
    // The shared helper publishes a branch/PR instead of retrying a protected
    // main push. The metadata must still be staged with -A so writeFallback's
    // deletion cannot be lost.
    const publisher = read('scripts/lib/open-data-refresh-pr.sh');
    expect(workflow).toContain('--path data/job-popularity.json');
    expect(workflow).toContain('--path data/job-popularity.meta.json');
    expect(publisher).toContain('git add --sparse -A --');
    expect(workflow).toContain('scripts/lib/open-data-refresh-pr.sh');
    expect(workflow).not.toContain('scripts/lib/git-push-with-retry.sh');
    expect(workflow).toContain('pull-requests: write');
    expect(workflow).toContain('Closes #10490');
  });

  it('retries a transient sparse checkout failure once before running the refresh', () => {
    const parsed = parse(workflow) as {
      jobs?: Record<string, { steps?: Array<Record<string, any>> }>;
    };
    const steps = parsed.jobs?.refresh?.steps ?? [];
    const primary = steps.find((step) => step.id === 'checkout_primary');
    const retry = steps.find((step) => step.id === 'checkout_retry');
    const backoff = steps.find((step) => step.name === 'Backoff 30s before checkout retry');
    const ready = steps.find((step) => step.id === 'checkout');
    const setupNodeIndex = steps.findIndex((step) => step.name === 'Setup Node.js');
    const report = steps.find((step) => step.name === 'Report failure to GitHub Issues');

    expect(primary).toMatchObject({
      uses: 'actions/checkout@v7',
      'continue-on-error': true,
    });
    expect(retry).toMatchObject({
      uses: 'actions/checkout@v7',
      if: "steps.checkout_primary.outcome == 'failure'",
    });
    expect(retry?.['continue-on-error']).toBeUndefined();
    expect(retry?.with?.['sparse-checkout']).toBe(primary?.with?.['sparse-checkout']);
    expect(retry?.with?.['sparse-checkout-cone-mode']).toBe(false);
    expect(backoff).toMatchObject({
      if: "steps.checkout_primary.outcome == 'failure'",
    });
    expect(backoff?.run).toContain('sleep 30');
    expect(ready?.if).toContain('always()');
    expect(ready?.if).toContain("steps.checkout_retry.outcome == 'success'");
    expect(setupNodeIndex).toBeGreaterThan(steps.indexOf(ready));
    expect(report?.if).toContain("steps.checkout.outcome == 'success'");
  });
});
