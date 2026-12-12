import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';

const digest = /^[0-9a-f]{64}$/;
const oid = /^[0-9a-f]{40}$/;
const textMatches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const generation = /^[0-9]{4,16}$/;
const owner = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const route = /^(?:\/(?:en|de|fr))?\/[a-z-]+\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/;

function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function record(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function requireThat(value, reason) { if (!value) throw new Error(reason); }
function fixedKeys(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function admitFrozenScope(scopeBytes, independentScopeSha) {
  const scopeSha = sha(scopeBytes);
  requireThat(textMatches(digest, independentScopeSha) && scopeSha === independentScopeSha, 'untrusted source scope');
  const scope = JSON.parse(scopeBytes);
  requireThat(fixedKeys(scope, ['version','sourceCommit','generation','targets'])
    && scope.version === 1 && textMatches(oid, scope.sourceCommit) && textMatches(generation, scope.generation)
    && Array.isArray(scope.targets) && scope.targets.length, 'invalid source scope');
  const targets = new Map();
  const sources = new Set();
  for (const entry of scope.targets) {
    requireThat(fixedKeys(entry, ['target','ownerId','sources'])
      && textMatches(route, entry.target) && textMatches(owner, entry.ownerId)
      && Array.isArray(entry.sources) && entry.sources.length > 0 && !targets.has(entry.target),
    'invalid or duplicate source target');
    const targetRoot = entry.target.replace(/[^/]+\/$/, '');
    for (const source of entry.sources) {
      requireThat(textMatches(route, source) && source !== entry.target && !sources.has(source)
        && source.replace(/[^/]+\/$/, '') === targetRoot, 'invalid or duplicate exact source alias');
      sources.add(source);
    }
    targets.set(entry.target, { ownerId: entry.ownerId, sources: [...entry.sources].sort() });
  }
  return { scopeSha, sourceCommit: scope.sourceCommit, generation:scope.generation, targets };
}

export function selectedGitPath(target, physical) {
  requireThat(typeof physical === 'string', 'missing asserted physical target');
  const sourceLeaf = target.split('/').at(-2);
  const root = target.slice(0, -sourceLeaf.length - 1);
  const suffix = physical.startsWith(root) ? physical.slice(root.length) : '';
  const parts = suffix.split('/');
  requireThat(physical === target || (
    parts.length === 4 && parts[0] === '_tree' && /^[a-z0-9]{1,12}$/.test(parts[1])
    && parts[2] === sourceLeaf && parts[3] === ''
  ), 'physical target outside approved namespace');
  return physical.slice(1) + 'index.html';
}

export async function readActualPublishedBlob(workDir, commit, target, physical, expectedTree, hydrateSelectedBlob) {
  requireThat(textMatches(oid, commit) && textMatches(oid, expectedTree) && textMatches(route, target), 'invalid final Git authority');
  const file = selectedGitPath(target, physical);
  const env = { PATH:process.env.PATH, LC_ALL:'C', GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0',
    GIT_NO_REPLACE_OBJECTS:'1', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null' };
  const git = (...args) => execFileSync('git', ['-C',workDir,...args], {env,encoding:'utf8',timeout:5000}).trimEnd();
  requireThat(git('rev-parse', commit+'^{tree}') === expectedTree, 'publication tree mismatch');
  const row = git('ls-tree', commit, '--', file);
  const match = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(row);
  requireThat(match && match[2] === file, 'missing ordinary terminal Git blob');
  const blob = match[1];
  let size;
  try {
    size = git('cat-file','-s',blob);
  } catch (error) {
    if (!hydrateSelectedBlob) throw error;
    await hydrateSelectedBlob({commit,physicalPath:file,blob});
    size = git('cat-file','-s',blob);
  }
  requireThat(/^[1-9][0-9]*$/.test(size), 'missing actual blob bytes');
  const sha256 = createHash('sha256');
  const gitHash = createHash('sha1').update(`blob ${size}\0`);
  const processBlob = spawn('git',['-C',workDir,'cat-file','blob',blob],{env,stdio:['ignore','pipe','ignore']});
  const terminal = once(processBlob,'close');
  const timeout = setTimeout(()=>processBlob.kill(),5000);
  let count = 0;
  try {
    for await (const bytes of processBlob.stdout) {
      count += bytes.length;
      sha256.update(bytes);
      gitHash.update(bytes);
    }
    const [code] = await terminal;
    requireThat(code===0 && String(count)===size && gitHash.digest('hex')===blob, 'publication Git bytes mismatch');
    return { target,physical,blob,bodySha256:sha256.digest('hex') };
  } finally {
    clearTimeout(timeout);
  }
}
