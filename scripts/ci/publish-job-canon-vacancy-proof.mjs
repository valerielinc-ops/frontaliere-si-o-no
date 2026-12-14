#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { createR2Request } from '../lib/r2-section-lock.mjs';
import { parseJsonNoDuplicates } from '../lib/json-no-duplicates.mjs';
import { publishExactVacancyProof } from '../lib/job-canon-vacancy-publish.mjs';
import { SECTION_TREE_LAYOUT_CDN_BASE } from '../../infra/cloudflare-worker/section-tree-layout-schema.js';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

const execute = promisify(execFile);
const repository = 'valerielinc-ops/frontaliere-si-o-no';
const repositoryId = 1155425496;
const hex64 = /^[a-f0-9]{64}$/;
const oid = /^[a-f0-9]{40}$/;
const decimal = /^[1-9][0-9]*$/;
const proofLimit = 262144;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const parse = (bytes, name) => parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), name);

function requireThat(value, message) {
  if (!value) throw new Error(message);
}

function publisherIdentity(env) {
  requireThat(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repository
    && env.GITHUB_REPOSITORY_ID === String(repositoryId) && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && env.GITHUB_REF === 'refs/heads/main'
    && env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/deploy-publish.yml@refs/heads/main`
    && env.GITHUB_JOB === 'publish' && env.GH_TOKEN
    && [env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT, env.VACANCY_SOURCE_RUN_ID, env.VACANCY_SOURCE_RUN_ATTEMPT]
      .every(value => typeof value === 'string' && decimal.test(value))
    && [env.GITHUB_WORKFLOW_SHA, env.VACANCY_SOURCE_SHA].every(value => typeof value === 'string' && oid.test(value))
    && typeof env.VACANCY_PLAN_SHA256 === 'string' && hex64.test(env.VACANCY_PLAN_SHA256)
    && typeof env.VACANCY_BUILD_ID === 'string' && /^\d{13}$/.test(env.VACANCY_BUILD_ID),
  'Unverified protected vacancy proof publisher invocation');
  requireThat(env.VACANCY_SOURCE_RUN_ID !== env.GITHUB_RUN_ID, 'Source and publisher runs must differ');
  return {
    sourceRunId: env.VACANCY_SOURCE_RUN_ID,
    sourceRunAttempt: env.VACANCY_SOURCE_RUN_ATTEMPT,
    sourceCommit: env.VACANCY_SOURCE_SHA,
    generation: env.VACANCY_BUILD_ID,
    publisherRunId: env.GITHUB_RUN_ID,
    publisherRunAttempt: env.GITHUB_RUN_ATTEMPT,
    publisherSha: env.GITHUB_WORKFLOW_SHA,
  };
}

async function ghJson(env, endpoint, args = [], maxBuffer = 8 * 1024 * 1024) {
  const cliEnv = { PATH: env.PATH, GH_TOKEN: env.GH_TOKEN, GH_PROMPT_DISABLED: '1' };
  const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
    `repos/${repository}/${endpoint}`, ...args], { env: cliEnv, timeout: 30_000, maxBuffer, encoding: 'buffer' });
  return parse(stdout, endpoint);
}

function exactSuccessfulJob(jobs, name, publisher) {
  const matches = jobs.filter(job => job.name === name && job.status === 'completed' && job.conclusion === 'success'
    && job.head_sha === publisher.publisherSha && job.run_id === Number(publisher.publisherRunId)
    && job.run_attempt === Number(publisher.publisherRunAttempt));
  requireThat(matches.length === 1, 'Native final artifact did not have one successful exact-attempt job');
  return matches[0];
}

function assertUploadStep(job, artifact, name) {
  const steps = job.steps.filter(step => (step.name === name || step.name === 'Retry ' + name)
    && step.status === 'completed' && step.conclusion === 'success');
  const uploadedAt = Date.parse(artifact.created_at);
  requireThat(steps.length === 1 && Number.isFinite(uploadedAt)
    && Date.parse(job.started_at) <= Date.parse(steps[0].started_at)
    && Date.parse(steps[0].started_at) <= uploadedAt
    && uploadedAt <= Date.parse(steps[0].completed_at)
    && Date.parse(steps[0].completed_at) <= Date.parse(job.completed_at),
  'Native exact artifact was not uploaded by its successful publisher step');
}

function artifactByName(artifacts, name, publisher) {
  const matches = artifacts.filter(artifact => artifact.name === name && artifact.expired === false);
  requireThat(matches.length === 1, 'Expected one unexpired exact native publisher artifact');
  const artifact = matches[0];
  requireThat(Number.isSafeInteger(artifact.id) && artifact.id > 0
    && Number.isSafeInteger(artifact.size_in_bytes) && artifact.size_in_bytes > 0
    && /^sha256:[a-f0-9]{64}$/.test(artifact.digest)
    && artifact.workflow_run?.id === Number(publisher.publisherRunId)
    && artifact.workflow_run.repository_id === repositoryId
    && artifact.workflow_run.head_sha === publisher.publisherSha,
  'Native artifact identity differs from the exact publisher attempt');
  return artifact;
}

async function writeChildOutput(command, args, output, { env, timeout = 120_000 } = {}) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { if (stderr.length < 8192) stderr += chunk.toString('utf8'); });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
  try {
    const exited = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => resolve({ status, signal }));
    });
    const [, result] = await Promise.all([
      pipeline(child.stdout, createWriteStream(output, { flags: 'wx', mode: 0o600 })), exited,
    ]);
    if (result.status !== 0) throw new Error(`${command} exited ${result.signal ?? result.status}: ${stderr.slice(0, 300)}`);
    return result.status;
  } catch (error) {
    if (timedOut) throw new Error(`${command} timed out`);
    throw error;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

async function downloadArtifactZip(artifact, destination, env) {
  const apiEnv = { PATH: env.PATH, GH_TOKEN: env.GH_TOKEN, GH_PROMPT_DISABLED: '1' };
  await writeChildOutput('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
    `repos/${repository}/actions/artifacts/${artifact.id}/zip`], destination, { env: apiEnv, timeout: 180_000 });
  const info = await stat(destination);
  const digest = await fileSha256(destination);
  requireThat(info.isFile() && info.size === artifact.size_in_bytes && `sha256:${digest}` === artifact.digest,
    'Downloaded exact native artifact differs from GitHub metadata');
}

async function extractUniqueZipMember(zipFile, member, destination, { batchArchive = false, locale } = {}) {
  const { stdout } = await execute('unzip', ['-Z1', zipFile], { timeout: 15_000, maxBuffer: 262144, encoding: 'utf8' });
  const members = stdout.trim().split('\n').filter(Boolean);
  requireThat(new Set(members).size === members.length && members.filter(value => value === member).length === 1
    && (batchArchive
      ? typeof locale === 'string' && members.every(value => /^[a-z-]+-dist-(?:it|en|de|fr)\.tar$/.test(value)
        && value.endsWith(`-dist-${locale}.tar`))
      : members.length === 1),
  'Unexpected native artifact member roster');
  await writeChildOutput('unzip', ['-p', zipFile, member], destination, { env: { PATH: process.env.PATH }, timeout: 180_000 });
}

async function fileSha256(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function clonePublisherRepo(repositoryName, destination, env) {
  requireThat(/^[A-Za-z0-9-]+\/frontaliere-[a-z]+-(?:it|en|de|fr)$/.test(repositoryName),
    'Unexpected native section repository');
  const token = env.GITHUB_PAT;
  requireThat(typeof token === 'string' && token.length > 0, 'Required publication credential GITHUB_PAT is unavailable');
  const authorization = Buffer.from(`x-access-token:${token}`).toString('base64');
  const gitEnv = {
    PATH: env.PATH,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authorization}`,
  };
  await execute('git', ['clone', '--quiet', '--no-tags', `https://github.com/${repositoryName}.git`, destination],
    { env: gitEnv, timeout: 300_000, maxBuffer: 8192 });
  return gitEnv;
}

async function ensureCommit(repoPath, commit, gitEnv) {
  const args = ['-C', repoPath];
  try {
    await execute('git', [...args, 'cat-file', '-e', `${commit}^{tree}`], { env: gitEnv, timeout: 10_000, maxBuffer: 4096 });
  } catch {
    await execute('git', [...args, 'fetch', '--no-tags', 'origin', commit], { env: gitEnv, timeout: 120_000, maxBuffer: 8192 });
  }
  const { stdout } = await execute('git', [...args, 'rev-parse', '--verify', `${commit}^{tree}`],
    { env: gitEnv, timeout: 10_000, maxBuffer: 4096, encoding: 'utf8' });
  return stdout.trim();
}

async function publicJson(base, key, fetchImpl = fetch) {
  const url = new URL(key, `${base.replace(/\/$/, '')}/`);
  const response = await fetchImpl(url, {
    redirect: 'manual', cache: 'no-store',
    headers: { 'cache-control': 'no-cache', 'accept-encoding': 'identity' },
    signal: AbortSignal.timeout(10_000),
  });
  requireThat(response.status === 200 && !response.redirected && response.body
    && /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
    && !response.headers.has('content-range'), 'Worker-consumed vacancy proof URL is not readable');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      requireThat(size <= proofLimit, 'Worker-consumed vacancy proof exceeds its reader scope');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function verifyWorkerReceiptReadback({ base, generation, receiptSha256, receiptBody, anchorBody, expected, fetchImpl = fetch }) {
  requireThat(typeof base === 'string' && typeof generation === 'string' && /^\d{13}$/.test(generation)
    && typeof receiptSha256 === 'string' && hex64.test(receiptSha256)
    && Buffer.byteLength(receiptBody) <= proofLimit && Buffer.byteLength(anchorBody) <= proofLimit
    && hash(Buffer.from(receiptBody)) === receiptSha256, 'Invalid expected Worker receipt');
  const prefix = `job-canon/releases/${generation}/proof/`;
  const [anchorRaw, receiptRaw] = await Promise.all([
    publicJson(base, `${prefix}anchor.json`, fetchImpl),
    publicJson(base, `${prefix}${receiptSha256}.json`, fetchImpl),
  ]);
  requireThat(anchorRaw.toString('utf8') === anchorBody && receiptRaw.toString('utf8') === receiptBody,
    'Worker-consumed vacancy receipt readback differs from this publisher attempt');
  const anchor = parse(anchorRaw, 'public vacancy release anchor');
  const receipt = parse(receiptRaw, 'public vacancy release proof');
  requireThat(anchor?.kind === 'job-canon-vacancy-release-anchor-v1'
    && anchor.generation === generation && anchor.receiptSha256 === receiptSha256
    && anchor.sourceRunId === expected.sourceRunId && anchor.sourceRunAttempt === expected.sourceRunAttempt
    && anchor.sourceCommit === expected.sourceCommit && anchor.scopeSha256 === expected.scopeSha256
    && anchor.publicationSha256 === expected.publicationSha256
    && receipt?.kind === 'job-canon-vacancy-shard-byte-proof-v1' && receipt.version === 1
    && receipt.generation === generation && receipt.sourceRunId === expected.sourceRunId
    && receipt.sourceRunAttempt === expected.sourceRunAttempt && receipt.sourceCommit === expected.sourceCommit
    && receipt.scopeSha256 === expected.scopeSha256 && receipt.publicationSha256 === expected.publicationSha256,
  'Worker-consumed vacancy receipt identity differs from the exact source attempt');
  return { receiptSha256, generation, sourceRunId: expected.sourceRunId, sourceRunAttempt: expected.sourceRunAttempt };
}

async function createProofInputs(env, publisher, scratch) {
  const root = path.join(env.RUNNER_TEMP, 'job-canon-vacancy-native-inputs');
  const inputs = parse(await readFile(path.join(root, 'inputs.json')), 'complete native vacancy inputs');
  const scopeBytes = await readFile(path.join(root, 'scope.json'));
  const scopeSha = hash(scopeBytes);
  requireThat(inputs?.kind === 'job-canon-vacancy-native-inputs-v2'
    && inputs.planSha256 === env.VACANCY_PLAN_SHA256 && inputs.scopeSha256 === scopeSha
    && ['sourceRunId','sourceRunAttempt','sourceCommit','generation','publisherRunId','publisherRunAttempt','publisherSha']
      .every(key => inputs[key] === publisher[key])
    && Array.isArray(inputs.sections) && inputs.sections.length > 0
    && Array.isArray(inputs.finalEvidence) && inputs.finalEvidence.length > 0,
  'Collected native vacancy inputs do not match this exact source and publisher attempt');
  const scope = parse(scopeBytes, 'frozen native vacancy scope');
  requireThat(scope.sourceCommit === publisher.sourceCommit && scope.generation === publisher.generation,
    'Frozen native vacancy scope belongs to a different generation');

  const apiRun = `actions/runs/${publisher.publisherRunId}`;
  const [rawArtifacts, rawJobs] = await Promise.all([
    ghJson(env, `${apiRun}/artifacts?per_page=100`, ['--paginate', '--slurp'], 8 * 1024 * 1024),
    ghJson(env, `${apiRun}/attempts/${publisher.publisherRunAttempt}/jobs?per_page=100`, ['--paginate', '--slurp'], 8 * 1024 * 1024),
  ]);
  const artifacts = rawArtifacts.flatMap(page => page.artifacts ?? []);
  const jobs = rawJobs.flatMap(page => page.jobs ?? []);
  const suffix = `-${publisher.publisherRunId}-${publisher.publisherRunAttempt}`;
  const sections = new Map();
  for (const item of inputs.sections) {
    requireThat(typeof item.sectionLocale === 'string' && /^[a-z-]+-(?:it|en|de|fr)$/.test(item.sectionLocale)
      && typeof item.custodyBase64 === 'string' && typeof item.packWitnessBase64 === 'string'
      && !sections.has(item.sectionLocale), 'Malformed or duplicated native section input');
    const custodyRaw = Buffer.from(item.custodyBase64, 'base64');
    const witnessRaw = Buffer.from(item.packWitnessBase64, 'base64');
    const custody = parse(custodyRaw, 'native section Git custody');
    const witness = parse(witnessRaw, 'native section pack witness');
    requireThat(custody?.receipt?.kind === 'job-canon-vacancy-section-post-push-v1'
      && witness?.kind === 'job-canon-vacancy-native-pack-witness-v1'
      && ['sourceRunId','sourceRunAttempt','sourceCommit','generation','publisherRunId','publisherRunAttempt','publisherSha','scopeSha256']
        .every(key => custody.receipt[key] === publisher[key] && witness[key] === publisher[key]
          || key === 'scopeSha256' && custody.receipt[key] === scopeSha && witness[key] === scopeSha)
      && custody.receipt.section + '-' + custody.receipt.locale === item.sectionLocale
      && witness.section === custody.receipt.section && witness.locale === custody.receipt.locale
      && Array.isArray(custody.receipt.targets) && Array.isArray(witness.evidence),
    'Native section custody is not bound to this publisher attempt');
    sections.set(item.sectionLocale, { item, custodyRaw, witnessRaw, custody: custody.receipt, witness });
  }

  const expectedLocales = new Set([...sections.keys()].map(key => key.slice(key.lastIndexOf('-') + 1)));
  const finalLocales = new Set();
  const trustedShards = [];
  const manifestBytesByArtifact = new Map();
  const shardInputsByArtifact = new Map();
  const repoPaths = new Map();
  const archivePaths = new Map();
  let gitEnv;

  for (const final of inputs.finalEvidence) {
    const wrapperRaw = Buffer.from(final.projectionBase64 ?? '', 'base64');
    requireThat(wrapperRaw.length > 0 && hash(wrapperRaw) === final.projectionSha256,
      'Exact final projection transport digest differs');
    const wrapper = parse(wrapperRaw, 'exact final native vacancy projection');
    const projection = wrapper?.projection;
    const locale = projection?.locale;
    requireThat(['it','en','de','fr'].includes(locale) && !finalLocales.has(locale)
      && ['sourceRunId','sourceRunAttempt','sourceCommit','generation','publisherRunId','publisherRunAttempt','publisherSha']
        .every(key => projection[key] === publisher[key])
      && projection.scopeSha256 === scopeSha && Array.isArray(projection.entries),
    'Final native projection is incomplete or belongs to another source attempt');
    finalLocales.add(locale);
    const expectedSections = [...sections.keys()].filter(key => key.endsWith('-' + locale));
    requireThat(projection.entries.length === expectedSections.length
      && new Set(projection.entries.map(entry => entry.section)).size === projection.entries.length,
    'Final native projection does not cover the complete selected section set');

    const projectionArtifactName = `job-canon-vacancy-final-${locale}${suffix}`;
    const projectionArtifact = artifactByName(artifacts, projectionArtifactName, publisher);
    requireThat(String(projectionArtifact.id) === final.transportArtifactId
      && projectionArtifact.digest === `sha256:${final.transportSha256}`,
    'Final native projection transport is not the exact publisher artifact');

    const manifestName = `section-page-manifest-${locale}-${publisher.publisherRunId}`;
    requireThat(projection.finalManifestName === manifestName
      && wrapper.nativeManifest?.id && wrapper.nativeManifest?.digest,
    'Final native projection has no exact manifest upload identity');
    const manifestArtifact = artifactByName(artifacts, manifestName, publisher);
    requireThat(String(manifestArtifact.id) === wrapper.nativeManifest.id
      && manifestArtifact.digest === `sha256:${wrapper.nativeManifest.digest}`,
    'Native final manifest differs from its successful upload output');
    const manifestJobName = locale === 'it' ? 'Finalize IT section manifests and Pages artifact'
      : `Publish non-IT shard tail (${locale})`;
    const manifestStepName = locale === 'it' ? 'Upload IT section content manifest' : 'Upload non-IT section content manifest';
    assertUploadStep(exactSuccessfulJob(jobs, manifestJobName, publisher), manifestArtifact, manifestStepName);
    const manifestZip = path.join(scratch, `manifest-${locale}.zip`);
    await downloadArtifactZip(manifestArtifact, manifestZip, env);
    const manifestFile = path.join(scratch, `manifest-${locale}.json`);
    await extractUniqueZipMember(manifestZip, `section-page-manifest-${locale}.json`, manifestFile);
    const manifestBytes = await readFile(manifestFile);
    requireThat(hash(manifestBytes) === projection.finalManifestSha256,
      'Downloaded native final manifest differs from its same-attempt projection');
    const finalManifest = parse(manifestBytes, 'native final locale manifest');
    requireThat(finalManifest?.kind === 'publisher-section-manifest' && finalManifest.schemaVersion === 2
      && finalManifest.validatorVersion === 'publisher-shard-content-v2'
      && finalManifest.locale === locale && finalManifest.sourceRunId === publisher.sourceRunId
      && finalManifest.sourceSha === publisher.sourceCommit && finalManifest.artifactRunId === publisher.publisherRunId
      && finalManifest.manifestArtifactName === manifestName && Array.isArray(finalManifest.shards),
    'Downloaded final native manifest does not match its exact publisher identity');

    for (const projectionEntry of projection.entries) {
      const sectionLocale = `${projectionEntry.section}-${locale}`;
      const selected = sections.get(sectionLocale);
      requireThat(selected, 'Final manifest contains a section outside the admitted exact scope');
      const rows = finalManifest.shards.filter(row => row.section === projectionEntry.section);
      requireThat(rows.length === 1, 'Native final manifest omits or duplicates a selected section');
      const shard = rows[0];
      const shardManifestBytes = Buffer.from(JSON.stringify(shard) + '\n');
      requireThat(hash(shardManifestBytes) === projectionEntry.finalSectionSha256
        && shard.artifactName === projectionEntry.batchArtifactName
        && shard.artifactBatch === projectionEntry.artifactBatch
        && shard.artifactDigest === projectionEntry.batchArtifactSha256
        && shard.artifactName === `shard-batch-${shard.artifactBatch}-dist-${locale}-${publisher.publisherRunId}`
        && Array.isArray(shard.pages) && shard.population === shard.pages.length,
      'Selected section differs from the downloaded native final manifest');
      const custody = selected.custody;
      requireThat(custody.section === projectionEntry.section && custody.locale === locale
        && custody.repository.endsWith(`/frontaliere-${custody.section}-${locale}`)
        && /^[a-f0-9]{40}$/.test(custody.commit) && /^[a-f0-9]{40}$/.test(custody.tree)
        && custody.layout === shard.sourcePathLayout,
      'Selected final manifest differs from accepted native Git custody');

      const batchArtifact = artifactByName(artifacts, shard.artifactName, publisher);
      requireThat(String(batchArtifact.id) === projectionEntry.batchArtifactId
        && batchArtifact.digest === `sha256:${projectionEntry.batchArtifactSha256}`,
      'Final section TAR batch does not match its native upload output');
      const batchJobName = locale === 'it' ? 'Finalize IT section manifests and Pages artifact'
        : `Publish non-IT shard tail (${locale})`;
      const batchStepName = `Upload shard batch ${shard.artifactBatch} dist for post-deploy validation`;
      assertUploadStep(exactSuccessfulJob(jobs, batchJobName, publisher), batchArtifact, batchStepName);

      let archivePath = archivePaths.get(batchArtifact.id);
      if (!archivePath) {
        archivePath = path.join(scratch, `batch-${batchArtifact.id}.zip`);
        await downloadArtifactZip(batchArtifact, archivePath, env);
        archivePaths.set(batchArtifact.id, archivePath);
      }
      const tarEntry = `${shard.section}-dist-${locale}.tar`;
      const sectionTar = path.join(scratch, `${shard.section}-${locale}.tar`);
      await extractUniqueZipMember(archivePath, tarEntry, sectionTar, { batchArchive: true, locale });

      let repoPath = repoPaths.get(custody.repository);
      if (!repoPath) {
        repoPath = path.join(scratch, `repo-${repoPaths.size}`);
        gitEnv = gitEnv ?? await clonePublisherRepo(custody.repository, repoPath, env);
        repoPaths.set(custody.repository, repoPath);
      }
      const tree = await ensureCommit(repoPath, custody.commit, gitEnv);
      requireThat(tree === custody.tree, 'Native section repository tree differs from its accepted post-push custody');

      const key = `${publisher.publisherRunId}:${shard.artifactName}:${locale}:${shard.section}`;
      requireThat(!manifestBytesByArtifact.has(key), 'Duplicate native final manifest key');
      manifestBytesByArtifact.set(key, shardManifestBytes);
      shardInputsByArtifact.set(key, {
        githubArchive: archivePath, sectionTar, repo: repoPath, commit: custody.commit, tree: custody.tree,
      });
      const physicalTargets = custody.targets.map(target => ({
        target: target.target, ownerId: target.ownerId, physical: target.physical, bodySha256: target.bodySha256,
      }));
      trustedShards.push({
        section: shard.section, locale, artifactRunId: publisher.publisherRunId, artifactName: shard.artifactName,
        scopeManifestSha256: hash(shardManifestBytes), artifactDigest: shard.artifactDigest, tarEntry,
        physicalTargets, commit: custody.commit, tree: custody.tree,
      });
    }
  }

  requireThat(expectedLocales.size === finalLocales.size && [...expectedLocales].every(locale => finalLocales.has(locale))
    && trustedShards.length === sections.size,
  'Native final-manifest set is incomplete for the selected source release');
  trustedShards.sort((left, right) => `${left.locale}:${left.section}`.localeCompare(`${right.locale}:${right.section}`, 'en'));
  const trustedPublisherEvidence = Buffer.from(JSON.stringify({
    version: 1, sourceRunId: publisher.sourceRunId, sourceRunAttempt: publisher.sourceRunAttempt,
    sourceCommit: publisher.sourceCommit, generation: publisher.generation, scopeSha256: scopeSha,
    publisherRunId: publisher.publisherRunId, publisherRunAttempt: publisher.publisherRunAttempt,
    publisherSha: publisher.publisherSha, shards: trustedShards,
  }) + '\n');
  const independentPublisherEvidenceSha = hash(trustedPublisherEvidence);
  return {
    inputs: {
      scopeBytes, scopeSha, sourceRunId: publisher.sourceRunId, sourceRunAttempt: publisher.sourceRunAttempt,
      trustedPublisherEvidence, independentPublisherEvidenceSha, manifestBytesByArtifact, shardInputsByArtifact,
    },
    scopeSha, independentPublisherEvidenceSha,
  };
}

async function readLiveBuildId(generation) {
  const response = await fetch(new URL('/cdn-build-id.txt', SECTION_TREE_LAYOUT_CDN_BASE), {
    redirect: 'manual', cache: 'no-store', headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(10_000),
  });
  requireThat(response.status === 200 && !response.redirected && !response.headers.has('content-range')
    && (await response.text()).trim() === generation, 'Live CDN generation no longer matches the native vacancy receipt');
  return generation;
}

export async function publishNativeVacancyProof(env = process.env) {
  const publisher = publisherIdentity(env);
  for (const name of ['GITHUB_PAT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_S3_ENDPOINT', 'R2_BUCKET']) {
    requireThat(typeof env[name] === 'string' && env[name].length > 0,
      `Required publication credential ${name} is unavailable`);
  }
  const scratch = await mkdtemp(path.join(env.RUNNER_TEMP, 'job-canon-vacancy-proof-'));
  try {
    const { inputs, scopeSha, independentPublisherEvidenceSha } = await createProofInputs(env, publisher, scratch);
    const request = createR2Request(env);
    const written = new Map();
    const receiptSha256 = await publishExactVacancyProof({
      inputs,
      authority: {
        sourceRunId: publisher.sourceRunId, sourceRunAttempt: publisher.sourceRunAttempt,
        sourceCommit: publisher.sourceCommit, generation: publisher.generation,
        scopeSha256: scopeSha, publicationSha256: independentPublisherEvidenceSha,
      },
      request: async operation => {
        if (operation.method === 'PUT') written.set(operation.key, operation.body);
        return request(operation);
      },
      observeLiveBuild: () => readLiveBuildId(publisher.generation),
      deadline: Date.now() + 30 * 60 * 1000,
    });
    const prefix = `job-canon/releases/${publisher.generation}/proof/`;
    const receiptBody = written.get(`${prefix}${receiptSha256}.json`);
    const anchorBody = written.get(`${prefix}anchor.json`);
    requireThat(typeof receiptBody === 'string' && typeof anchorBody === 'string',
      'Protected publisher did not write both the exact proof and generation anchor');
    const result = await verifyWorkerReceiptReadback({
      base: SECTION_TREE_LAYOUT_CDN_BASE, generation: publisher.generation, receiptSha256,
      receiptBody, anchorBody,
      expected: {
        sourceRunId: publisher.sourceRunId, sourceRunAttempt: publisher.sourceRunAttempt,
        sourceCommit: publisher.sourceCommit, scopeSha256: scopeSha, publicationSha256: independentPublisherEvidenceSha,
      },
    });
    await appendFile(env.GITHUB_OUTPUT, `receipt_sha256=${result.receiptSha256}\ngeneration=${result.generation}\n`);
    return result;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  publishNativeVacancyProof().catch(error => {
    const message = String(error?.message ?? '');
    console.error(/^Required publication credential [A-Z0-9_]+ is unavailable$/.test(message)
      ? message
      : 'Exact job-canon vacancy receipt publication held.');
    process.exitCode = 1;
  });
}
