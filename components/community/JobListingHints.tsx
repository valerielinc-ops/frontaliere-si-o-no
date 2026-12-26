import { useEffect, useState } from 'react';
import { t, type Locale } from '@/services/i18n';
import { isOutsideOldRegimeCantons, jobComparatorHref, OLD_REGIME_GUIDE_PATHS } from '@/services/jobFiscalLinks';
import { extractJobPostingFacts, jobLanguageLabel } from '@/services/jobPostingFacts';

/** Remote Config switch for the posting facts; off until the jobgate-v7 readout. */
export const JOB_GATE_FACTS_KEY = 'JOB_GATE_FACTS';

interface JobListingHintsProps {
  readonly job: Parameters<typeof jobComparatorHref>[0] & Parameters<typeof extractJobPostingFacts>[0];
  readonly locale: Locale;
}

function useJobGateFacts(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    import('@/services/firebase')
      .then(({ getConfigValue }) => getConfigValue(JOB_GATE_FACTS_KEY))
      .then((value) => { if (active) setEnabled(value === 'true'); })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  return enabled;
}

/** Extra lines under a job's data, the same before and after sign-in. */
export default function JobListingHints({ job, locale }: JobListingHintsProps) {
  const comparatorHref = jobComparatorHref(job, locale);
  const factsEnabled = useJobGateFacts();
  const facts = factsEnabled ? extractJobPostingFacts(job) : null;
  const factLines = facts ? [
    facts.workload && t('jobBoard.facts.workload', { value: facts.workload }),
    facts.languages.length > 0 && t('jobBoard.facts.languages', {
      value: facts.languages.map(({ code, level }) => `${jobLanguageLabel(code, locale)} ${level}`).join(', '),
    }),
    facts.experienceYears && t('jobBoard.facts.experience', { years: String(facts.experienceYears) }),
  ].filter(Boolean) as string[] : [];
  const oldRegimeNotice = isOutsideOldRegimeCantons(job.canton);

  if (!comparatorHref && factLines.length === 0 && !oldRegimeNotice) return null;
  return (
    <div className="mt-2 space-y-1 text-xs sm:text-sm text-subtle" data-testid="job-listing-hints">
      {factLines.length > 0 && <p data-testid="job-listing-facts">{factLines.join(' · ')}</p>}
      {comparatorHref && (
        <a href={comparatorHref} rel="nofollow" className="inline-flex min-h-[44px] items-center text-accent underline underline-offset-2">
          {t('jobBoard.worthIt')}
        </a>
      )}
      {oldRegimeNotice && (
        <p data-testid="job-old-regime-notice">
          {t('jobBoard.oldRegime.notice')}{' '}
          <a href={OLD_REGIME_GUIDE_PATHS[locale]} className="text-accent underline underline-offset-2">
            {t('jobBoard.oldRegime.link')}
          </a>
        </p>
      )}
    </div>
  );
}
