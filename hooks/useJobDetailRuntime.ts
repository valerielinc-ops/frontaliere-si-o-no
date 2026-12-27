import { useEffect, useState } from 'react';
import { resilientImport } from '@/services/resilientImport';

type JobDetailRuntime = typeof import('@/services/jobs/jobDetailRuntime');

let loaded: JobDetailRuntime | null = null;
let loading: Promise<JobDetailRuntime> | null = null;

/** Starts the download ahead of the render that needs it. A failed load is tried again by the next call. */
export function loadJobDetailRuntime(): Promise<JobDetailRuntime> {
  loading ??= resilientImport(() => import('@/services/jobs/jobDetailRuntime'), (m) => typeof m.buildDetailJobPosting === 'function')
    .then((m) => (loaded = m), (error) => { loading = null; throw error; });
  return loading;
}

/** How long the side column of an ad stays unpainted waiting for postal code and crossings. */
export const PLACE_FACTS_MAX_WAIT_MS = 2500;

/**
 * `viewKey` names the ad on screen, or is null when none needs the file.
 * `runtime` is null until the file is here; `pending` is true while the ad still waits for it.
 * `placeRuntime` feeds the side column: it stays null on an ad whose wait ran out, so a late
 * file cannot grow cards the reader already sees.
 */
export function useJobDetailRuntime(viewKey: string | null): {
  runtime: JobDetailRuntime | null;
  placeRuntime: JobDetailRuntime | null;
  pending: boolean;
} {
  const enabled = viewKey !== null;
  const [settled, setSettled] = useState<{ runtime: JobDetailRuntime | null; failed: boolean }>(
    () => ({ runtime: loaded, failed: false }),
  );
  useEffect(() => {
    if (!enabled || settled.runtime) return;
    let alive = true;
    loadJobDetailRuntime().then(
      (runtime) => { if (alive) setSettled({ runtime, failed: false }); },
      () => { if (alive) setSettled({ runtime: null, failed: true }); },
    );
    return () => { alive = false; };
  }, [enabled, settled.runtime]);
  // The module value covers a load that ended before this component asked for it.
  const runtime = settled.runtime ?? loaded;
  const [lateView, setLateView] = useState<string | null>(null);
  const late = lateView !== null && lateView === viewKey;
  // Another ad on screen: the wait that ran out was the previous one's.
  if (lateView !== null && !late) setLateView(null);
  const pending = enabled && !runtime && !settled.failed && !late;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setLateView(viewKey), PLACE_FACTS_MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pending, viewKey]);
  return { runtime, placeRuntime: late ? null : runtime, pending };
}
