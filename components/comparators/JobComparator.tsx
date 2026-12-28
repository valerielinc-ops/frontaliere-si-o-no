import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_INPUTS } from '@/constants';
import { profileToSimInputs, type UserProfileData } from '@/components/pages/UserProfile';
import { ToolTitle } from '@/components/shared/StaticPageFrame';
import { Analytics } from '@/services/analytics';
import { CANTON_CODES } from '@/services/cantonList';
import { useExchangeRate } from '@/services/exchangeRateService';
import { useTranslation } from '@/services/i18n';
import { lazyRetry } from '@/services/lazyRetry';
import { compareJob, MAX_OFFER_SALARY, readOfferPrefill, type ComparedJob, type OfferTaxProfile } from '@/services/offerComparison';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { withHeadlineYear } from '@/services/seo/tariffYearTitle';
import { TI_TARIFF_MAX_CHILDREN } from '@/services/withholdingTariffTi';
import carFuel from '@/services/transportCarFuel';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
const control = 'block w-full min-w-0 min-h-12 rounded-lg border border-edge bg-surface-alt px-2 text-base text-strong focus-visible:ring-2 focus-visible:ring-accent';
const button = 'min-h-12 rounded-lg border border-edge px-3 text-accent focus-visible:ring-2 focus-visible:ring-accent';

type JobDraft = Omit<ComparedJob, 'salary'> & { salary: number | null };

const newOffer: JobDraft = {
  country: 'CH', canton: 'TI', company: '', salary: null,
  distanceKm: 0, travelMinutes: 0, remoteDays: 0, tollsEUR: 0, parking: 0, dailyMeal: 0, monthlyBenefits: 0,
};

function initialTaxProfile(userProfile?: UserProfileData | null): OfferTaxProfile {
  const prefill = userProfile ? profileToSimInputs(userProfile) : {};
  return {
    age: prefill.age ?? DEFAULT_INPUTS.age,
    children: prefill.children ?? DEFAULT_INPUTS.children,
    spouseWorks: prefill.spouseWorks ?? DEFAULT_INPUTS.spouseWorks,
    maritalStatus: prefill.maritalStatus === 'MARRIED' ? 'MARRIED' : DEFAULT_INPUTS.maritalStatus,
    frontierWorkerType: prefill.frontierWorkerType ?? DEFAULT_INPUTS.frontierWorkerType,
    distanceZone: prefill.distanceZone ?? DEFAULT_INPUTS.distanceZone,
    itAddizionaleRate: DEFAULT_INPUTS.itAddizionaleRate,
  };
}

function initialCurrentJob(userProfile?: UserProfileData | null): JobDraft & { salaryCountry: JobDraft['country'] } {
  const swiss = userProfile?.frontaliereType === 'permit-g' || userProfile?.frontaliereType === 'permit-b';
  const grossSalary = userProfile?.grossSalary?.trim();
  const salary = Number(grossSalary);
  return { ...newOffer, country: swiss ? 'CH' : 'IT', salaryCountry: swiss ? 'CH' : 'IT', salary: grossSalary && salary >= 0 && salary <= MAX_OFFER_SALARY ? salary : null };
}

function NumberField({ label, value, onChange, min = 0, max = MAX_OFFER_SALARY, step = 'any' }: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number | 'any';
}) {
  const id = useId();
  return <div className="min-w-0">
    <label htmlFor={id} className="block text-sm text-body">{label}</label>
    <input id={id} name={id} className={control} type="number" inputMode={step === 1 ? 'numeric' : 'decimal'}
      min={min} max={max} step={step} value={value ?? ''}
      onChange={event => {
        const number = event.target.valueAsNumber;
        onChange(Number.isFinite(number) ? Math.min(max, Math.max(0, step === 1 ? Math.trunc(number) : number)) : null);
      }} onBlur={() => { if (value !== null && value < min) onChange(min); }} />
  </div>;
}

export default function JobComparator({ userProfile }: { userProfile?: UserProfileData | null }) {
  const { t, locale } = useTranslation();
  const { rate } = useExchangeRate();
  const groupId = useId();
  const [personal, setPersonal] = useState(() => initialTaxProfile(userProfile));
  const [today, setToday] = useState(() => initialCurrentJob(userProfile));
  const hasEdited = useRef(false);
  useEffect(() => {
    if (!userProfile || hasEdited.current) return;
    setPersonal(initialTaxProfile(userProfile));
    setToday(initialCurrentJob(userProfile));
  }, [userProfile]);
  const [offers, setOffers] = useState(() => [{
    ...newOffer,
    ...(typeof window === 'undefined' ? {} : readOfferPrefill(window.location.search, window.location.hash)),
    id: 1,
  }]);
  const [activeId, setActiveId] = useState(1);
  const [litres, setLitres] = useState(6.5);
  const [fuel, setFuel] = useState<number | null>(carFuel?.pricePerLitreEUR ?? null);
  const activeOffer = offers.find(offer => offer.id === activeId) ?? offers[0];
  const updateOffer = (patch: Partial<JobDraft>) => setOffers(previous =>
    previous.map(offer => offer.id === activeOffer.id ? { ...offer, ...patch } : offer));
  const taxYear = defaultTicinoCalculatorTaxYear();
  const taxProfile = { ...personal, age: Math.max(18, personal.age) };
  const estimate = (job: JobDraft) => job.salary === null ? null : compareJob({ ...job, salary: job.salary }, taxProfile, rate, litres, fuel, taxYear);
  const currentSalary = today.salary === null || today.salaryCountry === today.country
    ? today.salary
    : Math.round(today.salary * (today.country === 'CH' ? 1 / rate : rate));
  const baseline = estimate({ ...today, salary: currentSalary });
  const comparisons = offers.map(offer => ({ offer, result: estimate(offer) }));
  const result = (comparisons.find(entry => entry.offer.id === activeOffer.id) ?? comparisons[0]).result;
  const difference = result?.remainingEUR == null || baseline?.remainingEUR == null ? null : result.remainingEUR - baseline.remainingEUR;
  const money = (eur: number, currency: 'EUR' | 'CHF' = 'EUR') =>
    new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(currency === 'CHF' ? eur / rate : eur);
  const both = (eur: number | null) => eur === null ? '—' : `${money(eur)} (${money(eur, 'CHF')})`;
  const currency = (job: JobDraft) => job.country === 'IT' ? 'EUR' : 'CHF';

  const details = (job: JobDraft, update: (patch: Partial<JobDraft>) => void, id: string) => {
    const field = (key: 'distanceKm' | 'travelMinutes' | 'remoteDays' | 'tollsEUR' | 'parking' | 'dailyMeal' | 'monthlyBenefits', label: string, max?: number, step?: number) =>
      <NumberField label={label} value={job[key]} max={max} step={step} onChange={value => update({ [key]: value ?? 0 })} />;
    return <div className="grid gap-3">
      {job.country === 'CH' && <div>
        <label htmlFor={id + '-canton'} className="block text-sm">{t('jobs.v2.canton')}</label>
        <select id={id + '-canton'} className={control} value={job.canton} onChange={event => update({ canton: event.target.value })}>
          {CANTON_CODES.map(canton => <option key={canton}>{canton}</option>)}
        </select>
      </div>}
      {field('distanceKm', t('jobs.v2.distance'))}
      {field('travelMinutes', t('jobs.v2.minutes'))}
      {field('remoteDays', t('jobs.v2.remote'), 5, 1)}
      {field('tollsEUR', t('jobs.v2.tolls'))}
      {field('parking', t('jobs.v2.parking', { currency: currency(job) }))}
      {field('dailyMeal', t('jobs.v2.meal', { currency: currency(job) }))}
      {field('monthlyBenefits', t('jobs.v2.benefits', { currency: currency(job) }))}
    </div>;
  };

  return <div className="space-y-4" onChangeCapture={() => { hasEdited.current = true; }}>
    <ToolTitle className="text-2xl font-extrabold text-heading sm:text-4xl">
      {withHeadlineYear(t('jobs.v2.title'), taxYear)}
    </ToolTitle>
    <div className="grid grid-cols-2 gap-3">
      <fieldset className="min-w-0">
        <legend className="font-bold text-heading">{t('jobs.v2.today')}</legend>
        <NumberField label={t('jobs.v2.salary', { currency: currency(today) })} value={currentSalary}
          onChange={value => setToday(previous => ({ ...previous, salary: value, salaryCountry: previous.country }))} />
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="font-bold text-heading">{t('jobs.v2.offer')}</legend>
        <NumberField label={t('jobs.v2.salary', { currency: 'CHF' })} value={activeOffer.salary}
          onChange={value => updateOffer({ salary: value })} />
      </fieldset>
    </div>
    <p role="status" className="break-words rounded-xl bg-surface-alt p-3 text-lg font-bold text-heading">
      {today.salary === null ? t('jobs.v2.enterTodaySalary')
        : activeOffer.salary === null ? t('jobs.v2.enterOfferSalary')
          : difference === null
            ? t(result?.unsupportedCanton || baseline?.unsupportedCanton ? 'jobs.v2.unsupported' : 'jobs.v2.missingFuel')
            : t(Math.round(difference) === 0 ? 'jobs.v2.equal' : difference > 0 ? 'jobs.v2.more' : 'jobs.v2.less',
              { amount: both(Math.abs(difference)) })}
    </p>
    {(result?.outsideAgreement || baseline?.outsideAgreement) && <p className="text-sm text-body">{t('jobs.v2.outside')}</p>}
    {(result?.allowancePending || baseline?.allowancePending) && <p className="text-sm text-body">{t('calc.notes.familyAllowanceDifferential')}</p>}
    <table className="w-full table-fixed break-words text-left text-sm text-body">
      <thead><tr>
        <td />
        <th scope="col" className="p-1">{t('jobs.v2.today')}</th>
        <th scope="col" className="p-1">{t('jobs.v2.offer')}</th>
      </tr></thead>
      <tbody>
      {([
        ['jobs.netTaxes', both(baseline?.netEUR ?? null), both(result?.netEUR ?? null)],
        ['jobs.transport', both(baseline?.commuteEUR ?? null), both(result?.commuteEUR ?? null)],
        ['jobs.v2.parkingRow', both(baseline?.parkingEUR ?? null), both(result?.parkingEUR ?? null)],
        ['jobs.benefits', both(baseline?.benefitsEUR ?? null), both(result?.benefitsEUR ?? null)],
        ['jobs.v2.hours', baseline?.travelHours.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '—', result?.travelHours.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '—'],
      ]).map(([label, current, offer]) => <tr key={label}>
        <th scope="row" className="p-1 font-normal">{t(label)}</th>
        <td className="p-1">{current}</td><td className="p-1">{offer}</td>
      </tr>)}
      </tbody>
    </table>
    <div className="flex flex-wrap items-end gap-2">
      {offers.length < 4 && <button type="button" className={button} onClick={() => {
        const id = Math.max(...offers.map(offer => offer.id)) + 1;
        setOffers([...offers, { ...newOffer, id }]);
        setActiveId(id);
        Analytics.trackJobComparison('add_job', offers.length + 1);
      }}>{t('jobs.addOffer')}</button>}
      {offers.length > 1 && <button type="button" className={button} onClick={() => setOffers(offers.filter(offer => offer.id !== activeOffer.id))}>{t('jobs.removeOffer')}</button>}
    </div>
    {offers.length > 1 && <ol className="space-y-2 break-words text-sm text-body" aria-label={t('jobs.ranking')}>
      {[...comparisons].sort((a, b) => (b.result?.remainingEUR ?? -Infinity) - (a.result?.remainingEUR ?? -Infinity)).map(({ offer, result: item }) => (
        <li key={offer.id}>
          <button type="button" className={button + " max-w-full break-words"} aria-pressed={offer.id === activeOffer.id} onClick={() => setActiveId(offer.id)}>
            {offer.company || `${t('jobs.offer')} ${offers.findIndex(entry => entry.id === offer.id) + 1}`}
          </button>{' '}{both(item?.remainingEUR ?? null)}
        </li>
      ))}
    </ol>}
    <div className="grid gap-4 sm:grid-cols-2">
      <fieldset className="min-w-0 space-y-3 rounded-xl border border-edge p-3">
        <legend className="px-1 font-bold">{t('jobs.v2.today')}</legend>
        <div>
          <label htmlFor={groupId + '-country'} className="block text-sm">{t('jobs.country')}</label>
          <select id={groupId + '-country'} className={control} value={today.country}
            onChange={event => {
              const country = event.target.value === 'CH' ? 'CH' : 'IT';
              const factor = country === 'CH' ? 1 / rate : rate;
              setToday(previous => ({ ...previous, country,
                parking: Math.round(previous.parking * factor * 100) / 100, monthlyBenefits: Math.round(previous.monthlyBenefits * factor * 100) / 100,
                dailyMeal: Math.round(previous.dailyMeal * factor * 100) / 100 }));
            }}>
            <option value="IT">{t('jobs.v2.italy')}</option><option value="CH">{t('jobs.v2.switzerland')}</option>
          </select>
        </div>
        {details(today, patch => setToday(previous => ({ ...previous, ...patch })), groupId + '-today')}
      </fieldset>
      <fieldset className="min-w-0 space-y-3 rounded-xl border border-edge p-3">
        <legend className="px-1 font-bold">{t('jobs.v2.offer')}</legend>
        <div>
          <label htmlFor={groupId + '-company'} className="block text-sm">{t('jobs.companyName')}</label>
          <input id={groupId + '-company'} className={control} maxLength={120} value={activeOffer.company}
            onChange={event => updateOffer({ company: event.target.value })} />
        </div>
        {details(activeOffer, updateOffer, groupId + '-selected')}
      </fieldset>
    </div>
    <fieldset className="min-w-0 space-y-3 rounded-xl border border-edge p-3">
      <legend className="px-1 font-bold">{t('jobs.v2.personal')}</legend>
      <p className="text-sm text-body">{t('jobs.v2.assumptions')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label={t('jobs.v2.age')} value={personal.age} min={18} max={100} step={1}
          onChange={value => { if (value !== null) setPersonal(previous => ({ ...previous, age: value })); }} />
        <NumberField label={t('jobs.v2.children')} value={personal.children} max={TI_TARIFF_MAX_CHILDREN} step={1}
          onChange={value => setPersonal(previous => ({ ...previous, children: value ?? 0 }))} />
        <div>
          <label htmlFor={groupId + '-civil'} className="block text-sm">{t('jobs.v2.civil')}</label>
          <select id={groupId + '-civil'} className={control} value={personal.maritalStatus}
            onChange={event => setPersonal({ ...personal, maritalStatus: event.target.value === 'MARRIED' ? 'MARRIED' : 'SINGLE' })}>
            <option value="SINGLE">{t('jobs.v2.single')}</option><option value="MARRIED">{t('jobs.v2.married')}</option>
          </select>
        </div>
        <div>
          <input id={groupId + '-spouse'} type="checkbox" checked={personal.spouseWorks} className="accent-accent"
            onChange={event => setPersonal({ ...personal, spouseWorks: event.target.checked })} />
          <label htmlFor={groupId + '-spouse'} className="inline-flex min-h-12 items-center ps-2 text-sm">{t('jobs.v2.spouse')}</label>
        </div>
        <div>
          <label htmlFor={groupId + '-regime'} className="block text-sm">{t('jobs.v2.regime')}</label>
          <select id={groupId + '-regime'} className={control} value={personal.frontierWorkerType}
            onChange={event => setPersonal({ ...personal, frontierWorkerType: event.target.value === 'OLD' ? 'OLD' : 'NEW' })}>
            <option value="NEW">{t('jobs.v2.new')}</option><option value="OLD">{t('jobs.v2.old')}</option>
          </select>
        </div>
        <div>
          <label htmlFor={groupId + '-zone'} className="block text-sm">{t('jobs.v2.zone')}</label>
          <select id={groupId + '-zone'} className={control} value={personal.distanceZone}
            onChange={event => setPersonal({ ...personal, distanceZone: event.target.value === 'OVER_20KM' ? 'OVER_20KM' : 'WITHIN_20KM' })}>
            <option value="WITHIN_20KM">{t('jobs.v2.yes')}</option><option value="OVER_20KM">{t('jobs.v2.no')}</option>
          </select>
        </div>
        <NumberField label={t('jobs.v2.localTax')} value={personal.itAddizionaleRate * 100} max={10}
          onChange={value => setPersonal({ ...personal, itAddizionaleRate: (value ?? 0) / 100 })} />
      </div>
    </fieldset>
    <fieldset className="min-w-0 space-y-3 rounded-xl border border-edge p-3">
      <legend className="px-1 font-bold">{t('jobs.v2.commute')}</legend>
      <p className="text-sm text-body">{t('jobs.v2.days')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label={t('jobs.v2.litres')} value={litres} max={100} onChange={value => setLitres(value ?? 0)} />
        <NumberField label={t('jobs.v2.fuel')} value={fuel} max={100} onChange={setFuel} />
      </div>
      <p className="text-sm text-body">{carFuel
        ? t('jobs.v2.fuelSource', { date: carFuel.priceDate })
        : t('jobs.v2.missingFuel')}</p>
    </fieldset>
    <Suspense fallback={null}><RelatedTools context="salary" /></Suspense>
  </div>;
}
