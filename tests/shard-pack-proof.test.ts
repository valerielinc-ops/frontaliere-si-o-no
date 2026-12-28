// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { historicalManifestTombstones, prepareShardPayloadProof, writeShardProofPack } from '../scripts/ci/shard-pack-proof.mjs';
import { sectionTreePhysicalPath } from '../scripts/lib/ticino-tree-fanout.mjs';

const helpers = path.resolve(import.meta.dirname, '../scripts/lib/shard-git-helpers.sh');
const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

it('matches the existing two-pass delta on the same physical inputs and tombstones', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shard-pack-proof-'));
  try {
    const repo = path.join(dir, 'repo');
    const sourceRoot = path.join(dir, 'source');
    const prefix = 'en/find-jobs-zurich';
    const physical = (name: string) => sectionTreePhysicalPath('zurigo', name, new Set(['zurigo']));
    const changed = physical('café and "quoted"/index.html');
    const retained = physical('retained/index.html');
    const added = physical('added/index.html');
    const deleted = physical('deleted/index.html');
    const put = (root: string, target: string, data: string | Buffer) => {
      const dest = path.join(root, target);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    };
    mkdirSync(repo);
    git(repo, 'init', '-q');
    for (const rel of [changed, retained, deleted]) put(repo, `${prefix}/${rel}`, 'old');
    put(repo, '.deploy-manifest/v1/en.jsonl', '{}\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    put(sourceRoot, changed, Buffer.from([0, 255, 10, 0]));
    put(sourceRoot, added, '');
    put(sourceRoot, retained, 'old');
    put(dir, 'changed', `${changed}\0${retained}\0`);
    put(dir, 'unmanifested', `${added}\0`);
    put(dir, 'payload', `${changed}\0${retained}\0${added}\0`);
    git(repo, 'update-index', '--force-remove', '--', `${prefix}/${deleted}`);
    execFileSync('bash', ['-ec', 'source "$1"; shard_delta_apply_source_tree "$2" "$3" "$4" "$5" "$6" "$7" 0 canonical',
      'shard-proof', helpers, repo, sourceRoot, prefix, path.join(dir, 'changed'),
      path.join(dir, 'unmanifested'), path.join(dir, 'payload')]);
    const serviceTarget = '.deploy-manifest/v1/en.jsonl';
    const serviceBytes = '{"snapshot":"current"}\n';
    const serviceFile = path.join(dir, 'service');
    put(dir, 'service', serviceBytes);
    const serviceOid = git(repo, 'hash-object', '-w', serviceFile);
    git(repo, 'update-index', '--cacheinfo', `100644,${serviceOid},${serviceTarget}`);
    const tree = git(repo, 'write-tree');
    const inputs = {
      prefix, sourceRoot, section: 'zurigo', baseRepo: repo, base,
      oracleRepo: repo, oracle: tree, artifactLayout: 'hash-v1',
      manifestPaths: [`${prefix}/retained/`],
    };
    const { additions, removals, serviceEntries, counts } = await prepareShardPayloadProof(inputs);
    expect(additions.map(({ canonical }) => canonical)).toEqual(['retained/index.html', 'added/index.html', 'café and "quoted"/index.html']);
    expect(counts).toEqual({ source: 3, previous: 3, changed: 2, reused: 1, removed: 1 });
    expect(removals).toEqual([`${prefix}/${deleted}`]);
    expect(serviceEntries).toEqual([{ target: serviceTarget, mode: '100644', type: 'blob', oid: serviceOid }]);
    await expect(prepareShardPayloadProof({ ...inputs, artifactLayout: 'canonical' }))
      .rejects.toThrow(/Unexpected artifact layout/);
    await expect(writeShardProofPack({ repo, sourceRoot, base, removals, additions: [...additions, additions[0]] }))
      .rejects.toThrow(/Duplicate shard target/);
    put(sourceRoot, 'service', serviceBytes);
    const proof = await writeShardProofPack({
      repo, sourceRoot, base, removals, additions: [...additions, { source: 'service', target: serviceTarget }],
    });
    expect(proof.tree).toBe(tree);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(git(repo, 'write-tree')).toBe(tree);
    expect(git(repo, 'rev-parse', `${proof.commit}^`)).toBe(base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps exact historical logical tombstones in the planner sort order', () => {
  expect(historicalManifestTombstones(
    ['z/', 'retained/', 'café/', 'A/', 'a/', 'renamed'],
    ['retained/', 'renamed/'],
  )).toEqual(['A/', 'a/', 'café/', 'renamed', 'z/']);
});
