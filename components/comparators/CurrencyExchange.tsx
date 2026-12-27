import React, { useState, useEffect, useMemo, Suspense } from 'react';
import { ArrowRightLeft, AlertCircle, Info, Calculator, RefreshCw, Share2, Check, ArrowLeftRight, ChartBar, BarChart3 } from 'lucide-react';
import { Analytics } from '@/services/analytics';
import { useTranslation, getLocale } from '@/services/i18n';
import { buildExchangeHubPath } from '@/services/exchangeSsgPaths';
import DataFreshness from '@/components/shared/DataFreshness';
import { SegmentControl } from '@/components/shared/SegmentControl';
import AffiliateLink from '@/components/shared/AffiliateLink';
import RevenueNote from '@/components/shared/RevenueNote';
import PartnerRecommendations from '@/components/shared/PartnerRecommendations';
import { DEFAULT_EXCHANGE_RATE, DEFAULT_EXCHANGE_RATE_DATE } from '@/constants';
import exchangeSnapshot from '@/data/exchange-rate-snapshot.json';
import { snapshotRateProvider } from '@/scripts/lib/exchange-rate-provider.mjs';
import { buildSpreadExample } from '@/services/spreadExample';
import { reportCaughtError } from '@/services/errorReporter';
import { lazyRetry } from '@/services/lazyRetry';
import ProviderLogo from '@/components/shared/ProviderLogo';
import {
 WISE_REFERRAL_URL,
 REVOLUT_REFERRAL_URL,
 CAMBIAVALUTE_REFERRAL_URL,
 FINECO_REFERRAL_URL,
 CREDIT_AGRICOLE_IT_REFERRAL_URL,
} from '@/services/exchangePartners';
import { resolveGoHref, partnerDisclosureKey, type AffiliateLinkAttribution } from '@/services/affiliateService';
import { ToolTitle } from '@/components/shared/StaticPageFrame';
import { WhenNear } from '@/components/shared/WhenNear';
import ExchangeComparison from '@/components/comparators/ExchangeComparison';

// recharts misura nel DOM un'etichetta per punto per collocare le linee verticali,
// anche con vertical={false}: ogni misura ricalcola il layout di tutta la pagina.
const noVerticalLines = (): number[] => [];

// Lazy-load Recharts to avoid 386KB vendor-charts blocking main thread (TBT fix)
const LazyExchangeChart = lazyRetry(() =>
 Promise.all([
 import('recharts'),
 import('@/hooks/useChartColors'),
 ]).then(([{ AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer }, { useChartColors, CHART_DATA_COLORS }]) => ({
 default: ({ data }: { data: Array<{ date: string; rate: number }> }) => {
 const isDark = document.documentElement.classList.contains('dark');
 const chart = useChartColors(isDark);
 if (!data || data.length === 0) {
 return <div className="w-full h-[280px]" aria-hidden="true" />;
 }
 return (
 <ResponsiveContainer width="100%" height={280} minWidth={0} minHeight={0}>
 <AreaChart data={data}>
 <defs>
 <linearGradient id="colorRate" x1="0" y1="0" x2="0" y2="1">
 <stop offset="5%" stopColor={CHART_DATA_COLORS.indigo} stopOpacity={0.3} />
 <stop offset="95%" stopColor={CHART_DATA_COLORS.indigo} stopOpacity={0} />
 </linearGradient>
 </defs>
 <CartesianGrid vertical={false} verticalCoordinatesGenerator={noVerticalLines} strokeDasharray="3 3" opacity={0.3} stroke={chart.grid} />
 <XAxis dataKey="date" tick={{ fontSize: 10, fill: chart.tick }} tickFormatter={(v) => { const d = new Date(v); return `${d.getDate()}/${d.getMonth()+1}`; }} interval={Math.max(0, Math.ceil(data.length / 6) - 1)} />
 <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: chart.tick }} tickFormatter={(v: number) => v.toFixed(3)} />
 <Tooltip
 formatter={(value: number) => [`${value.toFixed(4)} EUR`, '1 CHF']}
 labelFormatter={(label) => {
 const value = typeof label === 'string' || typeof label === 'number' ? label : null;
 return value === null ? '' : new Date(value).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
 }}
 contentStyle={chart.tooltipStyle}
 />
 <Area type="monotone" dataKey="rate" stroke={CHART_DATA_COLORS.indigo} fill="url(#colorRate)" strokeWidth={2} dot={false} />
 </AreaChart>
 </ResponsiveContainer>
 );
 },
 }))
);

const LazyCurrencyExchangeStats = lazyRetry(() => import('@/components/comparators/CurrencyExchangeStats'));
const LeadMagnetCTA = lazyRetry(() => import('@/components/shared/LeadMagnetCTA'));
const RelatedTools = lazyRetry(() => import('@/components/shared/RelatedTools'));
const AdSenseBanner = lazyRetry(() => import('@/components/shared/AdSenseBanner'));
import { AD_SLOTS } from '@/services/adsenseSlots';

interface ExchangeProvider {
 name: string;
 slug: string;
 color: string;
 type: 'neobank' | 'traditional' | 'service';
 referralUrl?: string; // Optional referral link
 /**
  * Partner id in services/affiliateService.ts PARTNERS. When set, clicks
  * route via the static /go/{goId}/ redirect page (uniform edge tracking)
  * instead of linking the referral URL directly. Redirect target unchanged.
  */
 goId?: string;
}

/** /go/-routed href for a referral provider (falls back to the direct URL). */
function providerAttribution(position: string): AffiliateLinkAttribution {
 return { surface: 'web', position, campaign: 'g4-contextual', variant: 'control' };
}

function providerGoHref(provider: ExchangeProvider, position: string): string {
 return resolveGoHref(provider.goId, provider.referralUrl, providerAttribution(position));
}

const providers: ExchangeProvider[] = [
 {
 name: 'Wise (TransferWise)',
 slug: 'wise',
 color: 'from-success-strong to-info-strong',
 type: 'service',
 referralUrl: WISE_REFERRAL_URL,
 goId: 'wise'
 },
 {
 name: 'Revolut',
 slug: 'revolut',
 color: 'from-accent-strong to-accent-strong-hover',
 type: 'neobank',
 referralUrl: REVOLUT_REFERRAL_URL,
 goId: 'revolut'
 },
 {
 name: 'Yuh',
 slug: 'yuh',
 color: 'from-danger-strong to-danger-strong',
 type: 'neobank'
 },
 {
 name: 'PostFinance',
 slug: 'postfinance',
 color: 'from-warning to-warning-strong',
 type: 'traditional'
 },
 {
 name: 'UBS',
 slug: 'ubs',
 color: 'from-danger-strong to-danger-strong',
 type: 'traditional'
 },
 {
 name: 'Fineco Bank',
 slug: 'fineco',
 color: 'from-info-strong to-accent-strong',
 type: 'traditional',
 referralUrl: FINECO_REFERRAL_URL,
 goId: 'fineco'
 },
 {
 name: 'Intesa Sanpaolo',
 slug: 'intesa-sanpaolo',
 color: 'from-accent-strong to-accent-strong-hover',
 type: 'traditional'
 },
 {
 name: 'Cariparma (Crédit Agricole)',
 slug: 'credit-agricole-it',
 color: 'from-success-strong to-info-strong-hover',
 type: 'traditional',
 referralUrl: CREDIT_AGRICOLE_IT_REFERRAL_URL,
 goId: 'creditagricole'
 },
 {
 name: 'UniCredit',
 slug: 'unicredit',
 color: 'from-danger-strong to-danger-strong-hover',
 type: 'traditional'
 },
 {
 name: 'Banco BPM',
 slug: 'banco-bpm',
 color: 'from-warning-strong to-warning-strong-hover',
 type: 'traditional'
 },
 {
 name: 'Cambiavalute.ch',
 slug: 'cambiavalute',
 color: 'from-info-strong to-accent-strong',
 type: 'service',
 referralUrl: CAMBIAVALUTE_REFERRAL_URL,
 goId: 'cambiavalute'
 }
];

const CurrencyExchange: React.FC = () => {
 const { t, locale } = useTranslation();
 const [amount, setAmount] = useState('1000');
 const [fee, setFee] = useState('');
 const [feeCurrency, setFeeCurrency] = useState<'CHF' | 'EUR'>('CHF');
 // Stesso tasso e stessa data di /cambio-franco-euro/: un secondo valore live
 // darebbe a parità di giorno una cifra diversa fra le due pagine.
 const realRate = DEFAULT_EXCHANGE_RATE;
 const spreadExample = useMemo(() => buildSpreadExample(realRate, locale), [realRate, locale]);
 const [historyPeriod, setHistoryPeriod] = useState<'1m' | '3m' | '6m' | '1y' | '5y'>('6m');
 const [historyData, setHistoryData] = useState<Array<{ date: string; rate: number }>>([]);
 const [historyLoading, setHistoryLoading] = useState(false);
 const [exchangeSubTab, setExchangeSubTab] = useState<'overview' | 'statistics'>('overview');
 const [shareState, setShareState] = useState<'idle' | 'copied'>('idle');
 const handleShare = async () => {
 const url = window.location.href;
 const title = t('comparators.exchange');
 try {
 if (navigator.share) {
 await navigator.share({ title, url });
 } else if (navigator.clipboard?.writeText) {
 await navigator.clipboard.writeText(url);
 setShareState('copied');
 setTimeout(() => setShareState('idle'), 2500);
 }
 Analytics.trackShare('link', 'currency_exchange');
 } catch { /* user cancelled */ }
 };

 // Historical time-series data — cached in Firestore (shared across all users)
 // Only fetches from external APIs when the cache is stale (older than yesterday)
 const fetchHistory = async (period: string, isActive: () => boolean) => {
 if (isActive()) setHistoryLoading(true);
 try {
 const { fetchExchangeHistory } = await import('@/services/exchangeRateService');
 // The dated reference snapshot is not a live quote for today's history point.
 const points = await fetchExchangeHistory(period as import('@/services/exchangeRateService').HistoryPeriod);
 if (points.length > 0 && isActive()) {
 setHistoryData(points);
 }
 } catch (e) {
 if (isActive()) {
  console.error('Failed to fetch history', e);
  reportCaughtError(e, 'currencyExchange.fetchHistory');
 }
 } finally {
 if (isActive()) setHistoryLoading(false);
 }
 };

 useEffect(() => {
 let active = true;
 void fetchHistory(historyPeriod, () => active);
 Analytics.trackCurrencyExchange('convert', undefined, Number(amount));
 return () => {
  active = false;
 };
 }, [historyPeriod]);

 const amountChf = amount === '' ? NaN : Number(amount);
 const referenceEur = amountChf >= 0 && amountChf <= 10_000_000 ? amountChf * realRate : null;
 const feeValue = fee === '' ? null : Number(fee);
 const feeLimit = feeCurrency === 'CHF' ? amountChf : referenceEur;
 const invalidFee = feeValue !== null && (
  !Number.isFinite(feeValue) || feeValue < 0 || (feeLimit !== null && feeValue > feeLimit)
 );
 const estimatedEur = referenceEur !== null && feeValue !== null && !invalidFee
  ? feeCurrency === 'CHF' ? (amountChf - feeValue) * realRate : referenceEur - feeValue
  : null;
 const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
 // `source` dello snapshot dice chi pubblica il tasso di quel giorno. Un valore senza
 // fornitore registrato (`firestore`, il nostro archivio) non ne nomina nessuno.
 const rateProvider = snapshotRateProvider((exchangeSnapshot as { source?: string }).source);
 const sourceLabel = rateProvider
  ? t(rateProvider === 'twelvedata' ? 'currency.source_market' : 'currency.source_series')
  : undefined;
 const rateDate = DEFAULT_EXCHANGE_RATE_DATE.split('-').reverse().join('/');

 return (
 <div className="max-w-7xl mx-auto space-y-6">
 {/* Header */}
 <div className="bg-gradient-to-br from-success-strong-hover to-info-strong-hover rounded-2xl sm:rounded-3xl p-4 sm:p-8 text-on-accent">
 <div className="flex items-center gap-3 sm:gap-4">
 <ArrowRightLeft size={28} className="sm:w-8 sm:h-8" />
 <div>
 <ToolTitle className="text-xl sm:text-3xl font-extrabold font-display">{t('currency.title')}</ToolTitle>
 <p className="text-on-accent/80 text-sm sm:text-base mt-1">{t('currency.subtitle')}</p>
 </div>
 </div>
 </div>

 {/* Sub-tab navigation */}
 <SegmentControl
 options={[
 { key: 'overview', label: t('currency.tab_compare'), icon: ArrowLeftRight },
 { key: 'statistics', label: t('currency.tab_statistics'), icon: ChartBar },
 ]}
 value={exchangeSubTab}
 onChange={(key) => { setExchangeSubTab(key as typeof exchangeSubTab); Analytics.trackCurrencyExchange('provider_view', key); }}
 activeTextClass="text-section-confronti"
 />

 {exchangeSubTab === 'overview' ? (
 <>
 {/* Calculator — conversion first, full width */}
 <div className="bg-surface rounded-2xl border border-edge p-4 sm:p-6 shadow-sm">
 <div className="flex items-center justify-between mb-4">
 <h2 className="text-lg font-bold font-display text-strong flex items-center gap-2">
 <Calculator size={20} className="text-success" />
 {t('currency.calculate_exchange')}
 </h2>
 </div>

 <div className="grid sm:grid-cols-2 gap-4 items-start">
 <div className="space-y-2">
 <label htmlFor="exchange-amount" className="text-xs font-bold text-muted uppercase tracking-wide">{t('currency.amount_to_convert')}</label>
 <div className="relative">
 <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
 <span className="text-muted font-bold">CHF</span>
 </div>
 <input
 id="exchange-amount"
 type="number"
 inputMode="decimal"
 step="any"
 min={0}
 max={10_000_000}
 value={amount}
 onChange={(e) => setAmount(e.target.value)}
 className="w-full pl-14 pr-4 py-3 bg-surface-alt border border-edge rounded-xl focus-visible:border-success focus-visible:ring-2 focus-visible:ring-success/10 outline-none transition-[color,background-color,border-color,box-shadow] font-bold text-strong text-lg"
 placeholder="1000"
 />
 </div>
 </div>

 {/* `exchange-rate-panel`: CHF/EUR rate and date from the daily snapshot
     shared with /cambio-franco-euro/. Both move independently of any
     code change (daily refresh), so this is a visual-regression
     false-positive source on every deploy — same class of problem as
     DYNAMIC_REGION_SELECTORS in tests/e2e/seo-visual-regression.spec.ts,
     masked here via the currency-comparator case's `extraMaskSelectors`
     (this testid isn't in the global list because it only exists on this
     one comparator page). */}
 <div className="space-y-2" data-testid="exchange-rate-panel">
 <label htmlFor="exchange-rate" className="text-xs font-bold text-muted uppercase tracking-wide flex items-center gap-2">
 {t('currency.real_market_rate')}
 <div className="group relative inline-flex items-center cursor-help">
 <button type="button" onClick={(e) => { const tip = e.currentTarget.nextElementSibling; if (tip) tip.classList.toggle('hidden'); }} aria-label="Info" className="inline-flex items-center justify-center w-11 h-11 -my-3.5 -mx-2">
 <Info size={12} className="text-muted" />
 </button>
 <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block w-48 p-2.5 bg-surface-inverted text-on-accent text-xs font-medium leading-relaxed rounded-xl shadow-xl border border-edge z-50 text-center">
 {t('currency.mid_market_tooltip')}
 </div>
 </div>
 </label>
 <div className="relative">
 <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
 <span className="text-muted text-sm">1 CHF =</span>
 </div>
 <input
 id="exchange-rate"
 type="text"
 value={`${realRate.toFixed(4)} EUR`}
 disabled
 aria-label={t('currency.real_market_rate')}
 className="w-full pl-20 pr-4 py-3 bg-surface-raised border border-edge rounded-xl font-bold text-subtle text-lg"
 />
 </div>
 <p className="text-sm text-muted text-right min-h-[16px]">
 {sourceLabel
  ? t('currency.reference_snapshot', { date: rateDate, source: sourceLabel })
  : t('currency.reference_date', { date: rateDate })}
 </p>
 </div>
 </div>

 <div className="mt-4 grid gap-4 sm:grid-cols-2">
  <div>
   <label htmlFor="exchange-fee" className="block text-sm font-semibold text-strong">{t('currency.optional_fee')}</label>
   <div className="mt-2 flex gap-2">
    <input id="exchange-fee" type="number" inputMode="decimal" step="any" min={0}
     value={fee} onChange={(event) => setFee(event.target.value)}
     aria-invalid={invalidFee} aria-describedby="exchange-fee-help"
     className="min-w-0 flex-1 rounded-xl border border-edge bg-surface-alt px-3 py-2 text-strong" />
    <select aria-label={t('currency.fee_currency')} value={feeCurrency}
     onChange={(event) => setFeeCurrency(event.target.value === 'EUR' ? 'EUR' : 'CHF')}
     className="rounded-xl border border-edge bg-surface-alt px-2 text-strong">
     <option value="CHF">CHF</option>
     <option value="EUR">EUR</option>
    </select>
   </div>
   <p id="exchange-fee-help" className="mt-2 text-sm text-muted">
    {t(invalidFee ? 'currency.invalid_fee' : feeCurrency === 'CHF' ? 'currency.fee_before' : 'currency.fee_after')}
   </p>
  </div>
  <div className="rounded-xl border border-edge bg-surface-raised p-3" aria-live="polite">
   {referenceEur === null ? (
    <p className="text-sm text-muted">{t('currency.invalid_amount')}</p>
   ) : (
    <dl>
     <dt className="text-sm text-muted">{t('currency.reference_amount')}</dt>
     <dd className="text-xl font-bold text-strong">{euro.format(referenceEur)}</dd>
     {estimatedEur !== null && (
      <>
       <dt className="mt-2 text-sm text-muted">{t('currency.estimated_amount')}</dt>
       <dd className="text-xl font-bold text-strong">{euro.format(estimatedEur)}</dd>
      </>
     )}
    </dl>
   )}
  </div>
 </div>
 </div>

 <RevenueNote />
 {/* Important Notice — rates disclaimer, demoted below conversion result */}
 <aside role="note" className="flex items-start gap-3 border-l-0 border border-warning-border bg-warning-subtle rounded-xl px-4 py-3">
 <AlertCircle size={20} className="flex-shrink-0 mt-0.5 text-warning" aria-hidden="true" />
 <div className="text-sm text-body">
 <p className="font-bold mb-1 text-strong">{t('currency.notice_title')}</p>
 <p className="text-subtle leading-relaxed">
 {t('currency.notice_text')}
 </p>
 </div>
 </aside>

 {/* Comparison Table */}
 <div>
 <div className="flex items-center justify-between mb-4">
 <h2 className="text-lg sm:text-2xl font-bold font-display text-strong flex items-center gap-2">
 <ArrowRightLeft size={20} className="text-success sm:w-6 sm:h-6" />
 {t('currency.detailed_comparison')}
 </h2>
 <button onClick={handleShare} aria-label={t('common.share')} className="flex items-center gap-2 px-3 py-1.5 min-h-[44px] rounded-lg bg-surface-raised hover:bg-surface-raised transition-colors text-sm font-semibold text-subtle">
 {shareState === 'copied' ? <><Check size={16} className="text-success" /> {t('common.linkCopied')}</> : <><Share2 size={16} /> {t('common.share')}</>}
 </button>
 </div>
 <div className="grid sm:grid-cols-2 gap-3 sm:gap-4 overflow-hidden">
 {providers.map((provider, index) => {
  const position = `exchange-comparison-${index + 1}`;
  const disclosure = partnerDisclosureKey(provider.goId);
  return (
   <article key={provider.slug} className="min-w-0 rounded-xl border border-edge bg-surface p-3 sm:rounded-2xl sm:p-5">
    <div className="flex items-center gap-3">
     <div className={`shrink-0 rounded-xl bg-gradient-to-br p-2 ${provider.color}`}>
      <ProviderLogo slug={provider.slug} name={provider.name} size={28} className="rounded" />
     </div>
     <div className="min-w-0">
      <h3 className="font-bold text-strong">{provider.name}</h3>
      <p className="text-sm text-muted">{t(`currency.provider_type_${provider.type}`)}</p>
     </div>
    </div>
    {provider.referralUrl && (
     <AffiliateLink
      partnerId={provider.goId} context="exchange" attribution={providerAttribution(position)}
      href={providerGoHref(provider, position)} target="_blank" rel="noopener noreferrer"
      onClick={() => Analytics.trackExternalLink(providerGoHref(provider, position), provider.name)}
      aria-label={`${provider.name} — ${t('currency.visit_provider')}`}
      className="mt-2 inline-flex min-h-[44px] items-center gap-2 font-semibold text-link">
      {t('currency.visit_provider')} <ArrowRightLeft size={16} />
     </AffiliateLink>
    )}
    {disclosure && <p className="text-sm text-muted">{t(disclosure)}</p>}
   </article>
  );
 })}
 </div>
 </div>

 {/* History Chart — moved below conversion + comparison, secondary context */}
 <div className="bg-surface rounded-2xl border border-edge p-4 sm:p-6 shadow-sm">
 <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
 <h2 className="text-lg font-bold font-display text-strong flex items-center gap-2">
 <BarChart3 size={20} className="text-success" />
 {t('currency.history_title')}
 </h2>
 <div className="flex gap-1.5">
 {(['1m', '3m', '6m', '1y', '5y'] as const).map(p => (
 <button key={p}
 onClick={() => setHistoryPeriod(p)}
 className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${historyPeriod === p ? 'bg-success-strong text-on-accent shadow' : 'bg-surface-raised text-subtle hover:bg-surface-raised'}`}
 >
 {p === '1m' ? '1M' : p === '3m' ? '3M' : p === '6m' ? '6M' : p === '1y' ? '1A' : '5A'}
 </button>
 ))}
 </div>
 </div>
 {/* Il grafico sta lontano dal primo schermo: recharts si scarica e si disegna solo per chi ci arriva. */}
 <WhenNear height="280px">
 {historyLoading ? (
 <div className="h-[280px] flex items-center justify-center text-muted">
 <RefreshCw size={24} className="animate-spin" />
 </div>
 ) : historyData.length > 0 ? (
 <div role="img" aria-label="Grafico tasso di cambio CHF/EUR" tabIndex={0}>
 <Suspense fallback={<div className="h-[280px] flex items-center justify-center text-muted"><RefreshCw size={24} className="animate-spin" /></div>}>
 <LazyExchangeChart data={historyData} />
 </Suspense>
 </div>
 ) : (
 <div className="h-[280px] flex items-center justify-center text-muted text-sm">
 {t('currency.no_data_available')}
 </div>
 )}
 </WhenNear>
 {historyData.length > 1 && (
 <div className="flex justify-between mt-3 text-xs text-muted min-h-[20px]">
 <span>Min: {Math.min(...historyData.map(d => d.rate)).toFixed(4)}</span>
 <span>{t('currency.average')}: {(historyData.reduce((s, d) => s + d.rate, 0) / historyData.length).toFixed(4)}</span>
 <span>Max: {Math.max(...historyData.map(d => d.rate)).toFixed(4)}</span>
 </div>
 )}
 {historyData.length <= 1 && <div className="min-h-[20px] mt-3" />}
 {historyData.length > 0 && (
  <p className="mt-2 text-xs text-muted" data-testid="exchange-history-source">{t('currency.history_source')}</p>
 )}
 {/* Internal link to the static CHF/EUR SSG hub (epic #4452): plain <a>
     so it is crawlable pre-hydration; trailing slash by construction. */}
 <a
 href={buildExchangeHubPath(getLocale())}
 className="inline-block mt-3 text-sm font-semibold text-success hover:underline"
 >
 {t('currency.static_hub_link')} →
 </a>
 </div>

 {/* Experimental: Exchange Timing Analysis */}
 {/* Moved to Statistics subtab */}

 {/* Inline ad between comparison and educational section */}
 <Suspense fallback={<div style={{ ['--ad-mh']: `${AD_SLOTS.ARTICLE_INLINE_MOBILE.placeholderMinHeight}px` } as React.CSSProperties} className="my-6 min-h-[var(--ad-mh)] [contain:content]" />}><AdSenseBanner adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot} adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format} adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout} fullWidthResponsive={false} className="my-6" /></Suspense>

 <ExchangeComparison />

 {/* Educational Section */}
 <div className="bg-gradient-to-br from-success-subtle to-info-subtle rounded-2xl border border-success-border p-6">
 <h2 className="text-xl font-bold font-display text-strong mb-4 flex items-center gap-2">
 <Info size={20} className="text-accent" />
 {t('currency.how_hidden_spread_works')}
 </h2>
 
 <div className="space-y-4 text-sm text-body">
 <div className="p-4 bg-surface/50 rounded-xl">
 <p className="font-bold text-accent mb-2">📊 {t('currency.practical_example_title')}:</p>
 <ul className="space-y-2 ml-4">
 <li><strong>{t('currency.example_real_rate')}:</strong> {t('currency.example_real_rate_text', spreadExample)}</li>
 <li><strong>{t('currency.example_quote')}:</strong> {t('currency.example_quote_text', spreadExample)}</li>
 <li><strong>{t('currency.example_hidden_cost')}:</strong> {t('currency.example_hidden_cost_text', spreadExample)}</li>
 <li><strong>{t('currency.example_other_quote')}:</strong> {t('currency.example_other_quote_text', spreadExample)}</li>
 <li><strong>{t('currency.example_difference')}:</strong> <strong className="text-success">{t('currency.example_difference_text', spreadExample)}</strong></li>
 </ul>
 </div>

 <div className="p-4 bg-surface/50 rounded-xl">
 <p className="font-bold text-success mb-2">💡 {t('currency.tips_to_save_title')}:</p>
 <ul className="space-y-1 ml-4 list-disc">
 <li>{t('currency.tip_compare_quotes')}</li>
 <li>{t('currency.tip_check_conditions')}</li>
 <li>{t('currency.tip_check_currency')}</li>
 <li>{t('currency.tip_check_effective_rate')}</li>
 <li>{t('currency.tip_large_amounts')}</li>
 </ul>
 </div>
 </div>
 </div>
 </>
 ) : (
 <Suspense fallback={<div className="min-h-[400px] flex items-center justify-center [contain:layout]"><RefreshCw className="animate-spin text-accent" size={32} /></div>}>
 <LazyCurrencyExchangeStats historyData={historyData} currentRate={realRate} period={historyPeriod} />
 </Suspense>
 )}

 {/* Data freshness + source — AI SEO citability */}
 <div className="mt-6">
 <DataFreshness
 lastUpdated={DEFAULT_EXCHANGE_RATE_DATE}
 source={sourceLabel}
 variant="badge"
 />
 </div>
 <div className="mt-3 p-4 bg-surface-alt/50 rounded-xl border border-edge">
 <p className="text-sm text-muted leading-relaxed">
 <strong>{t('exchange.methodology.title')}</strong>{' '}
 {t('exchange.methodology.description')}
 </p>
 </div>

 <PartnerRecommendations context="exchange" showOfferDetails={false} />

 <Suspense fallback={<div className="min-h-[180px] [contain:layout]" />}>
 <LeadMagnetCTA variant="generic" delay={0} />
 </Suspense>
 <Suspense fallback={<div className="min-h-[100px] [contain:layout]" />}>
 <RelatedTools context="exchange" />
 </Suspense>
 </div>
 );
};

export default CurrencyExchange;
