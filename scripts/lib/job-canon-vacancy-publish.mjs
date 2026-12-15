import { createHash } from 'node:crypto';
import { JOB_CANON_VACANCY_PROOF_METADATA_BYTES } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';
import { composePublishedArtifactProof } from './job-canon-vacancy-artifact-proof.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

async function createOrVerify(request, key, body, deadline) {
  const stored = await request({
    method: 'PUT', key, body, deadline,
    headers: { 'if-none-match': '*', 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
  if (!stored.ok && stored.status !== 412) throw new Error('vacancy proof creation held');
  const readback = await request({ method: 'GET', key, deadline });
  if (!readback.ok || await readback.text() !== body) throw new Error('vacancy proof readback differs');
}

/** Run under the serialized, authenticated late publisher, once it has admitted the native artifact and Git inputs. */
export async function publishExactVacancyProof({ inputs, authority, request, observeLiveBuild, deadline }) {
  if (!authority || authority.sourceRunId !== inputs.sourceRunId
    || authority.sourceRunAttempt !== inputs.sourceRunAttempt
    || authority.scopeSha256 !== inputs.scopeSha
    || authority.publicationSha256 !== inputs.independentPublisherEvidenceSha
    || typeof authority.generation !== 'string' || !/^\d{13}$/.test(authority.generation)
    || typeof request !== 'function' || typeof observeLiveBuild !== 'function'
    || !Number.isSafeInteger(deadline) || deadline <= Date.now()) throw new Error('vacancy publication authority missing');
  const proof = await composePublishedArtifactProof(inputs);
  if (proof.generation !== authority.generation || proof.sourceCommit !== authority.sourceCommit
    || await observeLiveBuild({ deadline }) !== proof.generation) throw new Error('vacancy publication generation superseded');
  const base = `job-canon/releases/${proof.generation}/proof`;
  const body = JSON.stringify(proof);
  const receiptSha256 = sha256(body);
  const anchor = JSON.stringify({
    kind: 'job-canon-vacancy-release-anchor-v1', generation: proof.generation, sourceCommit: proof.sourceCommit,
    sourceRunId: proof.sourceRunId, sourceRunAttempt: proof.sourceRunAttempt,
    scopeSha256: proof.scopeSha256, publicationSha256: proof.publicationSha256, receiptSha256,
  });
  if ([body,anchor].some(value => Buffer.byteLength(value) > JOB_CANON_VACANCY_PROOF_METADATA_BYTES)) {
    throw new Error('vacancy publication metadata exceeds Worker reader scope');
  }
  await createOrVerify(request, `${base}/${receiptSha256}.json`, body, deadline);
  if (await observeLiveBuild({ deadline }) !== proof.generation) throw new Error('vacancy publication generation superseded');
  await createOrVerify(request, `${base}/anchor.json`, anchor, deadline);
  if (await observeLiveBuild({ deadline }) !== proof.generation) throw new Error('vacancy publication generation superseded');
  return receiptSha256;
}
