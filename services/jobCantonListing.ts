/**
 * «All jobs» link of a single ad: the listing of the ad's own canton, or the
 * Swiss one when the canton is not known. Every canton URL group and the
 * aggregate have an emitted listing page, so the link never leads to a 404.
 */

import {
  AGGREGATE_KEY,
  ALL_CANTON_CODES,
  resolveCantonGroup,
  resolveKnownJobCanton,
} from '@/build-plugins/shared/cantonSection';
import { buildPath } from '@/services/router';
import { getCantonI18nParams, type Locale } from '@/services/i18n';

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
