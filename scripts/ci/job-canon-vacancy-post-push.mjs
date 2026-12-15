import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { captureQualifiedPostPush } from '../lib/job-canon-vacancy-post-push.mjs';
import { createProviderGitReadback } from '../lib/job-canon-vacancy-provider-readback.mjs';

const execute=promisify(execFile);

async function readStock(relative) {
  return JSON.parse(await readFile(new URL(relative,import.meta.url),'utf8'));
}

async function runBounded(executable,args,deadline) {
  const timeout=Math.min(5000,deadline-Date.now());
  if (timeout<=0) throw new Error('expired native readback');
  const {stdout}=await execute(executable,args,{timeout,maxBuffer:4096,killSignal:'SIGKILL',encoding:'utf8'});
  return stdout.trim();
}

try {
  const [stageRepo,section,locale,layout,remote,mode,commit,...extra]=process.argv.slice(2);
  if (extra.length || !commit) throw new Error('missing native terminal argument');
  const stock={
    slugs:await readStock('../lib/section-shard-slugs.json'),
    owners:await readStock('../lib/section-shard-owners.json'),
    siteOwners:await readStock('../lib/section-shard-site-owners.json'),
  };
  await captureQualifiedPostPush({
    env:process.env,invocation:{stageRepo,section,locale,layout,remote,mode,commit},stock,
    ...createProviderGitReadback({env:process.env}),
    observeLocalTree:({repository,commit:tip,deadline})=>runBounded('git',
      ['-C',repository,'rev-parse','--verify',tip+'^{tree}'],deadline),
  });
} catch {
  console.error('Exact vacancy post-push custody held.');
  process.exitCode=1;
}
