import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repositoryName = /^[a-zA-Z0-9-]+\/frontaliere-[a-z]+-(?:it|en|de|fr)$/;
const sha = /^[a-f0-9]{40}$/;

function requireThat(condition, reason) {
  if (!condition) throw new Error(reason);
}

function canonicalProviderRemote(value, repository) {
  return value === 'git@github.com:'+repository+'.git'
    || value === 'https://github.com/'+repository+'.git';
}

export function nativeSectionReader({ expected, nativeRepository, stageRepo, remote, deadline, observeProviderMain, hydrateProviderBlob, git = run }) {
  requireThat(typeof expected?.repository === 'string' && repositoryName.test(expected.repository)
    && Number.isSafeInteger(expected?.repositoryId) && expected.repositoryId > 0
    && nativeRepository?.id === expected.repositoryId && nativeRepository.full_name === expected.repository
    && nativeRepository.default_branch === 'main' && canonicalProviderRemote(remote,expected.repository)
    && typeof observeProviderMain==='function' && typeof hydrateProviderBlob==='function'
    && Number.isSafeInteger(deadline) && deadline > Date.now(), 'unadmitted section repository identity');
  const inGit = async (args) => {
    const timeout = Math.min(5000,deadline-Date.now());
    requireThat(timeout > 0,'section repository read deadline');
    try {
      const {stdout}=await git('git',['-C',stageRepo,...args],{
        env:{PATH:process.env.PATH,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',
          GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},
        timeout,maxBuffer:4096,encoding:'utf8',killSignal:'SIGKILL',
      });
      requireThat(Date.now()<deadline,'section repository read deadline');
      return stdout.trimEnd();
    } catch {
      throw new Error('bounded native section Git read held');
    }
  };

  const readAcceptedMain = async ({repository,ref,expectedCommit}) => {
    requireThat(repository===expected.repository && ref==='refs/heads/main'
      && typeof expectedCommit==='string' && sha.test(expectedCommit), 'unadmitted native main read');
    const response=await observeProviderMain({repo:repository,repositoryId:expected.repositoryId,deadline});
    requireThat(response?.ref==='refs/heads/main' && response.object?.type==='commit'
      && typeof response.object.sha==='string' && sha.test(response.object.sha), 'native remote main is ambiguous');
    return response.object.sha;
  };

  const hydrateSelectedBlob = async ({commit, physicalPath, blob}) => {
    requireThat(typeof commit==='string' && sha.test(commit)
      && typeof blob==='string' && sha.test(blob)
      && typeof physicalPath==='string' && /^(?:(?:en|de|fr)\/)?[a-z-]+\/(?:_tree\/[a-f0-9]{2}\/)?[a-z0-9-]+\/index\.html$/.test(physicalPath),
    'unadmitted selected blob');
    const row=await inGit(['ls-tree',commit,'--',physicalPath]);
    requireThat(row===`100644 blob ${blob}\t${physicalPath}`,'blob missing from the exact accepted path');
    await hydrateProviderBlob({repo:expected.repository,repositoryId:expected.repositoryId,blob,stageRepo,deadline});
  };

  return {readAcceptedMain,hydrateSelectedBlob};
}
