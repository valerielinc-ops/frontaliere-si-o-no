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
import { getCantonDisplayName } from '@/build-plugins/shared/cantonDisplay';
import { buildPath } from '@/services/router';
import type { Locale } from '@/services/i18n';

/** Canton URL group of the ad, or the aggregate key when it is unknown. */
export function resolveJobListingCanton(job: { canton?: string; location?: string }): string {
  const known = resolveKnownJobCanton(job);
  // resolveCantonGroup('') means Ticino, so an unknown canton must not reach it.
  const group = known ? resolveCantonGroup(known) : '';
  return ALL_CANTON_CODES.includes(group) ? group : AGGREGATE_KEY;
}

const GERMAN_ARTICLE: Record<string, string> = {
  TI: 'im', VS: 'im', AG: 'im', TG: 'im', JU: 'im', VD: 'in der',
};

function wherePhrase(canton: string, locale: Locale): string {
  if (canton === AGGREGATE_KEY) {
    return { it: 'in Svizzera', en: 'in Switzerland', de: 'in der Schweiz', fr: 'en Suisse' }[locale];
  }
  const name = getCantonDisplayName(canton, locale);
  if (locale === 'de') return `${GERMAN_ARTICLE[canton] ?? 'in'} ${name}`;
  if (locale !== 'fr') return `in ${name}`;
  if (canton === 'TI') return `au ${name}`;
  if (canton === 'VS') return `en ${name}`;
  if (canton === 'GR') return `aux ${name}`;
  if (canton === 'JU') return `dans le canton du ${name}`;
  return `dans le canton ${/^[aeiou]/i.test(name) ? "d'" : 'de '}${name}`;
}

export interface JobCantonListing {
  canton: string;
  href: string;
  label: string;
}

export function jobCantonListing(
  job: { canton?: string; location?: string },
  locale: Locale,
): JobCantonListing {
  const canton = resolveJobListingCanton(job);
  const where = wherePhrase(canton, locale);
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
