/**
 * Job ad breadcrumb: Home / canton section / city / ad. The static page builds
 * it in `jobsSeoPagesPlugin`; the app view that replaces that page builds it
 * with `jobBreadcrumbTrail`, so the trail survives hydration.
 * `tests/job-detail-breadcrumbs.test.tsx` runs both and keeps them equal.
 *
 * City level: only a hub the build is known to emit is linked, resolved the same way the
 * hubs are grouped: one per municipality of the job's canton, with the curated
 * Ticino cities on their legacy paths. Anything else returns null and the trail
 * goes straight from the canton section to the ad.
 */
import { buildCityHubPath, CITY_HUB_DISPLAY_NAME, CITY_HUB_KEYS } from '../cityJobsHub';
import type { JobBoardLocale } from '../jobBoardSeoPure';
import { cantonPlacePhrase } from '../../services/cantonList';
import { getCantonDisplayName } from './cantonDisplay';
import { resolveCantonSection, resolveJobCanton } from './cantonSection';
import { normalizeCitySlug, resolveCantonCityHub } from './cantonCities';
import { localizedCityName } from './cityDisplayName';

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
  // The same name as the page it leads to: «Ginevra», «Genève», «Genf».
  const name = localizedCityName(city.slug, canton, locale, (curated && CITY_HUB_DISPLAY_NAME[curated]) ?? city.display);
  return { name, path: curated ? buildCityHubPath(locale, curated) : `${sectionPath.replace(/\/+$/, '')}/${city.slug}/` };
}

const HOME_NAME: Record<JobBoardLocale, string> = {
  it: 'Home',
  en: 'Home',
  de: 'Startseite',
  fr: 'Accueil',
};

function sectionName(locale: JobBoardLocale, cantonDisplay: string): string {
  const verb: Record<JobBoardLocale, string> = { it: 'Cerca lavoro', en: 'Find jobs', de: 'Jobs', fr: 'Trouver un emploi' };
  return `${verb[locale] ?? verb.it} ${cantonPlacePhrase(cantonDisplay, locale)}`;
}

/** The shared canton table names the half cantons by URL group only. */
const HALF_CANTON_NAMES: Record<string, Record<JobBoardLocale, string>> = {
  BS: { it: 'Basilea Città', en: 'Basel-City', de: 'Basel-Stadt', fr: 'Bâle-Ville' },
  BL: { it: 'Basilea Campagna', en: 'Basel-Country', de: 'Baselland', fr: 'Bâle-Campagne' },
  AR: { it: 'Appenzello Esterno', en: 'Appenzell Ausserrhoden', de: 'Appenzell Ausserrhoden', fr: 'Appenzell Rhodes-Extérieures' },
  AI: { it: 'Appenzello Interno', en: 'Appenzell Innerrhoden', de: 'Appenzell Innerrhoden', fr: 'Appenzell Rhodes-Intérieures' },
};

/** Canton name as the static job page writes it. */
function jobCantonName(canton: string, locale: JobBoardLocale): string {
  const code = canton.toUpperCase();
  return HALF_CANTON_NAMES[code]?.[locale] ?? getCantonDisplayName(code, locale);
}

/** Linked levels of the trail; the ad itself is appended by the renderer. */
export function jobBreadcrumbTrail(
  locale: JobBoardLocale,
  job: { canton?: string; location?: string },
): JobCityCrumb[] {
  const canton = resolveJobCanton(job);
  const homePath = locale === 'it' ? '/' : `/${locale}/`;
  const sectionPath = `${homePath}${resolveCantonSection(locale, canton)}/`;
  const city = jobCityCrumb(locale, canton, String(job.location || ''), sectionPath);
  return [
    { name: HOME_NAME[locale], path: homePath },
    { name: sectionName(locale, jobCantonName(String(job.canton || 'TI'), locale)), path: sectionPath },
    ...(city ? [city] : []),
  ];
}
