export type GottardoTrafficLocale = 'it' | 'en' | 'de' | 'fr';

export const GOTTARDO_TRAFFIC_PATHS: Readonly<Record<GottardoTrafficLocale, string>> = Object.freeze({
  it: '/traffico-gottardo/',
  en: '/en/gotthard-traffic/',
  de: '/de/gotthard-verkehr/',
  fr: '/fr/trafic-gothard/',
});

export const GOTTARDO_TRAFFIC_PAGE_PATHS: ReadonlySet<string> = new Set(
  Object.values(GOTTARDO_TRAFFIC_PATHS),
);

export function getGottardoTrafficLocale(pathname: string): GottardoTrafficLocale | null {
  const normalized = pathname.endsWith('/') ? pathname : `${pathname}/`;
  for (const [locale, path] of Object.entries(GOTTARDO_TRAFFIC_PATHS)) {
    if (normalized === path) return locale as GottardoTrafficLocale;
  }
  return null;
}
