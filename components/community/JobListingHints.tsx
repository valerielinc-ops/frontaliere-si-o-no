import { useEffect, useState } from 'react';
import { t, type Locale } from '@/services/i18n';
import { isOutsideOldRegimeCantons, jobComparatorHref, OLD_REGIME_GUIDE_PATHS } from '@/services/jobFiscalLinks';
import { extractJobPostingFacts, jobLanguageLabel } from '@/services/jobPostingFacts';

/** Remote Config switch for the posting facts; off until the jobgate-v7 readout. */
export const JOB_GATE_FACTS_KEY = 'JOB_GATE_FACTS';

interface JobListingHintsProps {
  readonly job: Parameters<typeof jobComparatorHref>[0] & Parameters<typeof extractJobPostingFacts>[0];
  readonly locale: Locale;
  /** Above the sign-in form: the whole block waits for the switch. */
  readonly beforeSignIn?: boolean;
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

/**
 * Extra lines under a job's data. Signed in, the comparator link and the
 * old-regime notice always show and the posting facts follow the switch. Before
 * sign-in nothing shows while the switch is off: jobgate-v7 is being measured on
 * that view, and an exit next to the form would change what it measures.
 */
export default function JobListingHints({ job, locale, beforeSignIn = false }: JobListingHintsProps) {
  const factsEnabled = useJobGateFacts();
  const hidden = beforeSignIn && !factsEnabled;
  const comparatorHref = hidden ? null : jobComparatorHref(job, locale);
  const facts = factsEnabled ? extractJobPostingFacts(job) : null;
  const factLines = facts ? [
    facts.workload && t('jobBoard.facts.workload', { value: facts.workload }),
    facts.languages.length > 0 && t('jobBoard.facts.languages', {
      value: facts.languages.map(({ code, level }) => `${jobLanguageLabel(code, locale)} ${level}`).join(', '),
    }),
    facts.experienceYears && t('jobBoard.facts.experience', { years: String(facts.experienceYears) }),
  ].filter(Boolean) as string[] : [];
  const oldRegimeNotice = !hidden && isOutsideOldRegimeCantons(job.canton);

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
