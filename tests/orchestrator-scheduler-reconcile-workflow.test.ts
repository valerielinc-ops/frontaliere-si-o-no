import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { ORCHESTRATOR_CLOUD_SCHEDULE } from '../functions/src/orchestratorSchedule.js';

const WORKFLOW_PATH = path.resolve(
  import.meta.dirname,
  '../.github/workflows/deploy-cloud-functions.yml',
);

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
    expect(run.match(/gcloud scheduler jobs describe/g)).toHaveLength(2);
    expect(run).toContain('gcloud scheduler jobs resume "$job"');
    expect(run).toContain('PAUSED)');
    expect(run).toContain('ENABLED)');
    expect(run).toContain("[ \"$final_state\" != 'ENABLED' ]");
    expect(run).toContain('refusing to continue');
    expect(run).not.toContain('dispatchLoopClock');

    const deployIndex = steps.findIndex((candidate) => candidate.name === 'Deploy Cloud Functions');
    const reconcileIndex = steps.indexOf(step);
    const firestoreIndex = steps.findIndex((candidate) => candidate.name === 'Deploy Firestore indexes');
    expect(reconcileIndex).toBeGreaterThan(deployIndex);
    expect(reconcileIndex).toBeLessThan(firestoreIndex);
  });

  it('keeps the orchestrator schedule at 21:00 UTC', () => {
    expect(ORCHESTRATOR_CLOUD_SCHEDULE).toBe('0 21 * * *');
    const source = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    expect(source).toContain('project_id: frontaliere-ticino');
  });
});
