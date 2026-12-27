#!/usr/bin/env node
// @manual-tool — this read-only check needs an owner-selected uploaded run ID and gcloud credentials; no stable snapshot exists for CI.
/**
 * Verify one uploaded residential snapshot with the same integrity reader used
 * by the crawler, plus the host/role handoff required from the owner Mac.
 *
 *   node scripts/ci/verify-residential-snapshot-gcs.mjs \
 *     --run-id 20261218T073015Z \
 *     --source scripts/lib/residential-snapshot.mjs [--member alten]
 *
 * Reads GCS through `gcloud storage cat`; it never writes to the bucket.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RUN_ID_RE = /^\d{8}T\d{6}Z$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

function parseArgs(argv) {
  const options = { member: 'alten', runId: '', source: '', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--member') options.member = argv[++index] || '';
    else if (argument === '--run-id') options.runId = argv[++index] || '';
    else if (argument === '--source') options.source = argv[++index] || '';
    else throw new Error(`unknown argument: ${argument}`);
  }
  if (options.help) return options;
  if (!RUN_ID_RE.test(options.runId)) throw new Error('--run-id must be YYYYMMDDTHHMMSSZ');
  if (!MEMBER_RE.test(options.member)) throw new Error(`invalid residential member: ${options.member}`);
  if (!options.source) throw new Error('--source is required');
  return options;
}

function readGcsObject(bucket, objectName) {
  const uri = `gs://${bucket}/${objectName}`;
  try {
    return execFileSync('gcloud', ['storage', 'cat', uri], {
      encoding: null,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
      maxBuffer: MAX_OBJECT_BYTES,
    });
  } catch (error) {
    const detail = Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8').trim() : '';
    throw new Error(`cannot read ${uri} with gcloud storage cat${detail ? `: ${detail}` : ''}`);
  }
}

function parseJson(buffer, objectName) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw new Error(`${objectName} is not valid JSON: ${error.message}`);
  }
}

function gcloudStorageFetch(bucket, expectedObjectPrefix) {
  return async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'metadata.google.internal' && url.pathname.endsWith('/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'local-gcloud-readonly' }) };
    }

    const match = url.pathname.match(/^\/storage\/v1\/b\/([^/]+)\/o\/(.+)$/);
    if (url.hostname !== 'storage.googleapis.com' || !match || url.searchParams.get('alt') !== 'media') {
      throw new Error(`unexpected residential snapshot request: ${url.origin}${url.pathname}`);
    }
    const requestedBucket = decodeURIComponent(match[1]);
    const objectName = decodeURIComponent(match[2]);
    if (requestedBucket !== bucket || !objectName.startsWith(expectedObjectPrefix)) {
      throw new Error('residential snapshot reader requested an unexpected GCS object');
    }
    const buffer = readGcsObject(bucket, objectName);
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => arrayBuffer,
    };
  };
}

function requireOrigin(value, roles, label) {
  if (!value || typeof value.host !== 'string' || !HOST_RE.test(value.host) || value.host.toLowerCase() === 'unknown') {
    throw new Error(`${label}.host is missing or invalid`);
  }
  if (!roles.includes(value.role)) {
    throw new Error(`${label}.role must be one of ${roles.join(', ')}`);
  }
}

async function loadSource(sourceArg) {
  const sourcePath = path.resolve(REPO_ROOT, sourceArg);
  const relativeSourcePath = path.relative(REPO_ROOT, sourcePath);
  if (!relativeSourcePath || relativeSourcePath === '..' || relativeSourcePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativeSourcePath)) {
    throw new Error('--source must point to a file inside this repository');
  }
  const source = await import(pathToFileURL(sourcePath).href);
  const required = [
    'RESIDENTIAL_BUCKET', 'RESIDENTIAL_PREFIX', 'RESIDENTIAL_FETCHER', 'RESIDENTIAL_ROLES',
    'residentialObjectName', 'residentialRunPath', 'readResidentialSnapshot',
  ];
  for (const key of required) {
    if (!(key in source)) throw new Error(`--source does not export ${key}`);
  }
  return source;
}

async function verify(options) {
  const source = await loadSource(options.source);
  const {
    RESIDENTIAL_BUCKET,
    RESIDENTIAL_PREFIX: prefix,
    RESIDENTIAL_FETCHER: fetcher,
    RESIDENTIAL_ROLES: roles,
    residentialObjectName,
    residentialRunPath,
    readResidentialSnapshot,
  } = source;
  const bucket = process.env.JOBS_RESIDENTIAL_BUCKET || RESIDENTIAL_BUCKET;
  const run = `runs/${options.runId}/`;
  const snapshot = await readResidentialSnapshot({
    member: options.member,
    bucket,
    prefix,
    dir: '',
    maxAgeMs: Number.MAX_SAFE_INTEGER,
    fetchImpl: gcloudStorageFetch(bucket, residentialObjectName(options.member, '', prefix)),
  });
  if (snapshot.run !== run || residentialRunPath(snapshot.fetchedAt) !== run) {
    throw new Error(`latest GCS snapshot does not match requested run ${run}`);
  }
  if (snapshot.manifest.fetcher !== fetcher) throw new Error(`manifest fetcher must be ${fetcher}`);

  const pointerName = residentialObjectName(options.member, 'latest.json', prefix);
  const pointer = parseJson(readGcsObject(bucket, pointerName), pointerName);
  requireOrigin(pointer, roles, pointerName);
  requireOrigin(snapshot.manifest, roles, `${run}manifest.json`);
  if (pointer.host !== snapshot.manifest.host || pointer.role !== snapshot.manifest.role) {
    throw new Error('latest.json and manifest.json disagree on host or role');
  }

  const detailCount = snapshot.pages.filter((page) => page.kind === 'detail').length;
  console.log(`Verified gs://${bucket}/${prefix}/${options.member}/${run}`);
  console.log(`member=${options.member} host=${pointer.host} role=${pointer.role} fetchedAt=${snapshot.fetchedAt}`);
  console.log(`pages=${snapshot.pages.length} listing=1 details=${detailCount}; runtime SHA-256, byte-count and challenge checks passed`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('usage: verify-residential-snapshot-gcs.mjs --run-id YYYYMMDDTHHMMSSZ --source scripts/lib/residential-snapshot.mjs [--member alten]');
    return;
  }
  await verify(options);
}

main().catch((error) => {
  console.error(`Residential GCS snapshot verification failed: ${error?.message || error}`);
  process.exitCode = 1;
});
