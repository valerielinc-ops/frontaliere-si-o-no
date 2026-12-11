/**
 * The trusted relay wrapper reads the manifest and exact main SHA in Forgejo,
 * then pipes the private JSON envelope {sourceSha, manifest} to `project-envelope`
 * from a site checkout with an up-to-date public origin/main. The wrapper keeps
 * its Forgejo repository and ref fixed and verifies main stayed stable.
 * Only successful projection stdout is served as JSON with Cache-Control: no-store.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  declaredTwinPaths,
  identicalTwinEntries,
} from './corpus-ahead-check.mjs';
import { cancelReaderWithDeadline, readBoundedResponseBytes } from '../lib/bounded-response-body.mjs';
import { requestGithubOidcToken } from '../lib/source-relay-fetch.mjs';

const SOURCE_SHA = /^[0-9a-f]{40}$/;
const PATH_SEGMENT = /^[\p{L}\p{N}_.@+-]+$/u;
const RELAY_ORIGIN = 'https://ci-corpus.frontaliereticino.ch';
const RELAY_URL = `${RELAY_ORIGIN}/twin-manifest-projection.json`;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function safeSitePath(path) {
  return typeof path === 'string' && path.split('/').every(
    (part) => PATH_SEGMENT.test(part) && part !== '.' && part !== '..' && part.toLowerCase() !== '.git',
  );
}

export function validateProjection(projection) {
  if (!projection || Object.keys(projection).length !== 2 ||
      typeof projection.sourceSha !== 'string' || !SOURCE_SHA.test(projection.sourceSha) ||
      !Array.isArray(projection.files) || !projection.files.some((file) => file?.mode === 'identical')) {
    throw new Error('Expected a full corpus commit SHA and a nonempty list of identical twins');
  }
  for (const file of projection.files) {
    if (!file || Object.keys(file).length !== 2 || !safeSitePath(file.path) ||
        (file.mode !== 'identical' && file.mode !== 'declared')) {
      throw new Error('Invalid projected site path or mode');
    }
  }
}

export function projectManifest(manifest, sourceSha, publicSitePaths) {
  const identical = identicalTwinEntries(manifest);
  const identicalPaths = new Set(identical.map(({ path }) => path));
  const files = [...identical];
  for (const path of declaredTwinPaths(manifest)) {
    if (!identicalPaths.has(path)) files.push({ path, mode: 'declared' });
  }

  const projection = { sourceSha, files };
  validateProjection(projection);
  if (files.some(({ path }) => !publicSitePaths.has(path))) {
    throw new Error('A projected site path is absent from public origin/main');
  }
  return projection;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
}

async function projectEnvelope() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.byteLength;
    if (bytes > MAX_SOURCE_BYTES) throw new Error('Forgejo envelope exceeds the size limit');
    chunks.push(chunk);
  }
  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Error('Forgejo envelope contains invalid JSON');
  }
  const sitePaths = new Set(git(['ls-tree', '-r', '-z', '--name-only', 'refs/remotes/origin/main']).split('\0'));
  const result = JSON.stringify(projectManifest(envelope?.manifest, envelope?.sourceSha, sitePaths));
  if (Buffer.byteLength(result) + 1 > MAX_RESPONSE_BYTES) throw new Error('Projection exceeds the size limit');
  console.log(result);
}

async function readJson(response) {
  const bytes = await readBoundedResponseBytes(response, MAX_RESPONSE_BYTES);
  if (!bytes) throw new Error('Response exceeds the size limit');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Response contains invalid JSON');
  }
}

export async function fetchProjection({ request = fetch, env = process.env } = {}) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const withoutCache = {
    redirect: 'error',
    cache: 'no-store',
    signal,
  };
  const token = await requestGithubOidcToken({
    env,
    audience: RELAY_ORIGIN,
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchImpl: async (url, init) => {
      const response = await request(url, { ...init, ...withoutCache });
      if (!response.ok) await cancelReaderWithDeadline(response.body);
      return { ok: response.ok, status: response.status, json: () => readJson(response) };
    },
  });
  if (!token || !/^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('GitHub Actions OIDC token is missing or invalid');
  }
  const response = await request(RELAY_URL, {
    ...withoutCache,
    headers: {
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-cache, no-store',
    },
  });
  try {
    if (response.status !== 200 || !response.body) {
      throw new Error(`Manifest relay returned HTTP ${response.status}`);
    }
    const directives = response.headers.get('cache-control')?.toLowerCase().split(',').map((part) => part.trim());
    if (!directives?.includes('no-store')) throw new Error('Manifest relay must send Cache-Control: no-store');

    const projection = await readJson(response);
    validateProjection(projection);
    return projection;
  } finally {
    if (!response.bodyUsed) await cancelReaderWithDeadline(response.body);
  }
}

async function run(args) {
  const [action, input] = args;
  if (action === 'project-envelope' && args.length === 1) {
    await projectEnvelope();
    return;
  }
  if (action === 'materialize' && args.length === 2) {
    const projection = await fetchProjection();
    writeFileSync(input, JSON.stringify(projection), { flag: 'wx' });
    console.log(`Twin gate corpus manifest from Forgejo main ${projection.sourceSha}`);
    return;
  }
  throw new Error('Usage: project-envelope < envelope.json | materialize <output-manifest>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`corpus-twin-manifest-projection: ${error.message}`);
    process.exitCode = 1;
  });
}
