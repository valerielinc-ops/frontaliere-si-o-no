import React, { useEffect, useState } from 'react';
import { resilientImport } from '@/services/resilientImport';
import { useTranslation } from '@/services/i18n';
import type { SimulationInputs, SimulationResult } from '@/types';

/** Interruttore Remote Config: spento finche' non lo si accende (vedi services/firebase). */
export const SET_ASIDE_FLAG = 'CALCULATOR_SET_ASIDE_ENABLED';

/**
 * Acconti IRPEF delle persone fisiche: dovuti se l'imposta dell'anno prima supera
 * 51,65 euro, pari al 100%; sotto 257,52 euro in un'unica rata al 30 novembre,
 * altrimenti 40% al 30 giugno (con il saldo) e 60% al 30 novembre. Agenzia delle
 * Entrate, scheda aggiornata al 30/09/2026:
 */
const PAYMENT_RULES_URL = 'https://www.agenziaentrate.gov.it/portale/schede/pagamenti/imposte-sui-redditi/cosa-imposte-sui-redditi';
const ADVANCE_MINIMUM_EUR = 51.65;
const TWO_INSTALMENTS_FROM_EUR = 257.52;

/**
 * Quanto del netto in busta va tenuto per l'imposta italiana, e quanto esce nel
 * primo anno di versamento: il saldo dell'anno prima insieme agli acconti
 * dell'anno in corso (le addizionali stanno nel saldo, gli acconti sono sulla
 * sola IRPEF). `null` se non c'e' imposta italiana da versare.
 */
export function setAsidePlan(result: SimulationResult) {
  const details = result.itResident.details.irpefDetails;
  const payslipCHF = result.itResident.swissNetIncomeMonthlyCHF;
  const taxEUR = details?.finalNetTaxEUR ?? 0;
  if (!details || payslipCHF === undefined || !(taxEUR > 0)) return null;

  const monthlyCHF = taxEUR / result.exchangeRate / (result.monthsBasis || 12);
  const irpefEUR = Math.max(0, taxEUR - details.addizionaliEUR);
  const split = irpefEUR >= TWO_INSTALMENTS_FROM_EUR;
  return {
    payslipCHF,
    realCHF: payslipCHF - monthlyCHF,
    monthlyCHF,
    monthlyEUR: monthlyCHF * result.exchangeRate,
    juneEUR: taxEUR + (split ? irpefEUR * 0.4 : 0),
    novemberEUR: split ? irpefEUR * 0.6 : irpefEUR > ADVANCE_MINIMUM_EUR ? irpefEUR : 0,
  };
}

const format = (value: number) => Math.round(value).toLocaleString('it-IT');

export default function SetAsideCard({ result, inputs }: { result: SimulationResult; inputs: SimulationInputs }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { getConfigValue } = await resilientImport(() => import('@/services/firebase'), (m) => typeof m.getConfigValue === 'function');
        const value = await getConfigValue(SET_ASIDE_FLAG);
        if (!cancelled) setEnabled(value === 'true');
      } catch { /* Remote Config unavailable: the card stays off */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const plan = enabled && inputs.frontierWorkerType === 'NEW' ? setAsidePlan(result) : null;
  if (!plan) return null;

  return (
    <div data-testid="set-aside-card" className="mb-8 rounded-2xl border border-warning-border bg-warning-subtle p-4 space-y-3">
      <h4 className="text-sm font-bold text-strong">{t('setAside.title')}</h4>
      <dl className="space-y-1.5 text-sm">
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-subtle">{t('results.swissPayslipNet')}</dt>
          <dd className="font-bold text-strong tabular-nums">CHF {format(plan.payslipCHF)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-subtle">{t('setAside.monthly')}</dt>
          <dd className="font-bold text-danger tabular-nums">CHF {format(plan.monthlyCHF)} ≈ € {format(plan.monthlyEUR)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-subtle">{t('setAside.real')}</dt>
          <dd className="font-bold text-success tabular-nums">CHF {format(plan.realCHF)}</dd>
        </div>
      </dl>
      <p className="text-xs leading-relaxed text-body">{t('setAside.when')}</p>
      <p className="text-xs leading-relaxed text-body">
        {t(plan.novemberEUR > 0 ? 'setAside.firstYear' : 'setAside.firstYearBalanceOnly', { june: format(plan.juneEUR), november: format(plan.novemberEUR) })}
      </p>
      <p className="text-xs text-subtle">
        {t('setAside.estimate')}{' '}
        <a href={PAYMENT_RULES_URL} target="_blank" rel="noopener noreferrer" className="text-link underline">{t('setAside.source')}</a>
      </p>
    </div>
  );
}
