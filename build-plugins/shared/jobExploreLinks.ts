import { buildCityHubPath, CITY_HUB_DISPLAY_NAME, type CityHubKey } from '../cityJobsHub';
import type { JobBoardLocale } from '../jobBoardSeo';
import { buildCantonSectorHubPath, SECTOR_HUB_DISPLAY, type SectorHubKey } from '../jobSectorLanding';
import { cantonLocative } from './cantonLocative';
import { escHtml } from './htmlEscape';

const COPY: Record<JobBoardLocale, {
  heading: string;
  city: string;
  sector: (label: string, where: string) => string;
}> = {
  it: { heading: 'Esplora annunci simili', city: 'Tutti i lavori a', sector: (label, where) => `Offerte ${label} ${where}` },
  en: { heading: 'Explore similar jobs', city: 'All jobs in', sector: (label, where) => `${label} jobs ${where}` },
  de: { heading: 'Ähnliche Stellen entdecken', city: 'Alle Jobs in', sector: (label, where) => `${label}: Stellen ${where}` },
  fr: { heading: 'Explorer des offres similaires', city: 'Tous les emplois à', sector: (label, where) => `Offres ${label} ${where}` },
};

/**
 * Cantons linked for the same trade from a Ticino job (#4303 item 2). Curated:
 * every canton has these pages, but 23 extra pills would bury the two that
 * matter.
 */
const CROSS_CANTON_PROMO_CANTONS = ['ZH', 'BE', 'BASILEA'] as const;

/**
 * Hub links of one job page: its city, its sector inside the job's OWN canton
 * (`resolveJobLinkCanton`: the national sector page when the canton is unknown),
 * and, from Ticino only, the same sector in three large markets.
 *
 * The sector page always exists: `jobsSeoPagesPlugin` emits every (canton,
 * sector) pair, without a floor, and `jobSectorPagesPlugin` the Ticino ones. A
 * job that matches no sector gets no sector pill; the canton hub is already
 * linked at the top and at the bottom of the page.
 */
export function renderJobExploreLinks({ locale, linkCanton, city, sector }: {
  locale: JobBoardLocale;
  linkCanton: string;
  city?: CityHubKey;
  sector?: SectorHubKey;
}): string {
  if (!city && !sector) return '';
  const copy = COPY[locale];
  const pill = (href: string, className: string, text: string): string =>
    `<a href="${href}" class="pill ${className}">${escHtml(text)} &rarr;</a>`;
  const sectorPill = (key: SectorHubKey, canton: string, className: string): string => pill(
    buildCantonSectorHubPath(locale, canton, key),
    className,
    copy.sector(SECTOR_HUB_DISPLAY[locale][key], cantonLocative(locale, canton)),
  );
  const links: string[] = [];
  if (city) links.push(pill(buildCityHubPath(locale, city), 'pill-a', `${copy.city} ${CITY_HUB_DISPLAY_NAME[city]}`));
  if (sector) {
    links.push(sectorPill(sector, linkCanton, 'pill-w'));
    if (linkCanton === 'TI') {
      for (const canton of CROSS_CANTON_PROMO_CANTONS) links.push(sectorPill(sector, canton, 'pill-a'));
    }
  }
  return `<section class="section"><h4>${escHtml(copy.heading)}</h4><div class="pillrow">${links.join('')}</div></section>`;
}
