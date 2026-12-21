import { getRemoteConfig } from 'firebase-admin/remote-config';
import { isTrafficCollectionSlot } from './trafficCollectionCalendar.js';

export const SHADOW_PILOT_FLAG = 'TRAFFIC_SHADOW_PILOT_ENABLED';
export const SHADOW_TILE_ACCOUNT = 'TRAFFIC_SHADOW_PILOT_TILE_ACCOUNT';
export const SHADOW_SLOT_MAX_AGE_MS = 20 * 60_000;
const RC_READ_TIMEOUT_MS = 3_000;
const TILE_LOCAL_MONTHLY_CAP = 180_000;

export function trafficShadowSlot(value, now = Date.now()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00(?:\.000)?Z$/.test(value)) {
    return null;
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !(now >= time && now - time < SHADOW_SLOT_MAX_AGE_MS)) return null;
  const canonical = new Date(time).toISOString();
  if (canonical.replace('.000Z', 'Z') !== value.replace('.000Z', 'Z') || !isTrafficCollectionSlot(time)) {
    return null;
  }
  return canonical;
}

/**
 * Account evidence belongs to one billing period and expires independently of
 * the slot. sharedUnits covers billing outside this pilot ledger, including
 * conservative headroom for usages not yet visible in provider analytics.
 */
export function effectiveShadowTileCap(value, now = Date.now()) {
  try {
    const account = JSON.parse(value);
    const period = new Date(now).toISOString().slice(0, 7);
    if (account.period !== period || !(Date.parse(account.validUntil) > now)) return 0;
    const { freeUnits, sharedUnits } = account;
    if (![freeUnits, sharedUnits].every((units) => Number.isSafeInteger(units) && units >= 0)) return 0;
    return Math.max(0, Math.min(TILE_LOCAL_MONTHLY_CAP, Math.floor(freeUnits * 0.9) - sharedUnits));
  } catch {
    return 0;
  }
}

export async function readTrafficShadowConfig({
  now = Date.now,
  getFreshTemplate = () => getRemoteConfig().getServerTemplate({
    defaultConfig: { [SHADOW_PILOT_FLAG]: false, [SHADOW_TILE_ACCOUNT]: '' },
  }),
} = {}) {
  let timer;
  try {
    const template = await Promise.race([
      getFreshTemplate(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('shadow-config-timeout')), RC_READ_TIMEOUT_MS);
      }),
    ]);
    const config = template.evaluate();
    if (config.getString(SHADOW_PILOT_FLAG) !== 'true') return { enabled: false, tileCap: 0 };
    return { enabled: true, tileCap: effectiveShadowTileCap(config.getString(SHADOW_TILE_ACCOUNT), now()) };
  } catch {
    return { enabled: false, tileCap: 0 };
  } finally {
    clearTimeout(timer);
  }
}
