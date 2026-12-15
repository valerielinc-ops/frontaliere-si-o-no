import React, { useEffect, useState } from 'react';
import { useTranslation } from '@/services/i18n';
import { getTermsLegalDocument, TERMS_DATA_USE_CONFIG_KEY } from '@/services/legal/terms';
import { LegalDocumentPage } from './LegalDocumentPage';

export const TermsOfService: React.FC = () => {
  const { locale } = useTranslation();
  const [remoteCopy, setRemoteCopy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import('@/services/firebase')
      .then(({ getPublicConfigValue }) => getPublicConfigValue(TERMS_DATA_USE_CONFIG_KEY))
      .then(copy => {
        if (!cancelled) setRemoteCopy(copy);
      })
      .catch(() => { /* The bundled legal copy remains available. */ });
    return () => { cancelled = true; };
  }, []);

  return <LegalDocumentPage document={getTermsLegalDocument(locale, remoteCopy)} locale={locale} />;
};
