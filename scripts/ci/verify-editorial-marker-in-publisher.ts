#!/usr/bin/env node
import { createPublicKey } from 'node:crypto';
import { resolveEditorialMarkerOriginAdmission } from './editorial-marker-origin-admission.ts';
import { verifyExcludedEditorialMarkers } from '../lib/editorial-marker-publisher-adapter.mjs';
import { validateEditorialMarkerTargets } from '../lib/editorial-marker-receipt-verifier.mjs';
import { fetchSignedEditorialMarker } from '../lib/editorial-marker-protected-transport.mjs';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

const REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const MAIN = 'refs/heads/main';
const LOCALES = ['it', 'en', 'de', 'fr'];
const NON_IT = ['en', 'de', 'fr'];
const TARGET_FIELDS = ['provider', 'ref', 'repoId', 'path', 'remote', 'deployKeySha256'];

function requireProof(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function decimal(value: string | undefined): number {
  const number = Number(value);
  requireProof(typeof value === 'string' && /^[1-9][0-9]*$/u.test(value)
    && Number.isSafeInteger(number) && String(number) === value, 'Invalid publisher numeric identity');
  return number;
}

function digest(value: string | undefined, size: number): string {
  requireProof(typeof value === 'string' && value.length === size && /^[a-f0-9]+$/u.test(value),
    'Invalid publisher commit identity');
  return value;
}

function exactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function parseTrustedConfig(value: string | undefined, keyset: string[]): Record<string, unknown> {
  requireProof(typeof value === 'string' && Buffer.byteLength(value) <= 16_384, 'Missing trusted editorial marker configuration');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Invalid trusted editorial marker configuration');
  }
  requireProof(exactObject(parsed, keyset), 'Unexpected trusted editorial marker configuration fields');
  return parsed;
}

function configureTrust(env: NodeJS.ProcessEnv) {
  const inputKeys = parseTrustedConfig(env.EDITORIAL_MARKER_PUBLIC_KEYS, ['receipt', 'approval']);
  const publicKey = (role: string) => {
    const encoded = inputKeys[role];
    requireProof(typeof encoded === 'string' && encoded.length <= 100 && /^[A-Za-z0-9_-]+$/u.test(encoded),
      'Invalid editorial issuer public key encoding');
    const key = Buffer.from(encoded, 'base64url');
    requireProof(key.toString('base64url') === encoded, 'Invalid editorial issuer public key encoding');
    const decoded = createPublicKey({ format: 'der', type: 'spki', key });
    requireProof(decoded.asymmetricKeyType === 'ed25519' && decoded.export({ format: 'der', type: 'spki' }).equals(key),
      'Expected exact Ed25519 issuer public key');
    return decoded;
  };
  const receipt = publicKey('receipt');
  const approval = publicKey('approval');
  requireProof(!receipt.equals(approval), 'Editorial issuer public keys must be distinct');

  const targets = parseTrustedConfig(env.EDITORIAL_MARKER_TARGETS, LOCALES);
  for (const locale of LOCALES) {
    const target = targets[locale];
    requireProof(exactObject(target, TARGET_FIELDS) && target.provider === 'forgejo'
      && target.ref === 'refs/heads/main' && typeof target.path === 'string'
      && target.path.split('/')[1] === `frontaliere-articolisvizzera-${locale}`, 'Invalid editorial shard target configuration');
  }
  validateEditorialMarkerTargets(targets);
  return { publicKeys: { receipt, approval }, targets };
}

/** Validate trusted configuration without network access or publisher mutation. */
export function validateEditorialMarkerConfiguration(env: NodeJS.ProcessEnv): true {
  configureTrust(env);
  return true;
}

function jobScope(env: NodeJS.ProcessEnv): { phase: 'publisher' | 'pages'; locale: string | undefined } {
  if (env.GITHUB_JOB === 'deploy') return { phase: 'pages', locale: undefined };
  if (env.GITHUB_JOB === 'finalize-it-publish') {
    requireProof(env.BUILD_LOCALE === undefined || env.BUILD_LOCALE === 'it', 'Unexpected IT finalizer locale');
    return { phase: 'publisher', locale: 'it' };
  }
  requireProof(env.GITHUB_JOB === 'publish-nonit-shards' && env.BUILD_LOCALE && NON_IT.includes(env.BUILD_LOCALE),
    'Editorial packet scope does not match the exact publisher job and matrix locale');
  return { phase: 'publisher', locale: env.BUILD_LOCALE };
}

/** Call only at the actual publisher heartbeat or inside the Pages deployment job. */
export async function verifyEditorialMarkerInPublisher(env: NodeJS.ProcessEnv, {
  resolveOrigin = resolveEditorialMarkerOriginAdmission, fetchMarker = fetchSignedEditorialMarker,
} = {}): Promise<{ sourceSha: string; locales: string[] }> {
  requireProof(env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && env.GITHUB_REPOSITORY === REPOSITORY && env.GITHUB_REPOSITORY_ID === '1155425496'
    && env.GITHUB_REPOSITORY_OWNER_ID === '260919838' && env.GITHUB_REF === MAIN
    && env.GITHUB_WORKFLOW_REF === `${REPOSITORY}/.github/workflows/deploy-publish.yml@${MAIN}`
    && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA, 'Invalid editorial publisher workflow context');
  const scope = jobScope(env);
  const trust = configureTrust(env);
  const publisher = { id: decimal(env.GITHUB_RUN_ID), attempt: decimal(env.GITHUB_RUN_ATTEMPT), sha: digest(env.GITHUB_SHA, 40) };
  const source = { id: decimal(env.SOURCE_RUN_ID), attempt: decimal(env.SOURCE_RUN_ATTEMPT), sha: digest(env.SOURCE_SHA, 40) };
  requireProof(publisher.id !== source.id && typeof env.DEPLOY_BUILD_ID === 'string'
    && env.DEPLOY_BUILD_ID.length === 13 && /^[0-9]{13}$/u.test(env.DEPLOY_BUILD_ID), 'Invalid editorial build selection');

  const { origin, sourcePlan, sourcePlanRunAttempt } = await resolveOrigin({ source, publisher });
  requireProof(sourcePlanRunAttempt === String(source.attempt) && origin.sourceAttempt === source.attempt
    && origin.sourceRunId === source.id && origin.sourceSha === source.sha && origin.publisherRunId === publisher.id
    && origin.publisherAttempt === publisher.attempt && origin.publisherSha === publisher.sha
    && origin.buildId === env.DEPLOY_BUILD_ID, 'Editorial admission differs from the protected job context');
  const { packets, projection } = await fetchMarker(scope, { env });
  const result = verifyExcludedEditorialMarkers({
    ...scope, ...trust, packets, projection, origin, sourcePlan, sourcePlanRunAttempt,
    section: 'articolisvizzera', emissionSkipped: true, now: Math.floor(Date.now() / 1000),
  });
  return { sourceSha: result.sourceSha, locales: result.locales };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    if (process.argv[2] === '--configuration-only') {
      validateEditorialMarkerConfiguration(process.env);
      process.stdout.write('Editorial marker trust configuration is valid.\n');
    } else {
      process.stdout.write(JSON.stringify(await verifyEditorialMarkerInPublisher(process.env)) + '\n');
    }
  } catch {
    process.stderr.write('Editorial marker hold: trusted context, origin admission, packet or live projection verification failed.\n');
    process.exitCode = 1;
  }
}
