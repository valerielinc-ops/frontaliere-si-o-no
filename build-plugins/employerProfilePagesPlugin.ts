/**
 * employerProfilePagesPlugin — evergreen employer-profile page per company at
 * `/aziende/<slug>/` (+ `/en|/de|/fr` locale variants). Epic #4462 / sub #4464.
 *
 * WHY: navigational + transactional brand intent ("<azienda> offerte di lavoro",
 * "<azienda> lavora con noi", "<azienda> jobs", "<azienda> emploi" — the four
 * shapes Search Console actually records; see the title block comment below,
 * the "lavorare in <azienda>" phrasing this page was originally named for has
 * zero brand-attached demand) has no evergreen landing surface today —
 * weeklyEmployers pages are weekly/volatile. These pages are the evergreen home
 * for a company's active jobs, salary median, work locations and hiring trend,
 * and the natural surface for the publisher-acquisition CTA (epic #4445).
 *
 * Source of truth: data/employer-profiles.json (scripts/build-employer-profiles.mjs)
 * — corpus-derived FACTS only, no editorial judgement, no PII (brand-safety).
 * The live active-job listings + ItemList structured data come from the
 * assembled corpus data/jobs.json (via loadJobsJson), grouped by the SAME
 * canonicalCompanyProfileSlug the dataset uses (build-plugins/shared/
 * companyProfileSlug.mjs — one definition, no slug drift).
 *
 * Contract (repo SSG rules): apply:'build', enforce:'post', emit in
 * closeBundle(), pass distDir. Every page via buildSeoPageHtml (SPA shell +
 * lite-shell hydration). JSON-LD links via the shared buildJobListEntry
 * (guarantees AGENTS #3 mandatory fields). Sitemap written as
 * dist/sitemap-employer-profiles.xml (sitemapAliasPlugin auto-discovers it).
 *
 * Floor: companies with >= MIN_ACTIVE_JOBS active postings get a full,
 * indexable page. Companies in the bridge band get a noindex,follow bridge at
 * the SAME URL (emitEmployerBelowFloorBridge) instead of a silent 404 — and
 * build-plugins/searchConsoleCompat.ts self-maps every emitted slug (both
 * bands) so a stale GSC 404 for a live /aziende/ URL stops being dropped.
 *
 * The floor is also DEMAND-AWARE, in one direction only: an employer with
 * proven company-keyed search demand keeps an existing profile page indexable
 * while its live count sits in the bridge band, instead of being demoted for
 * being between hiring rounds. See build-plugins/shared/employerDemandSignal.mjs
 * for the signal and for why every one of its failure modes collapses to this
 * gate's pre-demand behaviour rather than to a demotion.
 *
 * Namespace: distinct from publisherAdPagesPlugin (`/lavoro/<slug>/`) — no
 * collision. Gate: SKIP_EMPLOYER_PROFILE_PAGES=1 fast-exits local builds.
 */
import { cantonPlacePhrase, capitalizeFirst, frenchTheCanton } from '../services/cantonList';
import { reportedSalarySummary, isReportedAnnualChfSalary } from './shared/realSalaryMedian';
import { reportedSalaryNote } from './shared/reportedSalaryNote';
import { SALARY_ESTIMATE_SUFFIX } from './shared/salaryEstimateSuffix';
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { EMPLOYER_PROFILE_NOINDEX_MARKER } from './shared/employerProfileNoindexMarker.mjs';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { adSlotHtml, endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { renderJobCardListHtml, localizedContract, type JobCardJob } from './shared/jobCardHtml';
import { buildJobListEntry } from './shared/jobListEntry';
import { renderEmployerCtaBlock } from './shared/employerCtaBlock';
import { companyFollowMountPlaceholder } from './shared/companyFollowMountPlaceholder';
import { LOGO_IMG_ONERROR, resolveJobLogoSrc } from './shared/companyLogoResolver';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { escHtml as esc } from './shared/htmlEscape';
import { WriteCollector } from './batchWrite';
import { loadJobsJson, releaseJobsJson } from './shared/loadJobsJson';
import { logBuildMem } from './shared/buildMemLog';
import { resolveCantonSection, resolveJobCanton, legacyTiSectionRoot } from './shared/cantonSection';
import { cantonLocative } from './shared/cantonLocative';
import { resolveJobLinkCanton } from './shared/jobLinkCanton';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { localizedActiveJobSlug } from './shared/activeJobPageSelection';
import { buildCurrentWeekPath } from './weeklyEmployersData';
import { buildCantonSectorHubPath, SECTOR_HUB_KEYS, type SectorHubKey } from './jobSectorLanding';
import { isBrandAlias } from './shared/brandCanonicalMap';
import { buildEmployerProfilePath, canonicalCompanyProfileSlug } from './shared/companyProfileSlug.mjs';
import {
  isEmployerProfileLocaleRouteOwner,
  selectEmployerProfileInventoryWithRouteOwners,
} from './shared/activeJobDetailInventory.mjs';
import {
  isActiveJobLocaleAdmitted,
  loadActiveJobCanonicalOverrides,
} from './shared/activeJobLocaleIndexabilityEvidence';
import { BRIDGE_FLOOR, MAX_PROFILES, MIN_ACTIVE_JOBS } from './shared/employerProfileConfig.mjs';
import {
  buildEmployerProfileRecord,
  compareEmployerRecords,
  deriveEmployerProfileFacts,
  groupJobsByEmployerSlug,
  MULTI_EMPLOYER_SOURCE_KEYS,
} from './shared/employerProfileRecords.mjs';
import { loadEmployerDemandSlugs } from './shared/employerDemandSignal.mjs';
import { buildCompanyOrganization } from './shared/jobPostingSchema';
import { isAllowlistedJobHref } from './shared/employerProfileJobLinks';
import {
  getJobSitemapAllowlist,
  registerEmployerProfilesProducer,
  resolveEmployerProfilesFlushed,
  type EmittedEmployerProfile,
} from './shared/buildSignals';
import { composePlaceTitle, normalizeShellTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import { JOBLIST_AD_EVERY_N, JOBLIST_AD_MAX_PER_LIST } from '../services/adsenseSlots';
import {
  EMPLOYER_PROFILE_MID_AD_EOC_VARIANT,
  EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID,
  EMPLOYER_PROFILE_MID_AD_TARGET_SLUG,
  EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY,
  resolveEmployerProfileMidAdVariant,
  type EmployerProfileMidAdVariant,
} from '../services/employerProfileAdExperiment';

export const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];

const OG_LOCALE: Record<Locale, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };

/** IT is unprefixed (site convention); a single literal `/aziende/` segment for
 * every locale (same approach as publisher's `/lavoro/`) keeps the router match,
 * the hreflang set and the compat self-map trivial. */
const localePrefix = (locale: Locale): string => (locale === 'it' ? '' : `/${locale}`);
const profilePath = (locale: Locale, slug: string): string => buildEmployerProfilePath(locale, slug);

/**
 * Max active jobs rendered as cards and ItemList entries per profile page.
 * Keep the preview bounded at the shared job-list payload limit. Employer
 * profiles deliberately opt out of the shared in-feed cadence below: their
 * page-level multiplex is the only manual unit, so every emitted static slot
 * remains covered by the shared content/slot-ratio gate.
 */
export const MAX_JOBS_LISTED = JOBLIST_AD_EVERY_N * JOBLIST_AD_MAX_PER_LIST + 1;

export interface EmployerProfile {
  slug: string;
  name: string;
  companyKey?: string | null;
  sector?: string | null;
  activeJobs: number;
  cantons: Array<{ name: string; count: number }>;
  cities: Array<{ name: string; count: number }>;
  salaryMedianChf?: number | null;
  salarySamples?: number;
  trend?: { added: number; removed: number; net: number; windowDays: number } | null;
}

interface BelowFloorRecord {
  slug: string;
  name: string;
  activeJobs: number;
  sector?: string | null;
  canton?: string | null;
}

interface EmployerDataset {
  profiles?: EmployerProfile[];
  belowFloor?: BelowFloorRecord[];
}

// ── Localized copy (factual; no per-company editorial judgement) ────────────

const HOME_LABEL: Record<Locale, string> = { it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil' };
const HUB_LABEL: Record<Locale, string> = { it: 'Aziende', en: 'Companies', de: 'Unternehmen', fr: 'Entreprises' };

// Visible methodology copy for indexable profiles. It explains the boundary
// of the corpus-derived facts without competing with the active-job list.
const PROFILE_METHOD_NOTE: Record<Locale, string> = {
  it: 'I conteggi riflettono gli annunci attivi al momento della compilazione; verifica sede, salario e contratto nell’annuncio originale.',
  en: 'Counts reflect active postings at build time; verify location, salary and contract details in the original listing.',
  de: 'Die Zählungen zeigen aktive Stellen zum Zeitpunkt des Aufbaus; prüfen Sie Standort, Gehalt und Vertrag in der Originalanzeige.',
  fr: 'Les totaux reflètent les annonces actives lors de la génération; vérifiez lieu, salaire et contrat dans l’annonce originale.',
};

// ── <title> / <h1>: aligned to the phrase people actually type ─────────────
//
// Until 2026-08-07 this page shipped «Lavorare in Coop: posizioni aperte e
// stipendi» over an <h1> of «Lavorare in Coop». Every token there was chosen
// editorially, and Search Console says all three lose to the phrase the
// searcher uses. Measured on data/evidence-index.json (`gsc.queries`, 23 111
// queries, 90-day window, built 2026-08-03):
//
//   it  "offerte di lavoro"  46 341 impr /  7 227 click   ← the phrase
//       "lavora con noi"     11 731      /    724         (brand-navigational)
//       "stipendi"              994      /     15
//       "posizioni aperte"      838      /     67
//       "lavorare in …"           0 brand-attached: all 41 matching queries are
//                                 geographic ("lavorare in svizzera" 241,
//                                 "lavorare in ticino" 145), never a company
//   en  "jobs"              104 254      /  3 631
//       "careers"               773      /      7
//       "working at"              0 queries. Zero, not "few".
//   de  "stellen"            12 786      /    335  ("offene stellen" 5 195/182)
//       "arbeiten bei"          182      /      0 click
//   fr  "emploi"             61 255      /  2 962, and the brand-attached shape
//                                 is confirmed: "groupe mutuel emploi" 985,
//                                 "hopital du valais emploi" 785, "hfr emploi" 461
//       "travailler chez"        28      /      0 click (one conversational query)
//
// So the four H1 prefixes we were shipping were, in impressions, the weakest
// candidate available in their own locale — two of them with literally zero
// clicks in 90 days.
//
// BRAND-FIRST IN <title>, PHRASE-FIRST IN <h1>, and the asymmetry is
// load-bearing. Queries open with the company ("eoc offerte di lavoro", "coop
// offerte di lavoro"), Google bolds the matched brand, and a SERP line is
// scanned left-to-right — so <title> leads with the name. <h1> leads with the
// phrase instead, which is what keeps <title> != <h1> BY CONSTRUCTION: a
// collision would need `${HEADLINE} ${name}` to equal `${name}: ${phrase}…`,
// i.e. a company whose legal name both starts with the localized headline and
// ends with the localized phrase. That replaces the old TITLE_SUFFIX_SHORT
// trick, which existed for the same reason (audit:h1-title-duplicates, 157
// offenders on validate-dist run 29794187475, when composePlaceTitle's last
// candidate fell back to a string byte-identical to the <h1>). Pinned by
// tests/employer-profile-pages.test.ts.
//
// WHY "e stipendi" SURVIVED A REWRITE THAT DELETED EVERY OTHER WEAK TOKEN.
// It is the only thing separating this page from its sibling
// /cerca-lavoro-<canton>/azienda-<slug>/ (jobsSeoPagesPlugin, «Offerte di
// lavoro presso {name} in {canton}») — and that sibling is the page currently
// HOLDING the brand demand: "eoc offerte di lavoro" is 3 550 impr / 228 click
// at pos 4.78 with topLandingPage
// /cerca-lavoro-ticino/azienda-eoc-ente-ospedaliero-cantonale/. Moving
// /aziende/ onto the bare phrase with no differentiator would aim two of our
// own pages at one query. "stipendi" is a real if small brand-attached family
// ("clinica moncucco stipendi" 234, "medacta stipendi" 172). Include it only
// when the page presents a reported range or median. The canton
// token stays OUT for the mirror-image reason: the sibling owns the
// canton-qualified variant, this page is the Switzerland-wide evergreen answer.
//
// WHAT THE SWAP RISKS. Almost nothing. The whole /aziende/ surface owns 12
// queries / 363 impr / 6 click in that same 90-day window, and every one of
// them is brand + jobs/careers/gehalt ("kulm hotel st moritz jobs" 111 impr @
// pos 8.05, "… careers" 91 @ 6.64, "coop gehalt" 8) — queries the NEW titles
// contain verbatim and the old ones did not. Nothing that ranks today is
// phrased with "lavorare in" / "working at" / "arbeiten bei" / "travailler chez".
//
// NO A/B HERE, DELIBERATELY. The repo's SERP title experiment
// (services/seoService.ts `applySerpTitleDescriptionVariant`, driven by
// scripts/seo-serp-autopilot.mjs + Remote Config) is runtime-only and
// section-gated, its intent vocabulary is calculator-shaped ("oltre 20km",
// "cambio CHF EUR", "pensione frontalieri", "simulazione") with no company
// variant, and `grep -rn "serpExperiment\|SERP_EXPERIMENT" build-plugins/`
// returns nothing — no SSG title ever passes through it. These pages are
// staticOverlay besides, so the SPA never owns their meta. Job-detail titles
// are excluded from that experiment for exactly this reason ("these have their
// own structured title pattern"); the employer profile is the same case.
// Keeping the phrase in ONE map per role below is what would make a future
// variant a one-constant swap rather than a rewrite.

/** The searched head phrase, per locale. ONE definition, used by both the
 * <title> candidates and the <h1> builder — they must never drift apart. */
const INTENT_PHRASE: Record<Locale, string> = {
  it: 'offerte di lavoro', en: 'jobs', de: 'offene Stellen', fr: 'offres d’emploi',
};
/** Sentence-initial form of {@link INTENT_PHRASE} for the <h1>. Separate map
 * rather than a capitalize() call: German capitalizes the noun mid-phrase
 * ("offene Stellen" → "Offene Stellen"), so a naive first-letter uppercase
 * would be wrong in one of the four locales and right by accident in three. */
const H1_HEADLINE: Record<Locale, string> = {
  it: 'Offerte di lavoro', en: 'Jobs', de: 'Offene Stellen', fr: 'Offres d’emploi',
};
/** Preposition between the <h1> headline and the company name. IT takes none —
 * "Offerte di lavoro Coop" is the shape jobsSeoPagesPlugin already uses for
 * its own company surfaces ("Offerte di lavoro {name} in Svizzera"). */
const H1_CONNECTOR: Record<Locale, string> = { it: '', en: 'at', de: 'bei', fr: 'chez' };
/** The differentiator vs. the canton company hub — see the block comment. */
const PAY_PHRASE: Record<Locale, string> = {
  it: 'stipendi', en: 'salaries', de: 'Gehalt', fr: 'salaires',
};
const AND_WORD: Record<Locale, string> = { it: 'e', en: 'and', de: 'und', fr: 'et' };

/** Visible <h1>, and the same string for the BreadcrumbList leaf + ItemList
 * name so the structured data never claims a heading the page doesn't show. */
function employerHeadline(locale: Locale, name: string): string {
  const connector = H1_CONNECTOR[locale];
  return connector
    ? `${H1_HEADLINE[locale]} ${connector} ${name}`
    : `${H1_HEADLINE[locale]} ${name}`;
}

/** <title> candidates, longest first, for composePlaceTitle's budget cascade.
 * The company name is never truncated (composePlaceTitle policy) — the
 * boilerplate shrinks around it, same rule as job titles (composeSerpJobTitle)
 * and comune titles. Introduced by the audit:title-length regression #4593
 * (393 offenders: a fixed single template had no fallback and any long legal
 * name overflowed TITLE_MAX_CHARS = 66 with no recovery). buildSeoPageHtml
 * appends " | Frontaliere Ticino" afterwards only when it still fits, so the
 * short candidate is also what buys the brand suffix back on long names.
 *
 * The chosen title is also emitted in the build signal for links to this page. */
export function employerTitleCandidates(locale: Locale, name: string, hasReportedPay = false): string[] {
  const jobsTitle = `${name}: ${INTENT_PHRASE[locale]}`;
  return hasReportedPay
    ? [`${jobsTitle} ${AND_WORD[locale]} ${PAY_PHRASE[locale]}`, jobsTitle]
    : [jobsTitle];
}

export const EOC_COMPANY_KEY = 'eoc-ente-ospedaliero-cantonale';

function isEocDomain(domain: string | undefined): boolean {
  const host = domain?.trim().toLowerCase();
  return host === 'eoc.ch' || host === 'www.eoc.ch';
}

type EocJobIdentity = Pick<CorpusJob, 'companyKey' | 'companyDomain'>;

export function isAttestedEocJob(job: EocJobIdentity): boolean {
  return job.companyKey === EOC_COMPANY_KEY && isEocDomain(job.companyDomain);
}

export function hasConflictingEocJobIdentity(job: EocJobIdentity): boolean {
  const key = job.companyKey?.trim();
  const domain = job.companyDomain?.trim();
  // A board key says where the ad was read, not who is hiring.
  const otherEmployer = key && key !== EOC_COMPANY_KEY && !MULTI_EMPLOYER_SOURCE_KEYS.has(key);
  return Boolean(otherEmployer || (domain && !isEocDomain(domain)));
}
const EOC_NETWORK_URL = 'https://www.eoc.ch/ospedali-e-istituti.html';
const EOC_CAREERS_URL = 'https://www.eoc.ch/lavorare-in-eoc/offerte-lavoro.html';

const EOC_PROFILE_COPY = {
  it: {
    title: "Lavorare all'EOC: offerte di lavoro e stipendi stimati",
    titleWithoutPay: "Lavorare all'EOC: offerte di lavoro negli ospedali",
    titleWithoutJobs: 'Ente Ospedaliero Cantonale (EOC): rete e carriere',
    heading: 'EOC – Ente Ospedaliero Cantonale',
    lede: 'L’EOC riunisce gli ospedali pubblici del Ticino in una rete con più sedi.',
    description: 'Consulta le offerte di lavoro aperte dell’Ente Ospedaliero Cantonale (EOC), con stipendi stimati e sedi di lavoro.',
    descriptionWithoutPay: 'Consulta le offerte di lavoro aperte dell’Ente Ospedaliero Cantonale (EOC), con le sedi e come candidarti.',
    descriptionWithoutJobs: 'Scopri l’Ente Ospedaliero Cantonale (EOC), la rete ospedaliera pubblica del Ticino, le sue sedi e il percorso per candidarti.',
    network: 'La rete comprende gli ospedali regionali di Bellinzona, Locarno, Lugano e Mendrisio.',
    sitesWithJobs: 'Sedi con annunci',
    networkLink: 'Ospedali e istituti EOC',
    careersLink: 'Portale ufficiale per le candidature EOC',
  },
  en: {
    title: 'Jobs at EOC: openings and estimated salaries',
    titleWithoutPay: 'Jobs at EOC: openings in Ticino’s hospitals',
    titleWithoutJobs: 'Ente Ospedaliero Cantonale (EOC): network and careers',
    heading: 'EOC – Ticino’s public hospital network',
    lede: 'The Ente Ospedaliero Cantonale brings together Ticino’s public hospitals across multiple sites.',
    description: 'Browse open jobs at Ente Ospedaliero Cantonale (EOC), with estimated salaries and work locations.',
    descriptionWithoutPay: 'Browse open jobs at Ente Ospedaliero Cantonale (EOC), with work locations and how to apply.',
    descriptionWithoutJobs: 'Explore the Ente Ospedaliero Cantonale (EOC), Ticino’s public hospital network, its sites and how to apply.',
    network: 'The network includes the regional hospitals of Bellinzona, Locarno, Lugano and Mendrisio.',
    sitesWithJobs: 'Sites with active listings',
    networkLink: 'EOC hospitals and institutes',
    careersLink: 'Official EOC careers portal',
  },
  de: {
    title: 'EOC: offene Stellen und geschätzte Löhne',
    titleWithoutPay: 'EOC: offene Stellen in den Tessiner Spitälern',
    titleWithoutJobs: 'Ente Ospedaliero Cantonale (EOC): Spitäler und Karriere',
    heading: 'EOC – Öffentliches Spitalnetz im Tessin',
    lede: 'Das Ente Ospedaliero Cantonale verbindet die öffentlichen Spitäler des Tessins an mehreren Standorten.',
    description: 'Hier finden Sie offene Stellen beim Ente Ospedaliero Cantonale (EOC) mit geschätzten Löhnen und Arbeitsorten.',
    descriptionWithoutPay: 'Hier finden Sie offene Stellen beim Ente Ospedaliero Cantonale (EOC) mit Arbeitsorten und Bewerbungsweg.',
    descriptionWithoutJobs: 'Lernen Sie das öffentliche Spitalnetz des Tessins kennen: Standorte und Bewerbung beim Ente Ospedaliero Cantonale (EOC).',
    network: 'Zum Netz gehören die Regionalspitäler in Bellinzona, Locarno, Lugano und Mendrisio.',
    sitesWithJobs: 'Standorte mit offenen Stellen',
    networkLink: 'Spitäler und Institute des EOC',
    careersLink: 'Offizielles Bewerbungsportal des EOC',
  },
  fr: {
    title: "EOC : offres d'emploi et salaires estimés",
    titleWithoutPay: "EOC : offres d'emploi dans les hôpitaux du Tessin",
    titleWithoutJobs: 'Ente Ospedaliero Cantonale (EOC) : réseau et carrières',
    heading: 'EOC – Réseau hospitalier public du Tessin',
    lede: 'L’Ente Ospedaliero Cantonale réunit les hôpitaux publics du Tessin sur plusieurs sites.',
    description: 'Consultez les offres d’emploi de l’Ente Ospedaliero Cantonale (EOC), avec les salaires estimés et les lieux de travail.',
    descriptionWithoutPay: 'Consultez les offres d’emploi de l’Ente Ospedaliero Cantonale (EOC), avec les lieux de travail et comment postuler.',
    descriptionWithoutJobs: 'Découvrez le réseau hospitalier public du Tessin, ses établissements et les démarches pour postuler à l’Ente Ospedaliero Cantonale (EOC).',
    network: 'Le réseau comprend les hôpitaux régionaux de Bellinzone, Locarno, Lugano et Mendrisio.',
    sitesWithJobs: 'Sites avec des annonces actives',
    networkLink: 'Hôpitaux et instituts de l’EOC',
    careersLink: 'Portail officiel de recrutement de l’EOC',
  },
} satisfies Record<Locale, {
  title: string;
  /** Jobs are listed, but no card shows a salary. */
  titleWithoutPay: string;
  titleWithoutJobs: string;
  heading: string;
  lede: string;
  description: string;
  descriptionWithoutPay: string;
  descriptionWithoutJobs: string;
  network: string;
  sitesWithJobs: string;
  networkLink: string;
  careersLink: string;
}>;

const OPEN_ROLES_LABEL: Record<Locale, string> = {
  it: 'Posizioni aperte', en: 'Open positions', de: 'Offene Stellen', fr: 'Postes ouverts',
};
const MEDIAN_SALARY_LABEL: Record<Locale, string> = {
  it: 'Mediana delle fasce dichiarate', en: 'Median of reported ranges', de: 'Median gemeldeter Lohnspannen', fr: 'Médiane des fourchettes déclarées',
};
const LOCATIONS_LABEL: Record<Locale, string> = {
  it: 'Sedi', en: 'Locations', de: 'Standorte', fr: 'Sites',
};
const SECTOR_LABEL: Record<Locale, string> = {
  it: 'Settore', en: 'Sector', de: 'Branche', fr: 'Secteur',
};
const NEW_ROLES_LABEL: Record<Locale, string> = {
  it: 'Nuove offerte', en: 'New postings', de: 'Neue Stellen', fr: 'Nouvelles annonces',
};
const JOBS_HEADING: Record<Locale, (name: string, count: number) => string> = {
  it: (name, count) => `Offerte di lavoro attive per ${name} (${count})`,
  en: (name, count) => `Active jobs at ${name} (${count})`,
  de: (name, count) => `Aktive Stellen bei ${name} (${count})`,
  fr: (name, count) => `Postes ouverts chez ${name} (${count})`,
};
const VIEW_OPENINGS_CTA: Record<Locale, (count: number) => string> = {
  it: (count) => `Vedi ${count} offerte`,
  en: (count) => `View ${count} openings`,
  de: (count) => `${count} offene Stellen ansehen`,
  fr: (count) => `Voir ${count} offres`,
};
const METHOD_SUMMARY: Record<Locale, string> = {
  it: 'Come leggere questi dati',
  en: 'How to read this data',
  de: 'So lesen Sie diese Daten',
  fr: 'Comment lire ces données',
};
const EXPLORE_HEADING: Record<Locale, string> = {
  it: 'Esplora', en: 'Explore', de: 'Entdecken', fr: 'Explorer',
};
const WEEKLY_LINK_LABEL: Record<Locale, string> = {
  it: 'Aziende che assumono questa settimana',
  en: 'Employers hiring this week',
  de: 'Arbeitgeber, die diese Woche einstellen',
  fr: 'Employeurs qui recrutent cette semaine',
};
const ALL_JOBS: Record<Locale, string> = {
  it: 'Tutte le offerte', en: 'All jobs', de: 'Alle Stellen', fr: 'Toutes les offres',
};
const SECTOR_JOBS_LABEL: Record<Locale, string> = {
  it: 'Offerte del settore', en: 'Jobs in sector', de: 'Stellen der Branche', fr: 'Offres du secteur',
};
const JOB_BOARD_LABEL: Record<Locale, string> = {
  it: 'Bacheca offerte Ticino', en: 'Ticino job board', de: 'Stellenbörse Tessin', fr: 'Offres d’emploi Tessin',
};
/** Format a CHF annual amount with Swiss grouping (e.g. "CHF 86’250"). */
function fmtChf(v: number): string {
  return `CHF ${Math.round(v).toLocaleString('de-CH')}`;
}

/** Canton-display: keep the 2-letter code (factual, locale-neutral). */
function locationsSummary(profile: EmployerProfile): string {
  const cityNames = profile.cities.slice(0, 3).map((c) => c.name);
  if (cityNames.length > 0) return cityNames.join(', ');
  return profile.cantons.slice(0, 3).map((c) => c.name).join(', ');
}

const PROFILE_META_LOCATION_LABEL: Record<Locale, string> = {
  it: 'Sedi:',
  en: 'Locations:',
  de: 'Standorte:',
  fr: 'Sites :',
};

/**
 * SERP description for an indexable employer profile.
 *
 * The long factual prose below the job list is useful on-page, but it is a
 * poor metadata source: the shared 150-character clamp cuts its opening
 * sentence before the locations and the action the searcher came for. Keep
 * the snippet contract separate from visible copy and put the two strongest
 * decision facts first: the current opening count and real profile locations.
 */
export function employerProfileMetaDescription(profile: EmployerProfile, locale: Locale, hasReportedPay = false): string {
  const locations = locationsSummary(profile);
  const locationPart = locations
    ? ` ${PROFILE_META_LOCATION_LABEL[locale]} ${locations}.`
    : '';
  const count = profile.activeJobs;
  switch (locale) {
    case 'en':
      return `${profile.name}: ${count} open jobs.${locationPart} ${hasReportedPay ? 'Explore roles and reported pay.' : 'Explore roles and how to apply.'}`;
    case 'de':
      return `${profile.name}: ${count} offene Stellen.${locationPart} ${hasReportedPay ? 'Stellen und gemeldete Gehälter ansehen.' : 'Stellen und Bewerbungsmöglichkeiten ansehen.'}`;
    case 'fr':
      return `${profile.name} : ${count} offres d’emploi.${locationPart} ${hasReportedPay ? 'Consultez les postes et les salaires déclarés.' : 'Consultez les postes et les modalités de candidature.'}`;
    case 'it':
    default:
      return `${profile.name}: ${count} offerte di lavoro aperte.${locationPart} ${hasReportedPay ? 'Consulta le offerte e gli stipendi dichiarati.' : 'Scopri le offerte e come candidarti.'}`;
  }
}

/** Sector string → sector-hub key when it maps to a real hub, else null. */
function sectorHubKeyFor(sector: string | null | undefined): SectorHubKey | null {
  if (!sector) return null;
  const slug = canonicalCompanyProfileSlug(sector);
  return (SECTOR_HUB_KEYS as readonly string[]).includes(slug) ? (slug as SectorHubKey) : null;
}

/** First parsable epoch ms across candidate date fields; -Infinity when none. */
function firstDateMs(...candidates: Array<string | undefined | null>): number {
  for (const c of candidates) {
    if (!c) continue;
    const t = Date.parse(String(c));
    if (Number.isFinite(t)) return t;
  }
  return -Infinity;
}

export interface CorpusJob {
  id?: string;
  slug?: string;
  category?: string;
  slugByLocale?: Partial<Record<string, string>>;
  company?: string;
  companyKey?: string;
  title?: string;
  titleByLocale?: Partial<Record<string, string>>;
  location?: string;
  addressLocality?: string;
  canton?: string;
  contract?: string;
  employmentType?: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  crawledAt?: string;
  firstSeenAt?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salarySource?: 'reported' | 'existing' | 'estimated';
  currency?: string;
  companyDomain?: string;
  url?: string;
  [k: string]: unknown;
}

function localizedJobSlug(job: CorpusJob, locale: Locale): string {
  return localizedActiveJobSlug(job, locale);
}

/** On-site canonical job detail path (canton-aware section), locale-prefixed. */
function jobDetailPath(job: CorpusJob, locale: Locale): string {
  const slug = localizedJobSlug(job, locale);
  if (!slug) return '';
  return buildCanonicalJobDetailPath(locale, job, slug);
}

/** The producer's localized allowlist is the source of truth for a profile
 * locale. A null registry means the employer emitter is ahead of the jobs
 * producer in the closeBundle lifecycle; the post-emission consumer applies
 * the same exact-URL predicate once the producer has published it. */
function isJobInActiveDetailRegistry(
  job: CorpusJob,
  locale: Locale,
  allowlist: ReadonlySet<string> | null,
): boolean {
  if (allowlist === null) return true;
  const detail = jobDetailPath(job, locale);
  return detail !== '' && isAllowlistedJobHref(`${BASE_URL}${detail}`, allowlist);
}

function filterJobsToActiveDetails(
  jobs: readonly CorpusJob[],
  locale: Locale,
  allowlist: ReadonlySet<string> | null,
): CorpusJob[] {
  return jobs.filter((job) => isJobInActiveDetailRegistry(job, locale, allowlist));
}

/** Per-locale sentence builders for the intro prose — one map, shared assembly
 * (no 4× duplicated filter/join). Templated FACTS only; the job cards + these
 * sentences keep every locale's page well above MIN_INDEXABLE_WORDS. */
interface ProseTemplate {
  readonly intro: (name: string, n: number, cantonCount: number) => string;
  readonly cantonsSingle: (canton: string, count: number) => string;
  readonly cantonsMulti: (first: string, firstCount: number, rest: string) => string;
  readonly citiesSingle: (city: string) => string;
  readonly citiesMulti: (first: string, firstCount: number, rest: string) => string;
  readonly salary: (sal: string) => string;
  readonly trend: (added: number, win: number) => string;
  /** Contract-type majority among the CURRENTLY listed postings — real
   * per-build aggregate, distinct from the per-job contract badge already
   * shown on each card (see contractMixProse). */
  readonly contractMix: (label: string, count: number, total: number) => string;
  /** Real salary min–max range across postings with a source-reported annual CHF
   * figure — distinct from the single median stat tile. */
  readonly salaryRange: (min: string, max: string) => string;
  readonly outro: string;
}
const PROSE_TEMPLATES: Record<Locale, ProseTemplate> = {
  it: {
    intro: (name, n, cantonCount) => `${name} ha attualmente ${n} posizioni aperte pubblicate su Frontaliere Ticino, distribuite in ${cantonCount} canton${cantonCount === 1 ? 'e' : 'i'} svizzer${cantonCount === 1 ? 'o' : 'i'}.`,
    cantonsSingle: (canton, count) => `Tutte le posizioni sono concentrate nel canton ${canton} (${count} offerte).`,
    cantonsMulti: (first, firstCount, rest) => `Il canton ${first} conta il maggior numero di offerte (${firstCount}), seguito da ${rest}.`,
    citiesSingle: (city) => `La sede principale con offerte attive è ${city}.`,
    citiesMulti: (first, firstCount, rest) => `A livello di città, le sedi con più posizioni aperte sono ${first} (${firstCount} offerte), seguita da ${rest}.`,
    salary: (sal) => `La mediana delle fasce dichiarate nel campione è di ${sal} lordi all’anno.`,
    trend: (added, win) => `Negli ultimi ${win} giorni sono state pubblicate ${added} nuove offerte.`,
    contractMix: (label, count, total) => count === total
      ? `Tutte le posizioni attive sono a ${label}.`
      : `${count} delle ${total} posizioni attive pubblicate sono a ${label}.`,
    salaryRange: (min, max) => `Gli stipendi pubblicati per queste posizioni vanno da ${min} a ${max} lordi all’anno.`,
    outro: 'Le posizioni attive sono raccolte in questa pagina; per candidarti apri la fonte originale.',
  },
  en: {
    intro: (name, n, cantonCount) => `${name} currently has ${n} open positions published on Frontaliere Ticino, across ${cantonCount} Swiss canton${cantonCount === 1 ? '' : 's'}.`,
    cantonsSingle: (canton, count) => `All positions are concentrated in canton ${canton} (${count} openings).`,
    cantonsMulti: (first, firstCount, rest) => `Canton ${first} has the most openings (${firstCount}), followed by ${rest}.`,
    citiesSingle: (city) => `The main location with open positions is ${city}.`,
    citiesMulti: (first, firstCount, rest) => `By city, the locations with the most open positions are ${first} (${firstCount} openings), followed by ${rest}.`,
    salary: (sal) => `The median of reported ranges in the sample is ${sal} gross per year.`,
    trend: (added, win) => `In the last ${win} days, ${added} new postings were published.`,
    contractMix: (label, count, total) => count === total
      ? `All active positions are ${label}.`
      : `${count} of the ${total} active postings are ${label}.`,
    salaryRange: (min, max) => `Published salaries for these roles range from ${min} to ${max} gross per year.`,
    outro: 'The active roles are collected on this page; to apply, open the original source.',
  },
  de: {
    intro: (name, n, cantonCount) => `${name} hat aktuell ${n} offene Stellen auf Frontaliere Ticino, verteilt auf ${cantonCount} Schweizer Kanton${cantonCount === 1 ? '' : 'e'}.`,
    cantonsSingle: (canton, count) => `Alle Stellen konzentrieren sich auf den Kanton ${canton} (${count} Stellen).`,
    cantonsMulti: (first, firstCount, rest) => `Der Kanton ${first} hat die meisten Stellen (${firstCount}), gefolgt von ${rest}.`,
    citiesSingle: (city) => `Der wichtigste Standort mit offenen Stellen ist ${city}.`,
    citiesMulti: (first, firstCount, rest) => `Nach Stadt betrachtet haben ${first} (${firstCount} Stellen) die meisten offenen Stellen, gefolgt von ${rest}.`,
    salary: (sal) => `Der Median gemeldeter Lohnspannen in der Stichprobe beträgt ${sal} brutto pro Jahr.`,
    trend: (added, win) => `In den letzten ${win} Tagen wurden ${added} neue Stellen veröffentlicht.`,
    contractMix: (label, count, total) => count === total
      ? `Alle aktiven Stellen sind ${label}.`
      : `${count} der ${total} aktiven Stellen sind ${label}.`,
    salaryRange: (min, max) => `Die veröffentlichten Gehälter für diese Stellen reichen von ${min} bis ${max} brutto pro Jahr.`,
    outro: 'Die aktiven Stellen sind auf dieser Seite zusammengefasst; öffnen Sie für die Bewerbung die Originalquelle.',
  },
  fr: {
    intro: (name, n, cantonCount) => `${name} compte actuellement ${n} postes ouverts publiés sur Frontaliere Ticino, répartis dans ${cantonCount} canton${cantonCount === 1 ? '' : 's'} suisse${cantonCount === 1 ? '' : 's'}.`,
    cantonsSingle: (canton, count) => `Tous les postes sont concentrés ${cantonPlacePhrase(canton, 'fr')} (${count} offres).`,
    cantonsMulti: (first, firstCount, rest) => `${capitalizeFirst(frenchTheCanton(first))} compte le plus grand nombre d’offres (${firstCount}), suivi de ${rest}.`,
    citiesSingle: (city) => `Le site principal avec des postes ouverts est ${city}.`,
    citiesMulti: (first, firstCount, rest) => `Par ville, les sites avec le plus de postes ouverts sont ${first} (${firstCount} offres), suivi de ${rest}.`,
    salary: (sal) => `La médiane des fourchettes déclarées de l’échantillon est de ${sal} brut par an.`,
    trend: (added, win) => `Au cours des ${win} derniers jours, ${added} nouvelles annonces ont été publiées.`,
    contractMix: (label, count, total) => count === total
      ? `Tous les postes actifs sont ${label.startsWith('durée') ? 'à' : 'en'} ${label}.`
      : `${count} des ${total} postes actifs publiés sont ${label.startsWith('durée') ? 'à' : 'en'} ${label}.`,
    salaryRange: (min, max) => `Les salaires publiés pour ces postes vont de ${min} à ${max} brut par an.`,
    outro: 'Les postes actifs sont réunis sur cette page ; pour postuler, ouvrez la source originale.',
  },
};

/** Full canton breakdown sentence (all cantons, not just top-3) — real,
 * varying-length content proportional to the company's actual footprint. */
function cantonsProse(profile: EmployerProfile, locale: Locale): string {
  const t = PROSE_TEMPLATES[locale];
  const c = profile.cantons;
  if (c.length === 0) return '';
  if (c.length === 1) return t.cantonsSingle(c[0].name, c[0].count);
  const rest = c.slice(1).map((x) => `${x.name} (${x.count})`).join(', ');
  return t.cantonsMulti(c[0].name, c[0].count, rest);
}

/** Full city breakdown sentence (all cities, not just top-3). */
function citiesProse(profile: EmployerProfile, locale: Locale): string {
  const t = PROSE_TEMPLATES[locale];
  const c = profile.cities;
  if (c.length === 0) return '';
  if (c.length === 1) return t.citiesSingle(c[0].name);
  const rest = c.slice(1).map((x) => `${x.name} (${x.count})`).join(', ');
  return t.citiesMulti(c[0].name, c[0].count, rest);
}

/** Real contract-type majority across the company's FULL active-job set
 * (the same set rendered as cards below) — genuine aggregate fact,
 * distinct from the per-job contract badge already on each card. Returns
 * '' when the data is too sparse/fragmented to say anything meaningful
 * (no single contract type reaches a majority), same graceful-skip pattern
 * as cantonsProse/citiesProse when there's nothing real to report. */
function contractMixProse(jobs: CorpusJob[], locale: Locale): string {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const label = localizedContract(job.contract, locale);
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return '';
  const [topLabel, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  // «Other» is no contract type to state in a sentence.
  if (topCount / total < 0.5 || topLabel === localizedContract('other', locale)) return '';
  return PROSE_TEMPLATES[locale].contractMix(topLabel.toLowerCase(), topCount, total);
}

/** Real salary min–max range across postings with a source-reported annual CHF
 * figure — distinct from the single median stat tile and the per-card salary
 * line. Returns null when there isn't a genuine range
 * (fewer than 2 data points, or min === max — nothing to compare). */
function reportedSalaryRange(jobs: CorpusJob[]): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const job of jobs) {
    if (!isReportedAnnualChfSalary(job)) continue;
    const { salaryMin, salaryMax } = job;
    if (!Number.isFinite(salaryMin) || salaryMin <= 0
      || !Number.isFinite(salaryMax) || salaryMax <= 0) continue;
    min = Math.min(min, salaryMin);
    max = Math.max(max, salaryMax);
  }
  return min < max ? { min, max } : null;
}

/** Localized intro prose — templated FACTS only, now with the FULL
 * canton/city breakdown (was top-3 `locationsSummary`, still used for the
 * compact stat tile), plus a real contract-mix and salary-range sentence
 * computed from the company's full active-job set. Real per-company detail,
 * not filler — length scales with the company's actual canton/city
 * footprint (data/employer-profiles.json caps both arrays at 6, so this
 * never runs away).
 * Does not guarantee every one of the ~1860 profiles clears the 10% floor
 * (a handful with no contract/salary data at all get none of the two new
 * sentences); see PR body for the honest remaining gap. */
function introProseParts(profile: EmployerProfile, jobs: CorpusJob[], locale: Locale): string[] {
  const t = PROSE_TEMPLATES[locale];
  const median = reportedSalarySummary(jobs).medianChf;
  const sal = median ? fmtChf(median) : null;
  const range = reportedSalaryRange(jobs);
  const added = profile.trend?.added ?? null;
  const win = profile.trend?.windowDays ?? 30;
  return [
    t.intro(profile.name, profile.activeJobs, profile.cantons.length),
    cantonsProse(profile, locale),
    citiesProse(profile, locale),
    sal ? t.salary(sal) : '',
    added ? t.trend(added, win) : '',
    contractMixProse(jobs, locale),
    range ? t.salaryRange(fmtChf(range.min), fmtChf(range.max)) : '',
    t.outro,
  ].filter(Boolean);
}

export function introProse(profile: EmployerProfile, jobs: CorpusJob[], locale: Locale): string {
  return introProseParts(profile, jobs, locale).join(' ');
}

function statTile(label: string, value: string): string {
  return `<div class="company-profile-stat"><div class="company-profile-stat-label">${esc(label)}</div><div class="company-profile-stat-value">${value}</div></div>`;
}

/** Resolve the brand image used by the employer-profile hero. The same chain
 * as job cards is intentionally reused: curated assets first, then a stable
 * company monogram, and finally the local placeholder. This means every
 * emitted profile has a visible identity even when the corpus has no logo. */
export function employerProfileLogoSrc(profile: EmployerProfile, jobs: CorpusJob[] = []): string {
  const representative = jobs.find((job) => job.companyDomain || job.url || job.companyKey) ?? jobs[0];
  return resolveJobLogoSrc({
    company: profile.name,
    companyKey: profile.companyKey ?? representative?.companyKey,
    companyDomain: representative?.companyDomain,
    url: representative?.url,
  });
}

function employerProfileLogoHtml(profile: EmployerProfile, jobs: CorpusJob[]): string {
  const logoSrc = employerProfileLogoSrc(profile, jobs);
  return `<div class="company-profile-brand"><img class="company-profile-brand-image" src="${esc(logoSrc)}" alt="${esc(`Logo ${profile.name}`)}" width="80" height="80" loading="eager" fetchpriority="high" decoding="async" onerror="${LOGO_IMG_ONERROR}"></div>`;
}

function breadcrumbHtml(locale: Locale, name: string): string {
  return `<nav aria-label="breadcrumb" class="text-[13px] text-muted mb-4">
<a href="${localePrefix(locale) || '/'}" class="text-inherit">${esc(HOME_LABEL[locale])}</a> ·
<span>${esc(HUB_LABEL[locale])}</span> ·
<span>${esc(name)}</span>
</nav>`;
}

/** Explore cross-links (weekly employers, canton board, sector hub, job board). */
function exploreLinksHtml(profile: EmployerProfile, locale: Locale): string {
  // No canton on any job: the national pages, never Ticino's.
  const primaryCanton = resolveJobLinkCanton({ canton: profile.cantons[0]?.name });
  const cantonSection = resolveCantonSection(locale, primaryCanton);
  const cantonPath = `${localePrefix(locale)}/${cantonSection}/`.replace(/\/+/g, '/');
  const sectorKey = sectorHubKeyFor(profile.sector);
  const links: Array<{ href: string; label: string }> = [
    { href: buildCurrentWeekPath(locale, 'ticino'), label: WEEKLY_LINK_LABEL[locale] },
    { href: cantonPath, label: `${ALL_JOBS[locale]} ${cantonLocative(locale, primaryCanton)}` },
  ];
  if (sectorKey) {
    links.push({ href: buildCantonSectorHubPath(locale, primaryCanton, sectorKey), label: `${SECTOR_JOBS_LABEL[locale]}: ${profile.sector}` });
  }
  links.push({ href: `${legacyTiSectionRoot(locale)}/`.replace(/\/+/g, '/'), label: JOB_BOARD_LABEL[locale] });
  const items = links
    .map((l) => `<li><a href="${esc(l.href)}" class="text-sm font-semibold text-link">${esc(l.label)} →</a></li>`)
    .join('\n');
  return `<nav class="mt-8" aria-label="${esc(EXPLORE_HEADING[locale])}">
<ul class="space-y-2 list-none p-0 m-0">
${items}
</ul>
</nav>`;
}

interface ProfileRenderOptions {
  eocCopy?: (typeof EOC_PROFILE_COPY)[Locale];
  /** Keep the indexability probe free of manual ad markup. */
  interleaveInfeedAds?: boolean;
  /** Add the opt-in EOC mid-page test unit only to an indexable final render. */
  includeEmployerProfileMidAd?: boolean;
  /** Build-time Remote Config snapshot captured before the SSG loop starts. */
  employerProfileMidAdVariant?: EmployerProfileMidAdVariant;
}

interface ProfileRenderOptions {
  /** Keep the indexability probe free of manual ad markup. */
  interleaveInfeedAds?: boolean;
}

function renderProfileBody(
  profile: EmployerProfile,
  jobs: CorpusJob[],
  locale: Locale,
  allActiveJobs: CorpusJob[] = jobs,
  options: ProfileRenderOptions = {},
): string {
  const name = profile.name;
  const profileIntroParts = introProseParts(profile, allActiveJobs, locale);
  const eocCopy = options.eocCopy;
  const profileLede = eocCopy?.lede ?? profileIntroParts[0] ?? '';
  const networkHtml = eocCopy ? `<p class="my-2.5 leading-relaxed text-body">${esc(eocCopy.network)} <a class="underline" href="${EOC_NETWORK_URL}">${esc(eocCopy.networkLink)}</a> · <a class="underline" href="${EOC_CAREERS_URL}">${esc(eocCopy.careersLink)}</a></p>` : '';
  // The lede already states the employer and live total. Keep the full facts
  // below the opening list, but do not repeat that first sentence or the CTA
  // outro a second time.
  const profileContext = profileIntroParts.slice(1, -1).join(' ');
  const salarySummary = reportedSalarySummary(allActiveJobs);
  const tiles = [
    statTile(OPEN_ROLES_LABEL[locale], String(profile.activeJobs)),
    salarySummary.medianChf ? statTile(MEDIAN_SALARY_LABEL[locale], fmtChf(salarySummary.medianChf)) : '',
    statTile(eocCopy?.sitesWithJobs ?? LOCATIONS_LABEL[locale], esc(locationsSummary(profile)) || String(profile.cantons.length)),
    profile.sector ? statTile(SECTOR_LABEL[locale], esc(profile.sector)) : '',
    profile.trend?.added ? statTile(`${NEW_ROLES_LABEL[locale]} (${profile.trend.windowDays}g)`, `+${profile.trend.added}`) : '',
  ].filter(Boolean).join('');

  const cardItems = jobs.flatMap((job): Array<{ job: JobCardJob; href: string }> => {
      const href = jobDetailPath(job, locale);
      if (!href) return [];
      return [{
        href,
        job: {
          id: job.id,
          slug: job.slug,
          category: job.category,
          title: job.title,
          titleByLocale: job.titleByLocale,
          company: job.company,
          companyKey: job.companyKey,
          location: job.location,
          addressLocality: job.addressLocality,
          canton: job.canton,
          contract: job.contract,
          postingDateSource: job.postingDateSource,
          datePosted: job.datePosted,
          postedDate: job.postedDate,
          firstSeenAt: job.firstSeenAt,
          salaryMin: job.salaryMin ?? null,
          salaryMax: job.salaryMax ?? null,
          salarySource: job.salarySource,
          currency: job.currency,
          companyDomain: job.companyDomain,
          url: job.url,
        },
      }];
    });
  const jobListHtml = renderJobCardListHtml(cardItems, {
    locale,
    interleaveInfeedAds: options.interleaveInfeedAds,
  });
  const employerProfileMidAdHtml = options.includeEmployerProfileMidAd
    && options.employerProfileMidAdVariant === EMPLOYER_PROFILE_MID_AD_EOC_VARIANT
    && profile.slug === EMPLOYER_PROFILE_MID_AD_TARGET_SLUG
    ? `<section class="max-w-3xl mx-auto px-4 my-6" aria-label="advertisement" data-ad-experiment="${EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID}" data-ad-variant="${EMPLOYER_PROFILE_MID_AD_EOC_VARIANT}">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</section>`
    : '';

  return `<main class="seo-static-content company-profile-page max-w-[820px] mx-auto px-5 pt-6 pb-14 leading-relaxed text-body">
${breadcrumbHtml(locale, name)}
<header class="company-profile-hero">
<div class="company-profile-hero-top">
<div class="company-profile-identity">
${employerProfileLogoHtml(profile, allActiveJobs)}
<div class="company-profile-identity-copy">
<h1 class="company-profile-title">${esc(eocCopy?.heading ?? employerHeadline(locale, name))}</h1>
<p class="company-profile-lede">${esc(profileLede)}</p>
</div>
</div>
<a class="company-profile-primary-action" href="#company-openings">${esc(VIEW_OPENINGS_CTA[locale](profile.activeJobs))}<span aria-hidden="true"> →</span></a>
</div>
<div class="company-profile-stats">${tiles}</div>
${reportedSalaryNote(locale, salarySummary)}
${networkHtml}
</header>
${employerProfileMidAdHtml}
<section id="company-openings" class="company-profile-openings mb-2" aria-labelledby="company-openings-title">
<div class="company-profile-openings-head">
<h2 id="company-openings-title" class="company-profile-openings-title">${esc(JOBS_HEADING[locale](name, profile.activeJobs))}</h2>
</div>
${jobListHtml}
</section>
${companyFollowMountPlaceholder({ company: name, companyKey: profile.companyKey, locale, surface: 'employer_profile' })}
<section class="company-profile-context mb-7">${profileContext ? `<p class="my-2.5 leading-relaxed text-body">${esc(profileContext)}</p>` : ''}<details class="company-profile-method"><summary>${esc(METHOD_SUMMARY[locale])}</summary><p>${esc(PROFILE_METHOD_NOTE[locale])}</p></details></section>
${exploreLinksHtml(profile, locale)}
${renderEmployerCtaBlock(locale, 'employer_profile')}
</main>`;
}

/**
 * Below-floor bridge — noindex,follow thin shell at the SAME /aziende/<slug>/
 * URL for a company that fell below the indexable floor. Prevents a silent 404
 * (AGENTS.md § Static SEO Pages) and channels crawl equity (follow) to the live
 * canton / weekly-employers hubs. Paired with the searchConsoleCompat self-map.
 */
function emitEmployerBelowFloorBridge(rec: BelowFloorRecord, locale: Locale): string {
  const canton = resolveJobLinkCanton({ canton: rec.canton ?? undefined });
  const where = cantonLocative(locale, canton);
  const cantonSection = resolveCantonSection(locale, canton);
  const cantonPath = `${localePrefix(locale)}/${cantonSection}/`.replace(/\/+/g, '/');
  const weekly = buildCurrentWeekPath(locale, 'ticino');
  const jobBoard = `${legacyTiSectionRoot(locale)}/`.replace(/\/+/g, '/');
  const lede: Record<Locale, string> = {
    it: `${rec.name} ha attualmente ${rec.activeJobs} posizioni aperte. Esplora tutte le offerte ${where} e le aziende che assumono questa settimana.`,
    en: `${rec.name} currently has ${rec.activeJobs} open positions. Explore all jobs ${where} and the employers hiring this week.`,
    de: `${rec.name} hat aktuell ${rec.activeJobs} offene Stellen. Entdecken Sie alle Stellen ${where} und die Arbeitgeber, die diese Woche einstellen.`,
    fr: `${rec.name} compte actuellement ${rec.activeJobs} postes ouverts. Explorez toutes les offres ${where} et les employeurs qui recrutent cette semaine.`,
  };
  return `<main class="seo-static-content max-w-[760px] mx-auto px-5 pt-8 pb-14 text-body">
${breadcrumbHtml(locale, rec.name)}
<h1 class="text-2xl font-bold text-strong mb-3">${esc(rec.name)}</h1>
<p class="text-body mb-5">${esc(lede[locale])}</p>
${companyFollowMountPlaceholder({ company: rec.name, companyKey: null, locale, surface: 'employer_below_floor', popupEligible: false })}
<ul class="space-y-2 list-none p-0 m-0">
<li><a href="${esc(cantonPath)}" class="text-sm font-semibold text-link">${esc(ALL_JOBS[locale])} ${esc(where)} →</a></li>
<li><a href="${esc(weekly)}" class="text-sm font-semibold text-link">${esc(WEEKLY_LINK_LABEL[locale])} →</a></li>
<li><a href="${esc(jobBoard)}" class="text-sm font-semibold text-link">${esc(JOB_BOARD_LABEL[locale])} →</a></li>
</ul>
</main>`;
}

/** hreflang `<link>` set for a slug. `locales` restricts the alternates to the
 * subset that is actually indexable so an index page never points an alternate
 * at a noindex sibling (reviewer adversarial check, PR #4511). x-default → IT
 * only when IT itself is in the set. */
function hreflangFor(slug: string, locales: readonly Locale[] = LOCALES): string {
  const lines = locales.map(
    (alt) => `    <link rel="alternate" hreflang="${alt}" href="${BASE_URL}${profilePath(alt, slug)}">`,
  );
  if (locales.includes('it')) {
    lines.push(`    <link rel="alternate" hreflang="x-default" href="${BASE_URL}${profilePath('it', slug)}">`);
  }
  return lines.join('\n');
}

function breadcrumbLd(locale: Locale, slug: string, headline: string): string {
  return inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: HOME_LABEL[locale], item: `${BASE_URL}${localePrefix(locale)}/` },
      { '@type': 'ListItem', position: 2, name: headline, item: `${BASE_URL}${profilePath(locale, slug)}` },
    ],
  });
}

export interface EmployerProfilePagesPluginOptions {
  /** Resolve only these profile identities and publish their metadata signal without writing profile pages. */
  metadataOnlySlugs?: readonly string[];
}

export function employerProfilePagesPlugin(rootDir: string, options: EmployerProfilePagesPluginOptions = {}): Plugin {
  registerEmployerProfilesProducer();
  return {
    name: 'employer-profile-pages',
    apply: 'build',
    enforce: 'post',
    buildStart() {
      registerEmployerProfilesProducer();
    },
    async closeBundle() {
      if (process.env.SKIP_EMPLOYER_PROFILE_PAGES === '1') {
        console.log('\x1b[33m[employer-profile-pages]\x1b[0m Skipped (SKIP_EMPLOYER_PROFILE_PAGES=1)');
        resolveEmployerProfilesFlushed([]);
        return;
      }
      const distDir = np.resolve(rootDir, 'dist');
      if (options.metadataOnlySlugs === undefined && !fs.existsSync(distDir)) {
        resolveEmployerProfilesFlushed([]);
        return;
      }

      const dsPath = np.resolve(rootDir, 'data/employer-profiles.json');
      let dataset: EmployerDataset = {};
      if (fs.existsSync(dsPath)) {
        try {
          dataset = JSON.parse(fs.readFileSync(dsPath, 'utf-8')) as EmployerDataset;
        } catch (err) {
          console.warn('\x1b[33m[employer-profile-pages]\x1b[0m dataset parse failed, falling back to live corpus:', err);
        }
      } else {
        console.log('\x1b[33m[employer-profile-pages]\x1b[0m no employer-profiles.json — deriving from live corpus.');
      }

      // Both profile counts and prose must start from one all-canton inventory:
      // retired/expired/fixture/non-listing/thin detail records and duplicate
      // stable IDs are removed before any aggregates are derived. The active
      // detail producer runs later in the serialized build; its optional
      // allowlist is applied only after locale-specific eligibility, never as
      // a global pre-group filter that could make another locale disappear.
      // `jobs` is a `let` and dropped right after the grouping loop: `bySlug`
      // holds every job object we still need, so keeping a second reference to
      // the 12.6k-entry array alive for the rest of closeBundle only makes the
      // release below harder to reason about (see it for the memory story).
      let jobs: CorpusJob[] | null = loadJobsJson<CorpusJob>(rootDir);
      const profileSelection = selectEmployerProfileInventoryWithRouteOwners(jobs, resolveJobCanton);
      let profileInventory = profileSelection.jobs;
      const routeOwners = profileSelection.routeOwners;
      const jobSitemapAllowlist = getJobSitemapAllowlist();
      const bySlug = groupJobsByEmployerSlug(profileInventory);
      profileInventory = [];
      jobs = null;

      // Reconcile the committed snapshot with the live corpus.
      //
      // `data/employer-profiles.json` is refreshed a few times a week, whereas
      // the canton company hubs (`/cerca-lavoro-<canton>/azienda-<slug>/`) are
      // built from the live corpus on every deploy. Without this pass, a
      // company that crosses MIN_ACTIVE_JOBS between two snapshot refreshes
      // (or rises from `belowFloor` into the full-profile band) gets a live
      // canton hub while `/aziende/<slug>/` hard-404s -> 404.html -> SPA
      // staticOverlay over missing HTML (e.g. `comune-di-minusio`, 3 live
      // postings, absent from the snapshot the build read).
      //
      // Rules:
      //  0. A snapshot taken before an employer became a declared alias of
      //     another (brandCanonicalMap) still lists it: its jobs are counted
      //     under the canonical name and the Worker sends its address there.
      //  1. Snapshot `profiles` keep their route and committed trend; all
      //     current facts are re-derived from the filtered live group below.
      //  2. Snapshot `belowFloor` entries whose live count has crossed
      //     `MIN_ACTIVE_JOBS` are promoted to full `EmployerProfile` records
      //     via the shared `buildEmployerProfileRecord` aggregator; the rest
      //     stay in `belowFloor` with facts from the live group (including a
      //     zero count when empty), keeping the route without stale claims.
      //  3. Live-corpus employers absent from both snapshot arrays are derived
      //     on the fly with the same shared aggregator: `>= MIN_ACTIVE_JOBS`
      //     enter `profiles` (bounded by `MAX_PROFILES`), `BRIDGE_FLOOR ..
      //     MIN_ACTIVE_JOBS - 1` enter `belowFloor`.
      const snapshotProfiles = dataset.profiles || [];
      const snapshotBelowFloor = dataset.belowFloor || [];
      const seenSlugs = new Set<string>();
      const profiles: EmployerProfile[] = [];
      const belowFloor: BelowFloorRecord[] = [];
      let livePromotedFromBelowFloor = 0;
      let liveDiscoveredProfiles = 0;
      let liveDiscoveredBridges = 0;

      for (const profile of snapshotProfiles) {
        const slug = String(profile.slug || '').trim();
        if (!slug || isBrandAlias(slug) || seenSlugs.has(slug)) continue;
        seenSlugs.add(slug);
        profiles.push(profile);
      }

      const liveCandidateProfiles: EmployerProfile[] = [];
      for (const rec of snapshotBelowFloor) {
        const slug = String(rec.slug || '').trim();
        if (!slug || isBrandAlias(slug) || seenSlugs.has(slug)) continue;
        seenSlugs.add(slug);
        const group = bySlug.get(slug) || [];
        if (group.length >= MIN_ACTIVE_JOBS) {
          const built = buildEmployerProfileRecord(slug, group, {
            salarySummary: reportedSalarySummary,
            trend: null,
          });
          if (built && built.band === 'profile') {
            liveCandidateProfiles.push(built.record);
            livePromotedFromBelowFloor++;
            continue;
          }
        }
        const facts = deriveEmployerProfileFacts(slug, group, {
          salarySummary: reportedSalarySummary,
        });
        belowFloor.push({
          slug,
          name: facts.name,
          activeJobs: facts.activeJobs,
          sector: facts.sector,
          canton: facts.cantons[0]?.name ?? rec.canton ?? null,
        });
      }

      for (const [slug, group] of bySlug) {
        if (seenSlugs.has(slug)) continue;
        const built = buildEmployerProfileRecord(slug, group, {
          salarySummary: reportedSalarySummary,
          trend: null,
        });
        if (!built) continue;
        seenSlugs.add(slug);
        if (built.band === 'profile') {
          liveCandidateProfiles.push(built.record);
          liveDiscoveredProfiles++;
        } else {
          belowFloor.push(built.record);
          liveDiscoveredBridges++;
        }
      }

      if (liveCandidateProfiles.length > 0) {
        liveCandidateProfiles.sort(compareEmployerRecords);
        const remainingSlots = Math.max(0, MAX_PROFILES - profiles.length);
        for (const p of liveCandidateProfiles.slice(0, remainingSlots)) {
          profiles.push(p);
        }
        for (const overflow of liveCandidateProfiles.slice(remainingSlots)) {
          belowFloor.push({
            slug: overflow.slug,
            name: overflow.name,
            activeJobs: overflow.activeJobs,
            sector: overflow.sector ?? null,
            canton: overflow.cantons[0]?.name ?? null,
          });
        }
      }

      const knownEmployerProfileSlugs = new Set(
        [...profiles, ...belowFloor]
          .map((record) => String(record.slug || '').trim())
          .filter(Boolean),
      );
      if (profiles.length === 0 && belowFloor.length === 0) {
        console.log('\x1b[33m[employer-profile-pages]\x1b[0m empty dataset and live corpus — nothing to emit.');
        releaseJobsJson(rootDir);
        resolveEmployerProfilesFlushed([]);
        return;
      }
      const metadataOnlySlugs = options.metadataOnlySlugs === undefined
        ? null
        : new Set(options.metadataOnlySlugs.map((slug) => String(slug).trim()).filter(Boolean));
      if (metadataOnlySlugs && metadataOnlySlugs.size !== options.metadataOnlySlugs?.length) {
        throw new Error('[employer-profile-pages] metadataOnlySlugs must contain unique, non-empty slugs');
      }

      // Company-keyed search demand, read ONCE for the whole emit. Empty on
      // every unknown — artifact absent (the normal state until the weekly
      // producer has run), unparseable, stale, truncated — and an empty set
      // makes the gate below identical to what it was before demand existed.
      const demandBackedSlugs = loadEmployerDemandSlugs(rootDir);
      let heldByDemand = 0;

      const dateStamp = new Date().toISOString().slice(0, 10);
      const collector = new WriteCollector({ distDir, pluginName: 'employerProfilePagesPlugin' });
      const sitemapEntries: Array<{ canonical: string; alternates: string[] }> = [];
      const employerJobCounts = new Map<string, number>();
      const emittedProfiles: EmittedEmployerProfile[] = [];
      const canonicalOverrides = loadActiveJobCanonicalOverrides(rootDir);
      const selectProfileLocaleInventory = (
        jobsForEmployer: readonly (CorpusJob & { id: string; slug: string })[],
        locale: Locale,
      ): CorpusJob[] => jobsForEmployer.filter((job) => {
        if (!isEmployerProfileLocaleRouteOwner(job, locale, resolveJobCanton, routeOwners)) return false;
        const detailPath = jobDetailPath(job, locale);
        if (!detailPath) return false;
        const canonicalUrl = `${BASE_URL}${detailPath}`;
        const effectiveCanonicalUrl = canonicalOverrides[localizedJobSlug(job, locale)] || canonicalUrl;
        return isActiveJobLocaleAdmitted(job, locale, canonicalUrl, effectiveCanonicalUrl);
      });
      let profilePages = 0;
      let bridgePages = 0;
      let thinDowngraded = 0;
      // Remote Config is a build input, not a runtime input. The deploy
      // workflow loads it before `npm run build:ci`; snapshot it at the SSG
      // boundary so every profile in this artifact sees the same arm and a
      // later environment mutation cannot create mixed HTML.
      const employerProfileMidAdVariant = resolveEmployerProfileMidAdVariant(
        process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY],
      );

      for (const profile of profiles) {
        const slug = profile.slug;
        if (!slug) continue;
        if (metadataOnlySlugs && !metadataOnlySlugs.has(slug)) continue;
        const group = (bySlug.get(slug) || [])
          .slice()
          .sort((a, b) =>
            firstDateMs(b.postedDate, b.datePosted, b.crawledAt, b.firstSeenAt) -
            firstDateMs(a.postedDate, a.datePosted, a.crawledAt, a.firstSeenAt),
          );

        // ── The floor, in annunci AND in domanda ────────────────────────────
        //
        // The count alone answers "is there enough here to be a page"; it does
        // not answer "does anyone want this page". An employer that drops from
        // 7 postings to 3 between hiring rounds has not become less searched —
        // `alpiq` carries 312 impressions in 90 days at 7 active jobs — yet the
        // count-only gate silently demoted it on the first build after the
        // drift, and a noindex page cannot earn back the demand it is demoted
        // for having (the circularity employerProfileConfig.mjs measures).
        //
        // So demand is allowed to HOLD such a page, under three conditions,
        // each of which is a hazard this repo has already paid for once:
        //
        //  · only for an employer in `profiles` — this branch never runs for a
        //    BelowFloorRecord, which carries no cantons[]/cities[]/
        //    salaryMedianChf and therefore cannot render a full page at all
        //    (the structural blocker in employerProfileConfig.mjs). Promotion
        //    out of the below-floor band still needs the generator to change;
        //  · only down to BRIDGE_FLOOR, never to zero. A page listing no jobs
        //    is not thin, it is empty, and demand does not make an empty page
        //    worth indexing;
        //  · never INSTEAD of the thin-content gate. `countHtmlBodyWords` is
        //    unchanged and still ANDed in below: demand can hold a page with
        //    few jobs, never one with no prose.
        //
        // Direction is the whole safety argument: `A || B` is a superset of
        // `A`, so no page that is indexable today can become noindex because of
        // this, whatever the demand table says or fails to say.
        // Pre-pass: render each locale's body once and decide indexability, so
        // the hreflang/alternate set lists ONLY indexable locales — an index
        // page never points an alternate at a noindex sibling (reviewer
        // adversarial check). Rendering is reused in the emit loop below.
        // The slug groups display names, so even a row withheld in one locale
        // can contradict the identity of the employer shared by the bucket.
        const hasEocConflict = group.some(isAttestedEocJob) && group.some(hasConflictingEocJobIdentity);
        const emptyEocProfile = !hasEocConflict && (group.some(isAttestedEocJob)
          || (group.length === 0 && slug === EOC_COMPANY_KEY && profile.companyKey === EOC_COMPANY_KEY));
        const rendered = LOCALES.map((locale) => {
          const localeGroup = filterJobsToActiveDetails(
            selectProfileLocaleInventory(group, locale),
            locale,
            jobSitemapAllowlist,
          );
          // Every current fact on a locale profile comes from the same active
          // detail population as its cards and ItemList. Translation-pending
          // rows that jobs SEO withholds in this locale cannot inflate its
          // count, salary, location summary or generated prose.
          const listed = localeGroup.slice(0, MAX_JOBS_LISTED);
          const liveActive = localeGroup.length;
          const liveProfile = deriveEmployerProfileFacts(slug, localeGroup, {
            salarySummary: reportedSalarySummary,
            trend: profile.trend ?? null,
          });
          const eocIdentity = hasEocConflict ? undefined : localeGroup.find(isAttestedEocJob);
          const eocCopy = eocIdentity ? EOC_PROFILE_COPY[locale] : undefined;
          const salary = reportedSalarySummary(localeGroup);
          const hasReportedPay = salary.sampleCount > 0
            && (salary.medianChf !== null || reportedSalaryRange(localeGroup) !== null);
          const demandHold = liveActive >= BRIDGE_FLOOR && demandBackedSlugs.has(slug);
          // Probe without manual ad markup; noindex/thin pages must not carry
          // manual slots. Employer profiles keep the page-level multiplex as
          // their control unit; the opt-in EOC test is added only to the
          // indexable final render below.
          const bodyHtml = renderProfileBody(liveProfile, listed, locale, localeGroup, {
            eocCopy,
            interleaveInfeedAds: false,
          });
          const meetsFloor = liveActive >= MIN_ACTIVE_JOBS || demandHold;
          const indexable = meetsFloor && countHtmlBodyWords(bodyHtml) >= MIN_INDEXABLE_WORDS;
          const renderedBodyHtml = indexable
            ? renderProfileBody(liveProfile, listed, locale, localeGroup, {
                eocCopy,
                interleaveInfeedAds: false,
                includeEmployerProfileMidAd: true,
                employerProfileMidAdVariant,
              })
            : bodyHtml;
          return {
            locale,
            bodyHtml: renderedBodyHtml,
            indexable,
            liveProfile,
            eocCopy,
            eocIdentity,
            listed,
            liveActive,
            hasReportedPay,
            demandHold,
          };
        });
        if (rendered.some((entry) => entry.demandHold
          && entry.liveActive < MIN_ACTIVE_JOBS
          && entry.indexable)) heldByDemand++;
        const indexableLocales = rendered.filter((r) => r.indexable).map((r) => r.locale);
        const hreflangHtml = hreflangFor(slug, indexableLocales);
        const alternates = [
          ...indexableLocales.map((alt) => `${alt}|${BASE_URL}${profilePath(alt, slug)}`),
          ...(indexableLocales.includes('it') ? [`x-default|${BASE_URL}${profilePath('it', slug)}`] : []),
        ];

        for (const { locale, bodyHtml, indexable, liveProfile, eocCopy, eocIdentity, listed, liveActive, hasReportedPay } of rendered) {
          const urlPath = profilePath(locale, slug);
          const canonicalUrl = `${BASE_URL}${urlPath}`;

          // Keep the ItemList aligned with the visible cards. JobPosting belongs
          // exclusively to each linked single-position detail page.
          const itemListElements = listed
            .map((job) => {
              // Same guard as the job cards (renderProfileBody): a job whose
              // slug is missing has no detail page — without this skip, jobUrl
              // would collapse to the bare BASE_URL and the linked page in the
              // ItemList would point at the homepage (reviewer 🔴, PR #4511).
              const detail = jobDetailPath(job, locale);
              if (!detail) return null;
              const posting = buildJobListEntry(job, { locale, url: `${BASE_URL}${detail}`, baseUrl: BASE_URL });
              return posting ?? null;
            })
            .filter((p): p is Record<string, unknown> => p !== null)
            .map((posting, idx) => ({ '@type': 'ListItem', position: idx + 1, item: posting }));
          const representativeJob = listed.find((job) => String(job.companyDomain || '').trim()) || listed[0];
          const organization = buildCompanyOrganization({
            company: eocIdentity?.company ?? liveProfile.name,
            companyKey: eocIdentity?.companyKey ?? liveProfile.companyKey,
            // The EOC slug is an attribution boundary, not proof of ownership.
            companyDomain: eocIdentity?.companyDomain
              ?? (slug === EOC_COMPANY_KEY || hasEocConflict ? undefined : representativeJob?.companyDomain),
          }, {
            locale,
            baseUrl: BASE_URL,
            fallbackUrl: `${BASE_URL}${profilePath('it', slug)}`,
            knownSlugs: knownEmployerProfileSlugs,
          });
          const headline = eocCopy?.heading ?? employerHeadline(locale, liveProfile.name);
          const jsonLdScripts = [breadcrumbLd(locale, slug, headline), inlineScriptJson({
            '@context': 'https://schema.org',
            ...organization,
          })];
          if (itemListElements.length > 0) {
            jsonLdScripts.push(inlineScriptJson({
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: headline,
              numberOfItems: itemListElements.length,
              itemListElement: itemListElements,
            }));
          }

          if (!indexable) thinDowngraded++;

          // Employer profiles keep only the page-level multiplex. The shared
          // job-list in-feed cadence is for list surfaces; leaving it enabled
          // here would add four ungated static slots before this helper can
          // enforce the content/slot ratio on the final multiplex.
          const bodyWithAd = `${bodyHtml}${endOfContentMultiplexHtml({ indexable, contentHtml: bodyHtml })}`;

          // Budget-aware cascade — see employerTitleCandidates() and the
          // search-intent block comment at the top of this file for the GSC
          // numbers behind the wording and for why <title> is brand-first
          // while <h1> is phrase-first.
          const titleCandidates = employerTitleCandidates(locale, liveProfile.name, hasReportedPay);
          const eocMetaCopy = eocCopy ?? (liveActive === 0 && emptyEocProfile ? EOC_PROFILE_COPY[locale] : undefined);
          const hasListedJobs = itemListElements.length > 0;
          // «Stipendi stimati» is a promise about this page: made only when a listed card shows an estimate.
          const showsSalaryEstimate = bodyHtml.includes(SALARY_ESTIMATE_SUFFIX[locale]);
          const title = eocMetaCopy
            ? normalizeShellTitle(!hasListedJobs ? eocMetaCopy.titleWithoutJobs : showsSalaryEstimate ? eocMetaCopy.title : eocMetaCopy.titleWithoutPay)
            : composePlaceTitle(titleCandidates, TITLE_MAX_CHARS, (s) => esc(s).length);
          if (!metadataOnlySlugs) {
            const html = buildSeoPageHtml({
              locale,
              title,
              description: eocMetaCopy
                ? !hasListedJobs ? eocMetaCopy.descriptionWithoutJobs : showsSalaryEstimate ? eocMetaCopy.description : eocMetaCopy.descriptionWithoutPay
                : employerProfileMetaDescription(liveProfile, locale, hasReportedPay),
              canonicalUrl,
              robots: indexable ? 'index,follow' : 'noindex,follow',
              extraHeadHtml: indexable ? undefined : EMPLOYER_PROFILE_NOINDEX_MARKER,
              ogType: 'website',
              ogLocale: OG_LOCALE[locale],
              hreflangHtml,
              jsonLdScripts,
              bodyHtml: bodyWithAd,
              distDir,
              skipMainWrap: true,
            });

            collector.add(np.join(distDir, urlPath, 'index.html'), html);
            collector.add(np.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
            profilePages++;
          }

          // Publish identity for every rendered locale, not only indexable
          // ones. A locale shard may legitimately render a noindex profile;
          // the hub CTA must still receive the same dominant companyKey rather
          // than falling back because this one locale missed the indexability
          // floor. Consumers that need a crawlable destination filter on
          // `indexable` explicitly.
          emittedProfiles.push({
            locale,
            path: urlPath,
            label: eocIdentity?.company ?? liveProfile.name,
            title,
            indexable,
            activeJobs: liveActive,
            companyKey: eocIdentity?.companyKey ?? liveProfile.companyKey ?? null,
            ...(eocIdentity ? { attestedEocIdentity: true } : {}),
          });

          // Every indexable locale is its own <url>: an alternate that is never
          // listed as a <loc> is not discovered from the sitemap, and
          // sitemapAliasPlugin strips the whole group as non-reciprocal.
          if (indexable) {
            sitemapEntries.push({ canonical: urlPath, alternates });
          }
          if (locale === 'it') employerJobCounts.set(slug, liveActive);
        }
      }

      if (metadataOnlySlugs) {
        releaseJobsJson(rootDir);
        resolveEmployerProfilesFlushed(emittedProfiles);
        return;
      }

      const belowFloorByLocale = new Map<string, Partial<Record<Locale, BelowFloorRecord>>>();
      for (const rec of belowFloor) {
        const group = bySlug.get(rec.slug) || [];
        const localizedRecords: Partial<Record<Locale, BelowFloorRecord>> = {};
        for (const locale of LOCALES) {
          const facts = deriveEmployerProfileFacts(rec.slug, selectProfileLocaleInventory(group, locale), {
            salarySummary: reportedSalarySummary,
          });
          localizedRecords[locale] = {
            slug: rec.slug,
            name: facts.name,
            activeJobs: facts.activeJobs,
            sector: facts.sector,
            canton: facts.cantons[0]?.name ?? rec.canton,
          };
        }
        belowFloorByLocale.set(rec.slug, localizedRecords);
      }

      // ── Release the jobs corpus: this loop was its last reader ─────────────
      //
      // Everything below this point (the below-floor bridge loop, the
      // job-counts JSON, the sitemap, the flush) works off `belowFloor` /
      // `employerJobCounts` / `sitemapEntries` — none of them touches a
      // CorpusJob. `bySlug` and the `data/jobs.json` parse behind it are dead
      // state from here on, and the shared loader's module-level cache would
      // otherwise keep them live for the REST of the build.
      //
      // WHY THAT MATTERS HERE SPECIFICALLY, AND ONLY SINCE #5330. This plugin
      // moved ahead of `jobsSeoPagesPlugin` in vite.config.ts because
      // the opt-in sequential profile lets a build signal travel only FORWARD
      // through the plugin array — registered after its consumer,
      // `employerProfilesFlushed` never settled and the build exited 0 having
      // emitted nothing past the await. That move is correct and must
      // not be undone. Its side effect is that the plugin now hands over to the
      // build's memory peak: `jobsSeoPagesPlugin` parses `data/jobs.json` with
      // its own `readFileSync` and never reads this cache, so both copies were
      // live at once. Measured on run 31219771845 (OOM, exit 134) vs the last
      // green run 31190526028, same milestones:
      //
      //   [profile-mem] og-pages                 heapUsed 3822 MB   ← post-GC
      //   [profile-mem] employer-profile-pages   heapUsed 4367 MB   ← +545 MB
      //   [mem] jobsSeoPages: after company-landing  8719 vs 8200 MB (+519)
      //   [mem] jobsSeoPages: after city-hubs        8015 vs 7488 MB (+527)
      //   [mem] jobsSeoPages: after sector-hubs      8200 vs 7673 MB (+527)
      //
      // A flat offset already present at the peak plugin's FIRST milestone —
      // i.e. carried in, not generated there — on a build whose RSS was already
      // 11.6 GB of the runner's 16.
      //
      // Same shape, same remedy as `expiredSoftLandingCache.clear()` +
      // forced GC inside jobsSeoPagesPlugin: drop the last reference, then make
      // V8 hand the pages back to the OS instead of waiting for an idle
      // scavenge. `logBuildMem` performs that GC as part of taking the
      // measurement (build:ci runs with --expose-gc; it no-ops without), so the
      // two lines below ARE the release — and they leave the before/after in
      // the CI log for whoever investigates the next OOM.
      //
      // The corpus is NOT gone for the build: `healthFacilitiesPlugin`,
      // `legacyRedirectsPlugin` and `jobOrphanBridgePlugin` all still call
      // `loadJobsJson` further down the array. The first of them re-reads the
      // 329 MB file once (~5 s) and repopulates the cache for the others, at a
      // point where the peak is long behind. That restores exactly the residency
      // profile the last GREEN build had from `healthFacilitiesPlugin` onward.
      logBuildMem('employerProfilePages: before corpus release', collector);
      bySlug.clear();
      releaseJobsJson(rootDir);
      logBuildMem('employerProfilePages: after corpus release', collector);

      for (const rec of belowFloor) {
        const slug = rec.slug;
        if (!slug) continue;
        for (const locale of LOCALES) {
          const localeRecord = belowFloorByLocale.get(slug)?.[locale] ?? rec;
          if (locale === 'it') employerJobCounts.set(slug, localeRecord.activeJobs);
          const hreflangHtml = hreflangFor(slug);
          const urlPath = profilePath(locale, slug);
          const canonicalUrl = `${BASE_URL}${urlPath}`;
          const bodyHtml = emitEmployerBelowFloorBridge(localeRecord, locale);
          const html = buildSeoPageHtml({
            locale,
            // Same brand-first cascade as the full page. The bridge is
            // noindex, so this is a browser-tab / share-preview string rather
            // than a SERP one — but it went through no length budget at all
            // before, and a 90-char legal name is exactly what
            // audit:title-length flags. Its <h1> is the bare company name
            // (emitEmployerBelowFloorBridge), so `{name}: {phrase}` can't
            // collide with it either.
            title: composePlaceTitle(
              employerTitleCandidates(locale, localeRecord.name),
              TITLE_MAX_CHARS,
              (s) => esc(s).length,
            ),
            description: `${localeRecord.name} — ${localeRecord.activeJobs} ${OPEN_ROLES_LABEL[locale].toLowerCase()}.`,
            canonicalUrl,
            robots: 'noindex,follow',
            extraHeadHtml: EMPLOYER_PROFILE_NOINDEX_MARKER,
            ogType: 'website',
            ogLocale: OG_LOCALE[locale],
            hreflangHtml,
            jsonLdScripts: [breadcrumbLd(locale, slug, employerHeadline(locale, localeRecord.name))],
            bodyHtml,
            distDir,
            skipMainWrap: true,
          });
          collector.add(np.join(distDir, urlPath, 'index.html'), html);
          collector.add(np.join(distDir, urlPath.replace(/\/+$/, '') + '.html'), html);
          bridgePages++;
        }
      }

      // Slim slug → active-jobs map for /aziende-seguite/ (#5012).
      //
      // The page lists the employers a user follows and, per the issue, how many
      // openings each has right now. It stores only the slug, and the full
      // dataset it would otherwise need (data/employer-profiles.json, 443 KB) is
      // build input, not a published artifact — shipping it to the CDN for one
      // private page would be wildly out of proportion. This is the two fields
      // that page actually reads, ~20 KB for the whole corpus, written into the
      // same `dist/data/` prefix deploy-it-pages-prep.sh already syncs to R2
      // with `max-age=600`.
      //
      // Only slugs that GOT a page are included: a count linking to a 404 is
      // worse than no count. Below-floor employers are in — they have a bridge
      // page at the same URL — with their real (small) number, which is exactly
      // the signal a follower wants before deciding to unfollow.
      if (employerJobCounts.size > 0) {
        try {
          const counts: Record<string, number> = {};
          for (const [slug, n] of Array.from(employerJobCounts.entries()).sort()) counts[slug] = n;
          fs.mkdirSync(np.join(distDir, 'data'), { recursive: true });
          fs.writeFileSync(
            np.join(distDir, 'data', 'employer-job-counts.json'),
            JSON.stringify(counts),
            'utf-8',
          );
        } catch (err) {
          console.warn('\x1b[33m[employer-profile-pages]\x1b[0m job-counts write failed:', err);
        }
      }

      if (sitemapEntries.length > 0) {
        try {
          const urls = sitemapEntries
            .map(({ canonical, alternates }) => {
              const alts = alternates
                .map((a) => `    <xhtml:link rel="alternate" hreflang="${a.split('|')[0]}" href="${a.split('|').slice(1).join('|')}" />`)
                .join('\n');
              return `  <url>\n    <loc>${BASE_URL}${canonical}</loc>\n${alts}\n    <changefreq>weekly</changefreq>\n    <priority>0.6</priority>\n  </url>`;
            })
            .join('\n');
          const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
          fs.writeFileSync(np.join(distDir, 'sitemap-employer-profiles.xml'), xml, 'utf-8');
        } catch (err) {
          console.warn('\x1b[33m[employer-profile-pages]\x1b[0m sitemap write failed:', err);
        }
      }

      const written = await collector.flush();
      console.log(
        `\x1b[36m[employer-profile-pages]\x1b[0m ${profiles.length} profiles + ${belowFloor.length} below-floor ` +
        `(live gap-fill: +${livePromotedFromBelowFloor} promoted, +${liveDiscoveredProfiles} profiles, +${liveDiscoveredBridges} bridges) → ` +
        `${profilePages} profile pages (${thinDowngraded} noindex-thin) + ${bridgePages} bridge pages ` +
        `— flushed ${written} files.`,
      );
      // Printed even at 0, and 0 is the expected reading until the weekly
      // producer commits the demand table: a silent demand gate is one nobody
      // can tell apart from a broken one.
      console.log(
        `\x1b[36m[employer-profile-pages]\x1b[0m demand signal: ${demandBackedSlugs.size} employers above the bar, ` +
        `${heldByDemand} profile(s) held indexable below MIN_ACTIVE_JOBS.`,
      );
      resolveEmployerProfilesFlushed(emittedProfiles);
    },
  };
}
