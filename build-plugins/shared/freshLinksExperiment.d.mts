type RolloutPercent = 0 | 80 | 100;
type Environment = Record<string, string | undefined>;

export const FRESH_LINKS_SALT: 's1-fresh-2026-12';

export function linkBucket(id: string, salt: string): number;
export function freshLinksPercent(env?: Environment): RolloutPercent;
export function inFreshLinksGroup(id: string, percent: RolloutPercent): boolean;
export function isFreshLinksHoldout(id: string, percent: RolloutPercent): boolean;
