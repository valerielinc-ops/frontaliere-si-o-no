import { useEffect, useMemo, useState } from 'react';
import { type Locale, getLocale, LOCALE_LABELS } from '@/services/i18n';
import { ensureArticleSlugData, isArticleRouteAvailableInLocale, parsePath } from '@/services/router';

const allLocales = Object.keys(LOCALE_LABELS) as Locale[];

/**
 * The locales offered for the page on screen: an article whose translation is
 * not published yet has no page in that language, so the language is hidden
 * instead of leading to a missing page. Every other page offers all locales.
 */
function localesForCurrentPage(): Locale[] {
  if (typeof window === 'undefined') return allLocales;
  const { route } = parsePath(window.location.pathname);
  const pageLocale = getLocale();
  return allLocales.filter((locale) => locale === pageLocale || isArticleRouteAvailableInLocale(route, locale));
}

/** The languages a menu offers while it is `open`. */
export function useAvailableLocales(open: boolean): Locale[] {
  // Bumped once the slug map of the page on screen is loaded: until then an
  // article is not proven to exist in the other languages (see
  // isArticleRouteAvailableInLocale), so the list is recomputed when it lands.
  const [slugDataVersion, setSlugDataVersion] = useState(0);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    let cancelled = false;
    const { route } = parsePath(window.location.pathname);
    ensureArticleSlugData(route).then(() => {
      if (!cancelled) setSlugDataVersion((version) => version + 1);
    });
    return () => { cancelled = true; };
  }, [open]);

  // Recomputed each time the menu opens, so it follows the page on screen.
  return useMemo(
    () => (open ? localesForCurrentPage() : allLocales),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, slugDataVersion],
  );
}
