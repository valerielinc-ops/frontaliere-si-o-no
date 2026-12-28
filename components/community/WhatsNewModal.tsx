import { useState, useEffect, useCallback, useMemo, type MouseEvent, type CSSProperties } from 'react';
import { useEscapeToClose } from '@/components/shared/useEscapeToClose';
import { Bell, X, Sparkles, Zap, Bug, ChevronRight, PartyPopper, Trophy, Flame, CheckCircle2 } from 'lucide-react';
import { useTranslation, useLocale, useTranslationNamespace, type Locale } from '@/services/i18n';
import { calculatorIndexPath } from '@/services/calculatorIndexPath';
import { useNavigationOptional } from '@/services/NavigationContext';
import { buildPath, JOB_BOARD_CANTON_AGGREGATE, type AppRoute } from '@/services/router';
import { buildPharmacyPath, parsePharmacyRoute } from '@/services/pharmacies/routePaths';
import {
 ACHIEVEMENTS,
 LEVEL_TITLES,
 loadState,
 getLevel,
} from '@/services/gamificationService';

// ─── Types ───────────────────────────────────────────────────────────────

type ReleaseItemType = 'feature' | 'improvement' | 'fix';

interface ReleaseItem {
 type: ReleaseItemType;
 titleKey: string;
 descKey: string;
 link?: { tab: string; subTab?: string };
 /** Localized in-app destination for the release item. */
 route?: AppRoute;
 /** Absolute path to a standalone static page outside the SPA tab system (e.g. /moduli/...). Mutually exclusive with `link`. */
 href?: string | ((locale: Locale) => string);
}

interface Release {
 version: string;
 date: string;
 titleKey: string;
 items: ReleaseItem[];
}

// ─── Release Notes Data ──────────────────────────────────────────────────
// Add new releases at the TOP of this array (newest first).

export const RELEASES: Release[] = [
  {
    version: '3.105.0',
    date: '2026-12-28',
    titleKey: 'whatsNew.v31050.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31050.festivals.title',
        descKey: 'whatsNew.v31050.festivals.desc',
      },
    ],
  },
  {
    version: '3.104.2',
    date: '2026-12-22',
    titleKey: 'whatsNew.v31042.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31042.healthPremiums.title',
        descKey: 'whatsNew.v31042.healthPremiums.desc',
        route: { activeTab: 'confronti', confrontiSubTab: 'health' },
      },
    ],
  },
  {
    version: '3.104.1',
    date: '2026-12-22',
    titleKey: 'whatsNew.v31041.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31041.eocLinks.title',
        descKey: 'whatsNew.v31041.eocLinks.desc',
      },
    ],
  },
  {
    version: '3.104.0',
    date: '2026-12-22',
    titleKey: 'whatsNew.v31040.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31040.weekend.title',
        descKey: 'whatsNew.v31040.weekend.desc',
        route: { activeTab: 'job-board', jobBoardCanton: 'TI' },
      },
    ],
  },
  {
    version: '3.103.5',
    date: '2026-12-22',
    titleKey: 'whatsNew.v31035.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31035.banks.title',
        descKey: 'whatsNew.v31035.banks.desc',
      },
    ],
  },
  {
    version: '3.103.4',
    date: '2026-12-22',
    titleKey: 'whatsNew.v31034.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31034.healthContribution.title',
        descKey: 'whatsNew.v31034.healthContribution.desc',
      },
    ],
  },
  {
    version: '3.103.3',
    date: '2026-12-21',
    titleKey: 'whatsNew.v31033.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31033.eoc.title',
        descKey: 'whatsNew.v31033.eoc.desc',
      },
    ],
  },
  {
    version: '3.103.2',
    date: '2026-12-21',
    titleKey: 'whatsNew.v31032.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31032.exchange.title',
        descKey: 'whatsNew.v31032.exchange.desc',
      },
    ],
  },
  {
    version: '3.103.1',
    date: '2026-12-21',
    titleKey: 'whatsNew.v31031.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31031.withholding.title',
        descKey: 'whatsNew.v31031.withholding.desc',
        href: calculatorIndexPath,
      },
    ],
  },
  {
    version: '3.103.0',
    date: '2026-12-18',
    titleKey: 'whatsNew.v31030.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31030.similarJobs.title',
        descKey: 'whatsNew.v31030.similarJobs.desc',
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v31030.spontaneous.title',
        descKey: 'whatsNew.v31030.spontaneous.desc',
      },
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31030.answerMemory.title',
        descKey: 'whatsNew.v31030.answerMemory.desc',
      },
    ],
  },
  {
    version: '3.102.9',
    date: '2026-12-18',
    titleKey: 'whatsNew.v31029.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31029.payOnSubmit.title',
        descKey: 'whatsNew.v31029.payOnSubmit.desc',
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v31029.pasteLink.title',
        descKey: 'whatsNew.v31029.pasteLink.desc',
      },
    ],
  },
  {
    version: '3.102.8',
    date: '2026-12-10',
    titleKey: 'whatsNew.v31028.title',
    items: [{
      type: 'improvement',
      titleKey: 'whatsNew.v31028.salaryEntry.title',
      descKey: 'whatsNew.v31028.salaryEntry.desc',
    }],
  },
  {
    version: '3.102.6',
    date: '2026-12-10',
    titleKey: 'whatsNew.v31026.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31026.fuelPrices.title',
        descKey: 'whatsNew.v31026.fuelPrices.desc',
      },
    ],
  },
  {
    version: '3.102.5',
    date: '2026-12-07',
    titleKey: 'whatsNew.v31025.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31025.candidateProfile.title',
        descKey: 'whatsNew.v31025.candidateProfile.desc',
        link: { tab: 'profile' },
      },
    ],
  },
  {
    version: '3.102.4',
    date: '2026-12-07',
    titleKey: 'whatsNew.v31024.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31024.profileCv.title',
        descKey: 'whatsNew.v31024.profileCv.desc',
        link: { tab: 'profile' },
      },
    ],
  },
  {
    version: '3.102.3',
    date: '2026-12-06',
    titleKey: 'whatsNew.v31023.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31023.fiscal2026.title',
        descKey: 'whatsNew.v31023.fiscal2026.desc',
        link: { tab: 'calculator' },
      },
    ],
  },
  {
    version: '3.102.2',
    date: '2026-11-13',
    titleKey: 'whatsNew.v31022.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31022.inbound-forward.title',
        descKey: 'whatsNew.v31022.inbound-forward.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.102.1',
    date: '2026-11-13',
    titleKey: 'whatsNew.v31021.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31021.cv-affinity.title',
        descKey: 'whatsNew.v31021.cv-affinity.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.102.0',
    date: '2026-11-13',
    titleKey: 'whatsNew.v31020.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31020.sinteticaAts.title',
        descKey: 'whatsNew.v31020.sinteticaAts.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.101.4',
    date: '2026-11-13',
    titleKey: 'whatsNew.v31014.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31014.jobMap.title',
        descKey: 'whatsNew.v31014.jobMap.desc',
        route: { activeTab: 'job-board', jobBoardCanton: JOB_BOARD_CANTON_AGGREGATE },
      },
    ],
  },
  {
    version: '3.101.3',
    date: '2026-11-12',
    titleKey: 'whatsNew.v31013.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31013.job-affinity.title',
        descKey: 'whatsNew.v31013.job-affinity.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.101.2',
    date: '2026-11-12',
    titleKey: 'whatsNew.v31012.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31012.assisted-application.title',
        descKey: 'whatsNew.v31012.assisted-application.desc',
        href: '/automatizza-ricerca-lavoro-svizzera/',
      },
    ],
  },
  {
    version: '3.101.1',
    date: '2026-11-11',
    titleKey: 'whatsNew.v31011.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31011.swissEgress.title',
        descKey: 'whatsNew.v31011.swissEgress.desc',
        href: '/automatizza-ricerca-lavoro-svizzera/',
      },
    ],
  },
  {
    version: '3.101.0',
    date: '2026-11-05',
    titleKey: 'whatsNew.v31010.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v31010.houseAds.title',
        descKey: 'whatsNew.v31010.houseAds.desc',
        href: '/automatizza-ricerca-lavoro-svizzera/',
      },
    ],
  },
  {
    version: '3.100.2',
    date: '2026-11-04',
    titleKey: 'whatsNew.v31002.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31002.postal.title',
        descKey: 'whatsNew.v31002.postal.desc',
        link: { tab: 'job-board' },
      },
      {
        type: 'fix',
        titleKey: 'whatsNew.v31002.concierge.title',
        descKey: 'whatsNew.v31002.concierge.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.100.1',
    date: '2026-11-04',
    titleKey: 'whatsNew.v31001.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v31001.use-sumup-for.title',
        descKey: 'whatsNew.v31001.use-sumup-for.desc',
        href: '/automatizza-ricerca-lavoro-svizzera/',
      },
    ],
  },
  {
    version: '3.100.0',
    date: '2026-11-03',
    titleKey: 'whatsNew.v31000.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v31000.guides.title',
        descKey: 'whatsNew.v31000.guides.desc',
        href: '/guida-frontaliere/',
      },
    ],
  },
  {
    version: '3.99.17',
    date: '2026-11-03',
    titleKey: 'whatsNew.v39917.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v39917.socialHub.title', descKey: 'whatsNew.v39917.socialHub.desc', link: { tab: 'social-hub' } },
    ],
  },
  {
    version: '3.99.16',
    date: '2026-11-03',
    titleKey: 'whatsNew.v39916.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v39916.creatives.title', descKey: 'whatsNew.v39916.creatives.desc', href: '/automatizza-ricerca-lavoro-svizzera/' },
    ],
  },
  {
    version: '3.99.15',
    date: '2026-11-03',
    titleKey: 'whatsNew.v39915.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v39915.concierge.title', descKey: 'whatsNew.v39915.concierge.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.14',
    date: '2026-11-02',
    titleKey: 'whatsNew.v39914.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v39914.discovery.title', descKey: 'whatsNew.v39914.discovery.desc', href: '/cerca-lavoro-svizzera/' },
    ],
  },
  {
    version: '3.99.13',
    date: '2026-11-02',
    titleKey: 'whatsNew.v39913.title',
    items: [
      { type: 'fix', titleKey: 'whatsNew.v39913.ads.title', descKey: 'whatsNew.v39913.ads.desc', href: '/automatizza-ricerca-lavoro-svizzera/' },
    ],
  },
  {
    version: '3.99.12',
    date: '2026-11-02',
    titleKey: 'whatsNew.v39912.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v39912.directEmployers.title', descKey: 'whatsNew.v39912.directEmployers.desc', link: { tab: 'direct-employers' } },
    ],
  },
  {
    version: '3.99.11',
    date: '2026-11-01',
    titleKey: 'whatsNew.v39911.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v39911.applicationResidence.title', descKey: 'whatsNew.v39911.applicationResidence.desc', link: { tab: 'profile' } },
    ],
  },
  {
    version: '3.99.10',
    date: '2026-10-31',
    titleKey: 'whatsNew.v39910.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v39910.authors.title', descKey: 'whatsNew.v39910.authors.desc', link: { tab: 'autore' } },
    ],
  },
  {
    version: '3.99.9',
    date: '2026-10-30',
    titleKey: 'whatsNew.v3999.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3999.jobSave.title', descKey: 'whatsNew.v3999.jobSave.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.8',
    date: '2026-10-29',
    titleKey: 'whatsNew.v3998.title',
    items: [
      { type: 'fix', titleKey: 'whatsNew.v3998.jobDetails.title', descKey: 'whatsNew.v3998.jobDetails.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.7',
    date: '2026-10-23',
    titleKey: 'whatsNew.v3997.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3997.resumeSearch.title', descKey: 'whatsNew.v3997.resumeSearch.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.6',
    date: '2026-10-21',
    titleKey: 'whatsNew.v3996.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3996.jobViewers.title', descKey: 'whatsNew.v3996.jobViewers.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.5',
    date: '2026-10-20',
    titleKey: 'whatsNew.v3995.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3995.fuelTrip.title', descKey: 'whatsNew.v3995.fuelTrip.desc', link: { tab: 'stats', subTab: 'fuel-prices' } },
    ],
  },
  {
    version: '3.99.4',
    date: '2026-10-20',
    titleKey: 'whatsNew.v3994.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3994.regionalJobs.title', descKey: 'whatsNew.v3994.regionalJobs.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.3',
    date: '2026-10-20',
    titleKey: 'whatsNew.v3993.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3993.professionJourney.title', descKey: 'whatsNew.v3993.professionJourney.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.2',
    date: '2026-10-20',
    titleKey: 'whatsNew.v3992.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3992.returnVisit.title', descKey: 'whatsNew.v3992.returnVisit.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.1',
    date: '2026-10-19',
    titleKey: 'whatsNew.v3991.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3991.conciergeProximity.title', descKey: 'whatsNew.v3991.conciergeProximity.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.99.0',
    date: '2026-10-19',
    titleKey: 'whatsNew.v3990.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3990.conciergeCheckout.title', descKey: 'whatsNew.v3990.conciergeCheckout.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.98.10',
    date: '2026-10-18',
    titleKey: 'whatsNew.v39810.title',
    items: [
      { type: 'fix', titleKey: 'whatsNew.v39810.municipalArchives.title', descKey: 'whatsNew.v39810.municipalArchives.desc' },
    ],
  },
  {
    version: '3.98.9',
    date: '2026-10-18',
    titleKey: 'whatsNew.v3989.title',
    items: [
      { type: 'fix', titleKey: 'whatsNew.v3989.pharmacyArchive.title', descKey: 'whatsNew.v3989.pharmacyArchive.desc', href: '/farmacie-di-turno/settimana/2026-09-14/' },
    ],
  },
  {
    version: '3.98.8',
    date: '2026-10-14',
    titleKey: 'whatsNew.v3988.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3988.contextualLinks.title', descKey: 'whatsNew.v3988.contextualLinks.desc', link: { tab: 'blog' } },
    ],
  },
  {
    version: '3.98.7',
    date: '2026-10-07',
    titleKey: 'whatsNew.v3987.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3987.cantonArticles.title', descKey: 'whatsNew.v3987.cantonArticles.desc', link: { tab: 'blog' } },
    ],
  },
  {
    version: '3.98.6',
    date: '2026-10-05',
    titleKey: 'whatsNew.v3986.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3986.classicAscona.title', descKey: 'whatsNew.v3986.classicAscona.desc', href: '/eventi/ticino/' },
    ],
  },
  {
    version: '3.98.5',
    date: '2026-10-04',
    titleKey: 'whatsNew.v3985.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3985.keptDocuments.title', descKey: 'whatsNew.v3985.keptDocuments.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.98.4',
    date: '2026-10-04',
    titleKey: 'whatsNew.v3984.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3984.personalData.title', descKey: 'whatsNew.v3984.personalData.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.98.3',
    date: '2026-10-04',
    titleKey: 'whatsNew.v3983.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3983.coverCredits.title', descKey: 'whatsNew.v3983.coverCredits.desc', link: { tab: 'blog' } },
    ],
  },
  {
    version: '3.98.1',
    date: '2026-10-03',
    titleKey: 'whatsNew.v3981.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3981.fitNotice.title', descKey: 'whatsNew.v3981.fitNotice.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.98.0',
    date: '2026-10-02',
    titleKey: 'whatsNew.v3980.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3980.cvReview.title', descKey: 'whatsNew.v3980.cvReview.desc', link: { tab: 'job-board' } },
      { type: 'improvement', titleKey: 'whatsNew.v3980.swissDocuments.title', descKey: 'whatsNew.v3980.swissDocuments.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.97.3',
    date: '2026-10-02',
    titleKey: 'whatsNew.v3973.title',
    items: [
      { type: 'fix', titleKey: 'whatsNew.v3973.jobPreview.title', descKey: 'whatsNew.v3973.jobPreview.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.97.2',
    date: '2026-10-02',
    titleKey: 'whatsNew.v3972.title',
    items: [
      { type: 'feature', titleKey: 'whatsNew.v3972.assistedDocuments.title', descKey: 'whatsNew.v3972.assistedDocuments.desc', link: { tab: 'job-board' } },
    ],
  },
  {
    version: '3.97.1',
    date: '2026-10-01',
    titleKey: 'whatsNew.v3971.title',
    items: [
      { type: 'improvement', titleKey: 'whatsNew.v3971.readableJobs.title', descKey: 'whatsNew.v3971.readableJobs.desc', link: { tab: 'job-board' } },
      { type: 'improvement', titleKey: 'whatsNew.v3971.tools.title', descKey: 'whatsNew.v3971.tools.desc' },
    ],
  },
  {
    version: '3.97.0',
    date: '2026-10-01',
    titleKey: 'whatsNew.v3970.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3970.assistedAutomation.title',
        descKey: 'whatsNew.v3970.assistedAutomation.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.96.9',
    date: '2026-09-29',
    titleKey: 'whatsNew.v3969.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3969.assistedConcierge.title',
        descKey: 'whatsNew.v3969.assistedConcierge.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.96.8',
    date: '2026-09-26',
    titleKey: 'whatsNew.v3968.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3968.applicationIntent.title',
        descKey: 'whatsNew.v3968.applicationIntent.desc',
        link: { tab: 'job-board' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3968.applicationIntentPrivacy.title',
        descKey: 'whatsNew.v3968.applicationIntentPrivacy.desc',
      },
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3968.applicationIntentDigest.title',
        descKey: 'whatsNew.v3968.applicationIntentDigest.desc',
      },
    ],
  },
  {
    version: '3.96.7',
    date: '2026-09-22',
    titleKey: 'whatsNew.v3967.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3967.vehicleObservatory.title',
        descKey: 'whatsNew.v3967.vehicleObservatory.desc',
        link: { tab: 'stats', subTab: 'overview' },
      },
    ],
  },
  {
    version: '3.96.6',
    date: '2026-09-18',
    titleKey: 'whatsNew.v3966.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3966.rewardedApply.title',
        descKey: 'whatsNew.v3966.rewardedApply.desc',
        link: { tab: 'job-board' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3966.jobSearchLoop.title',
        descKey: 'whatsNew.v3966.jobSearchLoop.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.96.5',
    date: '2026-09-12',
    titleKey: 'whatsNew.v3965.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3965.stabioPetition.title',
        descKey: 'whatsNew.v3965.stabioPetition.desc',
        link: { tab: 'petition' },
      },
    ],
  },
  {
    version: '3.96.4',
    date: '2026-09-12',
    titleKey: 'whatsNew.v3964.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3964.employerInsights.title',
        descKey: 'whatsNew.v3964.employerInsights.desc',
      },
    ],
  },
  {
    version: '3.96.3',
    date: '2026-09-11',
    titleKey: 'whatsNew.v3963.title',
    items: [
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3963.employerInsights.title',
        descKey: 'whatsNew.v3963.employerInsights.desc',
      },
    ],
  },
  {
    version: '3.96.2',
    date: '2026-09-09',
    titleKey: 'whatsNew.v3962.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3962.fuelCompare.title',
        descKey: 'whatsNew.v3962.fuelCompare.desc',
        link: { tab: 'stats', subTab: 'fuel-prices' },
      },
    ],
  },
  {
    version: '3.96.1',
    date: '2026-09-03',
    titleKey: 'whatsNew.v3961.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v3961.seo.title',
        descKey: 'whatsNew.v3961.seo.desc',
        link: { tab: 'blog' },
      },
      {
        type: 'fix',
        titleKey: 'whatsNew.v3961.blog.title',
        descKey: 'whatsNew.v3961.blog.desc',
        link: { tab: 'blog' },
      },
    ],
  },
{
    version: '3.96.0',
    date: '2026-08-31',
    titleKey: 'whatsNew.v3960.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3960.pharmacyHub.title',
        descKey: 'whatsNew.v3960.pharmacyHub.desc',
        href: '/farmacie/',
      },
    ],
  },
  {
    version: '3.95.1',
    date: '2026-08-31',
    titleKey: 'whatsNew.v3951.title',
    items: [
      {
        type: 'fix',
        titleKey: 'whatsNew.v3951.email.title',
        descKey: 'whatsNew.v3951.email.desc',
      },
    ],
  },
  {
    version: '3.95.0',
    date: '2026-08-24',
    titleKey: 'whatsNew.v3950.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3950.comuniCompare.title',
        descKey: 'whatsNew.v3950.comuniCompare.desc',
        href: '/tasse-frontalieri-comune/',
      },
    ],
  },
  {
    version: '3.94.0',
    date: '2026-08-24',
    titleKey: 'whatsNew.v3940.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3940.telegramCta.title',
        descKey: 'whatsNew.v3940.telegramCta.desc',
      },
    ],
  },
  {
    version: '3.93.0',
    date: '2026-08-24',
    titleKey: 'whatsNew.v3930.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3930.preferredSource.title',
        descKey: 'whatsNew.v3930.preferredSource.desc',
      },
    ],
  },
  {
    version: '3.92.0',
    date: '2026-08-12',
    titleKey: 'whatsNew.v3920.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3920.communications.title',
        descKey: 'whatsNew.v3920.communications.desc',
        href: '/comunicazioni/',
      },
    ],
  },
  {
    version: '3.91.0',
    date: '2026-08-05',
    titleKey: 'whatsNew.v3910.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3910.applyReceipt.title',
        descKey: 'whatsNew.v3910.applyReceipt.desc',
      },
    ],
  },
  {
    version: '3.90.0',
    date: '2026-07-29',
    titleKey: 'whatsNew.v3900.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3900.austrianBorderMunicipality.title',
        descKey: 'whatsNew.v3900.austrianBorderMunicipality.desc',
      },
    ],
  },
  {
    version: '3.89.0',
    date: '2026-07-29',
    titleKey: 'whatsNew.v3890.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3890.liechtensteinBorderMunicipality.title',
        descKey: 'whatsNew.v3890.liechtensteinBorderMunicipality.desc',
      },
    ],
  },
  {
    version: '3.88.0',
    date: '2026-07-29',
    titleKey: 'whatsNew.v3880.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3880.germanBorderMunicipality.title',
        descKey: 'whatsNew.v3880.germanBorderMunicipality.desc',
      },
    ],
  },
  {
    version: '3.87.0',
    date: '2026-07-28',
    titleKey: 'whatsNew.v3870.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3870.frenchBorderMunicipality.title',
        descKey: 'whatsNew.v3870.frenchBorderMunicipality.desc',
      },
    ],
  },
  {
    version: '3.86.0',
    date: '2026-07-27',
    titleKey: 'whatsNew.v3860.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3860.selfCertSwiss.title',
        descKey: 'whatsNew.v3860.selfCertSwiss.desc',
        href: '/moduli/autocertificazione-candidatura/',
      },
    ],
  },
  {
    version: '3.85.0',
    date: '2026-07-27',
    titleKey: 'whatsNew.v3850.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3850.savedJobsAccount.title',
        descKey: 'whatsNew.v3850.savedJobsAccount.desc',
        link: { tab: 'job-board' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3850.savedJobsDigest.title',
        descKey: 'whatsNew.v3850.savedJobsDigest.desc',
        link: { tab: 'account' },
      },
    ],
  },
  {
    version: '3.84.0',
    date: '2026-07-27',
    titleKey: 'whatsNew.v3840.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3840.guestCheckout.title',
        descKey: 'whatsNew.v3840.guestCheckout.desc',
        link: { tab: 'subscribe' },
      },
    ],
  },
  {
    version: '3.83.0',
    date: '2026-07-27',
    titleKey: 'whatsNew.v3830.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3830.selfCertForms.title',
        descKey: 'whatsNew.v3830.selfCertForms.desc',
        href: '/moduli/autocertificazione-candidatura/',
      },
    ],
  },
  {
    version: '3.82.0',
    date: '2026-07-20',
    titleKey: 'whatsNew.v3820.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3820.seasonalNaspi.title',
        descKey: 'whatsNew.v3820.seasonalNaspi.desc',
        link: { tab: 'calculator', subTab: 'calculator' },
      },
    ],
  },
  {
    version: '3.81.0',
    date: '2026-07-20',
    titleKey: 'whatsNew.v3810.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3810.consultingPayment.title',
        descKey: 'whatsNew.v3810.consultingPayment.desc',
        link: { tab: 'consulting' },
      },
    ],
  },
  {
    version: '3.80.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3800.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3800.minimumWage.title',
        descKey: 'whatsNew.v3800.minimumWage.desc',
        link: { tab: 'stats', subTab: 'salary-compare' },
      },
    ],
  },
  {
    version: '3.79.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3790.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3790.fiscalMunicipality.title',
        descKey: 'whatsNew.v3790.fiscalMunicipality.desc',
      },
    ],
  },
  {
    version: '3.78.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3780.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3780.frontaliereWizard.title',
        descKey: 'whatsNew.v3780.frontaliereWizard.desc',
        link: { tab: 'frontaliere-wizard' },
      },
    ],
  },
  {
    version: '3.77.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3770.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3770.checklist.title',
        descKey: 'whatsNew.v3770.checklist.desc',
        link: { tab: 'gamification' },
      },
    ],
  },
  {
    version: '3.76.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3760.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3760.telegram.title',
        descKey: 'whatsNew.v3760.telegram.desc',
      },
    ],
  },
  {
    version: '3.75.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3750.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3750.professionCities.title',
        descKey: 'whatsNew.v3750.professionCities.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.73.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3730.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3730.embedWidgets.title',
        descKey: 'whatsNew.v3730.embedWidgets.desc',
      },
    ],
  },
  {
    version: '3.72.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3720.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3720.holidays.title',
        descKey: 'whatsNew.v3720.holidays.desc',
        link: { tab: 'guida' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3720.salaryByAge.title',
        descKey: 'whatsNew.v3720.salaryByAge.desc',
        link: { tab: 'stats', subTab: 'salary-compare' },
      },
    ],
  },
  {
    version: '3.71.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3710.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3710.salaryAlert.title',
        descKey: 'whatsNew.v3710.salaryAlert.desc',
        link: { tab: 'calculator' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3710.municipalTax.title',
        descKey: 'whatsNew.v3710.municipalTax.desc',
        link: { tab: 'calculator' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3710.cantonCompare.title',
        descKey: 'whatsNew.v3710.cantonCompare.desc',
        link: { tab: 'calculator' },
      },
      {
        type: 'feature',
        titleKey: 'whatsNew.v3710.consulting.title',
        descKey: 'whatsNew.v3710.consulting.desc',
        link: { tab: 'consulting' },
      },
    ],
  },
  {
    version: '3.70.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3700.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3700.employerProfiles.title',
        descKey: 'whatsNew.v3700.employerProfiles.desc',
        link: { tab: 'job-board' },
      },
    ],
  },
  {
    version: '3.68.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3680.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3680.salaryLandings.title',
        descKey: 'whatsNew.v3680.salaryLandings.desc',
        link: { tab: 'stats', subTab: 'salary-compare' },
      },
    ],
  },
  {
    version: '3.67.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3670.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3670.facilities.title',
        descKey: 'whatsNew.v3670.facilities.desc',
      },
    ],
  },
  {
    version: '3.66.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3660.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3660.exchange-ssg.title',
        descKey: 'whatsNew.v3660.exchange-ssg.desc',
      },
    ],
  },
  {
    version: '3.65.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3650.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3650.comparators.title',
        descKey: 'whatsNew.v3650.comparators.desc',
        link: { tab: 'confronti', subTab: 'health' },
      },
      {
        type: 'improvement',
        titleKey: 'whatsNew.v3650.affiliate.title',
        descKey: 'whatsNew.v3650.affiliate.desc',
      },
    ],
  },
  {
    version: '3.64.0',
    date: '2026-07-19',
    titleKey: 'whatsNew.v3640.title',
    items: [
      {
        type: 'feature',
        titleKey: 'whatsNew.v3640.employerCta.title',
        descKey: 'whatsNew.v3640.employerCta.desc',
        link: { tab: 'for-employers' },
      },
    ],
  },
 {
 version: '3.63.0',
 date: '2026-07-19',
 titleKey: 'whatsNew.v3630.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3630.savedJobs.title',
 descKey: 'whatsNew.v3630.savedJobs.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3630.savedNudge.title',
 descKey: 'whatsNew.v3630.savedNudge.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.62.0',
 date: '2026-07-17',
 titleKey: 'whatsNew.v3620.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3620.payFirstFunnel.title',
 descKey: 'whatsNew.v3620.payFirstFunnel.desc',
 link: { tab: 'for-employers' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3620.perAdPricing.title',
 descKey: 'whatsNew.v3620.perAdPricing.desc',
 link: { tab: 'for-employers' },
 },
 ],
 },
 {
 version: '3.61.0',
 date: '2026-07-17',
 titleKey: 'whatsNew.v3610.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3610.boardFilterAlert.title',
 descKey: 'whatsNew.v3610.boardFilterAlert.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3610.alertPause.title',
 descKey: 'whatsNew.v3610.alertPause.desc',
 link: { tab: 'profile' },
 },
{
 type: 'feature',
 titleKey: 'whatsNew.v3610.calcJobBridge.title',
 descKey: 'whatsNew.v3610.calcJobBridge.desc',
 link: { tab: 'calculator' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3610.authorCv.title',
 descKey: 'whatsNew.v3610.authorCv.desc',
 },
 ],
 },
 {
 version: '3.60.0',
 date: '2026-07-16',
 titleKey: 'whatsNew.v3600.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3600.cantonWithholding.title',
 descKey: 'whatsNew.v3600.cantonWithholding.desc',
 link: { tab: 'stats', subTab: 'salary-compare' },
 },
 ],
 },
 {
 version: '3.59.0',
 date: '2026-07-08',
 titleKey: 'whatsNew.v3590.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3590.subscribeRedesign.title',
 descKey: 'whatsNew.v3590.subscribeRedesign.desc',
 link: { tab: 'subscribe' },
 },
 ],
 },
 {
 version: '3.58.0',
 date: '2026-07-06',
 titleKey: 'whatsNew.v3580.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3580.taxHub.title',
 descKey: 'whatsNew.v3580.taxHub.desc',
 link: { tab: 'fisco', subTab: 'withholding-rates' },
 },
 ],
 },
 {
 version: '3.57.0',
 date: '2026-07-04',
 titleKey: 'whatsNew.v3570.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3570.frontalierePillar.title',
 descKey: 'whatsNew.v3570.frontalierePillar.desc',
 link: { tab: 'guida' },
 },
 ],
 },
 {
 version: '3.56.0',
 date: '2026-07-03',
 titleKey: 'whatsNew.v3560.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3560.borderWaitRanking.title',
 descKey: 'whatsNew.v3560.borderWaitRanking.desc',
 link: { tab: 'blog' },
 },
 ],
 },
 {
 version: '3.55.0',
 date: '2026-06-29',
 titleKey: 'whatsNew.v3550.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3550.fastLoading.title',
 descKey: 'whatsNew.v3550.fastLoading.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.54.0',
 date: '2026-06-22',
 titleKey: 'whatsNew.v3540.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3540.featureSurvey.title',
 descKey: 'whatsNew.v3540.featureSurvey.desc',
 },
 ],
 },
 {
 version: '3.53.0',
 date: '2026-06-17',
 titleKey: 'whatsNew.v3530.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3530.jobAdAlert.title',
 descKey: 'whatsNew.v3530.jobAdAlert.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.52.0',
 date: '2026-06-15',
 titleKey: 'whatsNew.v3520.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3520.cantonSalary.title',
 descKey: 'whatsNew.v3520.cantonSalary.desc',
 link: { tab: 'stats', subTab: 'salary-compare' },
 },
 ],
 },
 {
 version: '3.51.0',
 date: '2026-06-12',
 titleKey: 'whatsNew.v3510.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3510.sponsoredUpgrade.title',
 descKey: 'whatsNew.v3510.sponsoredUpgrade.desc',
 link: { tab: 'for-employers' },
 },
 ],
 },
 {
 version: '3.50.0',
 date: '2026-06-11',
 titleKey: 'whatsNew.v3500.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3500.publisherRedesign.title',
 descKey: 'whatsNew.v3500.publisherRedesign.desc',
 link: { tab: 'for-employers' },
 },
 ],
 },
 {
 version: '3.49.0',
 date: '2026-06-02',
 titleKey: 'whatsNew.v3490.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3490.svizzeraSection.title',
 descKey: 'whatsNew.v3490.svizzeraSection.desc',
 link: { tab: 'blog' },
 },
 ],
 },
 {
 version: '3.48.0',
 date: '2026-05-19',
 titleKey: 'whatsNew.v3480.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3480.jobAlertSimpler.title',
 descKey: 'whatsNew.v3480.jobAlertSimpler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3480.jobAlertNoPopup.title',
 descKey: 'whatsNew.v3480.jobAlertNoPopup.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3480.hospitalCrawlers.title',
 descKey: 'whatsNew.v3480.hospitalCrawlers.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3480.blogOpen.title',
 descKey: 'whatsNew.v3480.blogOpen.desc',
 link: { tab: 'blog' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3480.newsletterRotation.title',
 descKey: 'whatsNew.v3480.newsletterRotation.desc',
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3480.salaryLocales.title',
 descKey: 'whatsNew.v3480.salaryLocales.desc',
 link: { tab: 'calcolatore' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3480.fasterLoads.title',
 descKey: 'whatsNew.v3480.fasterLoads.desc',
 },
 ],
 },
 {
 version: '3.47.0',
 date: '2026-04-21',
 titleKey: 'whatsNew.v3470.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3470.fuelDaily.title',
 descKey: 'whatsNew.v3470.fuelDaily.desc',
 link: { tab: 'stats', subTab: 'fuel-prices' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3470.weeklyEmployers.title',
 descKey: 'whatsNew.v3470.weeklyEmployers.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3470.marketSnapshot.title',
 descKey: 'whatsNew.v3470.marketSnapshot.desc',
 link: { tab: 'stats', subTab: 'jobs-observatory' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3470.healthPremiums.title',
 descKey: 'whatsNew.v3470.healthPremiums.desc',
 link: { tab: 'stats', subTab: 'health-premiums' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3470.orphanLandings.title',
 descKey: 'whatsNew.v3470.orphanLandings.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3470.jobCtrTitles.title',
 descKey: 'whatsNew.v3470.jobCtrTitles.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.46.0',
 date: '2026-04-09',
 titleKey: 'whatsNew.v3460.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3460.vsExpansion.title',
 descKey: 'whatsNew.v3460.vsExpansion.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3460.vsHealthInsurance.title',
 descKey: 'whatsNew.v3460.vsHealthInsurance.desc',
 link: { tab: 'confronti', subTab: 'health' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3460.multiCanton.title',
 descKey: 'whatsNew.v3460.multiCanton.desc',
 },
 ],
 },
 {
 version: '3.45.0',
 date: '2026-04-09',
 titleKey: 'whatsNew.v3450.title',
 items: [
 {
 type: 'improvement',
 titleKey: 'whatsNew.v3450.salaryFrontalieri.title',
 descKey: 'whatsNew.v3450.salaryFrontalieri.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3450.sectorContext.title',
 descKey: 'whatsNew.v3450.sectorContext.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3450.maxValueFix.title',
 descKey: 'whatsNew.v3450.maxValueFix.desc',
 },
 ],
 },
 {
 version: '3.44.0',
 date: '2026-04-03',
 titleKey: 'whatsNew.v3440.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3440.pillarArticles.title',
 descKey: 'whatsNew.v3440.pillarArticles.desc',
 link: { tab: 'blog' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3440.enAiReference.title',
 descKey: 'whatsNew.v3440.enAiReference.desc',
 },
 ],
 },
 {
 version: '3.43.0',
 date: '2026-03-24',
 titleKey: 'whatsNew.v3430.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3430.newsletter.title',
 descKey: 'whatsNew.v3430.newsletter.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3430.FRO-396.title',
 descKey: 'whatsNew.v3430.FRO-396.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3430.FRO-398.title',
 descKey: 'whatsNew.v3430.FRO-398.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3430.FRO-400.title',
 descKey: 'whatsNew.v3430.FRO-400.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3430.FRO-401,FRO-411.title',
 descKey: 'whatsNew.v3430.FRO-401,FRO-411.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.42.0',
 date: '2026-03-24',
 titleKey: 'whatsNew.v3420.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3420.FRO-399.title',
 descKey: 'whatsNew.v3420.FRO-399.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3420.build.title',
 descKey: 'whatsNew.v3420.build.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3420.data.title',
 descKey: 'whatsNew.v3420.data.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3420.FRO-411,FRO-404.title',
 descKey: 'whatsNew.v3420.FRO-411,FRO-404.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3420.FRO-406.title',
 descKey: 'whatsNew.v3420.FRO-406.desc',

 },
 ],
 },
 {
 version: '3.41.0',
 date: '2026-03-24',
 titleKey: 'whatsNew.v3410.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3410.blog.title',
 descKey: 'whatsNew.v3410.blog.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3410.seo.title',
 descKey: 'whatsNew.v3410.seo.desc',
 link: { tab: 'calculator', subTab: 'calculator' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3410.crawlers.title',
 descKey: 'whatsNew.v3410.crawlers.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3410.articles.title',
 descKey: 'whatsNew.v3410.articles.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3410.tests.title',
 descKey: 'whatsNew.v3410.tests.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.40.0',
 date: '2026-03-23',
 titleKey: 'whatsNew.v3400.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3400.seo.title',
 descKey: 'whatsNew.v3400.seo.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3400.alerts.title',
 descKey: 'whatsNew.v3400.alerts.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3400.build.title',
 descKey: 'whatsNew.v3400.build.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3400.tests.title',
 descKey: 'whatsNew.v3400.tests.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.39.0',
 date: '2026-03-23',
 titleKey: 'whatsNew.v3390.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3390.correct-distdir-path.title',
 descKey: 'whatsNew.v3390.correct-distdir-path.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3390.exclude-yearlike-values.title',
 descKey: 'whatsNew.v3390.exclude-yearlike-values.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3390.render-headings-and.title',
 descKey: 'whatsNew.v3390.render-headings-and.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3390.show-adsense-ads.title',
 descKey: 'whatsNew.v3390.show-adsense-ads.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3390.remove-www-from.title',
 descKey: 'whatsNew.v3390.remove-www-from.desc',

 },
 ],
 },
 {
 version: '3.38.0',
 date: '2026-03-23',
 titleKey: 'whatsNew.v3380.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3380.expired-job-pages.title',
 descKey: 'whatsNew.v3380.expired-job-pages.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3380.eeat.title',
 descKey: 'whatsNew.v3380.eeat.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3380.seo.title',
 descKey: 'whatsNew.v3380.seo.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3380.auth.title',
 descKey: 'whatsNew.v3380.auth.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3380.crawler.title',
 descKey: 'whatsNew.v3380.crawler.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.37.0',
 date: '2026-03-23',
 titleKey: 'whatsNew.v3370.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3370.repair-job-locale.title',
 descKey: 'whatsNew.v3370.repair-job-locale.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3370.correct-swapped-iten.title',
 descKey: 'whatsNew.v3370.correct-swapped-iten.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3370.remove-invalid-jobposting.title',
 descKey: 'whatsNew.v3370.remove-invalid-jobposting.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3370.increase-global-test.title',
 descKey: 'whatsNew.v3370.increase-global-test.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3370.increase-waitforlivearticlemeta-test.title',
 descKey: 'whatsNew.v3370.increase-waitforlivearticlemeta-test.desc',

 },
 ],
 },
 {
 version: '3.36.0',
 date: '2026-03-23',
 titleKey: 'whatsNew.v3360.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3360.translation-pipeline.title',
 descKey: 'whatsNew.v3360.translation-pipeline.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3360.lwphr.title',
 descKey: 'whatsNew.v3360.lwphr.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3360.FRO-215.title',
 descKey: 'whatsNew.v3360.FRO-215.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3360.validate-canonical.title',
 descKey: 'whatsNew.v3360.validate-canonical.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3360.FRO-216.title',
 descKey: 'whatsNew.v3360.FRO-216.desc',

 },
 ],
 },
 {
 version: '3.35.0',
 date: '2026-03-22',
 titleKey: 'whatsNew.v3350.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3350.clear-untranslated-english.title',
 descKey: 'whatsNew.v3350.clear-untranslated-english.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3350.extend-free-translation.title',
 descKey: 'whatsNew.v3350.extend-free-translation.desc',
 link: { tab: 'calculator', subTab: 'calculator' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3350.FRO-150.title',
 descKey: 'whatsNew.v3350.FRO-150.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3350.prune-dead-translation.title',
 descKey: 'whatsNew.v3350.prune-dead-translation.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3350.expand-free-translation.title',
 descKey: 'whatsNew.v3350.expand-free-translation.desc',

 },
 ],
 },
 {
 version: '3.34.0',
 date: '2026-03-22',
 titleKey: 'whatsNew.v3340.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3340.update-jobs-stats.title',
 descKey: 'whatsNew.v3340.update-jobs-stats.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3340.fix-auth-debug.title',
 descKey: 'whatsNew.v3340.fix-auth-debug.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3340.fix-seo-sitemap.title',
 descKey: 'whatsNew.v3340.fix-seo-sitemap.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3340.fix-auth-and.title',
 descKey: 'whatsNew.v3340.fix-auth-and.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3340.ci.title',
 descKey: 'whatsNew.v3340.ci.desc',

 },
 ],
 },
 {
 version: '3.33.0',
 date: '2026-03-20',
 titleKey: 'whatsNew.v3330.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3330.seo.title',
 descKey: 'whatsNew.v3330.seo.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3330.quality.title',
 descKey: 'whatsNew.v3330.quality.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3330.assembler.title',
 descKey: 'whatsNew.v3330.assembler.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3330.indexnow.title',
 descKey: 'whatsNew.v3330.indexnow.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3330.limit-blockquote-rendering.title',
 descKey: 'whatsNew.v3330.limit-blockquote-rendering.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.32.0',
 date: '2026-03-19',
 titleKey: 'whatsNew.v3320.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3320.admin.title',
 descKey: 'whatsNew.v3320.admin.desc',
 link: { tab: 'stats' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3320.alten.title',
 descKey: 'whatsNew.v3320.alten.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3320.a-plus-plus.title',
 descKey: 'whatsNew.v3320.a-plus-plus.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3320.dot-life.title',
 descKey: 'whatsNew.v3320.dot-life.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3320.newsletter.title',
 descKey: 'whatsNew.v3320.newsletter.desc',

 },
 ],
 },
 {
 version: '3.31.0',
 date: '2026-03-19',
 titleKey: 'whatsNew.v3310.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3310.boggi.title',
 descKey: 'whatsNew.v3310.boggi.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3310.tich.title',
 descKey: 'whatsNew.v3310.tich.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3310.pipeline.title',
 descKey: 'whatsNew.v3310.pipeline.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3310.adapters.title',
 descKey: 'whatsNew.v3310.adapters.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3310.admin.title',
 descKey: 'whatsNew.v3310.admin.desc',
 link: { tab: 'stats' },
 },
 ],
 },
 {
 version: '3.30.0',
 date: '2026-03-18',
 titleKey: 'whatsNew.v3300.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3300.la-fonte.title',
 descKey: 'whatsNew.v3300.la-fonte.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3300.oscam.title',
 descKey: 'whatsNew.v3300.oscam.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3300.cler.title',
 descKey: 'whatsNew.v3300.cler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3300.crawler.title',
 descKey: 'whatsNew.v3300.crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3300.data.title',
 descKey: 'whatsNew.v3300.data.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.29.1',
 date: '2026-03-16',
 titleKey: 'whatsNew.v3291.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3291.resolve-96-job.title',
 descKey: 'whatsNew.v3291.resolve-96-job.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3291.newsletter-url-validation.title',
 descKey: 'whatsNew.v3291.newsletter-url-validation.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3291.guard-against-codescript.title',
 descKey: 'whatsNew.v3291.guard-against-codescript.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3291.enrich-73-thin.title',
 descKey: 'whatsNew.v3291.enrich-73-thin.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3291.eagerly-preload-job.title',
 descKey: 'whatsNew.v3291.eagerly-preload-job.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.29.0',
 date: '2026-03-16',
 titleKey: 'whatsNew.v3290.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3290.crawler.title',
 descKey: 'whatsNew.v3290.crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3290.sync-blogarticleid-type.title',
 descKey: 'whatsNew.v3290.sync-blogarticleid-type.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3290.newsletter.title',
 descKey: 'whatsNew.v3290.newsletter.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3290.eliminate-mobile-horizontal.title',
 descKey: 'whatsNew.v3290.eliminate-mobile-horizontal.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3290.add-adsense-infeed.title',
 descKey: 'whatsNew.v3290.add-adsense-infeed.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.28.0',
 date: '2026-03-16',
 titleKey: 'whatsNew.v3280.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3280.crawler.title',
 descKey: 'whatsNew.v3280.crawler.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.27.0',
 date: '2026-03-15',
 titleKey: 'whatsNew.v3270.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3270.admin-panel-stats.title',
 descKey: 'whatsNew.v3270.admin-panel-stats.desc',
 link: { tab: 'stats' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3270.translate-job-detail.title',
 descKey: 'whatsNew.v3270.translate-job-detail.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3270.wrap-autocomplete-suggestions.title',
 descKey: 'whatsNew.v3270.wrap-autocomplete-suggestions.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3270.add-confederazione-ticino.title',
 descKey: 'whatsNew.v3270.add-confederazione-ticino.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3270.repair-3-failing.title',
 descKey: 'whatsNew.v3270.repair-3-failing.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.26.0',
 date: '2026-03-15',
 titleKey: 'whatsNew.v3260.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3260.crawler.title',
 descKey: 'whatsNew.v3260.crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3260.add-dedicated-crawler.title',
 descKey: 'whatsNew.v3260.add-dedicated-crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3260.add-banca-raiffeisen.title',
 descKey: 'whatsNew.v3260.add-banca-raiffeisen.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3260.add-dedicated-baronie.title',
 descKey: 'whatsNew.v3260.add-dedicated-baronie.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3260.add-dedicated-centiel.title',
 descKey: 'whatsNew.v3260.add-dedicated-centiel.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.25.0',
 date: '2026-03-14',
 titleKey: 'whatsNew.v3250.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3250.add-spa-redirect.title',
 descKey: 'whatsNew.v3250.add-spa-redirect.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3250.tolerate-missing-locale.title',
 descKey: 'whatsNew.v3250.tolerate-missing-locale.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3250.add-lingva-chunked.title',
 descKey: 'whatsNew.v3250.add-lingva-chunked.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3250.bypass-negative-cache.title',
 descKey: 'whatsNew.v3250.bypass-negative-cache.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3250.add-translation-safety.title',
 descKey: 'whatsNew.v3250.add-translation-safety.desc',

 },
 ],
 },
 {
 version: '3.24.0',
 date: '2026-03-14',
 titleKey: 'whatsNew.v3240.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3240.newsletter-confirmation-link.title',
 descKey: 'whatsNew.v3240.newsletter-confirmation-link.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3240.convert-newslettersendconfirmation-from.title',
 descKey: 'whatsNew.v3240.convert-newslettersendconfirmation-from.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3240.add-welcome-overlay.title',
 descKey: 'whatsNew.v3240.add-welcome-overlay.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3240.embed-signup-page.title',
 descKey: 'whatsNew.v3240.embed-signup-page.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3240.auto-signin-user.title',
 descKey: 'whatsNew.v3240.auto-signin-user.desc',

 },
 ],
 },
 {
 version: '3.23.0',
 date: '2026-03-13',
 titleKey: 'whatsNew.v3230.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3230.FRO-29.title',
 descKey: 'whatsNew.v3230.FRO-29.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3230.FRO-34.title',
 descKey: 'whatsNew.v3230.FRO-34.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3230.i18n.title',
 descKey: 'whatsNew.v3230.i18n.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3230.FRO-31.title',
 descKey: 'whatsNew.v3230.FRO-31.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3230.FRO-30.title',
 descKey: 'whatsNew.v3230.FRO-30.desc',

 },
 ],
 },
 {
 version: '3.22.0',
 date: '2026-03-13',
 titleKey: 'whatsNew.v3220.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3220.FRO-6.title',
 descKey: 'whatsNew.v3220.FRO-6.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3220.traffic.title',
 descKey: 'whatsNew.v3220.traffic.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3220.use-real-firestore.title',
 descKey: 'whatsNew.v3220.use-real-firestore.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3220.FRO-11.title',
 descKey: 'whatsNew.v3220.FRO-11.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3220.schedule-newsletter-branded.title',
 descKey: 'whatsNew.v3220.schedule-newsletter-branded.desc',

 },
 ],
 },
 {
 version: '3.21.0',
 date: '2026-03-13',
 titleKey: 'whatsNew.v321.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v321.emailConfirmed.title',
 descKey: 'whatsNew.v321.emailConfirmed.desc',
 link: { tab: 'email-confirmed' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v321.brandedEmail.title',
 descKey: 'whatsNew.v321.brandedEmail.desc',
 },
 ],
 },
 {
 version: '3.20.0',
 date: '2026-03-13',
 titleKey: 'whatsNew.v3200.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3200.add-dedicated-hoval.title',
 descKey: 'whatsNew.v3200.add-dedicated-hoval.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3200.add-dedicated-knowledge.title',
 descKey: 'whatsNew.v3200.add-dedicated-knowledge.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3200.add-dedicated-tarchini.title',
 descKey: 'whatsNew.v3200.add-dedicated-tarchini.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3200.add-dedicated-afry.title',
 descKey: 'whatsNew.v3200.add-dedicated-afry.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3200.add-dedicated-agie.title',
 descKey: 'whatsNew.v3200.add-dedicated-agie.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.19.0',
 date: '2026-03-12',
 titleKey: 'whatsNew.v3190.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3190.admin.title',
 descKey: 'whatsNew.v3190.admin.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3190.harden-createarticle-against.title',
 descKey: 'whatsNew.v3190.harden-createarticle-against.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3190.guard-authisemaillinksignin-suppress.title',
 descKey: 'whatsNew.v3190.guard-authisemaillinksignin-suppress.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3190.resolve-257-soft404.title',
 descKey: 'whatsNew.v3190.resolve-257-soft404.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3190.resolve-thin-content.title',
 descKey: 'whatsNew.v3190.resolve-thin-content.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.18.0',
 date: '2026-03-12',
 titleKey: 'whatsNew.v3180.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3180.add-346-compat.title',
 descKey: 'whatsNew.v3180.add-346-compat.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3180.seo.title',
 descKey: 'whatsNew.v3180.seo.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3180.crawlers.title',
 descKey: 'whatsNew.v3180.crawlers.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3180.remove-4-compat.title',
 descKey: 'whatsNew.v3180.remove-4-compat.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3180.preserve-hashbased-job.title',
 descKey: 'whatsNew.v3180.preserve-hashbased-job.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.17.0',
 date: '2026-03-12',
 titleKey: 'whatsNew.v3170.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3170.crawler-workflow-fixes.title',
 descKey: 'whatsNew.v3170.crawler-workflow-fixes.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3170.alten-graceful-siteblocking.title',
 descKey: 'whatsNew.v3170.alten-graceful-siteblocking.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3170.add-missingdescription-tolerance.title',
 descKey: 'whatsNew.v3170.add-missingdescription-tolerance.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3170.deduplicate-history-entries.title',
 descKey: 'whatsNew.v3170.deduplicate-history-entries.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3170.increase-crawler-summaries.title',
 descKey: 'whatsNew.v3170.increase-crawler-summaries.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.16.0',
 date: '2026-03-12',
 titleKey: 'whatsNew.v3160.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3160.unblock-deploy-downgrade.title',
 descKey: 'whatsNew.v3160.unblock-deploy-downgrade.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3160.reorder-prepush-hook.title',
 descKey: 'whatsNew.v3160.reorder-prepush-hook.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3160.make-streetaddress-blocking.title',
 descKey: 'whatsNew.v3160.make-streetaddress-blocking.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3160.increase-test-timeouts.title',
 descKey: 'whatsNew.v3160.increase-test-timeouts.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3160.add-missing-postchjobparser.title',
 descKey: 'whatsNew.v3160.add-missing-postchjobparser.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.15.1',
 date: '2026-03-11',
 titleKey: 'whatsNew.v3151.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3151.crawler-tab-shows.title',
 descKey: 'whatsNew.v3151.crawler-tab-shows.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3151.prevent-swcachestale-by.title',
 descKey: 'whatsNew.v3151.prevent-swcachestale-by.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3151.seo.title',
 descKey: 'whatsNew.v3151.seo.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3151.add-og-meta.title',
 descKey: 'whatsNew.v3151.add-og-meta.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3151.use-relative-imports.title',
 descKey: 'whatsNew.v3151.use-relative-imports.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.15.0',
 date: '2026-03-10',
 titleKey: 'whatsNew.v3150.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3150.add-site-logo.title',
 descKey: 'whatsNew.v3150.add-site-logo.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3150.render-only-hub.title',
 descKey: 'whatsNew.v3150.render-only-hub.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3150.make-sitesearch-nonblocking.title',
 descKey: 'whatsNew.v3150.make-sitesearch-nonblocking.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3150.add-reportcaughterror-to.title',
 descKey: 'whatsNew.v3150.add-reportcaughterror-to.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3150.use-authfrontaliereticinoch-as.title',
 descKey: 'whatsNew.v3150.use-authfrontaliereticinoch-as.desc',

 },
 ],
 },
 {
 version: '3.14.0',
 date: '2026-03-10',
 titleKey: 'whatsNew.v3140.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3140.i18n.title',
 descKey: 'whatsNew.v3140.i18n.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3140.ux.title',
 descKey: 'whatsNew.v3140.ux.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3140.report-caught-errors.title',
 descKey: 'whatsNew.v3140.report-caught-errors.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3140.jobs.title',
 descKey: 'whatsNew.v3140.jobs.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3140.seo.title',
 descKey: 'whatsNew.v3140.seo.desc',

 },
 ],
 },
 {
 version: '3.13.0',
 date: '2026-03-10',
 titleKey: 'whatsNew.v3130.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3130.quickFilters.title',
 descKey: 'whatsNew.v3130.quickFilters.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3130.smartSearch.title',
 descKey: 'whatsNew.v3130.smartSearch.desc',
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3130.taxTables.title',
 descKey: 'whatsNew.v3130.taxTables.desc',
 link: { tab: 'fisco', subTab: 'withholding-rates' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3130.salaryBreakdown.title',
 descKey: 'whatsNew.v3130.salaryBreakdown.desc',
 link: { tab: 'calculator', subTab: 'calculator' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3130.blogLabels.title',
 descKey: 'whatsNew.v3130.blogLabels.desc',
 link: { tab: 'blog' },
 },
 ],
 },
 {
 version: '3.12.0',
 date: '2026-03-09',
 titleKey: 'whatsNew.v3120.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v3120.strict-4locale-translation.title',
 descKey: 'whatsNew.v3120.strict-4locale-translation.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3120.add-pdfjobcontent-moduletests.title',
 descKey: 'whatsNew.v3120.add-pdfjobcontent-moduletests.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3120.jobs.title',
 descKey: 'whatsNew.v3120.jobs.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3120.crawler.title',
 descKey: 'whatsNew.v3120.crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3120.rhb-parser.title',
 descKey: 'whatsNew.v3120.rhb-parser.desc',

 },
 ],
 },
 {
 version: '3.11.0',
 date: '2026-03-09',
 titleKey: 'whatsNew.v3110.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3110.use-semver-comparison.title',
 descKey: 'whatsNew.v3110.use-semver-comparison.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3110.centralized-error-reporting.title',
 descKey: 'whatsNew.v3110.centralized-error-reporting.desc',
 link: { tab: 'calculator', subTab: 'calculator' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3110.use-service-account.title',
 descKey: 'whatsNew.v3110.use-service-account.desc',
 link: { tab: 'stats' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3110.use-v1alpha-api.title',
 descKey: 'whatsNew.v3110.use-v1alpha-api.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3110.add-bing-content.title',
 descKey: 'whatsNew.v3110.add-bing-content.desc',

 },
 ],
 },
 {
 version: '3.10.0',
 date: '2026-03-08',
 titleKey: 'whatsNew.v3100.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v3100.prevent-crosslocale-content.title',
 descKey: 'whatsNew.v3100.prevent-crosslocale-content.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3100.add-educatore-infanzia.title',
 descKey: 'whatsNew.v3100.add-educatore-infanzia.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v3100.resolve-unhandled-promise.title',
 descKey: 'whatsNew.v3100.resolve-unhandled-promise.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3100.integrate-microsoft-clarity.title',
 descKey: 'whatsNew.v3100.integrate-microsoft-clarity.desc',

 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v3100.expand-ai-coverage.title',
 descKey: 'whatsNew.v3100.expand-ai-coverage.desc',

 },
 ],
 },
 {
 version: '3.9.0',
 date: '2026-03-08',
 titleKey: 'whatsNew.v390.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v390.jobs.title',
 descKey: 'whatsNew.v390.jobs.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v390.crawler-workflow-failures.title',
 descKey: 'whatsNew.v390.crawler-workflow-failures.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v390.robust-push-retry.title',
 descKey: 'whatsNew.v390.robust-push-retry.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v390.add-untranslated-titleslug.title',
 descKey: 'whatsNew.v390.add-untranslated-titleslug.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v390.lower-title-quality.title',
 descKey: 'whatsNew.v390.lower-title-quality.desc',

 },
 ],
 },
 {
 version: '3.8.0',
 date: '2026-03-07',
 titleKey: 'whatsNew.v380.title',
 items: [
 {
 type: 'fix',
 titleKey: 'whatsNew.v380.seo.title',
 descKey: 'whatsNew.v380.seo.desc',

 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v380.locale-metadata-on.title',
 descKey: 'whatsNew.v380.locale-metadata-on.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v380.crawler.title',
 descKey: 'whatsNew.v380.crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v380.lis-crawler.title',
 descKey: 'whatsNew.v380.lis-crawler.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v380.lidl-crawler.title',
 descKey: 'whatsNew.v380.lidl-crawler.desc',
 link: { tab: 'job-board' },
 },
 ],
 },
 {
 version: '3.7.0',
 date: '2026-03-06',
 titleKey: 'whatsNew.v370.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v370.jobTimeline.title',
 descKey: 'whatsNew.v370.jobTimeline.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v370.relatedSearches.title',
 descKey: 'whatsNew.v370.relatedSearches.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v370.companyCard.title',
 descKey: 'whatsNew.v370.companyCard.desc',
 link: { tab: 'job-board' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v370.mobileCalculator.title',
 descKey: 'whatsNew.v370.mobileCalculator.desc',
 link: { tab: 'calculator', subTab: 'calculator' },
 },
 ],
 },
 {
 version: '3.6.0',
 date: '2026-03-03',
 titleKey: 'whatsNew.v36.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v36.permitQuiz.title',
 descKey: 'whatsNew.v36.permitQuiz.desc',
 link: { tab: 'permit-quiz' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v36.tredicesima.title',
 descKey: 'whatsNew.v36.tredicesima.desc',
 link: { tab: 'tredicesima' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v36.shareCard.title',
 descKey: 'whatsNew.v36.shareCard.desc',
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v36.weeklyDigest.title',
 descKey: 'whatsNew.v36.weeklyDigest.desc',
 link: { tab: 'weekly-digest' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v36.toolOfWeek.title',
 descKey: 'whatsNew.v36.toolOfWeek.desc',
 link: { tab: 'tool-of-week' },
 },
 ],
 },
 {
 version: '3.5.0',
 date: '2026-03-03',
 titleKey: 'whatsNew.v35.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v35.eeat.title',
 descKey: 'whatsNew.v35.eeat.desc',
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v35.newsarticle.title',
 descKey: 'whatsNew.v35.newsarticle.desc',
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v35.breadcrumbs.title',
 descKey: 'whatsNew.v35.breadcrumbs.desc',
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v35.llmstxt.title',
 descKey: 'whatsNew.v35.llmstxt.desc',
 },
 ],
 },
 {
 version: '3.4.0',
 date: '2026-03-01',
 titleKey: 'whatsNew.v34.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v34.newsletter.title',
 descKey: 'whatsNew.v34.newsletter.desc',
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v34.socialproof.title',
 descKey: 'whatsNew.v34.socialproof.desc',
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v34.cta.title',
 descKey: 'whatsNew.v34.cta.desc',
 },
 ],
 },
 {
 version: '3.3.0',
 date: '2026-02-20',
 titleKey: 'whatsNew.v33.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v33.salaryquiz.title',
 descKey: 'whatsNew.v33.salaryquiz.desc',
 link: { tab: 'calculator', subTab: 'salary-quiz' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v33.jobcomparator.title',
 descKey: 'whatsNew.v33.jobcomparator.desc',
 link: { tab: 'confronti', subTab: 'job-comparator' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v33.darkmode.title',
 descKey: 'whatsNew.v33.darkmode.desc',
 },
 ],
 },
 {
 version: '3.2.0',
 date: '2026-02-10',
 titleKey: 'whatsNew.v32.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v32.health.title',
 descKey: 'whatsNew.v32.health.desc',
 link: { tab: 'confronti', subTab: 'health-insurance' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v32.pension.title',
 descKey: 'whatsNew.v32.pension.desc',
 link: { tab: 'calculator', subTab: 'pension' },
 },
 {
 type: 'improvement',
 titleKey: 'whatsNew.v32.mobile.title',
 descKey: 'whatsNew.v32.mobile.desc',
 },
 ],
 },
 {
 version: '3.1.0',
 date: '2026-01-28',
 titleKey: 'whatsNew.v31.title',
 items: [
 {
 type: 'feature',
 titleKey: 'whatsNew.v31.currency.title',
 descKey: 'whatsNew.v31.currency.desc',
 link: { tab: 'vita', subTab: 'currency-exchange' },
 },
 {
 type: 'feature',
 titleKey: 'whatsNew.v31.costliving.title',
 descKey: 'whatsNew.v31.costliving.desc',
 link: { tab: 'vita', subTab: 'cost-of-living' },
 },
 {
 type: 'fix',
 titleKey: 'whatsNew.v31.performance.title',
 descKey: 'whatsNew.v31.performance.desc',
 },
 ],
 },
];

// ─── Constants ───────────────────────────────────────────────────────────

export const STORAGE_KEY = 'frontaliere_whats_new_last_seen';

const TYPE_CONFIG: Record<ReleaseItemType, { icon: typeof Sparkles; color: string; bg: string }> = {
 feature: {
 icon: Sparkles,
 color: 'text-accent',
 bg: 'bg-accent-subtle',
 },
 improvement: {
 icon: Zap,
 color: 'text-accent',
 bg: 'bg-accent-subtle',
 },
 fix: {
 icon: Bug,
 color: 'text-success',
 bg: 'bg-success-subtle',
 },
};

// ─── Helpers ─────────────────────────────────────────────────────────────

function getLastSeen(): string | null {
 try {
 return localStorage.getItem(STORAGE_KEY);
 } catch {
 return null;
 }
}

function setLastSeen(version: string): void {
 try {
 localStorage.setItem(STORAGE_KEY, version);
 } catch { /* quota / private mode */ }
}

function compareReleaseVersions(a: string, b: string): number {
 const left = a.split('.').map(Number);
 const right = b.split('.').map(Number);
 for (let i = 0; i < Math.max(left.length, right.length); i++) {
 const delta = (left[i] ?? 0) - (right[i] ?? 0);
 if (delta !== 0) return delta;
 }
 return 0;
}

/** Count releases newer than the last-seen version, including same-day releases. */
export function getUnreadCount(): number {
 const lastSeen = getLastSeen();
 if (!lastSeen) return RELEASES.length;
 const lastSeenRelease = RELEASES.find((release) => release.version === lastSeen);
 if (lastSeenRelease) {
 return RELEASES.filter((release) => compareReleaseVersions(release.version, lastSeenRelease.version) > 0).length;
 }

 // Older builds stored only a date. If releases were added later on that same
 // date, use the previous release date as the migration boundary so the new
 // entries still get a badge; this can repeat an already-read same-day note.
 if (/^\d{4}-\d{2}-\d{2}$/.test(lastSeen)) {
 const sameDayReleaseExists = RELEASES.some((release) => release.date === lastSeen);
 const priorReleases = RELEASES
 .filter((release) => sameDayReleaseExists ? release.date < lastSeen : release.date <= lastSeen)
 .sort((a, b) => compareReleaseVersions(b.version, a.version));
 const priorVersion = priorReleases[0]?.version;
 if (!priorVersion) return RELEASES.length;
 return RELEASES.filter((release) => compareReleaseVersions(release.version, priorVersion) > 0).length;
 }

 return RELEASES.length;
}

/** Get all releases for external use (e.g. tests). */
export function getReleases(): Release[] {
 return RELEASES;
}

export function releaseLinkToRoute(link: NonNullable<ReleaseItem['link']>): AppRoute {
 switch (link.tab) {
 case 'social-hub':
 return { activeTab: 'social-hub' };
 case 'calculator':
 return { activeTab: 'calculator', calcolatoreSubTab: (link.subTab as AppRoute['calcolatoreSubTab']) || 'calculator' };
 case 'confronti':
 return { activeTab: 'confronti', confrontiSubTab: (link.subTab as AppRoute['confrontiSubTab']) || 'exchange' };
 case 'fisco':
 return { activeTab: 'fisco', fiscoSubTab: (link.subTab as AppRoute['fiscoSubTab']) || 'tax-return' };
 case 'guida':
 return { activeTab: 'guida', guidaSubTab: (link.subTab as AppRoute['guidaSubTab']) || 'first-day' };
 case 'vita':
 return { activeTab: 'vita', vitaSubTab: (link.subTab as AppRoute['vitaSubTab']) || 'living-ch' };
 case 'stats':
 return { activeTab: 'stats', statsSubTab: (link.subTab as AppRoute['statsSubTab']) || 'overview' };
 case 'job-board':
 return { activeTab: 'job-board' };
 case 'blog':
 return { activeTab: 'blog' };
 case 'admin':
 return { activeTab: 'admin' };
 case 'email-confirmed':
 return { activeTab: 'email-confirmed' };
 case 'permit-quiz':
 return { activeTab: 'permit-quiz' };
 case 'tredicesima':
 return { activeTab: 'tredicesima' };
 case 'weekly-digest':
 return { activeTab: 'weekly-digest' };
 case 'tool-of-week':
 return { activeTab: 'tool-of-week' };
 case 'petition':
 return { activeTab: 'petition' };
 default:
 return { activeTab: link.tab as AppRoute['activeTab'] };
 }
}

// ─── Bell Button (Header Trigger) ────────────────────────────────────────

interface BellButtonProps {
 onClick: () => void;
}

export function WhatsNewBell({ onClick }: BellButtonProps) {
 const { t } = useTranslation();
 const [unread, setUnread] = useState(() => getUnreadCount());
 const hasUnread = unread > 0;

 // Re-check on storage changes (e.g. other tab marked as read)
 useEffect(() => {
 const handler = () => setUnread(getUnreadCount());
 window.addEventListener('storage', handler);
 return () => window.removeEventListener('storage', handler);
 }, []);

 return (
 <button
 data-testid="whats-new-badge"
 onClick={() => {
 onClick();
 setUnread(0);
 }}
 className="relative p-2 rounded-lg transition-colors text-subtle hover:bg-surface-raised min-w-[44px] min-h-[44px] flex items-center justify-center"
 aria-label={t('whatsNew.title')}
 title={t('whatsNew.title')}
 >
 <Bell size={20} />
 {hasUnread && (
 <span
 aria-hidden="true"
 className="absolute -top-1 -right-1 bg-danger-strong text-on-accent text-xs font-bold min-w-[18px] h-[18px] rounded-full flex items-center justify-center px-1 shadow-sm"
 >
 {unread > 9 ? '9+' : unread}
 </span>
 )}
 </button>
 );
}

// ─── Gamification Footer ──────────────────────────────────────────────────

function GamificationFooter({ onClose }: { onClose: () => void }) {
 const { t } = useTranslation();
 const nav = useNavigationOptional();
 const state = useMemo(() => loadState(), []);
 const levelInfo = useMemo(() => getLevel(state.xp), [state.xp]);
 const unlockedCount = Object.keys(state.unlockedAchievements).length;
 const totalCount = ACHIEVEMENTS.length;
 const levelTitle = LEVEL_TITLES[Math.min(levelInfo.level, LEVEL_TITLES.length - 1)] || `Level ${levelInfo.level}`;
 const xpProgressPct = Math.min(100, (levelInfo.currentXp / levelInfo.nextLevelXp) * 100);

 return (
 <div className="border-t border-edge bg-surface-alt/50">
 <button
 onClick={() => { onClose(); nav?.navigateTo('gamification'); }}
 className="w-full px-6 py-3 flex items-center gap-3 hover:bg-surface-raised/50 transition-colors text-left group"
 aria-label={`${levelTitle} — ${state.xp} XP`}
 >
 {/* Trophy badge */}
 <div className="relative flex-shrink-0">
 <div className="w-9 h-9 rounded-xl bg-warning-strong flex items-center justify-center shadow-sm">
 <Trophy size={16} className="text-on-accent" />
 </div>
 <span className="absolute -top-1 -right-1 bg-surface-raised text-heading text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center shadow-sm">
 {levelInfo.level}
 </span>
 </div>
 {/* Level + XP info */}
 <div className="flex-1 min-w-0">
 <div className="flex items-center gap-2">
 <span className="text-sm font-bold text-strong truncate">{levelTitle}</span>
 {state.streak > 0 && (
 <span className="flex items-center gap-0.5 text-xs text-muted">
 <Flame size={12} className="text-warning" />
 <span className="font-bold">{state.streak}</span>
 </span>
 )}
 <span className="flex items-center gap-0.5 text-xs text-muted">
 <CheckCircle2 size={12} className="text-success" />
 <span className="font-bold">{unlockedCount}/{totalCount}</span>
 </span>
 </div>
 {/* XP progress bar */}
 <div className="flex items-center gap-2 mt-0.5">
 <div className="flex-1 bg-surface-raised rounded-full h-1.5 overflow-hidden">
 <div
 className="bg-warning-strong rounded-full h-1.5 transition-transform duration-500 origin-left [transform:var(--sx)]"
 style={{ ['--sx']: `scaleX(${xpProgressPct / 100})` } as CSSProperties}
 />
 </div>
 <span className="text-[10px] text-muted font-medium whitespace-nowrap">{state.xp} XP</span>
 </div>
 </div>
 <ChevronRight size={16} className="shrink-0 text-muted group-hover:translate-x-0.5 transition-transform" />
 </button>
 </div>
 );
}

// ─── Modal ───────────────────────────────────────────────────────────────

interface WhatsNewModalProps {
 open: boolean;
 onClose: () => void;
}

export default function WhatsNewModal({ open, onClose }: WhatsNewModalProps) {
 const { t, locale } = useTranslation();
 const nav = useNavigationOptional();
 // Release-note strings live in services/locales/<locale>-whatsnew.ts, loaded
 // only when the modal opens (they used to be ~22% of every core chunk).
 const notesReady = useTranslationNamespace('whatsnew', open);

 // Mark as read when modal opens
 useEffect(() => {
 if (open && RELEASES.length > 0) {
 setLastSeen(RELEASES[0].version);
 // Gamification
 import('@/components/community/GamificationWidget')
 .then((m) => m.unlockAchievement('whats_new_reader'))
 .catch(() => { /* ok if gamification not available */ });
 }
 }, [open]);

 const handleLinkClick = useCallback((e: MouseEvent<HTMLAnchorElement>, item: ReleaseItem) => {
 onClose();
 if (item.link?.tab === 'social-hub') {
 e.preventDefault();
 // The content is emitted as static HTML outside #root, so it must be loaded
 // with a document navigation instead of rendering an SPA-only empty shell.
 window.location.href = e.currentTarget.getAttribute('href') || '/social/';
 return;
 }
 if (item.href) {
 // Standalone static page outside the SPA tab system (e.g. /moduli/...) —
 // let the browser follow the href with a normal navigation.
 return;
 }
 e.preventDefault();
 // Use SPA navigation when available; the href on the <a> element is a
 // deterministic fallback so the link works even if NavigationContext is absent.
 if (nav && item.link) {
 nav.navigateTo(item.link.tab as any, item.link.subTab);
 } else {
 window.location.href = e.currentTarget.getAttribute('href') || '/';
 }
 }, [nav, onClose]);

 useEscapeToClose(onClose, open);

 if (!open) return null;

 const formatDate = (iso: string) => {
 try {
 const d = new Date(iso);
 return d.toLocaleDateString(locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-US', {
 day: 'numeric',
 month: 'long',
 year: 'numeric',
 });
 } catch {
 return iso;
 }
 };

 return (
 <div
 className="fixed inset-0 z-50 flex items-center justify-center p-4"
 role="dialog"
 aria-modal="true"
 aria-label={t('whatsNew.title')}
 >
 {/* Backdrop */}
 <div
 className="absolute inset-0 bg-black/50 backdrop-blur-sm"
 onClick={onClose}
 aria-hidden="true"
 />

 {/* Card */}
 <div className="relative w-full max-w-lg max-h-[80vh] bg-surface rounded-2xl shadow-2xl border border-edge flex flex-col overflow-hidden animate-in fade-in zoom-in-95">
 {/* Header */}
 <div className="flex items-center justify-between px-6 py-4 border-b border-edge">
 <div className="flex items-center gap-2">
 <PartyPopper size={22} className="text-accent" />
 <h2 className="text-lg font-bold font-display text-heading">
 {t('whatsNew.title')}
 </h2>
 </div>
 <button
 onClick={onClose}
 className="p-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-muted hover:bg-surface-raised transition-colors"
 aria-label={t('whatsNew.close')}
 >
 <X size={18} />
 </button>
 </div>

 {/* Content */}
 <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
 {RELEASES.length === 0 ? (
 <p className="text-center text-muted py-8">
 {t('whatsNew.noUpdates')}
 </p>
 ) : !notesReady ? (
 <p className="text-center text-muted py-8" role="status" aria-live="polite" data-testid="whats-new-loading">
 {t('common.loading')}
 </p>
 ) : (
 RELEASES.map((release) => (
 <div key={release.version}>
 {/* Version Header */}
 <div className="flex items-center gap-2 mb-3">
 <span className="text-xs font-mono font-semibold text-accent bg-accent-subtle px-2 py-0.5 rounded-full">
 v{release.version}
 </span>
 <span className="text-sm text-muted">
 {formatDate(release.date)}
 </span>
 </div>
 <h3 className="text-sm font-semibold text-body mb-2">
 {t(release.titleKey)}
 </h3>

 {/* Items */}
 <ul className="space-y-2">
 {release.items.map((item, idx) => {
 const cfg = TYPE_CONFIG[item.type];
 const Icon = cfg.icon;
 const route = item.link ? releaseLinkToRoute(item.link) : null;
 const staticHref = typeof item.href === 'function' ? item.href(locale) : item.href;
 const pharmacyPath = staticHref ? parsePharmacyRoute(staticHref) : null;
 const href = pharmacyPath ? buildPharmacyPath(pharmacyPath, locale) : item.route ? buildPath(item.route, locale) : staticHref ?? (route ? buildPath(route, locale) : '');
 const isClickable = !!item.link || !!item.href || !!item.route;
 const cardContent = (
 <>
 <span className={`mt-0.5 p-1 rounded-md shrink-0 ${cfg.bg}`}>
 <Icon size={14} className={cfg.color} />
 </span>
 <div className="flex-1 min-w-0">
 <p className="text-sm font-medium text-body">
 {t(item.titleKey)}
 </p>
 <p className="text-sm text-muted mt-0.5">
 {t(item.descKey)}
 </p>
 </div>
 {isClickable && (
 <ChevronRight size={16} className="mt-1 shrink-0 text-accent transition-transform group-hover:translate-x-0.5" />
 )}
 </>
 );
 return isClickable ? (
 <li key={idx}>
 <a
 href={href}
 onClick={(e) => handleLinkClick(e, item)}
 className="w-full flex items-start gap-3 group p-2 -mx-2 rounded-lg cursor-pointer hover:bg-surface-raised/50 active:bg-surface-raised transition-colors text-left no-underline"
 aria-label={`${t(item.titleKey)} — ${t('whatsNew.goTo')}`}
 >
 {cardContent}
 </a>
 </li>
 ) : (
 <li
 key={idx}
 className="flex items-start gap-3 p-2 -mx-2"
 >
 {cardContent}
 </li>
 );
 })}
 </ul>
 </div>
 ))
 )}
 </div>

 {/* Footer — gamification summary + tagline */}
 <GamificationFooter onClose={onClose} />
 </div>
 </div>
 );
}
