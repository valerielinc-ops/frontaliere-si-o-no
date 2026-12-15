import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link,mkdir,open,realpath,unlink } from 'node:fs/promises';
import path from 'node:path';
import { captureSectionPostPush } from './job-canon-vacancy-capture.mjs';
import { nativeSectionReader } from './job-canon-vacancy-native-readback.mjs';

const digest=/^[a-f0-9]{64}$/;
const oid=/^[a-f0-9]{40}$/;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function requireThat(condition, problem) {
  if (!condition) throw new Error(problem);
}

async function readPinnedFile(file, expectedHash, ceiling) {
  requireThat(typeof expectedHash==='string' && digest.test(expectedHash),'missing independent admission digest');
  const handle=await open(file,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try {
    const before=await handle.stat({bigint:true});
    requireThat(before.isFile() && (before.mode & 0o022n)===0n && before.size<=BigInt(ceiling),
      'admission file outside expected metadata scope');
    const result=Buffer.alloc(Number(before.size)+1);
    const {bytesRead}=await handle.read(result,0,result.length,0);
    const after=await handle.stat({bigint:true});
    requireThat(bytesRead===Number(before.size)
      && ['size','ctimeNs','mtimeNs'].every(field=>before[field]===after[field]), 'admission file changed during read');
    const data=result.subarray(0,bytesRead);
    requireThat(hash(data)===expectedHash,'independent admission digest differs');
    return data;
  } finally {
    await handle.close();
  }
}

export async function captureQualifiedPostPush({
  env, invocation, stock, observeRepository, observeProviderMain, hydrateProviderBlob, observeLocalTree, publishShardReader=nativeSectionReader,
}) {
  const {section,locale,stageRepo,remote,mode,commit,layout}=invocation;
  const admission=JSON.parse(await readPinnedFile(
    env.JOB_CANON_VACANCY_POST_PUSH_ADMISSION,env.JOB_CANON_VACANCY_POST_PUSH_ADMISSION_SHA256,524288));
  requireThat(env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY_ID==='1155425496'
    && env.GITHUB_WORKFLOW_REF==='valerielinc-ops/frontaliere-si-o-no/.github/workflows/deploy-publish.yml@refs/heads/main'
    && env.GITHUB_EVENT_NAME==='workflow_dispatch'
    && admission.kind==='job-canon-vacancy-post-push-admission-v1'
    && admission.publisherRunId===env.GITHUB_RUN_ID && admission.publisherRunAttempt===env.GITHUB_RUN_ATTEMPT
    && admission.publisherSha===env.GITHUB_WORKFLOW_SHA && admission.generation===env.DEPLOY_BUILD_ID
    && admission.sourceRunId===env.EXPECTED_SOURCE_RUN_ID && admission.sourceRunAttempt===env.EXPECTED_SOURCE_RUN_ATTEMPT
    && admission.sourceCommit===env.EXPECTED_SOURCE_SHA && admission.sourceCommit===env.GITHUB_SHA
    && Array.isArray(admission.sections),
  'stale or mismatched native publisher invocation');
  const related=admission.sections.filter(row=>row.section===section && row.locale===locale);
  if (related.length===0) return null;
  requireThat(related.length===1, 'duplicate section custody request');
  const selected=related[0];
  const slug=stock.slugs?.[section]?.[locale];
  const owner=stock.siteOwners?.[section] ?? stock.owners?.[section] ?? 'valerielinc-ops';
  const repo=`${owner}/frontaliere-${section}-${locale}`;
  const prefix=locale==='it' ? slug : locale+'/'+slug;
  requireThat(typeof slug==='string' && slug.length>0 && selected.prefix===prefix && selected.repository===repo
    && typeof layout==='string' && typeof commit==='string' && oid.test(commit),
    'stock section identity or terminal commit differs');
  const runRoot=await realpath(env.RUNNER_TEMP);
  const stage=await realpath(stageRepo);
  requireThat(stage.startsWith(runRoot+path.sep),'stage repository escaped native runner scope');
  const root=path.dirname(env.JOB_CANON_VACANCY_POST_PUSH_ADMISSION);
  const scopeBytes=await readPinnedFile(path.join(root,'scope.json'),admission.scopeSha256,262144);
  const deadline=Date.now()+15000;
  const [tree,nativeRepository]=await Promise.all([
    observeLocalTree({repository:stage,commit,deadline}),
    observeRepository({repo,deadline}),
  ]);
  const {readAcceptedMain,hydrateSelectedBlob}=publishShardReader({
    expected:{repository:repo,repositoryId:selected.repositoryId},nativeRepository,stageRepo:stage,remote,deadline,
    observeProviderMain,hydrateProviderBlob,
  });
  const result=await captureSectionPostPush({
    scopeBytes,authority:{
      sourceRunId:admission.sourceRunId,sourceRunAttempt:admission.sourceRunAttempt,sourceCommit:admission.sourceCommit,
      publisherRunId:admission.publisherRunId,publisherRunAttempt:admission.publisherRunAttempt,publisherSha:admission.publisherSha,
      generation:admission.generation,scopeSha256:admission.scopeSha256,
      section,locale,repository:repo,prefix,layout,
    },
    stageRepo:stage,observed:{commit,tree,mode},readAcceptedMain,hydrateSelectedBlob,
  });
  const outputDir=path.join(runRoot,'job-canon-vacancy-shard-custody');
  await mkdir(outputDir,{mode:0o700,recursive:true});
  requireThat(await realpath(outputDir)===outputDir,'custody output escaped native runner scope');
  const output=path.join(outputDir,`${section}-${locale}.json`);
  const rendered=JSON.stringify(result)+'\n';
  const temporary=path.join(outputDir,`.${section+'-'+locale}-${randomUUID()}.tmp`);
  const handle=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try {
    await handle.writeFile(rendered);
    await handle.sync();
    try {
      await link(temporary,output);
    } catch (error) {
      if (error?.code!=='EEXIST') throw error;
      requireThat((await readPinnedFile(output,hash(rendered),524288)).equals(Buffer.from(rendered)),
        'conflicting custody output already exists');
    }
  } finally {
    await handle.close();
    await unlink(temporary);
  }
  return result;
}
