import { createHash } from 'node:crypto';
import { admitFrozenScope, readActualPublishedBlob } from './job-canon-vacancy-publisher-index.mjs';
import { sectionTreeBucket, sectionTreeLayoutAllowed } from '../../infra/cloudflare-worker/ticino-tree-bucket.js';

const oid=/^[a-f0-9]{40}$/;
const run=/^[1-9]\d*$/;
const digest=/^[a-f0-9]{64}$/;
const locales=['it','en','de','fr'];

function requireThat(value, message) {
  if (!value) throw new Error(message);
}

function literal(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

export async function captureSectionPostPush({ scopeBytes, authority, stageRepo, observed, readAcceptedMain, hydrateSelectedBlob }) {
  requireThat(authority && literal(authority.scopeSha256,digest)
    && literal(authority.sourceRunId,run) && literal(authority.sourceRunAttempt,run)
    && literal(authority.publisherRunId,run) && literal(authority.publisherRunAttempt,run)
    && literal(authority.publisherSha,oid) && literal(authority.sourceCommit,oid)
    && literal(authority.generation,/^\d{13}$/)
    && authority.sourceRunId !== authority.publisherRunId
    && literal(authority.section,/^[a-z-]+$/) && locales.includes(authority.locale)
    && literal(authority.repository,/^[a-zA-Z0-9-]+\/frontaliere-[a-z]+-[a-z]{2}$/)
    && authority.repository.endsWith(`/frontaliere-${authority.section}-${authority.locale}`)
    && literal(authority.prefix,/^(?:(?:en|de|fr)\/)?[a-z-]+$/)
    && sectionTreeLayoutAllowed(authority.section,authority.layout),
  'unadmitted exact section source');
  const scope=admitFrozenScope(scopeBytes,authority.scopeSha256);
  requireThat(scope.sourceCommit===authority.sourceCommit && scope.generation===authority.generation,
    'scope generation differs from the protected publisher');
  requireThat(typeof readAcceptedMain==='function' && literal(observed?.commit,oid)
    && literal(observed?.tree,oid)
    && ['unchanged','regular','delta','resumable','flatten'].includes(observed?.mode),
  'missing terminal local publisher result');
  const admittedMain=async()=>readAcceptedMain({
    repository:authority.repository, ref:'refs/heads/main', expectedCommit:observed.commit,
  });
  requireThat(await admittedMain()===observed.commit,'native main differs from the locally accepted terminal commit');
  const root='/'+authority.prefix+'/';
  const targets=[];
  for (const [target,selected] of scope.targets) {
    if (!target.startsWith(root) || target.split('/').length !== root.split('/').length+1) continue;
    const slug=target.split('/').at(-2);
    const physical=authority.layout==='canonical' ? target : root+'_tree/'+sectionTreeBucket(slug)+'/'+slug+'/';
    const bytes=await readActualPublishedBlob(stageRepo,observed.commit,target,physical,observed.tree,hydrateSelectedBlob);
    targets.push({...bytes,ownerId:selected.ownerId,sources:selected.sources});
  }
  requireThat(targets.length>0,'no exact target in the publisher section');
  requireThat(await admittedMain()===observed.commit,'native main advanced during the exact capture');
  const receipt={
    kind:'job-canon-vacancy-section-post-push-v1', sourceCommit:authority.sourceCommit,
    sourceRunId:authority.sourceRunId, sourceRunAttempt:authority.sourceRunAttempt,
    publisherRunId:authority.publisherRunId, publisherRunAttempt:authority.publisherRunAttempt,
    publisherSha:authority.publisherSha, generation:authority.generation, scopeSha256:authority.scopeSha256,
    section:authority.section, locale:authority.locale, repository:authority.repository,
    layout:authority.layout, prefix:authority.prefix,
    commit:observed.commit, tree:observed.tree, mode:observed.mode,
    targets:targets.sort((left,right)=>left.target.localeCompare(right.target,'en')),
  };
  return {receipt,sha256:createHash('sha256').update(JSON.stringify(receipt)).digest('hex')};
}
