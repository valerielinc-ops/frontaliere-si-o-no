import { GITHUB_API, getRepoConfig } from './githubProxy.js';
import { githubApiHeaders } from './githubApiHeaders.js';
import { readTrafficShadowConfig, trafficShadowSlot } from './lib/trafficShadowConfig.js';
import { isTrafficCollectionSlot, latestTrafficCollectionSlotAtOrBefore, toValidDate } from './lib/trafficCollectionCalendar.js';

export const TRAFFIC_SCHEDULER_WORKFLOW = 'traffic-scheduler.yml';
const DISPATCH_TIMEOUT_MS = 20_000;

// Il calendario vive in un modulo senza dipendenze perché lo riusa anche il
// controllo di freschezza (scripts/check-border-data-health.mjs), che gira senza
// `npm ci` e non può caricare firebase-admin.
export { isTrafficCollectionSlot };

export async function dispatchTrafficScheduler({
  scheduledAt,
  now = Date.now,
  readShadowConfig = readTrafficShadowConfig,
  fetchImpl = fetch,
  getRepoConfigImpl = getRepoConfig,
} = {}) {
  const slot = toValidDate(scheduledAt ?? now());
  if (!isTrafficCollectionSlot(slot)) {
    return { dispatched: false, reason: 'not_collection_slot', scheduledAt: slot.toISOString() };
  }

  const { pat, owner, repo } = await getRepoConfigImpl();
  if (!pat) throw new Error('github_pat_not_configured');

  const payload = { ref: 'main' };
  const dispatchTime = now();
  const nominal = scheduledAt != null && slot.getTime() <= dispatchTime
    ? latestTrafficCollectionSlotAtOrBefore(slot)
    : null;
  if (nominal) {
    const collectionSlot = nominal.toISOString();
    const inputs = { collection_slot_utc: collectionSlot };
    if (trafficShadowSlot(collectionSlot, dispatchTime)) {
      const shadow = await Promise.resolve().then(readShadowConfig).catch(() => null);
      if (shadow?.enabled === true && shadow.tileCap > 0 && trafficShadowSlot(collectionSlot, now())) {
        inputs.shadow_slot_utc = collectionSlot;
      }
    }
    payload.inputs = inputs;
  }

  const response = await fetchImpl(
    `${GITHUB_API}/repos/${owner}/${repo}/actions/workflows/${TRAFFIC_SCHEDULER_WORKFLOW}/dispatches`,
    {
      method: 'POST',
      headers: githubApiHeaders(pat, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`traffic_scheduler_dispatch_failed:${response.status}:${body.slice(0, 200)}`);
  }
  return { dispatched: true, scheduledAt: slot.toISOString(), status: response.status };
}
