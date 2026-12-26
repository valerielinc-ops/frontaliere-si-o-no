/**
 * The job cards of a static listing grid, with the in-feed ads at the cadence of
 * the app. Build only: `tiHubLatestJobs.ts` is also imported by the client, so
 * the ad markup must not live there.
 */
import {
  renderJobCardHtml,
  type JobCardJob,
  type JobCardLocale,
} from './jobCardHtml';
import { infeedAdGridBlockHtml } from '../lib/adSlotHtml';
import { shouldPlaceInfeedAd } from '../../services/adsenseSlots';
import {
  isInfeedAdExperimentActiveFromEnv,
  isInfeedAdExperimentSurface,
  resolveInfeedAdVariant,
} from '../../services/adExperiment';

export function renderJobCardsWithInfeedAds(options: {
  locale: JobCardLocale;
  canton: string;
  jobs: ReadonlyArray<{ job: JobCardJob; href: string }>;
  adExperimentActive?: boolean;
}): string {
  const { locale, canton, jobs } = options;
  const adExperimentActive =
    options.adExperimentActive ??
    isInfeedAdExperimentActiveFromEnv(process.env);
  return jobs
    .map(({ job, href }, index) => {
      const card = renderJobCardHtml(job, { href, locale });
      const variant = isInfeedAdExperimentSurface(canton)
        ? resolveInfeedAdVariant(canton, { active: adExperimentActive })
        : undefined;
      const ad =
        index + 1 < jobs.length &&
        shouldPlaceInfeedAd(index + 1, {
          canton,
          adExperimentActive,
        })
          ? infeedAdGridBlockHtml({ experimentVariant: variant })
          : "";
      return card + ad;
    })
    .join("");
}
