/**
 * Diagnostic probe for React #185 on job detail pages (seen in GA4 with the
 * catching call site stripped): reports, once per mount, when `selectedJob`
 * changes identity more than CHURN_LIMIT times within CHURN_WINDOW_MS, and
 * which of its sources moved along with it. Refs only, so it never renders.
 */
import { useEffect, useRef } from 'react';
import { reportCaughtError } from '@/services/errorReporter';

export const CHURN_LIMIT = 50;
export const CHURN_WINDOW_MS = 5_000;

type SelectedJob = { id?: string; slug?: string } | null;

export function useSelectedJobChurnProbe(selectedJob: SelectedJob, jobs: unknown, unscopedJobs: unknown): void {
  const previousRef = useRef({ selectedJob, jobs, unscopedJobs });
  const changesRef = useRef<{ at: number; moved: boolean[] }[]>([]);
  const reportedRef = useRef(false);

  useEffect(() => {
    try {
      const previous = previousRef.current;
      previousRef.current = { selectedJob, jobs, unscopedJobs };
      if (reportedRef.current || previous.selectedJob === selectedJob) return;

      const now = Date.now();
      const changes = changesRef.current.filter((change) => now - change.at < CHURN_WINDOW_MS);
      changes.push({
        at: now,
        moved: [
          previous.jobs !== jobs,
          previous.unscopedJobs !== unscopedJobs,
          previous.selectedJob?.id !== selectedJob?.id,
          previous.selectedJob?.slug !== selectedJob?.slug,
        ],
      });
      changesRef.current = changes;
      if (changes.length <= CHURN_LIMIT) return;

      reportedRef.current = true;
      // Counts only (no ids or slugs), short enough for GA4's 100-char cap.
      const [jobsMoved, unscopedMoved, idMoved, slugMoved] = [0, 1, 2, 3].map(
        (source) => changes.filter((change) => change.moved[source]).length,
      );
      reportCaughtError(
        new Error(`selectedJob loop >${CHURN_LIMIT}/5s jobs=${jobsMoved} unscopedJobs=${unscopedMoved} id=${idMoved} slug=${slugMoved}`),
        'jobBoard.selectedJobChurn',
      );
    } catch {
      // A diagnostic must never break the page it observes.
    }
  }, [selectedJob, jobs, unscopedJobs]);
}
