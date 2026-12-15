#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { prepareEditorialPublisherCdn } from '../lib/editorial-cdn-promotion-adapter.mjs';
import { CDN_SYSTEMD_LEASE_MS, runPublisherInSystemdScope } from '../lib/editorial-cdn-scope-supervisor.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

const execute = promisify(execFile);
const repository = 'valerielinc-ops/frontaliere-si-o-no';
const remote = 'git@github.com:valerielinc-ops/frontaliere-cdn.git';
const githubHostKey = 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
const sha = /^[a-f0-9]{40}$/u;

function requireProof(value, reason) {
  if (!value) throw new Error(reason);
}

function decimal(value) {
  requireProof(/^[1-9][0-9]*$/u.test(value) && Number.isSafeInteger(Number(value)) && String(Number(value)) === value,
    'Invalid exact CDN publisher ID');
  return Number(value);
}

export function exactEditorialCdnInvocation(mode, env) {
  requireProof(env.EDITORIAL_MARKER_TRANSPORT === 'protected-oidc-v1'
    && env.GITHUB_REPOSITORY === repository && env.GITHUB_REPOSITORY_ID === '1155425496'
    && env.GITHUB_REPOSITORY_OWNER_ID === '260919838' && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA
    && env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/deploy-publish.yml@refs/heads/main`
    && env.EXPECTED_SOURCE_SHA?.length === 40 && sha.test(env.EXPECTED_SOURCE_SHA)
    && env.GITHUB_SHA?.length === 40 && sha.test(env.GITHUB_SHA) && env.DEPLOY_BUILD_ID?.length === 13 && /^\d{13}$/u.test(env.DEPLOY_BUILD_ID)
    && (mode === 'early' ? env.GITHUB_JOB === 'publish-it-cdn' : mode === 'it-finalizer' && env.GITHUB_JOB === 'finalize-it-publish'),
  'Invalid protected CDN workflow invocation');
  const attempt = {
    sourceRunId: decimal(env.EXPECTED_SOURCE_RUN_ID), sourceAttempt: decimal(env.EXPECTED_SOURCE_RUN_ATTEMPT),
    sourceSha: env.EXPECTED_SOURCE_SHA, publisherRunId: decimal(env.GITHUB_RUN_ID), publisherAttempt: decimal(env.GITHUB_RUN_ATTEMPT),
    publisherSha: env.GITHUB_SHA, buildId: env.DEPLOY_BUILD_ID,
  };
  requireProof(attempt.sourceRunId !== attempt.publisherRunId, 'Protected CDN source and publisher run IDs must differ');
  return attempt;
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function observePagesGit(deployKey, signal) {
  requireProof(typeof deployKey === 'string' && deployKey.length > 0 && deployKey.length <= 32 * 1024,
    'Authenticated Pages Git deployment key is unavailable');
  const dir = await mkdtemp(join(tmpdir(), 'fenced-cdn-git-'));
  try {
    const key = join(dir, 'key');
    const hosts = join(dir, 'hosts');
    await writeFile(key, deployKey.trimEnd() + '\n', { mode: 0o600, flag: 'wx' });
    await writeFile(hosts, githubHostKey + '\n', { mode: 0o600, flag: 'wx' });
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_SSH_COMMAND: `ssh -F /dev/null -i ${shellQuote(key)} -o UserKnownHostsFile=${shellQuote(hosts)} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes` };
    const git = async (...args) => (await execute('/usr/bin/git', args, { env, signal, timeout: 20_000, maxBuffer: 4096 })).stdout;
    await git('clone', '--quiet', '--bare', '--depth', '1', '--filter=blob:none', '--single-branch', '--branch', 'main', remote, dir + '/repo');
    const args = ['-C', dir + '/repo'];
    const tip = (await git(...args, 'rev-parse', 'refs/heads/main')).trim();
    requireProof(tip.length === 40 && sha.test(tip), 'Invalid authenticated Pages Git main tip');
    const row = (await git(...args, 'ls-tree', '--full-tree', tip, '--', 'cdn-build-id.txt')).trim();
    if (row === '') return { tip, marker: null };
    requireProof(/^100644 blob [a-f0-9]{40}\tcdn-build-id\.txt$/u.test(row), 'Unexpected Pages marker/carrier shape');
    const marker = await git(...args, 'show', `${tip}:cdn-build-id.txt`);
    requireProof(marker.length === 13 && /^\d{13}$/u.test(marker), 'Invalid Pages Git generation');
    return { tip, marker };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function observeR2(env, signal) {
  const { R2_ACCESS_KEY_ID: accessKey, R2_SECRET_ACCESS_KEY: secretKey,
    R2_S3_ENDPOINT: endpoint, R2_BUCKET: bucket } = env;
  requireProof(accessKey && secretKey && typeof endpoint === 'string'
    && /^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/u.test(endpoint)
    && typeof bucket === 'string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket),
  'Authenticated direct R2 marker authority is unavailable');
  const dir = await mkdtemp(join(tmpdir(), 'fenced-cdn-r2-'));
  try {
    const awsEnv = { AWS_ACCESS_KEY_ID: accessKey, AWS_SECRET_ACCESS_KEY: secretKey, AWS_EC2_METADATA_DISABLED: 'true',
      AWS_CONFIG_FILE: '/dev/null', AWS_SHARED_CREDENTIALS_FILE: '/dev/null', AWS_MAX_ATTEMPTS: '1' };
    const read = async (object, length) => {
      const file = join(dir, object);
      await execute('/usr/local/bin/aws', ['--endpoint-url', endpoint, '--region', 'auto', '--no-cli-pager',
        's3api', 'get-object', '--bucket', bucket, '--key', object, '--range', 'bytes=0-63', file],
      { env: awsEnv, signal, timeout: 15_000, maxBuffer: 4096 });
      const value = await readFile(file, 'utf8');
      requireProof(value.length === length && /^[0-9]+$/u.test(value), 'Invalid exact R2 marker bytes');
      return value;
    };
    // Sequential to keep a private observation directory until every read
    // has ended. Unique start/completion tokens rule out mixed snapshots.
    const start = await read('cdn-publish-start-id.txt', 33);
    const complete = await read('cdn-publish-complete-id.txt', 33);
    const buildId = await read('cdn-build-id.txt', 13);
    return { start, complete, buildId };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * @param {'early' | 'it-finalizer'} mode
 * @param {NodeJS.ProcessEnv} env
 * @param {{
 *   prepare?: typeof prepareEditorialPublisherCdn,
 *   runBounded?: typeof runPublisherInSystemdScope,
 *   observe?: typeof observePagesGit,
 *   readR2?: typeof observeR2,
 *   signal?: AbortSignal,
 * }} [dependencies]
 */
export async function runFencedEditorialCdnPrep(mode, env, {
  prepare = prepareEditorialPublisherCdn, runBounded = runPublisherInSystemdScope, observe = observePagesGit, readR2 = observeR2, signal,
} = {}) {
  const attempt = exactEditorialCdnInvocation(mode, env);
  return prepare({
    mode, env, sourceSha: attempt.sourceSha, runBounded, signal, leaseMs: CDN_SYSTEMD_LEASE_MS,
    ...(env.CDN_TARGET !== 'r2' && { pagesAuthority: { attempt, observe: ({ signal }) => observe(env.CDN_DEPLOY_KEY, signal) } }),
    ...(['r2', 'both'].includes(env.CDN_TARGET) && { r2Authority: { attempt, observe: ({ signal }) => readR2(env, signal) } }),
  });
}

if (isInvokedDirectly(import.meta.url)) {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('Protected CDN runner cancelled'));
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    const [mode] = process.argv.slice(2);
    const result = await runFencedEditorialCdnPrep(mode, process.env, { signal: controller.signal });
    process.exitCode = result.signal ? 1 : result.code;
  } catch {
    console.error('Protected CDN preparation held at authenticated Git or generation-fence admission');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
