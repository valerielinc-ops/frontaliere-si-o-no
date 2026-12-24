import { Suspense } from 'react';
import { lazyRetry } from '@/services/lazyRetry';
import { useNavigation } from '@/services/NavigationContext';
import { useTabContent } from '@/services/TabContentContext';
import { useTranslation } from '@/services/i18n';
import { isLocaleRoot } from '@/services/router';
import { calculatorEntryCopy } from '@/services/calculatorEntryCopy';
import { calculatorIndexPath, isCalculatorIndexPath } from '@/services/calculatorIndexPath';
import { withYear } from '@/services/seo/tariffYearTitle';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';

// Keep the GPT/manual-ad lifecycle out of the calculator entry chunk. The
// fallback reserves the same 90px desktop footprint so it does not shift the
// heading while its independent ad chunk loads.
const DesktopTopBanner = lazyRetry(() => import('@/components/shared/DesktopTopBanner'));
const DesktopTopBannerSlot = () => (
 <Suspense fallback={<div aria-hidden="true" className="hidden lg:block w-full text-center mb-4 min-h-[90px] [contain:layout]" />}>
  <DesktopTopBanner />
 </Suspense>
);

export default function CalculatorAboveFold() {
 const { calcolatoreSubTab } = useNavigation();
 const { seoLanding } = useTabContent();
 const { t, locale } = useTranslation();
 const pathname = window.location.pathname;
 const onCalculatorIndex = isCalculatorIndexPath(pathname);
 const showCalculatorHeading = calcolatoreSubTab === 'calculator'
  && seoLanding !== 'new-frontier-over20km'
  && seoLanding !== 'seasonal-vs-annual-naspi';

 return (
  <>
   <DesktopTopBannerSlot />
   {showCalculatorHeading && (
    <div className="space-y-8">
     <h1 className="text-xl sm:text-2xl font-extrabold font-display text-heading tracking-tight mb-1">
      {withYear(t(onCalculatorIndex ? 'seoContent.calculatorIndex.title' : 'seoContent.calculator.title'), defaultTicinoCalculatorTaxYear())}
     </h1>
     <p className="text-sm text-muted mb-4">
      {onCalculatorIndex ? calculatorEntryCopy[locale].intro : t('seoContent.calculator.subtitle')}
      {isLocaleRoot(pathname) && <> {' '}<a className="font-semibold text-link underline" href={calculatorIndexPath(locale)}>{calculatorEntryCopy[locale].link}</a></>}
     </p>

     {/* Keep the regime warning outside the lazy calculator bundle: it is
         visible before any calculation UI and prevents readers from applying
         the Italy-Switzerland result to another border regime. */}
     <p className="text-xs text-muted mb-4 border-l-2 border-edge pl-3" data-testid="calculator-regime-scope">
      {t('calculator.regimeScope.notice')}
     </p>
    </div>
   )}
  </>
 );
}
