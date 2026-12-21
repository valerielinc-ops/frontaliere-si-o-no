import { computeProviderBudgetDecision } from '../../functions/src/trafficProviderMesh.js';

export const TRAFFIC_SHADOW_LEASE_MS = 120_000;
const TILE_QUOTA_DOCUMENT = 'trafficProviderQuota-tomtom-tile-orbis-v1';
const SLOT_COLLECTION = 'trafficShadowPilotSlots';

export function makeTrafficShadowLedger(db, slot, now = Date.now) {
  const slotRef = db.collection(SLOT_COLLECTION).doc(slot);
  const quotaRef = db.collection('meta').doc(TILE_QUOTA_DOCUMENT);

  return {
    async slotUnits(owner) {
      const slotState = (await slotRef.get()).data();
      if (slotState?.owner !== owner || slotState.leaseUntil <= now()) return null;
      return Object.keys(slotState.tiles ?? {}).length;
    },

    claimSlot(owner) {
      return db.runTransaction(async (tx) => {
        const existing = (await tx.get(slotRef)).data();
        const time = now();
        if (existing?.leaseUntil > time) return false;
        tx.set(slotRef, { owner, leaseUntil: time + TRAFFIC_SHADOW_LEASE_MS }, { merge: true });
        return true;
      });
    },

    reserveTile(owner, key, budget) {
      return db.runTransaction(async (tx) => {
        const slotState = (await tx.get(slotRef)).data();
        const time = now();
        if (slotState?.owner !== owner || slotState.leaseUntil <= time) return 'lease-expired';
        const markers = slotState.tiles ?? {};
        if (Object.hasOwn(markers, key)) return 'interrupted';

        const period = new Date(time).toISOString().slice(0, 7);
        // A slot in the previous month cannot charge a new period under stale account evidence.
        if (period !== slot.slice(0, 7)) return 'expired-period';
        const stored = (await tx.get(quotaRef)).data() ?? {};
        const result = computeProviderBudgetDecision({
          storedPeriod: stored.period, storedCount: stored.count, period, callsThisRun: 1, budget,
        });
        if (!result.allowed) return 'quota-exhausted';

        tx.set(quotaRef, { period, count: result.count });
        tx.update(slotRef, { tiles: { ...markers, [key]: time } });
        return 'reserved';
      });
    },
  };
}
