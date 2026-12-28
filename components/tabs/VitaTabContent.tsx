import React, { Suspense } from 'react';
import { lazyRetry } from '@/services/lazyRetry';
import { useTranslation } from '@/services/i18n';
import { headlineYear, withHeadlineYear } from '@/services/seo/tariffYearTitle';
import { useNavigation } from '@/services/NavigationContext';
import { useTabContent } from '@/services/TabContentContext';
import { SkeletonComparator } from '@/components/shared/Skeletons';
import DataFreshness from '@/components/shared/DataFreshness';
import { TitledSection, ToolSuspense } from '@/components/shared/StaticPageFrame';

const AdSenseBanner = lazyRetry(() => import('@/components/shared/AdSenseBanner'));
import { AD_SLOTS } from '@/services/adsenseSlots';
const SeoContentBlock = lazyRetry(() => import('@/components/shared/SeoContentBlock'));
const FrontierGuide = lazyRetry(() => import('@/components/guide/FrontierGuide'));
const TicinoCompanies = lazyRetry(() => import('@/components/vita/TicinoCompanies'));
const NurseryComparator = lazyRetry(() => import('@/components/comparators/NurseryComparator'));
const TransportCalculator = lazyRetry(() => import('@/components/vita/TransportCalculator'));

export default function VitaTabContent() {
 const { t, locale } = useTranslation();
 const { vitaSubTab } = useNavigation();
 const { userProfile, authUser } = useTabContent();
 const isVitaLanding = typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/vivere-in-ticino';
 const sectionTitle = t(vitaSubTab === 'municipalities' ? 'guide.tabs.municipalities' : 'seoContent.vita.title');
 const heading = isVitaLanding ? withHeadlineYear(sectionTitle, headlineYear()) : sectionTitle;

 return (
 <div className="max-w-7xl mx-auto">
 <TitledSection title={(
 <div data-speakable>
 <h1 className="text-base sm:text-2xl font-bold font-display text-heading mb-2 sm:mb-4">{heading}</h1>
 </div>
 )}>
 <DataFreshness dateKind="reviewed" source={t('freshness.source.bfs')} sourceUrl={`https://www.bfs.admin.ch/${locale}/`} variant="badge" />
 <Suspense fallback={<div className="min-h-[44px]" />}>
 <SeoContentBlock context="vita" />
 </Suspense>
 {vitaSubTab === 'living-ch' ? (
 <FrontierGuide activeSection="living-ch" />
 ) : vitaSubTab === 'living-it' ? (
 <FrontierGuide activeSection="living-it" />
 ) : vitaSubTab === 'companies' ? (
 <ToolSuspense fallback={<SkeletonComparator />}><TicinoCompanies /></ToolSuspense>
 ) : vitaSubTab === 'schools' ? (
 <FrontierGuide activeSection="schools" />
 ) : vitaSubTab === 'nursery' ? (
 <NurseryComparator key={authUser?.uid ?? 'anonymous'} userProfile={userProfile} />
 ) : vitaSubTab === 'places' ? (
 <FrontierGuide activeSection="places" />
 ) : vitaSubTab === 'transport' ? (
 <TransportCalculator />
 ) : vitaSubTab === 'municipalities' ? (
 <FrontierGuide activeSection="municipalities" />
 ) : null}

 {/* AdSense — bottom multiplex */}
 <Suspense fallback={null}>
 <AdSenseBanner adSlot={AD_SLOTS.ARTICLE_END_MULTIPLEX.slot} adFormat={AD_SLOTS.ARTICLE_END_MULTIPLEX.format} className="mt-8 mb-4" />
 </Suspense>
 </TitledSection>
 </div>
 );
}
