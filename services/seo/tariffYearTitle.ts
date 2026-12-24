import type { SEOMetadata } from '../seoService';

/**
 * Titoli che dichiarano l'anno della simulazione: nel sorgente resta scritto «2026» (due
 * script leggono i file SEO come testo), l'anno vero è quello della tariffa usata.
 */
const PATHS_FOLLOWING_THE_TARIFF_YEAR = new Set(['/', '/calcola-stipendio/']);

/**
 * Pagine di stipendio i cui numeri escono dal simulatore con la tariffa in vigore:
 * seguono l'anno solo titolo, ogTitle e h1. Le descrizioni portano fasce scritte a mano
 * per il 2026 e l'anno accanto a una cifra resta quello del calcolo. Restano fuori i
 * confronti «2025-2026», dove i due anni sono l'argomento della pagina, e le pagine
 * «nuovo frontaliere 2026», dove 2026 è il nome del regime e non l'anno della tariffa.
 */
const SALARY_LANDING_PATH =
  /^\/calcola-stipendio\/(?:stipendio-netto-\d+-chf(?:-residenza-(?:entro|oltre)-20km)?|nuovi-frontalieri-oltre-20-km)\/$/;

export const withYear = (text: string, year: number): string => text.replace(/\b2026\b/g, String(year));

export function followsTariffYear(path: string | undefined): boolean {
  return path !== undefined && PATHS_FOLLOWING_THE_TARIFF_YEAR.has(path);
}

export function headlineFollowsTariffYear(path: string | undefined): boolean {
  return followsTariffYear(path) || (path !== undefined && SALARY_LANDING_PATH.test(path));
}

export function seoEntryForTariffYear(meta: SEOMetadata, year: number): SEOMetadata {
  if (!headlineFollowsTariffYear(meta.canonicalPath)) return meta;
  const headline = {
    ...meta,
    title: withYear(meta.title, year),
    ogTitle: meta.ogTitle && withYear(meta.ogTitle, year),
    h1: meta.h1 && withYear(meta.h1, year),
  };
  if (!followsTariffYear(meta.canonicalPath)) return headline;
  return {
    ...headline,
    description: withYear(meta.description, year),
    ogDescription: meta.ogDescription && withYear(meta.ogDescription, year),
  };
}
