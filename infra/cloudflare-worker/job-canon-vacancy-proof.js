export const JOB_CANON_VACANCY_SHARD_PROOF = 'shard-v1';
export const JOB_CANON_VACANCY_PROOF_METADATA_BYTES = 262144;

const digest = /^[a-f0-9]{64}$/;
const hex = (bytes) => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2,'0')).join('');

export async function verifyGenerationReceipt(raw, selected, independent) {
  if (!raw || !digest.test(independent.receiptSha256) || !digest.test(independent.scopeSha256)
    || !digest.test(independent.publicationSha256) || !/^[0-9a-f]{40}$/.test(independent.sourceCommit)
    || typeof independent.sourceRunId !== 'string' || !/^[1-9][0-9]*$/.test(independent.sourceRunId)
    || typeof independent.sourceRunAttempt !== 'string' || !/^[1-9][0-9]*$/.test(independent.sourceRunAttempt)) return null;
  if (hex(await crypto.subtle.digest('SHA-256',raw)) !== independent.receiptSha256) return null;
  let candidate;
  try {
    candidate = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  } catch {
    return null;
  }
  if (candidate?.kind !== 'job-canon-vacancy-shard-byte-proof-v1'
    || candidate.version !== 1 || candidate.generation !== selected.generation
    || candidate.sourceRunId !== independent.sourceRunId || candidate.sourceRunAttempt !== independent.sourceRunAttempt
    || candidate.scopeSha256 !== independent.scopeSha256
    || candidate.sourceCommit !== independent.sourceCommit
    || candidate.publicationSha256 !== independent.publicationSha256
    || !Array.isArray(candidate.entries)) return null;
  const entries = candidate.entries.filter(item => item?.target === selected.target);
  const entry = entries[0];
  if (entries.length !== 1 || entry.ownerId !== selected.ownerId
    || entry.physical !== selected.physical || typeof selected.source !== 'string'
    || !Array.isArray(entry.sources) || entry.sources.filter(source => source === selected.source).length !== 1
    || !digest.test(entry.bodySha256)) return null;
  return entry.bodySha256;
}

export async function verifyOriginBodyStream(response, expectedSha256, consumeOwnedPage, options = {}) {
  if (response.status !== 200 || response.redirected || !response.body || !digest.test(expectedSha256)
      || response.headers.has('Content-Range')
      || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) return false;
  if (typeof crypto.DigestStream !== 'function') return false;
  const stream = new crypto.DigestStream('SHA-256');
  const writer = stream.getWriter();
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal.reason);
  options.signal?.addEventListener('abort',abort,{once:true});
  if (options.signal?.aborted) abort();
  const timeout = setTimeout(()=>controller.abort(Error('vacancy body verification timeout')),2000);
  let settleAbort;
  const aborted = new Promise(resolve => { settleAbort = resolve; });
  const abortDigest = () => {
    settleAbort(null);
    writer.abort(controller.signal.reason).catch(()=>{});
  };
  controller.signal.addEventListener('abort',abortDigest,{once:true});
  if (controller.signal.aborted) abortDigest();
  let finished = false;
  const coupled = response.body.pipeThrough(new TransformStream({
    async transform(chunk,output) {
      await writer.write(chunk);
      output.enqueue(chunk);
    },
    async flush() {
      await writer.close();
      finished = true;
    },
  }),{signal:controller.signal});
  const consumed = Promise.resolve()
    .then(()=>consumeOwnedPage(new Response(coupled,response),controller.signal))
    .finally(()=>{if (!finished) controller.abort(Error('ownership probe did not drain'));});
  try {
    const result = await Promise.race([Promise.allSettled([stream.digest,consumed]),aborted]);
    if (!result) return false;
    const [computed,owned] = result;
    return finished && computed.status==='fulfilled' && hex(computed.value)===expectedSha256
      && owned.status==='fulfilled' && owned.value===true;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort',abort);
  }
}

async function readBoundedProof(url, signal, fetchProof) {
  const response = await fetchProof(url.href, {
    redirect: 'manual', signal,
    headers: { 'Cache-Control': 'no-cache' },
    cf: { cacheEverything: false, cacheTtl: 0 },
  });
  if (response.status === 404) return null;
  if (response.status !== 200 || response.redirected || !response.body
    || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')
    || response.headers.has('Content-Range')) throw new Error('unavailable vacancy receipt');
  const reader = response.body.getReader();
  const abort = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort',abort,{once:true});
  const chunks = [];
  let length = 0;
  try {
    if (signal.aborted) throw signal.reason;
    while (true) {
      const {done,value} = await reader.read();
      if (signal.aborted) throw signal.reason;
      if (done) break;
      length += value.byteLength;
      if (length > JOB_CANON_VACANCY_PROOF_METADATA_BYTES) throw new Error('vacancy receipt metadata outside scope');
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk,offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener('abort',abort);
    reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export async function readJobCanonVacancyProof({ origin, generation, source, target, ownerId, signal }, fetchProof = fetch) {
  if (!/^\d{13}$/.test(generation)) return null;
  const base = new URL(`/job-canon/releases/${generation}/proof/`, origin);
  const rawAnchor = await readBoundedProof(new URL('anchor.json',base),signal,fetchProof);
  if (!rawAnchor) return null;
  const anchor = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(rawAnchor));
  if (anchor?.kind !== 'job-canon-vacancy-release-anchor-v1' || anchor.generation !== generation
    || typeof anchor.receiptSha256 !== 'string' || !digest.test(anchor.receiptSha256)) throw new Error('invalid vacancy receipt anchor');
  const rawReceipt = await readBoundedProof(new URL(anchor.receiptSha256+'.json',base),signal,fetchProof);
  if (!rawReceipt) throw new Error('missing vacancy receipt body');
  return async (physical) => verifyGenerationReceipt(rawReceipt,{generation,source,target,ownerId,physical},anchor);
}
