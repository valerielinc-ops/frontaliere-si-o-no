import { canonicalJson } from './canonical-json-digest.mjs';
import { readBoundedResponseBytes } from './bounded-response-body.mjs';
import { openEditorialCdnCheckpointChannel } from './editorial-cdn-checkpoint-channel.mjs';
import { createEditorialPagesCdnTransition } from './editorial-pages-cdn-transition.mjs';
import { withEditorialGenerationFence } from './editorial-generation-fence.mjs';

const CDN_BASE = 'https://cdn.frontaliereticino.ch';
const PREP_SCRIPT = 'scripts/lib/deploy-it-pages-prep.sh';

async function readLiveGeneration({ signal }) {
  const url = new URL('/cdn-build-id.txt', CDN_BASE);
  url.searchParams.set('nocache', String(Date.now()));
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    redirect: 'error', cache: 'no-store', headers: { 'Cache-Control': 'no-store' },
  });
  if (response.status === 404 && !response.redirected) return { buildId: null, observedAtMs: Date.now() };
  if (response.status !== 200 || response.redirected) throw new Error('Cannot read the exact live CDN generation');
  const bytes = await readBoundedResponseBytes(response, 32);
  if (!bytes) throw new Error('Invalid live CDN generation response');
  return {
    buildId: new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/u, '') || null,
    observedAtMs: Date.now(),
  };
}

function r2Journal(attempt, owned, target) {
  const sameAttempt = (record) => record && record.target === target && canonicalJson(record.attempt) === canonicalJson(attempt);
  const transaction = (use) => owned(async (tx, db) => {
    const ref = db.collection('ciEditorialCdnTransitions').doc('frontaliere-cdn-r2');
    const snapshot = await tx.get(ref);
    return use(tx, ref, snapshot.exists ? snapshot.data() : null);
  });
  const exactTerminal = (record, trio) => record && trio?.start === record.token && trio?.complete === record.token
    && trio.buildId === record.attempt.buildId;
  return {
    beforeRun: (trio, liveBuildId) => transaction((tx, ref, record) => {
      if (!trio || trio.start !== trio.complete || trio.buildId !== liveBuildId) {
        throw new Error('R2 CDN has no exact closed starting generation');
      }
      if (!record || record.state === 'closed') return record;
      // Recover only exact buckets confirmed complete. Partial uploads may
      // have outstanding remote effects even after the local scope drains.
      if (!sameAttempt(record) || record.state !== 'closing' || !exactTerminal(record, trio)) {
        throw new Error('R2 CDN contains an uncertain protected mutation; exact terminal reconciliation required');
      }
      tx.set(ref, { ...record, state: 'closed' });
      return { ...record, state: 'closed' };
    }),
    start: (token) => transaction((tx, ref, prior) => {
      if (prior && (prior.state !== 'closed' || prior.attempt.buildId >= attempt.buildId)) {
        throw new Error('R2 CDN already has an unresolved or current mutation');
      }
      tx.set(ref, { attempt, target, token, state: 'open' });
    }),
    closing: (token) => transaction((tx, ref, record) => {
      if (!sameAttempt(record) || record.token !== token || record.state !== 'open') {
        throw new Error('R2 build marker does not match its exact pending attempt');
      }
      tx.set(ref, { ...record, state: 'closing' });
    }),
    close: (token, trio) => transaction((tx, ref, record) => {
      if (!sameAttempt(record) || record.token !== token || record.state !== 'closing' || !exactTerminal(record, trio)) {
        throw new Error('R2 publish-window terminal markers differ from the durable intent');
      }
      tx.set(ref, { ...record, state: 'closed' });
    }),
  };
}

class PublisherExit extends Error {
  constructor(result) {
    super('Publisher subprocess did not complete successfully');
    this.result = result;
  }
}

/**
 * The production runner adapter must supervise and drain ALL subprocesses,
 * including GNU timeout groups, before runBounded settles on abort. No
 * supervisor is assumed or selected by this module. Same-generation retries
 * may rerun preparation under the fence once a stable marker is known.
 */
export async function prepareEditorialPublisherCdn({
  mode, env, sourceSha, runBounded, db, signal: callerSignal = undefined, readGeneration = readLiveGeneration,
  pagesAuthority = undefined, r2Authority = undefined, verifyStableRetry = undefined, leaseMs = undefined,
}) {
  if (typeof runBounded !== 'function'
    || !(mode === 'early' || mode === 'it-finalizer')
    || (mode === 'early' ? env.DEPLOY_CDN_PUSH_ONLY !== '1' || Boolean(env.CDN_BASE)
      : Boolean(env.DEPLOY_CDN_PUSH_ONLY) || Boolean(env.CDN_BASE && env.CDN_BASE !== CDN_BASE))) {
    throw new Error('Invalid editorial CDN publisher invocation');
  }
  const invoke = ({ signal = callerSignal, beforeMutation, overrides = {} } = {}) => runBounded({
    command: '/bin/bash', args: [PREP_SCRIPT],
    env: {
      ...env, EDITORIAL_CDN_FENCE_SOCKET: '', EDITORIAL_CDN_FENCE_RESUME_TIP: '',
      EDITORIAL_CDN_FENCE_RESUME_MARKER_TIP: '', EDITORIAL_CDN_FENCE_RESUME_OLD_TIP: '', ...overrides,
    },
    signal, beforeMutation,
  });

  // R2-only reuse skips both promotion and the Git janitor. Pages and
  // both still run the CDN Git janitor, which can force-push the inherited
  // marker from its clone. Keep all four leases through that effect.
  const reuse = mode === 'it-finalizer' && env.CDN_BASE === CDN_BASE;
  const target = env.CDN_TARGET;
  const protectedRuntime = env.EDITORIAL_MARKER_TRANSPORT === 'protected-oidc-v1' || Boolean(pagesAuthority || r2Authority);
  if (protectedRuntime && (!['pages', 'r2', 'both'].includes(target)
    || (target !== 'r2' && !pagesAuthority) || (target !== 'pages' && !r2Authority))) {
    throw new Error('Protected CDN target requires exact authority for every selected backend');
  }
  const checkPendingBackends = (owned) => owned(async (tx, firestore) => {
    const collection = firestore.collection('ciEditorialCdnTransitions');
    const pages = await tx.get(collection.doc('frontaliere-cdn-main'));
    const r2 = await tx.get(collection.doc('frontaliere-cdn-r2'));
    const pending = [];
    for (const [snapshot, backend, terminal, states] of [
      [pages, 'pages', 'complete', ['open']],
      [r2, 'r2', 'closed', ['open', 'closing']],
    ]) {
      if (!snapshot.exists) continue;
      const record = snapshot.data();
      if (record?.state === terminal) continue;
      const hasAuthority = backend === 'pages' ? pagesAuthority : r2Authority;
      if (!states.includes(record?.state) || reuse || record.target !== target || !hasAuthority
        || (target !== backend && target !== 'both')) {
        throw new Error('Pending CDN mutation blocks this target or reuse until exact reconciliation');
      }
      pending.push(backend);
    }
    if (pending.length > 1) throw new Error('Concurrent pending CDN journals require exact reconciliation');
  });

  if (!protectedRuntime && reuse && target === 'r2') return invoke();
  if (!reuse && env.CDN_TARGET !== 'r2' && !pagesAuthority) {
    throw new Error('Pages CDN promotion requires exact attempt authority and Git observation');
  }

  const observeConfiguredPages = async (signal) => {
    if (!pagesAuthority) throw new Error('Authenticated direct Pages Git observation is unavailable');
    return pagesAuthority.observe({ signal });
  };

  const journalFor = (owned) => createEditorialPagesCdnTransition(pagesAuthority.attempt, owned, target);
  for (const authority of [pagesAuthority, r2Authority].filter(Boolean)) {
    if (authority.attempt.sourceSha !== sourceSha
    || authority.attempt.buildId !== env.DEPLOY_BUILD_ID
    || String(authority.attempt.sourceRunId) !== env.EXPECTED_SOURCE_RUN_ID
    || String(authority.attempt.sourceAttempt) !== env.EXPECTED_SOURCE_RUN_ATTEMPT
    || String(authority.attempt.publisherRunId) !== env.GITHUB_RUN_ID
    || String(authority.attempt.publisherAttempt) !== env.GITHUB_RUN_ATTEMPT
    || authority.attempt.publisherSha !== env.GITHUB_SHA) {
      throw new Error('CDN authority does not match the exact source and publisher attempts');
    }
  }

  try {
    const effect = await withEditorialGenerationFence({
      role: 'cdn', buildId: env.DEPLOY_BUILD_ID, sourceSha,
      previousBuildId: reuse ? env.DEPLOY_BUILD_ID : undefined,
    }, {
      db, readGeneration, signal: callerSignal, policy: 'wait', timeoutMs: 60 * 60_000, leaseMs,
      recoverInterrupted: !reuse && pagesAuthority ? async ({ signal, withOwnedTransaction }) => {
        if (protectedRuntime) await checkPendingBackends(withOwnedTransaction);
        const observation = await observeConfiguredPages(signal);
        return journalFor(withOwnedTransaction).readInterrupted(observation);
      } : undefined,
      mutate: async (control) => {
        const { signal, beforeMutation, admission, assertGeneration, withOwnedTransaction } = control;
        if (protectedRuntime) await checkPendingBackends(withOwnedTransaction);
        const journal = pagesAuthority && journalFor(withOwnedTransaction);
        const r2 = r2Authority && r2Journal(r2Authority.attempt, withOwnedTransaction, target);
        if (!reuse && r2) {
          await r2.beforeRun(await r2Authority.observe({ signal }), admission.buildId);
        }
        const recovery = !reuse && journal
          ? await journal.readRecovery(await observeConfiguredPages(signal), admission.buildId)
          : null;
        if (!reuse && admission.buildId === env.DEPLOY_BUILD_ID && recovery?.resume !== 'marker-pushed') {
          if (journal) {
            await journal.readCompleted({ ...await observeConfiguredPages(signal), liveBuildId: admission.buildId });
            throw new Error('Completed Pages transition requires exact receipt replay, not another force-push');
          }
          if (!verifyStableRetry || !await verifyStableRetry(control)) {
            throw new Error('Equal CDN marker does not prove this publisher attempt may retry');
          }
        }
        let pagesCompleted = false;
        const channel = !reuse && await openEditorialCdnCheckpointChannel(async ({ phase, oids }) => {
          if (phase === 'r2-start' || phase === 'r2-complete' || phase === 'r2-closed') {
            if (protectedRuntime && !r2) throw new Error('R2 checkpoint is outside the protected CDN target');
            if (pagesCompleted || phase === 'r2-closed') await assertGeneration(env.DEPLOY_BUILD_ID);
            else await beforeMutation();
            if (r2) {
              if (phase === 'r2-start') await r2.start(oids[0]);
              else if (phase === 'r2-complete') await r2.closing(oids[0]);
              else await r2.close(oids[0], await r2Authority.observe({ signal }));
            }
            return;
          }
          if (!journal) throw new Error('Pages checkpoint is outside the protected CDN target');
          const observation = await observeConfiguredPages(signal);
          if (phase === 'pages-assets') {
            await beforeMutation();
            if (observation.tip !== oids[0] || observation.marker !== admission.buildId) {
              throw new Error('Pages Git state differs from the admitted stable base');
            }
            await journal.prepareAssets({ oldTip: oids[0], proposedTip: oids[1], previousBuildId: admission.buildId });
          } else if (phase === 'pages-marker') {
            await journal.readInterrupted(observation);
            if (observation.tip !== oids[0]) throw new Error('Wrong Pages asset tip at marker checkpoint');
            await journal.prepareMarker({ assetTip: oids[0], proposedTip: oids[1] });
          } else if (phase === 'pages-marker-readback') {
            if (observation.tip !== oids[0]) throw new Error('Wrong pending Pages marker tip');
            await journal.readPendingMarker(observation);
          } else {
            if (observation.tip !== oids[0]) throw new Error('Wrong completed Pages marker tip');
            await assertGeneration(env.DEPLOY_BUILD_ID);
            const confirmed = await observeConfiguredPages(signal);
            if (confirmed.tip !== oids[0]) throw new Error('Completed Pages marker moved during public confirmation');
            await journal.finish({ ...confirmed, liveBuildId: env.DEPLOY_BUILD_ID });
            pagesCompleted = true;
          }
        });
        try {
          const overrides = channel ? {
            EDITORIAL_CDN_FENCE_SOCKET: channel.socketPath,
            EDITORIAL_CDN_FENCE_RESUME_TIP: recovery?.resume === 'asset-pushed' ? recovery.assetTip : '',
            EDITORIAL_CDN_FENCE_RESUME_OLD_TIP: recovery?.resume === 'asset-pushed' ? recovery.oldTip : '',
            EDITORIAL_CDN_FENCE_RESUME_MARKER_TIP: recovery?.resume === 'marker-pushed' ? recovery.markerTip : '',
          } : {};
          const result = await invoke({ ...control, overrides });
          if (result.code !== 0 || result.signal) throw new PublisherExit(result);
          return result;
        } finally {
          if (channel) await channel.close();
        }
      },
    });
    if (effect.status !== 'applied') throw new Error('Editorial CDN publication lease was unavailable');
    return effect.value;
  } catch (error) {
    if (error instanceof PublisherExit) return error.result;
    throw error;
  }
}
