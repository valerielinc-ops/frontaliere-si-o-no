/**
 * Proiezione pubblica del manifest di sync del corpus, letta dal gate
 * `twin-imports` di `tests.yml`.
 *
 * Il corpus vive su GCS (non piu' su GitHub ne' su Forgejo: il relay Forgejo
 * `ci-corpus.frontaliereticino.ch` e' dismesso). Il runner del corpus legge
 * `scripts/ci/loop-sync-manifest.json` al proprio commit, lo passa a
 * `project-envelope` da un checkout del sito con `origin/main` aggiornato e
 * pubblica l'esito su R2, dietro il CDN del sito, come JSON con
 * `Cache-Control: no-store`.
 *
 * `materialize` legge quell'URL pubblico senza credenziali: il dato contiene
 * solo percorsi del sito e uno SHA. Restano i limiti di dimensione e di tempo,
 * nessun redirect, `no-store` obbligatorio nella risposta, `validateProjection`
 * e, per ogni gemello `identical`, la presenza del file nel checkout corrente.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  declaredTwinPaths,
  identicalTwinEntries,
  siteFileExists,
} from './corpus-ahead-check.mjs';
import { cancelReaderWithDeadline, readBoundedResponseBytes } from '../lib/bounded-response-body.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

const SOURCE_SHA = /^[0-9a-f]{40}$/;
const PATH_SEGMENT = /^[\p{L}\p{N}_.@+-]+$/u;
export const PROJECTION_URL = 'https://cdn.frontaliereticino.ch/edge/corpus-ci/twin-manifest-projection.json';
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
    if (bytes > MAX_SOURCE_BYTES) throw new Error('corpus envelope exceeds the size limit');
    chunks.push(chunk);
  }
  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Error('corpus envelope contains invalid JSON');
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

/**
 * Un gemello `identical` che il checkout non ha non e' un gemello: la
 * proiezione e' di un altro albero (o il corpus e' avanti del sito) e il gate
 * non puo' dire niente di vero sui suoi import.
 */
export function assertIdenticalTwinsPresent(projection, exists = siteFileExists) {
  const missing = projection.files
    .filter(({ mode, path }) => mode === 'identical' && !exists(path))
    .map(({ path }) => path);
  if (missing.length > 0) {
    throw new Error(
      `Projected identical twins absent from this checkout (${missing.length}): ${missing.slice(0, 5).join(', ')}`,
    );
  }
}

export async function fetchProjection({ request = fetch } = {}) {
  const response = await request(PROJECTION_URL, {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'Cache-Control': 'no-cache, no-store' },
  });
  try {
    if (response.status !== 200 || !response.body) {
      throw new Error(`Manifest projection returned HTTP ${response.status}`);
    }
    const directives = response.headers.get('cache-control')?.toLowerCase().split(',').map((part) => part.trim());
    if (!directives?.includes('no-store')) throw new Error('Manifest projection must send Cache-Control: no-store');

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
    assertIdenticalTwinsPresent(projection);
    writeFileSync(input, JSON.stringify(projection), { flag: 'wx' });
    console.log(`Twin gate corpus manifest from corpus ${projection.sourceSha} (cdn)`);
    return;
  }
  throw new Error('Usage: project-envelope < envelope.json | materialize <output-manifest>');
}

if (isInvokedDirectly(import.meta.url)) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`corpus-twin-manifest-projection: ${error.message}`);
    process.exitCode = 1;
  });
}
