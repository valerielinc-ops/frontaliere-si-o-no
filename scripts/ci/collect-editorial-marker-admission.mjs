#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { digestDocument } from '../lib/canonical-json-digest.mjs';
import { readBoundedResponseBytes } from '../lib/bounded-response-body.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { LOCALES } from './locale-publish-provenance.mjs';

const REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const REPOSITORY_ID = 1155425496;
const OWNER_ID = 260919838;
const WORKFLOWS = {
  source: { id: 233284293, path: '.github/workflows/deploy.yml', events: ['push', 'workflow_dispatch'] },
  publisher: { id: 300318685, path: '.github/workflows/deploy-publish.yml', events: ['workflow_dispatch'] },
};
const PREFLIGHT_JOB = 'Preflight sticky section tree layouts';
const PREFLIGHT_STEP = 'Register and probe cross-locale fan-out decisions';
const PREFLIGHT_COMMAND = [
  "PREFLIGHT_LOCALES=\"$(node -e '",
  "const pending = JSON.parse(process.env.PENDING_NONIT_LOCALES || \"[]\");",
  "const tail = JSON.parse(process.env.TAIL_LOCALES || \"[]\");",
  "const locales = [...new Set([...pending, ...(tail.includes(\"it\") ? [\"it\"] : [])])];",
  "process.stdout.write(locales.join(\",\"));",
  "')\"",
  "if [ -z \"$PREFLIGHT_LOCALES\" ]; then",
  "echo \"::error::preflight has no section-push locales; refusing section pushes\"",
  "exit 1",
  "fi",
  "node scripts/ci/section-tree-layout-preflight.mjs \\",
  "--metrics-dir \"$METRICS_DIR\" \\",
  "--source-run-id \"$SOURCE_RUN_ID\" \\",
  "--source-run-attempt \"$SOURCE_RUN_ATTEMPT\" \\",
  "--source-sha \"$SOURCE_SHA\" \\",
  "--source-has-metrics-contract \"$SOURCE_HAS_METRICS_CONTRACT\" \\",
  "--locales \"$PREFLIGHT_LOCALES\" \\",
  "--threshold \"$FANOUT_AUTO_THRESHOLD_PCT\" \\",
  "--tree-limit \"$SHARD_REMOTE_TREE_LIMIT_BYTES\" \\",
  "--github-output \"$GITHUB_OUTPUT\" | tee -a \"$GITHUB_STEP_SUMMARY\"",
];
const CDN = 'https://cdn.frontaliereticino.ch/cdn-build-id.txt';
const SHA = /^[0-9a-f]{40}$/u;
const exec = promisify(execFile);
const digest = (text) => createHash('sha256').update(text).digest('hex');
const unsigned = (value) => Number.isSafeInteger(value) && value > 0;
const buildId = (value) => typeof value === 'string' && value.length === 13 && /^[0-9]{13}$/u.test(value);

function requireProof(condition, reason) {
  if (!condition) throw new Error(reason);
}

function exactlyOne(items, name) {
  const matches = items.filter((item) => item?.name === name);
  requireProof(matches.length === 1, `Missing or ambiguous GitHub record for ${name}`);
  return matches[0];
}

function successfulStep(job, name) {
  const step = exactlyOne(job.steps ?? [], name);
  requireProof(step.status === 'completed' && step.conclusion === 'success'
    && Number.isFinite(Date.parse(step.started_at)) && Number.isFinite(Date.parse(step.completed_at))
    && Date.parse(step.started_at) <= Date.parse(step.completed_at),
  `Required step did not succeed for ${name}`);
  return step;
}

function scopedJob(jobs, identity, name) {
  const job = exactlyOne(jobs, name);
  requireProof(unsigned(job.id) && job.run_id === identity.id && job.run_attempt === identity.attempt
    && job.head_sha === identity.sha && job.status === 'completed' && job.conclusion === 'success',
  `Required job did not succeed for the exact attempt for ${name}`);
  return job;
}

function assertRun(run, expected, role) {
  const workflow = WORKFLOWS[role];
  requireProof(run?.id === expected.id && run.run_attempt === expected.attempt && run.head_sha === expected.sha
    && run.workflow_id === workflow.id && run.path === workflow.path && run.head_branch === 'main'
    && workflow.events.includes(run.event)
    && run.repository?.id === REPOSITORY_ID && run.repository?.owner?.id === OWNER_ID
    && run.head_repository?.id === REPOSITORY_ID,
  `GitHub split-publisher ${role} identity or attempt disagrees`);
  requireProof(role !== 'source' || (run.status === 'completed' && run.conclusion === 'success'),
    'GitHub source did not complete successfully');
}

function logLines(log, step) {
  const start = Date.parse(step.started_at);
  const end = Date.parse(step.completed_at);
  return log.split('\n').flatMap((line) => {
    const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (.*)$/u.exec(line.replace(/\r$/u, ''));
    if (!match) return [];
    const timestamp = Date.parse(match[1]);
    // Job metadata records whole seconds, while log records retain fractions.
    return timestamp >= start && timestamp < end + 1000 ? [match[2].replace(/\x1b\[[0-9;]*m/gu, '')] : [];
  });
}

function commandGroup(lines, header, command, label) {
  const candidates = [];
  for (let start = 0; start < lines.length; start += 1) {
    if (lines[start] !== header) continue;
    let end = start + 1;
    while (end < lines.length && !lines[end].startsWith('##[')) end += 1;
    const body = lines.slice(start + 1, end);
    const environment = body.indexOf('env:');
    if (environment < 0 || !body.slice(0, environment).some((line) => line.trim() === command)) continue;
    requireProof(lines[end] === '##[endgroup]' && environment === body.lastIndexOf('env:'),
      `Unclosed or ambiguous command log for ${label}`);
    candidates.push({ end, commandLines: body.slice(0, environment), environment: body.slice(environment + 1) });
  }
  requireProof(candidates.length === 1, `Missing or ambiguous command log for ${label}`);
  return candidates[0];
}

function exactEnvironment(environment, expected, label) {
  for (const [name, value] of Object.entries(expected)) {
    const assignments = environment.filter((line) => line.split(':', 1)[0].trim().toUpperCase() === name);
    requireProof(assignments.length === 1 && assignments[0] === `  ${name}: ${value}`,
      `Missing, false or ambiguous ${name} in command environment for ${label}`);
  }
}

export function parseEditorialBuildExclusion(log, step, locale) {
  requireProof(LOCALES.includes(locale), 'Invalid locale');
  const group = commandGroup(logLines(log, step), '##[group]Run set -o pipefail',
    'npm run build:ci 2>&1 | tee /tmp/build.log', `SSG ${locale}`);
  exactEnvironment(group.environment, {
    BUILD_LOCALE: locale,
    BUILD_STAGED_PHASE: 'ssg',
    ARTICOLISVIZZERA_BUILD_EMIT_SKIP: 'true',
  }, `SSG ${locale}`);
  return { locale, buildTimeExcluded: true, matchedEnvironmentSha256: digest(
    `BUILD_LOCALE=${locale}\nBUILD_STAGED_PHASE=ssg\nARTICOLISVIZZERA_BUILD_EMIT_SKIP=true\n`,
  ) };
}

function parsePlan(log, step, source) {
  const lines = logLines(log, step);
  const group = commandGroup(lines, '##[group]Run set -euo pipefail',
    'node scripts/ci/resolve-locale-publish-plan.mjs \\', 'locale resolver');
  exactEnvironment(group.environment, {
    SOURCE_RUN_ID: String(source.id), SOURCE_SHA: source.sha, SOURCE_RUN_CONCLUSION: 'success',
  }, 'locale resolver');
  const encoded = lines[group.end + 1];
  requireProof(encoded?.startsWith('{"allowed":')
    && lines.filter((line) => line.startsWith('{"allowed":')).length === 1,
  'Missing or ambiguous resolved publish plan after its command');
  const plan = parseGitHubJson(encoded, 'Invalid resolved publish plan JSON');
  // The resolver writes JSON.stringify output. A different byte sequence on
  // roundtrip detects duplicate keys without trusting a last-wins decoder.
  requireProof(JSON.stringify(plan) === encoded, 'Resolved publish plan JSON is not canonical for the runner');
  const localeSet = (value) => Array.isArray(value) && value.length === LOCALES.length
    && new Set(value).size === LOCALES.length && value.every((locale) => LOCALES.includes(locale));
  requireProof(plan.allowed === true && plan.mode === 'partial' && plan.sourceConclusion === 'success'
    && plan.sourceRunId === String(source.id) && plan.sourceSha === source.sha && buildId(plan.buildId)
    && Array.isArray(plan.healthyLocales) && plan.healthyLocales.length === 0
    && localeSet(plan.tailLocales) && localeSet(plan.staleLocales) && plan.recoveryRequired === false,
  'Source resolver did not admit the exact deferred four-locale build');
  return {
    buildId: plan.buildId,
    sourcePlan: plan,
    planSha256: digestDocument(plan).slice(7),
    sourcePlanRawSha256: digest(encoded),
  };
}

function parsePublisherConsumedAttempt(log, step, source, publisher, jobId) {
  const invocation = 'node scripts/ci/section-tree-layout-preflight.mjs \\';
  const group = commandGroup(logLines(log, step), '##[group]Run set -euo pipefail',
    invocation, 'publisher source-attempt preflight');
  const command = group.commandLines.map((line) => line.trim());
  if (command[0] === 'set -euo pipefail') command.shift();
  if (command.at(-1) === 'shell: /usr/bin/bash -e {0}'
    || command.at(-1) === 'shell: /usr/bin/bash --noprofile --norc -e -o pipefail {0}') command.pop();
  requireProof(command.length === PREFLIGHT_COMMAND.length
    && PREFLIGHT_COMMAND.every((line, index) => line === command[index]),
  'Publisher preflight command does not consume the exact source attempt tuple');
  const environment = { SOURCE_RUN_ID: String(source.id), SOURCE_RUN_ATTEMPT: String(source.attempt), SOURCE_SHA: source.sha };
  exactEnvironment(group.environment, environment, 'publisher source-attempt preflight');
  const canonical = Object.entries(environment).map(([key, value]) => key + '=' + value + '\n').join('');
  const run = ({ id, attempt, sha }) => ({ id, attempt, sha });
  return {
    source: run(source), publisher: run(publisher), jobId, step: PREFLIGHT_STEP,
    matchedEnvironmentSha256: digest(canonical),
  };
}

async function readPublisherConsumedAttempt(jobs, source, publisher, get, getJobLog) {
  const listed = scopedJob(jobs, publisher, PREFLIGHT_JOB);
  const listedStep = successfulStep(listed, PREFLIGHT_STEP);
  const direct = scopedJob([await get(`jobs/${listed.id}`)], publisher, PREFLIGHT_JOB);
  const step = successfulStep(direct, PREFLIGHT_STEP);
  requireProof(direct.id === listed.id && unsigned(step.number) && step.number === listedStep.number
    && step.started_at === listedStep.started_at && step.completed_at === listedStep.completed_at,
  'Exact publisher preflight job readback disagrees with its attempt inventory');
  return parsePublisherConsumedAttempt(await getJobLog(direct.id), step, source, publisher, direct.id);
}

async function githubGet(path, maxBuffer, flags = []) {
  try {
    const { stdout } = await exec('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
      `repos/${REPOSITORY}/actions/${path}`, ...flags], { maxBuffer, timeout: 90_000 });
    return stdout;
  } catch {
    throw new Error('Authenticated GitHub read failed or exceeded its bounds');
  }
}

function parseGitHubJson(bytes, reason) {
  try {
    return JSON.parse(bytes);
  } catch {
    throw new Error(reason);
  }
}

const defaultGet = async (path) => parseGitHubJson(
  await githubGet(path, 4 * 1024 * 1024), 'Authenticated GitHub response is not valid JSON',
);
// gh >= 2.98 refuses a log with colour codes without the flag, older ones do not know it.
const defaultLog = (jobId) => {
  const read = (flags) => githubGet(`jobs/${jobId}/logs`, 32 * 1024 * 1024, flags);
  return read(['--allow-escape-sequences']).catch(() => read([]));
};

export async function readEditorialCdnBuild() {
  const url = new URL(CDN);
  url.searchParams.set('nocache', String(Date.now()));
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', cache: 'no-store',
    headers: { 'Cache-Control': 'no-cache, no-store' }, signal: AbortSignal.timeout(10_000),
  });
  requireProof(response.status === 200 && !response.redirected, 'Exact CDN marker read was unsuccessful');
  const bytes = await readBoundedResponseBytes(response, 32);
  const text = bytes && new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const generation = text?.replace(/\r?\n$/u, '');
  requireProof(buildId(generation), 'CDN marker did not contain a build ID');
  return { buildId: generation, observedAt: Math.floor(Date.now() / 1000) };
}

/** Diagnostic read only. Successful observation never issues write authority. */
export async function collectEditorialMarkerAdmission({ source, publisher }, {
  get = defaultGet, getJobLog = defaultLog, readCdn = readEditorialCdnBuild,
} = {}) {
  for (const entry of [source, publisher]) {
    requireProof(unsigned(entry?.id) && unsigned(entry.attempt) && typeof entry.sha === 'string'
      && entry.sha.length === 40 && SHA.test(entry.sha), 'Invalid exact GitHub run selection');
  }
  requireProof(source.id !== publisher.id, 'Source and publisher runs must be distinct');
  for (const [role, expected] of Object.entries({ source, publisher })) {
    const current = await get(`runs/${expected.id}`);
    const exact = await get(`runs/${expected.id}/attempts/${expected.attempt}`);
    assertRun(current, expected, role);
    assertRun(exact, expected, role);
  }
  async function jobs(entry) {
    const page = await get(`runs/${entry.id}/attempts/${entry.attempt}/jobs?per_page=100`);
    requireProof(Array.isArray(page.jobs) && page.total_count === page.jobs.length, 'Exact attempt jobs are incomplete');
    return page.jobs;
  }

  const sourceJobs = await jobs(source);
  const publisherJobs = await jobs(publisher);
  const validation = scopedJob(publisherJobs, publisher, 'Validate canonical source build');
  successfulStep(validation, 'Validate source build identity and inputs');
  const resolver = scopedJob(publisherJobs, publisher, 'Resolve per-locale publish plan');
  const resolution = successfulStep(resolver, 'Resolve fail-closed locale plan');
  const cdn = scopedJob(publisherJobs, publisher, 'Publish IT CDN assets first');
  successfulStep(cdn, 'Require IT CDN build id before shard pushes');
  successfulStep(cdn, 'Write durable IT CDN receipt');
  const plan = parsePlan(await getJobLog(resolver.id), resolution, source);
  const publisherSourceAttemptProof = await readPublisherConsumedAttempt(publisherJobs, source, publisher, get, getJobLog);
  async function receiptArtifact(locale) {
    const name = `locale-publish-provenance-${locale}-${source.id}`;
    const listing = await get(`runs/${source.id}/artifacts?name=${name}&per_page=10`);
    requireProof(listing.total_count === 1 && Array.isArray(listing.artifacts)
      && listing.artifacts.length === 1, `Missing or ambiguous provenance artifact for ${locale}`);
    const [artifact] = listing.artifacts;
    const run = artifact.workflow_run;
    requireProof(artifact.name === name && unsigned(artifact.id) && artifact.expired === false
      && unsigned(artifact.size_in_bytes) && artifact.size_in_bytes <= 64 * 1024
      && typeof artifact.digest === 'string' && artifact.digest.length === 71
      && /^sha256:[0-9a-f]{64}$/u.test(artifact.digest)
      && run?.id === source.id && run.repository_id === REPOSITORY_ID
      && run.head_repository_id === REPOSITORY_ID && run.head_branch === 'main' && run.head_sha === source.sha,
    `Provenance artifact does not match exact source for ${locale}`);
    return { id: artifact.id, digest: artifact.digest };
  }

  const scopes = {};
  for (const locale of LOCALES) {
    const job = scopedJob(sourceJobs, source, `build-locale (${locale})`);
    const buildStep = successfulStep(job, `Build (BUILD_LOCALE=${locale})`);
    successfulStep(job, 'Write locale publish provenance');
    scopes[locale] = {
      jobId: job.id, provenanceArtifact: await receiptArtifact(locale),
      ...parseEditorialBuildExclusion(await getJobLog(job.id), buildStep, locale),
    };
  }
  let cdnSnapshot;
  try {
    cdnSnapshot = await readCdn();
  } catch {
    cdnSnapshot = null;
  }
  for (const [role, expected] of Object.entries({ source, publisher })) {
    assertRun(await get(`runs/${expected.id}`), expected, role);
  }
  const now = Math.floor(Date.now() / 1000);
  const liveCdnMatches = buildId(cdnSnapshot?.buildId) && unsigned(cdnSnapshot.observedAt)
    && cdnSnapshot.observedAt <= now && now - cdnSnapshot.observedAt <= 30
    && cdnSnapshot.buildId === plan.buildId;
  return {
    status: 'held', releaseAuthorized: false,
    holds: [
      ...(!liveCdnMatches ? ['live-cdn-build-unconfirmed'] : []),
      'immutable-per-locale-exclusion-attestation-unavailable',
      'shared-generation-fence-unverified',
    ],
    source, publisher, ...plan, publisherSourceAttemptProof, scopes, liveCdnMatches,
    cdnSnapshot: cdnSnapshot && { buildId: cdnSnapshot.buildId, observedAt: cdnSnapshot.observedAt },
    githubJobs: { validation: validation.id, resolver: resolver.id, cdn: cdn.id },
  };
}

if (isInvokedDirectly(import.meta.url)) {
  const [sourceId, sourceAttempt, sourceSha, publisherId, publisherAttempt, publisherSha] = process.argv.slice(2);
  const run = (id, attempt, sha) => ({ id: Number(id), attempt: Number(attempt), sha });
  try {
    requireProof(process.argv.length === 8, 'Expected exact source and publisher run ID, attempt and SHA');
    const summary = await collectEditorialMarkerAdmission({
      source: run(sourceId, sourceAttempt, sourceSha),
      publisher: run(publisherId, publisherAttempt, publisherSha),
    });
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(JSON.stringify({ status: 'held', releaseAuthorized: false, reason: error.message }));
    process.exitCode = 1;
  }
}
