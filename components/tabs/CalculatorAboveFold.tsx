import { Suspense, useState } from 'react';
import { lazyRetry } from '@/services/lazyRetry';
import { useNavigation } from '@/services/NavigationContext';
import { useTabContent } from '@/services/TabContentContext';
import { useTranslation } from '@/services/i18n';
import { isLocaleRoot } from '@/services/router';
import { calculatorEntryCopy } from '@/services/calculatorEntryCopy';
import { calculatorIndexPath, isCalculatorIndexPath } from '@/services/calculatorIndexPath';
import { headlineYear, withYear } from '@/services/seo/tariffYearTitle';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import Tables2027Notice from '@/components/fisco/Tables2027Notice';
import {
 CALCULATOR_SCOPE_NOTICE_CLASS,
 CALCULATOR_SCOPE_NOTICE_ID,
 CALCULATOR_SCOPE_NOTICE_TEST_ID,
} from '@/services/staticFallbackHandoff';


// Keep the GPT/manual-ad lifecycle out of the calculator entry chunk. The
// fallback reserves the same 90px desktop footprint so it does not shift the
// heading while its independent ad chunk loads.
const DesktopTopBanner = lazyRetry(() => import('@/components/shared/DesktopTopBanner'));
const DesktopTopBannerSlot = () => (
 <Suspense fallback={<div aria-hidden="true" className="hidden lg:block w-full text-center mb-4 min-h-[90px] [contain:layout]" />}>
  <DesktopTopBanner />
 </Suspense>
);

function CalculatorScopeNotice({ copy }: { copy: string }) {
 // The shell owns the notice until bootstrap moves it into this host. Until then
 // an invisible copy keeps its exact place: an empty host let the calculator
 // below it jump down by the height of the notice when the shell left.
 // A client navigation mounts a regular React paragraph.
 const [fromShell] = useState(() => Boolean(document.querySelector(`#loading-shell p#${CALCULATOR_SCOPE_NOTICE_ID}`)));
 if (fromShell) {
  return (
   <div className="contents" data-calculator-scope-host="">
    <p aria-hidden="true" className={CALCULATOR_SCOPE_NOTICE_CLASS} style={{ visibility: 'hidden' }}>{copy}</p>
   </div>
  );
 }
 return <p className={CALCULATOR_SCOPE_NOTICE_CLASS} data-testid={CALCULATOR_SCOPE_NOTICE_TEST_ID}>{copy}</p>;
}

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
      {withYear(t(onCalculatorIndex ? 'seoContent.calculatorIndex.title' : 'seoContent.calculator.title'), headlineYear())}
     </h1>
     <p className="text-sm text-muted mb-4">
      {onCalculatorIndex ? calculatorEntryCopy[locale].intro : t('seoContent.calculator.subtitle')}
      {isLocaleRoot(pathname) && <> {' '}<a className="font-semibold text-link underline" href={calculatorIndexPath(locale)}>{calculatorEntryCopy[locale].link}</a></>}
     </p>
     <Tables2027Notice calculatorYear={defaultTicinoCalculatorTaxYear()} />

     <CalculatorScopeNotice key={locale} copy={t('calculator.regimeScope.notice')} />
    </div>
   )}
  </>
 );
}
