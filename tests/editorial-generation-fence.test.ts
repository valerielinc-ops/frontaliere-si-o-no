import { expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  bindEditorialPagesSubmission, claimEditorialPagesSubmission, readEditorialPagesSubmission, recordEditorialPagesNativeSuccess,
  reserveEditorialPagesIntent, withEditorialGenerationFence,
} from '../scripts/lib/editorial-generation-fence.mjs';
import { submitEditorialPagesOnce } from '../scripts/lib/editorial-pages-native-submit.mjs';

type Lease = { owner: string; leaseId: string; scope: string; expiresAtMs: number };

function emulatorModel() {
  const records = new Map<string, Lease>();
  let lostCleanup = false;
  const db = {
    collection: () => ({ doc: (id: string) => id }),
    runTransaction: async (action: (tx: unknown) => Promise<unknown>) => action({
      get: async (id: string) => {
        const value = records.get(id);
        return { exists: value !== undefined, data: () => value };
      },
      set: (id: string, value: Lease) => records.set(id, value),
      update: (id: string, value: Partial<Lease>) => records.set(id, { ...records.get(id)!, ...value }),
      delete: (id: string) => {
        if (lostCleanup) throw Error('fixture runner lost before release');
        records.delete(id);
      },
    }),
  };
  let generation = '1796795804684';
  const readGeneration = vi.fn(async () => ({ buildId: generation, observedAtMs: Date.now() }));
  return { db, records, readGeneration, abandonCleanup: () => { lostCleanup = true; },
    expireLeases: () => {
      lostCleanup = false;
      for (const [key, record] of records) {
        if (record.leaseId) records.set(key, { ...record, expiresAtMs: Date.now() - 1 });
      }
    }, promote: () => { generation = '1797042527405'; } };
}

const oldMarker = { role: 'marker', locale: 'it', buildId: '1796795804684', sourceSha: 'a'.repeat(40) };
const cdn = { role: 'cdn', locale: undefined, buildId: '1797042527405', previousBuildId: oldMarker.buildId, sourceSha: 'b'.repeat(40) };

const pagesIntent = {
  repositoryId: '1155425496', sourceRunId: '102', sourceRunAttempt: '1', sourceSha: oldMarker.sourceSha,
  publisherRunId: '103', publisherRunAttempt: '2', publisherSha: 'c'.repeat(40),
  artifactId: '104', artifactDigest: 'd'.repeat(64), buildId: oldMarker.buildId,
};
const pagesActor = {
  repositoryId: pagesIntent.repositoryId,
  publisherRunId: pagesIntent.publisherRunId,
  publisherRunAttempt: pagesIntent.publisherRunAttempt,
  publisherSha: pagesIntent.publisherSha,
  workflowRef: 'valerielinc-ops/frontaliere-si-o-no/.github/workflows/deploy-publish.yml@refs/heads/main',
  job: 'deploy',
  environment: 'github-pages',
};
const nativePagesEndpoint = 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/pages/deployments';
const pagesArtifact = { ...pagesIntent, name: 'github-pages', expired: false };

function nativePagesCreateResponse(body: object, url = nativePagesEndpoint) {
  const response = Response.json(body);
  return Object.defineProperty(response, 'url', { value: url });
}

test('submits the exact artifact once and binds only the explicit response deployment ID', async () => {
  const env = emulatorModel();
  const deploymentId = pagesIntent.publisherSha;
  const send = vi.fn<typeof fetch>();
  const options = { ...env, githubToken: 'fixture-token', oidcToken: 'test.pages.oidc', send };
  await reserveEditorialPagesIntent(pagesIntent, env);
  await expect(submitEditorialPagesOnce(pagesIntent, pagesActor, { ...pagesArtifact, expired: true }, options))
    .rejects.toThrow(/Missing exact Pages/);
  await expect(submitEditorialPagesOnce(pagesIntent, pagesActor, { ...pagesArtifact, publisherRunAttempt: '3' }, options))
    .rejects.toThrow(/Missing exact Pages/);
  const unsafeId = '9007199254740993';
  await expect(submitEditorialPagesOnce(
    { ...pagesIntent, artifactId: unsafeId }, pagesActor, { ...pagesArtifact, artifactId: unsafeId }, options,
  )).rejects.toThrow(/Missing exact Pages/);
  expect(send).not.toHaveBeenCalled();
  send.mockImplementationOnce(async () => {
    expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, options))
      .toEqual({ status: 'held-unbound' });
    return nativePagesCreateResponse({ id: deploymentId, status_url: `${nativePagesEndpoint}/${deploymentId}/status` });
  });
  expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, options))
    .toEqual({ status: 'held-bound', deploymentId, claimId: expect.any(String) });
  expect(send).toHaveBeenCalledExactlyOnceWith(nativePagesEndpoint, expect.objectContaining({
    method: 'POST', redirect: 'error',
    headers: expect.objectContaining({
      Authorization: 'Bearer fixture-token', Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ artifact_id: 104, pages_build_version: pagesIntent.publisherSha, oidc_token: 'test.pages.oidc' }),
  }));
  expect(await readEditorialPagesSubmission(pagesIntent, env)).toEqual({ status: 'held-bound', deploymentId });
  expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, options))
    .toEqual({ status: 'held-bound', deploymentId });
  expect(send).toHaveBeenCalledTimes(1);
});

test('an ambiguous native submission stays fenced and is never re-sent', async () => {
  const deploymentId = pagesIntent.publisherSha;
  const result = { id: deploymentId, status_url: `${nativePagesEndpoint}/${deploymentId}/status` };
  for (const makeResponse of [
    () => { throw new Error('socket closed after transmission'); },
    () => nativePagesCreateResponse({ status_url: result.status_url }),
    () => nativePagesCreateResponse({ ...result, status_url: result.status_url.replace('frontaliere-si-o-no', 'other') }),
    () => nativePagesCreateResponse(result, nativePagesEndpoint + '?unexpected=redirect'),
    (aborter: AbortController) => { aborter.abort(); return nativePagesCreateResponse(result); },
  ]) {
    const env = emulatorModel();
    const aborter = new AbortController();
    const send = vi.fn<typeof fetch>(async () => makeResponse(aborter));
    const options = { ...env, githubToken: 'fixture-token', oidcToken: 'test.pages.oidc', send };
    await reserveEditorialPagesIntent(pagesIntent, env);
    expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, { ...options, signal: aborter.signal }))
      .toEqual({ status: 'held-unbound' });
    expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, options)).toEqual({ status: 'held-unbound' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await readEditorialPagesSubmission(pagesIntent, env)).toEqual({ status: 'held-unbound' });
    expect(env.records.get('frontaliere-site')).toMatchObject({ state: 'unresolved', identity: pagesIntent });
  }
});

test('aborting a stalled native response body cancels the stream and keeps the claim held', async () => {
  const env = emulatorModel();
  const aborter = new AbortController();
  const cancel = vi.fn();
  const send = vi.fn<typeof fetch>(async () => {
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('{'));
        setTimeout(() => aborter.abort(), 0);
        return new Promise(() => {});
      },
      cancel,
    });
    return Object.defineProperty(new Response(body, { headers: { 'Content-Type': 'application/json' } }),
      'url', { value: nativePagesEndpoint });
  });
  const options = { ...env, githubToken: 'fixture-token', oidcToken: 'test.pages.oidc', send };
  await reserveEditorialPagesIntent(pagesIntent, env);
  expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, { ...options, signal: aborter.signal }))
    .toEqual({ status: 'held-unbound' });
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(await submitEditorialPagesOnce(pagesIntent, pagesActor, pagesArtifact, options))
    .toEqual({ status: 'held-unbound' });
  expect(send).toHaveBeenCalledTimes(1);
});

test('binds one native Pages ID to the exact intent and keeps writers fenced', async () => {
  const env = emulatorModel();
  const deploymentId = '48c839a32a2bb178706458538b1e86e7';
  const otherClaim = 'a6a6af11-cba1-419c-a260-f72dd2702054';
  await expect(readEditorialPagesSubmission(pagesIntent, env)).rejects.toThrow(/No matching/);
  await expect(bindEditorialPagesSubmission(pagesIntent, otherClaim, deploymentId, env)).rejects.toThrow(/No matching/);
  await reserveEditorialPagesIntent(pagesIntent, env);
  expect(await readEditorialPagesSubmission(pagesIntent, env)).toEqual({ status: 'held-unbound' });
  const sibling = { ...pagesIntent, publisherRunAttempt: '3' };
  expect(() => claimEditorialPagesSubmission(pagesIntent, { ...pagesActor, publisherRunAttempt: '3' }, env))
    .toThrow(/actor does not match/);
  expect(() => claimEditorialPagesSubmission(pagesIntent, { ...pagesActor, job: 'finalize-it-publish' }, env))
    .toThrow(/actor does not match/);
  await expect(bindEditorialPagesSubmission(pagesIntent, otherClaim, deploymentId, env)).rejects.toThrow(/claim does not match/);
  const claim = await claimEditorialPagesSubmission(pagesIntent, pagesActor, env);
  if (claim.status !== 'claimed-for-submission') throw new Error('Claim was not acquired');
  const { claimId } = claim;
  expect(() => bindEditorialPagesSubmission(pagesIntent, claimId, 'other/path', env)).toThrow(/Invalid native/);
  await expect(bindEditorialPagesSubmission(pagesIntent, otherClaim, deploymentId, env)).rejects.toThrow(/claim does not match/);
  await expect(bindEditorialPagesSubmission(sibling, claimId, deploymentId, env)).rejects.toThrow(/No matching/);
  const bound = { status: 'held-bound', deploymentId };
  expect(await bindEditorialPagesSubmission(pagesIntent, claimId, deploymentId, env)).toEqual(bound);
  expect(await bindEditorialPagesSubmission(pagesIntent, claimId, deploymentId, env)).toEqual(bound);
  await expect(bindEditorialPagesSubmission(pagesIntent, claimId, 'different', env)).rejects.toThrow(/different native/);
  expect(await claimEditorialPagesSubmission(pagesIntent, pagesActor, env)).toEqual(bound);
  await expect(readEditorialPagesSubmission(sibling, env)).rejects.toThrow(/No matching/);
  expect(await readEditorialPagesSubmission(pagesIntent, env)).toEqual(bound);
  const mutate = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, { ...env, mutate }))
    .rejects.toThrow(/Unresolved editorial Pages intent/);
  expect(mutate).not.toHaveBeenCalled();
  await expect(reserveEditorialPagesIntent(pagesIntent, env)).resolves.toEqual({ status: 'held-existing-intent' });
});

test('a claimed intent with unknown submission outcome never authorizes another POST', async () => {
  const env = emulatorModel();
  await reserveEditorialPagesIntent(pagesIntent, env);
  expect(await claimEditorialPagesSubmission(pagesIntent, pagesActor, env)).toMatchObject({
    status: 'claimed-for-submission',
  });
  env.expireLeases();
  expect(await claimEditorialPagesSubmission(pagesIntent, pagesActor, env)).toEqual({ status: 'held-unbound' });
  expect(await readEditorialPagesSubmission(pagesIntent, env)).toEqual({ status: 'held-unbound' });
  const mutate = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, { ...env, mutate }))
    .rejects.toThrow(/Unresolved editorial Pages intent/);
  expect(mutate).not.toHaveBeenCalled();
});

test('records exact native success once and keeps the unresolved intent fenced', async () => {
  const env = emulatorModel();
  const deploymentId = '32eace771933ab83e885c24fd3d2e051';
  const fetchStatus = vi.fn<typeof fetch>();
  const options = { ...env, token: 'fixture-token', fetchStatus };
  await reserveEditorialPagesIntent(pagesIntent, env);
  const claim = await claimEditorialPagesSubmission(pagesIntent, pagesActor, env);
  if (claim.status !== 'claimed-for-submission') throw new Error('Claim was not acquired');
  const { claimId } = claim;
  expect(await recordEditorialPagesNativeSuccess(pagesIntent, claimId, options)).toEqual({ status: 'held' });
  expect(fetchStatus).not.toHaveBeenCalled();
  await bindEditorialPagesSubmission(pagesIntent, claimId, deploymentId, env);
  const wrongClaim = 'a6a6af11-cba1-419c-a260-f72dd2702054';
  expect(await recordEditorialPagesNativeSuccess(pagesIntent, wrongClaim, options)).toEqual({ status: 'held' });
  expect(fetchStatus).not.toHaveBeenCalled();
  fetchStatus.mockResolvedValueOnce(Response.json({ status: 'deployment_in_progress' }));
  expect(await recordEditorialPagesNativeSuccess(pagesIntent, claimId, options)).toEqual({ status: 'held' });
  expect(env.records.get('frontaliere-site')).not.toHaveProperty('nativeSuccessObservedAtMs');

  fetchStatus.mockImplementation(async () => Response.json({ status: 'succeed' }));
  const receipt = await recordEditorialPagesNativeSuccess(pagesIntent, claimId, options);
  expect(receipt).toEqual({ status: 'held-native-success', deploymentId, observedAtMs: expect.any(Number) });
  expect(fetchStatus).toHaveBeenLastCalledWith(
    `https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/pages/deployments/${deploymentId}`,
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  );
  expect(await recordEditorialPagesNativeSuccess(pagesIntent, claimId, options)).toEqual(receipt);
  expect(env.records.get('frontaliere-site')).toMatchObject({
    state: 'unresolved', identity: pagesIntent, claimId, deploymentId,
    nativeSuccessObservedAtMs: expect.any(Number),
  });
  const mutate = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, { ...env, mutate }))
    .rejects.toThrow(/Unresolved editorial Pages intent/);
  expect(mutate).not.toHaveBeenCalled();
  expect(await claimEditorialPagesSubmission(pagesIntent, pagesActor, env)).toEqual({ status: 'held-bound', deploymentId });
});

test('reservation requires exact artifact identity and the current CDN generation', async () => {
  const env = emulatorModel();
  await expect(reserveEditorialPagesIntent({ ...pagesIntent, publisherRunAttempt: '02' }, env))
    .rejects.toThrow(/Invalid editorial Pages intent/);
  await expect(reserveEditorialPagesIntent({ ...pagesIntent, artifactDigest: 'e'.repeat(63) }, env))
    .rejects.toThrow(/Invalid editorial Pages intent/);
  await expect(reserveEditorialPagesIntent({ ...pagesIntent, buildId: cdn.buildId }, env))
    .rejects.toThrow(/Live CDN marker/);
  expect(env.records.size).toBe(0);
  await withEditorialGenerationFence(oldMarker, {
    ...env,
    mutate: async () => {
      expect(await reserveEditorialPagesIntent(pagesIntent, env))
        .toEqual({ status: 'busy', busy: ['articolisvizzera:it'] });
    },
  });
  expect(env.records.size).toBe(0);
});

test('only well-formed nonfuture terminal CDN records permit Pages reservation', async () => {
  const attempt = {
    sourceRunId: 88, sourceAttempt: 1, publisherRunId: 89, publisherAttempt: 1,
    sourceSha: 'a'.repeat(40), publisherSha: 'b'.repeat(40), buildId: '1796795804683',
  };
  const cases = [
    ['frontaliere-cdn-main', { attempt, target: 'pages', state: 'complete', previousBuildId: '1796795804682',
      oldTip: '1'.repeat(40), assetTip: '2'.repeat(40), markerTip: '3'.repeat(40) }, 'r2'],
    ['frontaliere-cdn-r2', { attempt, target: 'r2', state: 'closed', token: '1'.repeat(33) }, 'pages'],
  ] as const;
  for (const [id, terminal, wrongTarget] of cases) {
    const env = emulatorModel();
    const invalid = [
      { ...terminal, state: 'open' }, { state: terminal.state }, { ...terminal, target: wrongTarget },
      { ...terminal, attempt: { ...attempt, buildId: cdn.buildId } },
      { ...terminal, attempt: { ...attempt, sourceAttempt: '1' } },
      { ...terminal, attempt: { ...attempt, publisherRunId: attempt.sourceRunId } },
      id.endsWith('r2') ? { ...terminal, token: '1'.repeat(32) } : { ...terminal, markerTip: null },
    ];
    for (const record of invalid) {
      await env.db.runTransaction(async (tx: any) => tx.set(id, record));
      expect(await reserveEditorialPagesIntent(pagesIntent, env))
        .toEqual({ status: 'held-pending-cdn-transition' });
      expect([...env.records.keys()]).toEqual([id]);
    }
    await env.db.runTransaction(async (tx: any) => tx.set(id, terminal));
    expect(await reserveEditorialPagesIntent(pagesIntent, env)).toEqual({ status: 'recorded-unresolved-intent' });
  }
});

test('durable Pages intent holds protected CDN adapter and marker role after leases are gone', async () => {
  const env = emulatorModel();
  env.abandonCleanup();
  await expect(reserveEditorialPagesIntent(pagesIntent, env)).rejects.toThrow(/runner lost before release/);
  expect(env.records.size).toBe(5);
  env.expireLeases();
  expect(await reserveEditorialPagesIntent({ ...pagesIntent, artifactId: '105' }, env))
    .toEqual({ status: 'held-existing-intent' });
  expect([...env.records.keys()]).toEqual(['frontaliere-site']);
  const append = vi.fn();
  for (const locale of ['it', 'en', 'de', 'fr']) {
    await expect(withEditorialGenerationFence({ ...oldMarker, locale }, { ...env, mutate: append }))
      .rejects.toThrow(/Unresolved editorial Pages intent/);
  }
  expect(append).not.toHaveBeenCalled();
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const runBounded = vi.fn();
  await expect(prepareEditorialPublisherCdn({
    ...env, mode: 'early', sourceSha: cdn.sourceSha, runBounded, verifyStableRetry: async () => true,
    env: { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId },
  })).rejects.toThrow(/Unresolved editorial Pages intent/);
  expect(runBounded).not.toHaveBeenCalled();
  expect(env.records.get('frontaliere-site')).toMatchObject({ state: 'unresolved', identity: pagesIntent });
});

test('writer holds its exact locale while CDN acquires all four only after release', async () => {
  const env = emulatorModel();
  const promote = vi.fn(async ({ beforeMutation }: { beforeMutation: () => Promise<void> }) => {
    expect(env.records.size).toBe(4);
    expect(await withEditorialGenerationFence({ ...oldMarker, locale: 'fr', previousBuildId: undefined }, {
      ...env, mutate: vi.fn(),
    })).toEqual({ status: 'busy', busy: ['articolisvizzera:fr'] });
    await beforeMutation();
    env.promote();
  });
  expect(await withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, {
    ...env, mutate: async () => {
      expect(env.records.size).toBe(1);
      expect(await withEditorialGenerationFence(cdn, { ...env, mutate: promote }))
        .toEqual({ status: 'busy', busy: ['articolisvizzera:it'] });
      return true;
    },
  })).toEqual({ status: 'applied', value: true });
  expect(promote).not.toHaveBeenCalled();
  expect(env.records.size).toBe(0);
  expect(await withEditorialGenerationFence(cdn, { ...env, mutate: promote })).toMatchObject({ status: 'applied' });
  expect(promote).toHaveBeenCalledOnce();
  expect(env.records.size).toBe(0);
  const append = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, { ...env, mutate: append }))
    .rejects.toThrow(/Live CDN marker/);
  expect(append).not.toHaveBeenCalled();
  expect(env.records.size).toBe(0);
});

test('rejects generation drift immediately before transport and releases on failure', async () => {
  const env = emulatorModel();
  const transport = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, {
    ...env, mutate: async ({ beforeMutation }) => {
      env.promote();
      await beforeMutation();
      transport();
    },
  })).rejects.toThrow(/Live CDN marker/);
  expect(transport).not.toHaveBeenCalled();
  expect(env.records.size).toBe(0);
});

test('a lost owner never executes mutation or deletes the successor lease', async () => {
  const env = emulatorModel();
  const transport = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, previousBuildId: undefined }, {
    ...env, mutate: async ({ beforeMutation }) => {
      for (const [key, lease] of env.records) env.records.set(key, { ...lease, owner: 'other', leaseId: 'other' });
      await beforeMutation();
      transport();
    },
  })).rejects.toThrow(/lease cleanup failed/);
  expect(transport).not.toHaveBeenCalled();
  expect([...env.records.values()][0].owner).toBe('other');
});

test('early and fallback prep supervise the exact command, including the Pages Git janitor', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const mock = emulatorModel();
  const cliEnv = { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId, GITHUB_OUTPUT: 'inherited-output' };
  const runBounded = vi.fn(async ({ command, args, env, beforeMutation }) => {
    expect(command).toBe('/bin/bash');
    expect(args).toEqual(['scripts/lib/deploy-it-pages-prep.sh']);
    expect(env).toMatchObject(cliEnv);
    expect(env.EDITORIAL_CDN_FENCE_SOCKET).toMatch(/checkpoint.sock$/);
    expect(mock.records.size).toBe(4);
    await beforeMutation();
    mock.promote();
    return { code: 0 };
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    expect(await prepareEditorialPublisherCdn({
      ...mock, mode: 'early', env: cliEnv, sourceSha: cdn.sourceSha, runBounded, verifyStableRetry: async () => true,
    })).toEqual({ code: 0 });
    expect(mock.records.size).toBe(0);
  }
  for (const [CDN_BASE, CDN_TARGET, held] of [
    ['https://cdn.frontaliereticino.ch', 'pages', 4],
    ['https://cdn.frontaliereticino.ch', 'both', 4],
    ['https://cdn.frontaliereticino.ch', 'r2', 0],
    ['', 'r2', 4],
  ] as const) {
    const result = { code: 17 };
    const fallback = vi.fn(async () => {
      expect(mock.records.size).toBe(held);
      return result;
    });
    expect(await prepareEditorialPublisherCdn({
      ...mock, mode: 'it-finalizer', env: { DEPLOY_BUILD_ID: cdn.buildId, CDN_BASE, CDN_TARGET },
      sourceSha: cdn.sourceSha, runBounded: fallback, verifyStableRetry: async () => true,
    })).toBe(result);
    expect(mock.records.size).toBe(0);
  }
});

test('does not begin a CDN retry over an unconfirmed or newer generation', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const mock = emulatorModel();
  const runBounded = vi.fn();
  for (const buildId of ['', '1799042527405']) {
    await expect(prepareEditorialPublisherCdn({
      ...mock, mode: 'early', env: { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId },
      sourceSha: cdn.sourceSha, runBounded,
      readGeneration: async () => ({ buildId, observedAtMs: Date.now() }),
    })).rejects.toThrow(/Live CDN marker/);
    expect(mock.records.size).toBe(0);
  }
  expect(runBounded).not.toHaveBeenCalled();
});

test('holds every generation lease until a cancelled supervisor actually settles', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const mock = emulatorModel();
  const interruption = new AbortController();
  const cancelled = { code: 143, signal: 'SIGTERM' };
  const runBounded = vi.fn(async ({ signal }) => {
    interruption.abort();
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(signal.aborted).toBe(true);
    expect(mock.records.size).toBe(4);
    return cancelled;
  });
  expect(await prepareEditorialPublisherCdn({
    ...mock, mode: 'early', signal: interruption.signal, sourceSha: cdn.sourceSha, runBounded,
    env: { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId },
  })).toBe(cancelled);
  expect(mock.records.size).toBe(0);
});

test('blank Pages marker requires exact attempt and the exact proposed Git asset tip under owned transaction', async () => {
  const { createEditorialPagesCdnTransition } = await import('../scripts/lib/editorial-pages-cdn-transition.mjs');
  const mock = emulatorModel();
  const binding = {
    sourceRunId: 21, sourceAttempt: 2, sourceSha: cdn.sourceSha,
    publisherRunId: 87, publisherAttempt: 4, publisherSha: 'e'.repeat(40), buildId: cdn.buildId,
  };
  const tips = { oldTip: 'a'.repeat(40), proposedTip: 'b'.repeat(40), previousBuildId: cdn.previousBuildId };
  const markerTip = 'c'.repeat(40);
  await withEditorialGenerationFence(cdn, {
    ...mock, mutate: async ({ withOwnedTransaction }) => {
      const journal = createEditorialPagesCdnTransition(binding, withOwnedTransaction);
      await journal.prepareAssets(tips);
      const actual = { tip: tips.proposedTip, marker: null };
      expect(await journal.readInterrupted(actual)).toMatchObject({ state: 'open', assetTip: tips.proposedTip });
      await expect(journal.readInterrupted({ ...actual, tip: 'd'.repeat(40) })).rejects.toThrow(/exact CDN attempt/);
      for (const newAttempt of [{ sourceAttempt: 3 }, { publisherAttempt: 5 }]) {
        const foreign = createEditorialPagesCdnTransition({ ...binding, ...newAttempt }, withOwnedTransaction);
        await expect(foreign.readInterrupted(actual)).rejects.toThrow(/exact CDN attempt/);
        await expect(foreign.prepareAssets(tips)).rejects.toThrow(/different exact Pages transition/);
      }
      await journal.prepareMarker({ assetTip: tips.proposedTip, proposedTip: markerTip });
      await expect(journal.finish({ tip: markerTip, marker: cdn.buildId, liveBuildId: cdn.previousBuildId }))
        .rejects.toThrow(/exact Git and public marker/);
      mock.promote();
      await journal.finish({ tip: markerTip, marker: cdn.buildId, liveBuildId: cdn.buildId });
      expect(await journal.readCompleted({ tip: markerTip, marker: cdn.buildId, liveBuildId: cdn.buildId }))
        .toMatchObject({ state: 'complete' });
    },
  });
});

test('private checkpoint accepts only exact phase/OID shapes and preserves refusal', async () => {
  const { openEditorialCdnCheckpointChannel, requestEditorialCdnCheckpoint } =
    await import('../scripts/lib/editorial-cdn-checkpoint-channel.mjs');
  const handle = vi.fn(async ({ phase }) => {
    if (phase === 'r2-start') throw new Error('not owned');
  });
  const channel = await openEditorialCdnCheckpointChannel(handle);
  try {
    await requestEditorialCdnCheckpoint(channel.socketPath, ['pages-assets', 'a'.repeat(40), 'b'.repeat(40)]);
    expect(handle).toHaveBeenCalledWith({ phase: 'pages-assets', oids: ['a'.repeat(40), 'b'.repeat(40)] });
    expect(() => requestEditorialCdnCheckpoint(channel.socketPath, ['pages-assets', '../bad'])).toThrow(/Invalid CDN/);
    await expect(requestEditorialCdnCheckpoint(channel.socketPath, ['r2-start', '1'.repeat(33)])).rejects.toThrow(/refused/);
  } finally {
    await channel.close();
  }
});

test('exact equal marker alone cannot authorize a retry or send', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const mock = emulatorModel();
  mock.promote();
  const runBounded = vi.fn();
  await expect(prepareEditorialPublisherCdn({
    ...mock, mode: 'early', env: { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId },
    sourceSha: cdn.sourceSha, runBounded,
  })).rejects.toThrow(/does not prove this publisher attempt/);
  expect(runBounded).not.toHaveBeenCalled();
  expect(mock.records.size).toBe(0);
});

test('resumes blank Pages generation only from durable same-attempt exact Git carrier', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const { requestEditorialCdnCheckpoint } = await import('../scripts/lib/editorial-cdn-checkpoint-channel.mjs');
  const mock = emulatorModel();
  const attempt = {
    sourceRunId: 21, sourceAttempt: 2, sourceSha: cdn.sourceSha,
    publisherRunId: 87, publisherAttempt: 4, publisherSha: 'e'.repeat(40), buildId: cdn.buildId,
  };
  const env = {
    DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'pages', DEPLOY_BUILD_ID: cdn.buildId,
    EXPECTED_SOURCE_RUN_ID: '21', EXPECTED_SOURCE_RUN_ATTEMPT: '2', GITHUB_RUN_ID: '87',
    GITHUB_RUN_ATTEMPT: '4', GITHUB_SHA: attempt.publisherSha,
  };
  const oldTip = 'a'.repeat(40);
  const assetTip = 'b'.repeat(40);
  const markerTip = 'c'.repeat(40);
  let remote = { tip: oldTip, marker: cdn.previousBuildId as string | null,
    liveBuildId: cdn.previousBuildId as string | null };
  const pagesAuthority = { attempt, observe: async () => remote };
  const readGeneration = async () => ({ buildId: remote.liveBuildId, observedAtMs: Date.now() });
  const failed = { code: 17 };
  const invoke = (runBounded: Parameters<typeof prepareEditorialPublisherCdn>[0]['runBounded']) =>
    prepareEditorialPublisherCdn({ ...mock, mode: 'early', env, sourceSha: cdn.sourceSha,
      pagesAuthority, readGeneration, runBounded });
  expect(await invoke(async ({ env: subprocessEnv }) => {
    await requestEditorialCdnCheckpoint(subprocessEnv.EDITORIAL_CDN_FENCE_SOCKET, ['pages-assets', oldTip, assetTip]);
    return failed; // crash after durable intent and before git push
  })).toEqual(failed);
  await expect(invoke(async ({ env: subprocessEnv }) => {
    await requestEditorialCdnCheckpoint(subprocessEnv.EDITORIAL_CDN_FENCE_SOCKET, ['pages-assets', oldTip, 'd'.repeat(40)]);
    throw new Error('different reconstructed tree was permitted');
  })).rejects.toThrow(/checkpoint was refused/);
  expect(await invoke(async ({ env: subprocessEnv }) => {
    expect(subprocessEnv.EDITORIAL_CDN_FENCE_RESUME_TIP).toBe('');
    await requestEditorialCdnCheckpoint(subprocessEnv.EDITORIAL_CDN_FENCE_SOCKET, ['pages-assets', oldTip, assetTip]);
    remote = { ...remote, tip: assetTip, marker: null, liveBuildId: null };
    return failed;
  })).toEqual(failed);
  const wrongAttempt = { ...attempt, publisherAttempt: 5 };
  await expect(prepareEditorialPublisherCdn({
    ...mock, mode: 'early', env: { ...env, GITHUB_RUN_ATTEMPT: '5' }, sourceSha: cdn.sourceSha, readGeneration,
    pagesAuthority: { ...pagesAuthority, attempt: wrongAttempt }, runBounded: vi.fn(),
  })).rejects.toThrow(/exact CDN attempt/);
  expect(await prepareEditorialPublisherCdn({
    ...mock, mode: 'early', env, sourceSha: cdn.sourceSha, readGeneration, pagesAuthority,
    runBounded: async ({ env: subprocessEnv }) => {
      expect(subprocessEnv.EDITORIAL_CDN_FENCE_RESUME_TIP).toBe(assetTip);
      expect(subprocessEnv.EDITORIAL_CDN_FENCE_RESUME_OLD_TIP).toBe(oldTip);
      const socket = subprocessEnv.EDITORIAL_CDN_FENCE_SOCKET;
      await requestEditorialCdnCheckpoint(socket, ['pages-marker', assetTip, markerTip]);
      remote = { tip: markerTip, marker: cdn.buildId, liveBuildId: cdn.previousBuildId };
      return failed; // marker push succeeded before acknowledgement
    },
  })).toEqual(failed);
  const pendingRemote = remote;
  remote = { ...remote, tip: 'f'.repeat(40) };
  await expect(invoke(async () => { throw new Error('unmatched remote should not invoke child'); }))
    .rejects.toThrow(/does not match the exact CDN attempt intent/);
  remote = pendingRemote;
  expect(await invoke(async ({ env: subprocessEnv }) => {
    expect(subprocessEnv.EDITORIAL_CDN_FENCE_RESUME_TIP).toBe('');
    expect(subprocessEnv.EDITORIAL_CDN_FENCE_RESUME_MARKER_TIP).toBe(markerTip);
    const socket = subprocessEnv.EDITORIAL_CDN_FENCE_SOCKET;
    await requestEditorialCdnCheckpoint(socket, ['pages-marker-readback', markerTip]);
    await expect(requestEditorialCdnCheckpoint(socket, ['pages-complete', markerTip])).rejects.toThrow(/refused/);
    remote = { ...remote, liveBuildId: cdn.buildId };
    await requestEditorialCdnCheckpoint(socket, ['pages-complete', markerTip]);
    return { code: 0 };
  })).toEqual({ code: 0 });
  const replayMustStaySeparate = vi.fn();
  await expect(invoke(replayMustStaySeparate)).rejects.toThrow(/exact receipt replay/);
  expect(replayMustStaySeparate).not.toHaveBeenCalled();
});

test('real Pages asset and marker commits reconstruct deterministically and exact Git CAS refuses races', () => {
  const shell = fileURLToPath(new URL('../scripts/lib/deploy-it-pages-prep.sh', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'editorial-pages-retry-oid-'));
  const remote = join(dir, 'remote.git');
  const env = { ...process.env, DEPLOY_BUILD_ID: cdn.buildId, GIT_CONFIG_GLOBAL: '/dev/null',
    SHARD_PUSH_RETRY_DELAY: '0', SHARD_PUSH_PAT_RETRY_DELAY: '0' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const shellRun = (cwd: string, snippet: string, ...args: string[]) => execFileSync(
    'bash', ['-c', `source "$1"; shift; ${snippet}`, 'test', shell, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] },
  ).trim();
  try {
    git(dir, 'init', '--bare', remote);
    const generate = (name: string, content: string) => {
      const stage = join(dir, name);
      mkdirSync(stage);
      git(stage, 'init', '-q');
      git(stage, 'symbolic-ref', 'HEAD', 'refs/heads/main');
      writeFileSync(join(stage, 'payload'), content);
      const maps = join(stage, 'job-canon', 'v2');
      mkdirSync(maps, { recursive: true });
      writeFileSync(join(maps, 'abc.json'), content);
      writeFileSync(join(maps, name === 'changed' ? '123.json' : 'def.json'), '{}');
      git(stage, 'add', '-A');
      const asset = shellRun(stage, '_editorial_pages_commit assets');
      expect(git(stage, 'rev-list', '--parents', '-n', '1', asset)).toBe(asset);
      writeFileSync(join(stage, 'cdn-build-id.txt'), cdn.buildId);
      git(stage, 'add', 'cdn-build-id.txt');
      const marker = shellRun(stage, '_editorial_pages_commit marker "$1"', asset);
      expect(git(stage, 'rev-parse', 'HEAD^')).toBe(asset);
      return { stage, asset, marker };
    };
    const first = generate('first', 'same asset tree');
    const retry = generate('retry', 'same asset tree');
    const changed = generate('changed', 'changed asset tree');
    expect(retry.asset).toBe(first.asset);
    expect(retry.marker).toBe(first.marker);
    expect(changed.asset).not.toBe(first.asset);
    git(first.stage, 'push', remote, `${first.asset}:refs/heads/main`);
    const exactPush = 'shard_push_with_retry "$PWD" "$1" "$2:refs/heads/main" CDN "$3"';
    shellRun(first.stage, exactPush, remote, first.marker, first.asset);
    expect(shellRun(first.stage, '_editorial_pages_tip "$1"', remote)).toBe(first.marker);
    expect(() => shellRun(changed.stage, exactPush, remote, changed.marker, first.asset)).toThrow();

    // Force the SSH credential-failure path and direct its exact PAT send to
    // the same bare repository. The stale lease must survive the fallback.
    const patFallback = `shard_push_error_is_auth() { return 0; }
      shard_push_token_for_repo() { printf '%s\n' fixture; }
      shard_https_push_url() { printf '%s\n' "$LOCAL_REMOTE"; }
      git() { if [ "$4" = fixture-ssh ]; then echo "permission denied" >&2; return 1; fi; command git "$@"; }
      LOCAL_REMOTE="$1"; shard_push_with_retry "$PWD" fixture-ssh "$2:refs/heads/main" CDN "$3"`;
    expect(() => shellRun(changed.stage, patFallback, remote, changed.marker, first.asset)).toThrow(/stale info/);
    expect(shellRun(first.stage, '_editorial_pages_tip "$1"', remote)).toBe(first.marker);

    // Recreate an asset-push interruption. The current branch is already the
    // asset carrier and no longer references the old orphan generation.
    shellRun(changed.stage, exactPush, remote, changed.asset, first.marker);
    const remoteUrl = pathToFileURL(remote).href;
    git(dir, 'clone', '--branch', 'main', '--depth', '1', remoteUrl, 'resume');
    const resumedClone = join(dir, 'resume');
    expect(git(resumedClone, 'rev-parse', 'HEAD')).toBe(changed.asset);
    const output = join(dir, 'affected.txt');
    const affectedCommand = fileURLToPath(new URL('../scripts/ci/job-canon-affected-files.mjs', import.meta.url));
    const affected = () => {
      execFileSync(process.execPath, [affectedCommand, `--current-dir=${join(changed.stage, 'job-canon')}`,
        `--previous-dir=${join(resumedClone, 'job-canon')}`, `--output=${output}`], { env, stdio: 'pipe' });
      return readFileSync(output, 'utf8').trim();
    };
    expect(affected()).toBe(''); // self-comparison would miss every stale edge object
    expect(() => shellRun(dir, '_editorial_checkout_pages_base "$@"', resumedClone, remoteUrl, '7'.repeat(40))).toThrow();
    shellRun(dir, '_editorial_checkout_pages_base "$@"', resumedClone, remoteUrl, first.marker);
    expect(git(resumedClone, 'rev-parse', 'HEAD')).toBe(first.marker);
    expect(affected().split('\n')).toEqual(['job-canon/v2/123.json', 'job-canon/v2/abc.json', 'job-canon/v2/def.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('R2 protects the actual publish token and requires independent same-attempt terminal readback', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const { requestEditorialCdnCheckpoint } = await import('../scripts/lib/editorial-cdn-checkpoint-channel.mjs');
  const mock = emulatorModel();
  const attempt = { sourceRunId: 81, sourceAttempt: 1, sourceSha: cdn.sourceSha, publisherRunId: 82,
    publisherAttempt: 2, publisherSha: 'e'.repeat(40), buildId: cdn.buildId };
  const env = { DEPLOY_CDN_PUSH_ONLY: '1', CDN_TARGET: 'r2', DEPLOY_BUILD_ID: cdn.buildId,
    EXPECTED_SOURCE_RUN_ID: '81', EXPECTED_SOURCE_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '82',
    GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: attempt.publisherSha };
  const previousToken = '1'.repeat(33);
  const token = '2'.repeat(33);
  let origin = { start: previousToken, complete: previousToken, buildId: cdn.previousBuildId };
  const readGeneration = async () => ({ buildId: origin.buildId, observedAtMs: Date.now() });
  const invoke = (runBounded: Parameters<typeof prepareEditorialPublisherCdn>[0]['runBounded']) =>
    prepareEditorialPublisherCdn({ ...mock, mode: 'early', env, sourceSha: cdn.sourceSha, readGeneration,
      r2Authority: { attempt, observe: async () => origin }, runBounded });
  const crashed = { code: 71 };
  expect(await invoke(async ({ env: child }) => {
    const socket = child.EDITORIAL_CDN_FENCE_SOCKET;
    await requestEditorialCdnCheckpoint(socket, ['r2-start', token]);
    origin = { ...origin, start: token };
    await expect(requestEditorialCdnCheckpoint(socket, ['r2-complete', previousToken])).rejects.toThrow(/refused/);
    await requestEditorialCdnCheckpoint(socket, ['r2-complete', token]);
    origin = { ...origin, buildId: cdn.buildId };
    await expect(requestEditorialCdnCheckpoint(socket, ['r2-closed', token])).rejects.toThrow(/refused/);
    return crashed;
  })).toEqual(crashed);
  const mustNotPublish = vi.fn();
  await expect(invoke(mustNotPublish)).rejects.toThrow(/no exact closed starting generation/);
  expect(mustNotPublish).not.toHaveBeenCalled();
  origin = { ...origin, complete: token };
  await expect(invoke(mustNotPublish)).rejects.toThrow(/does not prove this publisher attempt/);
  expect(mustNotPublish).not.toHaveBeenCalled();
  expect(mock.records.get('frontaliere-cdn-r2')).toMatchObject({ state: 'closed', token, attempt });
});

test('the protected CDN CLI forwards cancellation and leases longer than its systemd execution bound', async () => {
  const { runFencedEditorialCdnPrep } = await import('../scripts/ci/fenced-editorial-cdn-prep.mjs');
  const { CDN_SYSTEMD_LEASE_MS } = await import('../scripts/lib/editorial-cdn-scope-supervisor.mjs');
  const controller = new AbortController();
  const env = {
    EDITORIAL_MARKER_TRANSPORT: 'protected-oidc-v1', GITHUB_REPOSITORY: 'valerielinc-ops/frontaliere-si-o-no',
    GITHUB_REPOSITORY_ID: '1155425496', GITHUB_REPOSITORY_OWNER_ID: '260919838', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'valerielinc-ops/frontaliere-si-o-no/.github/workflows/deploy-publish.yml@refs/heads/main',
    GITHUB_SHA: 'e'.repeat(40), GITHUB_WORKFLOW_SHA: 'e'.repeat(40), GITHUB_JOB: 'publish-it-cdn',
    EXPECTED_SOURCE_RUN_ID: '1', EXPECTED_SOURCE_RUN_ATTEMPT: '1', EXPECTED_SOURCE_SHA: cdn.sourceSha,
    GITHUB_RUN_ID: '2', GITHUB_RUN_ATTEMPT: '1', DEPLOY_BUILD_ID: cdn.buildId, CDN_TARGET: 'r2',
  };
  const runBounded = vi.fn();
  await expect(runFencedEditorialCdnPrep('early', env, {
    signal: controller.signal, runBounded,
    prepare: async (input) => {
      expect(input.runBounded).toBe(runBounded);
      expect(input.signal).toBe(controller.signal);
      expect(input.leaseMs).toBe(CDN_SYSTEMD_LEASE_MS);
      expect(input.leaseMs).toBeGreaterThan(90 * 60_000);
      expect(input.r2Authority.attempt.sourceRunId).toBe(1);
      controller.abort();
      input.signal?.throwIfAborted();
    },
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(runBounded).not.toHaveBeenCalled();
});

test('pending backend blocks protected target changes and all reuse before any remote call', async () => {
  const { prepareEditorialPublisherCdn } = await import('../scripts/lib/editorial-cdn-promotion-adapter.mjs');
  const attempt = { sourceRunId: 81, sourceAttempt: 1, sourceSha: cdn.sourceSha, publisherRunId: 82,
    publisherAttempt: 2, publisherSha: 'e'.repeat(40), buildId: cdn.buildId };
  const env = { EDITORIAL_MARKER_TRANSPORT: 'protected-oidc-v1', DEPLOY_BUILD_ID: cdn.buildId,
    EXPECTED_SOURCE_RUN_ID: '81', EXPECTED_SOURCE_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '82',
    GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: attempt.publisherSha };
  for (const [pendingDoc, pendingTarget, target, reuse] of [
    ['frontaliere-cdn-main', 'pages', 'r2', false],
    ['frontaliere-cdn-main', 'pages', 'both', false],
    ['frontaliere-cdn-r2', 'r2', 'pages', false],
    ['frontaliere-cdn-r2', 'r2', 'both', false],
    ['frontaliere-cdn-r2', 'r2', 'r2', true],
    ['frontaliere-cdn-main', 'pages', 'pages', true],
  ] as const) {
    const mock = emulatorModel();
    mock.records.set(pendingDoc, { state: 'open', target: pendingTarget, attempt } as unknown as Lease);
    const observe = vi.fn();
    const runBounded = vi.fn();
    const authority = { attempt, observe };
    if (reuse) mock.promote();
    await expect(prepareEditorialPublisherCdn({
      ...mock, mode: reuse ? 'it-finalizer' : 'early',
      env: { ...env, CDN_TARGET: target, ...(reuse ? { CDN_BASE: 'https://cdn.frontaliereticino.ch' } : { DEPLOY_CDN_PUSH_ONLY: '1' }) },
      sourceSha: cdn.sourceSha, runBounded,
      ...(target !== 'r2' && { pagesAuthority: authority }),
      ...(target !== 'pages' && { r2Authority: authority }),
    })).rejects.toThrow(/Pending CDN mutation blocks/);
    expect(observe).not.toHaveBeenCalled();
    expect(runBounded).not.toHaveBeenCalled();
  }
});

test('an unresolved marker holds its exact locale and any four-locale writer', async () => {
  const env = emulatorModel();
  await env.db.runTransaction(async (tx: any) => {
    tx.set(env.db.collection('ciEditorialMarkerIntents').doc('it'), { state: 'pending' });
  });
  const mutate = vi.fn();
  await expect(withEditorialGenerationFence(oldMarker, { ...env, mutate }))
    .rejects.toThrow(/Unresolved editorial marker intent/);
  await expect(withEditorialGenerationFence(cdn, { ...env, mutate }))
    .rejects.toThrow(/Unresolved editorial marker intent/);
  await expect(reserveEditorialPagesIntent(pagesIntent, env)).resolves.toEqual({ status: 'held-pending-marker-intent' });
  expect(mutate).not.toHaveBeenCalled();
  const unrelated = vi.fn();
  await expect(withEditorialGenerationFence({ ...oldMarker, locale: 'de' }, { ...env, mutate: unrelated }))
    .resolves.toMatchObject({ status: 'applied' });
  expect(unrelated).toHaveBeenCalledOnce();
});

test('rechecks marker intent at the effect checkpoint without trapping its own reconciler', async () => {
  const env = emulatorModel();
  const document = env.db.collection('ciEditorialMarkerIntents').doc('it');
  const sent = vi.fn();
  await expect(withEditorialGenerationFence(oldMarker, {
    ...env,
    mutate: async ({ beforeMutation }: { beforeMutation: () => Promise<unknown> }) => {
      // A document becomes visible between admission and checking the effect.
      await env.db.runTransaction(async (tx: any) => { tx.set(document, { unexpected: true }); });
      await beforeMutation();
      sent();
    },
  })).rejects.toThrow(/Unresolved editorial marker intent/);
  expect(sent).not.toHaveBeenCalled();
  expect(env.records.has(document)).toBe(true);

  // The dedicated reconciler uses the stock leases directly, outside writer admission.
  const { acquireShardWriterLeases, releaseShardWriterLeases, runWithOwnedShardWriterLeaseTransaction }
    = await import('../scripts/lib/shard-writer-lease.mjs');
  const lease = await acquireShardWriterLeases([{ section: 'articolisvizzera', locale: 'it' }],
    { db: env.db, policy: 'skip' });
  expect(lease.acquired).toBe(true);
  try {
    await runWithOwnedShardWriterLeaseTransaction(lease, async (tx: any) => {
      expect((await tx.get(document)).exists).toBe(true);
      tx.delete(document);
    });
  } finally {
    await releaseShardWriterLeases(lease);
  }
  await expect(withEditorialGenerationFence(oldMarker, { ...env, mutate: sent }))
    .resolves.toMatchObject({ status: 'applied' });
  expect(sent).toHaveBeenCalledOnce();
});
