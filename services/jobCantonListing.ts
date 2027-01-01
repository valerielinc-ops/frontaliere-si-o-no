/**
 * Links of a single inactive ad, all in the ad's own canton: «all jobs»,
 * employer and place. Every canton URL group and the aggregate have an emitted
 * listing page; an employer or city page is linked only when the build is known
 * to publish it, so none of these links leads to a 404.
 */

import {
  AGGREGATE_KEY,
  ALL_CANTON_CODES,
  COMPANY_ROUTE_PREFIX,
  resolveCantonGroup,
  resolveKnownJobCanton,
} from '@/build-plugins/shared/cantonSection';
import { resolveCantonCityHub } from '@/build-plugins/shared/cantonCities';
import { canonicalCompanyProfileSlug, rawCompanySlug } from '@/build-plugins/shared/companyProfileSlug.mjs';
import { resolveBrandCanonical } from '@/build-plugins/shared/brandCanonicalMap.mjs';
import { CITY_HUB_KEYS } from '@/build-plugins/cityJobsHub';
import { buildPath } from '@/services/router';
import { getCantonI18nParams, type Locale } from '@/services/i18n';
import { isSpontaneousJob } from '@/services/spontaneousApplications';

/** Canton URL group of the ad, or the aggregate key when it is unknown. */
export function resolveJobListingCanton(job: { canton?: string; location?: string }): string {
  const known = resolveKnownJobCanton(job);
  // resolveCantonGroup('') means Ticino, so an unknown canton must not reach it.
  const group = known ? resolveCantonGroup(known) : '';
  return ALL_CANTON_CODES.includes(group) ? group : AGGREGATE_KEY;
}

export interface JobCantonListing {
  canton: string;
  href: string;
  label: string;
}

/** `locale` must be the current one: the canton phrase comes from the i18n helper. */
export function jobCantonListing(
  job: { canton?: string; location?: string },
  locale: Locale,
): JobCantonListing {
  const canton = resolveJobListingCanton(job);
  const where = getCantonI18nParams(canton).cantonPrep;
  const label = {
    it: `Tutte le offerte di lavoro ${where}`,
    en: `All job openings ${where}`,
    de: `Alle offenen Stellen ${where}`,
    fr: `Toutes les offres d'emploi ${where}`,
  }[locale];
  return {
    canton,
    href: buildPath({ activeTab: 'job-board', jobBoardCanton: canton }, locale),
    label,
  };
}

/** The fields of an active job that prove its employer has a page in a canton. */
export interface ActiveEmployerJob {
  company?: string;
  companyKey?: string;
  canton?: string;
  location?: string;
}

export interface JobLinkTarget {
  /** Route slug of the specific page, or '' when the link is the canton listing. */
  slug: string;
  canton: string;
  href: string;
}

function listingTarget(canton: string, locale: Locale): JobLinkTarget {
  return { slug: '', canton, href: buildPath({ activeTab: 'job-board', jobBoardCanton: canton }, locale) };
}

/**
 * Employer link of an inactive ad. Ticino employer pages exist for every
 * employer the crawlers know (companyHubBridgePlugin). Elsewhere the build
 * emits the page only for an employer with an active job in that canton, so
 * `activeJobs` has to show one.
 */
export function jobCompanyTarget(
  job: ActiveEmployerJob,
  activeJobs: readonly ActiveEmployerJob[],
  locale: Locale,
): JobLinkTarget {
  const canton = resolveJobListingCanton(job);
  let company = '';
  if (canton === 'TI') {
    const own = rawCompanySlug(job.company || '');
    company = resolveBrandCanonical(own) ?? own;
  } else if (canton !== AGGREGATE_KEY) {
    const wanted = canonicalCompanyProfileSlug(job.company || '', job.companyKey);
    const proof = wanted && activeJobs.some((active) =>
      canonicalCompanyProfileSlug(active.company || '', active.companyKey) === wanted
      && resolveJobListingCanton(active) === canton
      && !isSpontaneousJob(active));
    if (proof) company = wanted;
  }
  if (!company) return listingTarget(canton, locale);
  const slug = `${COMPANY_ROUTE_PREFIX[locale]}-${company}`;
  return { slug, canton, href: buildPath({ activeTab: 'job-board', jobBoardCanton: canton, jobSlug: slug }, locale) };
}

/**
 * Place link of an inactive ad: the city hub of the ad's canton. In Ticino only
 * the historic city hubs, which are the ones the router keeps as pages.
 */
export function jobLocationTarget(
  job: { canton?: string; location?: string },
  locale: Locale,
): JobLinkTarget {
  const canton = resolveJobListingCanton(job);
  const hub = canton === AGGREGATE_KEY ? null : resolveCantonCityHub(canton, job.location || '');
  if (!hub || (canton === 'TI' && !CITY_HUB_KEYS.includes(hub.slug))) return listingTarget(canton, locale);
  return { slug: hub.slug, canton, href: buildPath({ activeTab: 'job-board', jobBoardCanton: canton, jobBoardCity: hub.slug }, locale) };
}
