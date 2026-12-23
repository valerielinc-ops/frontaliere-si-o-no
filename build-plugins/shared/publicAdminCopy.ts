/**
 * Words of the canton «public administration» page and of the links to it.
 * The canton phrase («nel Canton Vaud», «im Wallis», «dans le canton de Vaud»)
 * always comes from `cantonAtPhrase`. «Concorsi» is Italian only: in French
 * «concours» reads as a prize draw.
 */

import { cantonAtPhrase } from '../../services/cantonList';
import { TITLE_MAX_CHARS, visibleLength } from '../../services/seo/job-board-titles';
import { getCantonDisplayName } from './cantonDisplay';
import type { CantonLocale } from './cantonSection';
import { formatPostingDay } from './jobPostedDate';

/** Same budgets as the render-layer clamp of meta descriptions. */
const DESCRIPTION_MIN = 120;
const DESCRIPTION_MAX = 150;

interface Copy {
  /** `<title>` candidates, longest first. */
  titles: (at: string, n: number) => string[];
  /** Worded apart from the title (`audit:h1-title-duplicates`). */
  h1: (at: string, n: number) => string;
  lead: (at: string, n: number) => string;
  among: (list: string) => string;
  nextDeadline: (date: string) => string;
  details: string;
  /** Second and third way to reach the snippet floor, both factual. */
  lastRead: (date: string) => string;
  linked: string;
  readOn: (date: string, employers: number) => string;
  deadlines: string;
  openings: (n: number) => string;
  employerPage: (name: string) => string;
  officialSite: (domain: string) => string;
  newestOnly: (shown: number) => string;
  notCounted: string;
  allJobs: (at: string) => string;
  home: string;
  cantonCrumb: (at: string) => string;
  crumb: string;
  linkText: (at: string, n: number) => string;
  bridgeBody: (at: string) => string;
}

export const PUBLIC_ADMIN_COPY: Readonly<Record<CantonLocale, Copy>> = {
  it: {
    titles: (at, n) => [
      `Concorsi pubblici ${at}: ${n} posti nell’amministrazione`,
      `Concorsi pubblici ${at}: ${n} posti`,
      `Concorsi pubblici ${at}`,
    ],
    h1: (at, n) => `Concorsi e lavoro nell’amministrazione pubblica ${at}: ${n} posti aperti`,
    lead: (at, n) => `${n} posti aperti nell’amministrazione pubblica ${at}.`,
    among: (list) => `Enti: ${list}.`,
    nextDeadline: (date) => `Prossima scadenza: ${date}.`,
    details: 'Percentuale e scadenza quando l’ente le dichiara.',
    lastRead: (date) => `Fonti lette il ${date}.`,
    linked: 'Con i link agli annunci.',
    readOn: (date, m) => `Ultima lettura delle fonti: ${date} · Enti con posti aperti: ${m}`,
    deadlines: 'Prossime scadenze',
    openings: (n) => (n === 1 ? '1 posto' : `${n} posti`),
    employerPage: (name) => `Pagina di ${name}`,
    officialSite: (domain) => `Sito ufficiale: ${domain}`,
    newestOnly: (shown) => `Qui i ${shown} più recenti.`,
    notCounted: 'Scuole e sanità, non contate in questa pagina',
    allJobs: (at) => `Tutte le offerte di lavoro ${at}`,
    home: 'Home',
    cantonCrumb: (at) => `Cerca lavoro ${at}`,
    crumb: 'Amministrazione pubblica',
    linkText: (at, n) => `Amministrazione pubblica ${at}: ${n} posti`,
    bridgeBody: (at) => `In questo momento gli annunci dell’amministrazione pubblica ${at} non bastano per una pagina dedicata. Trovi tutte le offerte nella bacheca del cantone.`,
  },
  en: {
    titles: (at, n) => [
      `Public administration jobs ${at}: ${n} openings`,
      `Public administration jobs ${at}`,
    ],
    h1: (at, n) => `Public administration jobs ${at}: ${n} open positions`,
    lead: (at, n) => `${n} open positions in public administration ${at}.`,
    among: (list) => `Employers: ${list}.`,
    nextDeadline: (date) => `Next application deadline: ${date}.`,
    details: 'Workload and deadline where the employer states them.',
    lastRead: (date) => `Sources read on ${date}.`,
    linked: 'With links to each ad.',
    readOn: (date, m) => `Sources last read: ${date} · Employers with openings: ${m}`,
    deadlines: 'Next application deadlines',
    openings: (n) => (n === 1 ? '1 opening' : `${n} openings`),
    employerPage: (name) => `${name} employer page`,
    officialSite: (domain) => `Official site: ${domain}`,
    newestOnly: (shown) => `The ${shown} most recent are listed here.`,
    notCounted: 'Schools and healthcare, not counted on this page',
    allJobs: (at) => `All jobs ${at}`,
    home: 'Home',
    cantonCrumb: (at) => `Find jobs ${at}`,
    crumb: 'Public administration',
    linkText: (at, n) => `Public administration jobs ${at}: ${n} openings`,
    bridgeBody: (at) => `There are not enough public administration openings ${at} for a page of their own right now. All openings are on the canton job board.`,
  },
  de: {
    titles: (at, n) => [
      `Stellen Verwaltung ${at}: ${n} offene Stellen`,
      `Stellen Verwaltung ${at}: ${n} Stellen`,
      `Stellen Verwaltung ${at}`,
    ],
    h1: (at, n) => `Stellen in der öffentlichen Verwaltung ${at}: ${n} offene Stellen`,
    lead: (at, n) => `${n} offene Stellen in der öffentlichen Verwaltung ${at}.`,
    among: (list) => `Arbeitgeber: ${list}.`,
    nextDeadline: (date) => `Nächste Bewerbungsfrist: ${date}.`,
    details: 'Pensum und Frist, sofern der Arbeitgeber sie nennt.',
    lastRead: (date) => `Quellen gelesen am ${date}.`,
    linked: 'Mit Links zu den Inseraten.',
    readOn: (date, m) => `Quellen zuletzt gelesen: ${date} · Arbeitgeber mit offenen Stellen: ${m}`,
    deadlines: 'Nächste Bewerbungsfristen',
    openings: (n) => (n === 1 ? '1 offene Stelle' : `${n} offene Stellen`),
    employerPage: (name) => `Arbeitgeberseite ${name}`,
    officialSite: (domain) => `Offizielle Website: ${domain}`,
    newestOnly: (shown) => `Hier stehen die ${shown} neuesten.`,
    notCounted: 'Schulen und Gesundheitswesen, auf dieser Seite nicht mitgezählt',
    allJobs: (at) => `Alle Stellen ${at}`,
    home: 'Startseite',
    cantonCrumb: (at) => `Stellen ${at}`,
    crumb: 'Öffentliche Verwaltung',
    linkText: (at, n) => `Stellen in der öffentlichen Verwaltung ${at}: ${n}`,
    bridgeBody: (at) => `Für eine eigene Seite gibt es ${at} derzeit nicht genug Stellen in der öffentlichen Verwaltung. Alle Stellen stehen in der Jobbörse des Kantons.`,
  },
  fr: {
    titles: (at, n) => [
      `Emploi administration ${at} : ${n} postes ouverts`,
      `Emploi administration ${at} : ${n} postes`,
      `Emploi administration ${at}`,
    ],
    h1: (at, n) => `Emploi dans l’administration publique ${at} : ${n} postes ouverts`,
    lead: (at, n) => `${n} postes ouverts dans l’administration publique ${at}.`,
    among: (list) => `Employeurs : ${list}.`,
    nextDeadline: (date) => `Prochain délai de candidature : ${date}.`,
    details: 'Taux d’activité et délai lorsque l’employeur les indique.',
    lastRead: (date) => `Sources lues le ${date}.`,
    linked: 'Avec les liens vers les annonces.',
    readOn: (date, m) => `Dernière lecture des sources : ${date} · Employeurs avec des postes : ${m}`,
    deadlines: 'Prochains délais de candidature',
    openings: (n) => (n === 1 ? '1 poste' : `${n} postes`),
    employerPage: (name) => `Page employeur : ${name}`,
    officialSite: (domain) => `Site officiel : ${domain}`,
    newestOnly: (shown) => `Les ${shown} plus récents figurent ici.`,
    notCounted: 'Écoles et santé, non comptées sur cette page',
    allJobs: (at) => `Toutes les offres d’emploi ${at}`,
    home: 'Accueil',
    cantonCrumb: (at) => `Trouver un emploi ${at}`,
    crumb: 'Administration publique',
    linkText: (at, n) => `Emploi dans l’administration publique ${at} : ${n} postes`,
    bridgeBody: (at) => `Les annonces de l’administration publique ${at} ne suffisent pas pour une page à part en ce moment. Toutes les offres sont sur la page emploi du canton.`,
  },
};

export function publicAdminCantonPhrase(locale: CantonLocale, canton: string): string {
  return cantonAtPhrase(getCantonDisplayName(canton, locale), locale);
}

export function publicAdminHeadlines(locale: CantonLocale, canton: string, total: number): { title: string; h1: string } {
  const at = publicAdminCantonPhrase(locale, canton);
  const candidates = PUBLIC_ADMIN_COPY[locale].titles(at, total);
  return {
    title: candidates.find((c) => visibleLength(c) <= TITLE_MAX_CHARS) ?? candidates[candidates.length - 1],
    h1: PUBLIC_ADMIN_COPY[locale].h1(at, total),
  };
}

export function publicAdminDescription(input: {
  locale: CantonLocale;
  canton: string;
  total: number;
  /** Largest first. */
  employers: ReadonlyArray<{ name: string; count: number }>;
  /** `YYYY-MM-DD`, or `''`. */
  nextDeadline: string;
  /** `YYYY-MM-DD` of the last source reading. */
  readOn: string;
}): string {
  const { locale, canton, total, employers, nextDeadline, readOn } = input;
  const copy = PUBLIC_ADMIN_COPY[locale];
  /** `null` when that many employers do not fit. */
  const compose = (named: number): string | null => {
    let out = copy.lead(publicAdminCantonPhrase(locale, canton), total);
    const add = (sentence: string): boolean => {
      if (`${out} ${sentence}`.length > DESCRIPTION_MAX) return false;
      out = `${out} ${sentence}`;
      return true;
    };
    if (named > 0 && !add(copy.among(employers.slice(0, named).map((e) => `${e.name} (${e.count})`).join(', ')))) return null;
    if (nextDeadline) add(copy.nextDeadline(formatPostingDay(nextDeadline, locale)));
    for (const sentence of [copy.details, copy.lastRead(formatPostingDay(readOn, locale)), copy.linked]) {
      if (out.length >= DESCRIPTION_MIN) break;
      add(sentence);
    }
    return out;
  };
  // As many employers as fit. Under the floor the render layer pads with a
  // generic sentence, so a long name gives way to a fuller text.
  for (let named = Math.min(3, employers.length); named > 0; named -= 1) {
    const out = compose(named);
    if (out !== null && out.length >= DESCRIPTION_MIN) return out;
  }
  return compose(0)!;
}
