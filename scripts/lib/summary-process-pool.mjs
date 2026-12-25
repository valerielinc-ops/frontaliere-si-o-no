/**
 * Runs `task(item, index)` with at most `limit` in flight. After the first
 * failure nothing else starts and the returned promise rejects with it.
 */
export async function runBounded(items, limit, task) {
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        await task(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** A whole number from 1 to `max`; anything else is the default. */
export function parseProcessLimit(raw, fallback, max) {
  return /^[1-9]\d*$/.test(raw ?? '') ? Math.min(Number(raw), max) : fallback;
}
