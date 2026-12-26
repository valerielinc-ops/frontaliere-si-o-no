import React from 'react';
import { useTranslation } from '@/services/i18n';
import type { SimulationResult } from '@/types';

const formatChf = (value: number) => Math.round(value).toLocaleString('it-IT');

/**
 * La ritenuta 2027 accanto al netto. Prima del 1° gennaio annuncia il cambio,
 * dopo lo spiega: l'anno del risultato dice da che parte si guarda. Mostra solo
 * il lato svizzero, il solo certo.
 */
export default function TaxYearNotice({ result, className = '' }: { result: SimulationResult; className?: string }) {
  const { t } = useTranslation();
  const byYear = result.sourceTaxByYearCHF;
  if (!byYear) return null;
  const difference = Math.round(byYear[2027]) - Math.round(byYear[2026]);
  if (difference === 0) return null;
  const when = result.ticinoWithholdingTaxYear === 2026 ? 'Next' : 'Current';
  const params = {
    tax: formatChf(byYear[2027]),
    diff: `${difference > 0 ? '+' : '−'}CHF ${formatChf(Math.abs(difference))}`,
  };

  return (
    <div data-testid="tax-year-notice" className={`rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-relaxed ${className}`}>
      <p className="font-bold text-strong">{t(when === 'Next' ? 'calc.taxYear.next' : 'calc.taxYear.current', params)}</p>
      <p className="text-subtle">{t(when === 'Next' ? 'calc.taxYear.creditNext' : 'calc.taxYear.creditCurrent')}</p>
    </div>
  );
}
