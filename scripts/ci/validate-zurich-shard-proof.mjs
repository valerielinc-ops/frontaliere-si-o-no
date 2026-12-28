import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { historicalManifestTombstones, prepareShardPayloadProof } from './shard-pack-proof.mjs';

const BASE = '9ec202c2eefbe1b172c1b3c7e4958cc464f0410e';
const BASE_TREE = '8e75e5338ecf441259ee35bdbefaa211e5f46a2c';
const ORACLE = '90935329e7be1ae9eb8dc6bfaae67463c8dfb5f2';
const TREE = 'd244f581ac9c6e4fe4fb7f7ccd2424c73aecb107';
const SIDECAR = '.deploy-manifest/v1/en.jsonl';
const BASE_SIDECAR = 'ece147eff70d3f877e7b2638c3a148801bee0978';
const ORACLE_SIDECAR = '8496640528d687d77bb545a247f4760f7d261f6f';
const PREFIX = 'en/find-jobs-zurich';

async function main(work) {
  if (process.platform !== 'linux' || !work || !path.isAbsolute(work)) {
    throw new Error('The Zurich input proof needs a dedicated absolute Linux scratch directory');
  }
  const baseRepo = path.join(work, 'base.git');
  const oracleRepo = path.join(work, 'oracle.git');
  const sourceRoot = path.join(work, 'payload');
  const git = (repo, args, input, env = {}) => execFileSync('git', ['-C', repo, ...args], {
    input, encoding: 'utf8', maxBuffer: 128 * 1024 ** 2, env: { ...process.env, ...env },
  }).trim();

  if (git(baseRepo, ['rev-parse', `${BASE}^{tree}`]) !== BASE_TREE
    || git(oracleRepo, ['rev-parse', `${ORACLE}^{tree}`]) !== TREE
    || git(oracleRepo, ['cat-file', '-p', ORACLE]).split('\n').filter((line) => line.startsWith('parent '))
      .join('\n') !== `parent ${BASE}`) {
    throw new Error('Unexpected Zurich commit or tree coordinates');
  }
  const sidecarPaths = (repo, commit, expectedOid, expectedCount) => {
    const revision = `${commit}:${SIDECAR}`;
    if (git(repo, ['rev-parse', revision]) !== expectedOid) throw new Error('Unexpected Zurich manifest identity');
    const paths = git(repo, ['show', revision]).split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.path !== undefined)
      .map((entry) => entry.path);
    if (paths.length !== expectedCount || new Set(paths).size !== paths.length
      || paths.some((name) => typeof name !== 'string' || (name !== PREFIX && !name.startsWith(`${PREFIX}/`)))) {
      throw new Error('Unexpected Zurich manifest cardinality or scope');
    }
    return paths;
  };
  const previousManifestPaths = sidecarPaths(baseRepo, BASE, BASE_SIDECAR, 297911);
  const manifestPaths = sidecarPaths(oracleRepo, ORACLE, ORACLE_SIDECAR, 298089);
  const logicalTombstones = historicalManifestTombstones(previousManifestPaths, manifestPaths);
  if (logicalTombstones.length !== 847) throw new Error('Unexpected Zurich logical tombstone count');
  const artifactLayout = existsSync(path.join(sourceRoot, '_tree')) ? 'hash-v1' : 'canonical';
  const plan = await prepareShardPayloadProof({
    section: 'zurigo', prefix: PREFIX, sourceRoot, baseRepo, base: BASE,
    oracleRepo, oracle: ORACLE, artifactLayout, manifestPaths,
  });
  const { counts, additions, removals, serviceEntries } = plan;
  const covered = additions.filter((entry) => entry.covered).length;
  const expectedCounts = { source: 406469, previous: 406133, changed: 278073, reused: 128396, removed: 568, covered: 298089, unmanifested: 108380 };
  for (const [key, expected] of Object.entries(expectedCounts)) {
    const actual = { ...counts, covered, unmanifested: additions.length - covered }[key];
    if (actual !== expected) throw new Error(`Zurich ${key}: expected ${expected}, measured ${actual}`);
  }
  const sidecarChange = serviceEntries.find((entry) => entry.target === SIDECAR);
  if (sidecarChange?.oid !== ORACLE_SIDECAR || sidecarChange.mode !== '100644') {
    throw new Error('Expected the changed English manifest sidecar outside the payload');
  }
  const historicalMixedChanged = counts.changed + 1;
  if (historicalMixedChanged !== 278074) throw new Error('Unexpected historical mixed changed count');
  if (additions.some(({ source }) => /[\r\n]/u.test(source))) {
    throw new Error('The historical hash-object input is line-delimited');
  }
  const hashes = git(baseRepo, ['hash-object', '--no-filters', '--stdin-paths'],
    additions.map(({ source }) => path.join(sourceRoot, source)).join('\n') + '\n').split('\n');
  if (hashes.length !== additions.length || additions.some(({ oid }, i) => hashes[i] !== oid)) {
    throw new Error('Staged artifact bytes do not match the immutable Git payload');
  }

  // Metadata-only tree proof: keep the oracle object store separate. The
  // timed experiment, when enabled, must seed these same service changes in
  // both lanes and explicitly supply their bytes to the receiving stores.
  const env = { GIT_INDEX_FILE: path.join(work, 'proof.index'), GIT_NO_LAZY_FETCH: '1' };
  const indexRepo = path.join(work, 'index.git');
  git(work, ['init', '--bare', '--quiet', indexRepo]);
  writeFileSync(path.join(indexRepo, 'objects/info/alternates'), path.join(baseRepo, 'objects') + '\n');
  git(indexRepo, ['read-tree', BASE], undefined, env);
  const remove = (target) => `0 ${'0'.repeat(40)}\t${target}\0`;
  const write = (target, oid, mode) => `${mode} ${oid}\t${target}\0`;
  if (serviceEntries.some((entry) => entry.oid && entry.type !== 'blob')) throw new Error('Unexpected service object type');
  const update = removals.map(remove).join('')
    + additions.map(({ target, oid }) => write(target, oid, '100644')).join('')
    + serviceEntries.map(({ target, oid, mode }) => oid ? write(target, oid, mode) : remove(target)).join('');
  git(indexRepo, ['update-index', '-z', '--index-info'], update, env);
  const tree = git(indexRepo, ['write-tree', '--missing-ok'], undefined, env);
  if (tree !== TREE) throw new Error('The planned index does not match the historical tree');
  const listHash = (paths) => createHash('sha256').update(paths.length ? paths.join('\0') + '\0' : '').digest('hex');
  const proof = { artifactLayout, counts, historicalMixedChanged, covered, unmanifested: additions.length - covered, tree,
    logicalTombstones: { count: logicalTombstones.length, order: listHash(logicalTombstones) },
    coveredOrder: listHash(additions.filter((entry) => entry.covered).map((entry) => entry.canonical)),
    unmanifestedOrder: listHash(additions.filter((entry) => !entry.covered).map((entry) => entry.canonical)),
    services: serviceEntries,
  };
  if (artifactLayout === 'canonical') {
    const nul = (paths) => paths.length ? paths.join('\0') + '\0' : '';
    writeFileSync(path.join(work, 'covered.list'), nul(additions.filter((entry) => entry.covered).map((entry) => entry.canonical)));
    writeFileSync(path.join(work, 'unmanifested.list'), nul(additions.filter((entry) => !entry.covered).map((entry) => entry.canonical)));
    writeFileSync(path.join(work, 'payload.list'), nul(additions.map((entry) => entry.canonical).sort()));
    writeFileSync(path.join(work, 'removed.list'), nul(removals));
  }
  writeFileSync(path.join(work, 'input-proof.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof));
}

if (isInvokedDirectly(import.meta.url)) await main(process.argv[2]);
