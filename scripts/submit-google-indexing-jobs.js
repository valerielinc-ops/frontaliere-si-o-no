#!/usr/bin/env node
/**
 * Google Indexing API (JobPosting only)
 *
 * Notifies Google of job pages via the Indexing API, the official channel for
 * JobPosting (Google accepts only JobPosting / BroadcastEvent pages here).
 *
 * Caller: ONLY the `indexing` job of monitor-gsc-seo.yml, serialized by the
 * concurrency group `indexing-api-jobs-ledger` (one writer of the ledger at a
 * time). It runs daily right after the PT quota reset, with the URLs the GSC
 * monitor found WITHOUT a "Job Postings" rich result as `--priority-file`, and
 * after every successful publish (post-deploy-publish.yml dispatches
 * monitor-gsc-seo.yml with mode=post-publish; small `--max`, so new jobs reach
 * Google the same day).
 *
 * Source of URLs: the LIVE job sitemaps (what Google is told exists), merged
 * with the active jobs of the published dataset (the data-CDN slim index +
 * slug map, scripts/lib/indexing-jobs-dataset.mjs), so the script needs
 * neither a build nor jobs.json. The second source exists because the job
 * sitemaps only move with a full publish: from 2026-11-06 every publish
 * failed, the sitemaps stayed at 06-11 and the offers that went live through
 * the section shards were in no sitemap, hence never notified. A dataset-only
 * URL is sent only after its live page proves to be the ACTIVE detail page of
 * that job (judgeDatasetLive); if the dataset cannot be read the run warns
 * and uses the sitemaps alone. The planner groups locale URLs by job and
 * prefers its listed source-language page. New jobs, updates and the backlog
 * use the quota before deletions. scripts/lib/indexing-jobs-planner.mjs
 * plans against a persistent ledger (`--ledger`, pulled from / pushed to Firestore around this script by
 * scripts/lib/indexing-ledger-store.mjs) that also carries the per-day
 * request counter.
 * Every URL is fetched live before it is notified: URL_UPDATED only for a 200
 * page carrying JobPosting without noindex, self-canonical, URL_DELETED only
 * for 404/410 or noindex. Nothing that is not a job page is ever sent.
 *
 * The run keeps checking candidates, wave after wave, until its budget is
 * spent or MAX_LIVE_CHECKS_PER_RUN candidates were checked: the 2026-12-17 run
 * (budget 140) spent its fixed window of 560 checks on 548 section/city
 * landing pages that share the job-detail URL shape and sent 12 requests.
 * `--pace-remainder` (post-publish top-ups) lets a run take a share of the
 * quota still unspent that grows with the Pacific day, so a day whose runs
 * were few or failed is not closed with the reserve unused.
 *
 * Authentication — the first identity Google accepts as Search Console OWNER
 * (checked with the read-only urlNotifications/metadata endpoint, which does
 * not consume the publish quota):
 *   1. Service account (GOOGLE_APPLICATION_CREDENTIALS / FIREBASE_SERVICE_ACCOUNT_JSON)
 *   2. OAuth2 user (GSC_CLIENT_ID / GSC_CLIENT_SECRET / GSC_REFRESH_TOKEN, from
 *      Remote Config via scripts/load-rc-env.mjs)
 * Until 2026-10 the script stopped at the service account: that identity is
 * only `siteFullUser` on sc-domain:frontaliereticino.ch, so every publish got
 * 403 "Failed to verify the URL ownership" and no job URL was ever notified.
 *
 * Usage:
 *   node scripts/submit-google-indexing-jobs.js [--max N] [--max-first-run N]
 *        [--priority-file f.json] [--ledger path] [--dry-run]
 *
 * Exit codes — a green run must mean the notifications could be attempted:
 *   0  done, including "nothing to send", the daily quota already spent, and
 *      a 429 "Quota exceeded" from Google (expected near 200/day: the run
 *      stops, a later run of the day tries what the counter still leaves);
 *   1  configuration/auth error: invalid ledger, no credentials, no identity
 *      Google accepts as Search Console owner, 403 on publish, or an
 *      unexpected exception (the 2026-10-28 → 2026-11-10 runs exited 0 on all
 *      of these, so a green check proved nothing).
 * Every outcome is also written to the step summary and as an annotation.
 */

import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { DEFAULT_OWNER_PROBE_URL, resolveOwnerToken } from './lib/indexing-owner.mjs';
import { DAILY_BUDGET, DEFAULT_INDEXING_LEDGER, writeLedgerFile } from './lib/indexing-api-quota.mjs';
import {
  quotaDayKey,
  isJobDetailCandidate,
  parseSitemapUrlset,
  parseJobSitemapIndex,
  loadLedger,
  observeSitemap,
  planSubmissions,
  applySourceUrls,
  buildJobGroups,
  countDedupSkipped,
  recordOutcome,
  reserveQuota,
  applyGooglebotReads,
  judgeLive,
  spentOn,
} from './lib/indexing-jobs-planner.mjs';
import { loadDatasetJobEntries, mergeJobSources, judgeDatasetLive, inspectPublishedJob } from './lib/indexing-jobs-dataset.mjs';
import { DEFAULT_ZONE_NAME, fetchGooglebotPaths, resolveZoneId, withCfRetry } from './lib/cf-analytics.mjs';
import { freshLinksPercent } from '../build-plugins/shared/freshLinksExperiment.mjs';

import { loadJobDemand } from './lib/indexing-jobs-demand.mjs';
import { readPriorityFile } from './lib/indexing-priority-file.mjs';

const SITE_URL = 'https://frontaliereticino.ch';
const DEFAULT_MAX = 15;
const MAX_RETRIES = 2;
const FETCH_TIMEOUT_MS = 20_000;
const INDEXING_PUBLISH = 'https://indexing.googleapis.com/v3/urlNotifications:publish';
const GOOGLEBOT_HOUR_MS = 60 * 60 * 1000;
const GOOGLEBOT_LOOKBACK_HOURS = 72;
const DEFAULT_INDEXING_API_TOPUP_RESERVE = 60;
export { DAILY_BUDGET };
const USER_AGENT = 'frontaliere-indexing-api/2.0 (+https://frontaliereticino.ch)';

export {
  DEFAULT_OWNER_PROBE_URL,
  isOwnerProbeSuccess,
  probeOwnership,
  resolveOwnerToken,
} from './lib/indexing-owner.mjs';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(prefix, msg) { console.log(`${prefix} ${msg}`); }

function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export function parseArgs(argv) {
  const args = { max: DEFAULT_MAX, maxFirstRun: 0, priorityFile: null, ledger: DEFAULT_INDEXING_LEDGER, dryRun: false, paceRemainder: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--pace-remainder') args.paceRemainder = true;
    else if (a === '--max') args.max = Number(argv[++i]);
    else if (a === '--max-first-run') args.maxFirstRun = Number(argv[++i]);
    else if (a === '--priority-file') args.priorityFile = argv[++i];
    else if (a === '--ledger') args.ledger = argv[++i];
  }
  const envMax = Number(process.env.GSC_JOBS_INDEXING_MAX);
  if (!argv.includes('--max') && Number.isFinite(envMax) && envMax > 0) args.max = envMax;
  args.max = Math.max(0, Math.min(DAILY_BUDGET, Math.floor(Number.isFinite(args.max) ? args.max : DEFAULT_MAX)));
  args.maxFirstRun = Math.max(0, Math.min(DAILY_BUDGET, Math.floor(Number.isFinite(args.maxFirstRun) ? args.maxFirstRun : 0)));
  return args;
}

/** Fraction (0..1) of the America/Los_Angeles day elapsed at `now`. */
export function quotaDayElapsed(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(now);
  const num = (type) => Number(parts.find((p) => p.type === type)?.value) || 0;
  return Math.min(1, (num('hour') * 60 + num('minute')) / 1440);
}

/**
 * Per-run cap. `--max-first-run` lets whichever run opens the quota day
 * (nothing spent yet) take the large share, so it does not matter whether the
 * 08:20 schedule or a deploy-triggered run gets there first.
 *
 * `--pace-remainder` raises the cap to the share of the unspent quota that the
 * elapsed part of the Pacific day entitles: a top-up at noon may take half of
 * what is left, one at 22:00 nearly all of it. The reserve the opening run
 * leaves for top-ups (INDEXING_API_TOPUP_RESERVE) is otherwise spent only by
 * as many 15-request top-ups as publishes happen: on the days with none
 * (2026-12-10..13, 16) it stayed unspent, 60 requests a day.
 */
export function runBudgetFor(args, spent, now = new Date()) {
  // An explicit --max 0 (e.g. indexing_max=0 on dispatch) is a hard stop:
  // the first-run share must never turn "send nothing" into 2,000 requests.
  if (!(args.max > 0)) return 0;
  let remaining = Math.max(0, DAILY_BUDGET - spent);
  if (pacificHour(now) < 5) {
    const configured = process.env.INDEXING_API_TOPUP_RESERVE;
    const numericReserve = configured == null || String(configured).trim() === ''
      ? DEFAULT_INDEXING_API_TOPUP_RESERVE
      : Number(configured);
    const reserve = Number.isFinite(numericReserve) && numericReserve >= 0
      ? Math.min(DAILY_BUDGET, Math.floor(numericReserve))
      : DEFAULT_INDEXING_API_TOPUP_RESERVE;
    remaining = Math.min(remaining, Math.max(0, DAILY_BUDGET - reserve - spent));
  }
  let cap = spent === 0 && args.maxFirstRun > args.max ? args.maxFirstRun : args.max;
  if (args.paceRemainder) cap = Math.max(cap, Math.ceil(remaining * quotaDayElapsed(now)));
  return Math.max(0, Math.min(cap, remaining));
}

function pacificHour(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  return Number(parts.find((part) => part.type === 'hour')?.value);
}

/** The next contiguous batch of missing Cloudflare hours, capped to 72 hours. */
export function googlebotReadWindow(readThrough, now = new Date()) {
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(nowMs)) throw new Error('Invalid Googlebot observation clock.');
  const untilMs = Math.floor(nowMs / GOOGLEBOT_HOUR_MS) * GOOGLEBOT_HOUR_MS;
  const maxLookbackMs = GOOGLEBOT_LOOKBACK_HOURS * GOOGLEBOT_HOUR_MS;
  const checkpoint = Date.parse(readThrough);
  const hasCheckpoint = Number.isFinite(checkpoint) && checkpoint <= untilMs;
  const sinceMs = hasCheckpoint
    ? Math.max(checkpoint, untilMs - maxLookbackMs)
    : untilMs - maxLookbackMs;
  if (sinceMs >= untilMs) return null;
  return {
    since: new Date(sinceMs).toISOString(),
    until: new Date(untilMs).toISOString(),
  };
}

// ── Sitemaps ────────────────────────────────────────────────

async function fetchText(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.ok) return await res.text();
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) { lastErr = err; }
    await sleep(1000 * attempt);
  }
  throw new Error(`${url}: ${lastErr?.message}`);
}

/** Every job-detail candidate across the live job sitemaps. Throws if any sitemap is unreadable. */
async function loadLiveJobUrls() {
  const index = await fetchText(`${SITE_URL}/sitemap.xml`);
  const sitemaps = parseJobSitemapIndex(index);
  if (sitemaps.length === 0) throw new Error('no job sitemap in the sitemap index');
  const byUrl = new Map();
  for (const sm of sitemaps) {
    for (const entry of parseSitemapUrlset(await fetchText(sm))) {
      if (!isJobDetailCandidate(entry.loc)) continue;
      const prev = byUrl.get(entry.loc);
      if (!prev || (entry.lastmod && (!prev.lastmod || entry.lastmod > prev.lastmod))) byUrl.set(entry.loc, entry);
    }
  }
  log('🗺️', `${byUrl.size} job-detail URLs in ${sitemaps.length} live job sitemaps`);
  return [...byUrl.values()];
}

async function liveCheck(type, url, item = {}) {
  try {
    const res = await fetchWithTimeout(url, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT } });
    const html = res.status === 200 ? await res.text() : '';
    // A URL only the dataset knows must be the ACTIVE page of its job, not
    // just any 200 carrying JobPosting (see judgeDatasetLive).
    if (item.source === 'dataset' && type === 'URL_UPDATED') {
      return judgeDatasetLive({ status: res.status, html, url }, { id: item.id });
    }
    if (type === 'URL_UPDATED') {
      const { verdict } = inspectPublishedJob({ status: res.status, html, url });
      // Sitemap-only 404s retain the existing not-job retry policy.
      return verdict === 'not-live' ? 'not-job' : verdict;
    }
    return judgeLive(type, { status: res.status, html });
  } catch {
    // Timeout or transport error: says nothing about the page, retry later.
    return 'transient';
  }
}

export const LIVE_CHECK_CONCURRENCY = 32;
/**
 * Upper bound of live checks in one run, whatever the budget. Landing pages
 * share the job-detail URL shape (`/cerca-lavoro-basilea/arlesheim/`) and a
 * plan whose head is full of them must not turn one run into unbounded GETs;
 * but the bound is on the whole run, not a fixed window of 4x the budget: a
 * run that finds 3 usable URLs in its first 560 candidates keeps going.
 */
export const MAX_LIVE_CHECKS_PER_RUN = 4000;
/** Wall-clock limit of the checking phase, well inside the job's 30 minutes. */
export const LIVE_CHECK_DEADLINE_MS = 12 * 60_000;
export const MIN_LIVE_CHECK_WAVE = 40;

/** Run live checks with a fixed worker pool so a full quota day fits the job deadline. */
export async function runLiveChecks(plan, { concurrency = LIVE_CHECK_CONCURRENCY, check = liveCheck } = {}) {
  const results = new Array(plan.length);
  if (plan.length === 0) return results;
  const requestedWorkers = Number.isFinite(concurrency) ? Math.floor(concurrency) : LIVE_CHECK_CONCURRENCY;
  const workerCount = Math.min(Math.max(1, requestedWorkers), plan.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= plan.length) return;
      const item = plan[index];
      results[index] = { item, verdict: await check(item.type, item.url, item) };
    }
  };
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

/**
 * Live-check `selected` in waves sized from the budget still to spend
 * (`remaining()`, read before each wave) and yield each wave's results in plan
 * order. The consumer stops the iteration when the budget is spent; the
 * generator also stops when the candidates or the deadline run out. Unchecked
 * candidates are never recorded, so they stay plannable on the next run.
 * @param {Array<object>} selected
 * @param {{remaining: () => number, check?: Function, concurrency?: number, deadlineMs?: number, now?: () => number}} opts
 */
export async function* liveCheckWaves(selected, {
  remaining, check = liveCheck, concurrency = LIVE_CHECK_CONCURRENCY, deadlineMs = LIVE_CHECK_DEADLINE_MS, now = Date.now,
}) {
  const started = now();
  let at = 0;
  while (at < selected.length && remaining() > 0) {
    if (now() - started >= deadlineMs) return;
    const size = Math.max(MIN_LIVE_CHECK_WAVE, remaining() * 2);
    const wave = selected.slice(at, at + size);
    at += wave.length;
    yield await runLiveChecks(wave, { concurrency, check });
  }
}

// ── Publish ─────────────────────────────────────────────────

async function publish(token, url, type, attempt = 1, beforeRequest = () => true) {
  if (!beforeRequest()) return { ok: false, status: 0, quotaExhausted: true, body: 'shared quota exhausted' };
  try {
    const res = await fetchWithTimeout(INDEXING_PUBLISH, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, type }),
    });
    if (res.ok) return { ok: true, status: res.status };
    if (res.status >= 500 && attempt <= MAX_RETRIES) {
      await sleep(500 * attempt);
      return publish(token, url, type, attempt + 1, beforeRequest);
    }
    const text = await res.text().catch(() => '');
    return { ok: false, status: res.status, body: text.replace(/\s+/g, ' ').slice(0, 200) };
  } catch (err) {
    if (attempt <= MAX_RETRIES) {
      await sleep(500 * attempt);
      return publish(token, url, type, attempt + 1, beforeRequest);
    }
    return { ok: false, status: 0, body: err.message };
  }
}

/**
 * Tag every planned item with the source of its URL and pick the ones to
 * live-check: at most `maxChecks` in plan order, of which at most
 * `maxDatasetChecks` dataset-only. A dataset-only URL whose page is not
 * published yet costs a GET and no request; the cap keeps a large unpublished
 * set from consuming every check of the run and starving the sitemap URLs.
 */
export function selectLiveChecks(plan, datasetOnly, { maxChecks, maxDatasetChecks }) {
  const out = [];
  let datasetChecks = 0;
  for (const item of plan) {
    if (out.length >= maxChecks) break;
    const fromDataset = datasetOnly.has(item.url);
    if (fromDataset) {
      if (datasetChecks >= maxDatasetChecks) continue;
      datasetChecks += 1;
    }
    out.push({ ...item, source: fromDataset ? 'dataset' : 'sitemap', id: fromDataset ? datasetOnly.get(item.url) ?? null : null });
  }
  return out;
}

/**
 * Network/CDN text (status lines, exception messages) shown in the report:
 * one line, no raw `|` that would split a summary table cell.
 */
export function cleanReportText(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
}

/**
 * Message of a `::warning`/`::notice`/`::error` workflow command: the same
 * cleaning, then the escaping GitHub's workflow commands require for data
 * (`%`, `\r`, `\n`), so a message can neither be cut nor inject a command.
 */
export function annotationText(value) {
  return cleanReportText(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function summary(lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`); } catch { /* ignore */ }
}

export const TIERS = ['new', 'delete', 'priority', 'updated', 'backlog'];
export const SOURCES = ['sitemap', 'dataset'];

/**
 * One line + one summary table per run, whatever the outcome: sent per class,
 * skipped for dedup, quota left. `outcome` is the run verdict shown first.
 * `bySource` splits the sent requests of each class between URLs read from
 * the sitemaps and URLs only the dataset knows; `sources` is the input side
 * (URLs read from each source, `datasetError` when the dataset was skipped).
 */
export function formatRunReport({
  outcome, byTier = {}, bySource = {}, sources = null, dedupSkipped = 0, liveSkipped = 0, notLive = 0, failed = 0,
  alreadyReadSkipped = 0, outsideGroupSkipped = 0, missingIdSkipped = 0,
  spent = 0, budget = DAILY_BUDGET, today,
}) {
  const tiers = TIERS.map((t) => `${t}=${byTier[t] || 0}`).join(' ');
  const sent = TIERS.reduce((n, t) => n + (byTier[t] || 0), 0);
  const left = Math.max(0, budget - spent);
  const perSource = SOURCES.map((src) => `${src}: ${TIERS.map((t) => `${t}=${bySource[src]?.[t] || 0}`).join(' ')}`).join('; ');
  // Error/warning text comes from the network: cleanReportText keeps it on
  // one line, without a raw table separator.
  const input = sources
    ? (sources.datasetError
      ? `input: ${sources.sitemap} sitemap URLs, dataset unavailable (${cleanReportText(sources.datasetError)})`
      : `input: ${sources.sitemap} sitemap URLs + ${sources.datasetOnly} dataset-only of ${sources.dataset} dataset URLs${sources.datasetWarning ? ` (${cleanReportText(sources.datasetWarning)})` : ''}`)
    : null;
  return {
    line: `${outcome}: sent ${sent} (${tiers}) [${perSource}], skipped ${dedupSkipped} for dedup + ${liveSkipped} by live check (${notLive} dataset-only not published yet), ${alreadyReadSkipped} because Googlebot already read the page; excluded ${outsideGroupSkipped} by cohort + ${missingIdSkipped} alternate-language URL(s) without a job id; failed ${failed}; quota ${spent}/${budget} used, ${left} left (day ${today} PT)${input ? `; ${input}` : ''}`,
    table: [
      '## Google Indexing API — job pages',
      '',
      `**${outcome}**`,
      '',
      '| new | delete | priority | updated | backlog | skipped: dedup | skipped: live check | skipped: already read | excluded: cohort | excluded: missing id | failed | quota used | quota left |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
      `| ${TIERS.map((t) => byTier[t] || 0).join(' | ')} | ${dedupSkipped} | ${liveSkipped} | ${alreadyReadSkipped} | ${outsideGroupSkipped} | ${missingIdSkipped} | ${failed} | ${spent}/${budget} | ${left} |`,
      '',
      '| source | new | delete | priority | updated | backlog |',
      '|---|---|---|---|---|---|',
      ...SOURCES.map((src) => `| ${src} | ${TIERS.map((t) => bySource[src]?.[t] || 0).join(' | ')} |`),
      ...(input ? ['', `${input}; ${notLive} dataset-only URL(s) not published yet (re-checked next quota day)`] : []),
    ],
  };
}

// ── Main ────────────────────────────────────────────────────

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const today = quotaDayKey();
  log('📨', `Google Indexing API — JobPosting notifications (quota day ${today} PT, daily quota ${DAILY_BUDGET}${args.dryRun ? ', DRY RUN' : ''})`);

  const counts = { liveSkipped: 0, notLive: 0, failed: 0 };
  const filterStats = { outsideGroup: 0, missingId: 0, alreadyRead: 0 };
  const byTier = {};
  const bySource = { sitemap: {}, dataset: {} };
  const newValueCounts = [0, 0, 0, 0];
  const sentByValue = [0, 0, 0, 0];
  const countSent = (item) => {
    if (!args.dryRun && item.tier === 'new') sentByValue[item.valueGroup - 1] += 1;
    byTier[item.tier] = (byTier[item.tier] || 0) + 1;
    const src = bySource[item.source] || bySource.sitemap;
    src[item.tier] = (src[item.tier] || 0) + 1;
  };
  let ledger = null;
  let sources = null;
  let dedupSkipped = 0;
  const report = (outcome, level = 'notice') => {
    const r = formatRunReport({
      outcome, byTier, bySource, sources, dedupSkipped, liveSkipped: counts.liveSkipped, notLive: counts.notLive, failed: counts.failed,
      alreadyReadSkipped: filterStats.alreadyRead,
      outsideGroupSkipped: filterStats.outsideGroup,
      missingIdSkipped: filterStats.missingId,
      spent: ledger ? spentOn(ledger, today) : 0, today,
    });
    const buckets = (counts) => counts.map((n, i) => `g${i + 1}=${n}`).join(' ');
    console.log(`[indexing-plan] new by value: ${buckets(newValueCounts)} sent ${buckets(sentByValue)}`);
    log('📊', r.line);
    console.log(`::${level} title=Indexing API (jobs)::${annotationText(r.line)}`);
    summary(r.table);
  };
  const fail = (outcome) => { report(outcome, 'error'); process.exitCode = 1; };

  // Sole bootstrap point of the shared ledger: the workflow pulls it from
  // Firestore first, and a pull that found nothing leaves no file — only then
  // does this run start from zero. A file that exists but does not parse still
  // holds an unknown spend: stop loudly and keep it.
  ledger = loadLedger(existsSync(args.ledger) ? readFileSync(args.ledger, 'utf-8') : null, today);
  if (!ledger) {
    fail(`Ledger ${args.ledger} is invalid — no request sent (inspect Firestore ci_state/indexing-api-jobs-ledger)`);
    return;
  }
  const spent = spentOn(ledger, today);
  const runBudget = runBudgetFor(args, spent);
  log('📊', `Budget: ${spent}/${DAILY_BUDGET} used today, this run may send ${Math.max(0, runBudget)}`);
  const { urls: priority, sourceUrls } = readPriorityFile(args.priorityFile);

  let sitemapEntries;
  try { sitemapEntries = await loadLiveJobUrls(); } catch (err) {
    // The live site being unreachable says nothing about our configuration;
    // the next run retries with the ledger untouched. The dataset alone is
    // never enough: without the sitemaps every URL they list would look gone.
    report(`Live sitemaps unreadable (${err.message}) — nothing sent, ledger untouched`, 'warning');
    return;
  }
  const dataset = await loadDatasetJobEntries();
  if (dataset.error) {
    console.log(`::warning title=Indexing API (jobs)::${annotationText(`Dataset unavailable (${dataset.error}) — sitemap URLs only`)}`);
  } else {
    if (dataset.warning) console.log(`::warning title=Indexing API (jobs)::${annotationText(dataset.warning)}`);
    log('📦', `${dataset.entries.length} job-detail URLs from ${dataset.jobs} active jobs in the published dataset`);
  }
  const merged = mergeJobSources(sitemapEntries, dataset.entries);
  // Kept in `sources` so every report — early returns included — repeats the
  // dataset error/warning, not only the annotation printed above.
  sources = { ...merged.counts, datasetError: dataset.error, datasetWarning: dataset.warning || null };
  log('🔀', `${merged.entries.length} URLs after merge: ${merged.counts.sitemap} from sitemaps, ${merged.counts.datasetOnly} only in the dataset (${merged.counts.both} in both)`);
  observeSitemap(ledger, merged.entries, today, { datasetOnly: merged.datasetOnly });
  applySourceUrls(ledger, merged.entries, sourceUrls);
  const save = () => { if (!args.dryRun) writeLedgerFile(args.ledger, ledger); };
  let useGooglebotReads = false;
  if (!args.dryRun) {
    const window = googlebotReadWindow(ledger.readThrough);
    if (!window) {
      useGooglebotReads = true;
    } else {
      const priorReadThrough = ledger.readThrough;
      const priorReadMarks = new Map(Object.entries(ledger.urls).map(([url, entry]) => [url, entry.r]));
      try {
        if (!process.env.CF_API_TOKEN) throw new Error('Cloudflare Analytics token is unavailable.');
        const zoneId = await withCfRetry(
          () => resolveZoneId(process.env.CF_API_TOKEN, DEFAULT_ZONE_NAME, process.env.CF_ZONE_ID),
          { label: 'Cloudflare Analytics zone lookup', token: process.env.CF_API_TOKEN },
        );
        const observations = await fetchGooglebotPaths(process.env.CF_API_TOKEN, zoneId, window);
        applyGooglebotReads(ledger, observations, window.until);
        save();
        useGooglebotReads = true;
      } catch {
        if (priorReadThrough === undefined) delete ledger.readThrough;
        else ledger.readThrough = priorReadThrough;
        for (const [url, previousRead] of priorReadMarks) {
          if (previousRead === undefined) delete ledger.urls[url].r;
          else ledger.urls[url].r = previousRead;
        }
        // The Indexing API order stays intact when any observation window is
        // incomplete or the complete result cannot be persisted. Do not advance
        // readThrough or apply partial rows.
        console.log('::warning title=Indexing API (jobs)::Cloudflare Googlebot observation unavailable or incomplete; read checkpoint preserved and ordinary ordering used');
      }
    }
  }
  dedupSkipped = countDedupSkipped(ledger, { today, priority });
  const reserveRequest = () => {
    const reserved = reserveQuota(ledger, today);
    if (reserved) save();
    return reserved;
  };

  if (runBudget <= 0) { save(); report('Daily quota already spent — nothing sent'); return; }

  if (args.priorityFile) {
    log('🎯', existsSync(args.priorityFile)
      ? `${priority.length} priority URL(s) without Jobs rich result from ${args.priorityFile}`
      : `No ${args.priorityFile} (the GSC monitor did not run in this workflow run)`);
  }
  const plan = planSubmissions(ledger, {
    today, max: runBudget, priority, groups: buildJobGroups(merged.entries, merged.datasetOnly),
    hasDemand: loadJobDemand(), newValueCounts, freshPercent: freshLinksPercent(),
    useGooglebotReads, filterStats,
  });
  if (plan.length === 0) { save(); report('Nothing to notify'); return; }

  const token = args.dryRun ? null : await resolveOwnerToken(plan[0].url);
  if (!args.dryRun && !token) {
    save();
    fail('No credentials Google accepts as Search Console owner — nothing sent');
    return;
  }

  let sent = 0;
  let consecutive429 = 0;
  let verdict = 'Done';
  let fatal = false;
  // Bound the live fetches (MAX_LIVE_CHECKS_PER_RUN): landing pages share the
  // job-detail URL shape, and a backlog full of them must not turn one run
  // into thousands of GETs. Dataset-only URLs may take at most half of them
  // (selectLiveChecks).
  const selected = selectLiveChecks(plan, merged.datasetOnly, {
    maxChecks: MAX_LIVE_CHECKS_PER_RUN, maxDatasetChecks: MAX_LIVE_CHECKS_PER_RUN / 2,
  });
  let checkedCount = 0;
  let stop = false;
  for await (const wave of liveCheckWaves(selected, { remaining: () => runBudget - sent })) {
    checkedCount += wave.length;
    for (const { item, verdict: live } of wave) {
      if (sent >= runBudget) { stop = true; break; }
      if (live !== 'ok') {
        counts.liveSkipped += 1;
        if (live === 'not-live') counts.notLive += 1;
        if (!args.dryRun && live !== 'transient') recordOutcome(ledger, item, live, today);
        continue;
      }
      if (args.dryRun) {
        sent += 1;
        countSent(item);
        log('  ', `would ${item.type} [${item.tier}/${item.source}] ${item.url}`);
        continue;
      }
      const res = await publish(token, item.url, item.type, 1, reserveRequest);
      if (res.quotaExhausted) { verdict = 'Shared daily quota exhausted'; stop = true; break; }
      if (res.ok) {
        sent += 1;
        consecutive429 = 0;
        countSent(item);
        recordOutcome(ledger, item, 'sent', today, { quotaReserved: true });
        save();
        log('  ✅', `${item.type} [${item.tier}/${item.source}] ${item.url}`);
      } else {
        counts.failed += 1;
        log('  ⚠️', `${item.type} ${res.status} ${item.url} ${res.body || ''}`.trim());
        if (res.status === 401 || res.status === 403) {
          verdict = `Permission error ${res.status} from the Indexing API — run aborted`;
          fatal = true;
          stop = true;
          break;
        }
        if (res.status === 429 && ++consecutive429 >= 2) {
          // Only real requests are counted. Google's limit is approximate: it
          // refused after 189 to 197 accepted requests, and accepted two more
          // right after a 429 (2026-12-22). Writing 200 here lost up to 9 a day.
          verdict = 'Google quota exceeded (429) — run stopped, a later run tries what is left';
          stop = true;
          break;
        }
      }
      await sleep(150);
    }
    // The skip marks of the wave (not-job / still-live / not-live) are saved
    // once per wave: a write of the whole ledger per skipped URL would cost
    // minutes when thousands are skipped. A sent URL is still saved at once.
    save();
    if (stop) break;
  }
  if (!stop && sent < runBudget && !fatal) {
    log('ℹ️', `Candidates exhausted before the budget: sent ${sent} of ${runBudget} after ${checkedCount} live checks (${selected.length} selected, cap ${MAX_LIVE_CHECKS_PER_RUN})`);
  }
  save();
  if (fatal) fail(verdict); else report(args.dryRun ? `${verdict} (dry run)` : verdict);
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => {
    console.log(`::error title=Indexing API (jobs)::${annotationText(`Unhandled error: ${err.stack || err.message}`)}`);
    process.exit(1);
  });
}
