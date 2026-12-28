// The salt is shared across the site build and notification runs so an offer
// keeps its fresh-links cohort throughout the experiment.
export const FRESH_LINKS_SALT = 's1-fresh-2026-12';
export const ROTATION_LINKS_SALT = 's1-rotation-2026-12';
export const NOTIFY_SALT = 's1-notify-2026-12';

// Callers pass stableJobId(job). This hash only assigns experiment buckets.
export function linkBucket(id, salt) {
  const key = `${salt}|${id}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) % 100;
}

function rolloutPercent(raw) {
  const value = String(raw ?? '').trim();
  if (value === '80') return 80;
  if (value === '100') return 100;
  return 0;
}

export function freshLinksPercent(env = globalThis.process?.env ?? {}) {
  return rolloutPercent(env.JOB_FRESH_LINKS_PERCENT);
}

function rotationRolloutPercent(raw) {
  const value = String(raw ?? '').trim();
  if (value === '33') return 33;
  if (value === '60') return 60;
  if (value === '80') return 80;
  if (value === '100') return 100;
  return 0;
}

export function rotationLinksPercent(env = globalThis.process?.env ?? {}) {
  return rotationRolloutPercent(env.JOB_ROTATION_LINKS_PERCENT);
}

export function inFreshLinksGroup(id, percent) {
  return !!id && linkBucket(id, FRESH_LINKS_SALT) < percent;
}

export function inRotationLinksGroup(id, percent) {
  return !!id && linkBucket(id, ROTATION_LINKS_SALT) < percent;
}

export function isFreshLinksHoldout(id, percent) {
  return percent === 80 && !!id && linkBucket(id, FRESH_LINKS_SALT) >= 80;
}
