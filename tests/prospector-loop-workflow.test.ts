import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const WORKFLOW = readFileSync('.github/workflows/prospector-loop.yml', 'utf8');

describe('prospector-loop PROMOTE stability lever', () => {
  it('keeps --min-days available only to manual dispatches', () => {
    expect(WORKFLOW).toContain("PROMOTE_MIN_DAYS: ${{ github.event_name == 'workflow_dispatch' && github.event.inputs.promote_min_days || '' }}");
    expect(WORKFLOW).toContain('PROMOTE_ARGS=(--max="$PROMOTE_MAX" --open-pr)');
    expect(WORKFLOW).toContain('if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]; then');
    expect(WORKFLOW).toContain('PROMOTE_ARGS+=(--min-days="$PROMOTE_MIN_DAYS")');
    expect(WORKFLOW).toContain('node scripts/prospect-promote.mjs "${PROMOTE_ARGS[@]}"');
    expect(WORKFLOW).not.toContain('node scripts/prospect-promote.mjs --max="$PROMOTE_MAX" --min-days="$PROMOTE_MIN_DAYS" --open-pr');
  });
});

describe('prospector-loop SYNTHESIZE budget', () => {
  it('is a manual input that leaves the scheduled run at 120', () => {
    expect(WORKFLOW).toMatch(/synthesize_limit:\n\s+description: .+\n\s+default: '120'/);
    expect(WORKFLOW).toContain("SYNTHESIZE_LIMIT: ${{ github.event.inputs.synthesize_limit || '120' }}");
    expect(WORKFLOW).toContain('node scripts/prospect-synthesize.mjs --limit="$SYNTHESIZE_LIMIT"');
  });
});

describe('prospector-loop Overture one-run input', () => {
  it('enables the index for one dispatch and otherwise keeps the server flag', () => {
    expect(WORKFLOW).toMatch(/overture_index:\n\s+description: .+\n\s+type: boolean\n\s+default: false\n/);
    const prepare = WORKFLOW.slice(WORKFLOW.indexOf('- name: Prepare optional Overture index'), WORKFLOW.indexOf('- name: Discover'));
    expect(prepare).toContain("PROSPECTOR_OVERTURE_INDEX_ENABLED: ${{ github.event.inputs.overture_index == 'true' && 'true' || env.PROSPECTOR_OVERTURE_INDEX_ENABLED }}");
    // The dispatch input must not become a second, job-wide switch.
    expect(WORKFLOW.match(/overture_index == 'true'/g)).toHaveLength(1);
  });
});

describe('prospector-loop queued run', () => {
  const steps = parse(WORKFLOW).jobs.loop.steps as Array<Record<string, any>>;
  const savePlaces = steps.find((step) => step.name === 'Save the Places count when the queue was not saved');

  it('checks out the branch tip when the run starts, not the commit it was created on', () => {
    expect(steps[0]).toMatchObject({ id: 'checkout', with: { ref: '${{ github.ref }}', 'persist-credentials': false } });
  });

  it('saves the Places count right after the queue commit, only when the job is failing', () => {
    const commit = steps.findIndex((step) => step.name === 'Commit the queue and the report');
    expect(steps[commit + 1]).toBe(savePlaces);
    expect(savePlaces?.if).toBe("${{ !success() && steps.checkout.outcome == 'success' }}");
    expect(savePlaces?.env).toEqual({ START_SHA: '${{ steps.checkout.outputs.commit }}' });
  });

  it.each(['queue commit rejected', 'stage failed before the commit'])('pushes only the count: %s', (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'prospector-places-'));
    const repo = join(root, 'run');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    const usage = 'data/prospector/google-places-usage.json';
    const write = (cwd: string, requests: number, queue: string) => {
      writeFileSync(join(cwd, usage), `${JSON.stringify({ schemaVersion: 1, month: '2027-01', googlePlaces: { requests } }, null, 2)}\n`);
      writeFileSync(join(cwd, 'data/prospector/discovery-health.json'), queue);
    };
    try {
      git(root, 'init', '--bare', '-q', '-b', 'main', 'origin.git');
      git(root, 'clone', '-q', 'origin.git', 'run');
      for (const [key, value] of [['user.name', 'test'], ['user.email', 'test@example.invalid']]) git(repo, 'config', key, value);
      for (const file of ['resolve-prospector-conflicts.mjs', 'git-show-stage.mjs', 'google-places-budget.mjs']) {
        mkdirSync(join(repo, 'scripts/lib'), { recursive: true });
        cpSync(join('scripts/lib', file), join(repo, 'scripts/lib', file));
      }
      // The shared helper has its own suite; keep only its rebase contract here.
      writeFileSync(join(repo, 'scripts/lib/git-push-with-retry.sh'),
        'set -e\ngit fetch -q origin\ngit rebase origin/main || { bash -c "$4"; GIT_EDITOR=: git rebase --continue; }\ngit push -q origin "HEAD:$2"\n');
      mkdirSync(dirname(join(repo, usage)), { recursive: true });
      write(repo, 220, 'base\n');
      git(repo, 'checkout', '-q', '-B', 'main');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      git(repo, 'push', '-q', 'origin', 'main');
      const start = git(repo, 'rev-parse', 'HEAD').trim();

      git(root, 'clone', '-q', 'origin.git', 'other');
      const other = join(root, 'other');
      write(other, 433, 'other run\n');
      git(other, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qam', 'other run');
      git(other, 'push', '-q', 'origin', 'main');

      write(repo, 443, 'this run\n');
      if (scenario === 'queue commit rejected') git(repo, 'commit', '-qam', 'this run');
      execFileSync('bash', ['-c', savePlaces?.run], {
        cwd: repo,
        env: { ...process.env, START_SHA: start, RUNNER_TEMP: root, GITHUB_REF_NAME: 'main' },
        stdio: 'pipe',
      });

      expect(JSON.parse(git(other, 'fetch', '-q', 'origin') + git(other, 'show', `origin/main:${usage}`)).googlePlaces.requests).toBe(656);
      expect(git(other, 'show', 'origin/main:data/prospector/discovery-health.json')).toBe('other run\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
