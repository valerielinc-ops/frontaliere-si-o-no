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

/** `runtime` is null until the file is here; `pending` is true while it is still coming. */
export function useJobDetailRuntime(enabled: boolean): { runtime: JobDetailRuntime | null; pending: boolean } {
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
  return { runtime, pending: enabled && !runtime && !settled.failed };
}
