/**
 * Standing "spontaneous application" entries that ATS feeds list next to real
 * vacancies (`Spontanbewerbung`, `Initiativbewerbung`, `Candidatura spontanea`,
 * `Candidature spontanée`, `Postulation spontanée`, `Spontaneous application`,
 * `Unsolicited application`).
 * They are an application container, not an opening: no role, no workload, no
 * contract, and usually a one-paragraph body. Publishing them creates a false
 * vacancy; treating their short body as a parser failure fails a crawler whose
 * source simply has no open position.
 *
 * Shared by the crawlers that drop these entries before building jobs
 * (jobpublish-ch-common, imad, faulhaber) and by the prospector's publishable
 * title choice (`production-title.mjs`), so the vocabulary is one list.
 */
export const SPONTANEOUS_APPLICATION_PHRASE_RE =
  /\b(?:spontan|initiativ|blind)\s*bewerbung|candidatur[ae]\s+spontan|postulation\s+spontan|(?:spontaneous|unsolicited)\s+application/i;

const TALENT_POOL = /(?:talent(?:\s+|[-–])?pool|talent\s+community|vivier\s+de\s+talents?|bacino\s+di\s+talenti)/;
const RECRUITING_ROLE = /(?:managers?|management|specialists?|sp[eé]cialistes?|specialist[aei]|spezialist(?:in|en)?|coordinators?|coordinateurs?|coordinatrices?|coordinat(?:ore|rice|ori)|koordinator(?:in|en)?|partners?|leads?|heads?|recruit(?:er(?:in|s)?|ment)|recruteur(?:s|ses)?|consultants?|consultantes?|consulent[ei]|berat(?:er(?:in)?|ung)|advisors?|advisers?|conseill(?:er|ère)s?|analysts?|analystes?|analist[ai]|analystin|owners?|responsabil[ei]|responsables?|charg[eé]e?s?|referent[ei]?|r[eé]f[eé]rentes?|leiter(?:in)?|leitung|beauftragte[rn]?|dirett(?:ore|rice)|direct(?:eur|rice)s?)/;
const ROLE_QUALIFIER = /(?:senior|junior|assistant|assistante|assistente|assistenz|associate|executive|global|regional|hr|rh|talent\s+acquisition|recruiting)\s+/;
const TALENT_POOL_TITLE = String.raw`(?:^|[-–:|()])\s*${TALENT_POOL.source}(?=$|[\s\-–:|()])(?![\s\-–:|()]*(?:${ROLE_QUALIFIER.source})*${RECRUITING_ROLE.source}\b)`;

export const SPONTANEOUS_APPLICATION_RE = new RegExp(
  `${SPONTANEOUS_APPLICATION_PHRASE_RE.source}|${TALENT_POOL_TITLE}`,
  'i',
);

/** True when a posting title names a spontaneous-application container. */
export function isSpontaneousApplicationTitle(title = '') {
  return SPONTANEOUS_APPLICATION_RE.test(String(title || ''));
}
