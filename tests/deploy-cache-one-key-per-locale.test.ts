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

describe('deploy.yml build-locale: one jobs-seo-html key per locale', () => {
  const save = () => stepByName('Save jobs SEO HTML cache');
  const barrier = () => stepByName('Save jobs SEO HTML cache after hreflang barrier failure');
  const prune = () => stepByName('Prune superseded jobs SEO HTML caches of this locale');

  it('lets the leg delete its own superseded caches (actions: write) and nothing else widened', () => {
    expect(buildLocale.permissions.actions).toBe('write');
    expect(buildLocale.permissions.contents).toBe('write');
  });

  it('prunes the exact prefix of the leg locale and keeps exactly the key that the save wrote', () => {
    const step = prune();
    expect(step.env.PRUNE_PREFIX).toBe('jobs-seo-html-${{ matrix.locale }}-');
    expect(step.env.PRUNE_KEEP).toBe(save().with.key);
    expect(step.env.PRUNE_KEEP).toBe(barrier().with.key);
    expect(step.env.PRUNE_KEEP.startsWith(step.env.PRUNE_PREFIX)).toBe(true);
    expect(step.env.PRUNE_REF).toBe('${{ github.ref }}');
    expect(step.run).toContain('scripts/ci/prune-actions-cache.sh');
  });

  it('runs only after a save (normal or barrier) succeeded, and never blocks the build', () => {
    const step = prune();
    expect(step.if).toContain('steps.jobs-seo-html-save.outcome');
    expect(step.if).toContain('steps.jobs-seo-html-barrier-save.outcome');
    expect(step['continue-on-error']).toBe(true);
    expect(step['timeout-minutes']).toBeLessThanOrEqual(5);
    expect(steps.indexOf(prune())).toBeGreaterThan(steps.indexOf(save()));
    expect(steps.indexOf(prune())).toBeGreaterThan(steps.indexOf(barrier()));
  });

  it('keeps the restore exact (manifest-paired): no restore-keys prefix fallback', () => {
    const restore = stepByName('Restore previous jobs SEO HTML cache');
    expect(restore.with['restore-keys']).toBeUndefined();
    expect(restore.with.key).toContain('steps.previous-manifest-key.outputs.digest');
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
