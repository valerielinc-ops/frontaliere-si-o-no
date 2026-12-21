#!/usr/bin/env node
/**
 * Weekly cost guard for the agent search endpoint (Worker
 * frontaliere-agent-search, infra/cloudflare-agent-search).
 *
 * The owner's rule (2026-12-21) is "no additional spend". The endpoint binds
 * no paid product, so its only cost is Worker usage — and the account's
 * included Workers Paid quota (10M requests, 30M CPU-ms a month) is already
 * used up by the locale router, so every request and CPU millisecond of this
 * Worker is billed at the overage rate. This check measures them month to
 * date, projects the month, prices it, and opens (or closes) one backlog
 * issue when the projection crosses MONTHLY_USD_ALERT or the request budget.
 *
 * It also asserts the zone setting `search_for_agents` stays off: turning it
 * on starts Cloudflare's own paid AI Search injection, which this endpoint
 * exists to replace.
 *
 *   source bin/rc-env.sh && node frontaliere-si-o-no/scripts/agent-search-usage-check.mjs --dry-run
 */
import { appendFileSync } from 'node:fs';
import { DEFAULT_ZONE_NAME, REST_BASE, cfGraphQL, resolveZoneId } from './lib/cf-analytics.mjs';
import { createGithubIssue, resolveGithubIssue } from './lib/github-issue-creator.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { buildScheda } from './lib/monitor-scheda.mjs';

export const AGENT_SEARCH_WORKER = 'frontaliere-agent-search';
/** Workers Paid overage (Standard usage model), USD. */
export const USD_PER_MILLION_REQUESTS = 0.3;
export const USD_PER_MILLION_CPU_MS = 0.02;
/**
 * Every index source is a page or file of this zone, fetched through the
 * front door (`global_fetch_strictly_public`) and so answered by the zone's
 * own Workers: each subrequest is one more billed request there, at about the
 * locale router's measured CPU per request (December 2026: 2.6 ms). One index
 * rebuild reads ~220 sources (article sitemaps and meta, 24 canton sitemaps,
 * ~170 glossary and guide pages), so rebuilds, not searches, can dominate.
 */
export const ZONE_WORKER_CPU_MS_PER_SUBREQUEST = 2.6;
/** Alarm thresholds on the projected month: about 3M requests, or a CPU runaway. */
export const MONTHLY_USD_ALERT = 1;
export const MONTHLY_REQUESTS_ALERT = 1_000_000;
export const ISSUE_TITLE_COST = 'Agent search: projected monthly Worker cost above budget';
export const ISSUE_TITLE_ZONE = 'Agent search: Cloudflare search_for_agents turned on (paid AI Search)';
const WORKFLOW = 'Agent Search Usage Check';
const COMMAND = 'source bin/rc-env.sh && node frontaliere-si-o-no/scripts/agent-search-usage-check.mjs --dry-run';

export const USAGE_QUERY = `
query AgentSearchUsage($accountTag: String!, $scriptName: String!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptive(
        limit: 100
        filter: { scriptName: $scriptName, datetime_geq: $start, datetime_leq: $end }
      ) {
        sum { requests errors subrequests cpuTimeUs }
        dimensions { date }
      }
    }
  }
}`;

/** UTC month to date: [first day 00:00, now], with elapsed and total days. */
export function monthWindow(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const elapsedDays = Math.max((now.getTime() - start.getTime()) / 86_400_000, 1 / 24);
  return { start: start.toISOString(), end: now.toISOString(), elapsedDays, monthDays: (next - start) / 86_400_000 };
}

export function summarizeUsage(rows, window) {
  const total = { requests: 0, errors: 0, subrequests: 0, cpuMs: 0 };
  const byDay = [];
  for (const row of rows || []) {
    const day = {
      date: row?.dimensions?.date || '',
      requests: Number(row?.sum?.requests) || 0,
      errors: Number(row?.sum?.errors) || 0,
      subrequests: Number(row?.sum?.subrequests) || 0,
      cpuMs: (Number(row?.sum?.cpuTimeUs) || 0) / 1000,
    };
    byDay.push(day);
    for (const key of Object.keys(total)) total[key] += day[key];
  }
  byDay.sort((a, b) => a.date.localeCompare(b.date));
  const factor = window.monthDays / window.elapsedDays;
  const projected = { requests: total.requests * factor, cpuMs: total.cpuMs * factor, subrequests: total.subrequests * factor };
  const usd = (u) => ((u.requests + u.subrequests) / 1e6) * USD_PER_MILLION_REQUESTS
    + ((u.cpuMs + u.subrequests * ZONE_WORKER_CPU_MS_PER_SUBREQUEST) / 1e6) * USD_PER_MILLION_CPU_MS;
  return {
    window,
    total,
    byDay,
    projected,
    usdToDate: usd(total),
    usdProjected: usd(projected),
    overBudget: usd(projected) > MONTHLY_USD_ALERT || projected.requests > MONTHLY_REQUESTS_ALERT,
  };
}

const fmt = (n, digits = 0) => Number(n).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

export function renderReport(usage, zoneSetting) {
  const lines = [
    `### Agent search usage — ${usage.window.start.slice(0, 10)} → ${usage.window.end.slice(0, 16)}Z`,
    '',
    '| | Month to date | Projected month |',
    '|---|---:|---:|',
    `| Requests | ${fmt(usage.total.requests)} | ${fmt(usage.projected.requests)} |`,
    `| CPU ms | ${fmt(usage.total.cpuMs)} | ${fmt(usage.projected.cpuMs)} |`,
    `| Errors | ${fmt(usage.total.errors)} | |`,
    `| Subrequests (index sources, each a request to this zone's Workers) | ${fmt(usage.total.subrequests)} | ${fmt(usage.projected.subrequests)} |`,
    `| Marginal cost (USD) | ${fmt(usage.usdToDate, 4)} | ${fmt(usage.usdProjected, 4)} |`,
    '',
    `Budget: alarm above ${fmt(MONTHLY_USD_ALERT, 2)} USD or ${fmt(MONTHLY_REQUESTS_ALERT)} requests projected per month` +
      ` (overage rates ${USD_PER_MILLION_REQUESTS} USD/M requests, ${USD_PER_MILLION_CPU_MS} USD/M CPU-ms;` +
      ` each subrequest priced as one zone Worker request of ${ZONE_WORKER_CPU_MS_PER_SUBREQUEST} ms CPU).` +
      ` Zone setting search_for_agents: **${zoneSetting ?? 'unknown'}** (must stay off).`,
  ];
  return `${lines.join('\n')}\n`;
}

function costIssueBody(usage, report) {
  return `${buildScheda({
    causa: `The agent search Worker ${AGENT_SEARCH_WORKER} is projected at ${fmt(usage.projected.requests)} requests and ${fmt(usage.usdProjected, 2)} USD this month, above the budget (owner rule 2026-12-21: no additional spend).`,
    fix: [
      'Read the per-day series below and Workers Logs of the script to find who is calling (user agent, ASN) and whether CPU per request grew.',
      'Immediate stop without a deploy decision: set AGENT_SEARCH_ENABLED to anything but "on" in infra/cloudflare-agent-search/wrangler.toml and AGENT_SEARCH_META_ENABLED = false in infra/cloudflare-worker/locale-router.js (both deploy on merge).',
    ],
    metrica: `prima=${fmt(usage.usdProjected, 2)} USD, ${Math.round(usage.projected.requests)} req/mese atteso<=${MONTHLY_USD_ALERT} USD, <=${MONTHLY_REQUESTS_ALERT} req/mese`,
    comando: COMMAND,
    osservatore: `${WORKFLOW} (weekly); it closes this issue when the projection is back under budget.`,
  })}\n${report}`;
}

function zoneIssueBody(report) {
  return `${buildScheda({
    causa: 'The zone setting search_for_agents is on: Cloudflare injects its own agent:* tags pointing at a paid AI Search instance (ingestion above 5M tokens/month and queries above 1,000/month are billed, with no cap). The site serves its own free endpoint instead.',
    fix: 'PATCH /zones/{zone}/settings/search_for_agents {"value":"off"} and delete any AI Search instance created for it, unless the owner decided otherwise in writing.',
    metrica: 'prima=on atteso=off (search_for_agents)',
    comando: COMMAND,
    osservatore: `${WORKFLOW} (weekly); it closes this issue when the setting reads off.`,
  })}\n${report}`;
}

async function readZoneSetting(token, fetchImpl) {
  const zoneId = await resolveZoneId(token, DEFAULT_ZONE_NAME, process.env.CF_ZONE_ID, fetchImpl);
  const res = await fetchImpl(`${REST_BASE}/zones/${zoneId}/settings/search_for_agents`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    throw new Error(`search_for_agents read failed: HTTP ${res.status} ${JSON.stringify(json?.errors ?? [])}`);
  }
  return String(json.result?.value ?? 'unknown');
}

export async function main({ argv = process.argv.slice(2), fetchImpl = fetch, now = new Date() } = {}) {
  const dryRun = argv.includes('--dry-run');
  const token = process.env.CF_API_TOKEN;
  const accountTag = process.env.CF_ACCOUNT_ID;
  if (!token || !accountTag) throw new Error('CF_API_TOKEN / CF_ACCOUNT_ID missing (source bin/rc-env.sh)');

  const window = monthWindow(now);
  const data = await cfGraphQL(token, USAGE_QUERY, {
    accountTag,
    scriptName: AGENT_SEARCH_WORKER,
    start: window.start,
    end: window.end,
  }, fetchImpl);
  const usage = summarizeUsage(data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive, window);
  const zoneSetting = await readZoneSetting(token, fetchImpl);
  const report = renderReport(usage, zoneSetting);
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);

  const zoneOn = zoneSetting === 'on';
  if (dryRun) {
    console.log(`[agent-search-usage] dry run: overBudget=${usage.overBudget} search_for_agents=${zoneSetting}`);
    return { usage, zoneSetting };
  }
  const issue = { labels: ['monitoring', 'cloudflare-observability'], workflow: WORKFLOW, exactTitle: true };
  if (usage.overBudget) {
    await createGithubIssue({ ...issue, title: ISSUE_TITLE_COST, description: costIssueBody(usage, report), priority: 2 });
  } else {
    resolveGithubIssue(ISSUE_TITLE_COST, { exactTitle: true, workflow: WORKFLOW });
  }
  if (zoneOn) {
    await createGithubIssue({ ...issue, title: ISSUE_TITLE_ZONE, description: zoneIssueBody(report), priority: 2 });
  } else if (zoneSetting === 'off') {
    resolveGithubIssue(ISSUE_TITLE_ZONE, { exactTitle: true, workflow: WORKFLOW });
  }
  return { usage, zoneSetting };
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => {
    console.error(`::error::${err.message}`);
    process.exit(1);
  });
}
