import type { JobPageLocale } from './job-board-titles';

/** Plural and singular of every word the hub copy counts jobs with, longest first. */
const JOB_NOUNS: Record<JobPageLocale, ReadonlyArray<readonly [plural: string, singular: string]>> = {
  it: [['offerte di lavoro', 'offerta di lavoro'], ['posizioni aperte', 'posizione aperta'], ['posti', 'posto']],
  en: [['job openings', 'job opening'], ['open positions', 'open position'], ['open roles', 'open role'], ['roles', 'role']],
  de: [['Stellenangebote', 'Stellenangebot'], ['offene Stellen', 'offene Stelle'], ['Stellen', 'Stelle'], ['Jobs', 'Job']],
  fr: [["offres d'emploi", "offre d'emploi"], ['postes ouverts', 'poste ouvert'], ['postes', 'poste']],
};

/** What follows the number: «posizione aperta» for one job, «posizioni aperte» otherwise. */
export function jobNoun(plural: string, count: number, locale: JobPageLocale): string {
  if (count !== 1) return plural;
  const row = JOB_NOUNS[locale].find(([many]) => many === plural);
  if (!row) throw new Error(`[single-job-copy] no ${locale} singular for "${plural}"`);
  return row[1];
}
