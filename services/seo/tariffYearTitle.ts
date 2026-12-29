import { defaultTicinoCalculatorTaxYear } from '../ticinoTariffYear';
import type { SEOMetadata } from '../seoService';

/**
 * Home and evergreen copy can announce the next tariff year before it is active.
 * The calculator pages with computed salary figures keep following the tariff
 * selected by the calculator itself.
 */
export const EVERGREEN_FULL = [
  '/',
  '/calcola-stipendio/',
  '/tasse-e-pensione/',
  '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/',
  '/vivere-in-ticino/',
  '/vivere-in-ticino/attrazioni-svizzera-italiana/',
  '/calcola-stipendio/confronta-retribuzione-ral/',
  '/calcola-stipendio/simula-cambio-residenza/',
  '/calcola-stipendio/quanto-guadagneresti-in-svizzera/',
  '/calcola-stipendio/simula-busta-paga/',
  '/guida-frontaliere/costo-auto-pendolare/',
  '/guida-frontaliere/trasferire-auto-svizzera/',
  '/guida-frontaliere/primo-giorno-lavoro/',
  '/tasse-e-pensione/quiz-fiscale/',
  '/tasse-e-pensione/credito-imposta/',
  '/tasse-e-pensione/tasse-svizzere-frontalieri/',
  '/tasse-e-pensione/ristorni-fiscali/',
  '/glossario-frontaliere/',
  '/domande-frequenti-frontalieri/',
  '/consulenza/',
  '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/',
  '/guida-tassazione-frontalieri-2026/',
] as const;

export const EVERGREEN_HEADLINE = [
  '/compara-servizi/confronta-operatori-mobili/',
  '/statistiche/migliori-comuni-frontiera/',
  '/vita-in-ticino/lavoro-a-lugano/',
  '/vita-in-ticino/oss-svizzera/',
  '/statistiche/stipendi-svizzera-vs-italia/',
  '/guida-frontaliere/disoccupazione-transfrontaliera/',
] as const;

const EVERGREEN_FULL_PATHS = new Set<string>(EVERGREEN_FULL);
const EVERGREEN_HEADLINE_PATHS = new Set<string>(EVERGREEN_HEADLINE);

// Only these Italian pages have a verified primary Article identified by mainEntityOfPage.
const ITALIAN_EVERGREEN_ARTICLE_PATHS = new Set([
  '/tasse-e-pensione/tasse-svizzere-frontalieri/',
  '/vita-in-ticino/lavoro-a-lugano/',
  '/vita-in-ticino/oss-svizzera/',
  '/statistiche/stipendi-svizzera-vs-italia/',
]);

export function isItalianEvergreenArticlePath(path: string): boolean {
  return ITALIAN_EVERGREEN_ARTICLE_PATHS.has(path);
}

/**
 * Year used by page headlines. Until a later published tariff is selected,
 * headline copy stays at 2027 instead of claiming an unpublished tax year.
 */
export function headlineYear(now: Date = new Date()): number {
  return Math.max(2027, defaultTicinoCalculatorTaxYear(now));
}

export function serpYearForTitle(title: string, configuredYear: string): number | undefined {
  if (/\b20\d{2}\b/.test(title)) return undefined;
  const configured = Number.parseInt(configuredYear, 10);
  return Math.max(Number.isFinite(configured) ? configured : 0, headlineYear());
}

/** Add the headline year to ratified pages whose source title has no year yet. */
export function withHeadlineYear(text: string, year: number): string {
  const updated = withYear(text, year);
  if (new RegExp(`\\b${year}\\b`).test(updated)) return updated;
  const finalPipe = updated.lastIndexOf(' | ');
  return finalPipe >= 0
    ? `${updated.slice(0, finalPipe)} ${year}${updated.slice(finalPipe)}`
    : `${updated} ${year}`;
}

export function usesHeadlineYear(path: string | undefined): boolean {
  return path !== undefined && (EVERGREEN_FULL_PATHS.has(path) || EVERGREEN_HEADLINE_PATHS.has(path));
}

export function usesFullHeadlineMetadata(path: string | undefined): boolean {
  return path !== undefined && EVERGREEN_FULL_PATHS.has(path);
}

/**
 * Titoli che dichiarano l'anno della simulazione o dell'esempio calcolato: nel sorgente
 * resta scritto «2026» (due script leggono i file SEO come testo), l'anno vero è quello
 * della tariffa usata.
 */
const PERMIT_COMPARISON_PATH = '/guida-frontaliere/confronta-permesso-g-vs-b/';
const PATHS_FOLLOWING_THE_TARIFF_YEAR = new Set([
  '/',
  '/calcola-stipendio/',
  '/compara-servizi/confronta-offerte-lavoro/',
  PERMIT_COMPARISON_PATH,
]);

/**
 * Anno del confronto fra permessi: premi, tariffa, testi e titolo cambiano insieme. I premi
 * 2027 valgono dalle 00:00 UTC del 1° gennaio, un'ora dopo la tariffa: in quell'ora la
 * pagina resta tutta 2026.
 */
export const permitComparisonYear = (tariffYear: number, now: Date = new Date()): 2026 | 2027 =>
  tariffYear >= 2027 && now.getTime() >= Date.UTC(2027, 0, 1) ? 2027 : 2026;

/** Anno che titolo e descrizione di una pagina prendono dalla tariffa in uso. */
export const tariffYearForPath = (path: string | undefined, tariffYear: number, now: Date = new Date()): number =>
  path === PERMIT_COMPARISON_PATH ? permitComparisonYear(tariffYear, now) : tariffYear;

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

export function seoEntryForTariffYear(meta: SEOMetadata, tariffYear: number, now: Date = new Date()): SEOMetadata {
  const path = meta.canonicalPath;
  const year = tariffYearForPath(path, tariffYear, now);
  const evergreenHeadline = usesHeadlineYear(path);
  const updatesHeadline = evergreenHeadline || headlineFollowsTariffYear(path);
  if (!updatesHeadline) return meta;

  const headline = {
    ...meta,
    title: evergreenHeadline ? withHeadlineYear(meta.title, headlineYear(now)) : withYear(meta.title, year),
    ogTitle: meta.ogTitle && (evergreenHeadline ? withHeadlineYear(meta.ogTitle, headlineYear(now)) : withYear(meta.ogTitle, year)),
    h1: meta.h1 && (evergreenHeadline ? withHeadlineYear(meta.h1, headlineYear(now)) : withYear(meta.h1, year)),
  };
  const updatesDescription = usesFullHeadlineMetadata(path) || followsTariffYear(path);
  if (!updatesDescription) return headline;
  const descriptionYear = evergreenHeadline ? headlineYear(now) : year;
  return {
    ...headline,
    description: withYear(meta.description, descriptionYear),
    ogDescription: meta.ogDescription && withYear(meta.ogDescription, descriptionYear),
  };
}
