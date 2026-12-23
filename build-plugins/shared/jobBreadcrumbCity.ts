/**
 * City level of a job ad breadcrumb: Home / canton section / city / ad.
 *
 * Only a hub the build is known to emit is linked, resolved the same way the
 * hubs are grouped: one per municipality of the job's canton, with the curated
 * Ticino cities on their legacy paths. Anything else returns null and the trail
 * goes straight from the canton section to the ad.
 */
import { buildCityHubPath, CITY_HUB_DISPLAY_NAME, CITY_HUB_KEYS } from '../cityJobsHub';
import type { JobBoardLocale } from '../jobBoardSeoPure';
import { normalizeCitySlug, resolveCantonCityHub } from './cantonCities';

export interface JobCityCrumb {
  readonly name: string;
  /** Site-relative path with trailing slash. */
  readonly path: string;
}

export function jobCityCrumb(
  locale: JobBoardLocale,
  canton: string,
  location: string,
  /** Canton section root of the ad, e.g. `/en/find-jobs-zurich/`. */
  sectionPath: string,
): JobCityCrumb | null {
  const city = resolveCantonCityHub(canton, location);
  if (!city) return null;
  const curated = canton === 'TI' ? CITY_HUB_KEYS.find((key) => normalizeCitySlug(key) === city.slug) : undefined;
  if (curated) return { name: CITY_HUB_DISPLAY_NAME[curated] ?? city.display, path: buildCityHubPath(locale, curated) };
  return { name: city.display, path: `${sectionPath.replace(/\/+$/, '')}/${city.slug}/` };
}
