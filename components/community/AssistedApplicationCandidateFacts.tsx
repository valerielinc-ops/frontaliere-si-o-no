import TextLimitHint from '@/components/shared/TextLimitHint';
import { useTranslation } from '@/services/i18n';
// permitLabels.js, not permitStatus.js: the browser bundle must not carry its lookbehind regexes.
import { PERMIT_STATUSES, permitOptions } from '@/functions/src/lib/permitLabels.js';

/**
 * Asked with the CV (owner decision 2026-11-09): the work permit, the passport
 * and the nationality are the candidate's to say, so they are asked once here
 * and never again on the application forms (functions/src/assistedApplicationPlatformDefaults.js).
 * Since 2026-11-10 also the two legal facts nobody may deduce for them: an entry
 * in the criminal record and one in the debt-enforcement or bankruptcy register.
 * All five are required, so a new order is never held by a portal that asks them.
 */
export interface CandidateFacts {
  workPermit?: string;
  passport?: string;
  nationality?: string;
  criminalRecord?: string;
  debtRecord?: string;
  noticePeriod?: string;
  salaryExpectation?: string;
}

export const CANDIDATE_PASSPORTS = ['swiss', 'eu_efta', 'other'] as const;
export const CANDIDATE_NOTICE_PERIODS = ['immediate', '1_month', '2_months', '3_months'] as const;
/** The answers of the two legal facts, as stored (sanitizeCandidateFacts, firestore.rules). */
export const CANDIDATE_LEGAL_ANSWERS = ['no', 'yes'] as const;

/** As stored (sanitizeCandidateFacts, firestore.rules). The fields count, they never cut. */
const MAX_NATIONALITY = 80;
const MAX_SALARY = 40;

const legalAnswer = (value: unknown) => (CANDIDATE_LEGAL_ANSWERS as readonly string[]).includes(String(value || ''));

/** A text longer than what can be stored: saving would lose the rest of it. */
export const candidateFactsTooLong = (facts: CandidateFacts) => String(facts.nationality || '').trim().length > MAX_NATIONALITY
  || String(facts.salaryExpectation || '').trim().length > MAX_SALARY;

export function candidateFactsComplete(facts: CandidateFacts) {
  return !candidateFactsTooLong(facts)
    && PERMIT_STATUSES.includes(String(facts.workPermit || ''))
    && (CANDIDATE_PASSPORTS as readonly string[]).includes(String(facts.passport || ''))
    && String(facts.nationality || '').trim().length > 0
    && legalAnswer(facts.criminalRecord)
    && legalAnswer(facts.debtRecord);
}

export function cleanCandidateFacts(facts: CandidateFacts): CandidateFacts {
  const notice = String(facts.noticePeriod || '');
  const salary = String(facts.salaryExpectation || '').trim();
  return {
    workPermit: String(facts.workPermit || ''),
    passport: String(facts.passport || ''),
    nationality: String(facts.nationality || '').trim(),
    criminalRecord: String(facts.criminalRecord || ''),
    debtRecord: String(facts.debtRecord || ''),
    ...((CANDIDATE_NOTICE_PERIODS as readonly string[]).includes(notice) ? { noticePeriod: notice } : {}),
    ...(salary ? { salaryExpectation: salary } : {}),
  };
}

const PASSPORT_LABELS = {
  swiss: 'jobBoard.assisted.passport.swiss',
  eu_efta: 'jobBoard.assisted.passport.eu_efta',
  other: 'jobBoard.assisted.passport.other',
} as const;

const LEGAL_ANSWER_LABELS = {
  no: 'jobBoard.assisted.legalRecord.no',
  yes: 'jobBoard.assisted.legalRecord.yes',
} as const;

const LEGAL_FACTS = [
  { key: 'criminalRecord', label: 'jobBoard.assisted.criminalRecord' },
  { key: 'debtRecord', label: 'jobBoard.assisted.debtRecord' },
] as const;

export function AssistedApplicationCandidateFacts({ value, onChange, locale, disabled = false }: {
  value: CandidateFacts;
  onChange: (value: CandidateFacts) => void;
  locale: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const fieldClass = 'mt-1 w-full rounded-lg border border-edge bg-surface px-3 py-2.5 text-sm text-heading';
  const permitLabels = permitOptions(locale);
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium text-body">{t('jobBoard.assisted.candidateFactsTitle')}</legend>
      <p className="text-xs text-subtle">{t('jobBoard.assisted.candidateFactsHint')}</p>
      <label className="block text-sm font-medium text-body">
        {t('jobBoard.assisted.workPermit')}
        <select value={value.workPermit || ''} onChange={(event) => onChange({ ...value, workPermit: event.target.value })} className={fieldClass} required>
          <option value="">—</option>
          {PERMIT_STATUSES.map((status: string, index: number) => <option key={status} value={status}>{permitLabels[index]}</option>)}
        </select>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium text-body">
          {t('jobBoard.assisted.passport')}
          <select value={value.passport || ''} onChange={(event) => onChange({ ...value, passport: event.target.value })} className={fieldClass} required>
            <option value="">—</option>
            {CANDIDATE_PASSPORTS.map((passport) => <option key={passport} value={passport}>{t(PASSPORT_LABELS[passport])}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium text-body">
          {t('jobBoard.assisted.nationality')}
          <input value={value.nationality || ''} onChange={(event) => onChange({ ...value, nationality: event.target.value })} placeholder={t('jobBoard.assisted.nationalityPlaceholder')} className={fieldClass} autoComplete="off" required />
          <TextLimitHint length={String(value.nationality || '').trim().length} max={MAX_NATIONALITY} />
        </label>
      </div>
      <p className="text-xs text-subtle">{t('jobBoard.assisted.legalRecordsHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {LEGAL_FACTS.map(({ key, label }) => (
          <label key={key} className="text-sm font-medium text-body">
            {t(label)}
            <select value={value[key] || ''} onChange={(event) => onChange({ ...value, [key]: event.target.value })} className={fieldClass} required>
              <option value="">—</option>
              {CANDIDATE_LEGAL_ANSWERS.map((answer) => <option key={answer} value={answer}>{t(LEGAL_ANSWER_LABELS[answer])}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium text-body">
          {t('jobBoard.assisted.noticePeriod')}
          <select value={value.noticePeriod || ''} onChange={(event) => onChange({ ...value, noticePeriod: event.target.value })} className={fieldClass}>
            <option value="">—</option>
            {CANDIDATE_NOTICE_PERIODS.map((period) => <option key={period} value={period}>{t(`jobBoard.assisted.noticePeriod.${period}`)}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium text-body">
          {t('jobBoard.assisted.salaryExpectation')}
          <input value={value.salaryExpectation || ''} onChange={(event) => onChange({ ...value, salaryExpectation: event.target.value })} placeholder={t('jobBoard.assisted.salaryExpectationPlaceholder')} className={fieldClass} autoComplete="off" />
          <TextLimitHint length={String(value.salaryExpectation || '').trim().length} max={MAX_SALARY} />
        </label>
      </div>
    </fieldset>
  );
}
