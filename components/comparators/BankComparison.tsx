import React, { useMemo, useState, Suspense } from 'react';
import { Building2 } from 'lucide-react';
import Callout from '@/components/shared/Callout';
import AffiliateLink from '@/components/shared/AffiliateLink';
import PartnerRecommendations from '@/components/shared/PartnerRecommendations';
import ProviderLogo from '@/components/shared/ProviderLogo';
import { Analytics } from '@/services/analytics';
import { resolveGoHref, partnerDisclosureKey, type AffiliateLinkAttribution } from '@/services/affiliateService';
import { getBankComparisonContent } from '@/services/bankComparisonData';
import { WISE_REFERRAL_URL, FINECO_REFERRAL_URL } from '@/services/exchangePartners';
import { useTranslation } from '@/services/i18n';
import { lazyRetry } from '@/services/lazyRetry';
import { ToolTitle } from '@/components/shared/StaticPageFrame';

const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
const LeadMagnetCTA = lazyRetry(() => import('@/components/shared/LeadMagnetCTA'));

const markets = ['all', 'CH', 'IT'] as const;
const availabilityOptions = ['all', 'documented', 'verify', 'paused'] as const;
type Market = typeof markets[number];
type AvailabilityFilter = typeof availabilityOptions[number];
type PlanSource = ReturnType<typeof getBankComparisonContent>['plans'][number]['source'];

interface BankCard {
  name: string;
  slug: string;
  country: Exclude<Market, 'all'>;
  availability: Exclude<AvailabilityFilter, 'all'>;
  website: string;
  goId?: string;
  use?: string;
  terms?: string;
  fixed?: string;
  fees?: readonly string[];
  source?: PlanSource;
}

const otherProviders: readonly BankCard[] = [
  { name: 'Raiffeisen', slug: 'raiffeisen', country: 'CH', availability: 'verify', website: 'https://www.raiffeisen.ch/' },
  { name: 'Yuh', slug: 'yuh', country: 'CH', availability: 'paused', website: 'https://www.yuh.com/it/help/faq/' },
  { name: 'Neon', slug: 'neon', country: 'CH', availability: 'verify', website: 'https://www.neon-free.ch/' },
  { name: 'Revolut', slug: 'revolut', country: 'IT', availability: 'verify', website: 'https://www.revolut.com/' },
  { name: 'Wise', slug: 'wise', country: 'IT', availability: 'verify', website: WISE_REFERRAL_URL, goId: 'wise' },
  { name: 'Fineco', slug: 'fineco', country: 'IT', availability: 'verify', website: FINECO_REFERRAL_URL, goId: 'fineco' },
  { name: 'N26', slug: 'n26', country: 'IT', availability: 'verify', website: 'https://n26.com/' },
  { name: 'HYPE', slug: 'hype', country: 'IT', availability: 'verify', website: 'https://www.hype.it/' },
];

const BankComparison: React.FC = () => {
  const { t, locale } = useTranslation();
  const comparison = useMemo(() => getBankComparisonContent(locale), [locale]);
  const [market, setMarket] = useState<Market>('all');
  const [availability, setAvailability] = useState<AvailabilityFilter>('all');

  const cards: BankCard[] = [
    ...comparison.plans.map(plan => ({ ...plan, website: plan.source.url })),
    ...otherProviders,
  ];
  const filtered = cards
    .filter(card => market === 'all' || card.country === market)
    .filter(card => availability === 'all' || card.availability === availability)
    .sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name, 'it'));
  const feeLabels = comparison.copy.columns.slice(1, -1);

  return (
    <div className="space-y-6 pb-8">
      <Callout status="warning" icon={<Building2 size={32} />} className="p-5 sm:p-8">
        <ToolTitle className="mb-1 text-2xl font-bold font-display text-heading sm:text-3xl">{comparison.copy.title}</ToolTitle>
        <p className="text-muted">{comparison.verdict}</p>
      </Callout>
      <p className="text-sm text-subtle">{comparison.copy.compare}</p>

      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-edge bg-surface p-4">
        <fieldset>
          <legend className="mb-2 text-sm font-bold">{t('banks.country')}</legend>
          <div className="flex flex-wrap gap-2">
            {markets.map(country => (
              <button
                key={country}
                type="button"
                aria-pressed={market === country}
                onClick={() => {
                  setMarket(country);
                  Analytics.trackBankComparison('filter', undefined, country);
                }}
                className={`min-h-11 rounded-lg px-4 py-2 text-sm font-bold ${market === country ? 'bg-warning-strong-hover text-on-accent' : 'bg-surface-raised text-subtle'}`}
              >
                {country === 'all' ? t('banks.all') : country}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="flex max-w-full flex-col gap-2 text-sm font-bold">
          {t('banks.residence')}
          <select
            className="min-h-11 max-w-full rounded-lg border border-edge bg-surface p-2 font-normal text-strong"
            value={availability}
            onChange={event => {
              const selected = availabilityOptions.find(option => option === event.target.value) ?? 'all';
              setAvailability(selected);
              Analytics.trackBankComparison('filter', undefined, `residence-${selected}`);
            }}
          >
            {availabilityOptions.map(option => <option key={option} value={option}>{t(`banks.availability.${option}`)}</option>)}
          </select>
        </label>
      </div>

      {filtered.length === 0 && <p role="status">{t('banks.noResults')}</p>}
      <div className="grid gap-6 md:grid-cols-2">
        {filtered.map((bank, index) => {
          const attribution: AffiliateLinkAttribution = { surface: 'web', position: `banks-comparison-${index + 1}`, campaign: 'g4-contextual', variant: 'control' };
          const disclosure = partnerDisclosureKey(bank.goId);
          return (
            <article key={bank.name} className="min-w-0 space-y-4 rounded-stripe border border-edge bg-surface p-4 sm:p-6">
              <div className="flex items-start gap-3">
                <ProviderLogo slug={bank.slug} name={bank.name} size={28} className="shrink-0 rounded" />
                <div className="min-w-0">
                  <h2 className="break-words text-xl font-bold font-display text-strong">{bank.name}</h2>
                  <p className="text-sm text-muted">{bank.use ?? t(bank.country === 'CH' ? 'banks.switzerland' : 'banks.italy')}</p>
                </div>
              </div>
              <p className="text-sm font-semibold text-strong">{t(`banks.availability.${bank.availability}`)}</p>
              {bank.fees ? (
                <dl className="space-y-2 text-sm">
                  {bank.fees.map((fee, feeIndex) => (
                    <div key={feeLabels[feeIndex]} className="grid grid-cols-2 gap-2 border-t border-edge pt-2">
                      <dt className="break-words text-subtle">{feeLabels[feeIndex]}</dt>
                      <dd className="break-words text-strong">{fee}</dd>
                    </div>
                  ))}
                  {bank.fixed && (
                    <div className="grid grid-cols-2 gap-2 border-t border-edge pt-2 font-bold">
                      <dt>{t('banks.fixedCost')}</dt>
                      <dd>{bank.fixed}</dd>
                    </div>
                  )}
                </dl>
              ) : <p className="text-sm text-subtle">{t('affiliate.conditions.banks')}</p>}
              {bank.terms && <p className="text-sm text-subtle">{bank.terms}</p>}
              {bank.source && (
                <p className="text-sm text-muted">
                  {comparison.copy.columns[7]} · {bank.source.dateLabel}{' '}
                  <time dateTime={bank.source.date}>{comparison.formatDate(bank.source.date)}</time>
                </p>
              )}
              {bank.availability === 'paused' && (
                <p className="text-sm text-muted">
                  {t('banks.yuh.pause')} <time dateTime="2026-12-22">{comparison.formatDate('2026-12-22')}</time>.
                </p>
              )}
              {disclosure && <p className="text-xs text-muted">{t(disclosure)}</p>}
              <AffiliateLink
                partnerId={bank.goId}
                context="banks"
                attribution={attribution}
                href={resolveGoHref(bank.goId, bank.website, attribution)}
                target="_blank"
                onClick={() => Analytics.trackBankComparison('link_click', bank.name, bank.country)}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-link underline"
              >
                {t('affiliate.cta.check')} · {bank.name}
              </AffiliateLink>
            </article>
          );
        })}
      </div>

      <div className="flex items-start gap-3 text-sm text-subtle">
        <ProviderLogo slug="credit-suisse" name="Credit Suisse" size={28} className="shrink-0 rounded" />
        <p>
          {comparison.copy.migration}{' '}
          <a className="text-link underline" href={comparison.migration.url}>
            <time dateTime={comparison.migration.date}>{comparison.formatDate(comparison.migration.date)}</time>
          </a>.
        </p>
      </div>

      <Suspense fallback={null}>
        <RelatedTools context="exchange" />
      </Suspense>

      <Suspense fallback={null}>
        <LeadMagnetCTA variant="generic" delay={5000} />
      </Suspense>

      <PartnerRecommendations context="banks" />
    </div>
  );
};

export default BankComparison;
