/** Rows of the full company directory (`/aziende-che-assumono/tutte/`). */
import type { CantonJobEntry } from './cantonArchivePlan';
import { cantonCompanyHubs } from './cantonCompanyHubRegistry';
import { employerProfileSlugForJob } from './employerProfileRecords.mjs';

type DirectoryLocale = 'it' | 'en' | 'de' | 'fr';

export interface DirectoryCompany {
  /** Name as the employer writes it. */
  readonly name: string;
  /** Active Ticino ads: the number printed by the company page itself. */
  readonly jobs: number;
  readonly logoKey: string;
  /** Towns of those ads, most ads first; empty when they are not certain. */
  readonly towns: readonly string[];
}

const MAX_TOWNS = 3;

/**
 * Companies with a page in the Ticino section, by the slug of that page.
 *
 * The ads were counted by `employerKey`, which names the source of the ad: the
 * 637 employers read from Job-Room all showed the total of Job-Room. The count
 * now comes from the registry filled by the company pages.
 */
export function ticinoDirectoryCompanies(snapshotJobs: readonly CantonJobEntry[]): Map<string, DirectoryCompany> {
  const townsBySlug = new Map<string, Map<string, number>>();
  for (const { employer, employerKey, city } of snapshotJobs) {
    const slug = employerProfileSlugForJob({ company: employer, companyKey: employerKey });
    if (!slug || !city) continue;
    const towns = townsBySlug.get(slug) ?? new Map<string, number>();
    townsBySlug.set(slug, towns.set(city, (towns.get(city) ?? 0) + 1));
  }
  return new Map(cantonCompanyHubs('TI').map(({ slug, name, jobs, logoKey }) => {
    const towns = [...(townsBySlug.get(slug) ?? [])]
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'it'))
      .map(([town]) => town);
    // The snapshot is weekly: more towns than ads means some ads are gone.
    return [slug, { name, jobs, logoKey, towns: towns.length > jobs ? [] : towns }];
  }));
}

/** «Lugano, Biasca, Chiasso e altri 4». */
export function townListLabel(locale: DirectoryLocale, towns: readonly string[]): string {
  const rest = towns.length - MAX_TOWNS;
  const shown = towns.slice(0, MAX_TOWNS).join(', ');
  if (rest <= 0) return shown;
  return `${shown} ${{
    it: rest === 1 ? 'e un altro comune' : `e altri ${rest} comuni`,
    en: rest === 1 ? 'and 1 more town' : `and ${rest} more towns`,
    de: rest === 1 ? 'und 1 weiterer Ort' : `und ${rest} weitere Orte`,
    fr: rest === 1 ? 'et 1 autre commune' : `et ${rest} autres communes`,
  }[locale]}`;
}
