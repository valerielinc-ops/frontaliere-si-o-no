/**
 * The short answer at the top of a job hub (Ticino, a canton, a town): how many
 * jobs are open, how many appeared in the last 7 days, which fields and which
 * employers have the most. Every number is counted on the jobs of that hub, so
 * no two hubs say the same thing, and a fact the jobs do not support is left
 * out instead of being filled in. The date is the one of the newest job, never
 * the build day: a page whose jobs did not change keeps its bytes
 * (tests/seo/job-section-build-clock-bytes.test.ts).
 */
import { hubShownPostingMs } from './hubLatestOrder';
import { escHtml } from './htmlEscape';
import { formatPostingDay, postingCalendarDay } from './jobPostedDate';
import { latestReportedPostingDay } from './latestPostingDate';

export type HubAnswerLocale = 'it' | 'en' | 'de' | 'fr';

export interface HubAnswerItem {
  label: string;
  count: number;
  href?: string;
}

type HubAnswerNumbers = Pick<HubJobFacts, 'active' | 'recent' | 'newest' | 'newerUndated'>;

export interface HubJobFacts {
  active: number;
  /** Jobs whose shown posting date falls in the last 7 days. */
  recent: number;
  /** Day (YYYY-MM-DD) of the newest reported posting date, as in the page kicker. */
  newest: string | null;
  /**
   * A card shows a later day than `newest`: the day a job without a reported
   * date was first seen. The sentence then says which date it means.
   */
  newerUndated?: boolean;
  /** Fields with at least two jobs, most jobs first. */
  sectors: Array<{ key: string; count: number }>;
  /** Employers with at least two jobs, most jobs first. `id` is the slug of the employer page. */
  employers: Array<{ id: string; name: string; count: number }>;
}

const RECENT_DAYS = 7;
const DAY_MS = 86_400_000;
const TOP = 3;
/** One job does not make a field or an employer stand out. */
const MIN_COUNT = 2;

function top<T extends { count: number }>(counts: Map<string, T>): T[] {
  return [...counts.entries()]
    .filter(([, entry]) => entry.count >= MIN_COUNT)
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, TOP)
    .map(([, entry]) => entry);
}

type HubAnswerJob = Parameters<typeof hubShownPostingMs>[0] & { company?: unknown };

export function summarizeHubJobs<T extends HubAnswerJob>(jobs: readonly T[], { fieldsOf, employerIdOf, now = new Date() }: {
  /** Every field the job is listed under, so a count equals the one of the field's own page. */
  fieldsOf: (job: T) => readonly string[];
  /** Slug that joins the spellings of one employer, '' when the job names none. */
  employerIdOf: (job: T) => string;
  now?: Date;
}): HubJobFacts {
  const since = now.getTime() - RECENT_DAYS * DAY_MS;
  const sectors = new Map<string, { key: string; count: number }>();
  const employers = new Map<string, { id: string; names: Map<string, number>; count: number }>();
  let recent = 0;
  for (const job of jobs) {
    if (hubShownPostingMs(job) >= since) recent += 1;
    for (const key of fieldsOf(job)) {
      const entry = sectors.get(key) ?? { key, count: 0 };
      entry.count += 1;
      sectors.set(key, entry);
    }
    const name = String(job.company ?? '').trim();
    const id = name && employerIdOf(job);
    if (!id) continue;
    const entry = employers.get(id) ?? { id, names: new Map<string, number>(), count: 0 };
    entry.count += 1;
    entry.names.set(name, (entry.names.get(name) ?? 0) + 1);
    employers.set(id, entry);
  }
  // A job without a reported date counts as recent by its first sighting: next to
  // it, an older reported date would contradict the count.
  const reported = latestReportedPostingDay(jobs);
  const newest = reported && recent > 0 && Date.parse(reported) + DAY_MS < since ? null : reported;
  const latestShown = jobs.reduce((latest, job) => Math.max(latest, hubShownPostingMs(job)), 0);
  const shownDay = latestShown ? postingCalendarDay(new Date(latestShown).toISOString()) : null;
  return {
    active: jobs.length,
    recent,
    newest,
    ...(newest && shownDay && shownDay > newest ? { newerUndated: true } : {}),
    sectors: top(sectors),
    // The spelling most of its jobs use.
    employers: top(employers).map(({ id, names, count }) => ({
      id, count, name: [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    })),
  };
}

const AND: Record<HubAnswerLocale, string> = { it: 'e', en: 'and', de: 'und', fr: 'et' };
const FIELDS: Record<HubAnswerLocale, string> = {
  it: 'Settori e mestieri con più annunci',
  en: 'Fields with the most listings',
  de: 'Bereiche mit den meisten Inseraten',
  fr: 'Domaines avec le plus d’annonces',
};
const EMPLOYERS: Record<HubAnswerLocale, string> = {
  it: 'Datori di lavoro con più annunci',
  en: 'Employers with the most listings',
  de: 'Arbeitgeber mit den meisten Inseraten',
  fr: 'Employeurs avec le plus d’annonces',
};

const formatCount = (n: number): string => n.toLocaleString('de-CH');
const capitalize = (phrase: string): string => phrase.charAt(0).toUpperCase() + phrase.slice(1);

function opening(locale: HubAnswerLocale, where: string, { active, recent, newest, newerUndated }: HubAnswerNumbers): string {
  const n = formatCount(active);
  const r = `<strong>${formatCount(recent)}</strong>`;
  const place = escHtml(where);
  const day = newest ? escHtml(formatPostingDay(newest, locale)) : '';
  switch (locale) {
    case 'it': {
      const elided = [1, 8, 11].includes(Number(newest?.slice(8)));
      if (active === 1) return `${capitalize(place)} c’è <strong>1 offerta di lavoro attiva</strong>${day ? `, pubblicata ${elided ? 'l’' : 'il '}${day}` : ''}.`;
      return `${capitalize(place)} ci sono <strong>${n} offerte di lavoro attive</strong>`
        + (recent > 0 ? `, di cui ${r} ${recent === 1 ? 'pubblicata' : 'pubblicate'} negli ultimi 7 giorni` : '')
        + (day ? `; la più recente ${newerUndated ? 'con data dichiarata ' : ''}è ${elided ? 'dell’' : 'del '}${day}.` : '.');
    }
    case 'en':
      if (active === 1) return `There is <strong>1 open job</strong> ${place}${day ? `, posted on ${day}` : ''}.`;
      return `There are <strong>${n} open jobs</strong> ${place}`
        + (recent > 0 ? `, ${r} of them posted in the last 7 days` : '')
        + (day ? `; the newest ${newerUndated ? 'with a stated date ' : ''}is from ${day}.` : '.');
    case 'de':
      if (active === 1) return `${capitalize(place)} ist <strong>1 Stelle</strong> offen${day ? `, ausgeschrieben am ${day}` : ''}.`;
      return `${capitalize(place)} sind <strong>${n} Stellen</strong> offen`
        + (recent > 0 ? `, davon ${r} aus den letzten 7 Tagen` : '')
        + (day ? `; die neueste ${newerUndated ? 'mit angegebenem Datum ' : ''}ist vom ${day}.` : '.');
    case 'fr':
    default:
      if (active === 1) return `${capitalize(place)}, <strong>1 offre d’emploi</strong> est ouverte${day ? `, publiée le ${day}` : ''}.`;
      return `${capitalize(place)}, <strong>${n} offres d’emploi</strong> sont ouvertes`
        + (recent > 0 ? `, dont ${r} ${recent === 1 ? 'publiée' : 'publiées'} ces 7 derniers jours` : '')
        + (day ? `\u00a0; la plus récente ${newerUndated ? 'avec une date indiquée ' : ''}date du ${day}.` : '.');
  }
}

function sentence(locale: HubAnswerLocale, label: string, items: readonly HubAnswerItem[]): string {
  if (items.length === 0) return '';
  const names = items.map(({ label: name, count, href }) => {
    const text = escHtml(name);
    return `${href ? `<a href="${escHtml(href)}">${text}</a>` : text} (${formatCount(count)})`;
  });
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} ${AND[locale]} ${names[names.length - 1]}` : names[0];
  return ` ${label}${locale === 'fr' ? ' ' : ''}: ${list}.`;
}

/**
 * One paragraph. `where` carries its preposition: «a Lugano», «im Kanton
 * Zürich». Empty when the hub has no job of its own: its page explains that.
 */
export function renderHubJobAnswer({ locale, where, facts, sectors, employers }: {
  locale: HubAnswerLocale;
  where: string;
  facts: HubAnswerNumbers;
  sectors: readonly HubAnswerItem[];
  employers: readonly HubAnswerItem[];
}): string {
  if (facts.active === 0) return '';
  return `<p class="s-rDKEKn" data-hub-answer>${opening(locale, where, facts)}`
    + `${sentence(locale, FIELDS[locale], sectors)}${sentence(locale, EMPLOYERS[locale], employers)}</p>`;
}

/** Heading of the list, newest first; it says «posti di lavoro» and «annunci» where the H1 says «offerte». */
export function hubListHeading(locale: HubAnswerLocale, where: string): string {
  switch (locale) {
    case 'it': return `Posti di lavoro ${where}: gli annunci più recenti`;
    case 'en': return `Latest job openings ${where}`;
    case 'de': return `Neueste offene Stellen ${where}`;
    case 'fr':
    default: return `Emplois ${where} : les annonces les plus récentes`;
  }
}

const SISTER_HEADING: Record<HubAnswerLocale, string> = {
  it: 'Offerte di lavoro in altre località',
  en: 'Jobs in other towns',
  de: 'Stellenangebote an anderen Orten',
  fr: 'Offres d’emploi dans d’autres communes',
};

/** Links to the hubs of other towns; the text of each says what the page is about. */
export function renderSisterHubLinks(locale: HubAnswerLocale, links: ReadonlyArray<{ href: string; label: string }>): string {
  if (links.length === 0) return '';
  return `<section class="s-KZc0LQ" data-sister-hubs><h2 class="s-iEVPhz">${escHtml(SISTER_HEADING[locale])}</h2>`
    + `<div class="s-J2fKgL">${links.map(({ href, label }) => `<a class="s-tcCzKK" href="${escHtml(href)}"><span>${escHtml(label)}</span></a>`).join('')}</div></section>`;
}
