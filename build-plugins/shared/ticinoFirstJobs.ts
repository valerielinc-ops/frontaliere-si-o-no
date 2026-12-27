import { resolveKnownJobCanton } from './cantonSection';

export interface TicinoFirstJobGroups<T> {
  /** Full matching population in Ticino, in the original stable order. */
  ticino: T[];
  /** Full matching population outside Ticino, including unknown cantons. */
  elsewhere: T[];
  /** Capped Ticino rows to render first. */
  visibleTicino: T[];
  /** Other Swiss rows that fit after the Ticino rows. */
  visibleElsewhere: T[];
}

export type TicinoFirstLocale = 'it' | 'en' | 'de' | 'fr';

export function ticinoFirstSectionCopy(locale: TicinoFirstLocale): {
  ticino: string;
  elsewhere: string;
  noTicino: string;
  noElsewhere: string;
} {
  if (locale === 'it') return {
    ticino: 'Offerte in Ticino', elsewhere: 'Altre offerte in Svizzera',
    noTicino: 'Al momento non risultano offerte corrispondenti in Ticino.', noElsewhere: 'Non risultano altre offerte svizzere corrispondenti.',
  };
  if (locale === 'en') return {
    ticino: 'Ticino openings', elsewhere: 'Other Swiss openings',
    noTicino: 'There are currently no matching openings in Ticino.', noElsewhere: 'There are no other matching Swiss openings.',
  };
  if (locale === 'de') return {
    ticino: 'Stellen im Tessin', elsewhere: 'Weitere Stellen in der Schweiz',
    noTicino: 'Derzeit gibt es keine passenden Stellen im Tessin.', noElsewhere: 'Es gibt keine weiteren passenden Stellen in der Schweiz.',
  };
  return {
    ticino: 'Offres au Tessin', elsewhere: 'Autres offres en Suisse',
    noTicino: 'Aucune offre correspondante au Tessin pour le moment.', noElsewhere: 'Aucune autre offre suisse correspondante.',
  };
}

export function ticinoFirstCountLabel(locale: TicinoFirstLocale, shown: number, total: number): string {
  if (shown >= total) return String(total);
  if (locale === 'it') return `${shown} di ${total}`;
  if (locale === 'en') return `${shown} of ${total}`;
  if (locale === 'de') return `${shown} von ${total}`;
  return `${shown} sur ${total}`;
}

export function ticinoFirstEmptyDescription(locale: TicinoFirstLocale): string {
  if (locale === 'it') return 'Nessuna offerta corrispondente in Ticino al momento. Consulta i risultati dagli altri cantoni svizzeri.';
  if (locale === 'en') return 'No matching openings in Ticino at the moment. Browse results from other Swiss cantons.';
  if (locale === 'de') return 'Derzeit gibt es keine passenden Stellen im Tessin. Sehen Sie sich Angebote aus anderen Schweizer Kantonen an.';
  return 'Aucune offre correspondante au Tessin pour le moment. Consultez les offres des autres cantons suisses.';
}

/**
 * Partition matching jobs by a known Ticino canton and cap the rendered list
 * without changing the relative order within either group. Unknown geography
 * stays in the elsewhere group so it can never be presented as Ticino.
 */
export function splitTicinoFirstJobs<T extends { canton?: string; location?: string }>(
  jobs: readonly T[],
  maxTotal: number,
  maxTicino: number,
): TicinoFirstJobGroups<T> {
  const ticino: T[] = [];
  const elsewhere: T[] = [];
  for (const job of jobs) {
    (resolveKnownJobCanton(job) === 'TI' ? ticino : elsewhere).push(job);
  }
  const visibleTicino = ticino.slice(0, Math.min(maxTotal, maxTicino));
  const visibleElsewhere = elsewhere.slice(0, Math.max(0, maxTotal - visibleTicino.length));
  return { ticino, elsewhere, visibleTicino, visibleElsewhere };
}
