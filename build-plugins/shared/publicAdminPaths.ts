/**
 * URL space of the «public administration» page of each canton:
 * `/{canton section}/{segment}/`, one segment per language.
 *
 * Browser-safe (the router imports it). Ticino has no such page: it keeps
 * `/concorsi-pubblici-lugano/`.
 */

import { ALL_CANTON_CODES, resolveCantonSection, type CantonLocale } from './cantonSection.ts';

export const PUBLIC_ADMIN_SEGMENT: Readonly<Record<CantonLocale, string>> = {
  it: 'amministrazione-pubblica',
  en: 'public-administration-jobs',
  de: 'stellen-verwaltung',
  fr: 'emploi-administration',
};

export const PUBLIC_ADMIN_LOCALES: readonly CantonLocale[] = ['it', 'en', 'de', 'fr'];

/** Canton URL groups that can have the page. */
export const PUBLIC_ADMIN_CANTONS: readonly string[] = ALL_CANTON_CODES.filter((code) => code !== 'TI');

const RESERVED: ReadonlySet<string> = new Set(Object.values(PUBLIC_ADMIN_SEGMENT));

/** No job may publish under one of these slugs: the address belongs to the canton page. */
export function takesPublicAdminSlug(job: { slug?: unknown; slugByLocale?: unknown }): boolean {
  const localized = job.slugByLocale && typeof job.slugByLocale === 'object' ? Object.values(job.slugByLocale) : [];
  return [job.slug, ...localized].some((slug) => RESERVED.has(String(slug ?? '').trim()));
}

export function buildPublicAdminPath(locale: CantonLocale, canton: string): string {
  const prefix = locale === 'it' ? '' : `/${locale}`;
  return `${prefix}/${resolveCantonSection(locale, canton)}/${PUBLIC_ADMIN_SEGMENT[locale]}/`;
}

let emittedPaths: ReadonlySet<string> | undefined;

/** Every address of the family has a file on every build: the page or its bridge. */
export function isPublicAdminPath(urlPath: string): boolean {
  emittedPaths ??= new Set(PUBLIC_ADMIN_CANTONS.flatMap((canton) =>
    PUBLIC_ADMIN_LOCALES.map((locale) => buildPublicAdminPath(locale, canton))));
  return emittedPaths.has(urlPath.endsWith('/') ? urlPath : `${urlPath}/`);
}
