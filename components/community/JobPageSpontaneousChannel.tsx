import { Suspense } from 'react';
import { lazyRetry } from '@/services/lazyRetry';
import { rawCompanySlug } from '@/build-plugins/shared/companyProfileSlug.mjs';

const SpontaneousChannelsSection = lazyRetry(() => import('@/components/community/SpontaneousChannelsSection'));

interface JobPageSpontaneousChannelProps {
  /** Employer of the ad, as the ad names it. */
  company?: string | null;
  companyKey?: string | null;
  /** Job board listing that opens the application form of the channel. */
  boardPath: string;
}

/**
 * The employer's way in for a spontaneous application, on the page of an ad that is no longer open (JobExpiredView,
 * JobOrphanView). It says nothing about the ad: the ad stays closed, and the card emits no `JobPosting`.
 *
 * Both views place it after `#job-auth-gate` (owner's rule of 23/12/2026: nothing above the gate).
 */
export default function JobPageSpontaneousChannel({ company, companyKey = null, boardPath }: JobPageSpontaneousChannelProps) {
  if (!company) return null;
  return (
    <Suspense fallback={null}>
      <SpontaneousChannelsSection
        mode="company"
        company={company}
        companyKey={companyKey}
        // A crawler key can cover several employers: the channel must also carry this employer's own name.
        companySlug={rawCompanySlug(company)}
        offerAvailable={false}
        boardPath={boardPath}
      />
    </Suspense>
  );
}
