import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSemanticRolloutFromEnv } from '../scripts/lib/local-mt-semantic-rollout.mjs';
import { runMopup } from '../scripts/local-mt-mopup.mjs';

it.each([
  { name: 'complete scan with zero requests', slice: '{"jobs":[]}', dryRun: false, pruned: true },
  { name: 'dry run', slice: '{"jobs":[]}', dryRun: true, pruned: false },
  { name: 'unreadable slice', slice: '{', dryRun: false, pruned: false },
])('persists only proven cache pruning after a $name', async ({ slice, dryRun, pruned }) => {
  const root = mkdtempSync(join(tmpdir(), 'mopup-prune-checkpoint-'));
  try {
    const cachePath = join(root, 'negative-cache.bin');
    const cache = {
      version: 'local-mt-v2:glossary-v2',
      entries: { unrelated: { reason: 'skip:semantic-reject' } },
      attempts: { stale: { count: 1, reason: 'empty' } },
    };
    writeFileSync(cachePath, JSON.stringify(cache));
    writeFileSync(join(root, 'acme.json'), slice);
    await runMopup({
      dryRun,
      maxJobs: 1,
      rollout: createSemanticRolloutFromEnv({}, { overwritesEnabled: false }),
      sliceDir: root,
      cachePath,
    });
    expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toEqual(
      pruned ? { ...cache, attempts: {} } : cache,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
