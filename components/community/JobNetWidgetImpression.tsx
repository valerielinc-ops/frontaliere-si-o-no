import type { ReactNode } from 'react';
import { useCaptureImpression } from '@/hooks/useCaptureImpression';
import { Analytics } from '@/services/analytics';

/**
 * Counts `job_net_widget_impression` when the net-salary box is on screen, once
 * per ad. The box is mounted in several layout slots (some hidden by CSS), so
 * each slot observes its own node and the shared claim dedupes them.
 */
export default function JobNetWidgetImpression({ jobId, jobKey, children }: {
  jobId: string;
  /** Identity of the ad when the crawler ships no id. */
  jobKey: string;
  children: ReactNode;
}) {
  const ref = useCaptureImpression({
    page: 'job_net_widget',
    section: 'job_detail',
    variant: 'view',
    ctaId: `job_net_widget.job_detail.view.${jobKey}`,
    emit: () => Analytics.trackJobNetWidgetImpression(jobId),
  });
  return <div ref={ref}>{children}</div>;
}
