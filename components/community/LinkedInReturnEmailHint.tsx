import { t } from '@/services/i18n';

export function LinkedInReturnEmailHint({ visible }: { visible: boolean }) {
 if (!visible) return null;

 return (
  <p role="status" className="text-sm text-muted">
   {t('jobBoard.linkedinReturnEmailHint')}
  </p>
 );
}
