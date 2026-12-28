export type FreshLinksRolloutPercent = 0 | 80 | 100;
export type RotationLinksRolloutPercent = 0 | 33 | 60 | 80 | 100;
type Environment = Record<string, string | undefined>;

export const FRESH_LINKS_SALT: 's1-fresh-2026-12';
export const ROTATION_LINKS_SALT: 's1-rotation-2026-12';

export function linkBucket(id: string, salt: string): number;
export function freshLinksPercent(env?: Environment): FreshLinksRolloutPercent;
export function rotationLinksPercent(env?: Environment): RotationLinksRolloutPercent;
export function inFreshLinksGroup(id: string, percent: FreshLinksRolloutPercent): boolean;
export function inRotationLinksGroup(id: string, percent: RotationLinksRolloutPercent): boolean;
export function isFreshLinksHoldout(id: string, percent: FreshLinksRolloutPercent): boolean;
