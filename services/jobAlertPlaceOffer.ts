/**
 * What the alert surfaces may say about «mestiere + città».
 *
 * The reading itself is the sender's (jobAlertKeywordParts.mjs): this only
 * narrows it to the cases where «offers in the town first, then the rest of the
 * canton» is true. Also imported by the static pages: relative imports only.
 *
 * Heavy (municipality list): the SPA loads it on demand.
 */
import { professionCityName } from '../build-plugins/professionCityNames';
import { CANTON_DISPLAY_NAMES } from '../packages/articles/engine/shared/cantonDisplayNames.mjs';
import { CANTON_CODES, expandCantonGroup } from './cantonList';
import { readKeywordPlaces, splitAlertKeyword } from './jobAlertKeywordParts.mjs';
import { namesAlertProfession } from './jobAlertProfessionNames.mjs';
import { normalizeLocToken } from './locToken.mjs';

export { fitPlacePrepositions } from '../build-plugins/professionCityNames';

type OfferLocale = 'it' | 'en' | 'de' | 'fr';

export interface AlertPlaceOffer {
  /** As typed, cased for a sentence. */
  role: string;
  /** In the reader's language when the site has a name for it. */
  town: string;
  /** Uppercase code of the one canton the sender fills from. */
  canton: string;
}

/** The page roles that are acronyms: a link saves them lowercased. */
const ACRONYMS: Readonly<Record<string, string>> = { oss: 'OSS', fage: 'FaGe' };

/** German writes nouns with a capital; elsewhere only acronyms keep theirs. */
function roleAsWritten(typed: string, role: string, locale: OfferLocale): string {
  const at = typed.toLowerCase().indexOf(role);
  const written = at >= 0 ? typed.slice(at, at + role.length) : role;
  const acronym = ACRONYMS[role];
  if (acronym) return acronym;
  if (locale === 'de') return written.charAt(0).toUpperCase() + written.slice(1);
  return written.replace(/\p{L}+/gu, (word) => (/^\p{Lu}{2,}$/u.test(word) ? word : word.toLowerCase()));
}

/**
 * One known profession, one town and one canton, or null. Several of any of
 * them, or a chosen canton outside the town, keep the generic wording. The
 * caller passes no offer when the alert also has a town filter.
 *
 * @param keyword The keyword field as typed (commas separate keywords).
 * @param cantons Canton codes saved on the alert.
 */
export function readAlertPlaceOffer(
  keyword: string,
  cantons: readonly string[],
  locale: OfferLocale,
): AlertPlaceOffer | null {
  const keywords = keyword.split(/[,;]+/).map((part) => part.trim().toLowerCase()).filter(Boolean);
  const chosen = cantons.map((code) => code.toLowerCase());
  const places = readKeywordPlaces(keywords, chosen);
  if (!places || places.roles.length !== 1 || places.towns.length !== 1) return null;
  const searched = chosen.length > 0 ? chosen : places.cantons;
  const role = places.roles[0];
  if (searched.length !== 1 || !namesAlertProfession(role)) return null;
  const town = places.towns[0];
  return {
    role: roleAsWritten(keyword, role, locale),
    town: professionCityName(locale, town.name.replace(/ /g, '-'), town.label),
    canton: searched[0].toUpperCase(),
  };
}

const asWords = (text: string) => ` ${(text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map((word) => normalizeLocToken(word)).join(' ')} `;

/** Cantons and countries: the sender searches them as words, not as places. */
const REGION_NAMES = [
  ...Object.values(CANTON_DISPLAY_NAMES).flatMap((names) => Object.values(names)),
  'Ticino', 'Tessin', 'Svizzera', 'Schweiz', 'Suisse', 'Switzerland',
].map(asWords);

/**
 * The canton filter for an alert saved from a board page without the form. A
 * group page («BASILEA») stores its half-cantons, the only codes the sender
 * matches. Nothing when the keyword names a town elsewhere (a contradicting
 * canton would make the sender search the whole phrase, and find nothing), or
 * a canton or country without a town: the filter would keep only the page's ads
 * whose text repeats that name.
 */
export function boardAlertCantons(keyword: string, pageCanton: string): string[] | null {
  const cantons = expandCantonGroup(pageCanton).filter((code) => CANTON_CODES.includes(code));
  const elsewhere = keyword.split(/[,;]+/).some((part) => {
    const read = splitAlertKeyword(part.trim().toLowerCase());
    const towns = read.place?.towns ?? read.towns;
    if (towns.length === 0) return REGION_NAMES.some((name) => asWords(read.role).includes(name));
    return towns.some((town) => !town.cantons.some((code) => cantons.includes(code.toUpperCase())));
  });
  return cantons.length > 0 && !elsewhere ? cantons : null;
}
