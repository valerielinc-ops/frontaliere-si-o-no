import React from 'react';
import { useLocale } from '@/services/i18n';
import { tables2027Notice } from '@/services/fisco/tables2027Notice';
import type { TicinoWithholdingTaxYear } from '@/services/ticinoTariffYear';

export default function Tables2027Notice({ calculatorYear }: { calculatorYear?: TicinoWithholdingTaxYear }) {
 const [locale] = useLocale();
 const notice = tables2027Notice(locale, calculatorYear);

 return (
 <p className="text-sm text-body" data-tables-2027-notice>
 {notice.effective}{' '}
 <a href={notice.href} className="font-semibold text-link underline">{notice.label}</a>
 {notice.transition && <> {notice.transition}</>}
 </p>
 );
}
