// Age-based prune of the assemble test snapshot caches.
//
// Several producers (hourly seed, push runs of tests.yml on main) save
// snapshot caches, and a manifest stays usable for 60 minutes after its capture
// time. "Keep the newest N" would delete a key a fresh manifest still names, so
// only caches that nobody wrote and nobody read for MIN_AGE_MS go.
export const SNAPSHOT_CACHE_PREFIX = 'assemble-jobs-test-snapshot-Linux-';
export const PRUNE_MIN_AGE_MS = 3 * 60 * 60 * 1000;

// Octokit's paginate() normalizes list endpoints that wrap their items
// (`{ total_count, actions_caches }`, `{ total_count, workflow_runs }`): every
// page reaches the caller, and any map function, with `response.data` already
// set to the item array. A map function reading `response.data.actions_caches`
// therefore returned undefined: the cache prune deleted nothing and the Vitest
// prune threw on `run.head_sha`, until per-commit Vitest caches filled the
// 25 GiB pool and evicted the deploy's jobs SEO caches (deploy 50827401263).
// Use the default item list and refuse a page that is not one, so a future
// contract change fails here instead of turning every prune into a no-op.
async function listAllItems(github, method, params, what) {
  const items = await github.paginate(method, params);
  if (!Array.isArray(items) || items.some((item) => !item || typeof item !== 'object')) {
    throw new Error(`${what}: github.paginate did not return a list of objects`);
  }
  return items;
}

// A cache with a missing or unparsable timestamp is kept: deleting is the
// irreversible direction.
export function selectCachesToPrune({
  caches, currentKey = '', now = Date.now(), prefix = SNAPSHOT_CACHE_PREFIX, minAgeMs = PRUNE_MIN_AGE_MS,
}) {
  return (caches || []).filter((cache) => {
    if (!cache || typeof cache.key !== 'string' || !cache.key.startsWith(prefix)) return false;
    if (cache.key === currentKey) return false;
    const created = Date.parse(cache.created_at || '');
    const accessed = Date.parse(cache.last_accessed_at || '');
    if (!Number.isFinite(created) || !Number.isFinite(accessed)) return false;
    return now - created > minAgeMs && now - accessed > minAgeMs;
  });
}

export async function pruneCachesByPrefix({
  github, context, core, prefix, currentKey = '', now = Date.now(), minAgeMs = PRUNE_MIN_AGE_MS, select = selectCachesToPrune,
}) {
  const caches = await listAllItems(github, github.rest.actions.getActionsCacheList, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    ref: 'refs/heads/main',
    key: prefix,
    per_page: 100,
  }, `Actions cache list for ${prefix}`);
  const doomed = select({ caches, currentKey, now, prefix, minAgeMs });
  for (const cache of doomed) {
    await github.rest.actions.deleteActionsCacheById({
      owner: context.repo.owner,
      repo: context.repo.repo,
      cache_id: cache.id,
    });
    core.info(`Deleted cache ${cache.key} (created ${cache.created_at}, last used ${cache.last_accessed_at})`);
  }
  return doomed.length;
}

export async function pruneAssembleTestSnapshots({ github, context, core, currentKey = '', now = Date.now() }) {
  return pruneCachesByPrefix({
    github,
    context,
    core,
    prefix: SNAPSHOT_CACHE_PREFIX,
    currentKey,
    now,
    minAgeMs: PRUNE_MIN_AGE_MS,
  });
}

export function selectVitestCachesToPrune({ caches, prefix, currentKey, activeShas }) {
  const generations = caches.filter((cache) =>
    cache.ref === 'refs/heads/main'
    && cache.key.startsWith(prefix)
    && /-[0-9a-f]{40}$/.test(cache.key));
  const ordered = generations.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  // An unknown creation date makes the six newest generations ambiguous.
  if (ordered.some((cache) => !Number.isFinite(Date.parse(cache.created_at)))) return [];
  return ordered.slice(6).filter((cache) =>
    cache.key !== currentKey && !activeShas.has(cache.key.slice(-40)));
}

export async function pruneVitestCaches({ github, context, core, currentKey, runnerOs }) {
  const prefix = `vitest-transform-${runnerOs}-`;
  const activeShas = new Set();
  for (const status of ['requested', 'waiting', 'pending', 'queued', 'in_progress']) {
    const runs = await listAllItems(github, github.rest.actions.listWorkflowRuns, {
      owner: context.repo.owner,
      repo: context.repo.repo,
      workflow_id: 'tests.yml',
      branch: 'main',
      status,
      per_page: 100,
    }, `${status} tests.yml runs on main`);
    for (const run of runs) {
      // An active run whose SHA is unreadable could own any generation.
      if (typeof run.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
        throw new Error(`${status} tests.yml run ${run.id ?? '?'} has no readable head_sha`);
      }
      activeShas.add(run.head_sha);
    }
  }
  return pruneCachesByPrefix({
    github, context, core, prefix, currentKey,
    select: (options) => selectVitestCachesToPrune({ ...options, activeShas }),
  });
}
