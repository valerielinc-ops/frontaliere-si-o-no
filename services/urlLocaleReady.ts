/**
 * Every string falls back to Italian until the language chunks are in. The
 * first React frame therefore turned the served H1 (and the menu) of /en/, /de/
 * and /fr/ pages into Italian, then back once the chunks arrived. index.tsx
 * waits for them before that frame, in parallel with the App chunk and with the
 * served page still on screen.
 */
type PrefixedLocale = 'en' | 'de' | 'fr';

/** Language prefix of a URL path; Italian pages have none. */
export function prefixedLocale(pathname: string): PrefixedLocale | null {
  return (/^\/(en|de|fr)(?:\/|$)/.exec(pathname)?.[1] as PrefixedLocale | undefined) ?? null;
}

/** A translation chunk that never arrives must not hold the app. */
export const URL_LOCALE_WAIT_MS = 3000;

type LocaleLoader = (locale: PrefixedLocale) => Promise<unknown>;

const loadFromI18n: LocaleLoader = async (locale) => {
  const { ensureLocaleLoaded } = await import('./i18n');
  await ensureLocaleLoaded(locale);
};

/** Resolves (never rejects) when the first frame can speak the page's language. */
export async function urlLocaleReady(pathname: string, load: LocaleLoader = loadFromI18n): Promise<void> {
  const locale = prefixedLocale(pathname);
  if (!locale) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      load(locale),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, URL_LOCALE_WAIT_MS); }),
    ]);
  } catch {
    // Same outcome as before the wait: Italian text until i18n retries.
  } finally {
    clearTimeout(timer);
  }
}
