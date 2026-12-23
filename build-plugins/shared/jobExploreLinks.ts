import type { JobBoardLocale } from '../jobBoardSeo';
import { CITY_HUB_DISPLAY_NAME, CITY_HUB_KEYS, jobMatchesCity, type CityCountableJob } from '../cityJobsHub';
import { buildCantonSectorHubPath, SECTOR_HUB_DISPLAY, type SectorHubKey } from '../jobSectorLanding';
import { normalizeCitySlug, resolveCantonCityHub } from './cantonCities';
import { cantonLocative } from './cantonLocative';
import { AGGREGATE_KEY, resolveCantonSection } from './cantonSection';
import { localizedCityName } from './cityDisplayName';
import { cityAtPhrase } from './cityPhrases';
import { escHtml } from './htmlEscape';

const COPY: Record<JobBoardLocale, {
  heading: string;
  city: string;
  sector: (label: string, where: string) => string;
}> = {
  it: { heading: 'Esplora annunci simili', city: 'Offerte di lavoro', sector: (label, where) => `Offerte ${label} ${where}` },
  en: { heading: 'Explore similar jobs', city: 'Jobs', sector: (label, where) => `${label} jobs ${where}` },
  de: { heading: 'Ähnliche Stellen entdecken', city: 'Stellenangebote', sector: (label, where) => `${label}: Stellen ${where}` },
  fr: { heading: 'Explorer des offres similaires', city: 'Offres d’emploi', sector: (label, where) => `Offres ${label} ${where}` },
};

/**
 * Cantons linked for the same trade from a Ticino job (#4303 item 2). Curated:
 * every canton has these pages, but 23 extra pills would bury the two that
 * matter.
 */
const CROSS_CANTON_PROMO_CANTONS = ['ZH', 'BE', 'BASILEA'] as const;

/** The town hub of a job: the build emits one for every municipality of every canton. */
export interface JobCityHub {
  canton: string;
  slug: string;
  display: string;
}

/**
 * Town hub of a job, or undefined when its canton or its municipality is not
 * known: «Svizzera», «Remote», a locality that is no municipality. The town is
 * always one of the job's canton: a Zurich job that says «Lugano» gets no link.
 */
export function resolveJobCityHub(linkCanton: string, job: Pick<CityCountableJob, 'location' | 'addressLocality'>): JobCityHub | undefined {
  if (linkCanton === AGGREGATE_KEY) return undefined;
  const hub = resolveCantonCityHub(linkCanton, String(job.location ?? ''));
  if (hub) return { canton: linkCanton, ...hub };
  // «Sede di Lugano»: the five main Ticino towns count anywhere in the location.
  const key = linkCanton === 'TI' ? CITY_HUB_KEYS.find((town) => jobMatchesCity(job, town)) : undefined;
  return key && { canton: 'TI', slug: normalizeCitySlug(key), display: CITY_HUB_DISPLAY_NAME[key] };
}

export function cityHubPath(locale: JobBoardLocale, city: Pick<JobCityHub, 'canton' | 'slug'>): string {
  return `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, city.canton)}/${city.slug}/`;
}

/** «Offerte di lavoro a Lugano»: the query the linked hub answers. */
export function cityHubLinkText(locale: JobBoardLocale, city: JobCityHub): string {
  return `${COPY[locale].city} ${cityAtPhrase(localizedCityName(city.slug, city.canton, locale, city.display), locale)}`;
}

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
  city?: JobCityHub;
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
  if (city) links.push(pill(cityHubPath(locale, city), 'pill-a', cityHubLinkText(locale, city)));
  if (sector) {
    links.push(sectorPill(sector, linkCanton, 'pill-w'));
    if (linkCanton === 'TI') {
      for (const canton of CROSS_CANTON_PROMO_CANTONS) links.push(sectorPill(sector, canton, 'pill-a'));
    }
  }
  return `<section class="section"><h4>${escHtml(copy.heading)}</h4><div class="pillrow">${links.join('')}</div></section>`;
}
