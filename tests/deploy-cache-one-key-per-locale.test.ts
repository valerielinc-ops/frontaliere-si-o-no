// K3-2: the deploy keeps ONE live jobs-seo-html key per locale (and one og-jobs key).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

const deployYml = fs.readFileSync(path.resolve('.github/workflows/deploy.yml'), 'utf8');
const workflow = YAML.parse(deployYml) as any;
const buildLocale = workflow.jobs['build-locale'];
const steps: any[] = buildLocale.steps;
const stepByName = (name: string) => {
  const found = steps.find((s) => s.name === name);
  expect(found, name).toBeDefined();
  return found;
};
const SCRIPT = path.resolve('scripts/ci/prune-actions-cache.sh');

describe('deploy.yml build-locale: one verified jobs SEO cache pair per locale', () => {
  const save = () => stepByName('Save jobs SEO HTML cache');
  const barrier = () => stepByName('Save jobs SEO HTML cache after hreflang barrier failure');
  const verify = () => stepByName('Verify the new jobs SEO cache pair');
  const prune = () => stepByName('Prune superseded jobs SEO HTML caches of this locale');

  it('lets the leg delete its own superseded caches (actions: write) and nothing else widened', () => {
    expect(buildLocale.permissions.actions).toBe('write');
    expect(buildLocale.permissions.contents).toBe('write');
  });

  it('prunes the exact prefix of the leg locale and keeps exactly the key that the save wrote', () => {
    const step = prune();
    expect(step.env.PRUNE_PREFIX).toBe('jobs-seo-pair-v1-${{ matrix.locale }}-');
    expect(step.env.PRUNE_KEEP).toBe('${{ steps.jobs-seo-pair-verification.outputs.cache-matched-key }}');
    expect(verify().with.key).toBe(save().with.key);
    expect(verify().with.key).toBe(barrier().with.key);
    expect(verify().with.key.startsWith(step.env.PRUNE_PREFIX)).toBe(true);
    expect(step.env.PRUNE_REF).toBe('${{ github.ref }}');
    expect(step.run).toContain('scripts/ci/prune-actions-cache.sh');
  });

  it('prunes only after verifying a normal or barrier save, and never blocks the build', () => {
    const step = prune();
    expect(verify().if).toContain('steps.jobs-seo-html-save.outcome');
    expect(verify().if).toContain('steps.jobs-seo-html-barrier-save.outcome');
    expect(step.if).toContain("steps.jobs-seo-pair-verification.outputs.cache-hit == 'true'");
    expect(steps.indexOf(step)).toBeGreaterThan(steps.indexOf(verify()));
    expect(step['continue-on-error']).toBe(true);
    expect(step['timeout-minutes']).toBeLessThanOrEqual(5);
    expect(steps.indexOf(prune())).toBeGreaterThan(steps.indexOf(save()));
    expect(steps.indexOf(prune())).toBeGreaterThan(steps.indexOf(barrier()));
  });

  it('restores only whole pairs and verifies the exact key and archive version', () => {
    const restore = stepByName('Restore previous jobs SEO HTML cache');
    expect(restore.with['restore-keys']).toContain('jobs-seo-pair-v1-');
    expect(verify().with['restore-keys']).toBeUndefined();
    expect(verify().with['lookup-only']).toBe(true);
    expect(verify().with.path).toBe(restore.with.path);
    expect(restore.with.key).toContain('github.run_attempt');
  });

  it('prunes the og-jobs family after its own save, keeping the key just saved', () => {
    const ogSave = stepByName('Save per-job OG images after successful build');
    const step = stepByName('Prune superseded per-job OG image caches');
    expect(step.if).toContain(`steps.${ogSave.id}.outcome == 'success'`);
    expect(step.env.PRUNE_KEEP).toBe(ogSave.with.key);
    expect(step.env.PRUNE_PREFIX).toBe('og-jobs-${{ runner.os }}-');
    expect(step['continue-on-error']).toBe(true);
  });

  it('keeps the incremental-manifest save as the final step of the job', () => {
    expect(steps[steps.length - 1].name).toBe('Save incremental manifest cache');
  });
});

describe('scripts/ci/prune-actions-cache.sh against a fake gh', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  function run(env: Record<string, string>, rows: string[], { listFails = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-cache-'));
    dirs.push(dir);
    const log = path.join(dir, 'calls.log');
    const rowsFile = path.join(dir, 'rows.tsv');
    fs.writeFileSync(rowsFile, rows.length ? `${rows.join('\n')}\n` : '');
    fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${log}"
case "$*" in
  *"-X DELETE"*) exit 0 ;;
  *"actions/caches"*) ${listFails ? 'exit 1' : `cat "${rowsFile}"`} ;;
esac
`, { mode: 0o755 });
    const stdout = execFileSync('bash', [SCRIPT], {
      env: { PATH: `${dir}:${process.env.PATH}`, GH_REPO: 'o/r', ...env },
      encoding: 'utf8',
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return {
      stdout,
      list: calls.filter((c) => c.includes('actions/caches') && !c.includes('-X DELETE')),
      deleted: calls.filter((c) => c.includes('-X DELETE')).map((c) => c.match(/caches\/(\d+)/)![1]),
    };
  }
  const row = (id: number, key: string, mib = 4000) => `${id}\t${key}\t${mib * 1048576}`;
  const base = { PRUNE_REF: 'refs/heads/main', PRUNE_PREFIX: 'jobs-seo-html-fr-' };

  it('deletes every older key of the prefix and keeps the one just saved', () => {
    const keep = 'jobs-seo-html-fr-new-fp';
    const r = run({ ...base, PRUNE_KEEP: keep }, [
      row(1, 'jobs-seo-html-fr-old1-fp'),
      row(2, keep),
      row(3, 'jobs-seo-html-fr-old2-fp2'),
    ]);
    expect(r.deleted.sort()).toEqual(['1', '3']);
    expect(r.list[0]).toContain('key=jobs-seo-html-fr-');
    expect(r.list[0]).toContain('ref=refs/heads/main');
  });

  it('never touches keys outside the prefix, even if the API returned them', () => {
    const keep = 'jobs-seo-html-fr-new-fp';
    const r = run({ ...base, PRUNE_KEEP: keep }, [
      row(1, 'jobs-seo-html-de-old-fp'),
      row(2, keep),
      row(3, 'og-jobs-Linux-v1-x'),
    ]);
    expect(r.deleted).toEqual([]);
  });

  it('deletes nothing when the key just saved is not on the ref (save failed softly)', () => {
    const r = run({ ...base, PRUNE_KEEP: 'jobs-seo-html-fr-new-fp' }, [row(1, 'jobs-seo-html-fr-old-fp')]);
    expect(r.deleted).toEqual([]);
    expect(r.stdout).toContain('non cancello le precedenti');
  });

  it('deletes nothing when the listing fails', () => {
    const r = run({ ...base, PRUNE_KEEP: 'jobs-seo-html-fr-new-fp' }, [], { listFails: true });
    expect(r.deleted).toEqual([]);
  });

  it.each([
    ['a prefix without a trailing dash', { PRUNE_PREFIX: 'jobs-seo-html-fr', PRUNE_KEEP: 'jobs-seo-html-fr-x' }],
    ['a generic short prefix', { PRUNE_PREFIX: 'og-', PRUNE_KEEP: 'og-x' }],
    ['a keep key outside the prefix', { PRUNE_KEEP: 'jobs-seo-html-de-x' }],
    ['an empty keep key', { PRUNE_KEEP: '' }],
    ['a PR ref', { PRUNE_REF: 'refs/pull/5/merge', PRUNE_KEEP: 'jobs-seo-html-fr-x' }],
  ])('refuses %s without calling gh', (_label, over) => {
    const r = run({ ...base, ...over }, [row(1, 'jobs-seo-html-fr-old')]);
    expect(r.deleted).toEqual([]);
    expect(r.list).toEqual([]);
  });
});

describe('deploy.yml build-locale: Cache pool occupancy with the job token', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  // Answers like the job token does: the list is readable, anything else is a 403.
  function runStep(caches: object[], limitGib?: string) {
    const step = stepByName('Cache pool occupancy (per key family)');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-pool-'));
    dirs.push(dir);
    const calls = path.join(dir, 'calls.log');
    const summary = path.join(dir, 'summary.md');
    const body = path.join(dir, 'caches.json');
    fs.writeFileSync(body, JSON.stringify([{ actions_caches: caches }]));
    fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${calls}"
case "$*" in
  *"/actions/caches "*) cat "${body}" ;;
  *) echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    const stdout = execFileSync('bash', ['-c', step.run.replaceAll('${{ matrix.locale }}', 'fr')], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_STEP_SUMMARY: summary,
        CACHE_LIMIT_GIB: limitGib ?? step.env.CACHE_LIMIT_GIB,
      },
      encoding: 'utf8',
    });
    return {
      stdout,
      summary: fs.readFileSync(summary, 'utf8'),
      calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    };
  }
  const GIB = 1024 ** 3;
  const cache = (id: number, gib: number, hoursAgo: number) => ({
    id,
    key: `jobs-seo-pair-v1-fr-${'a'.repeat(64)}-${id}-1-complete`,
    ref: 'refs/heads/main',
    size_in_bytes: gib * GIB,
    last_accessed_at: new Date(Date.now() - hoursAgo * 3_600_000 - 60_000).toISOString(),
  });

  it('calls only the cache list and reports occupancy and the oldest last access', () => {
    const r = runStep([cache(1, 4, 2), cache(2, 6, 13)], '30');
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('repos/o/r/actions/caches ');
    const line = '10.00 GiB used in 2 entries (30 GiB limit), oldest last access 13 h ago.';
    expect(r.stdout).toContain(`[cache-pool] ${line}`);
    expect(r.summary).toContain(line);
    expect(r.stdout).not.toContain('::warning');
  });

  it('warns from 90% of the configured limit', () => {
    expect(runStep([cache(1, 27, 1)], '30').stdout).toContain('Cache pool near the 30 GiB ceiling (fr)');
    expect(runStep([cache(1, 26, 1)], '30').stdout).not.toContain('::warning');
  });

  it('survives an empty pool and declares a numeric limit in the workflow', () => {
    expect(runStep([]).stdout).toContain('0.00 GiB used in 0 entries');
    expect(stepByName('Cache pool occupancy (per key family)').env.CACHE_LIMIT_GIB).toMatch(/^[1-9][0-9]*$/);
  });
});
