import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import {
  evaluateCompletedRun,
  evaluatePrimaryDeadline,
  lastNoonDay,
  readPeakRss,
} from '../scripts/monitor-job-alert-resources.mjs';

const day = '2026-12-27';
const primary = {
  id: 1,
  event: 'workflow_dispatch',
  display_title: `Send Job Alert Emails [cloud-scheduler ${day}T05:00:00.000Z]`,
  run_started_at: `${day}T05:00:00Z`,
  run_attempt: 2,
};
const fallback = { ...primary, event: 'schedule', run_started_at: `${day}T17:58:15Z` };
const manual = { ...primary, display_title: 'Send Job Alert Emails' };
const job = { id: 2, name: 'send-alerts', conclusion: 'success', completed_at: `${day}T12:00:00Z` };
const fallbackJob = { ...job, started_at: `${day}T18:03:15Z` };

describe('job alert primary deadline', () => {
  it('uses the last noon UTC even if a scheduled poll starts after UTC midnight', () => {
    expect(lastNoonDay(new Date('2026-12-28T00:05:00Z'))).toBe(day);
    expect(lastNoonDay(new Date('2026-12-28T13:00:00+01:00'))).toBe('2026-12-28');
  });

  it('accepts completion at noon even when a later rerun finishes after the deadline', async () => {
    const listJobs = vi.fn(async () => [{ ...job, completed_at: `${day}T15:00:00Z` }, job]);
    expect(await evaluatePrimaryDeadline(day, [primary], listJobs)).toEqual({ alarms: [] });
    expect(listJobs).toHaveBeenCalledWith(1);
  });

  it('alarms for still running, failed or late primaries', async () => {
    for (const state of [
      [],
      [{ ...job, conclusion: null, completed_at: null }],
      [{ ...job, conclusion: 'failure' }],
      [{ ...job, completed_at: `${day}T12:00:01Z` }],
    ]) {
      const listJobs = vi.fn(async () => state);
      expect(await evaluatePrimaryDeadline(day, [primary], listJobs)).toEqual({ alarms: ['primary-late'], runId: 1 });
    }
  });

  it('treats fallback, manual and other days as irrelevant to the primary deadline', async () => {
    const listJobs = vi.fn();
    expect(await evaluatePrimaryDeadline(day, [fallback, manual], listJobs)).toEqual({
      alarms: ['primary-missing'],
      runId: undefined,
    });
    expect(listJobs).not.toHaveBeenCalled();
  });
});

describe('completed job alerts with synthetic observations', () => {
  it('extracts the largest sampled RSS from runner lines without relying on heap or arbitrary RSS text', async () => {
    expect(await readPeakRss([
      '2026-12-27T18:00:01.000Z    🧠 Plan batch 1 memory (sampled max): heap 7100.1 MiB, RSS 5024.0 MiB',
      '2026-12-27T18:00:02.000Z    🧠 Plan batch 2 memory (sampled max): heap 3712.4 MiB, RSS 6300.0 MiB',
      '2026-12-27T18:00:03.000Z ignored RSS 8000 MiB',
    ])).toBe(6300);
    expect(await readPeakRss(['unrelated line'])).toBeNull();
  });

  it('accepts a late native start with an on-time completion relative to that start', async () => {
    const result = await evaluateCompletedRun(fallback, {
      listJobs: async () => [{ ...fallbackJob, completed_at: `${day}T19:03:15Z` }],
      readRss: async () => 6103.5,
    });
    expect(result).toEqual({ alarms: [], runId: 1, peakRssMiB: 6103.5 });
  });

  it('alarms independently on RSS and on reserve duration, including timeouts', async () => {
    const result = await evaluateCompletedRun(fallback, {
      listJobs: async () => [{ ...fallbackJob, conclusion: 'timed_out', completed_at: `${day}T23:58:15Z` }],
      readRss: async () => 6103.6,
    });
    expect(result.alarms).toEqual(['fallback-late', 'memory']);
  });

  it('keeps the duration alarm when the log is unavailable', async () => {
    const result = await evaluateCompletedRun(fallback, {
      listJobs: async () => [{ ...fallbackJob, completed_at: `${day}T19:03:16Z` }],
      readRss: async () => { throw new Error('missing log'); },
    });
    expect(result).toEqual({ alarms: ['fallback-late'], runId: 1, peakRssMiB: null });
  });

  it('skips manual dry runs and disarmed fallback jobs without reading logs', async () => {
    const deps = {
      listJobs: vi.fn(async () => [{ ...job, conclusion: 'skipped' }]),
      readRss: vi.fn(),
    };
    expect(await evaluateCompletedRun(manual, deps)).toEqual({ alarms: [] });
    expect(deps.listJobs).not.toHaveBeenCalled();
    expect(await evaluateCompletedRun(fallback, deps)).toEqual({ alarms: [] });
    expect(deps.readRss).not.toHaveBeenCalled();
  });
});

it('wires a read-only Actions observer with a dedicated issue reporter', () => {
  const workflow = YAML.parse(readFileSync('.github/workflows/job-alert-resources-monitor.yml', 'utf8'));
  expect(workflow.on.workflow_run).toEqual({
    workflows: ['Send Job Alert Emails'],
    types: ['completed'],
    branches: ['main'],
  });
  expect(workflow.on.schedule).toEqual([{ cron: '13 12 * * *' }]);
  expect(workflow.permissions).toEqual({ actions: 'read', contents: 'read', issues: 'write' });
  expect(workflow.jobs.observe.if).toContain('head_repository.full_name == github.repository');
  expect(workflow.jobs.observe.steps[0].with.ref).toBeUndefined();
  expect(workflow.jobs.observe.steps.at(-1).if).toBe("steps.alerts.outputs.alarms != ''");
});
