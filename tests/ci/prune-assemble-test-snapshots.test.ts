import { describe, expect, it, vi } from 'vitest';
import {
  pruneAssembleTestSnapshots,
  pruneVitestCaches,
  selectCachesToPrune,
  selectVitestCachesToPrune,
  SNAPSHOT_CACHE_PREFIX,
} from '../../scripts/ci/prune-assemble-test-snapshots.mjs';

const NOW = Date.parse('2026-11-27T12:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const entry = (id: number, key: string, created: number, accessed: number) => ({
  id, key, created_at: hoursAgo(created), last_accessed_at: hoursAgo(accessed),
});
const P = SNAPSHOT_CACHE_PREFIX;
const ids = (caches: Array<{ id: number }>) => caches.map((cache) => cache.id);

describe('selectCachesToPrune', () => {
  it('deletes only snapshot caches with created_at and last_accessed_at older than 3 hours', () => {
    const doomed = selectCachesToPrune({
      now: NOW,
      currentKey: `${P}current`,
      caches: [
        entry(1, `${P}current`, 10, 10),
        entry(2, `${P}old`, 4, 4),
        entry(3, `${P}old-but-read`, 10, 1),
        entry(4, `${P}young`, 1, 1),
        entry(5, `${P}edge`, 3, 3),
        entry(6, 'assemble-jobs-Linux-abc_stats', 10, 10),
        entry(7, 'assemble-jobs-test-snapshot-macOS-x', 10, 10),
      ],
    });
    expect(ids(doomed)).toEqual([2]);
  });

  it('keeps entries with a missing or malformed timestamp and ignores malformed entries', () => {
    const doomed = selectCachesToPrune({
      now: NOW,
      caches: [
        undefined,
        { id: 1, key: `${P}a`, created_at: hoursAgo(10) },
        { id: 2, key: `${P}b`, created_at: 'nope', last_accessed_at: hoursAgo(10) },
        { id: 3, key: 7, created_at: hoursAgo(10), last_accessed_at: hoursAgo(10) },
        entry(4, `${P}c`, 10, 10),
      ],
    });
    expect(ids(doomed)).toEqual([4]);
  });

  it('keeps a key a fresh manifest still names even when it is not among the newest two', () => {
    const doomed = selectCachesToPrune({
      now: NOW,
      currentKey: `${P}c`,
      caches: [entry(1, `${P}c`, 0, 0), entry(2, `${P}b`, 0.4, 0.4), entry(3, `${P}a`, 0.9, 0.9), entry(4, `${P}z`, 5, 5)],
    });
    expect(ids(doomed)).toEqual([4]);
  });
});

describe('pruneAssembleTestSnapshots', () => {
  it('lists the main ref by prefix and deletes only the selected caches', async () => {
    const deleted: number[] = [];
    const github = {
      paginate: vi.fn(async () => [entry(1, `${P}cur`, 9, 9), entry(2, `${P}old`, 9, 9)]),
      rest: {
        actions: {
          getActionsCacheList: () => undefined,
          deleteActionsCacheById: async ({ cache_id }: { cache_id: number }) => { deleted.push(cache_id); },
        },
      },
    };
    const core = { info: vi.fn() };
    const count = await pruneAssembleTestSnapshots({
      github, core, context: { repo: { owner: 'o', repo: 'r' } }, currentKey: `${P}cur`, now: NOW,
    });
    expect(count).toBe(1);
    expect(deleted).toEqual([2]);
    expect((github.paginate.mock.calls[0] as any[])[1]).toMatchObject({ ref: 'refs/heads/main', key: P });
  });
});

it('caps main Vitest generations while protecting the current and active keys', () => {
  const prefix = 'vitest-transform-Linux-config-';
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  const caches = Array.from({ length: 9 }, (_, n) => ({
    ...entry(n, prefix + sha(n), n, n), ref: 'refs/heads/main',
  }));
  caches.push(
    { ...entry(9, 'jobs-seo-pair-v1-it-' + sha(9), 9, 9), ref: 'refs/heads/main' },
    { ...entry(10, prefix + sha(10), 10, 10), ref: 'refs/pull/1/merge' },
  );
  expect(ids(selectVitestCachesToPrune({
    caches, prefix, currentKey: prefix + sha(6), activeShas: new Set([sha(7)]),
  }))).toEqual([8]);
});

// Faithful to @octokit/plugin-paginate-rest: a list endpoint that wraps its
// items (`{ total_count, actions_caches }`) reaches gather() and any map
// function with `response.data` already normalized to the item array.
function octokitPaginate(pagesByMethod: Map<unknown, Array<Record<string, unknown>>>) {
  return vi.fn(async (method: unknown, _params: unknown, mapFn?: (response: { data: unknown }) => unknown) => {
    let results: unknown[] = [];
    for (const page of pagesByMethod.get(method) ?? []) {
      const data: Record<string, unknown> = { ...page };
      delete data.incomplete_results;
      delete data.repository_selection;
      delete data.total_count;
      const response = { data: data[Object.keys(data)[0]] };
      results = results.concat(mapFn ? mapFn(response) : response.data);
    }
    return results;
  });
}

describe('prune with the real Octokit pagination contract', () => {
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  const VITEST = 'vitest-transform-Linux-config-';

  function fakeGithub(caches: unknown[], runsByStatus: Record<string, unknown[]> = {}) {
    const deleted: number[] = [];
    const getActionsCacheList = () => undefined;
    const listWorkflowRuns = vi.fn();
    const pages = new Map<unknown, Array<Record<string, unknown>>>([
      [getActionsCacheList, [
        { total_count: caches.length, actions_caches: caches.slice(0, 2) },
        { total_count: caches.length, actions_caches: caches.slice(2) },
      ]],
    ]);
    const paginate = octokitPaginate(pages);
    const github = {
      paginate: vi.fn(async (method: unknown, params: { status?: string }, mapFn?: never) => {
        if (method !== listWorkflowRuns) return paginate(method, params, mapFn);
        const runs = runsByStatus[params.status ?? ''] ?? [];
        return octokitPaginate(new Map([[method, [{ total_count: runs.length, workflow_runs: runs }]]]))(method, params, mapFn);
      }),
      rest: {
        actions: {
          getActionsCacheList,
          listWorkflowRuns,
          deleteActionsCacheById: async ({ cache_id }: { cache_id: number }) => { deleted.push(cache_id); },
        },
      },
    };
    return { github, deleted };
  }
  const context = { repo: { owner: 'o', repo: 'r' } };

  it('deletes the age-selected caches from wrapped cache list pages', async () => {
    const { github, deleted } = fakeGithub([entry(1, `${P}cur`, 9, 9), entry(2, `${P}old`, 9, 9), entry(3, `${P}young`, 1, 1)]);
    const count = await pruneAssembleTestSnapshots({ github, core: { info: vi.fn() }, context, currentKey: `${P}cur`, now: NOW });
    expect(count).toBe(1);
    expect(deleted).toEqual([2]);
  });

  it('caps Vitest generations from wrapped run and cache pages', async () => {
    const caches = Array.from({ length: 9 }, (_, n) => ({ ...entry(n, VITEST + sha(n), n, n), ref: 'refs/heads/main' }));
    const { github, deleted } = fakeGithub(caches, { in_progress: [{ id: 70, head_sha: sha(7) }] });
    const count = await pruneVitestCaches({
      github, core: { info: vi.fn() }, context, runnerOs: 'Linux', currentKey: VITEST + sha(6),
    });
    expect(count).toBe(1);
    expect(deleted).toEqual([8]);
  });

  it('fails instead of pruning nothing when a page is not a list of objects', async () => {
    const github = {
      paginate: vi.fn(async () => [undefined]),
      rest: { actions: { getActionsCacheList: () => undefined, deleteActionsCacheById: vi.fn() } },
    };
    await expect(pruneAssembleTestSnapshots({ github, core: { info: vi.fn() }, context, now: NOW }))
      .rejects.toThrow(/did not return a list of objects/);
    expect(github.rest.actions.deleteActionsCacheById).not.toHaveBeenCalled();
  });

  it('refuses an active run without a readable head SHA', async () => {
    const { github, deleted } = fakeGithub([], { queued: [{ id: 71 }] });
    await expect(pruneVitestCaches({ github, core: { info: vi.fn() }, context, runnerOs: 'Linux', currentKey: '' }))
      .rejects.toThrow(/run 71 has no readable head_sha/);
    expect(deleted).toEqual([]);
  });
});
