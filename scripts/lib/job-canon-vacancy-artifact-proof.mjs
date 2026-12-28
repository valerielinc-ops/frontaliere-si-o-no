import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { admitFrozenScope, selectedGitPath, readActualPublishedBlob } from './job-canon-vacancy-publisher-index.mjs';
import { sectionTreeBucket } from '../../infra/cloudflare-worker/ticino-tree-bucket.js';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const hex = /^[0-9a-f]{64}$/;
const run = /^[1-9][0-9]*$/;
function requireThat(valid, reason) { if (!valid) throw new Error(reason); }

async function hashStream(input) {
  const hash=createHash('sha256');
  for await (const chunk of input) hash.update(chunk);
  return hash.digest('hex');
}

async function hashHeldFile(file) {
  const stream = createReadStream(null, { fd: file.fd, start: 0, autoClose: false });
  const timeout = setTimeout(() => stream.destroy(Error('archive hash deadline')), 12000);
  try {
    return await hashStream(stream);
  } finally {
    clearTimeout(timeout);
  }
}

function sameFile(left, right) {
  return ['dev','ino','size','mtimeNs','ctimeNs'].every(field => left[field] === right[field]);
}

async function closeArchiveHandle(file) {
  if (!file) return;
  try {
    await file.close();
  } catch (error) {
    // Archive reads and the post-read stat have completed before cleanup.
    // Tolerate only an already-closed descriptor; surface other close errors.
    if (error?.code !== 'EBADF') throw error;
  }
}

async function readArchiveOutput(executable,args,file,streamInput,consume) {
  const child=spawn(executable,args,{stdio:[streamInput?'pipe':'ignore','pipe','ignore',file.fd],
    env:{PATH:process.env.PATH,LC_ALL:'C'}});
  const input = streamInput
    ? pipeline(createReadStream(null,{fd:file.fd,start:0,autoClose:false}),child.stdin)
    : Promise.resolve();
  const close=once(child,'close');
  const timeout=setTimeout(()=>child.kill('SIGKILL'),12000);
  try {
    const [outputResult,closeResult,inputResult] = await Promise.allSettled([consume(child.stdout),close,input]);
    if (closeResult.status === 'rejected') throw closeResult.reason;
    const [code] = closeResult.value;
    requireThat(code===0,'archive member read failed');
    if (outputResult.status === 'rejected') throw outputResult.reason;
    if (inputResult.status === 'rejected' && inputResult.reason?.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      throw inputResult.reason;
    }
    return outputResult.value;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await close.catch(()=>{});
    clearTimeout(timeout);
  }
}

async function hashMember(executable,args,expected,file,streamInput=false) {
  const found=await readArchiveOutput(executable,args,file,streamInput,hashStream);
  requireThat(found===expected,'missing or divergent archived member');
}

async function assertUniqueZipMember(file,name) {
  await readArchiveOutput('unzip',['-Z1','/dev/fd/3'],file,false,async output=>{
    const lines=createInterface({input:output,crlfDelay:Infinity});
    let seen=false;
    for await (const line of lines) {
      if (line!==name) continue;
      requireThat(!seen,'duplicate selected provider ZIP member');
      seen=true;
    }
    requireThat(seen,'missing selected provider ZIP member');
  });
}

async function assertUniqueOrdinaryTarMembers(file,names) {
  if (!names.length) return;
  const selected = new Set(names);
  await readArchiveOutput('tar',['-t','-v','-f','/dev/fd/3'],file,false,async output=>{
    const lines=createInterface({input:output,crlfDelay:Infinity});
    const unseen=new Set(names);
    for await (const line of lines) {
      const member=line.slice(line.lastIndexOf(' ')+1);
      if (!selected.has(member)) continue;
      requireThat(line.startsWith('-') && unseen.delete(member),'nonordinary or duplicate selected TAR member');
    }
    requireThat(!unseen.size,'missing selected TAR member');
  });
}

function expectedPhysicalPath(target,section,layout) {
  if (layout==='canonical') return target;
  requireThat(layout===section+'-hash-v1','unsupported publisher layout');
  const slug=target.split('/').at(-2);
  return target.slice(0,-slug.length-1)+'_tree/'+sectionTreeBucket(slug)+'/'+slug+'/';
}

export async function composePublishedArtifactProof({scopeBytes,scopeSha,sourceRunId,sourceRunAttempt,
  trustedPublisherEvidence,independentPublisherEvidenceSha,manifestBytesByArtifact,shardInputsByArtifact}) {
  const scope=admitFrozenScope(scopeBytes,scopeSha);
  requireThat(typeof sourceRunId==='string' && run.test(sourceRunId)
    && typeof sourceRunAttempt==='string' && /^[1-9][0-9]*$/.test(sourceRunAttempt)
    && typeof independentPublisherEvidenceSha==='string' && hex.test(independentPublisherEvidenceSha)
    && sha256(trustedPublisherEvidence)===independentPublisherEvidenceSha,
  'untrusted publication provenance');
  const accepted=JSON.parse(trustedPublisherEvidence);
  requireThat(accepted?.version===1 && accepted.sourceRunId===sourceRunId && accepted.sourceRunAttempt===sourceRunAttempt
    && accepted.sourceCommit===scope.sourceCommit && accepted.generation===scope.generation
    && accepted.scopeSha256===scope.scopeSha && Array.isArray(accepted.shards), 'publisher provenance scope mismatch');
  const seen=new Set();
  const approvedTargets=new Map();
  for (const pinned of accepted.shards) {
    requireThat(typeof pinned.section==='string' && /^[a-z-]+$/.test(pinned.section)
      && ['it','en','de','fr'].includes(pinned.locale) && typeof pinned.artifactRunId==='string' && run.test(pinned.artifactRunId)
      && typeof pinned.artifactName==='string' && typeof pinned.scopeManifestSha256==='string' && hex.test(pinned.scopeManifestSha256)
      && typeof pinned.artifactDigest==='string' && hex.test(pinned.artifactDigest), 'malformed pinned shard');
    const identity=pinned.locale+':'+pinned.section;
    requireThat(!seen.has(identity), 'duplicate shard custody');
    seen.add(identity);
    const artifactKey=pinned.artifactRunId+':'+pinned.artifactName+':'+identity;
    const raw=manifestBytesByArtifact.get(artifactKey);
    const shard=shardInputsByArtifact.get(artifactKey);
    requireThat(raw && sha256(raw)===pinned.scopeManifestSha256, 'missing authentic final shard manifest');
    const manifest=JSON.parse(raw);
    requireThat(manifest.schemaVersion===2 && manifest.kind==='publisher-shard-content'
      && manifest.validatorVersion==='publisher-shard-content-v2'
      && manifest.locale===pinned.locale && manifest.section===pinned.section
      && manifest.sourceSha===scope.sourceCommit && manifest.sourceRunId===sourceRunId
      && manifest.artifactRunId===pinned.artifactRunId && manifest.artifactName===pinned.artifactName
      && manifest.artifactDigest===pinned.artifactDigest
      && typeof manifest.tarSha256==='string' && hex.test(manifest.tarSha256)
      && Array.isArray(manifest.pages) && manifest.population===manifest.pages.length, 'final shard artifact mismatch');
    requireThat(shard && typeof shard.githubArchive==='string' && typeof shard.sectionTar==='string'
      && typeof shard.repo==='string' && /^(?:[a-z0-9-]+)\.tar$/.test(pinned.tarEntry), 'missing actual publication inputs');
    let archive;
    let tar;
    try {
      archive = await open(shard.githubArchive, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      tar = await open(shard.sectionTar, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      const [archiveBefore, tarBefore] = await Promise.all([archive.stat({bigint:true}), tar.stat({bigint:true})]);
      requireThat(archiveBefore.isFile() && tarBefore.isFile(), 'archives must be regular files');
      requireThat(await hashHeldFile(archive)===pinned.artifactDigest, 'provider archive body mismatch');
      requireThat(await hashHeldFile(tar)===manifest.tarSha256, 'TAR body mismatch');
      await assertUniqueZipMember(archive,pinned.tarEntry);
      await hashMember('unzip',['-p','/dev/fd/3',pinned.tarEntry],manifest.tarSha256,archive);
      requireThat(Array.isArray(pinned.physicalTargets),'missing final selected physical proofs');
      const physicalByTarget=new Map();
      for (const entry of pinned.physicalTargets) {
        requireThat(typeof entry.target==='string' && scope.targets.get(entry.target)?.ownerId===entry.ownerId
          && typeof entry.bodySha256==='string' && hex.test(entry.bodySha256)
          && !physicalByTarget.has(entry.target),'malformed or duplicate physical winner');
        requireThat(entry.physical===expectedPhysicalPath(entry.target,pinned.section,manifest.sourcePathLayout),
          'physical bucket differs from stock layout');
        selectedGitPath(entry.target,entry.physical);
        physicalByTarget.set(entry.target,entry);
      }
      await assertUniqueOrdinaryTarMembers(tar,[...physicalByTarget.keys()].map(target=>target.slice(1)+'index.html'));
      let matchedPhysical=0;
      for (const page of manifest.pages) {
        const apex='https://frontaliereticino.ch';
        if (typeof page.url!=='string' || !page.url.startsWith(apex+'/')) continue;
        const target=page.url.slice(apex.length);
        const selected=scope.targets.get(target);
        if (!selected) continue;
        const final=physicalByTarget.get(target);
        requireThat(final && final.bodySha256===page.sha256 && page.path===target.slice(1)+'index.html'
          && page.locale===manifest.locale && page.section===manifest.section
          && typeof page.sha256==='string' && hex.test(page.sha256) && !approvedTargets.has(target),
        'invalid or duplicate exact terminal artifact row');
        await hashMember('tar',['-xOf','-','--',page.path],page.sha256,tar,true);
        const actual=await readActualPublishedBlob(shard.repo,pinned.commit,target,final.physical,pinned.tree);
        requireThat(actual.bodySha256===page.sha256 && actual.blob===final.blob,'committed Git bytes differ from packed bytes');
        matchedPhysical += 1;
        approvedTargets.set(target,{target,ownerId:selected.ownerId,sources:selected.sources,physical:final.physical,
          manifestPath:page.path,sourcePathLayout:manifest.sourcePathLayout,bodySha256:page.sha256,
          artifactDigest:pinned.artifactDigest});
      }
      requireThat(matchedPhysical===physicalByTarget.size,'unused exact publisher physical row');
      requireThat(sameFile(archiveBefore,await archive.stat({bigint:true}))
        && sameFile(tarBefore,await tar.stat({bigint:true})), 'archive mutated during publication proof');
    } finally {
      await Promise.all([closeArchiveHandle(archive), closeArchiveHandle(tar)]);
    }
  }
  requireThat(approvedTargets.size===scope.targets.size, 'incomplete exact-generation target proof');
  return {kind:'job-canon-vacancy-shard-byte-proof-v1',version:1,sourceCommit:scope.sourceCommit,sourceRunId,sourceRunAttempt,
    generation:scope.generation,scopeSha256:scope.scopeSha,publicationSha256:independentPublisherEvidenceSha,
    entries:[...approvedTargets.values()].sort((a,b)=>a.target < b.target ? -1 : a.target > b.target ? 1 : 0)};
}
