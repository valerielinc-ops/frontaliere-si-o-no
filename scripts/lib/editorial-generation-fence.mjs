import { randomUUID } from 'node:crypto';
import { LOCALES } from '../ci/locale-publish-provenance.mjs';
import { observeEditorialPagesNativeStatus } from './editorial-pages-native-status.mjs';
import {
  acquireShardWriterLeases, releaseShardWriterLeases, renewShardWriterLeases,
  runWithOwnedShardWriterLeaseTransaction, SHARD_WRITER_LOCK_DEFAULTS,
} from './shard-writer-lease.mjs';

const SECTION = 'articolisvizzera';
const BUILD_ID = /^[0-9]{13}$/u;
const MAX_MARKER_AGE_MS = 30_000;
const PAGES_RECEIPT_WRITE_ADMISSION_MS = 10_000;

function exactBuildId(value) {
  return typeof value === 'string' && value.length === 13 && BUILD_ID.test(value);
}

const PAGE_INTENT_FIELDS = [
  'repositoryId', 'sourceRunId', 'sourceRunAttempt', 'sourceSha', 'publisherRunId',
  'publisherRunAttempt', 'publisherSha', 'artifactId', 'artifactDigest', 'buildId',
];
const PAGE_INTENT_RECORD_FIELDS = ['schemaVersion', 'state', 'identity', 'createdAtMs'];
const PAGE_SUBMISSION_ACTOR_FIELDS = ['repositoryId', 'publisherRunId', 'publisherRunAttempt', 'publisherSha'];
const PUBLISHER_WORKFLOW_REF = 'valerielinc-ops/frontaliere-si-o-no/.github/workflows/deploy-publish.yml@refs/heads/main';
const pageIntentRef = db => db.collection('ciEditorialPagesIntents').doc('frontaliere-site');
const editorialScopes = locales => locales.map(locale => ({ section: SECTION, locale }));

function requireNoPagesIntent(tx, db) {
  return tx.get(pageIntentRef(db)).then(snapshot => {
    if (snapshot.exists) throw new Error('Unresolved editorial Pages intent fences this writer');
  });
}

async function hasPendingMarkerIntent(tx, db, locales) {
  const intents = db.collection('ciEditorialMarkerIntents');
  for (const locale of locales) {
    if ((await tx.get(intents.doc(locale))).exists) return true;
  }
  return false;
}

// The stock CDN journals persist numeric run/attempt IDs. These documents
// predate the Pages submission receipt and cannot prove a native Pages ID.
function hasExactFields(record, fields) {
  return record && typeof record === 'object' && Object.keys(record).length === fields.length
    && fields.every(field => Object.hasOwn(record, field));
}

function isCommit(value) {
  return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
}

function isTerminalCdnTransition(record, backend, buildId) {
  const fields = ['state', 'target', 'attempt',
    ...(backend === 'pages' ? ['oldTip', 'assetTip', 'markerTip', 'previousBuildId'] : ['token'])];
  if (!hasExactFields(record, fields) || ![backend, 'both'].includes(record.target)) return false;
  const { attempt } = record;
  const ids = ['sourceRunId', 'sourceAttempt', 'publisherRunId', 'publisherAttempt'];
  if (!hasExactFields(attempt, [...ids, 'sourceSha', 'publisherSha', 'buildId'])
    || !ids.every(key => Number.isSafeInteger(attempt[key]) && attempt[key] > 0)
    || attempt.sourceRunId === attempt.publisherRunId
    || !isCommit(attempt.sourceSha) || !isCommit(attempt.publisherSha)
    || !exactBuildId(attempt.buildId) || attempt.buildId > buildId) return false;
  if (backend === 'r2') {
    return record.state === 'closed' && typeof record.token === 'string' && /^[0-9]{33}$/u.test(record.token);
  }
  const tips = [record.oldTip, record.assetTip, record.markerTip];
  return record.state === 'complete' && tips.every(isCommit) && new Set(tips).size === tips.length
    && exactBuildId(record.previousBuildId) && record.previousBuildId <= attempt.buildId;
}

function exactPagesIntentIdentity(binding) {
  const idFields = ['sourceRunId', 'sourceRunAttempt', 'publisherRunId', 'publisherRunAttempt', 'artifactId'];
  if (!binding || Object.keys(binding).length !== PAGE_INTENT_FIELDS.length
    || !PAGE_INTENT_FIELDS.every(field => Object.hasOwn(binding, field) && typeof binding[field] === 'string')
    || binding.repositoryId !== '1155425496' || !exactBuildId(binding.buildId)
    || !idFields.every(field => /^[1-9][0-9]*$/u.test(binding[field]) && Number.isSafeInteger(Number(binding[field])))
    || binding.sourceRunId === binding.publisherRunId
    || ![binding.sourceSha, binding.publisherSha].every(isCommit)
    || !/^[a-f0-9]{64}$/u.test(binding.artifactDigest)) {
    throw new Error('Invalid editorial Pages intent binding');
  }
  return Object.fromEntries(PAGE_INTENT_FIELDS.map(field => [field, binding[field]]));
}

/** Reserve an unresolved intent before any external Pages operation can be considered. */
export async function reserveEditorialPagesIntent(binding, { db, readGeneration, signal } = {}) {
  signal?.throwIfAborted();
  const identity = exactPagesIntentIdentity(binding);
  const lease = await acquireShardWriterLeases(editorialScopes(LOCALES), {
    db, signal, policy: 'skip', owner: `editorial:pages:${identity.buildId}:${randomUUID()}`,
  });
  if (!lease.acquired) return { status: 'busy', busy: lease.busy };
  try {
    const observed = await readGeneration({ signal });
    return await runWithOwnedShardWriterLeaseTransaction(lease, async (tx, store) => {
      const ref = pageIntentRef(store);
      const existing = await tx.get(ref);
      signal?.throwIfAborted();
      if (existing.exists) return { status: 'held-existing-intent' };
      if (await hasPendingMarkerIntent(tx, store, LOCALES)) return { status: 'held-pending-marker-intent' };
      const transitions = store.collection('ciEditorialCdnTransitions');
      for (const [name, backend] of [['frontaliere-cdn-main', 'pages'], ['frontaliere-cdn-r2', 'r2']]) {
        const snapshot = await tx.get(transitions.doc(name));
        if (snapshot.exists && !isTerminalCdnTransition(snapshot.data(), backend, identity.buildId)) {
          return { status: 'held-pending-cdn-transition' };
        }
      }
      signal?.throwIfAborted();
      const now = Date.now();
      if (observed?.buildId !== identity.buildId || !Number.isSafeInteger(observed.observedAtMs)
        || observed.observedAtMs > now || now - observed.observedAtMs > MAX_MARKER_AGE_MS) {
        throw new Error('Live CDN marker does not confirm the intended Pages generation');
      }
      tx.set(ref, { schemaVersion: 1, state: 'unresolved', identity, createdAtMs: now });
      return { status: 'recorded-unresolved-intent' };
    });
  } finally {
    await releaseShardWriterLeases(lease);
  }
}

function isNativePagesDeploymentId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(value)
    && value === value.trim();
}

function isPagesSubmissionClaimId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)
    && value.length === 36;
}

/** The caller supplies its authenticated publisher identity from the protected Pages job. */
export function claimEditorialPagesSubmission(binding, actor, options) {
  const identity = exactPagesIntentIdentity(binding);
  if (!hasExactFields(actor, [...PAGE_SUBMISSION_ACTOR_FIELDS, 'workflowRef', 'job', 'environment'])
    || actor.workflowRef !== PUBLISHER_WORKFLOW_REF || actor.job !== 'deploy' || actor.environment !== 'github-pages'
    || PAGE_SUBMISSION_ACTOR_FIELDS.some(field => actor[field] !== identity[field])) {
    throw new Error('Pages submission actor does not match the unresolved intent');
  }
  return reconcileEditorialPagesSubmission(identity, options, { newClaimId: randomUUID() });
}

/** Read the exact pending intent for native status reconciliation. */
export function readEditorialPagesSubmission(binding, options) {
  return reconcileEditorialPagesSubmission(binding, options);
}

/** Persist the native ID only after the caller proves the provider response belongs to this intent. */
export function bindEditorialPagesSubmission(binding, claimId, deploymentId, options) {
  if (!isPagesSubmissionClaimId(claimId)) throw new Error('Invalid Pages submission claim ID');
  if (!isNativePagesDeploymentId(deploymentId)) throw new Error('Invalid native Pages deployment ID');
  return reconcileEditorialPagesSubmission(binding, options, { claimId, deploymentId });
}

/**
 * Record authenticated native success while leaving the Pages intent unresolved for independent live verification.
 * @template Db
 * @param {Record<string, string>} binding
 * @param {string} claimId
 * @param {{ db: Db, token: string, signal?: AbortSignal, fetchStatus?: typeof fetch }} options
 */
export async function recordEditorialPagesNativeSuccess(binding, claimId, { db, token, signal, fetchStatus }) {
  if (!isPagesSubmissionClaimId(claimId)) throw new Error('Invalid Pages submission claim ID');
  const identity = exactPagesIntentIdentity(binding);
  // Gate the write on a recent observation. An admitted Firestore commit may take longer.
  const deadline = AbortSignal.timeout(PAGES_RECEIPT_WRITE_ADMISSION_MS);
  const operationSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const readClaim = (candidate, options) => reconcileEditorialPagesSubmission(candidate, options, { claimId });
  const observation = await observeEditorialPagesNativeStatus(identity, {
    db, token, fetchStatus, signal: operationSignal, readEditorialPagesSubmission: readClaim,
  });
  if (observation.status !== 'observed-succeeded' || operationSignal.aborted) return { status: 'held' };
  return reconcileEditorialPagesSubmission(identity, { db, signal: operationSignal }, {
    claimId, nativeSuccess: { deploymentId: observation.deploymentId, observedAtMs: Date.now() },
  });
}

async function reconcileEditorialPagesSubmission(
  binding, { db, signal }, { newClaimId, claimId, deploymentId, nativeSuccess } = {},
) {
  const identity = exactPagesIntentIdentity(binding);
  signal?.throwIfAborted();
  return db.runTransaction(async tx => {
    const ref = pageIntentRef(db);
    const snapshot = await tx.get(ref);
    signal?.throwIfAborted();
    const record = snapshot.exists ? snapshot.data() : null;
    const hasId = record && Object.hasOwn(record, 'deploymentId');
    const hasClaim = record && Object.hasOwn(record, 'claimId');
    const hasReceipt = record && Object.hasOwn(record, 'nativeSuccessObservedAtMs');
    const fields = [...PAGE_INTENT_RECORD_FIELDS];
    if (hasClaim) fields.push('claimId');
    if (hasId) fields.push('deploymentId');
    if (hasReceipt) fields.push('nativeSuccessObservedAtMs');
    if (!hasExactFields(record, fields) || record.schemaVersion !== 1 || record.state !== 'unresolved'
      || !Number.isSafeInteger(record.createdAtMs) || record.createdAtMs < 1
      || !hasExactFields(record.identity, PAGE_INTENT_FIELDS)
      || PAGE_INTENT_FIELDS.some(field => record.identity[field] !== identity[field])
      || (hasClaim && !isPagesSubmissionClaimId(record.claimId))
      || (hasId && !isNativePagesDeploymentId(record.deploymentId))
      || (hasReceipt && (!hasClaim || !hasId || !Number.isSafeInteger(record.nativeSuccessObservedAtMs)
        || record.nativeSuccessObservedAtMs < record.createdAtMs))) {
      throw new Error('No matching unresolved Pages intent');
    }
    if (newClaimId !== undefined && !hasClaim && !hasId) {
      tx.update(ref, { claimId: newClaimId });
      return { status: 'claimed-for-submission', claimId: newClaimId };
    }
    if (claimId !== undefined && (!hasClaim || record.claimId !== claimId)) {
      throw new Error('Pages submission claim does not match the unresolved intent');
    }
    if (hasId && deploymentId !== undefined && record.deploymentId !== deploymentId) {
      throw new Error('Pages intent already binds a different native deployment ID');
    }
    if (nativeSuccess) {
      if (!hasId || record.deploymentId !== nativeSuccess.deploymentId) {
        throw new Error('Observed native Pages deployment differs from the unresolved intent');
      }
      const observedAtMs = record.nativeSuccessObservedAtMs ?? nativeSuccess.observedAtMs;
      if (observedAtMs < record.createdAtMs) throw new Error('Native Pages observation predates the unresolved intent');
      if (!hasReceipt) tx.update(ref, { nativeSuccessObservedAtMs: observedAtMs });
      return { status: 'held-native-success', deploymentId: nativeSuccess.deploymentId, observedAtMs };
    }
    if (!hasId && deploymentId !== undefined) tx.update(ref, { deploymentId });
    const boundId = record.deploymentId ?? deploymentId;
    return boundId === undefined ? { status: 'held-unbound' } : { status: 'held-bound', deploymentId: boundId };
  });
}

/**
 * The promoter takes all existing editorial locale scopes atomically. A marker
 * writer takes its existing locale scope. Both callers must use this contract.
 * The mutation callback owns bounded transport and must stop on abort.
 */
export async function withEditorialGenerationFence({
  role, locale, buildId, previousBuildId, sourceSha,
}, {
  db, readGeneration, mutate, recoverInterrupted = undefined, signal = undefined, policy = 'skip', timeoutMs = 0,
  leaseMs = SHARD_WRITER_LOCK_DEFAULTS.leaseMs,
}) {
  signal?.throwIfAborted();
  const promotion = role === 'cdn';
  if (!(promotion ? locale === undefined : role === 'marker' && LOCALES.includes(locale))
    || !exactBuildId(buildId) || typeof sourceSha !== 'string' || sourceSha.length !== 40
    || !/^[a-f0-9]{40}$/u.test(sourceSha)
    || !Number.isSafeInteger(leaseMs) || leaseMs < SHARD_WRITER_LOCK_DEFAULTS.leaseMs
    || (previousBuildId !== undefined && (!promotion || !exactBuildId(previousBuildId) || previousBuildId > buildId))) {
    throw new Error('Invalid editorial generation fence binding');
  }

  const writerLocales = promotion ? LOCALES : [locale];
  const scopes = editorialScopes(writerLocales);
  const lease = await acquireShardWriterLeases(scopes, {
    db, policy, timeoutMs, signal, leaseMs, owner: `editorial:${role}:${buildId}:${sourceSha}:${randomUUID()}`,
  });
  if (!lease.acquired) return { status: 'busy', busy: lease.busy };

  const controller = new AbortController();
  const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let renewal;
  let renewalError;
  let release;
  function renew() {
    renewal ??= renewShardWriterLeases(lease).catch((error) => {
      renewalError = error;
      controller.abort(error);
      throw error;
    }).finally(() => { renewal = undefined; });
    return renewal;
  }
  const timer = setInterval(() => {
    if (!renewalError) renew().catch((error) => controller.abort(error));
  }, SHARD_WRITER_LOCK_DEFAULTS.heartbeatMs);
  timer.unref?.();

  const withOwnedTransaction = (apply) => {
    operationSignal.throwIfAborted();
    return runWithOwnedShardWriterLeaseTransaction(lease, async (tx, store, refs) => {
      await requireNoPagesIntent(tx, store);
      if (await hasPendingMarkerIntent(tx, store, writerLocales)) {
        throw new Error('Unresolved editorial marker intent fences this writer');
      }
      return apply(tx, store, refs);
    });
  };

  async function assertCurrent(expected, initial = false) {
    operationSignal.throwIfAborted();
    const observed = await readGeneration({ signal: operationSignal });
    const fresh = () => {
      const now = Date.now();
      return observed && Number.isSafeInteger(observed.observedAtMs)
        && observed.observedAtMs <= now && now - observed.observedAtMs <= MAX_MARKER_AGE_MS;
    };
    const exact = observed && exactBuildId(observed.buildId)
      && (expected === undefined ? observed.buildId <= buildId : observed.buildId === expected);
    let interrupted;
    if (!exact && initial && promotion && observed?.buildId === null && fresh() && recoverInterrupted) {
      interrupted = await recoverInterrupted({ signal: operationSignal, withOwnedTransaction });
    }
    if (!exact && !interrupted) throw new Error('Live CDN marker does not confirm the expected editorial generation');
    if (!fresh()) {
      throw new Error('Live CDN marker does not confirm the expected editorial generation');
    }
    // Renewal atomically checks every held owner and lease ID just before the
    // caller can mutate. The transport must use the returned abort signal.
    await renew();
    await withOwnedTransaction(() => undefined);
    operationSignal.throwIfAborted();
    if (!fresh()) throw new Error('CDN generation observation expired during the ownership check');
    return { buildId: observed.buildId, interrupted };
  }

  let operationFailure;
  try {
    await withOwnedTransaction(() => undefined);
    const admission = await assertCurrent(promotion ? previousBuildId : buildId, true);
    // An interrupted Pages recovery only uses the journal-backed marker
    // checkpoint. It must never start another asset publication.
    const beforeMutation = () => assertCurrent(admission.buildId);
    const value = await mutate({
      signal: operationSignal,
      beforeMutation,
      admission,
      assertGeneration: (expected) => assertCurrent(expected),
      ...(promotion && { withOwnedTransaction }),
    });
    await assertCurrent(buildId);
    return { status: 'applied', value };
  } catch (error) {
    operationFailure = error;
    throw error;
  } finally {
    clearInterval(timer);
    try {
      try {
        await renewal;
      } finally {
        release ??= releaseShardWriterLeases(lease);
        await release;
      }
    } catch (error) {
      if (operationFailure) throw new AggregateError([operationFailure, error], 'Editorial operation and lease cleanup failed');
      throw error;
    }
  }
}
