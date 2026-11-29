import {
  parseQuarantinePairs,
  quarantinedPairForUrl,
  QUARANTINE_ENV,
} from '../../../scripts/lib/section-origin-quarantine.mjs';

/**
 * Skip reason when `path` is served by a shard the publisher proved absent for
 * this run (SECTION_ORIGIN_QUARANTINE), else `''`. Outside a quarantined
 * publish the variable is empty and every live assertion runs unchanged.
 */
export function originQuarantineReason(path: string): string {
  const pair = quarantinedPairForUrl(path, parseQuarantinePairs(process.env[QUARANTINE_ENV]));
  return pair ? `ORIGIN QUARANTINE: ${pair} has no origin — ${path} NOT validated` : '';
}
