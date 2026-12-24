import { resolveRolloutPostingDate } from '../../scripts/lib/job-posting-date-rollout.mjs';
import { JOB_EMPLOYMENT_LABELS_BY_LOCALE } from '../../scripts/lib/job-employment-type.mjs';
import { namesEmployer, shortEmployerName } from './titleSuffix';
import { SALARY_ESTIMATE_SUFFIX } from './salaryEstimateSuffix';

/**
 * What tells two jobs with the same <title> apart, in words a reader
 * understands: employer, town, workload, contract, posting date, pay. Never a
 * code: «rif. a7fc241b» says nothing and stood in the title of the most seen
 * job pages.
 */

export type JobTitleLocale = 'it' | 'en' | 'de' | 'fr';

/** A token to append, and the part of the headline it takes the place of. */
export interface JobTitleToken {
  readonly text: string;
  readonly replaces?: 'company' | 'city';
}

export interface JobTitleFacts {
  /** Localized role as shown on the page. */
  readonly role: string;
  readonly company: string;
  readonly city: string;
  /** Raw record: employmentType, contract, salary and posting date. */
  readonly job: Record<string, unknown>;
}

/** Longest name that still leaves the role readable next to it. */
const NAME_TOKEN_MAX_CHARS = 26;

const EMPLOYMENT_LABEL: Record<JobTitleLocale, Record<string, string>> = {
  it: {
    PART_TIME: 'Part-time',
    TEMPORARY: JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.TEMPORARY,
    CONTRACTOR: JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.CONTRACTOR,
    APPRENTICESHIP: JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.APPRENTICESHIP,
    INTERN: JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.INTERN,
    INTERNSHIP: JOB_EMPLOYMENT_LABELS_BY_LOCALE.it.INTERNSHIP,
  },
  en: {
    PART_TIME: 'Part-time', TEMPORARY: 'Temporary', CONTRACTOR: 'Contract',
    APPRENTICESHIP: 'Apprenticeship', INTERN: 'Internship', INTERNSHIP: 'Internship',
  },
  de: {
    PART_TIME: 'Teilzeit', TEMPORARY: 'Befristet', CONTRACTOR: 'Auftrag',
    APPRENTICESHIP: 'Lehre', INTERN: 'Praktikum', INTERNSHIP: 'Praktikum',
  },
  fr: {
    PART_TIME: 'Temps partiel', TEMPORARY: 'Temporaire', CONTRACTOR: 'Contrat',
    APPRENTICESHIP: 'Apprentissage', INTERN: 'Stage', INTERNSHIP: 'Stage',
  },
};

const DATE_FORMAT = Object.fromEntries((['it', 'en', 'de', 'fr'] as const).map((locale) => [
  locale,
  new Intl.DateTimeFormat(`${locale}-CH`, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
])) as Record<JobTitleLocale, Intl.DateTimeFormat>;

const ORDINAL_NOUN: Record<JobTitleLocale, string> = { it: 'annuncio', en: 'listing', de: 'Inserat', fr: 'annonce' };

/** «80%», «60-100%», or '' for a full-time or unstated workload. */
function workload(text: string): string {
  const match = /(?:^|\D)(\d{2,3})(?:\s*%?\s*[_–—-]\s*(\d{2,3}))?\s*%/.exec(text);
  if (!match) return '';
  const low = Number(match[1]);
  const high = match[2] ? Number(match[2]) : low;
  if (low <= 0 || low >= 100 || high > 100) return '';
  return high > low ? `${low}-${high}%` : `${low}%`;
}

/** An estimated range says so: the title must not pass it off as the employer's. */
function payRange(job: Record<string, unknown>, locale: JobTitleLocale): string {
  const min = Number(job.salaryMin);
  const max = Number(job.salaryMax);
  if (!Number.isFinite(min) || min < 20000 || !Number.isFinite(max) || max <= min) return '';
  const estimate = job.salarySource === 'estimated' ? ` ${SALARY_ESTIMATE_SUFFIX[locale]}` : '';
  return `${String(job.currency || 'CHF')} ${Math.round(min / 1000)}-${Math.round(max / 1000)}k${estimate}`;
}

function postingDay(job: Record<string, unknown>, locale: JobTitleLocale): string {
  const iso = String(resolveRolloutPostingDate(job, () => '') || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? DATE_FORMAT[locale].format(new Date(`${iso}T00:00:00Z`)) : '';
}

/**
 * The tokens this job can offer, best first, without those `title` already
 * says. Empty when the record knows nothing more than the title.
 */
export function jobTitleTokens(facts: JobTitleFacts, locale: JobTitleLocale, title: string): JobTitleToken[] {
  const shown = title.toLowerCase();
  const { job } = facts;
  const name = (value: string): string => (value.length <= NAME_TOKEN_MAX_CHARS ? value : '');
  const contract = EMPLOYMENT_LABEL[locale][String(job.employmentType ?? '').trim().toUpperCase().replace(/-/g, '_')] ?? '';
  const tokens: JobTitleToken[] = [
    { text: namesEmployer(title, facts.company) ? '' : name(shortEmployerName(facts.company)), replaces: 'company' },
    { text: workload(String(job.employmentType ?? '')) || workload(facts.role) },
    { text: contract },
    { text: name(facts.city.trim()), replaces: 'city' },
    { text: postingDay(job, locale) },
    { text: payRange(job, locale) },
  ];
  return tokens.filter(({ text }) => text && !shown.includes(text.toLowerCase()));
}

/**
 * First title nobody has taken: with one token, with two, without the employer,
 * and only then numbered («annuncio 2»). Three tokens would leave «Retail» of
 * «Retail Professional». Of the tokens that would do, the one that leaves
 * most of the role; the order of `tokens` decides between equals. `compose` renders the headline with a token, leaving out the
 * part the token takes the place of. `nextNumber` keeps the count per title, so
 * a long run of equal records does not start over from 2 each time.
 */
export function distinctJobTitle({ locale, tokens, compose, isTaken, nextNumber }: {
  locale: JobTitleLocale;
  tokens: readonly JobTitleToken[];
  compose: (text: string, replaces: ReadonlySet<'company' | 'city'>) => string;
  isTaken: (title: string) => boolean;
  nextNumber: () => number;
}): string {
  const text = (chosen: readonly JobTitleToken[]): string => chosen.map((token) => token.text).join(' · ');
  const render = (chosen: readonly JobTitleToken[]): string => compose(
    text(chosen),
    new Set(chosen.flatMap(({ replaces }) => (replaces ? [replaces] : []))),
  );
  /** How much of the role stays next to these tokens: a long one cuts it. */
  const roleLeft = (chosen: readonly JobTitleToken[]): number => (
    compose(text(chosen), new Set(['company', ...chosen.flatMap(({ replaces }) => replaces ?? [])])).lastIndexOf(` · ${text(chosen)}`));
  const singles = tokens.map((token) => [token]);
  const pairs = tokens.flatMap((first, i) => tokens.slice(i + 1).map((second) => [first, second]));
  for (const group of [singles, pairs]) {
    const best = group
      .filter((chosen) => !isTaken(render(chosen)))
      .map((chosen) => ({ chosen, left: roleLeft(chosen) }))
      .sort((a, b) => b.left - a.left)[0];
    if (best) return render(best.chosen);
  }
  const withoutEmployer = compose('', new Set(['company']));
  if (!isTaken(withoutEmployer)) return withoutEmployer;
  for (;;) {
    const candidate = render([...tokens.slice(0, 1), { text: `${ORDINAL_NOUN[locale]} ${nextNumber()}` }]);
    if (!isTaken(candidate)) return candidate;
  }
}
