/**
 * listend-v1: what closes a job list, the multiplex of today (`control`) or a
 * display unit (`display`), on phones and desktops alike (unlike nav-v1, no
 * phone filter). No list end waits for Remote Config: the arm is asked for when
 * the job board mounts and the first list end of the document takes what is
 * known then. Off, not answered yet, invalid or no display unit = the multiplex
 * and nobody enrolled.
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

export const resolveJobListEndArm = (input: AdExperimentInput): JobListEndArm | null =>
  resolveAdExperimentArm(JOBLIST_END_EXPERIMENT_ID, JOBLIST_END_ARMS, input);

/** The arm Remote Config has given so far; null = none (yet). */
let ready: JobListEndArm | null = null;
let loading: Promise<void> | null = null;
/** Fixed by the first list end of the document: a later answer never swaps a unit nor tags anyone. */
let served: JobListEndArm | null | undefined;
let tagged = false;

const isEligible = (): boolean => Boolean(AD_SLOTS.JOBLIST_END_DISPLAY.slot)
  && typeof window !== 'undefined'
  && !hasActiveReaderNoAdsEntitlement()
  && !isLikelyBot();

/** Ask for the arm ahead of the list end, once per document. Tags nobody: nothing was seen yet. */
export function prepareJobListEndArm(): Promise<void> {
  if (!isEligible()) return Promise.resolve();
  loading ??= readAdExperimentArm(JOBLIST_END_RC_KEYS, resolveJobListEndArm)
    .then((arm) => { ready = arm; })
    .catch(() => {});
  return loading;
}

/** The arm a list end renders now (null = the multiplex, not enrolled). Never waits. */
export function takeJobListEndArm(): JobListEndArm | null {
  if (!isEligible()) return null;
  if (served === undefined) served = ready;
  return served;
}

/** Tag the arm a list end has rendered. `ad_exp` holds one value: a visitor enrolled in nav-v1 keeps that one. */
export async function tagJobListEndArm(arm: JobListEndArm): Promise<void> {
  if (tagged) return;
  tagged = true;
  if (await loadNavArm()) return;
  const { Analytics } = await import('./analytics');
  Analytics.setAdExperiment(`${JOBLIST_END_EXPERIMENT_ID}:${arm}`);
}

export function resetJobListEndExperimentForTests(): void {
  ready = null;
  loading = null;
  served = undefined;
  tagged = false;
}
