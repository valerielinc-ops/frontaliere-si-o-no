import { randomUUID } from 'node:crypto';
import { LOCALES } from '../ci/locale-publish-provenance.mjs';
import {
  acquireShardWriterLeases, releaseShardWriterLeases, renewShardWriterLeases,
  runWithOwnedShardWriterLeaseTransaction, SHARD_WRITER_LOCK_DEFAULTS,
} from './shard-writer-lease.mjs';

const SECTION = 'articolisvizzera';
const BUILD_ID = /^[0-9]{13}$/u;
const MAX_MARKER_AGE_MS = 30_000;

function exactBuildId(value) {
  return typeof value === 'string' && value.length === 13 && BUILD_ID.test(value);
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

  const scopes = (promotion ? LOCALES : [locale]).map((language) => ({ section: SECTION, locale: language }));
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
    return runWithOwnedShardWriterLeaseTransaction(lease, apply);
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
    operationSignal.throwIfAborted();
    if (!fresh()) throw new Error('CDN generation observation expired during the ownership check');
    return { buildId: observed.buildId, interrupted };
  }

  let operationFailure;
  try {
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
