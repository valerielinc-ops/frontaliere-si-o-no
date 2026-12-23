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
 * Exit 1 when Search Console or robots.txt cannot be read, or Search Console
 * denies the submission. A problem with one sitemap, a failed request included,
 * goes into the summary and into one issue, closed by the first run without any.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createGithubIssue, resolveGithubIssue } from './lib/github-issue-creator.mjs';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import {
  classifyUndeclared,
  listRegisteredSitemaps,
  planSubmissions,
  readPublishedSitemaps,
  readSitemapHead,
  registrationProblems,
  submissionProblems,
  submitPlan,
  writeSitemap,
} from './lib/gsc-sitemap-sync.mjs';

const WEBMASTERS_SCOPE = 'https://www.googleapis.com/auth/webmasters';
const ISSUE_TITLE = 'Search Console: sitemap non registrate, illeggibili o scomparse';
const PROBE_INTERVAL_MS = 500;
const name = (loc) => new URL(loc).pathname;
const pause = () => new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));

async function probe(loc) {
  await pause();
  try {
    await readSitemapHead(loc);
    return { status: 200 };
  } catch (error) {
    return { status: Number(error.message.match(/^HTTP (\d+)$/)?.[1]) || null, reason: error.message };
  }
}

export async function main({ dryRun = process.argv.includes('--dry-run') } = {}) {
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsPath) throw new Error('GOOGLE_APPLICATION_CREDENTIALS not set');
  const token = await getServiceAccountAccessToken(JSON.parse(readFileSync(credentialsPath, 'utf8')), WEBMASTERS_SCOPE);

  const { published, failures } = await readPublishedSitemaps();
  const before = await listRegisteredSitemaps(token);
  const problems = failures.map(({ loc, reason }) => ({ loc, kind: 'unreadable', detail: reason }));

  // A sitemap that does not answer is not sent: Google would only record an error.
  const plan = [];
  for (const item of planSubmissions(published, before)) {
    const state = item.reason === 'missing' ? await probe(item.loc) : { status: 200 };
    if (state.status === 200) plan.push(item);
    else {
      problems.push({ loc: item.loc, kind: 'unreachable', detail: state.reason });
      published.delete(item.loc);
    }
  }
  const count = (reason) => plan.filter((item) => item.reason === reason).length;
  console.log(`[gsc-sitemaps] published ${published.size}, registered ${before.length}; to send: ${count('missing')} missing, ${count('changed')} changed, ${count('stale-read')} not read lately`);

  const result = dryRun
    ? { submitted: [], failed: [], stopped: null, deferred: plan.length }
    : await submitPlan(plan, (loc) => writeSitemap(token, loc));
  for (const { loc, reason } of result.submitted) console.log(`[gsc-sitemaps] sent ${name(loc)} (${reason})`);
  for (const { loc, error } of result.failed) console.warn(`::warning::[gsc-sitemaps] ${name(loc)}: ${error}`);
  problems.push(...submissionProblems(result));

  // With an unread index the list is incomplete: nothing may be called gone.
  const undeclared = [];
  if (failures.length === 0) {
    for (const entry of before.filter(({ path }) => !published.has(path))) {
      const item = classifyUndeclared(entry, (await probe(entry.path)).status);
      if (item.removable && !dryRun) {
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
  }
  if (result.stopped === 'access-denied') throw new Error('Search Console denies sitemaps.submit');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::[gsc-sitemaps] ${error.message}`);
    process.exitCode = 1;
  });
}
