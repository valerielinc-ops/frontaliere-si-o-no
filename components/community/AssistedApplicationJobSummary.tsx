import { Fragment, useMemo } from 'react';
import { Banknote, BriefcaseBusiness, CalendarDays, Clock, Languages, MapPin } from 'lucide-react';
import { useLocale, useTranslation } from '@/services/i18n';
import { extractAskedLanguages, extractJobPostingFacts, jobLanguageLabel } from '@/services/jobPostingFacts';
import type { AssistedApplicationJobDetails } from '@/services/assistedApplicationExperiment';

/**
 * The ad at a glance next to the payment: only facts the posting states, never its text. Whoever gets here has
 * just read the ad; a fact that is missing is left out instead of reading «not listed».
 */
export default function AssistedApplicationJobSummary({
  jobTitle,
  companyName,
  details,
  shortOnPhone,
}: {
  jobTitle: string;
  companyName: string;
  details: AssistedApplicationJobDetails;
  /** On a phone keep to two lines under the title, so that the prices stay in view. */
  shortOnPhone: boolean;
}) {
  const { t } = useTranslation();
  const [locale] = useLocale();
  const { workload, experienceYears, languages } = useMemo(() => ({
    ...extractJobPostingFacts({ title: jobTitle, description: details.description }),
    languages: extractAskedLanguages(details.description),
  }), [details.description, jobTitle]);
  const contract = [details.contract, workload].filter(Boolean).join(' · ');
  const facts = ([
    ['jobBoard.assisted.jobLocation', MapPin, details.location],
    ['jobBoard.assisted.jobSalary', Banknote, details.salary],
    ['jobBoard.assisted.jobContract', BriefcaseBusiness, contract],
    ['jobBoard.assisted.jobLanguages', Languages, languages
      .map(({ code, level }) => [jobLanguageLabel(code, locale), level].filter(Boolean).join(' ')).join(', ')],
    ['jobBoard.assisted.jobExperience', Clock, experienceYears
      ? t('jobBoard.assisted.jobExperienceYears', { years: String(experienceYears) }) : null],
    ['jobBoard.assisted.jobPosted', CalendarDays, details.posted],
  ] as const).filter(([, , value]) => Boolean(value));

  return (
    <>
      <h3 className="font-display text-base font-semibold leading-tight text-heading sm:text-lg">{jobTitle}</h3>
      <p className={'mt-1 text-xs font-medium text-subtle sm:text-sm' + (shortOnPhone ? ' hidden md:block' : '')}>{companyName}</p>
      {shortOnPhone && (
        <div className="mt-0.5 break-words text-xs md:hidden" data-testid="assisted-application-job-summary">
          <p className="font-medium text-subtle">{[companyName, details.location].filter(Boolean).join(' · ')}</p>
          {(details.salary || contract) && (
            <p className="mt-0.5 font-semibold text-body">
              {[details.salary, details.contract, workload].filter(Boolean).map((part, index) => (
                <Fragment key={part}>
                  {index > 0 && ' · '}
                  <span className="inline-block">{part}</span>
                </Fragment>
              ))}
            </p>
          )}
        </div>
      )}
      {facts.length > 0 && (
        <dl
          className={'mt-3 grid-cols-2 gap-x-3 gap-y-3' + (shortOnPhone ? ' hidden md:grid' : ' grid')}
          data-testid="assisted-application-job-facts"
        >
          {facts.map(([labelKey, Icon, value]) => (
            <div key={labelKey} className="flex min-w-0 items-start gap-2">
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <div className="min-w-0">
                <dt className="text-xs font-medium text-subtle">{t(labelKey)}</dt>
                <dd className="mt-0.5 break-words text-sm font-semibold leading-snug text-heading">{value}</dd>
              </div>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
