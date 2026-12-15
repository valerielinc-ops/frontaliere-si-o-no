import { execFile,spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const run=promisify(execFile);
const gitArgs=['api','--hostname','github.com','--method','GET'];
const repoPattern=/^[a-zA-Z0-9-]+\/frontaliere-[a-z]+-(?:it|de|en|fr)$/;
const oid=/^[a-f0-9]{40}$/;

function remaining(deadline) {
  const budget=Math.min(deadline-Date.now(),5000);
  if (budget<=0) throw new Error('native provider read deadline exceeded');
  return budget;
}

export function createProviderGitReadback({ env, execute=run, startChild=spawn }) {
  if (!env.GH_TOKEN) throw new Error('native provider read credential missing');
  const cliEnv={PATH:env.PATH,GH_TOKEN:env.GH_TOKEN,GH_PROMPT_DISABLED:'1'};
  const gitEnv={PATH:env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'};
  const metadata=async (args,deadline)=>{
    const {stdout}=await execute('gh',[...gitArgs,...args],{
      env:cliEnv,timeout:remaining(deadline),maxBuffer:4096,killSignal:'SIGKILL',encoding:'utf8',
    });
    return JSON.parse(stdout);
  };
  const observeRepository=({repo,deadline})=>{
    if (typeof repo!=='string' || !repoPattern.test(repo)) throw new Error('invalid native provider repository');
    return metadata(['repos/'+repo,'--jq','{id,full_name,default_branch}'],deadline);
  };
  const assertRepository=async ({repo,repositoryId,deadline})=>{
    const actual=await observeRepository({repo,deadline});
    if (!Number.isSafeInteger(repositoryId) || repositoryId<=0 || actual?.id!==repositoryId
      || actual.full_name!==repo || actual.default_branch!=='main') throw new Error('native provider repository changed');
  };
  const observeProviderMain=async ({repo,repositoryId,deadline})=>{
    const query={repo,repositoryId,deadline};
    await assertRepository(query);
    const observed=await metadata(['repos/'+repo+'/git/ref/heads/main','--jq','{ref,object:{type:.object.type,sha:.object.sha}}'],deadline);
    await assertRepository(query);
    return observed;
  };
  const hydrateProviderBlob=async ({repo,repositoryId,blob,stageRepo,deadline})=>{
    const query={repo,repositoryId,deadline};
    if (typeof blob!=='string' || !oid.test(blob)) throw new Error('invalid native selected blob');
    await assertRepository(query);
    const budget=remaining(deadline);
    const source=startChild('gh',[...gitArgs,'-H','Accept: application/vnd.github.raw+json','repos/'+repo+'/git/blobs/'+blob],
      {env:cliEnv,stdio:['ignore','pipe','ignore']});
    const destination=startChild('git',['-C',stageRepo,'hash-object','-w','--stdin'],
      {env:gitEnv,stdio:['pipe','pipe','ignore']});
    const nativeExit=once(source,'close');
    const localExit=once(destination,'close');
    const kill=()=>{
      for (const child of [source,destination]) {
        if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');
      }
    };
    const timer=setTimeout(kill,budget);
    try {
      const collectIdentity=async()=>{
        let output='';
        for await(const part of destination.stdout) output+=part.toString('ascii');
        return output.trimEnd();
      };
      const [resolved,[providerCode],[gitCode]]=await Promise.all([
        collectIdentity(),nativeExit,localExit,pipeline(source.stdout,destination.stdin),
      ]);
      if (Date.now()>=deadline || providerCode!==0 || gitCode!==0 || resolved!==blob) {
        throw new Error('native provider blob did not match the selected identity');
      }
      await assertRepository(query);
    } finally {
      kill();
      await Promise.allSettled([nativeExit,localExit]);
      clearTimeout(timer);
    }
  };
  return {observeRepository,observeProviderMain,hydrateProviderBlob};
}
