import { useState } from 'react';
import {
 calculateTicinoWithholdingEstimate,
 calculateTransitionalFrontierNet,
 type TicinoWithholdingEstimateInput,
} from '@/services/calculationService';
import { withOtherParentDefault } from '@/services/calculatorHousehold';
import { TI_TARIFF_MAX_CHILDREN } from '@/services/withholdingTariffTi';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { useTranslation } from '@/services/i18n';
import { REPLAY_PRIVATE_ATTRS, REPLAY_PRIVATE_CLASS } from '@/services/replayPrivacy';

import type { SimulationInputs } from '@/types';

const prefix = 'calc.ticinoWithholding.';
const inputClass = 'w-full rounded-lg border border-edge bg-surface px-3 py-2 text-body';

const yesNo = { yes: 'yes', no: 'no' };
const readBoolean = (value: string) => value === '' ? undefined : value === 'yes';

function Choice({ label, value, options, onChange }: {
 label: string;
 value: string;
 options: Readonly<Record<string, string>>;
 onChange: (value: string) => void;
}) {
 const { t } = useTranslation();
 return (
  <label className="grid gap-1 text-sm">
   <span>{label}</span>
   <select value={value} onChange={event => onChange(event.target.value)} className={inputClass}>
    <option value="">{t(prefix + 'choose')}</option>
    {Object.entries(options).map(([key, labelKey]) => (
     <option key={key} value={key}>{t(prefix + labelKey)}</option>
    ))}
   </select>
  </label>
 );
}

type ChildComparison = NonNullable<Extract<
 NonNullable<TicinoWithholdingEstimateInput['family']>, { kind: 'UNMARRIED' }
>['childIncomeComparisons']>[number];

const comparisons: Readonly<Record<string, ChildComparison>> = {
 notRequired: 'NOT_REQUIRED',
 higher: 'HIGHER',
 lower: 'LOWER',
 unknown: null,
};

export default function TicinoWithholdingPanel({ comparisonInputs }: { comparisonInputs?: SimulationInputs }) {
 const { t, locale } = useTranslation();
 const [year, setYear] = useState(() => defaultTicinoCalculatorTaxYear());
 const [subject, setSubject] = useState('');
 const [stableYear, setStableYear] = useState('');
 const [noChurchTax, setNoChurchTax] = useState('');
 const [residence, setResidence] = useState('');
 const [domicile, setDomicile] = useState('');
 const [returnFrequency, setReturnFrequency] = useState('');
 const [eligible, setEligible] = useState('');
 const [transitional, setTransitional] = useState('');
 const [confirmsCoveredEmployment, setConfirmsCoveredEmployment] = useState(false);
 const [monthlyTaxable, setMonthlyTaxable] = useState('');
 const [codeMethod, setCodeMethod] = useState('');
 const [payrollCode, setPayrollCode] = useState('');
 const [familyKind, setFamilyKind] = useState('');
 const [children, setChildren] = useState('');
 const [partnerIncome, setPartnerIncome] = useState('');
 const [cohabits, setCohabits] = useState('');
 const [childComparisons, setChildComparisons] = useState<string[]>([]);

 const needsTransitional = domicile === 'yes' && returnFrequency === 'daily' && eligible === 'yes';
 const internationalProfileComplete = domicile !== '' && returnFrequency !== '' && eligible !== ''
  && (!needsTransitional || transitional !== '');
 const profileComplete = residence === 'ch' || (residence === 'it' && internationalProfileComplete);
 const inScope = subject === 'yes' && stableYear === 'yes' && noChurchTax === 'yes';
 const qualifyingChildren = children === '' ? undefined : Number(children);
 const annualTaxableIncomeCHF = monthlyTaxable.trim() === '' ? undefined : Number(monthlyTaxable) * 12;
 const confirmedPayrollCode = payrollCode.trim() || undefined;

 const profile: TicinoWithholdingEstimateInput['profile'] = residence === 'ch'
  ? { subjectToSourceTax: true, residence: 'CH_DIMORANTE' }
  : {
    subjectToSourceTax: true,
    residence: 'IT',
    domicileInList1: readBoolean(domicile),
    returnFrequency: returnFrequency === 'daily' ? 'DAILY' : returnFrequency === 'weekly' ? 'WEEKLY' : undefined,
    eligibleCrossBorderStatus: readBoolean(eligible),
    verifiedTransitionalRight: needsTransitional ? readBoolean(transitional) : undefined,
   };

 const family: TicinoWithholdingEstimateInput['family'] = familyKind === 'married'
  ? { kind: 'MARRIED_OR_REGISTERED', qualifyingChildren, partnerHasQualifyingIncome: readBoolean(partnerIncome) }
  : familyKind === 'unmarried' ? {
    kind: 'UNMARRIED',
    qualifyingChildren,
    cohabitsWithPartner: readBoolean(cohabits),
    childIncomeComparisons: childComparisons.map(value => comparisons[value] ?? null),
   } : undefined;

 const estimate = inScope && profileComplete
  ? calculateTicinoWithholdingEstimate({
    year,
    profile,
    annualTaxableIncomeCHF,
    family: codeMethod === 'family' ? family : undefined,
    confirmedPayrollCode: codeMethod === 'payroll' ? confirmedPayrollCode : undefined,
   })
  : undefined;
 const showTransitionalNet = comparisonInputs && estimate?.status === 'estimated' && estimate.regime === 'OLD_FRONTIER';
 const projection = showTransitionalNet
  ? calculateTransitionalFrontierNet(withOtherParentDefault(comparisonInputs), estimate, annualTaxableIncomeCHF, confirmsCoveredEmployment)
  : undefined;
 const outsideScope = subject === 'no' || stableYear === 'no' || noChurchTax === 'no' || residence === 'other';
 const showPersonalData = inScope && profileComplete;
 const showChildren = codeMethod === 'family' && familyKind !== '';
 const showCohabitation = showChildren && familyKind === 'unmarried' && (qualifyingChildren ?? 0) > 0;
 const showChildComparisons = showCohabitation && cohabits === 'yes';
 const money = new Intl.NumberFormat(locale + '-CH', { style: 'currency', currency: 'CHF' });
 const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });

 function updateProfileField(setter: (value: string) => void, value: string) {
  if (setter === setDomicile || setter === setReturnFrequency || setter === setEligible) setTransitional('');
  setter(value);
  setPayrollCode('');
  setConfirmsCoveredEmployment(false);
 }

 return (
  <details className="rounded-xl border border-edge bg-surface-raised p-4">
   <summary className="cursor-pointer font-semibold text-accent">{t(prefix + 'title')}</summary>
   <div className={`mt-4 space-y-4 text-sm ${REPLAY_PRIVATE_CLASS}`} {...REPLAY_PRIVATE_ATTRS}>
    <p>{t(prefix + 'scope', { year: defaultTicinoCalculatorTaxYear() })}</p>
    <div className="grid gap-4 sm:grid-cols-2">
     <label className="grid gap-1">
      <span>{t(prefix + 'year')}</span>
      <select value={year} className={inputClass} onChange={event => {
       const next = Number(event.target.value);
       if (next === 2026 || next === 2027) {
        setYear(next);
        setPayrollCode('');
       }
      }}>
       <option value={2026}>2026</option>
       <option value={2027}>2027</option>
      </select>
     </label>
     <Choice label={t(prefix + 'subject')} value={subject} options={yesNo} onChange={value => updateProfileField(setSubject, value)} />
     {subject === 'yes' && (
      <Choice label={t(prefix + 'stableYear')} value={stableYear} options={yesNo} onChange={value => updateProfileField(setStableYear, value)} />
     )}
     {subject === 'yes' && stableYear === 'yes' && (
      <Choice label={t(prefix + 'noChurchTax')} value={noChurchTax} options={yesNo} onChange={value => updateProfileField(setNoChurchTax, value)} />
     )}
     {inScope && (
      <Choice label={t(prefix + 'residence')} value={residence} options={{ ch: 'ch', it: 'it', other: 'other' }} onChange={value => {
       updateProfileField(setResidence, value);
       setDomicile('');
       setReturnFrequency('');
       setEligible('');
       setTransitional('');
      }} />
     )}
     {inScope && residence === 'it' && (
      <>
       <Choice label={t(prefix + 'domicile')} value={domicile} options={yesNo} onChange={value => updateProfileField(setDomicile, value)} />
       <Choice label={t(prefix + 'return')} value={returnFrequency} options={{ daily: 'daily', weekly: 'weekly' }} onChange={value => updateProfileField(setReturnFrequency, value)} />
       <Choice label={t(prefix + 'eligible')} value={eligible} options={yesNo} onChange={value => updateProfileField(setEligible, value)} />
       {needsTransitional && (
        <Choice label={t(prefix + 'transitional')} value={transitional} options={yesNo} onChange={value => updateProfileField(setTransitional, value)} />
       )}
       {year === 2027 && <p className="sm:col-span-2">{t(prefix + 'substituteTax')}</p>}
      </>
     )}
     {showPersonalData && (
      <>
       <label className="grid gap-1">
        <span>{t(prefix + 'monthlyTaxable')}</span>
        <input className={inputClass} type="number" min="0" max="100000" step="0.01" value={monthlyTaxable} onChange={event => setMonthlyTaxable(event.target.value)} />
       </label>
       <Choice label={t(prefix + 'method')} value={codeMethod} options={{ family: 'family', payroll: 'payroll' }} onChange={value => {
        setCodeMethod(value);
        setPayrollCode('');
       }} />
       {codeMethod === 'payroll' && (
        <label className="grid gap-1">
         <span>{t(prefix + 'payrollCode')}</span>
         <input className={inputClass} value={payrollCode} autoComplete="off" spellCheck={false} onChange={event => setPayrollCode(event.target.value)} />
        </label>
       )}
       {codeMethod === 'family' && (
        <Choice label={t(prefix + 'familyKind')} value={familyKind} options={{ married: 'married', unmarried: 'unmarried' }} onChange={value => {
         setFamilyKind(value);
         setChildren('');
         setPartnerIncome('');
         setCohabits('');
         setChildComparisons([]);
        }} />
       )}
       {showChildren && (
        <label className="grid gap-1">
         <span>{t(prefix + 'children')}</span>
         <select className={inputClass} value={children} onChange={event => {
          setChildren(event.target.value);
          setChildComparisons([]);
         }}>
          <option value="">{t(prefix + 'choose')}</option>
          {Array.from({ length: TI_TARIFF_MAX_CHILDREN + 1 }, (_, count) => <option key={count}>{count}</option>)}
          <option value={TI_TARIFF_MAX_CHILDREN + 1}>{t(prefix + 'moreChildren')}</option>
         </select>
        </label>
       )}
       {codeMethod === 'family' && familyKind === 'married' && (
        <Choice label={t(prefix + 'partnerIncome')} value={partnerIncome} options={yesNo} onChange={setPartnerIncome} />
       )}
       {showCohabitation && (qualifyingChildren ?? 0) <= TI_TARIFF_MAX_CHILDREN && (
        <Choice label={t(prefix + 'cohabits')} value={cohabits} options={yesNo} onChange={value => {
         setCohabits(value);
         setChildComparisons([]);
        }} />
       )}
       {showChildComparisons && (qualifyingChildren ?? 0) <= TI_TARIFF_MAX_CHILDREN &&
        Array.from({ length: qualifyingChildren ?? 0 }, (_, index) => (
         <Choice
          key={index}
          label={t(prefix + 'comparison', { number: index + 1 })}
          value={childComparisons[index] ?? ''}
          options={{ notRequired: 'notRequired', higher: 'higher', lower: 'lower', unknown: 'unknown' }}
          onChange={value => setChildComparisons(previous => Array.from(
           { length: qualifyingChildren ?? 0 },
           (_, child) => child === index ? value : previous[child] ?? '',
          ))}
         />
        ))
       }
      </>
     )}
    </div>
    <div role="status">
     {estimate?.status === 'estimated'
      ? (
       <p className="font-semibold">{t(prefix + 'result', {
        year: estimate.year,
        code: estimate.code,
        monthly: money.format(estimate.annualWithholdingCHF / 12),
        annual: money.format(estimate.annualWithholdingCHF),
       })}</p>
      )
      : <p>{t(prefix + (outsideScope ? 'outside-scope' : estimate?.status ?? 'incomplete'))}</p>}
    </div>
    {showTransitionalNet && (
     <section className="space-y-3 border-t border-edge pt-4">
      <h3 className="font-semibold">{t(prefix + 'netTitle')}</h3>
      <p>{t(prefix + 'netEligibility')}</p>
      <label className="flex items-start gap-2">
       <input type="checkbox" className="mt-1" checked={confirmsCoveredEmployment}
        onChange={event => setConfirmsCoveredEmployment(event.target.checked)} />
       {t(prefix + 'netConfirm')}
      </label>
      {confirmsCoveredEmployment && (projection
       ? <TransitionalNet projection={projection} formatCHF={money.format} formatEUR={euro.format} />
       : <p aria-live="polite">{t(prefix + 'netMismatch')}</p>)}
     </section>
    )}
   </div>
  </details>
 );
}

function TransitionalNet({ projection, formatCHF, formatEUR }: {
 projection: NonNullable<ReturnType<typeof calculateTransitionalFrontierNet>>;
 formatCHF: (amount: number) => string;
 formatEUR: (amount: number) => string;
}) {
 const { t } = useTranslation();
 const { year, comparison: { itResident, chResident, exchangeRate } } = projection;
 const projections = [
  { label: t(prefix + 'netItaly', { year }), annual: itResident.netIncomeAnnual, monthly: itResident.netIncomeMonthly },
  { label: t(prefix + 'netSwiss', { year }), annual: chResident.netIncomeAnnual, monthly: chResident.netIncomeMonthly },
 ];
 const min = Math.min(0, ...projections.map(row => row.annual));
 const max = Math.max(1, ...projections.map(row => row.annual));
 const amounts = (chf: number) => `${formatCHF(chf)} / ${formatEUR(chf * exchangeRate)}`;

 return (
  <div className="space-y-3" aria-live="polite">
   <p>{t(prefix + 'netQualification')}</p>
   <ul className="space-y-2">
    {projections.map(({ label, annual, monthly }) => (
     <li key={label}>
      <p className="font-medium">{label}</p>
      <p>{t(prefix + 'netAmounts', { annual: amounts(annual), monthly: amounts(monthly) })}</p>
      <meter className="w-full" min={min} max={max} value={annual} aria-hidden="true" />
     </li>
    ))}
   </ul>
   <details>
    <summary className="cursor-pointer">{t(prefix + 'netBreakdown')}</summary>
    <dl className="mt-2 space-y-1">
     {itResident.breakdown.filter(row => row.label !== 'calc.netAnnualIncome').map(row => (
      <div key={row.label} className="flex flex-wrap justify-between gap-x-4">
       <dt>{row.label === 'calc.ssnHealthTax' ? t(prefix + 'netHealthEstimate') : t(row.label)}</dt>
       <dd>{amounts(row.amount)}</dd>
      </div>
     ))}
    </dl>
   </details>
  </div>
 );
}
