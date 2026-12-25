/**
 * deploy.yml: what `prep` runs side by side, and what a build leg leaves out of
 * its git checkout because `prep` hands it over.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { decontaminateJobs } from '../scripts/decontaminate-prev-slugs.mjs';

const ROOT = resolve(import.meta.dirname, '..');
type Step = { name?: string; run?: string; uses?: string; with?: Record<string, string> };
const jobs = (YAML.parse(readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8')) as {
  jobs: Record<string, { steps: Step[] }>;
}).jobs;
const prep = jobs.prep.steps;
const leg = jobs['build-locale'].steps;
const at = (steps: Step[], needle: string) => {
  const found = steps.findIndex((step) => String(step.run ?? step.uses ?? '').includes(needle));
  expect(found, needle).toBeGreaterThanOrEqual(0);
  return found;
};

describe('deploy prep: slug registry beside the related-search summary', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'prep-overlap-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const START = 'start job-slugs';
  const WAIT = 'wait job-slugs';

  it('starts after the housekeeping, spans the summary and is joined before the snapshot', () => {
    expect(at(prep, START)).toBeGreaterThan(at(prep, 'scripts/cleanup-jobs.mjs'));
    expect(at(prep, 'generate-related-search-clusters-summary.ts')).toBeGreaterThan(at(prep, START));
    expect(at(prep, WAIT)).toBeGreaterThan(at(prep, 'generate-related-search-clusters-summary.ts'));
    expect(at(prep, '/tmp/prepared-snapshot.tgz')).toBeGreaterThan(at(prep, WAIT));
  });

  it.each([['', 0], ['mine-all-job-slugs.mjs', 7], ['migrate-all-known-job-slugs-canton-aware.mjs', 7]])(
    'joins with the exit code of the scripts (failing: %s)',
    (failing, code) => {
      writeFileSync(join(dir, 'node'), '#!/bin/bash\nme="$(basename "$1")"\necho "ran $me"\n[ "$me" != "$FAILING" ] || exit 7\n');
      chmodSync(join(dir, 'node'), 0o755);
      const run = (needle: string) => spawnSync('bash', ['-e', '-c', prep[at(prep, needle)].run!], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BACKGROUND_STEP_DIR: dir, FAILING: failing },
      });
      expect(run(START).status).toBe(0);
      const joined = run(WAIT);
      expect(joined.status, joined.stderr).toBe(code);
      expect(joined.stdout).toContain('ran mine-all-job-slugs.mjs');
      // The canton migration never runs on a registry the mining left half done.
      expect(joined.stdout.includes('ran migrate-all-known-job-slugs-canton-aware.mjs')).toBe(failing !== 'mine-all-job-slugs.mjs');
    },
  );
});

describe('deploy build leg: checkout without what prep hands over', () => {
  const checkout = leg.find((step) => step.uses?.startsWith('actions/checkout@'))?.with ?? {};
  const patterns = String(checkout['sparse-checkout']).trim().split('\n');

  it('leaves out only parts of data/, which the snapshot carries whole', () => {
    expect(checkout.filter).toBe('blob:none');
    expect(patterns[0]).toBe('/*');
    for (const pattern of patterns.slice(1)) expect(pattern).toMatch(/^!\/data\/[a-z0-9-]+(\/|\.json)$/);
    expect(prep[at(prep, '/tmp/prepared-snapshot.tgz')].run).toMatch(/-cf \/tmp\/prepared-snapshot\.tgz \\\n\s+data \\\n/);
  });

  it('restores the snapshot before the build', () => {
    expect(at(leg, 'prepared-snapshot.tgz -C .')).toBeLessThan(at(leg, 'build:ci'));
    // Before that step the scripts of a leg do not read those directories.
    for (const step of leg.slice(0, at(leg, 'prepared-snapshot.tgz -C .'))) {
      for (const pattern of patterns.slice(1)) expect(String(step.run ?? '')).not.toContain(pattern.slice(2).replace(/\/$/, ''));
    }
  });
});

describe('assembly: the active dataset is written once per phase', () => {
  const source = readFileSync(join(ROOT, 'scripts/assemble-jobs-dataset.mjs'), 'utf8');

  it('has one place that writes the two large files', () => {
    expect(source.match(/writeJson\(DATA_JOBS, assembled,/g)).toHaveLength(1);
    expect(source.match(/writeJson\(PUBLIC_JOBS, assembled\./g)).toHaveLength(1);
  });

  it('writes what is pending before the ownership pass, whose tidying is not counted', () => {
    // decontaminateJobs() drops self-canonical bridges without reporting them.
    const job = { id: 'a', slug: 'cuoco', slugByLocale: { it: 'cuoco', en: 'cook' }, previousSlugs: ['cook', 'cuoco-vecchio'] };
    const before = JSON.stringify(job);
    expect(decontaminateJobs([job])).toEqual({ moved: 0, emptyLocaleBucketsPruned: 0 });
    expect(JSON.stringify(job)).not.toBe(before);
    expect(source).toMatch(/flushActiveDataset\(\);\n\s+const ownership = decontaminateJobs\(assembled\);/);
  });
});
