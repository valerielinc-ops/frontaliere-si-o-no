// @vitest-environment node
/**
 * The two jobs of ui-fast-publish.yml run on partial checkouts. A path missing
 * from one of them breaks the job, or the stylesheet, only on the runner.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = path.resolve(import.meta.dirname, '../..');
type Step = { run?: string; with?: Record<string, string> };
const { jobs } = parse(readFileSync(path.join(ROOT, '.github/workflows/ui-fast-publish.yml'), 'utf8')) as {
  jobs: Record<string, { steps: Step[] }>;
};

const temporary: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-checkout-'));
  temporary.push(dir);
  return dir;
};
afterAll(() => { for (const dir of temporary) rmSync(dir, { recursive: true, force: true }); });

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 28 });

/** Tracked files a job checks out, decided by git itself. */
function checkedOut(rules: string): string[] {
  const file = path.join(tempDir(), 'rules');
  writeFileSync(file, rules);
  return execFileSync('git', ['sparse-checkout', 'check-rules', '-z', '--no-cone', '--rules-file', file], {
    cwd: ROOT, input: tracked, maxBuffer: 1 << 28,
  }).toString().split('\0').filter(Boolean);
}
const rulesOf = (job: string) => jobs[job].steps.find((step) => step.with?.['sparse-checkout'])!.with!['sparse-checkout'];

/** Scripts the steps of a job name, plus the ones publish-ui-release.mjs spawns. */
function scriptsOf(job: string): string[] {
  const steps = jobs[job].steps.map((step) => step.run ?? '').join('\n');
  const spawned = readFileSync(path.join(ROOT, 'scripts/ci/publish-ui-release.mjs'), 'utf8').matchAll(/'(scripts\/[\w./-]+\.mjs)'/g);
  return [...new Set([...steps.matchAll(/\b(scripts\/[\w./-]+\.(?:mjs|sh))/g), ...spawned].map((match) => match[1]))];
}

/** Loads every script of a job from a directory that holds only files of its checkout. */
function loadScripts(job: string, files: string[], { dependencies }: { dependencies: boolean }) {
  const dir = tempDir();
  for (const file of files) {
    const source = path.join(ROOT, file);
    const stat = lstatSync(source, { throwIfNoEntry: false });
    if (!stat) continue; // Not in a sparse worktree: the copy can only be stricter.
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(source), path.join(dir, file));
    else copyFileSync(source, path.join(dir, file));
  }
  if (dependencies) symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const scripts = scriptsOf(job);
  for (const script of scripts) {
    const args = script.endsWith('.sh') ? ['-n', script]
      : [...(dependencies ? ['--import', 'tsx'] : []), '--input-type=module', '-e', `await import(${JSON.stringify(`./${script}`)})`];
    // No credential in the environment: a script that runs on import stops at once.
    execFileSync(script.endsWith('.sh') ? 'bash' : process.execPath, args, {
      cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, stdio: 'pipe', timeout: 60_000,
    });
  }
  return scripts;
}

describe('checkouts of ui-fast-publish.yml', () => {
  it('the rollback job can load its scripts, without node_modules', () => {
    const files = checkedOut(rulesOf('rollback'));
    expect(loadScripts('rollback', files, { dependencies: false })).toEqual(expect.arrayContaining([
      'scripts/ci/install-pinned-rclone.sh', 'scripts/load-rc-env.mjs', 'scripts/ci/publish-ui-release.mjs', 'scripts/cf-purge-cache.mjs',
    ]));
    // The case this test exists for: build-plugins/shared links into packages/.
    const broken = files.filter((file) => !file.startsWith('packages/'));
    expect(() => loadScripts('rollback', broken, { dependencies: false })).toThrow(/ERR_MODULE_NOT_FOUND/);
  }, 120_000);

  it('the release job can load its scripts', () => {
    // Part of the checkout, to copy less: a script that needed more would fail here.
    const files = checkedOut(rulesOf('release'))
      .filter((file) => !file.includes('/') || /^(?:build-plugins|data|infra|packages\/articles\/engine|scripts|services)\//.test(file));
    expect(loadScripts('release', files, { dependencies: true })).toContain('scripts/publish-versioned-cdn-assets.mjs');
  }, 120_000);

  it('the release job has every file from which the deploy takes CSS classes', () => {
    const present = new Set(checkedOut(rulesOf('release')));
    const missing = tracked.toString().split('\0').filter((file) => file && !present.has(file));
    // The prepared snapshot brings these two directories, here and in the deploy.
    const notInSnapshot = missing.filter((file) => !/^(?:public\/)?data\//.test(file));
    expect(notInSnapshot.length).toBeGreaterThan(0);
    expect(notInSnapshot.filter((file) => !file.endsWith('.webp'))).toEqual([]);

    const dir = tempDir();
    writeFileSync(path.join(dir, 'a.webp'), 'class="underline"');
    writeFileSync(path.join(dir, 'b.svg'), 'class="flex"');
    const requireFromPlugin = createRequire(createRequire(import.meta.url).resolve('@tailwindcss/postcss'));
    const { Scanner } = requireFromPlugin('@tailwindcss/oxide');
    const found = new Scanner({ sources: [{ base: dir, pattern: '**/*', negated: false }] }).scan();
    expect(found).toContain('flex');
    expect(found).not.toContain('underline');
  });
});
