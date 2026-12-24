import { composeSerpJobTitle, finalizeJobBoardTitle, TITLE_MAX_CHARS } from './titleSuffix';

export const JOB_TITLE_LOCALE_LABELS = {
  it: 'Italiano', en: 'English', de: 'Deutsch', fr: 'Français',
} as const;
type Locale = keyof typeof JOB_TITLE_LOCALE_LABELS;

/** The headline the job renderer emits, in the form in which locales are compared. */
export function jobTitleLocaleKey(
  title: string, company: string, location: string, locale: string,
  measureLength: (value: string) => number,
): string {
  const composed = composeSerpJobTitle(title, company, location, locale, { measureLength });
  return finalizeJobBoardTitle(composed, TITLE_MAX_CHARS, measureLength)
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A recorded archive identity is shared by every locale, even in shard builds. */
export function jobTitleLocaleQualifiers(
  title: string, company: string, location: string,
  measureLength: (value: string) => number,
  titlesByLocale: Partial<Record<Locale, string>> = {},
): Partial<Record<Locale, string>> {
  const locales = Object.keys(JOB_TITLE_LOCALE_LABELS) as Locale[];
  const keys = locales.map((locale) => jobTitleLocaleKey(titlesByLocale[locale] || title, company, location, locale, measureLength));
  const qualifiers: Partial<Record<Locale, string>> = {};
  for (let index = 1; index < locales.length; index++) {
    if (keys.indexOf(keys[index]) < index) {
      qualifiers[locales[index]] = JOB_TITLE_LOCALE_LABELS[locales[index]];
    }
  }
  return qualifiers;
}
