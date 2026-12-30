import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import {
  appendRssMetadataStepOutput,
  formatPeakRssMiB,
  formatRssMetadataStepName,
  maxSampledRssBytes,
  peakRssBytesFromJobMetadata,
  RSS_METADATA_OUTPUT_NAME,
  withRssMetadataStepOutput,
} from '../scripts/lib/job-alert-rss-metadata.mjs';
import {
  evaluateCompletedRun,
  evaluatePrimaryDeadline,
  lastNoonDay,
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

function jobWithPeakRss(jobValue, peakRssBytes) {
  return {
    ...jobValue,
    steps: [{
      name: formatRssMetadataStepName(peakRssBytes),
      status: 'completed',
      conclusion: 'success',
    }],
  };
}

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

describe('RSS sample metadata and completed job alerts', () => {
  it('keeps the maximum across plan batches and emits a bounded integer marker', () => {
    let peakRssBytes = null;
    for (const batchPeak of [5_024_000_000, 6_300_000_000, 5_800_000_000]) {
      peakRssBytes = maxSampledRssBytes(peakRssBytes, batchPeak);
    }
    peakRssBytes = maxSampledRssBytes(peakRssBytes, -1);

    expect(peakRssBytes).toBe(6_300_000_000);
    expect(formatRssMetadataStepName(peakRssBytes)).toBe('job-alert-rss-v1:6300000000');
    expect(formatRssMetadataStepName(null)).toBe('job-alert-rss-v1:unknown');
    expect(formatPeakRssMiB(6_300_000_000)).toBe('6008.1');
    expect(formatPeakRssMiB(undefined)).toBe('unknown');
    expect(formatPeakRssMiB(null)).toBe('unknown');
    expect(formatPeakRssMiB(Number.NaN)).toBe('unknown');
  });

  it('treats RSS output writes as best-effort', () => {
    const writeOutput = vi.fn(() => { throw new Error('synthetic output-file failure'); });
    expect(appendRssMetadataStepOutput('/synthetic/GITHUB_OUTPUT', 6_300_000_000, writeOutput)).toBe(false);
    expect(writeOutput).toHaveBeenCalledWith(
      '/synthetic/GITHUB_OUTPUT',
      'rss_metadata_step_name=job-alert-rss-v1:6300000000\n',
    );
    expect(appendRssMetadataStepOutput('', 6_300_000_000, writeOutput)).toBe(false);
    expect(writeOutput).toHaveBeenCalledTimes(1);
  });

  it('writes once in finally after a later batch or final flush fails, preserving the prior maximum', async () => {
    for (const failurePhase of ['later batch', 'final flush']) {
      let peakRssBytes = null;
      const writeOutput = vi.fn();
      const operation = vi.fn(async () => {
        peakRssBytes = maxSampledRssBytes(peakRssBytes, 5_024_000_000);
        peakRssBytes = maxSampledRssBytes(peakRssBytes, 6_300_000_000);
        throw new Error(`synthetic ${failurePhase} failure`);
      });

      await expect(withRssMetadataStepOutput(
        operation,
        '/synthetic/GITHUB_OUTPUT',
        () => peakRssBytes,
        writeOutput,
      )).rejects.toThrow(`synthetic ${failurePhase} failure`);
      expect(writeOutput).toHaveBeenCalledTimes(1);
      expect(writeOutput).toHaveBeenCalledWith(
        '/synthetic/GITHUB_OUTPUT',
        'rss_metadata_step_name=job-alert-rss-v1:6300000000\n',
      );
    }
  });

  it('reads exactly one valid marker from job metadata and fails closed on absent or ambiguous values', () => {
    const step = (name) => ({ name, status: 'completed', conclusion: 'success', number: 6 });
    expect(peakRssBytesFromJobMetadata({ steps: [step('Run sender'), step('job-alert-rss-v1:6300000000')] }))
      .toBe(6_300_000_000);
    expect(peakRssBytesFromJobMetadata({ steps: [step('job-alert-rss-v1:unknown')] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [step('job-alert-rss-v1:not-a-number')] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [step('job-alert-rss-v1:1'), step('job-alert-rss-v1:2')] }))
      .toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [
      step('job-alert-rss-v1:1'),
      { ...step('job-alert-rss-v1:2'), status: 'in_progress', conclusion: null },
    ] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [
      { ...step('job-alert-rss-v1:6300000000'), status: 'in_progress', conclusion: null },
    ] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [
      { ...step('job-alert-rss-v1:6300000000'), conclusion: 'failure' },
    ] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({ steps: [step('Run sender')] })).toBeNull();
    expect(peakRssBytesFromJobMetadata({})).toBeNull();
  });

  it('accepts a reserve start within 60 minutes and reads only the aggregate step marker', async () => {
    const result = await evaluateCompletedRun(fallback, {
      listJobs: async () => [jobWithPeakRss({ ...fallbackJob, completed_at: `${day}T19:03:15Z` }, 6_103_500_000)],
    });
    expect(result).toEqual({ alarms: [], runId: 1, peakRssBytes: 6_103_500_000 });
  });

  it('reads the same aggregate marker for the primary run', async () => {
    const result = await evaluateCompletedRun(primary, {
      listJobs: async () => [jobWithPeakRss(job, 6_103_500_000)],
    });
    expect(result).toEqual({ alarms: [], runId: 1, peakRssBytes: 6_103_500_000 });
  });

  it('keeps the strict RSS threshold and independent reserve-duration alarm', async () => {
    const atThreshold = await evaluateCompletedRun(fallback, {
      listJobs: async () => [jobWithPeakRss(fallbackJob, 6_400_000_000)],
    });
    expect(atThreshold.alarms).toEqual([]);
    expect(formatPeakRssMiB(6_400_000_000)).toBe('6103.5');

    const oneByteOverRawThreshold = await evaluateCompletedRun(fallback, {
      listJobs: async () => [jobWithPeakRss(fallbackJob, 6_400_000_001)],
    });
    expect(oneByteOverRawThreshold.alarms).toEqual([]);
    expect(formatPeakRssMiB(6_400_000_001)).toBe('6103.5');

    const aboveThresholdAndLate = await evaluateCompletedRun(fallback, {
      listJobs: async () => [jobWithPeakRss({
        ...fallbackJob,
        conclusion: 'timed_out',
        completed_at: `${day}T23:58:15Z`,
      }, 6_400_050_000)],
    });
    expect(aboveThresholdAndLate.alarms).toEqual(['fallback-late', 'memory']);
    expect(formatPeakRssMiB(6_400_050_000)).toBe('6103.6');
  });

  it('keeps duration alarms when RSS metadata is unknown and never falls back to sender logs', async () => {
    const readRss = vi.fn(async () => 9_000_000_000);
    const result = await evaluateCompletedRun(fallback, {
      listJobs: async () => [{ ...fallbackJob, completed_at: `${day}T19:03:16Z` }],
      readRss,
    });
    expect(result).toEqual({ alarms: ['fallback-late'], runId: 1, peakRssBytes: null });
    expect(readRss).not.toHaveBeenCalled();
  });

  it('skips manual runs and sender jobs with a skipped conclusion', async () => {
    const listJobs = vi.fn(async () => [{ ...job, conclusion: 'skipped' }]);
    const manualResult = await evaluateCompletedRun(manual, { listJobs });
    expect(manualResult).toEqual({ alarms: [] });
    expect(formatPeakRssMiB(manualResult.peakRssBytes)).toBe('unknown');
    expect(listJobs).not.toHaveBeenCalled();
    const skippedResult = await evaluateCompletedRun(fallback, { listJobs });
    expect(skippedResult).toEqual({ alarms: [] });
    expect(formatPeakRssMiB(skippedResult.peakRssBytes)).toBe('unknown');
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

it('publishes the aggregate RSS step marker inside the existing sender job', () => {
  const workflow = YAML.parse(readFileSync('.github/workflows/send-job-alerts.yml', 'utf8'));
  const steps = workflow.jobs['send-alerts'].steps;
  const sendIndex = steps.findIndex((step) => step.id === 'send-alerts');
  const markerIndex = steps.findIndex((step) => String(step.name)
    .includes(`steps.send-alerts.outputs.${RSS_METADATA_OUTPUT_NAME}`));

  expect(sendIndex).toBeGreaterThanOrEqual(0);
  expect(markerIndex).toBeGreaterThan(sendIndex);
  expect(steps[markerIndex]).toMatchObject({ if: 'always()', 'continue-on-error': true, run: ':' });
});
