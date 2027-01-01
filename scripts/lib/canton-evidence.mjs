/**
 * Resolve a job canton without discarding source-backed ambiguity evidence.
 *
 * `addressLocality` is intentionally reduced to a bare municipality for
 * structured data, but several Swiss municipalities are homonyms across
 * cantons (`Buchs`, `Reinach`, `Gossau`, ...). Inferring from that field alone
 * lets the first canton in the lookup table overwrite a valid per-job canton.
 * The source location and crawler canton are stronger evidence when they
 * agree; a location marker that conflicts with the crawler is deliberately
 * not allowed to hide the conflict at assembly time. When the source-backed
 * locality itself carries a validated canton marker, it is more specific than
 * a stale listing-level location marker and wins before the crawler stamp.
 *
 * `adText`, when the caller has it, is the ad's own text: a postal code written
 * there next to the town settles a homonym that the crawler could only guess.
 *
 * @param {{cityText?: string, locationText?: string, crawlerCanton?: string, sourceLocationCanton?: string, adText?: string}} input
 * @returns {string}
 */
import { cantonNamedByLocation } from './job-location-display.mjs';
import { cantonsOfPostalPairInText, officialLocalityPostalCode, resolveUnqualifiedSwissLocalityCanton } from './swiss-locality-directory.mjs';
import {
  accentedHomograph,
  inferAnyCanton,
  isKnownSwissMunicipalityInCanton,
  isTargetCanton,
  swissCityFromLocationField,
  swissMunicipalityCantons,
} from './target-swiss-locations.mjs';

/**
 * Whether a source location names the published locality as a complete token
 * sequence. Source rows often carry canton/country metadata or a spelling
 * variant ("Brügg BE" → "Brugg"), while assembly keeps only the canonical
 * locality. Token matching preserves that evidence without accepting a
 * substring such as `Au` inside an unrelated word.
 *
 * @param {unknown} sourceLocation
 * @param {unknown} city
 * @returns {boolean}
 */
export function sourceLocationContainsCity(sourceLocation, city) {
  const tokenize = (value) => {
    const folded = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
    const tokens = [];
    const separators = [];
    let previousEnd = 0;
    for (const match of folded.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (tokens.length > 0) separators.push(folded.slice(previousEnd, match.index));
      tokens.push(match[0]);
      previousEnd = match.index + match[0].length;
    }
    return { tokens, separators };
  };
  const source = tokenize(sourceLocation);
  const cityTokens = tokenize(city).tokens;
  const sourceTokens = source.tokens;
  if (sourceTokens.length === 0 || cityTokens.length === 0 || cityTokens.length > sourceTokens.length) return false;

  // A hyphen can join a Swiss locality to its canton (`Seewen-Schwyz`), but
  // it can also turn a foreign compound region into a false municipality
  // match (`Baden-Württemberg`). Only accept a match that crosses such a
  // compound boundary when the source text independently names a Swiss
  // canton; the caller still checks that marker against the stored canton.
  const hasSwissCantonContext = Boolean(cantonNamedByLocation(sourceLocation));
  return sourceTokens.some((_, index) => {
    const matches = cityTokens.every((token, offset) => sourceTokens[index + offset] === token);
    if (!matches) return false;
    const end = index + cityTokens.length;
    const crossesCompoundBoundary = (
      (index > 0 && /[-–—]/u.test(source.separators[index - 1]))
      || (end < sourceTokens.length && /[-–—]/u.test(source.separators[end - 1]))
    );
    return !crossesCompoundBoundary || hasSwissCantonContext;
  });
}

/**
 * The ad's own text in every language, for the `adText` of the functions below.
 *
 * @param {{description?: string, descriptionByLocale?: Record<string, string>}} job
 * @returns {string}
 */
export function jobAdText(job) {
  return [job?.description, ...Object.values(job?.descriptionByLocale || {})].filter(Boolean).join('\n');
}

/**
 * Canton of a town whose name alone has several readings, when the ad settles
 * it: the postal code it writes next to the town, or an accent that only one of
 * the namesakes has. A code the directory lists in two cantons (4105
 * Biel-Benken, across the border of BL and SO) goes to the one the municipality
 * belongs to. '' when nothing settles it.
 *
 * @param {string} place
 * @param {string} [adText]
 * @returns {string}
 */
export function settledHomonymCanton(place, adText = '') {
  const listed = cantonsOfPostalPairInText(place, adText);
  const municipality = listed.length > 1 ? swissMunicipalityCantons(place) : [];
  const settled = listed.length > 1 ? listed.filter((canton) => municipality.includes(canton)) : listed;
  return settled.length === 1 ? settled[0] : accentedHomograph(place)?.canton || '';
}

/**
 * Whether the published town rules out the canton the crawler stamped: no place
 * of that name lies there, or the ad settles the homonym elsewhere. Such a
 * stamp is the employer's headquarters or a guess from other prose («Rotkreuz»
 * on a record of St. Gallen), and must not overrule the pin ledger as the
 * posting's own evidence would.
 *
 * @param {{cityText?: string, crawlerCanton?: string, inferredCanton?: string | null, adText?: string}} input
 * @returns {boolean}
 */
export function crawlerCantonIsRuledOut({ cityText = '', crawlerCanton = '', inferredCanton = '', adText = '' } = {}) {
  const inferred = String(inferredCanton || '').trim().toUpperCase();
  const crawler = String(crawlerCanton || '').trim().toUpperCase();
  if (!inferred || !crawler || inferred === crawler) return false;
  const place = String(cityText || '').replace(/\s*\(?\b([A-Z]{2})\)?$/, (tail, code) => (isTargetCanton(code) ? '' : tail)).trim();
  if (settledHomonymCanton(place, adText) === inferred) return true;
  const lies = (canton) => isKnownSwissMunicipalityInCanton(place, canton, { allowOfficialLocality: true });
  return lies(inferred) && !lies(crawler);
}

export function inferCantonFromJobEvidence({
  cityText = '',
  locationText = '',
  crawlerCanton = '',
  sourceLocationCanton = '',
  adText = '',
} = {}) {
  const city = String(cityText || '').trim();
  const location = String(locationText || '').trim();
  const crawler = String(crawlerCanton || '').trim().toUpperCase();
  const sourceCandidate = String(sourceLocationCanton || '').trim().toUpperCase();
  const source = isTargetCanton(sourceCandidate) ? sourceCandidate : '';
  const encoded = cantonNamedByLocation(location);
  const cityEncoded = cantonNamedByLocation(city);

  // `addressLocality` is the source-backed locality for the same stable row.
  // A validated explicit marker there must outrank a stale `location` marker
  // and the crawler's default/HQ stamp (e.g. Rüti ZH vs Lachen SZ). Do not let
  // an arbitrary suffix win: the municipality check keeps malformed/company
  // text and unknown markers fail-closed.
  if (
    cityEncoded
    && isKnownSwissMunicipalityInCanton(city, cityEncoded)
  ) {
    return cityEncoded;
  }

  const settled = settledHomonymCanton(city, adText);
  if (settled) return settled;

  // An explicit source marker is safe only when it agrees with the crawler's
  // own canton. A disagreement is a real data-quality conflict, not a reason
  // for a downstream repair to choose a winner silently.
  if (encoded && (!crawler || encoded === crawler)) return encoded;

  // Some source adapters retain the canton parsed from the posting's own
  // address/state even though the shared locality sanitizer later reduces
  // `addressLocality` to the bare municipality. Keep that independent,
  // per-posting evidence available for real homonyms such as Seewen (SO/SZ).
  // A source marker that conflicts with the crawler stamp is not a safe
  // winner: leave the conflict visible to the existing inference rules.
  if (source && (!crawler || source === crawler) && (!encoded || encoded === source)) {
    return source;
  }

  const locality = city || swissCityFromLocationField(location) || location;
  // The municipality list behind `inferAnyCanton` lacks postal localities
  // («Turgi», in Aargau since its merger into Baden). Unresolved, such a town
  // kept the employer's HQ canton. The official directory places it when the
  // name can only mean one canton.
  const inferred = inferAnyCanton(city || location) || resolveUnqualifiedSwissLocalityCanton(locality);

  // A bare homonym is not enough to overrule per-job source evidence. Require
  // the crawler canton to be a real canton in which that municipality exists;
  // clear mismatches such as Moutier/BE still flow to generic inference.
  // The official locality registry contains source labels that are not BFS
  // municipalities (and bare homonyms such as `Au`). With a per-posting
  // crawler canton they become independently disambiguated evidence; do not
  // let the foreign-country heuristic or an arbitrary BFS-first canton win.
  // A transferred municipality can remain listed under both the old and new
  // canton with the same postal code (Moutier/BE and JU). That directory row
  // does not disambiguate the source, so it must not overrule the current BFS
  // municipality inference; genuinely distinct official localities such as
  // Seewen/SZ versus Seewen/SO retain their source-backed evidence.
  const crawlerLocalityPostalCode = officialLocalityPostalCode(locality, crawler);
  const inferredLocalityPostalCode = inferred
    ? officialLocalityPostalCode(locality, inferred)
    : '';
  const samePostalLocalityAcrossCantons = Boolean(
    inferred
    && crawlerLocalityPostalCode
    && inferredLocalityPostalCode
    && crawlerLocalityPostalCode === inferredLocalityPostalCode,
  );
  if (
    crawler
    && (!inferred || inferred !== crawler)
    && !samePostalLocalityAcrossCantons
    && isKnownSwissMunicipalityInCanton(locality, crawler, { allowOfficialLocality: true })
  ) {
    return crawler;
  }

  return inferred;
}
