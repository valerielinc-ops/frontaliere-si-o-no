#!/usr/bin/env node

/**
 * Last word of the non-IT tail's CDN gate, before any shard push.
 *
 * The tail does not list `publish-it-cdn` in `needs`: it downloads, extracts and
 * finalizes its locale while the CDN job is still pushing. What `needs` used to
 * guarantee is restored here, right where the first external effect starts:
 *
 *  1. the CDN job of THIS run concluded `success`. wait-cdn-build-id.sh proves
 *     that the marker is live, not that the job went on to verify its job-canon
 *     handshake;
 *  2. the vacancy plan digest comes from the CDN job through its own commit
 *     status, never from the plan artifact it has to authenticate.
 *
 * Fail closed: only `completed` + `success` passes. Another conclusion, an
 * ambiguous job list or the end of the budget blocks the shard pushes. A job
 * that is not listed yet, still running or temporarily unreadable is waited for.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { listStatuses, resolveVacancyPlanReceipt } from './publish-receipts.mjs';

export const IT_CDN_JOB_NAME = 'Publish IT CDN assets first';
const DEFAULT_TIMEOUT_S = 1800;
const DEFAULT_INTERVAL_S = 15;

/** `jobs`: every job of the latest attempt of this run, as `{ name, status, conclusion }`. */
export function classifyItCdnJob(jobs) {
  const matching = (Array.isArray(jobs) ? jobs : []).filter((job) => job?.name === IT_CDN_JOB_NAME);
  if (matching.length > 1) return { state: 'rejected', conclusion: 'ambiguous' };
  const [job] = matching;
  if (job?.status !== 'completed') return { state: 'waiting', conclusion: '' };
  return job.conclusion === 'success'
    ? { state: 'ready', conclusion: 'success' }
    : { state: 'rejected', conclusion: String(job.conclusion || 'unknown') };
}

export async function awaitItCdnJob({
  readJobs, now = Date.now, sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }),
  timeoutS = DEFAULT_TIMEOUT_S, intervalS = DEFAULT_INTERVAL_S,
}) {
  const started = now();
  let apiFailures = 0;
  for (;;) {
    let verdict = { state: 'waiting', conclusion: '' };
    try {
      verdict = classifyItCdnJob(await readJobs());
    } catch {
      apiFailures += 1;
    }
    const waitedS = Math.round((now() - started) / 1000);
    if (verdict.state !== 'waiting') return { ...verdict, waitedS, apiFailures };
    if (waitedS + intervalS > timeoutS) return { state: 'timeout', conclusion: '', waitedS, apiFailures };
    await sleep(intervalS * 1000);
  }
}

function readRunJobs({ repo, runId }) {
  const raw = execFileSync('gh', [
    'api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100&filter=latest`,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
  const pages = JSON.parse(raw);
  if (!Array.isArray(pages) || pages.some((page) => !Array.isArray(page?.jobs))) throw new Error('malformed jobs response');
  return pages.flatMap((page) => page.jobs);
}

function positiveInteger(value, fallback) {
  return /^[1-9][0-9]*$/.test(String(value ?? '')) ? Number(value) : fallback;
}

async function main(env) {
  const output = (key, value) => {
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  // A durable receipt skipped the CDN job of this run: there is no job to wait
  // for and no plan of this attempt.
  if (env.IT_CDN_PUBLISHED === 'true') {
    console.log('[await-it-cdn-job] CDN payload already published (durable receipt): no CDN job in this run');
    return 0;
  }
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.GITHUB_RUN_ID;
  if (!repo || !/^\d+$/.test(runId ?? '')) throw new Error('GITHUB_REPOSITORY or GITHUB_RUN_ID is missing or malformed');
  const timeoutS = positiveInteger(env.IT_CDN_JOB_TIMEOUT_S, DEFAULT_TIMEOUT_S);
  const verdict = await awaitItCdnJob({
    readJobs: () => readRunJobs({ repo, runId }),
    timeoutS,
    intervalS: positiveInteger(env.IT_CDN_JOB_INTERVAL_S, DEFAULT_INTERVAL_S),
  });
  if (verdict.state !== 'ready') {
    // Same outputs as wait-cdn-build-id.sh (the last value of a key wins), so
    // the step that reports an unpublished locale names the CDN job.
    output('cdn_wait_result', verdict.state === 'timeout' ? 'it_cdn_job_timeout' : 'it_cdn_job_failed');
    if (verdict.state === 'rejected') output('cdn_it_conclusion', verdict.conclusion.replace(/[^a-z_]/g, ''));
    output('cdn_ready_result', `it_cdn_job_${verdict.state}`);
    output('cdn_ready_waited_s', verdict.waitedS);
    output('cdn_ready_timeout_s', timeoutS);
    output('cdn_ready_api_failures', verdict.apiFailures);
    console.error(`::error title=IT CDN job not successful::"${IT_CDN_JOB_NAME}" ${verdict.state} (conclusion=${verdict.conclusion || 'none'}) after ${verdict.waitedS}s; no shard of this locale may be pushed`);
    return 1;
  }
  const planSha256 = resolveVacancyPlanReceipt({
    statuses: listStatuses(repo, env.SOURCE_SHA),
    publisherRunId: runId,
    publisherRunAttempt: env.GITHUB_RUN_ATTEMPT,
  });
  output('vacancy_plan_sha256', planSha256);
  console.log(`[await-it-cdn-job] "${IT_CDN_JOB_NAME}" succeeded (waited ${verdict.waitedS}s); vacancy plan ${planSha256 ? `digest ${planSha256}` : 'absent'}`);
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  main(process.env).then((code) => { process.exitCode = code; }, (error) => {
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'cdn_wait_result=it_cdn_job_unverified\ncdn_ready_result=it_cdn_job_unverified\n');
    }
    console.error(`::error::[await-it-cdn-job] ${error?.message || error}`);
    process.exitCode = 1;
  });
}
