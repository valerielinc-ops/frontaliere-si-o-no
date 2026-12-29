/**
 * Verified employer facts from `data/company-profiles.json`, printed on the
 * company pages in the page language.
 *
 * Every profile carries its sources. A fact without one is left out of the
 * file, so the page prints only the lines it can stand behind.
 */
import { jobSectorFamilyLabel, type JobSectorFamily } from '../../services/jobSectorFamily';
import { CITY_EXONYMS } from './cityExonyms';
import { groupThousands } from './lseSentences';

export type CompanyProfileLocale = 'it' | 'en' | 'de' | 'fr';

export interface CompanyProfile {
  name?: string;
  /** Other company-page slugs of the same employer. */
  pageSlugs?: string[];
  founded?: number;
  /** Industry of the company itself, never derived from its job ads. */
  sectorFamily?: JobSectorFamily;
  /** NOGA division for the BFS wage of the same industry in Ticino. */
  nogaDivision?: string;
  /** `approx` marks a round figure from an undated company page: then there is no year. */
  employees?: { value: number; scope: 'company' | 'switzerland' | 'group'; year?: number; approx?: boolean };
  headquarters?: string;
  description?: Partial<Record<CompanyProfileLocale, string>>;
  sources?: string[];
}

const LABELS: Record<CompanyProfileLocale, Record<'title' | 'founded' | 'employees' | 'sector' | 'hq' | 'about' | 'company' | 'switzerland' | 'group', string>> = {
  it: { title: 'Informazioni chiave', founded: 'Anno di fondazione', employees: 'Dipendenti', sector: 'Settore', hq: 'Sede principale', about: 'circa', company: 'in tutta l’azienda', switzerland: 'in Svizzera', group: 'in tutto il gruppo' },
  en: { title: 'Key facts', founded: 'Founded', employees: 'Employees', sector: 'Industry', hq: 'Headquarters', about: 'about', company: 'in the whole company', switzerland: 'in Switzerland', group: 'in the whole group' },
  de: { title: 'Eckdaten', founded: 'Gegründet', employees: 'Mitarbeitende', sector: 'Branche', hq: 'Hauptsitz', about: 'rund', company: 'im ganzen Unternehmen', switzerland: 'in der Schweiz', group: 'im gesamten Konzern' },
  fr: { title: 'Informations clés', founded: 'Année de fondation', employees: 'Effectif', sector: 'Secteur', hq: 'Siège principal', about: 'environ', company: 'dans toute l’entreprise', switzerland: 'en Suisse', group: 'dans tout le groupe' },
};

/** The profiles of `data/company-profiles.json`, reachable from every page slug of the employer. */
export function companyProfilesBySlug(raw: unknown): Record<string, CompanyProfile> {
  const bySlug: Record<string, CompanyProfile> = {};
  if (!raw || typeof raw !== 'object') return bySlug;
  for (const [key, value] of Object.entries(raw)) {
    if (key === '_meta' || !value || typeof value !== 'object') continue;
    const profile = value as CompanyProfile;
    for (const slug of [key, ...(profile.pageSlugs ?? [])]) bySlug[slug] = profile;
  }
  return bySlug;
}

/** «Basilea», «Bâle» for the official «Basel» of the profile. */
function townName(official: string, locale: CompanyProfileLocale): string {
  const slug = official.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, '-');
  return CITY_EXONYMS[slug]?.[locale] ?? official;
}

export function renderCompanyProfile(
  profile: CompanyProfile,
  locale: CompanyProfileLocale,
  esc: (raw: string) => string,
): string {
  const label = LABELS[locale];
  const rows: Array<readonly [string, string]> = [];
  if (profile.founded) rows.push([label.founded, String(profile.founded)]);
  if (profile.employees) {
    const { value, scope, year, approx } = profile.employees;
    rows.push([label.employees, `${approx ? `${label.about} ` : ''}${groupThousands(value, locale)} ${label[scope]}${year ? ` (${year})` : ''}`]);
  }
  if (profile.sectorFamily) rows.push([label.sector, jobSectorFamilyLabel(profile.sectorFamily, locale)]);
  if (profile.headquarters) rows.push([label.hq, townName(profile.headquarters, locale)]);
  // No fallback to another language: a paragraph in Italian on a German page is worse than none.
  const description = profile.description?.[locale] ?? '';
  if (rows.length === 0 && !description) return '';
  const facts = rows.length > 0
    ? `<aside class="s-nq3Bca"><h3 class="s-R_q_mI">${esc(label.title)}</h3><ul class="s-fGW3CV">${rows
        .map(([name, value]) => `<li><strong>${esc(name)}${locale === 'fr' ? '\u00a0' : ''}:</strong> ${esc(value)}</li>`)
        .join('')}</ul></aside>`
    : '';
  return `<section class="company-profile s-vJhV9y">${facts}${description ? `<p class="s-AA8lz_">${esc(description)}</p>` : ''}</section>`;
}
