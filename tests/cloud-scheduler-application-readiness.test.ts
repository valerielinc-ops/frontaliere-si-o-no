import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
  APPLICATION_READINESS_CLOUD_SCHEDULE,
  APPLICATION_READINESS_WORKFLOW,
  dispatchApplicationReadinessWorkflow,
} from '../functions/src/applicationReadinessDispatch.js';

const workflow = YAML.parse(readFileSync(`.github/workflows/${APPLICATION_READINESS_WORKFLOW}`, 'utf8'));
const steps = Object.fromEntries(workflow.jobs.recover.steps.map((step) => [step.name, step]));

describe('application readiness clock', () => {
  it('registers the daily dispatcher with the shared scheduler retry settings', () => {
    const index = readFileSync('functions/index.js', 'utf8');
    const registration = index.match(/export const dispatchApplicationReadiness = onSchedule\([\s\S]*?\n\);/)?.[0];
    expect(registration).toContain("region: 'europe-west6'");
    expect(registration).toContain("timeZone: 'UTC'");
    expect(registration).toContain('schedule: APPLICATION_READINESS_CLOUD_SCHEDULE');
    expect(registration).toContain('retryCount: 2');
    expect(registration).toContain('minBackoffSeconds: 60');
    expect(registration).toContain('dispatchApplicationReadinessWorkflow({ scheduledAt: event.scheduleTime })');
    expect(APPLICATION_READINESS_CLOUD_SCHEDULE).toBe('23 7 * * *');
    expect(workflow.on.schedule).toContainEqual({ cron: APPLICATION_READINESS_CLOUD_SCHEDULE });
  });

  it('keeps off-slot invocations out of the dispatcher', async () => {
    expect(await dispatchApplicationReadinessWorkflow({ scheduledAt: '2026-12-21T07:24:00Z' }))
      .toMatchObject({ dispatched: false, reason: 'not_application_readiness_slot' });
  });

  it('gates the daily effects and preserves the existing application marker path', () => {
    const clock = "inputs.trigger_source == 'cloud-scheduler' || steps.daily_fallback.outputs.apply == 'true'";
    expect(workflow.on.workflow_dispatch.inputs.run_readiness).toMatchObject({ type: 'boolean', default: false });
    expect(workflow['run-name']).toContain('[cloud-scheduler {0}]');
    expect(steps['Check whether Cloud Scheduler covered the fallback slot'].if).toBe("github.event_name == 'schedule'");
    expect(steps['Resolve application recovery marker'].if)
      .toBe("github.event_name != 'schedule' && inputs.trigger_source != 'cloud-scheduler'");
    expect(steps['Publish daily application readiness'].if).toBe(`${clock} || inputs.run_readiness == true`);
    expect(steps['Re-evaluate the questions that hold a review'].if)
      .toBe(`\${{ ${clock} || steps.application_recovery.outputs.apply == 'true' }}`);
  });
});
