import { canonicalJson } from './canonical-json-digest.mjs';

const OID = /^[0-9a-f]{40}$/u;
const GENERATION = /^[0-9]{13}$/u;
const COLLECTION = 'ciEditorialCdnTransitions';
const DOCUMENT = 'frontaliere-cdn-main';
const KEYS = ['sourceRunId', 'sourceAttempt', 'sourceSha', 'publisherRunId', 'publisherAttempt', 'publisherSha', 'buildId'];

function requireProof(value, message) {
  if (!value) throw new Error(message);
}

const commit = (value) => typeof value === 'string' && value.length === 40 && OID.test(value);
const generation = (value) => typeof value === 'string' && value.length === 13 && GENERATION.test(value);
const id = (value) => Number.isSafeInteger(value) && value > 0;

function exactAttempt(binding) {
  requireProof(binding && commit(binding.sourceSha) && commit(binding.publisherSha) && generation(binding.buildId)
    && [binding.sourceRunId, binding.sourceAttempt, binding.publisherRunId, binding.publisherAttempt].every(id),
  'Invalid exact CDN promotion attempt');
  return Object.fromEntries(KEYS.map((key) => [key, binding[key]]));
}

/**
 * Same-attempt Pages recovery. Run inside the four-lease generation fence.
 * Remote observations must be direct authenticated Git branch/tree reads,
 * not a cached Pages marker. Only the publisher may supply its pinned OID
 * before each mutating Git send.
 */
export function createEditorialPagesCdnTransition(binding, withOwnedTransaction, target = undefined) {
  const attempt = exactAttempt(binding);
  const exact = (record) => record && record.target === target && canonicalJson(record.attempt) === canonicalJson(attempt);
  const transact = (apply) => withOwnedTransaction(async (tx, db) => {
    const ref = db.collection(COLLECTION).doc(DOCUMENT);
    const snapshot = await tx.get(ref);
    return apply(tx, ref, snapshot.exists ? snapshot.data() : null);
  });

  return {
    prepareAssets({ oldTip, proposedTip, previousBuildId }) {
      requireProof(commit(oldTip) && commit(proposedTip) && oldTip !== proposedTip
        && generation(previousBuildId) && previousBuildId <= attempt.buildId, 'Invalid Pages asset proposal');
      const record = { attempt, ...(target && { target }), state: 'open', oldTip, assetTip: proposedTip, previousBuildId, markerTip: null };
      return transact((tx, ref, prior) => {
        if (prior?.state === 'open') {
          requireProof(canonicalJson(prior) === canonicalJson(record), 'A different exact Pages transition already owns the incomplete CDN state');
          return prior;
        }
        requireProof(!prior || (prior.state === 'complete' && generation(prior.attempt.buildId)
          && prior.attempt.buildId === previousBuildId && prior.attempt.buildId < attempt.buildId),
        'Stable Pages generation does not authorize a new CDN transition');
        tx.set(ref, record);
        return record;
      });
    },

    readRecovery({ tip, marker }, liveBuildId) {
      requireProof(commit(tip), 'Missing authenticated Pages Git tip');
      return transact((_tx, _ref, record) => {
        if (record?.state === 'open') {
          requireProof(exact(record), 'Incomplete Pages marker does not belong to this exact CDN attempt');
          if (tip === record.oldTip && marker === record.previousBuildId && liveBuildId === record.previousBuildId) {
            return { ...record, resume: 'asset-intent' };
          }
          if (tip === record.assetTip && marker === null && [null, record.previousBuildId].includes(liveBuildId)) {
            return { ...record, resume: 'asset-pushed' };
          }
          if (tip === record.markerTip && marker === attempt.buildId
            && [null, record.previousBuildId, attempt.buildId].includes(liveBuildId)) {
            return { ...record, resume: 'marker-pushed' };
          }
          throw new Error('Incomplete Pages marker does not match the exact CDN attempt intent');
        }
        requireProof(liveBuildId !== null, 'Incomplete Pages marker does not belong to this exact CDN attempt');
        return null;
      });
    },

    readInterrupted(observation) {
      return this.readRecovery(observation, null);
    },

    readPendingMarker({ tip, marker }) {
      return transact((_tx, _ref, record) => {
        requireProof(exact(record) && record.state === 'open' && commit(tip) && tip === record.markerTip
          && marker === attempt.buildId, 'Pages marker is not the authenticated pending exact commit');
        return record;
      });
    },

    readCompleted({ tip, marker, liveBuildId }) {
      return transact((_tx, _ref, record) => {
        requireProof(exact(record) && record.state === 'complete' && commit(tip) && tip === record.markerTip
          && marker === attempt.buildId && liveBuildId === attempt.buildId,
        'Live CDN generation is not a completed transition of this exact attempt');
        return record;
      });
    },

    prepareMarker({ assetTip, proposedTip }) {
      requireProof(commit(assetTip) && commit(proposedTip) && assetTip !== proposedTip, 'Invalid Pages marker proposal');
      return transact((tx, ref, record) => {
        requireProof(exact(record) && record.state === 'open' && record.assetTip === assetTip
          && (record.markerTip === null || record.markerTip === proposedTip), 'Pages marker proposal conflicts with durable intent');
        tx.set(ref, { ...record, markerTip: proposedTip });
      });
    },

    finish({ tip, marker, liveBuildId }) {
      return transact((tx, ref, record) => {
        requireProof(exact(record) && commit(tip) && tip === record.markerTip
          && marker === attempt.buildId && liveBuildId === attempt.buildId,
        'Cannot finish Pages CDN transition without exact Git and public marker readback');
        if (record.state !== 'complete') tx.set(ref, { ...record, state: 'complete' });
      });
    },
  };
}
