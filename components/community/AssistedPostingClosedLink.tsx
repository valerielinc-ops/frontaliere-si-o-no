import { useTranslation } from '@/services/i18n';
import { buildPath } from '@/services/router';

/** The server's answer in place of a payment form when the ad is closed (functions/src/assistedApplicationSaleCheck.js). */
export const POSTING_CLOSED_CODE = 'job_unavailable';
/** «The employer closed the ad, nothing was charged». */
export const POSTING_CLOSED_MESSAGE_KEY = 'jobBoard.assisted.paymentJobUnavailable';

/** Next to that message, and to no other error, the way to the open ads. */
export function AssistedPostingClosedLink({ message, className = 'ml-2 font-semibold underline' }: {
  message: string | null | undefined;
  className?: string;
}) {
  const { t, locale } = useTranslation();
  if (!message || message !== t(POSTING_CLOSED_MESSAGE_KEY)) return null;
  return (
    <a href={buildPath({ activeTab: 'job-board' }, locale)} className={className} data-testid="assisted-posting-closed-link">
      {t('jobBoard.backToList')}
    </a>
  );
}
