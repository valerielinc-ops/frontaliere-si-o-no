import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { newJobFirstSeenIso } from '../scripts/lib/new-jobs-sitemap.mjs';
/**
 * Recency-filtered job landing hubs.
 *
 * GSC data shows strong user intent for queries like
 *   "offerte di lavoro ticino negli ultimi 3 giorni"
 *   "lavoro ticino da ieri"
 * that are currently not served by a dedicated page and end up hitting
 * random job detail pages. This module provides the SEO model + slug
 * tables to ship dedicated hubs in all 4 locales for two variants:
 *   - "last-3-days"     → jobs posted in the last 3 days
 *   - "since-yesterday" → jobs posted in the last 1 day
 *
 * Designed to slot in next to `buildJobTodayLandingModel` without
 * changing the existing editorial landing contracts.
 */

import type { JobLandingLocale } from './jobEditorialLanding';
import { buildRecencyHubTitle } from '../services/seo/job-board-titles';
import { buildRecencyHubMeta } from '../services/seo/meta-descriptions';
import { expandCantonGroup } from '../services/cantonList';
import { buildCanonicalJobDetailPath, type CanonicalJobDetailJob } from './shared/jobDetailPath';

export type JobRecencyVariant = 'last-3-days' | 'since-yesterday';

export interface RecencyJobLink {
  alt?: RecencyCompactJobLink['alt'];
  nofollow?: boolean;
  id?: string;
  slug?: string;
  category?: string;
  title: string;
  company: string;
  location: string;
  href: string;
  datePosted?: string;
  postingDateSource?: string;
  // ── Enrichment fields used by the SPA-style job card renderer
  // (build-plugins/shared/jobCardHtml.ts). All optional to keep the
  // contract permissive for callers that only need the link shape.
  titleByLocale?: Partial<Record<JobLandingLocale, string>>;
  companyKey?: string;
  canton?: string;
  contract?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  featured?: boolean;
  logo?: string | null;
  addressLocality?: string;
  /** Pass-through for the SPA-card logo chain (resolveCompanyWebsiteHost
   * needs companyDomain/url to land on the right Google favicon — without
   * them every job falls to the deterministic initials placeholder). */
  companyDomain?: string;
  url?: string;
}

/**
 * Link-only row for the compact list that follows the rich cards: every
 * active, indexable job of the window beyond `maxJobs`, newest first. It
 * carries only what an anchor needs, so a window with thousands of postings
 * stays a few hundred KB of HTML instead of several MB of cards.
 */
export interface RecencyCompactJobLink {
  title: string;
  company: string;
  location: string;
  href: string;
  /** Allowlisted links to the same posting in other locales. */
  alt?: Array<{ locale: JobLandingLocale; href: string }>;
  /** A search-engine hint for this posting link on the current locale page. */
  nofollow?: boolean;
}

export interface JobRecencyLandingModel {
  kind: 'recency';
  variant: JobRecencyVariant;
  slug: string;
  title: string;
  heading: string;
  description: string;
  intro: string;
  updatedLabel: string;
  countsLabel: string;
  totalJobs: number;
  timeframeLabel: string;
  noResultsLabel: string;
  jobsLabel: string;
  openAllLabel: string;
  sisterLinkLabel: string;
  sisterLinkHref: string;
  jobs: RecencyJobLink[];
  /** Window jobs beyond the rich cards (see {@link RecencyCompactJobLink}). */
  moreJobs: RecencyCompactJobLink[];
  /**
   * Active indexable postings first seen by the site in the last 72 hours that
   * the lists above do NOT link (their reported date is outside the window or
   * missing). `firstSeenAt` is when OUR crawler met the posting, not when the
   * employer published it: this list is labelled "added to the site", never
   * feeds `datePosted`, `totalJobs`, the title/description counts or JSON-LD.
   */
  addedJobs: RecencyCompactJobLink[];
  /**
   * The part of the same 72-hour list whose workplace is outside `scopeCanton`.
   * Kept apart so that a reader of the Ticino page meets the Ticino rows first.
   */
  addedOtherCantonJobs: RecencyCompactJobLink[];
  /**
   * Window jobs of OTHER cantons than the one the hub is about (only when the
   * builder got `scopeCanton`). They are not part of `totalJobs`, the title,
   * the cards or the JSON-LD: the page links them from a separate section so
   * that no link disappears while the main list stays truthful.
   */
  otherCantonJobs: RecencyCompactJobLink[];
  faq: Array<{ question: string; answer: string }>;
}

/**
 * Upper bound of window jobs linked from one recency hub (cards + compact
 * list). Newest first, so what falls off the end is the oldest posting of the
 * window, which every canton hub still links from its own latest-jobs grid.
 */
export const RECENCY_HUB_MAX_LINKED_JOBS = 3000;

// ── Slug tables ──────────────────────────────────────────────────────

export const JOB_RECENCY_LANDING_SLUGS: Record<JobRecencyVariant, Record<JobLandingLocale, string>> = {
  'last-3-days': {
    it: 'ultimi-3-giorni',
    en: 'last-3-days',
    de: 'letzte-3-tage',
    fr: 'derniers-3-jours',
  },
  'since-yesterday': {
    it: 'da-ieri',
    en: 'since-yesterday',
    de: 'seit-gestern',
    fr: 'depuis-hier',
  },
};

export const JOB_RECENCY_RESERVED_SLUGS: ReadonlySet<string> = new Set<string>(
  (Object.values(JOB_RECENCY_LANDING_SLUGS) as Array<Record<JobLandingLocale, string>>).flatMap(
    (localeMap) => Object.values(localeMap),
  ),
);

/**
 * Return true when `value` matches one of the recency-landing slugs in any
 * of the 4 supported locales.
 */
export function isJobRecencyLandingSlug(value: string): boolean {
  if (!value) return false;
  return JOB_RECENCY_RESERVED_SLUGS.has(String(value).trim().toLowerCase());
}

/**
 * Reverse-lookup the variant + locale for a recency slug.
 * Returns null if the slug is not a recency-landing slug.
 */
export function resolveRecencyVariant(value: string): {
  variant: JobRecencyVariant;
  locale: JobLandingLocale;
} | null {
  const slug = String(value || '').trim().toLowerCase();
  if (!slug) return null;
  for (const variant of Object.keys(JOB_RECENCY_LANDING_SLUGS) as JobRecencyVariant[]) {
    const localeMap = JOB_RECENCY_LANDING_SLUGS[variant];
    for (const locale of Object.keys(localeMap) as JobLandingLocale[]) {
      if (localeMap[locale] === slug) return { variant, locale };
    }
  }
  return null;
}

/**
 * Map a variant to the "other" variant (for cross-linking).
 */
export function otherVariant(variant: JobRecencyVariant): JobRecencyVariant {
  return variant === 'last-3-days' ? 'since-yesterday' : 'last-3-days';
}

// ── Date helpers ─────────────────────────────────────────────────────

type JobLike = Record<string, unknown>;

function getJobFreshnessDate(job: JobLike, now: Date): Date | null {
 const reported = resolveReportedPostingDate(job, now);
 return reported ? new Date(reported) : null;
}

/**
 * True when `jobDate` is within `windowDays` calendar days of `now`.
 * Uses both a precise millisecond-based check (to avoid TZ skew inside
 * the same day) and a calendar-diff fallback for older crawls that only
 * store a date component.
 */
export function isWithinWindow(jobDate: Date | null, now: Date, windowDays: number): boolean {
  if (!jobDate) return false;
  const ms = now.getTime() - jobDate.getTime();
  if (ms >= 0 && ms <= windowDays * 24 * 60 * 60 * 1000) return true;
  const dayMs = 24 * 60 * 60 * 1000;
  const utcNow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const utcJob = Date.UTC(jobDate.getUTCFullYear(), jobDate.getUTCMonth(), jobDate.getUTCDate());
  const calendarDiff = Math.floor((utcNow - utcJob) / dayMs);
  return calendarDiff >= 0 && calendarDiff <= windowDays - 1;
}

export function windowDaysForVariant(variant: JobRecencyVariant): number {
  return variant === 'last-3-days' ? 3 : 1;
}

// ── Copy ─────────────────────────────────────────────────────────────

interface RecencyCopy {
  title: (count: number) => string;
  heading: (count: number) => string;
  description: (count: number, year: number) => string;
  intro: string;
  timeframeLabel: string;
  updatedLabel: string;
  countsLabel: string;
  noResultsLabel: string;
  jobsLabel: string;
  openAllLabel: string;
  sisterLinkLabel: string;
  faq: Array<{ question: string; answer: string }>;
}

type CopyTable = Record<JobRecencyVariant, Record<JobLandingLocale, RecencyCopy>>;

const COPY: CopyTable = {
  'last-3-days': {
    it: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Offerte di Lavoro Ticino negli Ultimi 3 Giorni — Aggiornate Oggi`,
      heading: (n) => `Offerte di lavoro in Ticino negli ultimi 3 giorni${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Scopri ${n} offerte di lavoro pubblicate in Ticino negli ultimi 3 giorni. Elenco ${year} aggiornato ogni giorno, con link diretto alla candidatura.`
          : `Offerte di lavoro in Ticino pubblicate negli ultimi 3 giorni. Elenco ${year} aggiornato ogni giorno, con link diretto alla candidatura.`,
      intro:
        'Questa pagina raccoglie tutti gli annunci di lavoro in Ticino pubblicati negli ultimi 72 ore dai nostri crawler. Pensata per chi cerca attivamente e vuole candidarsi prima che le offerte scadano.',
      timeframeLabel: 'Ultimi 3 giorni',
      updatedLabel: 'Aggiornamento',
      countsLabel: 'offerte recenti',
      noResultsLabel: 'Nessuna nuova offerta negli ultimi 3 giorni. Torna domani o consulta l\'archivio completo.',
      jobsLabel: 'Offerte degli ultimi 3 giorni',
      openAllLabel: 'Vedi tutte le offerte di lavoro in Ticino',
      sisterLinkLabel: 'Vedi solo le offerte pubblicate da ieri',
      faq: [
        {
          question: 'Quali offerte rientrano in "ultimi 3 giorni"?',
          answer: 'Tutti gli annunci con data di pubblicazione negli ultimi 72 ore, aggiornati ogni giorno dai nostri crawler ufficiali in Ticino.',
        },
        {
          question: 'Posso candidarmi direttamente da qui?',
          answer: 'Sì. Ogni annuncio porta alla pagina dettaglio con link alla candidatura ufficiale sul sito dell\'azienda o ente pubblico.',
        },
        {
          question: 'Con quale frequenza viene aggiornata la lista?',
          answer: 'La lista si aggiorna ogni giorno, dopo la raccolta degli annunci. La data di aggiornamento è visibile in alto.',
        },
      ],
    },
    en: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Ticino Jobs From The Last 3 Days — Updated Today`,
      heading: (n) => `Jobs in Ticino from the last 3 days${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Browse ${n} jobs in Ticino posted in the last 3 days. ${year} list updated every day, with direct application links.`
          : `Jobs in Ticino posted in the last 3 days. ${year} list updated every day, with direct application links.`,
      intro:
        'This page collects every job posting in Ticino published in the last 72 hours by our crawlers. Built for active job seekers who want to apply before listings expire.',
      timeframeLabel: 'Last 3 days',
      updatedLabel: 'Updated',
      countsLabel: 'recent jobs',
      noResultsLabel: 'No new jobs in the last 3 days. Come back tomorrow or browse the full archive.',
      jobsLabel: 'Jobs from the last 3 days',
      openAllLabel: 'See all jobs in Ticino',
      sisterLinkLabel: 'Show only jobs posted since yesterday',
      faq: [
        {
          question: 'Which jobs qualify as "last 3 days"?',
          answer: 'Every listing with a publication date in the last 72 hours, refreshed daily by our official Ticino crawlers.',
        },
        {
          question: 'Can I apply directly from here?',
          answer: 'Yes. Each listing leads to a detail page with a direct link to the official application on the employer or public-body website.',
        },
        {
          question: 'How often is the list updated?',
          answer: 'The list is updated every day, after the listings are collected. The update timestamp is shown at the top.',
        },
      ],
    },
    de: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Jobs im Tessin der letzten 3 Tage — Heute aktualisiert`,
      heading: (n) => `Jobs im Tessin der letzten 3 Tage${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Entdecken Sie ${n} Stellenangebote im Tessin aus den letzten 3 Tagen. Liste ${year}, täglich aktualisiert, mit direktem Bewerbungslink.`
          : `Stellenangebote im Tessin aus den letzten 3 Tagen. Liste ${year}, täglich aktualisiert, mit direktem Bewerbungslink.`,
      intro:
        'Diese Seite bündelt alle Stellen im Tessin, die in den letzten 72 Stunden von unseren Crawlern erfasst wurden — für aktive Kandidaten, die sich schnell bewerben wollen.',
      timeframeLabel: 'Letzte 3 Tage',
      updatedLabel: 'Aktualisiert',
      countsLabel: 'neue Angebote',
      noResultsLabel: 'Keine neuen Stellen in den letzten 3 Tagen. Schauen Sie morgen wieder vorbei oder im Gesamtarchiv.',
      jobsLabel: 'Stellen der letzten 3 Tage',
      openAllLabel: 'Alle Stellenangebote im Tessin ansehen',
      sisterLinkLabel: 'Nur Stellen seit gestern anzeigen',
      faq: [
        {
          question: 'Welche Stellen zählen als "letzte 3 Tage"?',
          answer: 'Alle Inserate mit Veröffentlichungsdatum in den letzten 72 Stunden — täglich durch unsere Tessiner Crawler aktualisiert.',
        },
        {
          question: 'Kann ich mich direkt von hier bewerben?',
          answer: 'Ja. Jedes Inserat führt zu einer Detailseite mit direktem Link zum offiziellen Bewerbungsformular.',
        },
        {
          question: 'Wie oft wird die Liste aktualisiert?',
          answer: 'Die Liste wird täglich aktualisiert, nachdem die Stellen erfasst wurden. Der Aktualisierungszeitstempel ist oben sichtbar.',
        },
      ],
    },
    fr: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Offres d'emploi Tessin des 3 derniers jours — Mises à jour aujourd'hui`,
      heading: (n) => `Offres d'emploi au Tessin des 3 derniers jours${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Consultez ${n} offres d'emploi au Tessin publiées ces 3 derniers jours. Liste ${year} mise à jour chaque jour, avec lien direct vers la candidature.`
          : `Offres d'emploi au Tessin publiées ces 3 derniers jours. Liste ${year} mise à jour chaque jour, avec lien direct vers la candidature.`,
      intro:
        'Cette page rassemble toutes les offres d\'emploi au Tessin publiées ces 72 dernières heures par nos crawlers. Pensée pour les candidats actifs qui veulent postuler avant expiration.',
      timeframeLabel: '3 derniers jours',
      updatedLabel: 'Mis à jour',
      countsLabel: 'offres récentes',
      noResultsLabel: 'Aucune nouvelle offre ces 3 derniers jours. Revenez demain ou consultez l\'archive complète.',
      jobsLabel: 'Offres des 3 derniers jours',
      openAllLabel: 'Voir toutes les offres d\'emploi au Tessin',
      sisterLinkLabel: 'Afficher uniquement les offres depuis hier',
      faq: [
        {
          question: 'Quelles offres entrent dans "3 derniers jours" ?',
          answer: 'Toutes les annonces avec une date de publication dans les 72 dernières heures, actualisées chaque jour par nos crawlers officiels.',
        },
        {
          question: 'Puis-je postuler directement depuis ici ?',
          answer: 'Oui. Chaque annonce renvoie à sa fiche détaillée avec lien direct vers la candidature officielle.',
        },
        {
          question: 'À quelle fréquence la liste est-elle mise à jour ?',
          answer: 'La liste est mise à jour chaque jour, après la collecte des annonces. La date de mise à jour est affichée en haut.',
        },
      ],
    },
  },
  'since-yesterday': {
    it: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Offerte di Lavoro Ticino da Ieri — Nuove Oggi`,
      heading: (n) => `Offerte di lavoro in Ticino da ieri${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Scopri ${n} offerte di lavoro pubblicate in Ticino da ieri. Elenco ${year} aggiornato ogni giorno, con link diretto alla candidatura.`
          : `Offerte di lavoro in Ticino pubblicate da ieri. Elenco ${year} aggiornato ogni giorno, con link diretto alla candidatura.`,
      intro:
        'Questa pagina mostra solo le offerte di lavoro in Ticino pubblicate nelle ultime 24 ore. Ideale per i candidati più veloci che vogliono essere tra i primi a farsi avanti.',
      timeframeLabel: 'Da ieri',
      updatedLabel: 'Aggiornamento',
      countsLabel: 'offerte da ieri',
      noResultsLabel: 'Nessuna nuova offerta da ieri. Torna domani o consulta le offerte degli ultimi 3 giorni.',
      jobsLabel: 'Offerte da ieri',
      openAllLabel: 'Vedi tutte le offerte di lavoro in Ticino',
      sisterLinkLabel: 'Vedi anche le offerte degli ultimi 3 giorni',
      faq: [
        {
          question: 'Cosa significa "da ieri"?',
          answer: 'Annunci con data di pubblicazione nelle ultime 24 ore dalla mezzanotte di ieri.',
        },
        {
          question: 'Come vengono aggiornate?',
          answer: 'I nostri crawler girano ogni giorno sui portali ufficiali e le aziende principali in Ticino.',
        },
      ],
    },
    en: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Ticino Jobs Since Yesterday — New Today`,
      heading: (n) => `Jobs in Ticino since yesterday${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Browse ${n} jobs in Ticino posted since yesterday. ${year} list updated every day, with direct application links.`
          : `Jobs in Ticino posted since yesterday. ${year} list updated every day, with direct application links.`,
      intro:
        'This page shows only the Ticino job postings from the last 24 hours. Perfect for the fastest candidates who want to apply early.',
      timeframeLabel: 'Since yesterday',
      updatedLabel: 'Updated',
      countsLabel: 'jobs since yesterday',
      noResultsLabel: 'No new jobs since yesterday. Come back tomorrow or browse the last 3 days.',
      jobsLabel: 'Jobs since yesterday',
      openAllLabel: 'See all jobs in Ticino',
      sisterLinkLabel: 'See jobs from the last 3 days',
      faq: [
        {
          question: 'What does "since yesterday" mean?',
          answer: 'Listings with a publication date within the last 24 hours from midnight yesterday.',
        },
        {
          question: 'How are they updated?',
          answer: 'Our crawlers run every day across the official Ticino portals and major employers.',
        },
      ],
    },
    de: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Jobs im Tessin seit gestern — Neu heute`,
      heading: (n) => `Jobs im Tessin seit gestern${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Entdecken Sie ${n} Stellenangebote im Tessin seit gestern. Liste ${year}, täglich aktualisiert, mit direktem Bewerbungslink.`
          : `Stellenangebote im Tessin seit gestern. Liste ${year}, täglich aktualisiert, mit direktem Bewerbungslink.`,
      intro:
        'Diese Seite zeigt nur die Tessiner Stellen, die in den letzten 24 Stunden veröffentlicht wurden — perfekt für schnelle Bewerber.',
      timeframeLabel: 'Seit gestern',
      updatedLabel: 'Aktualisiert',
      countsLabel: 'Angebote seit gestern',
      noResultsLabel: 'Keine neuen Stellen seit gestern. Schauen Sie morgen vorbei oder prüfen Sie die letzten 3 Tage.',
      jobsLabel: 'Stellen seit gestern',
      openAllLabel: 'Alle Stellenangebote im Tessin ansehen',
      sisterLinkLabel: 'Stellen der letzten 3 Tage ansehen',
      faq: [
        {
          question: 'Was bedeutet "seit gestern"?',
          answer: 'Inserate mit Veröffentlichungsdatum in den letzten 24 Stunden ab Mitternacht gestern.',
        },
        {
          question: 'Wie werden sie aktualisiert?',
          answer: 'Unsere Crawler laufen täglich auf den offiziellen Tessiner Portalen und bei großen Arbeitgebern.',
        },
      ],
    },
    fr: {
      title: (n) => `${n > 0 ? `${n} ` : ''}Offres d'emploi Tessin depuis hier — Nouveau aujourd'hui`,
      heading: (n) => `Offres d'emploi au Tessin depuis hier${n > 0 ? ` (${n})` : ''}`,
      description: (n, year) =>
        n > 0
          ? `Consultez ${n} offres d'emploi au Tessin publiées depuis hier. Liste ${year} mise à jour chaque jour, avec lien direct vers la candidature.`
          : `Offres d'emploi au Tessin publiées depuis hier. Liste ${year} mise à jour chaque jour, avec lien direct vers la candidature.`,
      intro:
        'Cette page affiche uniquement les offres d\'emploi au Tessin publiées ces 24 dernières heures — idéal pour les candidats les plus rapides.',
      timeframeLabel: 'Depuis hier',
      updatedLabel: 'Mis à jour',
      countsLabel: 'offres depuis hier',
      noResultsLabel: 'Aucune nouvelle offre depuis hier. Revenez demain ou consultez les 3 derniers jours.',
      jobsLabel: 'Offres depuis hier',
      openAllLabel: 'Voir toutes les offres d\'emploi au Tessin',
      sisterLinkLabel: 'Voir les offres des 3 derniers jours',
      faq: [
        {
          question: 'Que signifie "depuis hier" ?',
          answer: 'Annonces avec une date de publication dans les 24 dernières heures à partir de minuit hier.',
        },
        {
          question: 'À quelle fréquence sont-elles mises à jour ?',
          answer: 'Nos crawlers tournent chaque jour sur les portails officiels et les principaux employeurs du Tessin.',
        },
      ],
    },
  },
};

// ── Slug / href helpers ─────────────────────────────────────────────

function ensureTrailingSlash(value: string): string {
  return value.endsWith('/') ? value : `${value}/`;
}

function normalizeSpace(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function sortByFreshness(jobs: JobLike[], now: Date): JobLike[] {
  return [...jobs].sort((a, b) => {
    const aTime = getJobFreshnessDate(a, now)?.getTime() || 0;
    const bTime = getJobFreshnessDate(b, now)?.getTime() || 0;
    if (bTime !== aTime) return bTime - aTime;
    return normalizeSpace((a as { title?: string }).title).localeCompare(
      normalizeSpace((b as { title?: string }).title),
      'it',
      { sensitivity: 'base' },
    );
  });
}

function buildRecencyHref(
  baseUrl: string,
  localePrefix: string,
  sectionSlug: string,
  variantSlug: string,
): string {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  return ensureTrailingSlash(
    `${trimmedBase}${`${localePrefix}/${sectionSlug}/${variantSlug}`.replace(/\/+/g, '/')}`,
  );
}

export function buildJobDetailHref(
  baseUrl: string,
  locale: JobLandingLocale,
  job: JobLike,
  slug: string,
  legacySectionSlug: string,
): string {
  return `${baseUrl.replace(/\/+$/, '')}${buildCanonicalJobDetailPath(
    locale,
    job as CanonicalJobDetailJob,
    slug,
    undefined,
    legacySectionSlug,
  )}`;
}

// ── Public builder ──────────────────────────────────────────────────

/**
 * Build the recency-landing model. Pure function — callers (Vite plugin
 * at build time, router at navigation time) pass the job list and locale.
 * When called with an empty job list (slug-only mode, used by the router),
 * the slug / title shape still resolves correctly.
 */
export function buildJobRecencyLandingModel(options: {
  jobs: ReadonlyArray<JobLike>;
  locale: JobLandingLocale;
  variant: JobRecencyVariant;
  now?: string | Date;
  localizedSlug: (job: JobLike, locale: JobLandingLocale) => string;
  baseUrl: string;
  sectionSlug: string;
  localePrefix: string;
  year?: number;
  /** Rich cards rendered first (default 50). */
  maxJobs?: number;
  /**
   * Total jobs linked from the hub, cards included. Defaults to `maxJobs`,
   * i.e. no compact list. The build passes {@link RECENCY_HUB_MAX_LINKED_JOBS}.
   */
  maxLinkedJobs?: number;
  /**
   * Admission gate applied BEFORE counting and slicing: a hub may only link
   * canonical, indexable job pages. Receives the absolute detail href the
   * model would emit. Omitted = every window job is admitted (router/tests).
   */
  isLinkable?: (job: Record<string, unknown>, href: string) => boolean;
  /** Canonical, allowlisted sibling-locale detail URLs for a compact row. */
  altHrefsFor?: (job: JobLike) => Array<{ locale: JobLandingLocale; href: string }>;
  /** Whether the current locale's detail link should carry `rel="nofollow"`. */
  isNofollow?: (job: JobLike) => boolean;
  /**
   * Cap of the separate "recently added to the site" list (`firstSeenAt` in
   * the last 72 hours, not already linked above). Default 0 = no such list.
   * Requires `isLinkable`: without the gate the list is empty (fail closed).
   */
  maxAddedJobs?: number;
  /**
   * Canton code the hub is about (e.g. `TI`). When set, the main list, the
   * count and everything derived from it contain only jobs of that canton
   * (group membership as in `expandCantonGroup`); the window jobs of other
   * cantons go to `otherCantonJobs`, capped by `maxOtherCantonJobs`.
   * Omitted = no scoping (router/tests keep the old behaviour).
   */
  scopeCanton?: string;
  /** Cap of `otherCantonJobs`. Default 0 = none. */
  maxOtherCantonJobs?: number;
  /** Budget consumed by the original compact rows in their rendered section order. */
  maxLanguageLinks?: number;
  isStaffingAgency?: (company: string) => boolean;
}): JobRecencyLandingModel {
  const { locale, variant } = options;
  const copy = COPY[variant][locale];
  const now = options.now instanceof Date
    ? options.now
    : new Date(options.now || new Date().toISOString());
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const slug = JOB_RECENCY_LANDING_SLUGS[variant][locale];
  const windowDays = windowDaysForVariant(variant);
  const year = options.year ?? now.getUTCFullYear();
  const maxJobs = options.maxJobs ?? 50;
  const maxLinkedJobs = Math.max(maxJobs, options.maxLinkedJobs ?? maxJobs);

  // Resolve the href once per job: the admission gate, the cards and the
  // compact list must all see the same URL.
  const hrefByJob = new Map<JobLike, string>();
  const hrefFor = (job: JobLike): string => {
    let href = hrefByJob.get(job);
    if (href === undefined) {
      href = buildJobDetailHref(baseUrl, locale, job, options.localizedSlug(job, locale), options.sectionSlug);
      hrefByJob.set(job, href);
    }
    return href;
  };
  const compactLinkFor = (job: JobLike, includeLinkAttributes = true): RecencyCompactJobLink => {
    const j = job as Record<string, unknown>;
    const titleByLocale = (j.titleByLocale as Record<string, unknown> | undefined) || {};
    const alt = includeLinkAttributes ? options.altHrefsFor?.(job) : undefined;
    const nofollow = includeLinkAttributes && options.isNofollow?.(job);
    return {
      title: normalizeSpace(String(titleByLocale[locale] || j.title || 'Offerta lavoro')),
      company: normalizeSpace(j.company),
      location: normalizeSpace(j.location),
      href: hrefFor(job),
      ...(alt?.length ? { alt } : {}),
      ...(nofollow ? { nofollow: true } : {}),
    };
  };
  const scopeMembers = options.scopeCanton ? new Set(expandCantonGroup(options.scopeCanton)) : null;
  const inScope = (job: JobLike): boolean => (
    !scopeMembers || scopeMembers.has(String((job as { canton?: unknown }).canton || ''))
  );
  const windowAdmitted = options.jobs.filter((job) => (
    isWithinWindow(getJobFreshnessDate(job as JobLike, now), now, windowDays)
    && (!options.isLinkable || options.isLinkable(job as JobLike, hrefFor(job as JobLike)))
  ));
  const matching = windowAdmitted.filter((job) => inScope(job as JobLike));
  // Two postings can share one canonical URL (the active emitter keeps the
  // first); link each URL once, keeping the freshest posting.
  const seenHrefs = new Set<string>();
  const sortedAll = sortByFreshness(matching as JobLike[], now).filter((job) => {
    const href = hrefFor(job);
    if (seenHrefs.has(href)) return false;
    seenHrefs.add(href);
    return true;
  });
  const visibleJobs = sortedAll.slice(0, maxLinkedJobs);
  const count = sortedAll.length;

  // Assign the experiment's link attributes in the original presentation
  // order, before a posting can move between cards and compact rows.
  let remainingLanguageLinks = options.maxLanguageLinks ?? Infinity;
  const budgetRow = (row: RecencyCompactJobLink): RecencyCompactJobLink => {
    if (!row.alt?.length) return row;
    const alt = row.alt.slice(0, remainingLanguageLinks);
    remainingLanguageLinks -= alt.length;
    if (alt.length === row.alt.length) return row;
    const capped = { ...row };
    if (alt.length) capped.alt = alt;
    else delete capped.alt;
    return capped;
  };
  const originalCompactRows = new Map(visibleJobs.slice(maxJobs).map((job) => {
    const row = budgetRow(compactLinkFor(job));
    return [row.href, row] as const;
  }));
  const linkAttributes = (href: string) => {
    const row = originalCompactRows.get(href);
    return {
      ...(row?.alt ? { alt: row.alt } : {}),
      ...(row?.nofollow ? { nofollow: true } : {}),
    };
  };

  // "Recently added to the site": decided on `firstSeenAt` ALONE, after (and
  // disjoint from) the freshness-by-reported-date lists. Admission gate and
  // URL dedupe are the same as above, so it only links canonical, indexable
  // pages and never repeats a URL the hub already shows.
  const maxAddedJobs = Math.max(0, options.maxAddedJobs ?? 0);
  const addedJobs: RecencyCompactJobLink[] = [];
  const addedOtherCantonJobs: RecencyCompactJobLink[] = [];
  // Fail closed: without an admission gate nothing proves a candidate is a
  // canonical, indexable page, so the section stays empty.
  if (maxAddedJobs > 0 && options.isLinkable) {
    const nowMs = now.getTime();
    const linkedHrefs = new Set<string>(visibleJobs.map((job) => hrefFor(job)));
    const candidates: Array<{ job: JobLike; ms: number; href: string }> = [];
    for (const job of options.jobs as ReadonlyArray<JobLike>) {
      const iso = newJobFirstSeenIso(job, nowMs);
      if (!iso) continue;
      const href = hrefFor(job);
      if (linkedHrefs.has(href)) continue;
      if (!options.isLinkable(job as Record<string, unknown>, href)) continue;
      candidates.push({ job, ms: Date.parse(iso), href });
    }
    // Newest first; equal moments fall back to the canonical URL so the page
    // is deterministic whatever the dataset order.
    candidates.sort((a, b) => b.ms - a.ms || a.href.localeCompare(b.href));
    for (const { job, href } of candidates) {
      if (addedJobs.length + addedOtherCantonJobs.length >= maxAddedJobs) break;
      if (linkedHrefs.has(href)) continue;
      linkedHrefs.add(href);
      // One newest-first pass over both lists: cap and language links stay as they were.
      (inScope(job) ? addedJobs : addedOtherCantonJobs).push(budgetRow(compactLinkFor(job)));
    }
  }

  // Other cantons of the same window: separate link-only list, after the
  // scoped lists and disjoint from them (same admission gate, one link per URL).
  const maxOtherCantonJobs = scopeMembers ? Math.max(0, options.maxOtherCantonJobs ?? 0) : 0;
  const otherCantonJobs: RecencyCompactJobLink[] = [];
  if (maxOtherCantonJobs > 0) {
    const others = sortByFreshness(
      windowAdmitted.filter((job) => !inScope(job as JobLike)) as JobLike[],
      now,
    );
    for (const job of others) {
      if (otherCantonJobs.length >= maxOtherCantonJobs) break;
      const href = hrefFor(job);
      if (seenHrefs.has(href)) continue;
      seenHrefs.add(href);
      otherCantonJobs.push(budgetRow(compactLinkFor(job)));
    }
  }

  const isStaffingAgency = options.isStaffingAgency;
  if (variant === 'last-3-days' && isStaffingAgency) {
    const ranked = visibleJobs.map((job) => ({
      job,
      day: Math.floor((getJobFreshnessDate(job, now)?.getTime() ?? 0) / 86_400_000),
      agency: Number(isStaffingAgency(normalizeSpace(job.company))),
    }));
    ranked.sort((a, b) => b.day - a.day || a.agency - b.agency);
    visibleJobs.splice(0, visibleJobs.length, ...ranked.map(({ job }) => job));
  }

  const jobs: RecencyJobLink[] = visibleJobs.slice(0, maxJobs).map((job) => {
    const j = job as Record<string, unknown>;
    const titleByLocale = (j.titleByLocale as Record<string, unknown> | undefined) || {};
    const localized = String(titleByLocale[locale] || j.title || 'Offerta lavoro');
    const href = hrefFor(job);
    const posted = getJobFreshnessDate(job as JobLike, now);
    const titleByLocaleTyped = Object.fromEntries(
      Object.entries(titleByLocale).filter(([, v]) => typeof v === 'string'),
    ) as Partial<Record<JobLandingLocale, string>>;
    return {
      title: normalizeSpace(localized),
      company: normalizeSpace(j.company),
      location: normalizeSpace(j.location),
      href,
      ...linkAttributes(href),
      datePosted: posted ? posted.toISOString() : undefined,
      postingDateSource: typeof job.postingDateSource === 'string' ? job.postingDateSource : undefined,
      titleByLocale: titleByLocaleTyped,
      companyKey: typeof j.companyKey === 'string' ? j.companyKey : undefined,
      canton: typeof j.canton === 'string' ? j.canton : undefined,
      contract: typeof j.contract === 'string' ? j.contract : undefined,
      salaryMin: typeof j.salaryMin === 'number' ? j.salaryMin : undefined,
      salaryMax: typeof j.salaryMax === 'number' ? j.salaryMax : undefined,
      featured: j.featured === true,
      logo: typeof j.logo === 'string' ? j.logo : undefined,
      addressLocality:
        typeof j.addressLocality === 'string' ? j.addressLocality : undefined,
      companyDomain: typeof j.companyDomain === 'string' ? j.companyDomain : undefined,
      url: typeof j.url === 'string' ? j.url : undefined,
      id: typeof j.id === 'string' ? j.id : undefined,
      slug: typeof j.slug === 'string' ? j.slug : undefined,
      category: typeof j.category === 'string' ? j.category : undefined,
    };
  });

  const moreJobs = visibleJobs.slice(maxJobs).map((job) =>
    originalCompactRows.get(hrefFor(job)) ?? compactLinkFor(job, false),
  );

  const sisterSlug = JOB_RECENCY_LANDING_SLUGS[otherVariant(variant)][locale];
  const sisterLinkHref = buildRecencyHref(baseUrl, options.localePrefix, options.sectionSlug, sisterSlug);

  // Build the count-prefixed title/heading deterministically.
  // F3a (2026-04-20): short <title> comes from services/seo/job-board-titles.ts
  // and meta description from services/seo/meta-descriptions.ts so all listing
  // page types share the same 50-60 / 140-150 char CTR-optimized pattern.
  const title = buildRecencyTitle(variant, locale, count, year);
  const heading = copy.heading(count);
  const description = buildRecencyHubMeta({
    locale,
    days: windowDays,
    count,
    year,
  });

  return {
    kind: 'recency',
    variant,
    slug,
    title,
    heading,
    description,
    intro: copy.intro,
    updatedLabel: copy.updatedLabel,
    countsLabel: copy.countsLabel,
    totalJobs: count,
    timeframeLabel: copy.timeframeLabel,
    noResultsLabel: copy.noResultsLabel,
    jobsLabel: copy.jobsLabel,
    openAllLabel: copy.openAllLabel,
    sisterLinkLabel: copy.sisterLinkLabel,
    sisterLinkHref,
    jobs,
    moreJobs,
    addedJobs,
    addedOtherCantonJobs,
    otherCantonJobs,
    faq: copy.faq,
  };
}

/**
 * Build the `<title>` string for a recency landing with a live count.
 * Exposed as a standalone helper so it is trivially unit-testable.
 *
 * F3a (2026-04-20): delegates to the shared CTR-optimized 50-60 char
 * template in `services/seo/job-board-titles.ts`.
 */
export function buildRecencyTitle(
  variant: JobRecencyVariant,
  locale: JobLandingLocale,
  count: number,
  year?: number,
): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const days = windowDaysForVariant(variant);
  const y = year ?? new Date().getUTCFullYear();
  return buildRecencyHubTitle({ locale, days, count: safe, year: y });
}

// Re-export for tests / consumers that want to iterate slugs directly
export function listRecencyLandingPaths(
  sectionByLocale: Record<JobLandingLocale, string>,
  localePrefix: Record<JobLandingLocale, string>,
): Array<{ locale: JobLandingLocale; variant: JobRecencyVariant; path: string }> {
  const out: Array<{ locale: JobLandingLocale; variant: JobRecencyVariant; path: string }> = [];
  for (const variant of Object.keys(JOB_RECENCY_LANDING_SLUGS) as JobRecencyVariant[]) {
    for (const locale of Object.keys(JOB_RECENCY_LANDING_SLUGS[variant]) as JobLandingLocale[]) {
      const slug = JOB_RECENCY_LANDING_SLUGS[variant][locale];
      const path = `${localePrefix[locale]}/${sectionByLocale[locale]}/${slug}/`.replace(/\/+/g, '/');
      out.push({ locale, variant, path });
    }
  }
  return out;
}
