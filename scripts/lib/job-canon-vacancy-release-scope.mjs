import { createHash } from 'node:crypto';

const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function requireThat(ok, reason) {
  if (!ok) throw new Error(reason);
}

export async function selectExactReleaseScope({
  sourceClaims, readBucket, rawManifest, pinnedManifestSha256, sourceCommit, generation,
  canonicalJobCanonExactVacancyPaths, parseJsonNoDuplicates, exactVacancyPath, jobCanonV2ShardKey,
  requiredProof,
}) {
  requireThat(typeof pinnedManifestSha256 === 'string' && digest.test(pinnedManifestSha256)
    && sha256(rawManifest) === pinnedManifestSha256
    && typeof sourceCommit === 'string' && commit.test(sourceCommit)
    && typeof generation === 'string' && /^\d{13}$/.test(generation)
    && typeof requiredProof === 'string', 'release identity or manifest pin mismatch');
  const parse = (bytes,label) => parseJsonNoDuplicates(new TextDecoder('utf-8',{fatal:true}).decode(bytes),label);
  const manifest = parse(rawManifest,'pinned release manifest');
  const cache = new Map();
  const scopes = new Map();
  const seen = new Set();
  for (const claim of sourceClaims) {
    if (!Object.hasOwn(claim,'proof')) continue;
    requireThat(claim.proof === requiredProof && !seen.has(claim.source), 'duplicate or unsupported exact proof mode');
    seen.add(claim.source);
    const source = exactVacancyPath(claim.source);
    const file = jobCanonV2ShardKey(source.slug)+'.json';
    requireThat(/^[a-f0-9]{3}\.json$/.test(file) && Object.hasOwn(manifest?.v2?.files ?? {},file),
      'scoped bucket is absent in the admitted release');
    const spec = manifest.v2.files[file];
    if (!cache.has(file)) {
      const bytes = await readBucket(file);
      requireThat(spec?.bytes === bytes.length && typeof spec.sha256 === 'string'
        && digest.test(spec.sha256) && sha256(bytes) === spec.sha256, 'scoped release bucket bytes mismatch');
      cache.set(file,parse(bytes,file));
    }
    const scoped = cache.get(file)?.[source.slug]?.exactVacancyRedirects;
    const canonical = canonicalJobCanonExactVacancyPaths(scoped,source.slug);
    const expected = canonicalJobCanonExactVacancyPaths({
      [claim.source]:{destination:claim.destination,ownerId:claim.ownerId,proof:requiredProof},
    },source.slug);
    const row = canonical[claim.source];
    requireThat(row && JSON.stringify(row)===JSON.stringify(expected[claim.source]), 'scoped claim differs from pinned release');
    const selected = scopes.get(row.destination) ?? {ownerId:row.ownerId,sources:[]};
    requireThat(selected.ownerId===row.ownerId, 'selected target has conflicting owners');
    selected.sources.push(claim.source);
    scopes.set(row.destination,selected);
  }
  const scopeBytes = Buffer.from(JSON.stringify({ version:1,sourceCommit,generation,
    targets:[...scopes].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([target,selected])=>({target,ownerId:selected.ownerId,sources:selected.sources.sort()})),
  }));
  return { scopeBytes, scopeSha:sha256(scopeBytes), selectedSourceCount:seen.size, selectedTargetCount:scopes.size };
}
