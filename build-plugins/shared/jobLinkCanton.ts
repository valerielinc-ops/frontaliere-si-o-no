import { CANTON_DISPLAY } from './cantonDisplay';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { AGGREGATE_KEY, resolveKnownJobCanton } from './cantonSection';
import { cantonOfPlaceName } from './swissPlaces';

/** Every canton name in the four languages, as a slug → canton URL group. */
const CANTON_BY_NAME = new Map<string, string>([
  ...Object.entries(CANTON_DISPLAY).flatMap(([code, names]) =>
    Object.values(names).map((name) => [normalizeCitySlug(name), code] as const)),
  // The display names cover the Basel URL group, not its two half-cantons.
  ...['basel-stadt', 'basel-landschaft', 'basel-land', 'baselland', 'basilea-citta', 'basilea-campagna', 'bale-ville', 'bale-campagne']
    .map((name) => [name, 'BASILEA'] as const),
]);

// «Canton Vaud», «Kanton Zürich», «Canton de Genève», «Cantone dei Grigioni»,
// after normalizeCitySlug.
const CANTON_WORD = /^(?:cantone?|kanton)-(?:(?:of|de|des|du|d|di|del|della|dei)-)?/;

/** The one canton named in words by a comma-separated part of the text: «Svizzera, Canton Vaud». */
function cantonNamedBy(text: string): string | null {
  const named = new Set(text.split(/[,()/]/)
    .map((part) => CANTON_BY_NAME.get(normalizeCitySlug(part).replace(CANTON_WORD, '')))
    .filter((canton) => canton !== undefined));
  return named.size === 1 ? [...named][0] : null;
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
  // An explicit canton nobody can read is a conflicting record: the location
  // does not overrule it.
  const canton = String(job.canton ?? '').trim();
  if (canton) return cantonNamedBy(canton) ?? AGGREGATE_KEY;
  const location = String(job.location ?? '');
  // «Emmenbrücke», «Jona»: localities that are no municipality of their own.
  return cantonNamedBy(location) ?? cantonOfPlaceName(location.split(/[,(]/)[0]) ?? AGGREGATE_KEY;
}
