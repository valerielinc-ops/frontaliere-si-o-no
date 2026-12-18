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

function runReconcileWithFakeGcloud(run: string, states: string[], { resumeFails = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-scheduler-reconcile-'));
  const stateFile = path.join(directory, 'states');
  const stateIndexFile = path.join(directory, 'state-index');
  const resumeCountFile = path.join(directory, 'resume-count');
  fs.writeFileSync(stateFile, `${states.join('\n')}\n`);
  fs.writeFileSync(stateIndexFile, '0');
  fs.writeFileSync(resumeCountFile, '0');
  fs.writeFileSync(path.join(directory, 'gcloud'), `#!/bin/sh
set -eu
if [ "$1" = scheduler ] && [ "$2" = jobs ] && [ "$3" = describe ]; then
  index=$(cat "$GCS_STATE_INDEX")
  index=$((index + 1))
  printf '%s' "$index" > "$GCS_STATE_INDEX"
  state=$(sed -n "\${index}p" "$GCS_STATE_SEQUENCE")
  [ -n "$state" ] || exit 42
  printf '%s\\n' "$state"
  exit 0
fi
if [ "$1" = scheduler ] && [ "$2" = jobs ] && [ "$3" = resume ]; then
  count=$(cat "$GCS_RESUME_COUNT")
  printf '%s' "$((count + 1))" > "$GCS_RESUME_COUNT"
  [ "$GCS_RESUME_FAIL" != 1 ] || exit 1
  exit 0
fi
exit 43
`);
  fs.writeFileSync(path.join(directory, 'sleep'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(directory, 'gcloud'), 0o755);
  fs.chmodSync(path.join(directory, 'sleep'), 0o755);
  const result = spawnSync('bash', ['--noprofile', '--norc', '-euo', 'pipefail', '-c', run], {
    cwd: path.dirname(WORKFLOW_PATH),
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH || ''}`,
      GCS_STATE_SEQUENCE: stateFile,
      GCS_STATE_INDEX: stateIndexFile,
      GCS_RESUME_COUNT: resumeCountFile,
      GCS_RESUME_FAIL: resumeFails ? '1' : '0',
    },
  });
  const resumeCount = Number(fs.readFileSync(resumeCountFile, 'utf8'));
  fs.rmSync(directory, { recursive: true, force: true });
  return { ...result, resumeCount };
}

describe('orchestrator Cloud Scheduler deployment reconcile', () => {
  it('resumes only the named orchestrator job and verifies the resulting state', () => {
    const workflow = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const steps = workflow.jobs['deploy-functions'].steps;
    const reconcile = steps.filter((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job');

    expect(reconcile).toHaveLength(1);
    const step = reconcile[0];
    const run = step.run ?? '';
    expect(run).toContain("job='firebase-schedule-dispatchCrawlerOrchestrator-europe-west6'");
    expect(run).toContain("location='europe-west6'");
    expect(run).toContain("project='frontaliere-ticino'");
    expect(run.match(/gcloud scheduler jobs describe/g)).toHaveLength(1);
    expect(run).toContain('describe_job_state()');
    expect(run).toContain('while [ "$verify_attempt" -le 6 ]');
    expect(run).toContain('gcloud scheduler jobs resume "$job"');
    expect(run).toContain('PAUSED)');
    expect(run).toContain('ENABLED)');
    expect(run).toContain("[ \"$state\" != 'PAUSED' ]");
    expect(run).toContain("[ \"$verify_attempt\" -eq 6 ]");
    expect(run).toContain('if ! final_state="$(describe_job_state)"; then');
    expect(run).toContain('echo "[orchestrator reconcile] final_state=$final_state action=$action"');
    expect(run).toContain('Unexpected Orchestrator Cloud Scheduler state after reconciliation');
    expect(run).toContain('did not reach ENABLED');
    expect(run).toContain('refusing to continue');
    expect(run).not.toContain('dispatchLoopClock');

    const deployIndex = steps.findIndex((candidate) => candidate.name === 'Deploy Cloud Functions');
    const reconcileIndex = steps.indexOf(step);
    const firestoreIndex = steps.findIndex((candidate) => candidate.name === 'Deploy Firestore indexes');
    expect(reconcileIndex).toBeGreaterThan(deployIndex);
    expect(reconcileIndex).toBeLessThan(firestoreIndex);
  });

  it('accepts a resume error only after a fresh read proves ENABLED', () => {
    const workflow = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const run = workflow.jobs['deploy-functions'].steps
      .find((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job')?.run ?? '';

    const result = runReconcileWithFakeGcloud(run, ['PAUSED', 'ENABLED'], { resumeFails: true });

    expect(result.status).toBe(0);
    expect(result.resumeCount).toBe(1);
    expect(result.stdout).toContain('final_state=ENABLED action=enabled-after-resume-error');
  });

  it('rechecks a stale PAUSED describe after a successful resume, with a bounded retry', () => {
    const workflow = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const run = workflow.jobs['deploy-functions'].steps
      .find((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job')?.run ?? '';

    const result = runReconcileWithFakeGcloud(run, ['PAUSED', 'PAUSED', 'PAUSED', 'ENABLED']);

    expect(result.status).toBe(0);
    expect(result.resumeCount).toBe(1);
    expect(result.stdout).toContain('final_state=ENABLED action=resumed');
  });

  it('fails closed when the job remains PAUSED after the bounded verification window', () => {
    const workflow = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const run = workflow.jobs['deploy-functions'].steps
      .find((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job')?.run ?? '';

    const result = runReconcileWithFakeGcloud(run, Array(7).fill('PAUSED'));

    expect(result.status).toBe(1);
    expect(result.resumeCount).toBe(1);
    expect(result.stdout).toContain('did not reach ENABLED');
  });

  it('fails closed on an unexpected state during final verification', () => {
    const workflow = YAML.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const run = workflow.jobs['deploy-functions'].steps
      .find((step) => step.name === 'Reconcile Orchestrator Cloud Scheduler job')?.run ?? '';

    const result = runReconcileWithFakeGcloud(run, ['PAUSED', 'DISABLED']);

    expect(result.status).toBe(1);
    expect(result.resumeCount).toBe(1);
    expect(result.stdout).toContain('Unexpected Orchestrator Cloud Scheduler state after reconciliation');
  });

  it('keeps the orchestrator schedule at 21:00 UTC', () => {
    expect(ORCHESTRATOR_CLOUD_SCHEDULE).toBe('0 21 * * *');
    const source = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    expect(source).toContain('project_id: frontaliere-ticino');
  });
});
