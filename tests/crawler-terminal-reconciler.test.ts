import { describe, expect, it, vi } from 'vitest';
import { controlPath } from '../functions/src/crawlerAuthorityFence.js';
import { observeCrawlerGeneration } from '../scripts/crawler-generation-observer.mjs';
import {
  CALLER_REPOSITORY, GROUP_IDS, SITE_REPOSITORY,
  createCrawlerGenerationRoster, createCrawlerGenerationSentinel,
  createGroupTerminalManifest, crawlerGenerationSentinelWorkflowIdentity, digestDocument,
} from '../scripts/lib/crawler-generation-contract.mjs';
import { createCloudCrawlerTerminalReconciler } from '../scripts/lib/crawler-terminal-reconciler.mjs';

const nextSlot = new Date();
nextSlot.setUTCHours(21, 0, 0, 0);
const slotIso = nextSlot.toISOString();
const expiresAtMs = +nextSlot + 120_000;
const key = 'orchestrate-crawlers.yml_' + slotIso;
const now = () => +nextSlot + 3_600_000;
const source = { corpusCodeCommit: 'a'.repeat(40), siteCodeCommit: 'b'.repeat(40) };
const generationToken = '9001-2';

function runFor(binding: {
  runId: string, workflowFile: string, workflowName: string, runName: string,
}) {
  return {
    id: Number(binding.runId), run_attempt: 1,
    repository: { full_name: CALLER_REPOSITORY }, head_branch: 'crawler-generation-shadow-' + generationToken,
    head_sha: source.corpusCodeCommit, path: '.github/workflows/' + binding.workflowFile,
    event: 'workflow_dispatch', name: binding.workflowName, display_title: binding.runName,
    status: 'completed', conclusion: 'success',
  };
}

function terminalManifest(group: string, runId: string) {
  const crawlerId = 'observer-' + group;
  const slice = 'data/jobs/by-crawler/' + crawlerId + '.json';
  const commit = source.siteCodeCommit;
  const blobOid = 'c'.repeat(40);
  const proof = {
    schemaVersion: 1, crawlerId, outcome: 'noop', commit, remoteBaseCommit: commit,
    files: [{ path: slice, state: 'present', blobOid, sha256: 'sha256:' + 'd'.repeat(64) }],
  };
  return createGroupTerminalManifest({
    group, generationToken, callerRepository: CALLER_REPOSITORY, callerRunId: runId,
    callerRunAttempt: 1, waitOutcome: 'success', checkedAt: new Date(now() - 60_000).toISOString(),
    remoteRepository: SITE_REPOSITORY, remoteRef: 'refs/heads/main', remoteCommit: commit,
    expectedCrawlerIds: [crawlerId], expectedPrimarySlices: { [crawlerId]: slice },
    receipts: [{ ...proof, digest: digestDocument(proof) }], remoteSliceOids: { [slice]: blobOid },
  });
}

async function fixture(timeoutMs?: number) {
  const parent = {
    id: 9001, run_attempt: 2,
    repository: { full_name: SITE_REPOSITORY }, head_repository: { full_name: SITE_REPOSITORY },
    actor: { id: 64 }, triggering_actor: { id: 65 },
    path: '.github/workflows/orchestrate-crawlers.yml', event: 'workflow_dispatch',
    head_branch: 'main', head_sha: source.siteCodeCommit,
    created_at: new Date(+nextSlot + 1_000).toISOString(),
    display_title: 'Orchestrate Job Crawlers [cloud-scheduler ' + slotIso + ']',
    status: 'completed', conclusion: 'success',
  };
  const sentinel = createCrawlerGenerationSentinel({
    generationToken, ...source,
    groupRunIds: Object.fromEntries(GROUP_IDS.map((group) => [group, String(10_000 + Number(group))])),
  });
  const roster = createCrawlerGenerationRoster(
    Object.fromEntries(GROUP_IDS.map((group) => [group, ['observer-' + group]])),
    Object.fromEntries(GROUP_IDS.map((group) => ['observer-' + group, 'data/jobs/by-crawler/observer-' + group + '.json'])),
  );
  const sentinelBinding = crawlerGenerationSentinelWorkflowIdentity(generationToken, '10000', source.corpusCodeCommit);
  const members = new Map(Object.entries(sentinel.groups).map(([group, binding]) => [binding.runId, group]));
  const runs = new Map<string, ReturnType<typeof runFor>>([
    [sentinelBinding.runId, runFor(sentinelBinding)],
    ...Object.values(sentinel.groups).map((binding) => [binding.runId, runFor(binding)] as const),
  ]);
  const artifacts = new Map([sentinelBinding, ...Object.values(sentinel.groups)].map((binding) => [
    binding.runId, {
      id: Number(binding.runId) + 500, name: binding.artifactName, expired: false,
      size_in_bytes: 1024, workflow_run: { id: Number(binding.runId) },
    },
  ]));
  const prepareSource = async () => ({
    status: 'ready', sourceCommit: source.siteCodeCommit, reason: null,
    isAncestor: () => true, sourceFileMatches: () => true,
  });
  const readArtifact = async (repository: string, artifact: { workflow_run: { id: number } }, name: string) => {
    expect(repository).toBe(CALLER_REPOSITORY);
    const id = String(artifact.workflow_run.id);
    if (id === sentinelBinding.runId) {
      expect(name).toBe('crawler-generation-sentinel.json');
      return sentinel;
    }
    const group = members.get(id)!;
    expect(name).toBe(`crawler-group-${group}-terminal.json`);
    return terminalManifest(group, id);
  };
  const authentic = await observeCrawlerGeneration({
    sentinels: [sentinel], roster, evaluatedAt: new Date(now()).toISOString(),
    getRun: async (id: string) => runs.get(id),
    listRunArtifacts: async (id: string) => [artifacts.get(id)],
    readArtifact: (artifact: { workflow_run: { id: number } }, name: string) => readArtifact(CALLER_REPOSITORY, artifact, name),
    prepareSource,
  });
  expect(authentic.observer.status).toBe('ready');
  const admission = {
    authority: 'cloud', slotIso, expiresAtMs, epoch: 1, ...source,
    parent: { id: '9001', attempt: 2, actorId: 64, triggeringActorId: 65 },
    sentinel: { id: '10000', attempt: 1, artifactId: 10500, digest: sentinel.digest },
    groupAttempts: Object.fromEntries(GROUP_IDS.map((group) => [group, 1])),
    evidenceDigest: authentic.evidenceDigest, rosterDigest: digestDocument(roster),
  };
  const control = { authority: 'cloud', epoch: 1, activeClaim: key, drainAnchor: 'sha256:' + 'e'.repeat(64) };
  const claim = { authority: 'cloud', epoch: 1, slotIso, status: 'crawler-fence-pending', ...source };
  const rows = new Map<string, Record<string, unknown>>([[key, claim], [controlPath, control]]);
  let writes = 0;
  let releases = 0;
  const read = (id: string) => ({ data: () => structuredClone(rows.get(id)) });
  const db = {
    collection(name: string) {
      expect(name).toBe('workflow_dispatch_claims');
      return { doc: (id: string) => ({ id, get: async () => read(id) }) };
    },
    async runTransaction(fn: (tx: object) => unknown) {
      return fn({
        get: async ({ id }: { id: string }) => read(id),
        update: ({ id }: { id: string }, fields: object) => {
          writes++;
          rows.set(id, { ...rows.get(id), ...fields });
        },
      });
    },
  };
  const options = {
    db, source, roster, now, timeoutMs,
    readAdmission: async (claimKey: string) => {
      expect(claimKey).toBe(key);
      return admission;
    },
    acquireRerunHold: async (admitted: typeof admission) => {
      expect(admitted.parent).toEqual(admission.parent);
      return { release: async () => { releases++; } };
    },
    readRun: async (repository: string, id: string, _signal?: AbortSignal) => {
      if (repository === SITE_REPOSITORY && id === '9001') return parent;
      expect(repository).toBe(CALLER_REPOSITORY);
      return runs.get(id);
    },
    listRunArtifacts: async (repository: string, id: string) => {
      expect(repository).toBe(CALLER_REPOSITORY);
      return [artifacts.get(id)];
    },
    readArtifact,
    prepareSource,
  };
  return { options, rows, parent, runs, claim, admission, writes: () => writes, releases: () => releases };
}

describe('protected crawler terminal reconciler', () => {
  it('runs the existing observer for all 25 exact terminal attempts before a single release', async () => {
    const f = await fixture();
    const reconcile = createCloudCrawlerTerminalReconciler(f.options);
    await reconcile(key);
    expect(f.rows.get(key)).toMatchObject({ status: 'dispatched', terminalVerified: true });
    expect(f.rows.get(controlPath)?.activeClaim).toBeNull();
    expect(f.writes()).toBe(2);
    await expect(reconcile(key)).rejects.toThrow('provider terminal proof missing');
    expect(f.writes()).toBe(2);
  });

  it.each([
    ['wrong parent repository', (f: Awaited<ReturnType<typeof fixture>>) => f.parent.repository.full_name = CALLER_REPOSITORY],
    ['missing parent attempt', (f: Awaited<ReturnType<typeof fixture>>) => Reflect.deleteProperty(f.parent, 'run_attempt')],
    ['stale group attempt', (f: Awaited<ReturnType<typeof fixture>>) => f.runs.get('10025')!.run_attempt = 2],
    ['missing sentinel attempt', (f: Awaited<ReturnType<typeof fixture>>) => Reflect.deleteProperty(f.runs.get('10000')!, 'run_attempt')],
    ['unbound evidence', (f: Awaited<ReturnType<typeof fixture>>) => f.admission.evidenceDigest = 'sha256:' + 'f'.repeat(64)],
    ['unbound artifact', (f: Awaited<ReturnType<typeof fixture>>) => f.admission.sentinel.artifactId++],
    ['same claim assigned to station', (f: Awaited<ReturnType<typeof fixture>>) => f.claim.authority = 'mac'],
  ])('holds %s', async (_label, mutate) => {
    const f = await fixture();
    mutate(f);
    await expect(createCloudCrawlerTerminalReconciler(f.options)(key)).rejects.toThrow();
    expect(f.rows.get(controlPath)?.activeClaim).toBe(key);
    expect(f.writes()).toBe(0);
  });

  it('requires the protected rerun guard to run reconciliation', async () => {
    const f = await fixture();
    const reconcile = createCloudCrawlerTerminalReconciler({ ...f.options, acquireRerunHold: async () => null });
    await expect(reconcile(key)).rejects.toThrow('provider reruns are not held');
    expect(f.writes()).toBe(0);
  });

  it('times out before release when a native provider read hangs', async () => {
    const f = await fixture(10);
    let providerSignal: AbortSignal | undefined;
    f.options.readRun = async (_repo, _id, signal) => {
      providerSignal = signal;
      return new Promise(() => {});
    };
    await expect(createCloudCrawlerTerminalReconciler(f.options)(key)).rejects.toThrow('terminal provider read timed out');
    expect(providerSignal?.aborted).toBe(true);
    expect(f.writes()).toBe(0);
  });

  it('bounds a stuck guard acquisition or initial Firestore read', async () => {
    const f = await fixture(10);
    const stalledGuard = createCloudCrawlerTerminalReconciler({
      ...f.options, acquireRerunHold: async () => new Promise(() => {}),
    });
    await expect(stalledGuard(key)).rejects.toThrow('terminal provider read timed out');
    const db = f.options.db;
    const stalledRead = createCloudCrawlerTerminalReconciler({
      ...f.options, db: {
        ...db,
        collection: (name: string) => ({
          doc: (id: string) => ({ ...db.collection(name).doc(id), get: async () => new Promise(() => {}) }),
        }),
      },
    });
    await expect(stalledRead(key)).rejects.toThrow('terminal provider read timed out');
    expect(f.releases()).toBe(1);
    expect(f.writes()).toBe(0);
  });

  it('retains the rerun hold until an already started Firestore transaction settles', async () => {
    const f = await fixture(300);
    const original = f.options.db.runTransaction;
    let enterTransaction!: () => void;
    let finishTransaction!: () => void;
    const entered = new Promise<void>((resolve) => { enterTransaction = resolve; });
    const finish = new Promise<void>((resolve) => { finishTransaction = resolve; });
    f.options.db.runTransaction = async (fn) => {
      enterTransaction();
      await finish;
      return original(fn);
    };
    let leaseSignal: AbortSignal | undefined;
    const acquireRerunHold = async (admission: typeof f.admission, signal: AbortSignal) => {
      leaseSignal = signal;
      return f.options.acquireRerunHold(admission);
    };
    vi.useFakeTimers();
    try {
      const reconciliation = createCloudCrawlerTerminalReconciler({ ...f.options, acquireRerunHold })(key);
      await entered;
      await vi.advanceTimersByTimeAsync(320);
      expect(f.releases()).toBe(0);
      expect(leaseSignal?.aborted).toBe(false);
      expect(f.writes()).toBe(0);
      finishTransaction();
      await reconciliation;
      expect(f.releases()).toBe(1);
      expect(f.writes()).toBe(2);
    } finally {
      finishTransaction();
      vi.useRealTimers();
    }
  });

  it('holds a rerun after reading artifacts and preserves a replaced claim', async () => {
    const f = await fixture();
    const readRun = f.options.readRun;
    let reads = 0;
    f.options.readRun = async (repo, id) => {
      const value = await readRun(repo, id);
      if (id === '10025' && ++reads === 2) return { ...value!, run_attempt: 2 };
      return value;
    };
    await expect(createCloudCrawlerTerminalReconciler(f.options)(key)).rejects.toThrow('terminal run attempt unavailable or changed');
    f.options.readRun = readRun;
    const prepareSource = f.options.prepareSource;
    f.options.prepareSource = async () => {
      f.rows.set(key, { ...f.claim, siteCodeCommit: 'e'.repeat(40) });
      return prepareSource();
    };
    await expect(createCloudCrawlerTerminalReconciler(f.options)(key)).rejects.toThrow('provider terminal proof does not match current intent');
    expect(f.writes()).toBe(0);
  });
});
