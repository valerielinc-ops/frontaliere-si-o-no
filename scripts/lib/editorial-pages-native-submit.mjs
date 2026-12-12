import { addAbortListener } from 'node:events';
import { readBoundedResponseBytes } from './bounded-response-body.mjs';
import { bindEditorialPagesSubmission, claimEditorialPagesSubmission } from './editorial-generation-fence.mjs';
import { githubApiHeaders } from './githubApiHeaders.mjs';
import { parseJsonNoDuplicates } from './json-no-duplicates.mjs';

const ENDPOINT = 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/pages/deployments';
const AUTHENTIC_ARTIFACT_FIELDS = [
  'repositoryId', 'publisherRunId', 'publisherRunAttempt', 'publisherSha', 'artifactId', 'artifactDigest',
];
const POST_DEADLINE_MS = 10_000;
const HELD = Object.freeze({ status: 'held-unbound' });

function exactArtifact(identity, artifact) {
  return artifact?.name === 'github-pages' && artifact.expired === false
    && AUTHENTIC_ARTIFACT_FIELDS.every(field => Object.hasOwn(artifact, field) && artifact[field] === identity[field]);
}

function canonicalNativeId(value) {
  return typeof value === 'string' && value === value.trim()
    && (/^[a-f0-9]{40}$/u.test(value) || /^[1-9][0-9]{0,19}$/u.test(value));
}

async function readNativeDeploymentId(send, request, signal) {
  if (signal.aborted) return null;
  let listener;
  const stop = new Promise(resolve => {
    listener = addAbortListener(signal, () => resolve(null));
  });
  async function attempt() {
    try {
      signal.throwIfAborted();
      const response = await send(ENDPOINT, request);
      if (signal.aborted || response.status !== 200 || response.redirected || response.url !== ENDPOINT
        || !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) {
        void response.body?.cancel().catch(() => {});
        return null;
      }
      const body = response.body?.pipeThrough(new TransformStream(), { signal });
      const bytes = await readBoundedResponseBytes({ body, headers: response.headers }, 4096);
      signal.throwIfAborted();
      if (!bytes?.length) return null;
      const data = parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'Pages create result');
      if (!canonicalNativeId(data?.id) || data.preview_url) return null;
      const statusUrl = `${ENDPOINT}/${data.id}`;
      return data.status_url === statusUrl || data.status_url === statusUrl + '/status' ? data.id : null;
    } catch {
      return null;
    }
  }
  try {
    return await Promise.race([stop, attempt()]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

/**
 * The future caller must authenticate the actor, its GitHub Actions OIDC token, and the
 * selected unexpired artifact's exact run-attempt identity before calling. The trusted
 * transport must send once and honor the supplied redirect policy and signal. No default
 * transport is provided. A response ID may equal the shared publisher SHA, so neither this
 * binding nor a later status GET settles the intent or proves the live artifact.
 * @template Db
 * @param {Record<string, string>} binding
 * @param {Record<string, string>} actor
 * @param {Record<string, string | boolean>} artifact
 * @param {{db: Db, githubToken: string, oidcToken: string, signal?: AbortSignal, send: typeof fetch}} options
 */
export async function submitEditorialPagesOnce(binding, actor, artifact, { db, githubToken, oidcToken, signal, send }) {
  const identity = Object.freeze({ ...binding });
  const artifactId = Number(identity.artifactId);
  if (!exactArtifact(identity, artifact) || typeof send !== 'function' || signal?.aborted
    || !Number.isSafeInteger(artifactId) || artifactId < 1 || String(artifactId) !== identity.artifactId
    || typeof githubToken !== 'string' || !/^\S+$/u.test(githubToken) || githubToken !== githubToken.trim()
    || typeof oidcToken !== 'string' || oidcToken.length > 8192
    || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(oidcToken) || oidcToken !== oidcToken.trim()) {
    throw new Error('Missing exact Pages submission inputs');
  }
  const claim = await claimEditorialPagesSubmission(identity, actor, { db, signal });
  if (claim.status !== 'claimed-for-submission') return claim;

  const deadline = AbortSignal.timeout(POST_DEADLINE_MS);
  const operationSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const deploymentId = await readNativeDeploymentId(send, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: operationSignal,
    headers: githubApiHeaders(githubToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      artifact_id: artifactId,
      pages_build_version: identity.publisherSha,
      oidc_token: oidcToken,
    }),
  }, operationSignal);
  if (deploymentId === null || operationSignal.aborted) return HELD;
  const result = await bindEditorialPagesSubmission(identity, claim.claimId, deploymentId, { db, signal: operationSignal });
  return { ...result, claimId: claim.claimId };
}
