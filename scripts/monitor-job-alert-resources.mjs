import { execFile, spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const runGh = promisify(execFile);
const PRIMARY = /^Send Job Alert Emails \[cloud-scheduler (\d{4}-\d{2}-\d{2})T05:00:00\.000Z\]$/;
const RSS_PATTERN = /(?:^|\s)Plan batch \d+ memory \(sampled max\): heap \d+(?:\.\d+)? MiB, RSS (\d+(?:\.\d+)?) MiB\s*$/;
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

export async function readPeakRss(lines) {
  let peak = null;
  for await (const line of lines) {
    const match = RSS_PATTERN.exec(line);
    if (match) peak = Math.max(peak ?? 0, Number(match[1]));
  }
  return peak;
}

export async function evaluateCompletedRun(run, { listJobs, readRss }) {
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

  // A failed/timeout run may have no planning samples. An unavailable log
  // cannot prove a memory breach, and must not suppress a known duration alarm.
  let peakRssMiB = null;
  try {
    peakRssMiB = await readRss(job.id);
  } catch {
    console.warn('Job alerts: Actions log unavailable');
  }
  if (peakRssMiB !== null && peakRssMiB * 1024 ** 2 > RSS_LIMIT_BYTES) alarms.push('memory');
  return { alarms, runId: run.id, peakRssMiB };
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
  const readRss = async (jobId) => {
    const child = spawn('gh', ['api', `${api}/jobs/${jobId}/logs`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = new Promise((resolve) => {
      child.once('error', () => resolve(false));
      child.once('close', (code) => resolve(code === 0));
    });
    const peak = await readPeakRss(createInterface({ input: child.stdout, crlfDelay: Infinity }));
    if (!await exited) throw new Error('Actions job logs unavailable');
    return peak;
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
    result = await evaluateCompletedRun(event.workflow_run, { listJobs, readRss });
    console.log(`Job alerts: sampled peak RSS ${result.peakRssMiB ?? 'unknown'} MiB`);
  }
  console.log(`Job alerts: alarms=${result.alarms.join(',') || 'none'}`);
  appendFileSync(GITHUB_OUTPUT, `alarms=${result.alarms.join(',')}\nsource_run_id=${result.runId ?? ''}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
