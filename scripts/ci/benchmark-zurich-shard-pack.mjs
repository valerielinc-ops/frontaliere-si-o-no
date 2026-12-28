// Standalone experiment. All pushes are to fresh local bare receivers.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { sectionTreePhysicalPath } from '../lib/ticino-tree-fanout.mjs';
import { writeShardProofPack } from './shard-pack-proof.mjs';

const BASE = '9ec202c2eefbe1b172c1b3c7e4958cc464f0410e';
const TREE = 'd244f581ac9c6e4fe4fb7f7ccd2424c73aecb107';
const SCOPE = 'en/find-jobs-zurich';
const MANIFEST = '.deploy-manifest/v1/en.jsonl';
const LOGICAL_TOMBSTONES = '9797c69565dbe35591ec0ae6d9509fdbe1765074f6c6e5611899ff9562a9f58d';
const GiB = 1024 ** 3;
const RESERVE = 8 * GiB;
const ARM_LIMIT = 25 * 60 * 1000;
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EXACT_ORDER = {
  covered: 'bec654330d8fd06b1c2912ae732fc9a66b7e141908fdc774627b2ccf00f8ee90',
  unmanifested: '7c28031e2d0ad01c016c628b6ed370eae2294e8919dab1fbc85a6c043b6b5438',
};
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (cwd, args, options = {}) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', maxBuffer: 128 * 1024 ** 2, ...options,
}).trim();

function available(work) {
  const { bsize, bavail } = statfsSync(work);
  return bsize * bavail;
}

function readList(file) {
  const text = readFileSync(file, 'utf8');
  if (text && !text.endsWith('\0')) throw new Error('Expected a NUL-terminated plan');
  return text ? text.slice(0, -1).split('\0') : [];
}

function initFromBase(repo, seed, shallow, bare = false) {
  mkdirSync(repo);
  git(repo, ['init', '--quiet', ...(bare ? ['--bare'] : [])]);
  const gitDir = bare ? repo : path.join(repo, '.git');
  writeFileSync(path.join(gitDir, 'objects/info/alternates'), path.join(seed, 'objects') + '\n');
  writeFileSync(path.join(gitDir, 'shallow'), shallow);
  git(repo, ['update-ref', 'refs/heads/main', BASE]);
  git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
}

function prepareServices(work, input) {
  const oracle = path.join(work, 'oracle.git');
  const serviceRoot = path.join(work, 'services');
  mkdirSync(serviceRoot);
  if (input.services.length !== 4) throw new Error('Unexpected number of service changes');
  for (const { target, mode, oid } of input.services) {
    if (!/^(?:\.deploy-manifest\/v1\/en\.jsonl|\.shard-(?:deploys|filecount|source))$/u.test(target)
      || mode !== '100644' || !/^[0-9a-f]{40}$/u.test(oid)) throw new Error('Unexpected service change');
    const file = path.join(serviceRoot, target);
    mkdirSync(path.dirname(file), { recursive: true });
    const bytes = execFileSync('git', ['-C', oracle, 'cat-file', 'blob', oid], { maxBuffer: 64 * 1024 ** 2 });
    writeFileSync(file, bytes);
    if (git(oracle, ['hash-object', '--no-filters', file]) !== oid) throw new Error('Unverified service bytes');
  }
}

async function arm(work, lane, kind) {
  const stage = path.join(lane, 'stage');
  const receiver = path.join(lane, 'receiver.git');
  const dist = path.join(work, 'staged-dist');
  const source = path.join(dist, SCOPE);
  const service = path.join(work, 'services');
  const input = readJson(path.join(work, 'input-proof.json'));
  const serviceAdditions = input.services.map(({ target }) => ({ source: target, target }));
  const baseline = kind === 'baseline';
  const helper = path.join(ROOT, 'scripts/lib/shard-git-helpers.sh');
  const resume = path.join(ROOT, 'scripts/lib/section-shard-resume.sh');
  const plan = path.join(lane, 'plan');
  const result = (file) => path.join(plan, file);
  const begin = performance.now();
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/ci/shard-manifest-delta.mjs'),
    `--current=${path.join(service, MANIFEST)}`, `--previous=${path.join(work, 'previous-manifest.jsonl')}`,
    `--scope=${SCOPE}`, `--source-root=${dist}`, `--out=${plan}`, '--full-rewrite-threshold=0.9',
  ], { stdio: 'inherit' });
  if (readFileSync(result('full-rewrite.txt'), 'utf8').trim() !== '1'
    || readFileSync(result('write-all.txt'), 'utf8').trim() !== '0'
    || digest(readFileSync(result('changed-files.txt'))) !== EXACT_ORDER.covered
    || digest(readFileSync(result('unmanifested-files.txt'))) !== EXACT_ORDER.unmanifested
    || digest(readFileSync(result('removed.txt'))) !== LOGICAL_TOMBSTONES
    || !readFileSync(result('payload-files.txt')).equals(readFileSync(path.join(work, 'payload.list')))) {
    throw new Error('Timed manifest planner diverged from the verified historical proof');
  }
  git(stage, ['read-tree', BASE]);
  execFileSync('bash', ['-ec',
    'source "$1"; shard_delta_check_unchanged_payload_paths "$2" "$3" "$4" zurigo-hash-v1; shard_delta_remove_stale_payload_paths "$2" "$3" "$5" "$6" 1 "$7" zurigo-hash-v1',
    'proof', helper, stage, SCOPE, result('unchanged-files.txt'), result('payload-files.txt'),
    result('removed.txt'), result('manifest-covered-files.txt')], { stdio: 'inherit' });
  const removals = git(stage, ['diff-index', '--cached', '--diff-filter=D', '--name-only', '-z', BASE])
    .split('\0').filter(Boolean);
  const expectedRemovals = readList(path.join(work, 'removed.list')).sort();
  if (removals.length !== expectedRemovals.length || [...removals].sort().some((entry, i) => entry !== expectedRemovals[i])) {
    throw new Error('Timed tombstone planner diverged from the historical tree diff');
  }
  const partitioned = performance.now();
  let tree;
  if (baseline) {
    execFileSync('bash', ['-ec',
      'source "$1"; shard_delta_apply_source_tree "$2" "$3" "$4" "$5" "$6" "$7" 0 zurigo-hash-v1',
      'proof', helper, stage, source, SCOPE, result('changed-files.txt'), result('unmanifested-files.txt'),
      result('payload-files.txt')], { stdio: 'inherit' });
    for (const { target, oid } of input.services) {
      const written = git(stage, ['hash-object', '-w', '--no-filters', path.join(service, target)]);
      if (written !== oid) throw new Error('Unexpected written service OID');
      git(stage, ['update-index', '--add', '--cacheinfo', `100644,${oid},${target}`]);
    }
    tree = git(stage, ['write-tree', '--missing-ok']);
  } else {
    const fanned = new Set(['zurigo']);
    const additions = ['changed-files.txt', 'unmanifested-files.txt'].flatMap((name) => readList(result(name)))
      .map((source) => ({
        source, target: `${SCOPE}/${sectionTreePhysicalPath('zurigo', source, fanned)}`,
      }));
    ({ tree } = await writeShardProofPack({ repo: stage, sourceRoot: source, base: BASE, additions, removals,
      serviceRoot: service, serviceAdditions }));
    git(stage, ['read-tree', tree]);
  }
  if (tree !== TREE) throw new Error('Delta tree diverged from the historical oracle');
  const planned = performance.now();
  execFileSync('bash', ['-ec', 'source "$1"; source "$2"; cd "$3"; section_shard_publish_resumable "$3" "$4" "$5" "$6" refs/heads/shard-resume/proof "Zurich pack proof" proof 30000 base',
    'proof', helper, resume, stage, receiver, BASE, tree], { stdio: 'inherit' });
  const pushed = performance.now();
  if (git(receiver, ['rev-parse', 'main^{tree}']) !== TREE
    || git(receiver, ['rev-parse', 'main^']) !== BASE
    || git(receiver, ['for-each-ref', '--format=%(refname)', 'refs/heads/shard-resume/'])) {
    throw new Error('Receiver did not promote the exact historical delta');
  }
  writeFileSync(path.join(lane, 'metrics.json'), JSON.stringify({ kind, planMs: partitioned - begin, registrationMs: planned - partitioned, deltaMs: planned - begin, pushMs: pushed - planned }));
}

async function measure(work, lane, kind) {
  // Github-hosted VM only. Fail if we cannot begin both arms with a cold page cache.
  execFileSync('sudo', ['-n', 'sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'], { stdio: 'inherit' });
  const start = available(work);
  if (start < RESERVE + 8 * GiB) throw new Error('Insufficient disk for an isolated arm');
  let minimum = start;
  let violation;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'arm', work, lane, kind], {
    detached: true,
    stdio: 'inherit',
    env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1',
      GIT_AUTHOR_NAME: 'Shard pack proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid',
      GIT_COMMITTER_NAME: 'Shard pack proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid', TMPDIR: lane },
  });
  const abort = (reason) => {
    if (violation) return;
    violation = reason;
    if (!child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
    }
  };
  const timer = setInterval(() => {
    minimum = Math.min(minimum, available(work));
    if (minimum < RESERVE) abort('Workspace fell below the 8 GiB reserve');
  }, 250);
  const limit = setTimeout(() => abort('Arm exceeded 25 minutes'), ARM_LIMIT);
  const onTerminate = () => abort('Benchmark interrupted by SIGTERM');
  const onInterrupt = () => abort('Benchmark interrupted by SIGINT');
  process.on('SIGTERM', onTerminate);
  process.on('SIGINT', onInterrupt);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (violation || code !== 0) throw new Error(violation || `Benchmark arm exited with status ${code}`);
    minimum = Math.min(minimum, available(work));
    return { ...readJson(path.join(lane, 'metrics.json')), peakAdditionalBytes: start - minimum, minimumFreeBytes: minimum };
  } finally {
    clearInterval(timer);
    clearTimeout(limit);
    process.off('SIGTERM', onTerminate);
    process.off('SIGINT', onInterrupt);
  }
}

async function benchmark(work) {
  if (process.platform !== 'linux' || !process.env.RUNNER_TEMP || !path.isAbsolute(work)
    || path.dirname(work) !== process.env.RUNNER_TEMP) throw new Error('Expected an isolated Linux runner scratch directory');
  const input = readJson(path.join(work, 'input-proof.json'));
  if (input.artifactLayout !== 'canonical' || input.tree !== TREE
    || input.coveredOrder !== EXACT_ORDER.covered || input.unmanifestedOrder !== EXACT_ORDER.unmanifested
    || Object.entries(EXACT_ORDER).some(([name, hash]) => digest(readFileSync(path.join(work, name + '.list'))) !== hash)) {
    throw new Error('Benchmark requires the exact historical input receipt and candidate order');
  }
  const coldSeed = path.join(work, 'base.git');
  const receiverSeed = path.join(work, 'full-base.git');
  const shallow = readFileSync(path.join(receiverSeed, 'shallow'));
  if (shallow.toString().trim() !== BASE || git(receiverSeed, ['rev-parse', 'FETCH_HEAD']) !== BASE
    || git(coldSeed, ['rev-parse', 'FETCH_HEAD']) !== BASE) throw new Error('Expected both exact historical base seeds');
  git(receiverSeed, ['fsck', '--connectivity-only', '--no-dangling', BASE]);
  prepareServices(work, input);
  const previous = execFileSync('git', ['-C', coldSeed, 'show', `${BASE}:${MANIFEST}`], { maxBuffer: 64 * 1024 ** 2 });
  writeFileSync(path.join(work, 'previous-manifest.jsonl'), previous);
  const canonicalRoot = path.join(work, 'staged-dist', SCOPE);
  mkdirSync(path.dirname(canonicalRoot), { recursive: true });
  renameSync(path.join(work, 'payload'), canonicalRoot);

  const samples = [];
  const receipt = path.join(work, 'pack-benchmark.json');
  const order = ['baseline', 'candidate', 'candidate', 'baseline'];
  for (const [i, kind] of order.entries()) {
    const lane = path.join(work, `arm-${i + 1}`);
    mkdirSync(lane);
    try {
      initFromBase(path.join(lane, 'stage'), coldSeed, shallow);
      initFromBase(path.join(lane, 'receiver.git'), receiverSeed, shallow, true);
      samples.push(await measure(work, lane, kind));
      writeFileSync(receipt, JSON.stringify({ samples, sampledGatePassed: false }, null, 2) + '\n');
    } finally {
      rmSync(lane, { recursive: true, force: true });
    }
  }
  const pairs = [[samples[0], samples[1]], [samples[3], samples[2]]].map(([baseline, candidate]) => ({
    timeRatio: (candidate.deltaMs + candidate.pushMs) / (baseline.deltaMs + baseline.pushMs),
    diskDeltaBytes: candidate.peakAdditionalBytes - baseline.peakAdditionalBytes,
  }));
  const result = {
    transport: 'local-bare-receivers',
    input: 'verified-canonical-artifact-after-cdn-offload',
    historicalReferenceMs: 1396000,
    historicalCheckpointFiles: 30000,
    peakDiskSampleIntervalMs: 250,
    diskMetric: 'observed filesystem peak, not an upper bound',
    samples,
    pairs,
    sampledGatePassed: pairs.every((pair) => pair.timeRatio <= 0.75 && pair.diskDeltaBytes <= 0),
  };
  writeFileSync(receipt, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
}

if (isInvokedDirectly(import.meta.url)) {
  if (process.argv[2] === 'arm') await arm(...process.argv.slice(3));
  else await benchmark(process.argv[2]);
}
