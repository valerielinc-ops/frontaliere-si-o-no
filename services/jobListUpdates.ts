/**
 * Functional state updates of the job board's lists.
 *
 * While a transition is pending on a list (the full catalogue commit), React
 * keeps the updates queued after it and applies them again at every render, on
 * the list before the transition and on the one with it. An update that builds a
 * new array each time hands every render a different list: the effects that read
 * it set state, that renders again, and the page loops.
 */

/** `compute`, giving the same result object for the same starting list. */
export function stableListUpdate<T>(compute: (list: T[]) => T[]): (list: T[]) => T[] {
  // One result per starting list: the two bases alternate, so the last one alone is not enough.
  const results = new WeakMap<T[], T[]>();
  return (list) => {
    const known = results.get(list);
    if (known) return known;
    const next = compute(list);
    results.set(list, next);
    return next;
  };
}

/** The list with `detail` written over the job `jobId`; the list itself when that changes nothing. */
export function withJobDetail<T extends { id: string }>(list: T[], jobId: string, detail: Partial<T>): T[] {
  const fields = Object.keys(detail) as (keyof T)[];
  let changed = false;
  const next = list.map((job) => {
    if (job.id !== jobId || fields.every((field) => Object.is(job[field], detail[field]))) return job;
    changed = true;
    return { ...job, ...detail };
  });
  return changed ? next : list;
}
