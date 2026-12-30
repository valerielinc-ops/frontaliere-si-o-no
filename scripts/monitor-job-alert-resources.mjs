import { execFile, spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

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

const TRANSIENT_HTTP = new Set([408, 429, 500, 502, 503, 504]);

export function classifyLogDownload(stderr) {
  const lines = stderr.trimEnd().split(/\r?\n/);
  const trailer = lines.at(-1);
  const hasSingleGhPrefix = lines[0].startsWith('gh: ')
    && lines.every((line, index) => line.length > 0 && (index === 0 || !line.startsWith('gh: ')));
  const status = hasSingleGhPrefix
    ? Number(/\(HTTP ([45][0-9]{2})\)$/.exec(trailer)?.[1]) || null
    : null;
  if (status !== null) {
    if (TRANSIENT_HTTP.has(status)) return { reason: 'http-transient', status };
    if (status === 401 || status === 403) return { reason: 'http-access', status };
    return { reason: 'http-error', status };
  }
  if (/^Get "https?:\/\/[^"]+": .*(?:i\/o timeout|TLS handshake timeout|connection reset by peer)$/.test(trailer)) {
    return { reason: 'transport-transient', status: null };
  }
  return { reason: 'exit-nonzero', status: null };
}

async function downloadLogAttempt(endpoint) {
  // Without the flag gh >= 2.98 refuses a log that carries colour codes and
  // exits 1 with no HTTP status, so every sample read as unknown.
  const child = spawn('gh', ['api', endpoint, '--allow-escape-sequences'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 45_000,
    killSignal: 'SIGKILL',
  });
  let stderrTail = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-4096);
  });
  let spawnFailed = false;
  child.once('error', () => { spawnFailed = true; });
  const exited = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let peakRssMiB;
  try {
    peakRssMiB = await readPeakRss(createInterface({ input: child.stdout, crlfDelay: Infinity }));
  } catch {
    const exit = await exited;
    if (!spawnFailed && exit.code === 0) return { reason: 'stream-error', status: null };
  }
  const { code, signal } = await exited;
  if (spawnFailed) return { reason: 'spawn-error', status: null };
  if (signal) return { reason: 'terminated', status: null };
  if (code !== 0) return classifyLogDownload(stderrTail);
  return { reason: peakRssMiB === null ? 'no-sample' : 'sampled', status: null, peakRssMiB };
}

export async function downloadJobPeakRss(endpoint, { attempt = downloadLogAttempt, wait = delay } = {}) {
  let result = await attempt(endpoint);
  console.log(`Job alerts: log download attempt=1 result=${result.reason} http=${result.status ?? 'unknown'}`);
  if (result.reason === 'http-transient' || result.reason === 'transport-transient') {
    await wait(2000);
    // Request a fresh signed redirect through the original API endpoint.
    result = await attempt(endpoint);
    console.log(`Job alerts: log download attempt=2 result=${result.reason} http=${result.status ?? 'unknown'}`);
  }
  return result.peakRssMiB ?? null;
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
  const readRss = (jobId) => downloadJobPeakRss(`${api}/jobs/${jobId}/logs`);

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

if (isInvokedDirectly(import.meta.url)) {
  await main();
}
