import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  CRAWLER_GENERATION_RELAY_GRANT_COLLECTION,
  CRAWLER_GENERATION_RELAY_GRANT_TTL_MS,
  createCrawlerGenerationRelayGrant,
  crawlerGenerationRelayGrantId,
} from '../../functions/src/crawlerGenerationRelayGrant.js';

const FIRESTORE_PROJECT_ID = 'frontaliere-ticino';
const FIRESTORE_APP_NAME = 'crawler-generation-relay-grant-publisher';
const GRANT_IDENTITY_FIELDS = Object.freeze([
  'schemaVersion', 'repository', 'workflow', 'workflowFile', 'workflowRef', 'event',
  'ref', 'sha', 'runId', 'runAttempt', 'group', 'generationToken', 'siteRepository',
]);

function timestampMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  return NaN;
}

function getGrantStore() {
  const app = getApps().find((candidate) => candidate.name === FIRESTORE_APP_NAME)
    || initializeApp({
      credential: applicationDefault(),
      projectId: FIRESTORE_PROJECT_ID,
    }, FIRESTORE_APP_NAME);
  return getFirestore(app);
}

/**
 * Publish a grant only after the dispatcher has verified the exact Actions run.
 * Existing matching grants make retries idempotent; conflicting identities fail closed.
 */
export function createCrawlerGenerationRelayGrantPublisher({
  db = null,
  now = () => Date.now(),
} = {}) {
  return async function publishCrawlerGenerationRelayGrant(identity) {
    const nowMs = Number(now());
    if (!Number.isFinite(nowMs)) throw new TypeError('Invalid grant publisher clock');
    const grant = createCrawlerGenerationRelayGrant({ ...identity, now: nowMs });
    const grantId = crawlerGenerationRelayGrantId(grant);
    const grantRef = (db || getGrantStore())
      .collection(CRAWLER_GENERATION_RELAY_GRANT_COLLECTION)
      .doc(grantId);

    try {
      await grantRef.create(grant);
      return { status: 'created', grantId, expiresAt: new Date(nowMs + CRAWLER_GENERATION_RELAY_GRANT_TTL_MS).toISOString() };
    } catch (error) {
      if (error?.code !== 6 && error?.code !== 'already-exists') throw error;
      const snapshot = await grantRef.get();
      const existing = snapshot.exists ? snapshot.data() : null;
      const sameIdentity = existing && GRANT_IDENTITY_FIELDS.every((field) => existing[field] === grant[field]);
      if (!sameIdentity || timestampMs(existing.expiresAt) <= nowMs) {
        throw new Error('crawler_generation_relay_grant_conflict');
      }
      return {
        status: 'existing',
        grantId,
        expiresAt: new Date(timestampMs(existing.expiresAt)).toISOString(),
      };
    }
  };
}
