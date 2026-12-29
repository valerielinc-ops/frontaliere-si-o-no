import {
  APPLICATION_CONCIERGE_SERVICES_COLLECTION,
  serviceIsActive,
} from './applicationConciergeConstants.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';

export const ASSISTED_APPLICATION_AFTER_SEND_FLAG = 'ASSISTED_APPLICATION_AFTER_SEND';

/** Missing Remote Config or an unrecognized value keeps the after-send offer off. */
export async function assistedApplicationAfterSendIsEnabled(readConfig = getRemoteConfigValue) {
  try {
    return String(await readConfig(ASSISTED_APPLICATION_AFTER_SEND_FLAG) || '').trim().toLowerCase() === 'on';
  } catch {
    return false;
  }
}

/**
 * Verify the signed order owner has no currently paid concierge service.
 * A missing user, unreadable collection, or failed query hides the offer.
 */
export async function applicationConciergeOfferAvailable({ db, order, nowMs = Date.now() } = {}) {
  const userId = String(order?.userId || '').trim();
  if (!db?.collection || !userId || order?.billingMode === 'application_concierge') return false;
  try {
    const snapshot = await db.collection(APPLICATION_CONCIERGE_SERVICES_COLLECTION)
      .where('userId', '==', userId).get();
    const docs = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
    if (!snapshot || !Array.isArray(snapshot.docs)) return false;
    const hasActiveService = docs.some((doc) => {
      const service = doc?.data?.() || {};
      return service.userId === userId && serviceIsActive(service, nowMs);
    });
    return !hasActiveService;
  } catch {
    return false;
  }
}
