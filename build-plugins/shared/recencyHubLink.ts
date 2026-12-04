/**
 * The one definition of "where the 72-hour recency hub lives and how to link
 * it" for the static job-board pages.
 *
 * Googlebot spends most of its crawl on the home, the canton hubs and the
 * listing pages it already knows. A job posted today is reached fastest when
 * those pages link the recency hub, which in turn links every fresh active
 * posting (see jobRecencyPagesPlugin). Every producer of such a link (Ticino
 * hub block, canton hub sub-navigation, home block) imports this module so the
 * href and the anchor text cannot drift between locales or emitters.
 */

import { JOB_RECENCY_LANDING_SLUGS } from '../jobRecencyLanding';
import { SECTION_LEGACY_TI_PATH, type CantonLocale } from './cantonSection';

export type RecencyHubLocale = CantonLocale;

/**
 * Site-relative canonical path (leading and trailing slash) of the
 * "last 3 days" hub of a locale, e.g. `/cerca-lavoro-ticino/ultimi-3-giorni/`.
 * The hub lives under the Ticino section in every locale, whichever canton
 * hub links it: it lists the new postings of all cantons.
 */
export function recencyHubPath(locale: RecencyHubLocale): string {
  return `${SECTION_LEGACY_TI_PATH[locale]}${JOB_RECENCY_LANDING_SLUGS['last-3-days'][locale]}/`;
}

/** Visible, descriptive anchor text of the link to the last-3-days hub. */
export const RECENCY_HUB_LINK_LABEL: Record<RecencyHubLocale, string> = {
  it: 'Annunci degli ultimi 3 giorni',
  en: 'Jobs from the last 3 days',
  de: 'Stellen der letzten 3 Tage',
  fr: 'Offres des 3 derniers jours',
};
