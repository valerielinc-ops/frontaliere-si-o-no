import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { ORCHESTRATOR_CLOUD_SCHEDULE } from '../functions/src/orchestratorSchedule.js';

const WORKFLOW_PATH = path.resolve(
  import.meta.dirname,
  '../.github/workflows/deploy-cloud-functions.yml',
);
const WORKFLOW_ROOT = path.resolve(path.dirname(WORKFLOW_PATH), '../..');
const RECONCILE_SCRIPT = 'scripts/ci/reconcile-cloud-scheduler-job.sh';

type SchedulerTarget = {
  name: 'Loop Clock' | 'Orchestrator';
  stepName: string;
  job: string;
};

const SCHEDULER_TARGETS: SchedulerTarget[] = [
  {
    name: 'Loop Clock',
    stepName: 'Reconcile Loop Clock Cloud Scheduler job',
    job: 'firebase-schedule-dispatchLoopClock-europe-west6',
  },
  {
    name: 'Orchestrator',
    stepName: 'Reconcile Orchestrator Cloud Scheduler job',
    job: 'firebase-schedule-dispatchCrawlerOrchestrator-europe-west6',
  },
];

type WorkflowStep = { name?: string; run?: string; uses?: string; with?: Record<string, unknown> };
type WorkflowFile = {
  jobs: Record<string, { steps: WorkflowStep[] }>;
  on?: { push?: { paths?: string[] } };
};

function workflowFile(): WorkflowFile {
  return YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as WorkflowFile;
}

function workflowSteps(): WorkflowStep[] {
  return workflowFile().jobs['deploy-functions'].steps;
}

function reconcileRun(target: SchedulerTarget): string {
  const matching = workflowSteps().filter((step) => step.name === target.stepName);
  expect(matching).toHaveLength(1);
  return matching[0].run ?? '';
}

function sparseRulesIncludePath(patterns: string[], targetPath: string): boolean {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-sparse-rules-'));
  const rulesPath = path.join(directory, 'sparse-checkout');
  try {
    fs.writeFileSync(rulesPath, `${patterns.join('\n')}\n`);
    const result = spawnSync(
      'git',
      ['sparse-checkout', 'check-rules', '--no-cone', '--rules-file', rulesPath],
      {
        cwd: WORKFLOW_ROOT,
        encoding: 'utf8',
        input: `${targetPath}\n`,
      },
    );
    if (result.error || result.status !== 0) {
      throw new Error(`git sparse-checkout check-rules failed: ${result.stderr || result.error}`);
    }
    return result.stdout.split(/\r?\n/u).includes(targetPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function runReconcileWithFakeGcloud(
  run: string,
  states: string[],
  { resumeExitCode = 0, expectedJob }: { resumeExitCode?: number; expectedJob: string },
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-scheduler-reconcile-'));
  const stateFile = path.join(directory, 'states');
  const stateIndexFile = path.join(directory, 'state-index');
  const resumeCountFile = path.join(directory, 'resume-count');
  const sleepCountFile = path.join(directory, 'sleep-count');
  fs.writeFileSync(stateFile, states.length ? `${states.join('\n')}\n` : '');
  fs.writeFileSync(stateIndexFile, '0');
  fs.writeFileSync(resumeCountFile, '0');
  fs.writeFileSync(sleepCountFile, '0');
  fs.writeFileSync(path.join(directory, 'timeout'), `#!/bin/sh
set -eu
case "$1:$2" in
  --kill-after=2s:30s|--kill-after=5s:300s) shift 2 ;;
  *) exit 43 ;;
esac
[ "$#" -gt 0 ] || exit 43
exec "$@"
`);
  fs.writeFileSync(path.join(directory, 'gcloud'), `#!/bin/sh
set -eu
if [ "$1" = scheduler ] && [ "$2" = jobs ] && [ "$3" = describe ]; then
  [ "$4" = "$GCS_EXPECTED_JOB" ] || exit 43
  [ "$5" = '--location=europe-west6' ] || exit 43
  [ "$6" = '--project=frontaliere-ticino' ] || exit 43
  [ "$7" = '--format=value(state)' ] || exit 43
  index=$(cat "$GCS_STATE_INDEX")
  index=$((index + 1))
  printf '%s' "$index" > "$GCS_STATE_INDEX"
  state=$(sed -n "\${index}p" "$GCS_STATE_SEQUENCE")
  [ -n "$state" ] || exit 42
  case "$state" in
    __EXIT_124__) exit 124 ;;
    __EXTRA_ENABLED__) printf 'ENABLED\\nextra\\n'; exit 0 ;;
  esac
  printf '%s\\n' "$state"
  exit 0
fi
if [ "$1" = scheduler ] && [ "$2" = jobs ] && [ "$3" = resume ]; then
  [ "$4" = "$GCS_EXPECTED_JOB" ] || exit 43
  [ "$5" = '--location=europe-west6' ] || exit 43
  [ "$6" = '--project=frontaliere-ticino' ] || exit 43
  [ "$7" = '--quiet' ] || exit 43
  count=$(cat "$GCS_RESUME_COUNT")
  printf '%s' "$((count + 1))" > "$GCS_RESUME_COUNT"
  [ "$GCS_RESUME_EXIT_CODE" = 0 ] || exit "$GCS_RESUME_EXIT_CODE"
  exit 0
fi
exit 43
`);
  fs.writeFileSync(path.join(directory, 'sleep'), `#!/bin/sh
set -eu
count=$(cat "$GCS_SLEEP_COUNT")
printf '%s' "$((count + 1))" > "$GCS_SLEEP_COUNT"
exit 0
`);
  fs.chmodSync(path.join(directory, 'gcloud'), 0o755);
  fs.chmodSync(path.join(directory, 'timeout'), 0o755);
  fs.chmodSync(path.join(directory, 'sleep'), 0o755);
  const result = spawnSync('bash', ['--noprofile', '--norc', '-euo', 'pipefail', '-c', run], {
    cwd: WORKFLOW_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH || ''}`,
      GCS_EXPECTED_JOB: expectedJob,
      GCS_STATE_SEQUENCE: stateFile,
      GCS_STATE_INDEX: stateIndexFile,
      GCS_RESUME_COUNT: resumeCountFile,
      GCS_SLEEP_COUNT: sleepCountFile,
      GCS_RESUME_EXIT_CODE: String(resumeExitCode),
    },
  });
  const resumeCount = Number(fs.readFileSync(resumeCountFile, 'utf8'));
  const sleepCount = Number(fs.readFileSync(sleepCountFile, 'utf8'));
  const describeCount = Number(fs.readFileSync(stateIndexFile, 'utf8'));
  fs.rmSync(directory, { recursive: true, force: true });
  return { ...result, resumeCount, sleepCount, describeCount };
}

describe('Cloud Scheduler deployment reconciliation', () => {
  it('uses one exact, allowlisted reconcile helper for both jobs after deploy', () => {
    const steps = workflowSteps();
    const deployIndex = steps.findIndex((step) => step.name === 'Deploy Cloud Functions');
    const firestoreIndex = steps.findIndex((step) => step.name === 'Deploy Firestore indexes');
    const reconciles = SCHEDULER_TARGETS.map((target) => {
      const step = steps.find((candidate) => candidate.name === target.stepName);
      expect(step?.run).toBe(`timeout --kill-after=5s 300s bash ${RECONCILE_SCRIPT} ${target.job}`);
      return steps.indexOf(step!);
    });

    expect(steps.filter((step) => step.name === 'Reconcile Loop Clock Cloud Scheduler job')).toHaveLength(1);
    expect(steps.filter((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job')).toHaveLength(1);
    expect(reconciles.every((index) => index > deployIndex && index < firestoreIndex)).toBe(true);
    expect(ORCHESTRATOR_CLOUD_SCHEDULE).toBe('0 21 * * *');
    expect(fs.readFileSync(WORKFLOW_PATH, 'utf8')).toContain('project_id: frontaliere-ticino');
  });

  it('runs when the shared helper changes on main', () => {
    expect(workflowFile().on?.push?.paths).toContain(RECONCILE_SCRIPT);
  });

  it('proves the shared reconcile helper is included by both sparse checkout profiles', () => {
    const checkouts = workflowSteps().filter((step) =>
      step.uses?.startsWith('actions/checkout@')
      && (step.name === 'Checkout (attempt 1/2)' || step.name === 'Checkout (attempt 2/2)'));

    expect(checkouts).toHaveLength(2);
    for (const checkout of checkouts) {
      const patterns = String(checkout.with?.['sparse-checkout'] ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      expect(sparseRulesIncludePath(patterns, RECONCILE_SCRIPT)).toBe(true);
    }
  });

  it.each([
    ['parent directory exclusion', '!/scripts/'],
    ['recursive directory exclusion', '!/scripts/ci/**'],
    ['exact helper exclusion', `!/${RECONCILE_SCRIPT}`],
  ])('detects a sparse %s for the shared helper', (_description, exclusion) => {
    expect(sparseRulesIncludePath(['/*', exclusion], RECONCILE_SCRIPT)).toBe(false);
  });

  for (const target of SCHEDULER_TARGETS) {
    describe(`${target.name} (${target.job})`, () => {
      const run = () => reconcileRun(target);
      const expectedJob = target.job;

      it('leaves ENABLED jobs alone and verifies the final state', () => {
        const result = runReconcileWithFakeGcloud(run(), ['ENABLED', 'ENABLED'], { expectedJob });

        expect(result.status).toBe(0);
        expect(result.resumeCount).toBe(0);
        expect(result.describeCount).toBe(2);
        expect(result.stdout).toContain('final_state=ENABLED action=already-enabled');
      });

      it('resumes a PAUSED job and verifies ENABLED', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', 'ENABLED'], { expectedJob });

        expect(result.status).toBe(0);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('final_state=ENABLED action=resumed');
      });

      it('accepts a resume error only after a fresh read proves ENABLED', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', 'ENABLED'], {
          resumeExitCode: 1,
          expectedJob,
        });

        expect(result.status).toBe(0);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('final_state=ENABLED action=enabled-after-resume-error');
      });

      it('rechecks stale PAUSED reads with a bounded retry', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', 'PAUSED', 'PAUSED', 'ENABLED'], { expectedJob });

        expect(result.status).toBe(0);
        expect(result.resumeCount).toBe(1);
        expect(result.sleepCount).toBe(2);
        expect(result.stdout).toContain('final_state=ENABLED action=resumed');
      });

      it('fails after six verification reads and five sleeps when PAUSED persists', () => {
        const result = runReconcileWithFakeGcloud(run(), Array(7).fill('PAUSED'), { expectedJob });

        expect(result.status).toBe(1);
        expect(result.resumeCount).toBe(1);
        expect(result.describeCount).toBe(7);
        expect(result.sleepCount).toBe(5);
        expect(result.stdout).toContain('did not reach ENABLED');
      });

      it.each(['DISABLED', 'UNKNOWN'])('fails closed on initial state %s', (initialState) => {
        const result = runReconcileWithFakeGcloud(run(), [initialState], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.resumeCount).toBe(0);
        expect(result.stdout).toContain('refusing to continue');
      });

      it('fails closed when the initial describe is unreadable', () => {
        const result = runReconcileWithFakeGcloud(run(), [], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.resumeCount).toBe(0);
        expect(result.stdout).toContain('missing or unreadable');
      });

      it('does not resume when the initial describe times out', () => {
        const result = runReconcileWithFakeGcloud(run(), ['__EXIT_124__'], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.describeCount).toBe(1);
        expect(result.resumeCount).toBe(0);
        expect(result.stdout).toContain('missing or unreadable');
      });

      it('accepts a timed-out resume only after a fresh describe proves ENABLED', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', 'ENABLED'], {
          resumeExitCode: 124,
          expectedJob,
        });

        expect(result.status).toBe(0);
        expect(result.describeCount).toBe(2);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('final_state=ENABLED action=enabled-after-resume-error');
      });

      it('fails closed when a post-resume describe times out', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', '__EXIT_124__'], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.describeCount).toBe(2);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('Unable to verify');
      });

      it('rejects extra output from the state formatter', () => {
        const result = runReconcileWithFakeGcloud(run(), ['__EXTRA_ENABLED__'], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.describeCount).toBe(1);
        expect(result.resumeCount).toBe(0);
        expect(result.stdout).toContain('missing or unreadable');
      });

      it('fails closed when a post-resume describe is unreadable', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED'], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('Unable to verify');
      });

      it('fails closed on an unexpected state during final verification', () => {
        const result = runReconcileWithFakeGcloud(run(), ['PAUSED', 'DISABLED'], { expectedJob });

        expect(result.status).toBe(1);
        expect(result.resumeCount).toBe(1);
        expect(result.stdout).toContain('Unexpected');
      });
    });
  }
});
