import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { constants,createReadStream } from 'node:fs';
import { lstat,mkdtemp,open,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const sha=/^[a-f0-9]{64}$/;
const htmlPath=/^(?:(?:en|de|fr)\/)?[a-z-]+\/[a-z0-9]+(?:-[a-z0-9]+)*\/index\.html$/;
const identityFields=['sourceRunId','sourceRunAttempt','sourceCommit','publisherRunId','publisherRunAttempt','publisherSha','generation','scopeSha256','locale','section'];

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function hashStream(stream) {
  const hash=createHash('sha256');
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest('hex');
}

async function boundedHash(stream,deadline) {
  const remaining=deadline-Date.now();
  if (remaining<=0) throw new Error('pack witness deadline');
  const timer=setTimeout(()=>stream.destroy(Error('pack witness deadline')),remaining);
  try {
    return await hashStream(stream);
  } finally {
    clearTimeout(timer);
  }
}

async function assertUniqueOrdinaryMembers(archive,files,deadline) {
  const remaining=deadline-Date.now();
  if (remaining<=0) throw new Error('pack witness deadline');
  const tar=spawn('tar',['-t','-v','-f','-','--',...files],
    {env:{PATH:process.env.PATH,LC_ALL:'C'},stdio:['pipe','pipe','ignore']});
  const closed=once(tar,'close');
  const kill=()=>{if (tar.exitCode===null && tar.signalCode===null) tar.kill('SIGKILL');};
  const timer=setTimeout(kill,remaining);
  const lines=createInterface({input:tar.stdout,crlfDelay:Infinity});
  const unseen=new Set(files);
  const inspect=async()=>{
    for await(const line of lines) {
      const name=line.slice(line.lastIndexOf(' ')+1);
      requireThat(line.startsWith('-') && unseen.delete(name),'nonordinary or duplicate selected TAR member');
    }
    requireThat(unseen.size===0,'selected TAR member absent');
  };
  try {
    const [[status]]=await Promise.all([
      closed,inspect(),pipeline(createReadStream(null,{fd:archive.fd,start:0,autoClose:false}),tar.stdin),
    ]);
    requireThat(status===0 && Date.now()<deadline,'exact TAR member listing failed');
  } finally {
    kill();
    lines.close();
    await closed.catch(()=>{});
    clearTimeout(timer);
  }
}

async function extractExactMembers(archive,destination,files,deadline) {
  const remaining=deadline-Date.now();
  if (remaining<=0) throw new Error('pack witness deadline');
  const tar=spawn('tar',['-x','-f','-','-C',destination,'--',...files],
    {env:{PATH:process.env.PATH,LC_ALL:'C'},stdio:['pipe','ignore','ignore']});
  const closed=once(tar,'close');
  const killer=()=>{if (tar.exitCode===null && tar.signalCode===null) tar.kill('SIGKILL');};
  const timer=setTimeout(killer,remaining);
  try {
    const [[status]]=await Promise.all([
      closed,pipeline(createReadStream(null,{fd:archive.fd,start:0,autoClose:false}),tar.stdin),
    ]);
    requireThat(status===0 && Date.now()<deadline,'exact TAR member extraction failed');
  } finally {
    killer();
    await closed.catch(()=>{});
    clearTimeout(timer);
  }
}

export async function verifyNativePackWitness({ localTar, manifestRaw, custody, admitted, deadline }) {
  requireThat(Number.isSafeInteger(deadline) && deadline>Date.now()
    && identityFields.every(field => typeof admitted[field]==='string' && admitted[field]===custody?.receipt?.[field])
    && custody.receipt.kind==='job-canon-vacancy-section-post-push-v1'
    && sha.test(admitted.custodySha256) && digest(JSON.stringify(custody.receipt))===admitted.custodySha256
    && sha.test(admitted.manifestSha256) && digest(manifestRaw)===admitted.manifestSha256,
  'native section custody or manifest authority differs');
  const manifest=JSON.parse(manifestRaw);
  requireThat(manifest.schemaVersion===2 && manifest.kind==='publisher-shard-content'
    && manifest.validatorVersion==='publisher-shard-content-v2' && manifest.sourceSha===admitted.sourceCommit
    && manifest.sourceRunId===admitted.sourceRunId && manifest.artifactRunId===admitted.publisherRunId
    && manifest.locale===admitted.locale && manifest.section===admitted.section
    && manifest.sourcePathLayout===custody.receipt.layout && sha.test(manifest.tarSha256)
    && manifest.population===manifest.pages?.length && custody.receipt.targets?.length>0,
  'native scope differs from section manifest');
  const selected=new Map();
  for (const target of custody.receipt.targets) {
    const member=target.target.slice(1)+'index.html';
    requireThat(htmlPath.test(member) && !selected.has(member)
      && Array.isArray(target.sources) && target.sources.length>0,'duplicate or malformed packed target');
    selected.set(member,{...target,matched:false});
  }
  for (const row of manifest.pages) {
    const chosen=selected.get(row.path);
    if (!chosen) continue;
    requireThat(!chosen.matched && row.url==='https://frontaliereticino.ch'+chosen.target
      && row.locale===manifest.locale && row.section===manifest.section
      && sha.test(chosen.bodySha256) && row.sha256===chosen.bodySha256,'packed canonical target differs from custody');
    chosen.matched=true;
  }
  requireThat([...selected.values()].every(row=>row.matched),'selected target missing from native packed manifest');
  const archive=await open(localTar,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  let scratch;
  try {
    const before=await archive.stat({bigint:true});
    requireThat(before.isFile(),'native packed section must be an ordinary TAR');
    const rawSha=await boundedHash(createReadStream(null,{fd:archive.fd,start:0,autoClose:false}),deadline);
    requireThat(rawSha===manifest.tarSha256,'actual native TAR bytes differ from manifest');
    await assertUniqueOrdinaryMembers(archive,[...selected.keys()],deadline);
    scratch=await mkdtemp(path.join(tmpdir(),'vacancy-scope-native-tar-'));
    const root=await realpath(scratch);
    await extractExactMembers(archive,root,[...selected.keys()],deadline);
    const evidence=[];
    for (const [member,target] of selected) {
      const file=path.join(root,member);
      requireThat((await lstat(file)).isFile() && await realpath(file)===file,'unexpected nonordinary TAR page');
      const actual=await boundedHash(createReadStream(file,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}),deadline);
      requireThat(actual===target.bodySha256,'selected TAR bytes differ from accepted Git');
      evidence.push({member,bodySha256:actual,target:target.target,ownerId:target.ownerId,sources:target.sources});
    }
    const after=await archive.stat({bigint:true});
    requireThat(['size','mtimeNs','ctimeNs'].every(field=>before[field]===after[field]),'native TAR changed during witness');
    return {kind:'job-canon-vacancy-native-pack-witness-v1',
      parentManifestSha256:admitted.manifestSha256,parentTarSha256:rawSha,
      custodySha256:admitted.custodySha256,
      ...Object.fromEntries(identityFields.map(key=>[key,admitted[key]])),evidence};
  } finally {
    await archive.close();
    if (scratch) await rm(scratch,{recursive:true,force:true});
  }
}
