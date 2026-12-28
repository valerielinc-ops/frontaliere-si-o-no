// Isolated experiment. The publisher does not call this module.
import { spawn, execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sectionTreePhysicalPath } from '../lib/ticino-tree-fanout.mjs';

function relativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')
    || value.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('Invalid relative path in shard pack plan');
  }
  return value;
}

function quoteGitPath(value) {
  const encoded = [...Buffer.from(value)].map((byte) => {
    if (byte === 34 || byte === 92) return `\\${String.fromCharCode(byte)}`;
    if (byte < 32 || byte > 126) return `\\${byte.toString(8).padStart(3, '0')}`;
    return String.fromCharCode(byte);
  });
  return `"${encoded.join('')}"`;
}

function listGitFiles(repo, tree) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error('Expected an exact tree coordinate');
  const data = execFileSync('git', ['-C', repo, 'ls-tree', '-rz', tree], { maxBuffer: 128 * 1024 * 1024 });
  const rows = new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0').slice(0, -1);
  return new Map(rows.map((row) => {
    const tab = row.indexOf('\t');
    const [mode, type, oid] = row.slice(0, tab).split(' ');
    return [row.slice(tab + 1), { mode, type, oid }];
  }));
}

async function* listPayload(root, prefix = '') {
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    relativePath(name);
    if (entry.isDirectory()) yield* listPayload(root, name);
    else if (entry.isFile()) yield name;
    else throw new Error(`Non-regular shard artifact entry: ${name}`);
  }
}

export function historicalManifestTombstones(previousPaths, currentPaths) {
  const current = new Set(currentPaths);
  return previousPaths.filter((pagePath) => !current.has(pagePath)).sort();
}

/**
 * Compare a staged section artifact with two immutable Git trees before any
 * benchmark. Git sidecars and service files are deliberately outside this
 * payload plan. A full-tree oracle check is still required after applying it.
 */
export async function prepareShardPayloadProof({
  sourceRoot, section, prefix, baseRepo, base, oracleRepo, oracle,
  artifactLayout, manifestPaths,
}) {
  relativePath(prefix);
  if (!['canonical', 'hash-v1'].includes(artifactLayout)) throw new Error('An explicit artifact layout is required');
  const inPayload = (name) => name.startsWith(`${prefix}/`);
  const old = listGitFiles(baseRepo, base);
  const current = listGitFiles(oracleRepo, oracle);
  const basePayload = new Map([...old].filter(([name]) => inPayload(name)));
  const oraclePayload = new Map([...current].filter(([name]) => inPayload(name)));
  if (oraclePayload.size === 0) throw new Error('Expected a nonempty oracle payload');
  const fanned = new Set([section]);
  const additions = [];
  const seen = new Set();
  const manifestBases = new Set(manifestPaths.map((pagePath) => {
    const normalized = pagePath.replace(/\/+$/u, '');
    if (normalized === prefix) return '';
    if (!inPayload(normalized)) throw new Error('Manifest path is outside the proof scope');
    return relativePath(normalized.slice(prefix.length + 1));
  }));
  const covered = (name) => manifestBases.has(name)
    || (name === 'index.html' && manifestBases.has(''))
    || (name.endsWith('/index.html') && manifestBases.has(name.slice(0, -'/index.html'.length)))
    || (name.endsWith('.html') && manifestBases.has(name.slice(0, -'.html'.length)));
  for await (const source of listPayload(sourceRoot)) {
    const canonical = source === 'index.html' || artifactLayout === 'canonical'
      ? source : /^_tree\/[0-9a-f]{2}\/(.+)$/u.exec(source)?.[1];
    if (!canonical || canonical.startsWith('_tree/')) throw new Error(`Unexpected artifact layout at ${source}`);
    const physical = sectionTreePhysicalPath(section, canonical, fanned);
    if (artifactLayout === 'hash-v1' && physical !== source) throw new Error(`Incorrect artifact fanout at ${source}`);
    const target = `${prefix}/${physical}`;
    const expected = oraclePayload.get(target);
    if (expected?.type !== 'blob' || expected.mode !== '100644' || seen.has(target)) {
      throw new Error(`Artifact path does not match the oracle: ${target}`);
    }
    seen.add(target);
    additions.push({ source, target, canonical, covered: covered(canonical), oid: expected.oid });
  }
  if (seen.size !== oraclePayload.size) throw new Error('Artifact payload coverage does not match the oracle');
  // Historical full-rewrite order: sort canonical paths, then concatenate
  // manifest-covered candidates and unmanifested candidates.
  additions.sort((a, b) => Number(b.covered) - Number(a.covered)
    || (a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0));
  const removals = [...basePayload.keys()].filter((name) => !seen.has(name));
  const changed = additions.filter(({ target }) => basePayload.get(target)?.oid !== oraclePayload.get(target).oid
    || basePayload.get(target)?.mode !== '100644').length;
  const servicePaths = [...new Set([...old.keys(), ...current.keys()])]
    .filter((name) => !inPayload(name) && (
      old.get(name)?.oid !== current.get(name)?.oid || old.get(name)?.mode !== current.get(name)?.mode
    ));
  return {
    additions,
    removals,
    servicePaths,
    serviceEntries: servicePaths.map((target) => ({ target, ...current.get(target) })),
    counts: { source: additions.length, previous: basePayload.size, changed, reused: additions.length - changed, removed: removals.length },
  };
}

/**
 * Overlay the exact experiment plan on an immutable base commit. This writes
 * one disposable ref and uses no checkout, index, remote, or production ref.
 */
export async function writeShardProofPack({
  repo, sourceRoot, base, additions, removals, serviceRoot = sourceRoot, serviceAdditions = [],
}) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw new Error('Expected an exact base commit');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  if (git('cat-file', '-t', base) !== 'commit') throw new Error('Base object must be a commit');
  const root = await realpath(sourceRoot);
  const service = await realpath(serviceRoot);
  const files = [
    ...additions.map((entry) => ({ ...entry, root })),
    ...serviceAdditions.map((entry) => ({ ...entry, root: service })),
  ];
  const targetPaths = new Set();
  for (const name of [...removals, ...files.map(({ target }) => target)]) {
    relativePath(name);
    if (targetPaths.has(name)) throw new Error(`Duplicate shard target: ${name}`);
    targetPaths.add(name);
  }
  for (const { source } of files) relativePath(source);
  const ref = 'refs/heads/shard-pack-proof';
  if (git('for-each-ref', '--format=%(refname)', ref)) throw new Error('Proof ref already exists');
  const identity = 'Shard Pack Proof <shard-pack-proof@example.invalid> 0 +0000';
  async function* commands() {
    yield `commit ${ref}\ncommitter ${identity}\ndata 0\n\nfrom ${base}\n`;
    for (const target of removals) yield `D ${quoteGitPath(target)}\n`;
    for (const { source, target, root } of files) {
      const local = path.join(root, source);
      if (await realpath(local) !== local) throw new Error(`Unexpected symlink for shard source: ${source}`);
      const handle = await open(local, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || !Number.isSafeInteger(stat.size)) throw new Error(`Expected a regular shard source: ${source}`);
        yield `M 100644 inline ${quoteGitPath(target)}\ndata ${stat.size}\n`;
        let bytes = 0;
        for await (const chunk of handle.createReadStream({ autoClose: false, end: stat.size ? stat.size - 1 : undefined })) {
          bytes += chunk.length;
          if (bytes > stat.size) throw new Error(`Shard source grew during import: ${source}`);
          yield chunk;
        }
        const after = await handle.stat();
        if (bytes !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
          throw new Error(`Shard source changed during import: ${source}`);
        }
        yield '\n';
      } finally {
        await handle.close();
      }
    }
    yield '\ndone\n';
  }

  const child = spawn('git', ['-C', repo, 'fast-import', '--quiet', '--done'], { stdio: ['pipe', 'ignore', 'inherit'] });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`git fast-import failed with status ${code}`)));
  });
  try {
    await Promise.all([pipeline(Readable.from(commands()), child.stdin), exited]);
  } catch (error) {
    child.kill();
    await exited.catch(() => {});
    throw error;
  }
  return { ref, commit: git('rev-parse', ref), tree: git('rev-parse', `${ref}^{tree}`) };
}
