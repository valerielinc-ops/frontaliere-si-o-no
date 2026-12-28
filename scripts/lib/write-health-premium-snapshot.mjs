import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { writeJsonAtomic } from './atomic-write-json.mjs';

function readPrevious(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The first path is the canonical annual snapshot. Keep its timestamp and
 * serialization when the BAG data is unchanged, but still refresh every
 * mirror: a retry must promote current aliases or repair a missing mirror.
 */
export function writeHealthPremiumSnapshot([annual, ...mirrors], snapshot) {
  const previous = readPrevious(annual);
  let output = snapshot;
  if (Number.isFinite(Date.parse(previous?.fetchedAt))) {
    const { fetchedAt, ...data } = snapshot;
    const { fetchedAt: previousTimestamp, ...previousData } = previous;
    if (isDeepStrictEqual(data, previousData)) output = previous;
  }
  for (const file of [annual, ...mirrors]) writeJsonAtomic(file, output);
}
