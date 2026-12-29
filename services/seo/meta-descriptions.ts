/**
 * SEO meta description templates for job-board listing pages (F3a — Job
 * Page CTR Optimization).
 *
 * Returns descriptions in the 140-150 visible-character range that Google
 * uses to render SERP snippets. Each description includes:
 *
 *   1. keyword match (primary query e.g. "offerte di lavoro in Ticino")
 *   2. emotional hook ("Scopri", "Cerca tra", "Candidati oggi", "nuove")
 *   3. specific dynamic number (live count from `data/jobs.json`)
 *   4. complete CTA: reading is open, signing in to apply is free
 *
 * All outputs are validated at 140-150 code-points (see
 * {@link isValidMetaLength}). Helpers auto-pad with a generic qualifier
 * when a combination falls below 140, and trim descriptive text on word
 * boundaries while reserving the complete CTA inside the 150-char budget.
 *
 * Visible length is measured via `[...s].length` (code points) because
 * Google counts visible characters, not UTF-16 code units.
 */

import { cantonAtPhrase, cantonPlacePhrase } from '../cantonList';
import type { JobPageLocale } from './job-board-titles';
import { jobNoun } from './singleJobCopy';
import { cityAtPhrase, cityNamesItsCanton } from '../../build-plugins/shared/cityPhrases';
import { peelDanglingClauseTail } from '../../build-plugins/shared/clauseTail.mjs';

/** Minimum visible meta-description length (Google SERP floor). */
export const META_MIN_CHARS = 140;
/** Maximum visible meta-description length (Google SERP ceiling). */
export const META_MAX_CHARS = 150;

export function visibleLength(s: string): number {
  return [...s].length;
}

export function isValidMetaLength(s: string): boolean {
  const n = visibleLength(s);
  return n >= META_MIN_CHARS && n <= META_MAX_CHARS;
}

function safeCount(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Pad the description by appending the given qualifier until it hits
 * META_MIN_CHARS, without exceeding META_MAX_CHARS.
 */
function padToMin(desc: string, qualifier: string): string {
  let out = desc;
  const candidate = `${out} ${qualifier}`;
  if (visibleLength(out) < META_MIN_CHARS && visibleLength(candidate) <= META_MAX_CHARS) {
    out = candidate;
  }
  return out;
}

/**
 * Trim the description on a word boundary so its visible length lands
 * ≤ META_MAX_CHARS. Keeps trailing punctuation cleaner.
 */
function trimToMax(desc: string): string {
  if (visibleLength(desc) <= META_MAX_CHARS) return desc;
  const chars = [...desc];
  chars.length = META_MAX_CHARS;
  let trimmed = chars.join('');
  const lastSpace = trimmed.lastIndexOf(' ');
  if (lastSpace > META_MIN_CHARS - 10) trimmed = trimmed.slice(0, lastSpace);
  // A word-boundary cut still lands mid-CLAUSE: without this peel the snippet
  // ends on a preposition and the terminal stop below just freezes it in place
  // ("…requisiti e costi con B, C e."). Shared peel — see clauseTail.mjs.
  trimmed = peelDanglingClauseTail(trimmed);
  // Ensure final punctuation
  if (!/[.!?]$/.test(trimmed)) trimmed = `${trimmed.replace(/[,;:—–-]\s*$/, '')}.`;
  return trimmed;
}

function finalize(desc: string, qualifier: string): string {
  let out = padToMin(desc, qualifier);
  out = trimToMax(out);
  return out;
}

/**
 * Public wrapper over the internal pad-to-min / trim-to-max pipeline so other
 * SEO emitters (e.g. the thin canton sub-hubs in
 * `build-plugins/seoHubsPlugin.ts`) can produce 140-150 char descriptions
 * without duplicating the length logic. `base` is the keyword-rich sentence;
 * `qualifier` is a short clause appended only when `base` falls below 140.
 */
export function finalizeMeta(base: string, qualifier: string): string {
  return finalize(base, qualifier);
}

// Stessa promessa, formule diverse: una coda identica su decine di hub si legge
// come testo generato in serie. La scelta dipende dalla frase, quindi è stabile.
export const JOB_HUB_CTA: Record<JobPageLocale, readonly string[]> = {
  it: [
    'Leggi gli annunci; accesso gratuito per candidarti.',
    'Consulta le offerte; accesso gratuito per candidarti.',
    'Annunci da consultare; accesso gratuito per candidarti.',
  ],
  en: [
    'Read listings freely; free sign-in to apply.',
    'Browse the roles; apply with a free sign-in.',
    'Open listings to read; free sign-in when you apply.',
  ],
  de: [
    'Anzeigen frei lesen; kostenlose Anmeldung zur Bewerbung.',
    'Stellen ansehen; Bewerbung mit kostenloser Anmeldung.',
    'Offene Anzeigen; für die Bewerbung kostenlos anmelden.',
  ],
  fr: [
    'Annonces en accès libre ; connexion gratuite pour postuler.',
    'Consultez les offres ; connexion gratuite pour postuler.',
    'Offres à consulter ; postulez avec une connexion gratuite.',
  ],
};

function pickJobHubCta(base: string, locale: JobPageLocale): string {
  const variants = JOB_HUB_CTA[locale];
  let hash = 0;
  for (const char of base) hash = (hash * 31 + char.codePointAt(0)!) % 9973;
  return variants[hash % variants.length];
}

/**
 * Reserve the complete reading/sign-in CTA before shortening sector prose.
 * `isEmpty`: the page has no job of its own, so nothing says that its ads are
 * updated, not even to reach the usual length.
 */
function finalizeJobHubMeta(base: string, locale: JobPageLocale, isEmpty = false): string {
  const cta = pickJobHubCta(base, locale);
  const qualifier = {
    it: 'Annunci aggiornati.',
    en: 'Explore open roles.',
    de: 'Stellen entdecken.',
    fr: 'Offres actualisées.',
  }[locale];
  const prefixBudget = META_MAX_CHARS - visibleLength(cta) - 1;
  let prefix = base.trim();
  if (visibleLength(prefix) > prefixBudget) {
    let clipped = [...prefix].slice(0, prefixBudget - 1).join('');
    const space = clipped.lastIndexOf(' ');
    if (space > 0) clipped = clipped.slice(0, space);
    prefix = `${peelDanglingClauseTail(clipped).replace(/[.,;:—–-]\s*$/, '')}.`;
  }
  if (isEmpty) return `${prefix} ${cta}`;
  if (visibleLength(`${prefix} ${cta}`) < META_MIN_CHARS) {
    const padded = `${prefix} ${qualifier}`;
    if (visibleLength(`${padded} ${cta}`) <= META_MAX_CHARS) prefix = padded;
  }
  const description = `${prefix} ${cta}`;
  if (visibleLength(description) < META_MIN_CHARS) {
    const freshness = { it: 'Oggi.', en: 'Today.', de: 'Heute.', fr: 'À jour.' }[locale];
    if (visibleLength(`${prefix} ${freshness} ${cta}`) <= META_MAX_CHARS) {
      prefix = `${prefix} ${freshness}`;
    }
  }
  return `${prefix} ${cta}`;
}

// ────────────────────────────────────────────────────────────────
// Listing hub (home)
// ────────────────────────────────────────────────────────────────

interface ListingHubArgs {
  locale: JobPageLocale;
  count: number;
}

export function buildListingHubMeta({ locale, count }: ListingHubArgs): string {
  const n = safeCount(count);
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Scopri ${n} offerte di lavoro in Ticino e consulta sede, requisiti e modalità di candidatura.`
        : `Scopri le offerte di lavoro in Ticino e consulta sede, requisiti e modalità di candidatura.`;
      break;
    case 'en':
      base = n > 0
        ? `Discover ${n} jobs in Ticino, Switzerland with locations, job requirements and application details.`
        : `Discover jobs in Ticino, Switzerland with locations, job requirements and application details.`;
      break;
    case 'de':
      base = n > 0
        ? `Entdecke ${n} Stellenangebote im Tessin mit Angaben zu Arbeitsort, Aufgaben und Bewerbung.`
        : `Entdecke Stellenangebote im Tessin mit Angaben zu Arbeitsort, Aufgaben und Bewerbung.`;
      break;
    case 'fr':
      base = n > 0
        ? `Découvrez ${n} offres d'emploi au Tessin avec le lieu de travail et les critères du poste.`
        : `Découvrez les offres d'emploi au Tessin avec le lieu de travail et les critères du poste.`;
      break;
  }
  return finalizeJobHubMeta(base, locale);
}

// ────────────────────────────────────────────────────────────────
// Per-city hub
// ────────────────────────────────────────────────────────────────

interface CityHubArgs {
  locale: JobPageLocale;
  cityDisplay: string;
  count: number;
  /** Localized canton name («Zurigo»). Omitted by the Ticino hubs. */
  cantonDisplay?: string;
  /** Fields with the most jobs in town. The text names no others, and none when there is no list. */
  fields?: readonly string[];
}

/**
 * What every listing shows, for a town without a list of fields, longest first:
 * the steps are short enough for the description to reach its usual length
 * without a filler.
 */
const CITY_HUB_DETAILS: Record<JobPageLocale, readonly string[]> = {
  it: [
    'con datore, sede, requisiti e data di pubblicazione', 'con sede, requisiti e data di pubblicazione', 'con datore, sede, requisiti e data',
    'con datore, sede e requisiti', 'con sede, requisiti e data', 'con sede e requisiti', 'con datore e sede', 'con sede e data', 'con sede',
  ],
  en: [
    'with employer, workplace, requirements and posting date', 'with workplace, requirements and posting date',
    'with employer, workplace and requirements', 'with workplace, requirements and date', 'with employer, workplace and date',
    'with workplace and requirements', 'with employer and workplace', 'with workplace and date', 'with place and date', 'with workplace', 'with date',
  ],
  de: [
    'mit Arbeitgeber, Arbeitsort, Anforderungen und Datum', 'mit Arbeitgeber, Ort, Anforderungen und Datum', 'mit Arbeitsort, Anforderungen und Datum',
    'mit Arbeitsort und Anforderungen', 'mit Arbeitsort und Datum', 'mit Ort und Datum', 'mit Arbeitsort', 'mit Ort',
  ],
  fr: [
    'avec employeur, lieu, critères et date de publication', 'avec lieu, critères et date de publication', 'avec employeur, lieu, critères et date',
    'avec employeur, lieu et critères', 'avec lieu, critères et date', 'avec employeur et lieu', 'avec lieu et critères', 'avec lieu et date', 'avec lieu',
  ],
};

export function buildCityHubMeta({ fields = [], ...args }: CityHubArgs): string {
  const { locale } = args;
  const isEmpty = safeCount(args.count) === 0;
  /** The description with this ending, or '' when it does not fit whole: a cut would leave half a trade name. */
  const describe = (ending: string): string => {
    const base = cityHubMetaBase(args, ending);
    const description = finalizeJobHubMeta(base, locale, isEmpty);
    return description.startsWith(base) ? description : '';
  };
  for (let shown = isEmpty ? 0 : fields.length; shown > 0; shown -= 1) {
    const description = describe(`${locale === 'fr' ? ' ' : ''}: ${fields.slice(0, shown).join(', ')}`);
    if (description) return description;
  }
  const plain = CITY_HUB_DETAILS[locale].map((details) => describe(`, ${details}`)).filter(Boolean);
  return plain.find(isValidMetaLength)
    ?? [...plain, finalizeJobHubMeta(cityHubMetaBase(args, ''), locale, isEmpty)].sort((a, b) => visibleLength(b) - visibleLength(a))[0];
}

function cityHubMetaBase({ locale, cityDisplay, count, cantonDisplay }: Omit<CityHubArgs, 'fields'>, ending: string): string {
  const n = safeCount(count);
  // Town names repeat across cantons (Lengnau, Roggwil): the canton tells them
  // apart. A town named like its canton does not need it.
  const canton = cantonDisplay && !cityNamesItsCanton(cityDisplay, cantonDisplay) ? cantonDisplay : '';
  const region = cantonDisplay ? canton : (locale === 'it' ? '' : locale === 'en' ? 'Ticino' : 'Tessin');
  const at = cityAtPhrase(cityDisplay, locale);
  // The page of a town without jobs lists those of its canton. Without a canton
  // the count is not known yet (the app while it loads): the text only says what
  // the page is for.
  switch (locale) {
    case 'it': {
      const place = `${at}${region ? ` (Canton ${region})` : ''}`;
      if (n === 0) return `Lavoro ${place}: gli annunci più recenti${cantonDisplay ? ' del cantone' : ''}${ending}.`;
      return `${n === 1 ? 'Leggi l’unica offerta' : `Cerca tra ${n} offerte`} di lavoro ${place} ${n === 1 ? 'aggiornata' : 'aggiornate'} oggi${ending}.`;
    }
    case 'en': {
      const place = `${at},${region ? ` ${region}` : ''} Switzerland`;
      if (n === 0) return `Jobs ${place}: the newest openings${cantonDisplay ? ' in the canton' : ''}${ending}.`;
      return `Browse ${n} ${n === 1 ? 'job' : 'jobs'} ${place} — updated today${ending}.`;
    }
    case 'de': {
      const place = `${at}${region ? `, ${region}` : ''}`;
      if (n === 0) return `Jobs ${place}: die neuesten Stellen${cantonDisplay ? ' im Kanton' : ''}${ending}.`;
      return `Durchsuche ${n} ${n === 1 ? 'Stellenangebot' : 'Stellenangebote'} ${place} — täglich aktualisiert${ending}.`;
    }
    case 'fr':
    default: {
      const place = `${at}${region ? `, ${region}` : ''}`;
      if (n === 0) return `Emploi ${place} : les annonces les plus récentes${cantonDisplay ? ' du canton' : ''}${ending}.`;
      return `Parcourez ${n} ${n === 1 ? "offre d'emploi" : "offres d'emploi"} ${place} ${n === 1 ? 'mise' : 'mises'} à jour aujourd'hui${ending}.`;
    }
  }
}

// ────────────────────────────────────────────────────────────────
// Per-canton hub (cathedral canton landing /cerca-lavoro-<canton>/)
// ────────────────────────────────────────────────────────────────

interface CantonHubArgs {
  locale: JobPageLocale;
  /** Already-localized canton (or country) display name, e.g. "Argovia". */
  cantonDisplay: string;
  count: number;
  /**
   * True for the Switzerland-wide aggregator (`/cerca-lavoro-svizzera/`),
   * where `cantonDisplay` is the country name. Drops the ", Switzerland"
   * region suffix so the snippet doesn't read "Switzerland, Switzerland".
   */
  isAggregate?: boolean;
}

/**
 * 140-150 char meta description for the per-canton job-board landing pages
 * emitted by jobsSeoPagesPlugin. These previously shipped a ~50-char thin
 * lede ("Pagina indice del job board per il cantone X.") that GSC flagged as
 * "Description too short" (issue #2996). Mirrors {@link buildCityHubMeta}:
 * keyword + canton + live count + concrete CTA, validated by `finalizeJobHubMeta`.
 */
export function buildCantonHubMeta({ locale, cantonDisplay, count, isAggregate }: CantonHubArgs): string {
  const n = safeCount(count);
  const place = cantonDisplay;
  // Region suffix: cantons get ", <country>"; the aggregator already names
  // the country, so it stays bare.
  const region = isAggregate
    ? { en: place, de: place, fr: place }
    : { en: `${place}, Switzerland`, de: `${place}, Schweiz`, fr: `${place}, Suisse` };
  // German and French need the preposition that goes with the name («in der
  // Schweiz», «à Schaffhouse»), not a bare «in»/«en».
  const dePlace = `${cantonPlacePhrase(place, 'de')}${isAggregate ? '' : ', Schweiz'}`;
  const frPlace = `${cantonAtPhrase(place, 'fr')}${isAggregate ? '' : ', Suisse'}`;
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Cerca lavoro ${cantonPlacePhrase(place, 'it')}: ${n} offerte aggiornate ogni giorno per frontalieri e residenti.`
        : `Cerca lavoro ${cantonPlacePhrase(place, 'it')}: offerte aggiornate ogni giorno per frontalieri e residenti.`;
      break;
    case 'en':
      base = n > 0
        ? `Find ${n} jobs in ${region.en} updated daily: healthcare, banking, offices, retail, engineering.`
        : `Find jobs in ${region.en} updated daily: healthcare, banking, offices, retail, engineering.`;
      break;
    case 'de':
      base = n > 0
        ? `${n} Stellenangebote ${dePlace}, täglich aktualisiert: Pflege, Banken, Büros, Handel, Technik.`
        : `Stellenangebote ${dePlace}, täglich aktualisiert: Pflege, Banken, Büros, Handel, Technik.`;
      break;
    case 'fr':
    default:
      base = n > 0
        ? `${n} offres d'emploi ${frPlace} mises à jour chaque jour : santé, banques, bureaux, commerce, technique.`
        : `Offres d'emploi ${frPlace} mises à jour chaque jour : santé, banques, bureaux, commerce, technique.`;
      break;
  }
  return finalizeJobHubMeta(base, locale);
}

// ────────────────────────────────────────────────────────────────
// Per-role hub (sector / role landing)
// ────────────────────────────────────────────────────────────────

interface RoleHubArgs {
  locale: JobPageLocale;
  roleDisplay: string;
  count: number;
}

export function buildRoleHubMeta({ locale, roleDisplay, count }: RoleHubArgs): string {
  const n = safeCount(count);
  const role = roleDisplay.toLowerCase();
  const roleC = roleDisplay;
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `Scopri ${n} offerte ${role} in Ticino aggiornate oggi. Aziende che assumono: EOC, cliniche, case anziani, privati.`
        : `Scopri le offerte ${role} in Ticino aggiornate ogni giorno da EOC, cliniche e case anziani.`;
      break;
    case 'en':
      base = n > 0
        ? `Discover ${n} ${role} jobs in Ticino, Switzerland updated today. Hiring employers: EOC, clinics, care homes, private.`
        : `Discover ${role} jobs in Ticino, Switzerland updated daily. Hiring employers: EOC, clinics, care homes, private firms.`;
      break;
    case 'de':
      base = n > 0
        ? `Entdecke ${n} ${roleC}-Stellen im Tessin, heute aktualisiert. Einstellende Arbeitgeber: EOC, Kliniken, Altersheime.`
        : `Entdecke ${roleC}-Stellen im Tessin, täglich aktualisiert. Einstellende Arbeitgeber: EOC, Kliniken, Altersheime.`;
      break;
    case 'fr':
      base = n > 0
        ? `Découvrez ${n} offres ${role} au Tessin, mises à jour aujourd'hui. Recruteurs : EOC, cliniques, EMS, entreprises privées.`
        : `Découvrez les offres ${role} au Tessin, mises à jour chaque jour. Recruteurs : EOC, cliniques, EMS.`;
      break;
  }
  return finalizeJobHubMeta(base, locale);
}

// ────────────────────────────────────────────────────────────────
// Employer hub
// ────────────────────────────────────────────────────────────────

/** What every listing of an employer shows, longest first (the employer itself goes without saying). */
const EMPLOYER_HUB_DETAILS: Record<JobPageLocale, readonly string[]> = {
  it: ['con sede, contratto, requisiti e data di pubblicazione', 'con sede, requisiti e data di pubblicazione', 'con sede, contratto, requisiti e data', 'con sede, contratto e requisiti', 'con sede, requisiti e data', 'con sede e requisiti', 'con sede e data', 'con sede'],
  en: ['with workplace, contract, requirements and posting date', 'with workplace, requirements and posting date', 'with workplace, contract and requirements', 'with workplace, requirements and date', 'with workplace and requirements', 'with workplace and date', 'with workplace', 'with date'],
  de: ['mit Arbeitsort, Vertrag, Anforderungen und Datum', 'mit Arbeitsort, Anforderungen und Datum', 'mit Arbeitsort und Anforderungen', 'mit Ort und Anforderungen', 'mit Arbeitsort und Datum', 'mit Ort und Datum', 'mit Arbeitsort', 'mit Ort'],
  fr: ['avec lieu, contrat, critères et date de publication', 'avec lieu, critères et date de publication', 'avec lieu, contrat, critères et date', 'avec lieu, contrat et critères', 'avec lieu, critères et date', 'avec lieu et critères', 'avec lieu et date', 'avec lieu'],
};

interface EmployerHubArgs {
  locale: JobPageLocale;
  companyDisplay: string;
  count: number;
}

/**
 * What the hub shows for the employer. It names no field of work: the caller
 * only knows the count, and «sanità, commercio» on a bank's page is made up.
 */
export function buildEmployerHubMeta({ locale, companyDisplay: co, count }: EmployerHubArgs): string {
  const n = safeCount(count);
  const subject = n === 0
    ? {
        it: `Lavorare da ${co} in Ticino: gli annunci del datore`,
        en: `Work at ${co} in Ticino, Switzerland: the employer's job listings`,
        de: `Arbeiten bei ${co} im Tessin: die Stellenanzeigen des Arbeitgebers`,
        fr: `Travailler chez ${co} au Tessin : les annonces de l'employeur`,
      }[locale]
    : {
        it: `Lavora con ${co} in Ticino: ${n} ${jobNoun('posizioni aperte', n, 'it')} oggi`,
        en: `Work with ${co} in Ticino, Switzerland: ${n} ${jobNoun('open roles', n, 'en')} today`,
        de: `Arbeite bei ${co} im Tessin: heute ${n} ${jobNoun('offene Stellen', n, 'de')}`,
        fr: `Travaillez chez ${co} au Tessin : ${n} ${jobNoun('postes ouverts', n, 'fr')} aujourd'hui`,
      }[locale];
  // Every step says something the listings really show; the first that lands in
  // the usual length wins, and a name too long for all of them gets the cut.
  const whole = [...EMPLOYER_HUB_DETAILS[locale].map((details) => `, ${details}`), '']
    .map((ending) => `${subject}${ending}.`)
    .map((base) => [base, finalizeJobHubMeta(base, locale, n === 0)] as const)
    .filter(([base, description]) => description.startsWith(base))
    .map(([, description]) => description);
  return whole.find(isValidMetaLength)
    ?? whole.sort((a, b) => visibleLength(b) - visibleLength(a))[0]
    ?? finalizeJobHubMeta(`${subject}.`, locale, n === 0);
}

// ────────────────────────────────────────────────────────────────
// Recency hub
// ────────────────────────────────────────────────────────────────

interface RecencyHubArgs {
  locale: JobPageLocale;
  days: number;
  count: number;
  /** Current year. Defaults to `new Date().getUTCFullYear()`. Injected so the
   *  description always surfaces the year (SEO signal + test contract). */
  year?: number;
}

export function buildRecencyHubMeta({ locale, days, count, year }: RecencyHubArgs): string {
  const n = safeCount(count);
  const d = Math.max(1, Math.floor(days));
  const y = year ?? new Date().getUTCFullYear();
  // Mirror the title module: "since yesterday" idioms for d=1, "last N days"
  // idioms for d>=2. This keeps the description aligned with the title which
  // Google uses as a coherence signal.
  const windowLabel: Record<JobPageLocale, string> = d === 1
    ? { it: 'da ieri', en: 'since yesterday', de: 'seit gestern', fr: 'depuis hier' }
    : {
        it: `degli ultimi ${d} giorni`,
        en: `from the last ${d} days`,
        de: `der letzten ${d} Tage`,
        fr: `des ${d} derniers jours`,
      };
  const w = windowLabel[locale];
  let base: string;
  switch (locale) {
    case 'it':
      base = n > 0
        ? `${n} nuove offerte di lavoro in Ticino ${w}, aggiornate oggi nel ${y}: sanità, banche, commercio.`
        : `Nuove offerte di lavoro in Ticino ${w}, aggiornate ogni giorno nel ${y}: sanità, banche, commercio.`;
      break;
    case 'en':
      base = n > 0
        ? `${n} new jobs in Ticino, Switzerland ${w}, updated today in ${y}: healthcare, banking, retail, offices.`
        : `New jobs in Ticino, Switzerland ${w}, updated daily in ${y}: healthcare, banking, retail, offices.`;
      break;
    case 'de':
      base = n > 0
        ? `${n} neue Stellen im Tessin, Schweiz ${w}, heute im ${y} aktualisiert: Pflege, Banken, Handel, Büros.`
        : `Neue Stellen im Tessin, Schweiz ${w}, täglich im ${y} aktualisiert: Pflege, Banken, Handel, Büros.`;
      break;
    case 'fr':
      base = n > 0
        ? `${n} nouvelles offres d'emploi au Tessin Suisse ${w}, à jour en ${y} : santé, banques, commerce, bureaux.`
        : `Nouvelles offres d'emploi au Tessin Suisse ${w}, mises à jour en ${y} : santé, banques, commerce, bureaux.`;
      break;
  }
  return finalizeJobHubMeta(base, locale);
}
