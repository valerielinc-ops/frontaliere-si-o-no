import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  formatPeakRssMiB,
  peakRssBytesFromJobMetadata,
} from './lib/job-alert-rss-metadata.mjs';

const runGh = promisify(execFile);
const PRIMARY = /^Send Job Alert Emails \[cloud-scheduler (\d{4}-\d{2}-\d{2})T05:00:00\.000Z\]$/;
const RSS_LIMIT_BYTES = 6_400_000_000;
// Both observed reserve runs completed in under 17 minutes. Allow one hour
// after the observed start, independent of GitHub's native cron delay.
const FALLBACK_LIMIT_MS = 60 * 60 * 1000;

export function lastNoonDay(now) {
  const day = now.toISOString().slice(0, 10);
  return Date.parse(`${day}T12:00:00Z`) <= now.getTime()
    ? day
    : new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
}

function primaryDay(run) {
  return run.event === 'workflow_dispatch' ? PRIMARY.exec(run.display_title)?.[1] : undefined;
}

function sendJob(jobs) {
  return jobs.find((job) => job.name === 'send-alerts');
}

export async function evaluatePrimaryDeadline(day, runs, listJobs) {
  const deadline = Date.parse(`${day}T12:00:00Z`);
  const primaries = runs.filter((run) => primaryDay(run) === day);
  for (const run of primaries) {
    // Check all attempts: a late rerun must not hide an on-time success.
    const jobs = await listJobs(run.id);
    if (jobs.some((job) => job.name === 'send-alerts'
      && job.conclusion === 'success' && Date.parse(job.completed_at) <= deadline)) {
      return { alarms: [] };
    }
  }
  return {
    alarms: [primaries.length ? 'primary-late' : 'primary-missing'],
    runId: primaries[0]?.id,
  };
}

export async function evaluateCompletedRun(run, { listJobs }) {
  const primary = Boolean(primaryDay(run));
  if (!primary && run.event !== 'schedule') return { alarms: [] };

  const job = sendJob(await listJobs(run.id, run.run_attempt));
  if (!job || job.conclusion === 'skipped') return { alarms: [] };

  const alarms = [];
  // The noon check handles the primary separately, including an absent run.
  if (!primary) {
    const elapsed = Date.parse(job.completed_at) - Date.parse(job.started_at);
    if (elapsed > FALLBACK_LIMIT_MS) alarms.push('fallback-late');
  }

  const peakRssBytes = peakRssBytesFromJobMetadata(job);
  const peakRssMiB = peakRssBytes === null ? null : Number(formatPeakRssMiB(peakRssBytes));
  if (peakRssMiB !== null && peakRssMiB * 1024 ** 2 > RSS_LIMIT_BYTES) alarms.push('memory');
  return { alarms, runId: run.id, peakRssBytes };
}

async function main() {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_OUTPUT } = process.env;
  const api = `repos/${GITHUB_REPOSITORY}/actions`;
  const listJobs = async (id, attempt) => {
    const endpoint = attempt
      ? `${api}/runs/${id}/attempts/${attempt}/jobs`
      : `${api}/runs/${id}/jobs?filter=all`;
    const { stdout } = await runGh('gh', ['api', '--paginate', '--slurp', endpoint]);
    return JSON.parse(stdout).flatMap((page) => page.jobs);
  };

  let result;
  if (GITHUB_EVENT_NAME === 'schedule') {
    const day = lastNoonDay(new Date());
    const { stdout } = await runGh('gh', [
      'api', '-X', 'GET', '--paginate', '--slurp',
      `${api}/workflows/send-job-alerts.yml/runs`,
      '-f', 'branch=main', '-f', 'event=workflow_dispatch', '-f', 'per_page=100',
      '-f', `created=>=${day}T00:00:00Z`,
    ]);
    const runs = JSON.parse(stdout).flatMap((page) => page.workflow_runs);
    result = await evaluatePrimaryDeadline(day, runs, listJobs);
    console.log(`Job alerts: primary deadline ${day}T12:00:00Z`);
  } else {
    const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    result = await evaluateCompletedRun(event.workflow_run, { listJobs });
    const peakRssMiB = formatPeakRssMiB(result.peakRssBytes);
    console.log(`Job alerts: sampled peak RSS ${peakRssMiB} MiB`);
  }
  console.log(`Job alerts: alarms=${result.alarms.join(',') || 'none'}`);
  appendFileSync(GITHUB_OUTPUT, `alarms=${result.alarms.join(',')}\nsource_run_id=${result.runId ?? ''}\n`);
}

if (isInvokedDirectly(import.meta.url)) {
  await main();
}
