#!/usr/bin/env node
import fs from 'node:fs';

import {
  EXPIRED_ARCHIVE_LOCALES,
  EXPIRED_ARCHIVE_PLAN_VERSION,
  EXPIRED_LEDGER_ARTIFACT_PREFIX,
  expiredLedgerArtifactName,
  isRunId,
  parseArchiveSignature,
  sectionScope,
  SHARD_ARCHIVE_CHANGED_FILE,
  SHARD_ARCHIVE_RUN_FILE,
  SHARD_FAST_PAGES_FILE,
} from '../lib/expired-archive-lane.mjs';
import { expiredPageCodeDigest } from '../lib/expired-archive-render-code.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

/**
 * Chooses, once per build and for its four languages, whether to render every
 * expired-job page or to leave the unchanged ones to their published copy.
 *
 * A ledger counts only where the complete build that wrote it is online: each
 * shard says so itself, in the commit that published the pages, and names the
 * ones replaced since.
 * A complete build that failed to publish, on every shard or on one, therefore
 * leaves nothing to rely on there, and that section is rendered.
 *
 * node scripts/ci/expired-archive-plan.mjs --out=plan.json [--assume-online=<run id>]
 *
 * --assume-online is for the bench, which publishes nothing: that run counts as
 * online in every section.
 */
const HOUR = 3_600_000;
/** One complete build a day, started in these hours of the Swiss evening. */
const NIGHT_HOURS = [21, 22, 23, 0, 1];
const NIGHTLY_AGE_HOURS = 16;
/** The newest ledger online on this share of the shards is used: the others are rendered. */
const NEWEST_ONLINE_PCT = 90;
/** Without a complete build at night, the next one renders everything. */
const MAX_AGE_HOURS = 36;
const USER_AGENT = 'frontaliereticino-build/1.0 (+https://frontaliereticino.ch)';

const readJson = (name) => JSON.parse(fs.readFileSync(new URL(`../lib/${name}`, import.meta.url), 'utf8'));

const allJobShards = () => jobShards(readJson('section-shard-slugs.json'), readJson('section-shard-owners.json'), readJson('section-shard-site-owners.json'));

/** Job-board shards: the editorial sections hold no expired jobs. */
export function jobShards(slugs, ...ownerMaps) {
  const owners = Object.assign({}, ...ownerMaps);
  return Object.entries(slugs)
    .filter(([section, locales]) => typeof locales === 'object' && !section.startsWith('articoli'))
    .flatMap(([section, locales]) => EXPIRED_ARCHIVE_LOCALES.filter((locale) => locales[locale]).map((locale) => ({
      repo: `${owners[section] ?? 'valerielinc-ops'}/frontaliere-${section}-${locale}`,
      scope: sectionScope(locale, locales[locale]),
    })));
}

/**
 * `ledgers`: [{ run, createdAt }] of the runs with a ledger in all languages.
 * `others`: runs with a ledger of other code. A change taken back makes an old
 * ledger good again by name, but the pages online are those of the change.
 * `shards`: [{ scope, runs, rewritten }], no runs when the shard is unsigned.
 */
export function chooseArchivePlan({ ledgers, others = [], shards, now }) {
  const complete = (reason) => ({ version: EXPIRED_ARCHIVE_PLAN_VERSION, mode: 'complete', reason });
  const ageHours = ({ createdAt }) => (now - createdAt) / HOUR;
  const newestFirst = [...ledgers].sort((left, right) => Number(BigInt(right.run) - BigInt(left.run)));
  if (newestFirst.length === 0) return complete('no ledger of a complete build');
  const isAfter = (run, other) => BigInt(run) > BigInt(other);
  const usable = newestFirst.filter(({ run }) => !others.some((other) => isAfter(other, run)));
  if (usable.length === 0) return complete('the last complete build is of other code');
  const own = new Set(ledgers.map(({ run }) => run));
  const swissHour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Zurich' }).format(now));
  if (NIGHT_HOURS.includes(swissHour) && ageHours(newestFirst[0]) > NIGHTLY_AGE_HOURS) {
    return complete(`nightly: the last ledger is ${ageHours(newestFirst[0]).toFixed(1)} h old`);
  }
  let best = null;
  for (const ledger of usable) {
    if (ageHours(ledger) > MAX_AGE_HOURS) continue;
    const online = shards.filter(({ runs }) => runs.includes(ledger.run) && runs.every((run) => own.has(run) || !isAfter(run, ledger.run)));
    if (!best || online.length > best.online.length) best = { ledger, online };
    if (online.length * 100 >= shards.length * NEWEST_ONLINE_PCT) break;
  }
  if (!best) return complete(`every ledger is older than ${MAX_AGE_HOURS} h`);
  if (best.online.length * 2 < shards.length) return complete(`a complete build is online on ${best.online.length} shards of ${shards.length}`);
  return {
    version: EXPIRED_ARCHIVE_PLAN_VERSION,
    mode: 'reuse',
    reason: `ledger ${ageHours(best.ledger).toFixed(1)} h old, online on ${best.online.length} shards of ${shards.length}`,
    run: best.ledger.run,
    scopes: best.online.map(({ scope }) => scope).sort(),
    rewritten: best.online.flatMap(({ scope, rewritten }) => rewritten.map((page) => `${scope}/${page}`)).sort(),
  };
}

/** Runs on main that left a ledger in every language. */
export function completeLedgers(artifactsByLocale) {
  const runs = new Map();
  for (const artifacts of artifactsByLocale) {
    for (const run of new Set(artifacts.filter(({ expired, workflow_run: run }) => !expired && run?.head_branch === 'main').map(({ workflow_run: run }) => String(run.id)))) {
      const createdAt = Math.min(...artifacts.filter(({ workflow_run: from }) => String(from?.id) === run).map(({ created_at: at }) => Date.parse(at)));
      const seen = runs.get(run) ?? { run, createdAt, locales: 0 };
      runs.set(run, { run, createdAt: Math.min(seen.createdAt, createdAt), locales: seen.locales + 1 });
    }
  }
  return [...runs.values()].filter(({ locales, run, createdAt }) => locales === artifactsByLocale.length && isRunId(run) && Number.isFinite(createdAt))
    .map(({ run, createdAt }) => ({ run, createdAt }));
}

/** Runs on main after the oldest usable ledger that left one of other code. */
export async function otherLedgerRuns({ ledgers, code, now }, getJson) {
  const recent = ledgers.filter(({ createdAt }) => now - createdAt <= MAX_AGE_HOURS * HOUR).map(({ run }) => BigInt(run));
  if (recent.length === 0) return [];
  const oldest = recent.reduce((left, right) => (left < right ? left : right));
  const { workflow_runs: runs } = await getJson('actions/workflows/deploy.yml/runs?branch=main&per_page=100');
  const others = [];
  for (const { id } of runs) {
    if (BigInt(id) <= oldest || ledgers.some(({ run }) => run === String(id))) continue;
    for (let page = 1, left = 1; left > 0; page++) {
      const { artifacts, total_count: total } = await getJson(`actions/runs/${id}/artifacts?per_page=100&page=${page}`);
      const isOther = ({ name }) => name.startsWith(EXPIRED_LEDGER_ARTIFACT_PREFIX) && !name.startsWith(expiredLedgerArtifactName(code, ''));
      if (artifacts.some(isOther)) others.push(String(id));
      left = artifacts.length === 0 || artifacts.some(isOther) ? 0 : total - page * 100;
    }
  }
  return others;
}

async function request(url, { headers = {}, fetchImpl = fetch, attempts = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(30_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      if (attempt >= attempts) throw new Error(`${url}: ${error?.message || error}`);
      await new Promise((resolve) => { setTimeout(resolve, attempt * 1_000); });
    }
  }
}

/** What a shard says of its archive; one that cannot be read says nothing. */
export async function readShard({ repo, scope }, options) {
  const file = (name) => request(`https://raw.githubusercontent.com/${repo}/main/${name}`, options);
  try {
    const runs = parseArchiveSignature(await file(SHARD_ARCHIVE_RUN_FILE));
    if (runs.length === 0) return { scope, runs, rewritten: [] };
    const lists = await Promise.all([SHARD_ARCHIVE_CHANGED_FILE, SHARD_FAST_PAGES_FILE].map(file));
    const pages = new Set(lists.flatMap((list) => (list ?? '').split('\n')).filter((line) => line.endsWith('/index.html')));
    return { scope, runs, rewritten: [...pages].map((line) => line.slice(0, -'/index.html'.length)) };
  } catch (error) {
    console.warn(`::warning::[expired-archive] ${repo} not readable, its pages are rendered: ${error.message}`);
    return { scope, runs: [], rewritten: [] };
  }
}

const assumeOnline = (run) => ({
  version: EXPIRED_ARCHIVE_PLAN_VERSION, mode: 'reuse', reason: 'bench, taken as online everywhere', run, scopes: allJobShards().map(({ scope }) => scope).sort(), rewritten: [],
});

async function plan(code) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_API_URL: api = 'https://api.github.com' } = process.env;
  if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
  const getJson = async (route) => {
    const text = await request(`${api}/repos/${repository}/${route}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
    if (text === null) throw new Error(`${route}: not found`);
    return JSON.parse(text);
  };
  const artifactsByLocale = await Promise.all(EXPIRED_ARCHIVE_LOCALES.map(async (locale) => (
    await getJson(`actions/artifacts?per_page=50&name=${expiredLedgerArtifactName(code, locale)}`)).artifacts));
  const now = Date.now();
  const ledgers = completeLedgers(artifactsByLocale);
  const others = await otherLedgerRuns({ ledgers, code, now }, getJson);
  const shards = [];
  const pending = allJobShards();
  while (pending.length > 0) shards.push(...await Promise.all(pending.splice(0, 16).map((shard) => readShard(shard))));
  const chosen = chooseArchivePlan({ ledgers, others, shards, now });
  const skipped = shards.filter(({ scope }) => chosen.mode === 'reuse' && !chosen.scopes.includes(scope));
  if (skipped.length > 0) console.warn(`::warning::[expired-archive] rendered in full, the complete build is not online there: ${skipped.map(({ scope }) => scope).join(' ')}`);
  return chosen;
}

async function main() {
  const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const out = option('out');
  const assumed = option('assume-online');
  if (!out || (assumed !== undefined && !isRunId(assumed))) throw new Error('usage: expired-archive-plan.mjs --out=<file> [--assume-online=<run id>]');
  let code;
  try {
    code = expiredPageCodeDigest(process.cwd());
  } catch (error) {
    // Nothing to tell this ledger from one of other pages: as with the lane off.
    console.warn(`::warning::[expired-archive] every page is rendered, no ledger: ${error?.message || error}`);
    return;
  }
  let chosen;
  try {
    chosen = assumed ? assumeOnline(assumed) : await plan(code);
  } catch (error) {
    // Not knowing what is online, render it all: slower, never wrong.
    console.warn(`::warning::[expired-archive] no plan: ${error?.message || error}`);
    chosen = { version: EXPIRED_ARCHIVE_PLAN_VERSION, mode: 'complete', reason: 'the plan could not be made' };
  }
  // Started again under the same number, a build would replace a ledger whose
  // pages may be online already, signed with that number: it leaves none.
  if (chosen.mode === 'complete' && Number(process.env.GITHUB_RUN_ATTEMPT) > 1) {
    console.log(`[expired-archive] complete: ${chosen.reason}; run started again, no ledger`);
    return;
  }
  fs.writeFileSync(out, `${JSON.stringify(chosen)}\n`);
  console.log(`[expired-archive] ${chosen.mode}: ${chosen.reason}${chosen.mode === 'reuse' ? `, run ${chosen.run}, ${chosen.rewritten.length} pages replaced since` : ''}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${chosen.mode}\nrun=${chosen.run ?? ''}\nledger=${expiredLedgerArtifactName(code, '')}\n`);
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::[expired-archive] ${error?.message || error}`);
    process.exitCode = 1;
  });
}
