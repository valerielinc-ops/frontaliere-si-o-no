#!/usr/bin/env node
import { getFirestoreDb } from './lib/firestore-admin.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { loadPrivateSocialNativeInsights, updatePrivateSocialNativeInsights } from './lib/social-native-insights-store.mjs';
import {
  TIKTOK_PUBLIC_COUNTERS_FLAG,
  collectPublicTikTokCounters,
  mergePublicTikTokCounters,
  publicTikTokWeeklyPanel,
} from './lib/tiktok-public-counters.mjs';

export async function runPublicTikTokCounters({ dryRun, env = process.env, db, fetchImpl, now = () => new Date() }) {
  if (!dryRun && env[TIKTOK_PUBLIC_COUNTERS_FLAG] !== 'true') return { status: 'off' };
  const firestore = db ?? await getFirestoreDb();
  const existing = await loadPrivateSocialNativeInsights(firestore, { asOf: now() });
  const { additions, candidates, profileIds, failures } = await collectPublicTikTokCounters(
    existing.tiktokStudioSnapshots ?? [], { fetchImpl, now },
  );
  const asOf = now();
  const counters = mergePublicTikTokCounters(existing.tiktokPublicCounters ?? [], additions, asOf.getTime());
  if (!dryRun && additions.length) {
    await updatePrivateSocialNativeInsights(firestore, (current) => ({
      ...current,
      tiktokPublicCounters: mergePublicTikTokCounters(current.tiktokPublicCounters ?? [], additions, asOf.getTime()),
    }), { updatedAt: asOf });
  }
  const panel = publicTikTokWeeklyPanel({ counters, studio: existing.tiktokStudioSnapshots, asOf });
  return {
    status: dryRun ? 'dry' : 'collected', candidates, profileIds, failures,
    measurements: additions.length,
    eligibleKnown: panel.eligible, measuredViews: panel.measuredViews, censoredViews: panel.censoredViews,
    denominatorScope: panel.denominatorScope, observedAgeHours: panel.observedAgeHours,
  };
}

if (isInvokedDirectly(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((arg) => arg !== '--dry-run')) throw new Error('expected optional --dry-run');
  const result = await runPublicTikTokCounters({ dryRun: args.includes('--dry-run') });
  console.log(JSON.stringify(result));
}
