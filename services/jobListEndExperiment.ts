/**
 * listend-v1: what closes a job list, the multiplex of today (`control`) or a
 * display unit (`display`). Off, not answered in time, invalid or no display
 * unit yet = the multiplex and nobody enrolled. Same rules as nav-v1.
 */

import { AD_SLOTS } from './adsenseSlots';
import { isLikelyBot } from './botPatterns';
import { loadNavArm, readAdExperimentArm, resolveAdExperimentArm, type AdExperimentInput } from './navExperiment';
import { hasActiveReaderNoAdsEntitlement } from './readerEntitlement';

export const JOBLIST_END_EXPERIMENT_ID = 'listend-v1';
export const JOBLIST_END_RC_KEYS = Object.freeze({
  enabled: 'ADS_JOBLIST_END_EXPERIMENT_ENABLED',
  arms: 'ADS_JOBLIST_END_EXPERIMENT_ARMS',
  force: 'ADS_JOBLIST_END_EXPERIMENT_FORCE',
});
export type JobListEndArm = 'control' | 'display';
const JOBLIST_END_ARMS: readonly JobListEndArm[] = ['control', 'display'];
/** The ad waits for the arm: a config that never answers must not leave the list without one. */
export const JOBLIST_END_ARM_DEADLINE_MS = 3000;

export const resolveJobListEndArm = (input: AdExperimentInput): JobListEndArm | null =>
  resolveAdExperimentArm(JOBLIST_END_EXPERIMENT_ID, JOBLIST_END_ARMS, input);

/** Settled once per document: a late answer never swaps a unit already on screen. */
let decided: JobListEndArm | null | undefined;
let loading: Promise<JobListEndArm | null> | null = null;

/** The arm if nothing has to be asked (null = not enrolled), undefined while it is unknown. */
export function peekJobListEndArm(): JobListEndArm | null | undefined {
  if (decided !== undefined) return decided;
  const eligible = Boolean(AD_SLOTS.JOBLIST_END_DISPLAY.slot)
    && typeof window !== 'undefined'
    && !hasActiveReaderNoAdsEntitlement()
    && !isLikelyBot();
  return eligible ? undefined : null;
}

/** `ad_exp` holds one value: a visitor enrolled in nav-v1 keeps that one. */
async function tagArm(arm: JobListEndArm): Promise<void> {
  if (await loadNavArm()) return;
  const { Analytics } = await import('./analytics');
  Analytics.setAdExperiment(`${JOBLIST_END_EXPERIMENT_ID}:${arm}`);
}

async function readArmInTime(): Promise<JobListEndArm | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, JOBLIST_END_ARM_DEADLINE_MS, null);
  });
  try {
    return await Promise.race([readAdExperimentArm(JOBLIST_END_RC_KEYS, resolveJobListEndArm), deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve the arm once per document and tag it. */
export function loadJobListEndArm(): Promise<JobListEndArm | null> {
  const known = peekJobListEndArm();
  if (known !== undefined) return Promise.resolve(known);
  loading ??= readArmInTime().then((arm) => {
    decided = arm;
    if (arm) void tagArm(arm).catch(() => {});
    return arm;
  });
  return loading;
}

export function resetJobListEndExperimentForTests(): void {
  decided = undefined;
  loading = null;
}
