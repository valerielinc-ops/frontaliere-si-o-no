#!/usr/bin/env node
/**
 * Submit to Search Console every sitemap the live site declares, then check
 * with `sitemaps.list` that all of them are there.
 *
 *   node scripts/sync-gsc-sitemaps.mjs [--dry-run]
 *
 * Runs in monitor-gsc-seo.yml (job `sitemaps`): after every verified publish,
 * at each loop-clock tick (every 4 hours) and on the daily schedule. Idempotent:
 * a sitemap is sent only when it is missing, changed or no longer read by
 * Google (see scripts/lib/gsc-sitemap-sync.mjs). The fast job lane still sends
 * its own sitemap-new-jobs.xml between two publishes; the submission date it
 * leaves in Search Console keeps this script from sending it again.
 *
 * Exit 1 when the run left something undone: Search Console, robots.txt or an
 * index not read, a sitemap due but not served by the site, a request refused
 * or failed. What Google reports about a sitemap (errors, never read) and one
 * that is gone are not a failure of the run. Both go into the summary and into
 * one issue, closed by the first run without any.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createGithubIssue, resolveGithubIssue } from './lib/github-issue-creator.mjs';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import {
  classifyUndeclared,
  listRegisteredSitemaps,
  planSubmissions,
  readPublishedSitemaps,
  readSitemapHead,
  registrationProblems,
  siteAnswers,
  submissionProblems,
  submitPlan,
  writeSitemap,
} from './lib/gsc-sitemap-sync.mjs';
import { GSC_SITE_URL } from './lib/gsc-property.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters';
const ISSUE_TITLE = 'Search Console: sitemap non registrate, illeggibili o scomparse';
/** Kinds of problem that mean this run left something undone. */
const RUN_FAILURES = new Set(['unreadable', 'unreachable', 'submit-failed', 'stopped', 'delete-failed']);
const PROBE_INTERVAL_MS = 500;
/**
 * Counted from the start of the run; the job has 20 minutes. After 6 of checks
 * the rest is sent unchecked: held back, the last ones in the plan would wait
 * for ever behind a slow file. After 11 the run stops sending and removing, and
 * says how much is left; what was sent is no longer due, so the next run gets
 * further. The last request and the final list can still take 3 minutes.
 */
const PROBE_BUDGET_MS = 6 * 60_000;
const RUN_BUDGET_MS = 11 * 60_000;
/** An HTTP error is about one file. This many silences in a row may be the whole site: robots.txt tells. */
const SILENCES_IN_A_ROW = 3;
const name = (loc) => new URL(loc).pathname;
const pause = () => new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));

async function probe(loc) {
  await pause();
  try {
    await readSitemapHead(loc);
    return { status: 200 };
  } catch (error) {
    const status = Number(error.message.match(/^HTTP (\d+)$/)?.[1]) || null;
    return { status, reason: error.message, silent: status === null && error.message !== 'not a sitemap' };
  }
}

export async function main({ dryRun = process.argv.includes('--dry-run') } = {}) {
  const started = Date.now();
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsPath) throw new Error('GOOGLE_APPLICATION_CREDENTIALS not set');
  const token = await getServiceAccountAccessToken(JSON.parse(readFileSync(credentialsPath, 'utf8')), WEBMASTERS_SCOPE);

  const { published, failures } = await readPublishedSitemaps();
  const before = await listRegisteredSitemaps(token);
  const problems = failures.map(({ loc, reason }) => ({ loc, kind: 'unreadable', detail: reason }));

  // A sitemap the site does not serve is not sent: Google would only record an
  // error. It stays due, and the next run tries again.
  const plan = [];
  const due = planSubmissions(published, before);
  let silences = 0;
  let siteDown = false;
  for (const [index, item] of due.entries()) {
    if (Date.now() > started + PROBE_BUDGET_MS) {
      plan.push(...due.slice(index));
      console.warn(`::warning::[gsc-sitemaps] slow site: ${due.length - index} sitemap(s) sent without checking them`);
      break;
    }
    const state = await probe(item.loc);
    if (state.status === 200) plan.push(item);
    else {
      problems.push({ loc: item.loc, kind: 'unreachable', detail: state.reason });
      if (item.reason === 'missing') published.delete(item.loc);
    }
    silences = state.silent ? silences + 1 : 0;
    if (silences < SILENCES_IN_A_ROW) continue;
    silences = 0;
    if (await siteAnswers()) continue;
    siteDown = true;
    problems.push({ loc: `${GSC_SITE_URL}/sitemap.xml`, kind: 'stopped', detail: `il sito non risponde: ${due.length - index - 1} sitemap rimandate al prossimo giro` });
    break;
  }
  const count = (reason) => plan.filter((item) => item.reason === reason).length;
  console.log(`[gsc-sitemaps] published ${published.size}, registered ${before.length}; to send: ${count('missing')} missing, ${count('changed')} changed, ${count('stale-read')} not read lately`);

  const result = dryRun
    ? { submitted: [], failed: [], stopped: null, deferred: plan.length }
    : await submitPlan(plan, (loc) => writeSitemap(token, loc), { deadline: started + RUN_BUDGET_MS });
  for (const { loc, reason } of result.submitted) console.log(`[gsc-sitemaps] sent ${name(loc)} (${reason})`);
  for (const { loc, error } of result.failed) console.warn(`::warning::[gsc-sitemaps] ${name(loc)}: ${error}`);
  problems.push(...submissionProblems(result));

  // With an unread index the list is incomplete, with a silent site no file can
  // be read: nothing may be called gone.
  const undeclared = [];
  if (failures.length === 0 && !siteDown) {
    const candidates = before.filter(({ path }) => !published.has(path));
    for (const [index, entry] of candidates.entries()) {
      if (Date.now() > started + RUN_BUDGET_MS) {
        console.warn(`::warning::[gsc-sitemaps] out of time: ${candidates.length - index} undeclared sitemap(s) left to the next run`);
        break;
      }
      const item = classifyUndeclared(entry, (await probe(entry.path)).status);
      if (item.removable && !dryRun && !result.stopped) {
        try {
          await writeSitemap(token, item.loc, 'DELETE');
          item.removed = true;
        } catch (error) {
          problems.push({ loc: item.loc, kind: 'delete-failed', detail: `non tolta dall’elenco (${error.message})` });
        }
      }
      undeclared.push(item);
      if (item.gone && !item.removable && !item.expected) {
        problems.push({ loc: item.loc, kind: 'gone', detail: `HTTP ${item.httpStatus}, non più dichiarata dal sito` });
      }
    }
  }

  const after = dryRun ? before : await listRegisteredSitemaps(token);
  if (!dryRun) problems.push(...registrationProblems(published, after));
  const registeredPaths = new Set(after.map(({ path }) => path));
  const present = [...published.keys()].filter((loc) => registeredPaths.has(loc)).length;

  const lines = [
    '## Sitemap in Search Console',
    '',
    `- Pubblicate: ${published.size}. Presenti in Search Console: ${present}.`,
    `- Inviate ora: ${result.submitted.length} (${result.failed.length} rifiutate, ${result.deferred} rimandate${result.stopped ? `, fermato per ${result.stopped}` : ''}).`,
    ...undeclared.map((item) => `- Non più dichiarata: \`${name(item.loc)}\` (HTTP ${item.httpStatus ?? 'non leggibile'})${item.removed ? ', tolta dall’elenco' : ''}`),
    ...problems.map(({ loc, kind, detail }) => `- **${kind}** \`${name(loc)}\`: ${detail}`),
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);

  if (process.env.GITHUB_ACTIONS === 'true' && !dryRun) {
    const context = { exactTitle: true, workflow: process.env.GITHUB_WORKFLOW };
    if (problems.length > 0) await createGithubIssue({ title: ISSUE_TITLE, description: lines.join('\n'), priority: 3, ...context });
    else resolveGithubIssue(ISSUE_TITLE, context);
    // The issue above tells the cause: the workflow need not open a generic one.
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'reported=true\n');
  }
  if (result.stopped === 'access-denied') throw new Error('Search Console denies sitemaps.submit');
  const lost = problems.filter(({ kind }) => RUN_FAILURES.has(kind));
  if (lost.length > 0) {
    const kinds = [...new Set(lost.map(({ kind }) => kind))];
    throw new Error(`${lost.length} request(s) not completed (${kinds.join(', ')}): ${lost.slice(0, 5).map(({ loc }) => name(loc)).join(', ')}`);
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::[gsc-sitemaps] ${error.message}`);
    process.exitCode = 1;
  });
}
