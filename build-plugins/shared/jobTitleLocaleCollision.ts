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

/**
 * A recorded archive identity is shared by every locale, even in shard builds.
 * With `onlyFor`, compose just the headlines that decide that one locale: a
 * page is written in one language, and `it` never takes a qualifier. A caller
 * that asks locale by locale passes the same `keys` array, one per record, so
 * no headline is composed twice.
 */
export function jobTitleLocaleQualifiers(
  title: string, company: string, location: string,
  measureLength: (value: string) => number,
  titlesByLocale: Partial<Record<Locale, string>> = {},
  onlyFor?: Locale,
  keys: string[] = [],
): Partial<Record<Locale, string>> {
  const locales = Object.keys(JOB_TITLE_LOCALE_LABELS) as Locale[];
  const keyAt = (index: number): string => keys[index] ??= jobTitleLocaleKey(
    titlesByLocale[locales[index]] || title, company, location, locales[index], measureLength,
  );
  const qualifiers: Partial<Record<Locale, string>> = {};
  for (const locale of onlyFor === undefined ? locales : [onlyFor]) {
    const index = locales.indexOf(locale);
    if (locales.slice(0, index).some((_, earlier) => keyAt(earlier) === keyAt(index))) {
      qualifiers[locale] = JOB_TITLE_LOCALE_LABELS[locale];
    }
  }
  return qualifiers;
}
