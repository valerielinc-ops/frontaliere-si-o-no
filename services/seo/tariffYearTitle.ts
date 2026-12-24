import type { SEOMetadata } from '../seoService';

/**
 * Titoli di home e calcolatore: nel sorgente resta scritto «2026» (due script leggono
 * `seo-pages.ts` come testo), l'anno vero è quello della tariffa che il calcolatore usa.
 */
const PATHS_FOLLOWING_THE_TARIFF_YEAR = new Set(['/', '/calcola-stipendio/']);

export const withYear = (text: string, year: number): string => text.replace(/\b2026\b/g, String(year));

export function followsTariffYear(path: string | undefined): boolean {
  return path !== undefined && PATHS_FOLLOWING_THE_TARIFF_YEAR.has(path);
}

export function seoEntryForTariffYear(meta: SEOMetadata, year: number): SEOMetadata {
  if (!followsTariffYear(meta.canonicalPath)) return meta;
  return {
    ...meta,
    title: withYear(meta.title, year),
    description: withYear(meta.description, year),
    ogTitle: meta.ogTitle && withYear(meta.ogTitle, year),
    ogDescription: meta.ogDescription && withYear(meta.ogDescription, year),
  };
}
