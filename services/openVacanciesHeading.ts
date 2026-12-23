/**
 * Heading of a page that lists open vacancies in place of an ad no record proves.
 *
 * Two surfaces write it: the build, for a URL with a page of its own
 * (`build-plugins/shared/unresolvedJobLanding.ts`), and `JobOrphanView`, for a URL
 * opened inside the app. The words live here so both name the same scope the same
 * way: «in Zurigo» reads as the city, and the list holds the whole canton.
 */
import { frenchCantonOfPhrase, getCantonLabel, type CantonLocale } from './cantonList';

/** «nel Canton Zurigo»; the whole country without a canton. */
export function cantonScopeText(canton: string | null, locale: CantonLocale): string {
  if (!canton) return { it: 'in Svizzera', en: 'in Switzerland', de: 'in der Schweiz', fr: 'en Suisse' }[locale];
  const name = getCantonLabel(canton, locale);
  return { it: `nel Canton ${name}`, en: `in the canton of ${name}`, de: `im Kanton ${name}`, fr: frenchCantonOfPhrase(name) }[locale];
}

/** `where` with its preposition; `role` as the heading words of a taxonomy role. */
export function openVacanciesHeading(where: string, locale: CantonLocale, role = ''): string {
  if (locale === 'it') return `Lavoro ${role ? `${role} ` : ''}${where}: offerte attive`;
  if (locale === 'en') return `${role ? `${role} jobs` : 'Jobs'} ${where}: open positions`;
  if (locale === 'de') return `Stellen ${role ? `${role} ` : ''}${where}: offene Angebote`;
  return `Emploi ${role ? `${role} ` : ''}${where} : offres ouvertes`;
}
