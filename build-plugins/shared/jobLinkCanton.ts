import { CANTON_DISPLAY } from './cantonDisplay';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { AGGREGATE_KEY, resolveKnownJobCanton } from './cantonSection';

/** Every canton name in the four languages, as a slug → canton URL group. */
const CANTON_BY_NAME = new Map<string, string>(
  Object.entries(CANTON_DISPLAY).flatMap(([code, names]) =>
    Object.values(names).map((name) => [normalizeCitySlug(name), code] as const)),
);

// «Canton Vaud», «Kanton Zürich», «Canton de Genève», «Cantone dei Grigioni»,
// after normalizeCitySlug.
const CANTON_WORD = /^(?:cantone?|kanton)-(?:(?:of|de|des|du|d|di|del|della|dei)-)?/;

/** The canton a location names in words, when the whole place is that name. */
function cantonNamedBy(location: string): string | null {
  const place = normalizeCitySlug(location.split(/[,(/]/)[0]).replace(CANTON_WORD, '');
  return CANTON_BY_NAME.get(place) ?? null;
}

/**
 * Canton whose pages a job may link to, or AGGREGATE_KEY («Svizzera») when the
 * job does not say it: «Svizzera», «Remote», no location at all.
 *
 * `resolveJobCanton` answers a different question, under which section the job
 * page lives, and files every unknown job under Ticino. Used for links it would
 * call a job in Vaud «Offerte … in Ticino».
 */
export function resolveJobLinkCanton(job: { canton?: string; location?: string }): string {
  const known = resolveKnownJobCanton(job);
  if (known) return known;
  // An explicit canton nobody can read is a conflicting record: no guess.
  if (String(job.canton ?? '').trim()) return AGGREGATE_KEY;
  return cantonNamedBy(String(job.location ?? '')) ?? AGGREGATE_KEY;
}
