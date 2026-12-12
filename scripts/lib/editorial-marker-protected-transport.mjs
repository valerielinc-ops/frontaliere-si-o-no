import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readBoundedResponseBytes } from './bounded-response-body.mjs';

const HOST = 'https://ci-corpus.frontaliereticino.ch';
const LOCALES = ['it', 'en', 'de', 'fr'];
const ENVELOPE_MAX = 16_384;
const SHA = /^[a-f0-9]{40}$/u;
const JWT = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/u;
const TIMEOUT = 20_000;
export const MARKER_PACKET_MEDIA_TYPE = 'application/vnd.frontaliere.editorial-marker-packets+json';

function requireProof(condition, reason) {
  if (!condition) throw new Error(reason);
}

const shape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const canonicalId = (value) => typeof value === 'string' && /^[1-9][0-9]*$/u.test(value)
  && Number.isSafeInteger(Number(value)) && String(Number(value)) === value;
const sha = (value) => typeof value === 'string' && value.length === 40 && SHA.test(value);
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function transportRoute(phase, locale) {
  if (phase === 'pages' && locale === undefined) {
    return { phase, locales: LOCALES, path: '/editorial-marker-before-pages.json', environment: 'github-pages', limit: 180 * 1024 };
  }
  if (phase === 'publisher' && LOCALES.includes(locale)) {
    return {
      phase, locale, locales: [locale], path: `/editorial-marker-readback/${locale}.json`,
      environment: locale === 'it' ? undefined : 'shard-secrets-overflow', limit: 48 * 1024,
    };
  }
  throw new Error('Unsupported editorial packet request');
}

/** Existing projection routes retain their existing response unless the exact media type is requested. */
export function signedMarkerRequest(path, acceptValues) {
  if (!acceptValues?.some((value) => value.includes(MARKER_PACKET_MEDIA_TYPE))) return null;
  requireProof(acceptValues.length === 1 && acceptValues[0] === MARKER_PACKET_MEDIA_TYPE,
    'Ambiguous signed marker media type');
  return [
    ...LOCALES.map((locale) => transportRoute('publisher', locale)), transportRoute('pages'),
  ].find((route) => route.path === path) ?? false;
}

/** Call only after JWT verification against the existing issuer, issuer keys and exact audience. */
export function bindSignedMarkerClaims(claims, route, authorizeClaims) {
  requireProof(authorizeClaims(claims, HOST + route.path, route.environment)
    && canonicalId(claims.run_id) && canonicalId(claims.run_attempt) && sha(claims.workflow_sha),
  'Unauthorized editorial packet identity');
  return {
    publisherRunId: Number(claims.run_id), publisherAttempt: Number(claims.run_attempt), publisherSha: claims.workflow_sha,
  };
}

function envelope(encoded) {
  requireProof(typeof encoded === 'string' && encoded.length <= Math.ceil(ENVELOPE_MAX * 4 / 3)
    && /^[A-Za-z0-9_-]+$/u.test(encoded), 'Invalid editorial packet encoding');
  const bytes = Buffer.from(encoded, 'base64url');
  requireProof(bytes.length <= ENVELOPE_MAX && bytes.toString('base64url') === encoded,
    'Invalid editorial packet length');
  return bytes;
}

function validatedPackets(packets, route) {
  requireProof(shape(packets, route.locales), 'Editorial packet population differs from requested route');
  return Object.fromEntries(route.locales.map((locale) => {
    const pair = packets[locale];
    requireProof(shape(pair, ['receipt', 'approval']), 'Invalid editorial packet pair');
    return [locale, { receipt: envelope(pair.receipt), approval: envelope(pair.approval) }];
  }));
}

function validateProjection(projection, route) {
  const observed = (value, fields) => shape(value, fields) && sha(value.head) && sha(value.sourceSha);
  if (route.phase === 'publisher') {
    requireProof(observed(projection, ['locale', 'head', 'sourceSha']) && projection.locale === route.locale,
      'Editorial packet projection has the wrong locale');
    return;
  }
  requireProof(shape(projection, ['sourceSha', 'shards']) && sha(projection.sourceSha)
    && shape(projection.shards, LOCALES) && LOCALES.every((locale) =>
      observed(projection.shards[locale], ['head', 'sourceSha']) && projection.shards[locale].sourceSha === projection.sourceSha),
  'Editorial aggregate packet projection is incoherent');
}

/** Read only immutable spool files installed by the separately authorized local signer roles. */
export async function readSignedMarkerSpool(root, ownerUid, identity, route) {
  const physical = await lstat(root);
  requireProof(isAbsolute(root) && await realpath(root) === root && physical.isDirectory()
    && Number.isSafeInteger(ownerUid) && ownerUid >= 0 && physical.uid === ownerUid && !(physical.mode & 0o022),
  'Unsafe editorial packet spool');
  requireProof(shape(identity, ['publisherRunId', 'publisherAttempt', 'publisherSha'])
    && Number.isSafeInteger(identity.publisherRunId) && Number.isSafeInteger(identity.publisherAttempt)
    && canonicalId(String(identity.publisherRunId)) && canonicalId(String(identity.publisherAttempt))
    && sha(identity.publisherSha), 'Invalid editorial packet spool identity');
  const expected = transportRoute(route.phase, route.locale);
  requireProof(expected.path === route.path, 'Unsupported editorial packet spool path');
  const filename = [identity.publisherRunId, identity.publisherAttempt, identity.publisherSha,
    expected.phase, expected.locale ?? 'all'].join('.') + '.json';
  const f = await open(join(root, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const status = await f.stat();
    requireProof(status.isFile() && status.nlink === 1 && status.uid === ownerUid && !(status.mode & 0o222)
      && status.size > 0 && status.size <= expected.limit, 'Unsafe editorial packet spool entry');
    // FileHandle.readFile can exceed a previous stat when an unexpected file
    // is modified. Bound the read independently of the stat size.
    const bytes = Buffer.alloc(expected.limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await f.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const [after, currentRoot] = await Promise.all([f.stat(), lstat(root)]);
    requireProof(length === status.size && length <= expected.limit
      && ['dev', 'ino', 'uid', 'mode', 'size', 'nlink', 'mtimeMs', 'ctimeMs'].every((key) => status[key] === after[key])
      && physical.ino === currentRoot.ino && physical.dev === currentRoot.dev && physical.mode === currentRoot.mode
      && physical.uid === currentRoot.uid, 'Editorial packet spool entry changed');
    const text = decode(bytes.subarray(0, length));
    const value = JSON.parse(text);
    requireProof(JSON.stringify(value) === text && shape(value, ['publisherRunId', 'publisherAttempt', 'publisherSha', 'packets'])
      && Object.keys(identity).every((key) => value[key] === identity[key]), 'Editorial packet spool identity differs');
    validatedPackets(value.packets, expected);
    return value.packets;
  } finally {
    await f.close();
  }
}

export function encodeSignedMarkerResponse(route, projection, packets) {
  validateProjection(projection, route);
  validatedPackets(packets, route);
  const body = JSON.stringify({ projection, packets });
  requireProof(Buffer.byteLength(body) <= route.limit, 'Editorial packet response exceeds its bound');
  return body;
}

async function boundedJson(response, max, mediaType) {
  requireProof(response.status === 200 && !response.redirected
    && response.headers.get('content-type')?.split(';', 1)[0].trim() === mediaType, 'Protected editorial packet read failed');
  const body = await readBoundedResponseBytes(response, max);
  requireProof(body?.length, 'Empty or oversized editorial transport response');
  const text = decode(body);
  const value = JSON.parse(text);
  requireProof(mediaType !== MARKER_PACKET_MEDIA_TYPE || JSON.stringify(value) === text,
    'Noncanonical protected editorial transport response');
  return value;
}

export async function fetchSignedEditorialMarker({ phase, locale }, {
  env = process.env, fetchImpl = fetch,
} = {}) {
  const route = transportRoute(phase, locale);
  const endpoint = HOST + route.path;
  const raw = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid GitHub-hosted OIDC configuration');
  }
  const authority = /^https:\/\/([^/?#]*)/u.exec(raw)?.[1];
  requireProof(url.protocol === 'https:' && authority === url.hostname
    && /^[a-z0-9][a-z0-9-]*\.actions\.githubusercontent\.com$/u.test(url.hostname)
    && !url.hash && typeof env.ACTIONS_ID_TOKEN_REQUEST_TOKEN === 'string'
    && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN.length > 0, 'Invalid GitHub-hosted OIDC configuration');
  url.searchParams.set('audience', endpoint);
  const options = { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) };
  const token = await boundedJson(await fetchImpl(url, {
    ...options, headers: { Accept: 'application/json', Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  }), 16 * 1024, 'application/json');
  requireProof(typeof token?.value === 'string' && token.value.length <= 8192 && JWT.test(token.value),
    'Invalid GitHub OIDC response');
  const value = await boundedJson(await fetchImpl(endpoint, {
    ...options, headers: { Accept: MARKER_PACKET_MEDIA_TYPE, Authorization: `Bearer ${token.value}` },
  }), route.limit, MARKER_PACKET_MEDIA_TYPE);
  requireProof(shape(value, ['projection', 'packets']), 'Invalid editorial packet response shape');
  validateProjection(value.projection, route);
  return { projection: value.projection, packets: validatedPackets(value.packets, route) };
}
