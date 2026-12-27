/**
 * Title, H1 and description of a public administration's employer page, in the
 * form people search («Emploi État de Vaud», «Stellen Stadt Zürich»). Data only:
 * the name, the count, the places, the next stated deadline, role titles and,
 * for a short list, the latest reported posting date.
 */

import { cantonAtPhrase } from '../../services/cantonList';
import { TITLE_MAX_CHARS, visibleLength } from '../../services/seo/job-board-titles';
import { resolveJobCanton } from './cantonSection';
import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import { formatDeadlineDay } from './jobPostedDate';
import { formatLatestPostingSentence, latestReportedPostingDay, showsLaterUndatedDay } from './latestPostingDate';
import { titleCaseLocalityIfLowercase } from './jobCardHtml';
import { openListingDeadline, type PublicListingInput } from './publicSectorListings';
import type { PublicEmployer, PublicEmployerLocale } from './publicEmployers';
import { sanitizeJobTitleForDisplay, stripLiteralMarkdown } from './stripLiteralMarkdown';

/** Below this the count says little and goes stale fast: the title omits it. */
export const PUBLIC_HEADLINE_MIN_COUNT = 5;

/** Same budgets as the render-layer clamp of meta descriptions. */
const DESCRIPTION_MIN = 120;
const DESCRIPTION_MAX = 150;

export interface PublicEmployerHubInput {
  readonly locale: PublicEmployerLocale;
  readonly hubCanton: string;
  /** Display name of `hubCanton` in `locale`. */
  readonly cantonDisplay: string;
  readonly jobs: ReadonlyArray<PublicListingInput & Record<string, unknown>>;
  readonly now: number;
}

export interface PublicEmployerHubCopy {
  /** Name in the page language. */
  readonly name: string;
  /** `<title>` and H1. The page shell adds the brand when it fits. */
  readonly headline: string;
  readonly description: string;
  readonly openingsHeading: string;
}

/** Longest first. */
function headlineCandidates(locale: PublicEmployerLocale, name: string, count: number, at: string): string[] {
  const counted = count >= PUBLIC_HEADLINE_MIN_COUNT;
  switch (locale) {
    case 'it':
      return [
        ...(counted ? [
          `Concorsi e lavoro ${name}: ${count} posti${at || ' aperti'}`,
          `Concorsi e lavoro ${name}: ${count} posti${at}`,
        ] : []),
        `Concorsi e lavoro ${name}${at}`,
        `Lavoro ${name}${at}`,
        `${name}${at}`,
      ];
    case 'de':
      return [
        ...(counted ? [`Stellen ${name}${at}: ${count} offene Stellen`, `Stellen ${name}${at}: ${count} Stellen`] : []),
        `Stellen ${name}${at}`,
        `${name}${at}`,
      ];
    case 'fr':
      // Never «concours» here: in French it reads as a prize draw.
      return [
        ...(counted ? [`Emploi ${name}${at} : ${count} postes ouverts`, `Emploi ${name}${at} : ${count} postes`] : []),
        `Emploi ${name}${at}`,
        `${name}${at}`,
      ];
    case 'en':
      return [
        ...(counted ? [`${name} jobs${at}: ${count} openings`] : []),
        `${name} jobs${at}`,
        `${name}${at}`,
      ];
  }
}

function lead(locale: PublicEmployerLocale, name: string, count: number, at: string): string {
  const one = count === 1;
  switch (locale) {
    case 'it':
      return `${name}: ${count} ${one ? 'posto aperto' : 'posti aperti'}${at}.`;
    case 'de':
      return `${name}: ${count} ${one ? 'offene Stelle' : 'offene Stellen'}${at}.`;
    case 'fr':
      return `${name} : ${count} ${one ? 'poste ouvert' : 'postes ouverts'}${at}.`;
    case 'en':
      return `${name}: ${count} open ${one ? 'position' : 'positions'}${at}.`;
  }
}

const DEADLINE_LABEL = {
  it: 'Prossima scadenza:',
  en: 'Next application deadline:',
  de: 'Nächste Bewerbungsfrist:',
  fr: 'Prochain délai de candidature :',
} as const;
const PLACES_LABEL = { it: 'Sedi:', en: 'Locations:', de: 'Arbeitsorte:', fr: 'Lieux :' } as const;
const ROLES_LABEL = { it: 'Tra i ruoli:', en: 'Roles include:', de: 'Gesucht:', fr: 'Postes :' } as const;
const OPENINGS_LABEL = { it: 'Posti aperti:', en: 'Open roles:', de: 'Offene Stellen:', fr: 'Postes ouverts :' } as const;

function topValues(values: string[], limit: number): string[] {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value]) => value);
}

function describe(input: PublicEmployerHubInput, name: string, at: string): string {
  const { locale, jobs, now } = input;
  let out = lead(locale, name, jobs.length, at);
  const add = (sentence: string): boolean => {
    if (`${out} ${sentence}`.length > DESCRIPTION_MAX) return false;
    out = `${out} ${sentence}`;
    return true;
  };

  const deadline = jobs.map((job) => openListingDeadline(job, now)).filter(Boolean).sort()[0];
  if (deadline) add(`${DEADLINE_LABEL[locale]} ${formatDeadlineDay(deadline, locale)}.`);

  const places = topValues(
    jobs.map((job) => titleCaseLocalityIfLowercase(
      stripLiteralMarkdown(String(job.location || job.addressLocality || '').trim()),
    )),
    3,
  );
  for (let n = places.length; n > 0; n -= 1) {
    if (add(`${PLACES_LABEL[locale]} ${places.slice(0, n).join(', ')}.`)) break;
  }

  const roles = topValues(
    jobs.map((job) => sanitizeJobTitleForDisplay(
      String(localizedJobDisplayTitle(job, locale)).replace(/\s+/g, ' ').trim(),
    )),
    3,
  );
  const rolesSentence = (n: number) => `${ROLES_LABEL[locale]} ${roles.slice(0, n).join('; ')}.`;
  const base = out;
  // Two roles read well; the third is only for a text that is still short.
  for (let n = Math.min(2, roles.length); n > 0; n -= 1) {
    if (add(rolesSentence(n))) break;
  }
  if (out.length >= DESCRIPTION_MIN) return out;

  // Too short: the render layer would append generic filler. Say one more fact.
  const latest = latestReportedPostingDay(jobs);
  const latestSentence = latest ? `${formatLatestPostingSentence(latest, locale, showsLaterUndatedDay(jobs, latest))}.` : '';
  const dated = latestSentence ? `${base} ${latestSentence}` : '';
  const fits = (text: string) => text.length >= DESCRIPTION_MIN && text.length <= DESCRIPTION_MAX;
  const fitting = dated ? [`${out} ${latestSentence}`, dated].find(fits) : undefined;
  if (fitting) return fitting;
  // A role list that overflows is clamped by the render layer.
  const head = dated && dated.length < DESCRIPTION_MIN ? dated : base;
  return roles.length > 0 ? `${head} ${rolesSentence(roles.length)}` : head;
}

export function publicEmployerHubCopy(
  employer: PublicEmployer,
  input: PublicEmployerHubInput,
): PublicEmployerHubCopy {
  const { locale, hubCanton, cantonDisplay, jobs } = input;
  const name = employer.names[locale];
  // The place is named only away from home: it tells the hubs of one body apart.
  // Canton hubs are keyed by URL group (BL and BS share one), so compare groups.
  const home = employer.canton !== null
    && resolveJobCanton({ canton: employer.canton }) === resolveJobCanton({ canton: hubCanton });
  const at = home ? '' : ` ${cantonAtPhrase(cantonDisplay, locale)}`;
  const searched = employer.headlineNames?.[locale] ?? name;
  const candidates = headlineCandidates(locale, searched, jobs.length, at);
  // A long body in a long-named canton: the canton code still tells the hubs apart.
  const shortest = at ? `${searched} (${hubCanton})` : searched;
  return {
    name,
    headline: candidates.find((c) => visibleLength(c) <= TITLE_MAX_CHARS) ?? shortest,
    description: describe(input, name, at),
    openingsHeading: `${OPENINGS_LABEL[locale]} ${name}`,
  };
}
