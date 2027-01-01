/**
 * Sports calendar of guidle (owner decision 2027-01-01).
 *
 * guidle publishes one page per match, about 15,000 in a season: two teams of a
 * league, an hour and a hall. A page of ours for each would say nothing more,
 * so the matches of one sport in one hall on one day are ONE event, with the
 * list of its matches in `fixtures`. Everything here is pure: the network and
 * the files are in scripts/crawl-guidle-sport.mjs.
 *
 * Facts only: sport, league, teams, day, hour, hall. The source text, its
 * pictures and the names of people are never read.
 */
import { loadCantonComuni, resolveComuneNationwide } from './events-utils.mjs';
import { cantonAtPoint } from './swiss-canton-geo.mjs';
import { placeSlug } from './event-place-name.mjs';
import { sportsDayTitle } from './sports-days.mjs';

export const GUIDLE_SPORT_SOURCE_KEY = 'guidle-sport';

/** First path segment of the sports sections, with the language it is written in. */
export const GUIDLE_SPORT_SECTIONS = Object.freeze({
  sportkalender: 'de',
  'sports-calendar': 'en',
  'calendrier-sportif': 'fr',
  'calendario-sportivo': 'it',
});

/** How a title starts for each sport, in any of the four languages; a path has the same words with dashes. */
const SPORT_NAMES = Object.freeze({
  unihockey: 'unihockey|floorball',
  basket: 'basketball|basket|pallacanestro',
  'hockey-ghiaccio': 'eishockey|ice hockey|hockey su ghiaccio|hockey sur glace',
  'hockey-pista': 'rollhockey|rink hockey|roller hockey|hockey su pista|hockey a rotelle',
  'hockey-inline': 'inlinehockey|inline hockey|hockey inline|hockey in linea',
  pallanuoto: 'wasserball|water polo|waterpolo|pallanuoto',
});
const LOCALES = ['it', 'en', 'de', 'fr'];
const SPORT_OF_TITLE = Object.entries(SPORT_NAMES)
  .map(([key, names]) => [key, new RegExp(`^(?:${names.replaceAll(' ', '[ -]')})(?![\\p{L}\\p{N}])`, 'iu')]);

function sportOf(text) {
  return SPORT_OF_TITLE.find(([, name]) => name.test(text))?.[0] ?? null;
}

/** Sport and language of a sports listing, or null for every other listing and for a sport without a name of ours. */
export function guidleSportListing(pathSuffix) {
  const segments = String(pathSuffix || '').toLowerCase().split('/').filter(Boolean);
  if (segments.length < 3 || !Object.hasOwn(GUIDLE_SPORT_SECTIONS, segments[0])) return null;
  const sport = sportOf(segments.at(-1));
  return sport ? { sport, locale: GUIDLE_SPORT_SECTIONS[segments[0]] } : null;
}

const collapse = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();

/** A team repeats its league at the end of the name («BC Pratteln 1 H3L»): once is enough. */
function teamName(value, league) {
  const name = collapse(value);
  return league && name.toLowerCase().endsWith(` ${league.toLowerCase()}`) ? name.slice(0, -league.length).trim() : name;
}

/** `Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano` → its four facts, or null. */
export function parseFixtureTitle(title) {
  const match = /^(.+?)\s*:\s+(.+?)\s+[—–]\s+(.+)$/u.exec(collapse(title));
  if (!match) return null;
  const sport = sportOf(match[1]);
  if (!sport) return null;
  const league = collapse(match[1].replace(SPORT_OF_TITLE.find(([key]) => key === sport)[1], '').replace(/^[\s:–—-]+/u, ''));
  const home = teamName(match[2], league);
  const away = teamName(match[3], league);
  return home && away ? { sport, ...(league ? { league } : {}), home, away } : null;
}

/** «Schweiz (Ortsangabe folgt)»: the source has not filled the town in yet. */
const COUNTRY_AS_TOWN = /^(?:schweiz|switzerland|suisse|svizzera)(?![\p{L}])/iu;
const TOWN_IN_VENUE = /,\s*(\d{4})\s+(\p{L}[^,]*)$/u;
/** Point guidle gives a page without a town: the middle of Switzerland, in Obwalden. A pool in Bregenz had it. */
const COUNTRY_CENTRE = { lat: 46.818188, lng: 8.227512 };

function ownPoint(geo) {
  const isCentre = Math.abs(geo?.lat - COUNTRY_CENTRE.lat) < 1e-4 && Math.abs(geo?.lng - COUNTRY_CENTRE.lng) < 1e-4;
  return geo && !isCentre ? geo : undefined;
}

/**
 * Hall and town of a match, or null when nothing places it in Switzerland.
 * The teams in the title are never read as a place: «SC Jungfrau Lauterbrunnen»
 * plays in Grindelwald. Without a town of its own the page often writes it in
 * the name of the hall («Sportzentrum Grindelwald, 3818 Grindelwald BE»).
 *
 * @param {{ venue?: string, address?: object, addressLocality?: string, cantonHint?: string, geo?: object }} source
 * @param {string} pathSuffix
 * @param {Record<string, [string, string]>} postalCodes postal code → [canton, town]
 */
export function placeOfFixture(source, pathSuffix, postalCodes = {}) {
  const fullVenue = collapse(source?.venue);
  const inVenue = TOWN_IN_VENUE.exec(fullVenue);
  const town = collapse(source?.addressLocality);
  const locality = town && !COUNTRY_AS_TOWN.test(town) ? town : '';
  const postalCode = String(source?.address?.postalCode || inVenue?.[1] || '').trim();
  const [postalCanton, postalTown] = postalCodes[postalCode] || [];
  const venue = inVenue && postalTown ? collapse(fullVenue.slice(0, inVenue.index)) : fullVenue;
  const declared = String(source?.cantonHint || '').toUpperCase();
  const geo = ownPoint(source?.geo);
  const canton = (declared && loadCantonComuni(declared).length > 0 && declared) || postalCanton || cantonAtPoint(geo);
  if (!canton || !venue) return null;

  const comuni = new Map(loadCantonComuni(canton).map((name) => [placeSlug(name), name]));
  const inPath = String(pathSuffix || '').toLowerCase().split('/').filter(Boolean)[1] || '';
  const named = [placeSlug(locality), placeSlug(postalTown), inPath, inPath.replace(new RegExp(`-${canton.toLowerCase()}$`), '')]
    .map((slug) => (slug ? comuni.get(slug) : undefined))
    .find(Boolean);
  const inText = named ? null : resolveComuneNationwide({ venue: [venue, locality, postalTown].filter(Boolean).join(' '), title: '', region: undefined }, canton);
  const comune = named || (inText?.canton === canton && inText.comune) || undefined;
  const address = {
    ...(source?.address?.street ? { street: source.address.street } : {}),
    ...(postalCode && postalTown ? { postalCode } : {}),
    ...(locality || postalTown ? { locality: locality || postalTown } : {}),
  };
  return {
    venue,
    canton,
    ...(comune ? { comune } : {}),
    ...(Object.keys(address).length ? { address } : {}),
    ...(geo ? { geo } : {}),
  };
}

/** A page of the calendar as one match with its place, or null when a fact is missing. */
export function fixtureFromPage({ code, url, mapped, pathSuffix, postalCodes }) {
  const event = mapped?.event;
  const teams = parseFixtureTitle(event?.title);
  if (!teams || !/^\d{4}-\d{2}-\d{2}$/.test(String(event?.startDate || ''))) return null;
  const place = placeOfFixture(
    { venue: event.venue, address: event.address, addressLocality: mapped.addressLocality, cantonHint: mapped.cantonHint, geo: event.geo },
    pathSuffix,
    postalCodes,
  );
  if (!place) return null;
  const { sport, ...match } = teams;
  // Midnight is how the calendar writes an hour that is not set yet.
  const time = event.startTime && event.startTime !== '00:00' ? event.startTime : undefined;
  return { sport, date: event.startDate, place, match: { code, url, ...(time ? { time } : {}), ...match } };
}

/** One event per sport, day and hall. */
function sportDayId({ sport, date, place }) {
  const where = [place.venue, place.comune || place.address?.locality || place.canton].map(placeSlug).filter(Boolean).join('-');
  return `${GUIDLE_SPORT_SOURCE_KEY}:${date}-${sport}-${where}`;
}

const byKickOff = (left, right) => (left.time || '99:99').localeCompare(right.time || '99:99')
  || left.home.localeCompare(right.home) || left.code.localeCompare(right.code);

function sportDayEvent({ id, sport, date, place, sourceName, crawledAt }, fixtures) {
  const matches = [...fixtures].sort(byKickOff);
  return {
    id,
    title: sportsDayTitle(sport, place.venue, 'it'),
    titleByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, sportsDayTitle(sport, place.venue, locale)])),
    startDate: date,
    endDate: date,
    ...(matches[0]?.time ? { startTime: matches[0].time } : {}),
    category: 'Sport',
    ...place,
    url: matches[0].url,
    sourceKey: GUIDLE_SPORT_SOURCE_KEY,
    sourceName,
    sport,
    fixtures: matches,
    crawledAt,
  };
}

/**
 * Put the matches just read into the days already known: the rows to write, and
 * only those. A match that moved leaves its old day; a day without matches left
 * keeps its page, marked as cancelled, because a published address never goes.
 *
 * @param {object[]} rows sports days already in the slice
 * @param {{ fixtures: object[], goneCodes?: string[] }} readings
 */
export function mergeSportDays(rows, { fixtures, goneCodes = [] }, { sourceName, crawledAt }) {
  const days = new Map(rows.map((row) => [row.id, { row, fixtures: new Map((row.fixtures || []).map((match) => [match.code, match])) }]));
  const dayOfCode = new Map(rows.flatMap((row) => (row.fixtures || []).map((match) => [match.code, row.id])));
  const touched = new Map();
  const leave = (code, nextId) => {
    const id = dayOfCode.get(code);
    if (!id || id === nextId) return;
    days.get(id).fixtures.delete(code);
    dayOfCode.delete(code);
    if (!touched.has(id)) touched.set(id, null);
  };

  for (const fixture of fixtures) {
    const id = sportDayId(fixture);
    leave(fixture.match.code, id);
    if (!days.has(id)) days.set(id, { row: null, fixtures: new Map() });
    days.get(id).fixtures.set(fixture.match.code, fixture.match);
    dayOfCode.set(fixture.match.code, id);
    touched.set(id, fixture);
  }
  for (const code of goneCodes) leave(code, null);

  return [...touched].map(([id, fixture]) => {
    const { row, fixtures: matches } = days.get(id);
    if (matches.size === 0) return { ...row, fixtures: [], eventStatus: 'cancelled', crawledAt };
    if (fixture) return sportDayEvent({ id, ...fixture, sourceName, crawledAt }, matches.values());
    const sorted = [...matches.values()].sort(byKickOff);
    const { startTime: _startTime, eventStatus: _eventStatus, ...rest } = row;
    return { ...rest, ...(sorted[0].time ? { startTime: sorted[0].time } : {}), url: sorted[0].url, fixtures: sorted, crawledAt };
  });
}

/**
 * Pages to read, in order: matches already published that the source changed or
 * took off its sitemap, then the matches of Ticino never read, then the others,
 * latest change first. A match already played is not read again.
 *
 * @param {Array<{ code: string, pathSuffix: string, locale?: string, lastmod?: string|null }>} catalog
 * @param {object[]} rows sports days already in the slice
 * @param {Record<string, string|null>} seen `lastmod` each code had when it was read
 */
export function planSportVisits(catalog, rows, seen, today) {
  const dayOfCode = new Map(rows.flatMap((row) => (row.fixtures || []).map((match) => [match.code, row.startDate])));
  const ticino = new Set(loadCantonComuni('TI').map(placeSlug));
  const queue = new Map();
  // Off the sitemap is not yet withdrawn: the page itself says it, with a 404 in every language.
  const listed = new Set(catalog.map((entry) => entry?.code));
  const unlisted = rows.flatMap((row) => (row.fixtures || []).filter((match) => !listed.has(match.code)).map((match) => {
    const [, locale, pathSuffix] = /^https:\/\/www\.guidle\.com\/([a-z]{2})(\/.+)$/u.exec(match.url) || [];
    return { code: match.code, locale, pathSuffix, lastmod: null };
  }));
  for (const entry of [...catalog, ...unlisted]) {
    const listing = entry?.code && !queue.has(entry.code) ? guidleSportListing(entry.pathSuffix) : null;
    if (!listing) continue;
    const day = dayOfCode.get(entry.code);
    if (day && day < today) continue;
    if (Object.hasOwn(seen, entry.code) && seen[entry.code] === (entry.lastmod ?? null)) continue;
    const town = entry.pathSuffix.toLowerCase().split('/').filter(Boolean)[1];
    const rank = day ? 0 : ticino.has(town.replace(/-ti$/, '')) ? 1 : 2;
    queue.set(entry.code, { ...entry, locale: entry.locale || listing.locale, rank });
  }
  return [...queue.values()].sort((left, right) => left.rank - right.rank
    || String(right.lastmod ?? '').localeCompare(String(left.lastmod ?? ''))
    || left.code.localeCompare(right.code));
}
